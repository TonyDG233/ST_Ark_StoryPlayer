"""BGM 全曲声学包络扫描、特征驱动智能切片与语义矛盾筛查引擎（只读 data/，产物仅落 reference/tagging_tasks/）。

核心能力：
1. 全曲 100% 时长声学包络扫描（1s 滑动窗口）：
   - durationSec / globalRmsDbfs / p20RmsDbfs / p90RmsDbfs / globalZcrHz / globalOnsetDensity；
   - peakWindow12s（全曲最高持续能量 12s 窗）与 calmWindow8s（与高潮窗严格不重叠的 P25 铺垫/低谷 8s 窗）；
   - dynamicContrastDb（最高 12s 窗 − 低谷 8s 窗 dB 差）与 10 段全曲能量轮廓 energyArc；
2. 特征驱动智能切片（16kHz 单声道 16-bit WAV）：
   - 稳态曲（dynamicContrastDb < 5.0 dB 或曲长 < 30s）：以全曲最高持续能量窗为中心切 20s；
   - 大动态起伏曲（dynamicContrastDb >= 5.0 dB 且曲长 >= 30s）：拼装 [8s 低谷/铺垫段] + [0.5s 静音] + [12s 高潮段] = 20.5s 对比切片；
3. 支持分批处理（--batch-index 1..5 --num-batches 5，每批完结即删原始 MP3 与全长临时 WAV）与单曲指定秒数精切（--inspect-key）；
4. 保留向后兼容的固定窗探针接口（compute_clip_window / analyze_bgm_wav / detect_semantic_contradictions / run_bgm_audio_probe）。
"""

from __future__ import annotations

import argparse
from array import array
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import time
from typing import Any, Mapping, Sequence
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import wave

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_BGM_CATALOG = REPO_ROOT / "data" / "generated" / "bgm_catalog.json"
DEFAULT_BGM_SEMANTICS = REPO_ROOT / "data" / "generated" / "bgm_semantics.json"
DEFAULT_ASSETS_ROOT = REPO_ROOT / "reference" / "game_assets"
DEFAULT_TMP_ROOT = REPO_ROOT / "reference" / "tagging_tasks" / "_tmp" / "online" / "bgm"
DEFAULT_OUT_JSON = REPO_ROOT / "reference" / "tagging_tasks" / "bgm" / "audio_probe" / "bgm_acoustics.json"
DEFAULT_WASH_ROOT = REPO_ROOT / "reference" / "tagging_tasks" / "bgm" / "audio_wash"

INSTRUMENT_STYLE_RE = re.compile(
    r"(鼓点|战鼓|打击乐|重鼓|圣咏|合唱|唱诗|爵士|摇滚|电吉他|金属|电子|合成器|电音|"
    r"钢琴|大提琴|小提琴|提琴|弦乐|管弦|交响|吉他|木吉他|民乐|二胡|古筝|笛|箫|唢呐|"
    r"管风琴|手风琴|风琴|铜管|号角|小号|萨克斯|贝斯|竖琴|八音盒|琵琶)"
)


def _assert_safe_output_path(path: Path, repo_root: Path) -> None:
    try:
        rel = path.resolve().relative_to(repo_root.resolve())
    except ValueError:
        return
    if rel.parts and rel.parts[0] in ("data", "src", "dist"):
        raise ValueError(f"隔离红线：禁止将 BGM 探针产物写入 {rel.parts[0]}/（当前：{path}）")


def _to_tool_path(path: Path, is_win_exe: bool) -> str:
    """将 WSL2 路径适配为 Windows .exe 可读路径（/mnt/<drive>/... -> <DRIVE>:/...）。"""
    resolved = path.resolve()
    text = str(resolved)
    if not is_win_exe:
        return text
    m = re.match(r"^/mnt/([a-zA-Z])/(.*)$", text)
    if m:
        return f"{m.group(1).upper()}:/{m.group(2)}"
    return text


def _safe_clip_relpath(key: str) -> str:
    """把含斜杠的曲目键转为安全扁平文件名，避免目录层级混乱。"""
    return key.replace("/", "__")


def _discover_ffmpeg(explicit: str | None = None) -> tuple[str | None, str | None]:
    ffmpeg_bin = explicit or os.environ.get("BGM_FFMPEG_BIN") or shutil.which("ffmpeg") or shutil.which("ffmpeg.exe")
    ffprobe_bin = os.environ.get("BGM_FFPROBE_BIN") or shutil.which("ffprobe") or shutil.which("ffprobe.exe")
    if ffmpeg_bin and not ffprobe_bin:
        cand = Path(ffmpeg_bin).with_name("ffprobe.exe" if ffmpeg_bin.lower().endswith(".exe") else "ffprobe")
        if cand.is_file():
            ffprobe_bin = str(cand)
    return ffmpeg_bin, ffprobe_bin


def _pick_online_url(entry: Mapping[str, Any]) -> tuple[str | None, str | None]:
    online = entry.get("online")
    if not isinstance(online, Mapping):
        return None, None
    for role in ("loop", "single", "intro"):
        url = online.get(role)
        if isinstance(url, str) and url.strip().startswith(("http://", "https://")):
            return url.strip(), role
    return None, None


def _entry_frequency(entry: Mapping[str, Any]) -> int:
    freq = entry.get("frequency")
    if isinstance(freq, Mapping):
        return max((int(v) for v in freq.values() if isinstance(v, (int, float))), default=0)
    return int(freq or 0)


def _download_one(url: str, dest: Path, timeout_sec: float = 30.0, retries: int = 2) -> tuple[bool, str | None]:
    if dest.is_file() and dest.stat().st_size > 1024:
        return True, None
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.with_suffix(dest.suffix + ".part")
    last_err: str | None = None
    for attempt in range(retries + 1):
        try:
            req = Request(
                url,
                headers={
                    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) ST_Ark_StoryPlayer-BgmProbe/2.0",
                    "Accept": "*/*",
                },
            )
            with urlopen(req, timeout=timeout_sec) as resp:
                data = resp.read()
            if len(data) < 1024:
                raise ValueError(f"下载体积过小 ({len(data)} bytes)")
            tmp_path.write_bytes(data)
            tmp_path.replace(dest)
            return True, None
        except (HTTPError, URLError, TimeoutError, OSError, ValueError) as exc:
            last_err = f"{type(exc).__name__}: {exc}"
            if tmp_path.is_file():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
            if attempt < retries:
                time.sleep(0.8 * (attempt + 1))
    return False, last_err


def _probe_duration_sec(src: Path, ffprobe_bin: str | None, ffmpeg_bin: str | None) -> float | None:
    if src.suffix.lower() == ".wav":
        try:
            with wave.open(str(src), "rb") as wf:
                sr = wf.getframerate()
                if sr > 0:
                    return wf.getnframes() / float(sr)
        except Exception:
            pass

    if ffprobe_bin:
        is_win = ffprobe_bin.lower().endswith(".exe")
        proc = subprocess.run(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                _to_tool_path(src, is_win),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            try:
                val = float(proc.stdout.strip())
                if val > 0:
                    return val
            except ValueError:
                pass

    if ffmpeg_bin:
        is_win = ffmpeg_bin.lower().endswith(".exe")
        proc = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-i", _to_tool_path(src, is_win)],
            capture_output=True,
            text=True,
            check=False,
        )
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
        if m:
            return int(m.group(1)) * 3600.0 + int(m.group(2)) * 60.0 + float(m.group(3))
    return None


def compute_clip_window(duration_sec: float | None) -> tuple[float, float]:
    """兼容旧接口：曲长 > 35s 取 12s–32s 避开淡入；否则从 0s 取至多 20s。"""
    if duration_sec is not None and duration_sec > 35.0:
        return 12.0, 20.0
    if duration_sec is not None and duration_sec > 0:
        return 0.0, min(20.0, duration_sec)
    return 0.0, 20.0


def _slice_wav_pure_python(src: Path, dest: Path, start_sec: float, dur_sec: float, target_sr: int = 16000) -> None:
    """无 ffmpeg 时的本地 WAV 兜底切片/重采样（16kHz 单声道 16-bit PCM）。"""
    with wave.open(str(src), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        total_frames = wf.getnframes()
        if sw != 2 or sr <= 0:
            raise ValueError(f"纯 Python 兜底仅支持 16-bit WAV（当前 sampwidth={sw}, sr={sr}）")
        start_f = min(total_frames, max(0, int(round(start_sec * sr))))
        end_f = min(total_frames, start_f + int(round(dur_sec * sr)))
        wf.setpos(start_f)
        raw = wf.readframes(max(0, end_f - start_f))

    arr = array("h")
    arr.frombytes(raw)
    if ch == 1:
        mono = arr
    else:
        n_m = len(arr) // ch
        mono = array("h", (int(sum(arr[i * ch : (i + 1) * ch]) / ch) for i in range(n_m)))

    if len(mono) == 0:
        raise ValueError("切片后无有效采样帧")

    if sr == target_sr:
        out_samples = mono
    else:
        n_samples = len(mono)
        out_len = max(1, int(round(n_samples * target_sr / float(sr))))
        ratio = (n_samples - 1) / float(max(1, out_len - 1)) if out_len > 1 else 0.0
        out_samples = array("h")
        for i in range(out_len):
            pos = i * ratio
            i0 = int(pos)
            i1 = min(n_samples - 1, i0 + 1)
            frac = pos - i0
            v = mono[i0] * (1.0 - frac) + mono[i1] * frac
            out_samples.append(max(-32768, min(32767, int(round(v)))))

    dest.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(dest), "wb") as out_wf:
        out_wf.setnchannels(1)
        out_wf.setsampwidth(2)
        out_wf.setframerate(target_sr)
        out_wf.writeframes(out_samples.tobytes())


def decode_full_to_16k_wav(
    src: Path,
    dest: Path,
    *,
    ffmpeg_bin: str | None,
) -> tuple[bool, str | None]:
    """将完整输入音轨解码为全长 16kHz 单声道 16-bit WAV，供 100% 全曲包络分析与精准切片。"""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if ffmpeg_bin:
        is_win = ffmpeg_bin.lower().endswith(".exe")
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            _to_tool_path(src, is_win),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            _to_tool_path(dest, is_win),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode == 0 and dest.is_file() and dest.stat().st_size > 1024:
            return True, None
        err = (proc.stderr or proc.stdout or f"ffmpeg rc={proc.returncode}").strip()[:240]
        if dest.is_file():
            try:
                dest.unlink()
            except OSError:
                pass
        return False, err

    if src.suffix.lower() == ".wav":
        try:
            with wave.open(str(src), "rb") as wf:
                dur = wf.getnframes() / float(max(1, wf.getframerate()))
            _slice_wav_pure_python(src, dest, 0.0, dur + 1.0, target_sr=16000)
            return True, None
        except Exception as exc:
            return False, str(exc)

    return False, "缺少 ffmpeg，无法解码非 WAV 音频"


def slice_to_20s_wav(
    src: Path,
    dest: Path,
    *,
    ffmpeg_bin: str | None,
    ffprobe_bin: str | None,
    known_duration_sec: float | None = None,
    explicit_start: float | None = None,
    explicit_duration: float | None = None,
) -> tuple[bool, float | None, float, str | None]:
    """将输入音频裁为指定片段 16kHz 单声道 16-bit WAV。返回 (ok, srcDurationSec, startSec, error)。"""
    dur_sec = known_duration_sec or _probe_duration_sec(src, ffprobe_bin, ffmpeg_bin)
    if explicit_start is not None or explicit_duration is not None:
        start_sec = max(0.0, float(explicit_start or 0.0))
        clip_sec = max(1.0, float(explicit_duration or 20.0))
        if dur_sec is not None and start_sec < dur_sec:
            clip_sec = min(clip_sec, max(1.0, dur_sec - start_sec))
    else:
        start_sec, clip_sec = compute_clip_window(dur_sec)

    if explicit_start is None and explicit_duration is None and dest.is_file() and dest.stat().st_size > 4096:
        return True, dur_sec, start_sec, None

    dest.parent.mkdir(parents=True, exist_ok=True)
    if ffmpeg_bin:
        is_win = ffmpeg_bin.lower().endswith(".exe")
        cmd = [
            ffmpeg_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{start_sec:.3f}",
            "-t",
            f"{clip_sec:.3f}",
            "-i",
            _to_tool_path(src, is_win),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            _to_tool_path(dest, is_win),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode == 0 and dest.is_file() and dest.stat().st_size > 1024:
            return True, dur_sec, start_sec, None
        err = (proc.stderr or proc.stdout or f"ffmpeg rc={proc.returncode}").strip()[:240]
        if dest.is_file():
            try:
                dest.unlink()
            except OSError:
                pass
        return False, dur_sec, start_sec, err

    if src.suffix.lower() == ".wav":
        try:
            _slice_wav_pure_python(src, dest, start_sec, clip_sec, target_sr=16000)
            return True, dur_sec, start_sec, None
        except Exception as exc:
            return False, dur_sec, start_sec, str(exc)

    return False, dur_sec, start_sec, "缺少 ffmpeg，无法解码非 WAV 音频"


def _percentile(sorted_vals: Sequence[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = (len(sorted_vals) - 1) * (p / 100.0)
    lo = int(math.floor(pos))
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def _rms_to_dbfs(rms_linear: float) -> float:
    return max(-96.0, 20.0 * math.log10(max(rms_linear, 1e-5)))


def analyze_bgm_wav(wav_path: Path) -> dict[str, Any]:
    """用纯 Python wave+array 提取单段 WAV 切片的 5 维客观声学指纹。"""
    with wave.open(str(wav_path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sr <= 0 or n_frames <= 0 or sw != 2:
        raise ValueError(f"非法 WAV 格式：{wav_path} (ch={ch}, sw={sw}, sr={sr}, frames={n_frames})")

    arr = array("h")
    arr.frombytes(raw)
    if ch == 1:
        samples = [v / 32768.0 for v in arr]
    else:
        n_m = len(arr) // ch
        inv = 1.0 / (32768.0 * ch)
        samples = [sum(arr[i * ch : (i + 1) * ch]) * inv for i in range(n_m)]

    n = len(samples)
    dur_sec = n / float(sr)

    sum_sq = 0.0
    peak = 0.0
    zc = 0
    prev_pos = samples[0] >= 0.0
    for s in samples:
        a = abs(s)
        if a > peak:
            peak = a
        sum_sq += s * s
        cur_pos = s >= 0.0
        if cur_pos != prev_pos:
            zc += 1
            prev_pos = cur_pos

    rms = math.sqrt(sum_sq / max(1, n))
    rms_dbfs = _rms_to_dbfs(rms)
    peak_dbfs = _rms_to_dbfs(peak)
    zcr_hz = zc / max(1e-6, 2.0 * dur_sec)

    frame_200 = max(1, int(sr * 0.2))
    frame_dbs: list[float] = []
    for off in range(0, n - frame_200 + 1, frame_200):
        seg = samples[off : off + frame_200]
        f_rms = math.sqrt(sum(x * x for x in seg) / frame_200)
        frame_dbs.append(_rms_to_dbfs(f_rms))
    non_silent = sorted(d for d in frame_dbs if d > -85.0)
    db_pool = non_silent if len(non_silent) >= 5 else sorted(frame_dbs)
    dynamic_range_db = max(0.0, _percentile(db_pool, 95.0) - _percentile(db_pool, 20.0)) if db_pool else 0.0

    hop_50 = max(1, int(sr * 0.05))
    energies: list[float] = []
    for off in range(0, n - hop_50 + 1, hop_50):
        seg = samples[off : off + hop_50]
        energies.append(sum(x * x for x in seg) / hop_50)

    flux: list[float] = []
    for i in range(1, len(energies)):
        diff = math.log(energies[i] + 1e-7) - math.log(energies[i - 1] + 1e-7)
        flux.append(diff if diff > 0.0 else 0.0)

    onsets = 0
    if len(flux) >= 3:
        mean_f = sum(flux) / len(flux)
        var_f = sum((x - mean_f) ** 2 for x in flux) / len(flux)
        thresh = max(0.35, mean_f + 1.0 * math.sqrt(var_f))
        for i in range(1, len(flux) - 1):
            if flux[i] >= thresh and flux[i] > flux[i - 1] and flux[i] >= flux[i + 1]:
                onsets += 1
    onset_density = onsets / max(1e-6, dur_sec)

    return {
        "durationMs": int(round(dur_sec * 1000.0)),
        "rmsDbfs": round(rms_dbfs, 2),
        "peakDbfs": round(peak_dbfs, 2),
        "dynamicRangeDb": round(dynamic_range_db, 2),
        "onsetDensity": round(onset_density, 3),
        "zcrHz": round(zcr_hz, 1),
    }


def analyze_full_track_envelope(full_wav_path: Path) -> dict[str, Any]:
    """对完整 16kHz 单声道 WAV 按 1 秒窗口执行 100% 全长声学包络分析，输出峰值/低谷窗与 10 段能量轮廓。"""
    with wave.open(str(full_wav_path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if ch != 1 or sw != 2 or sr <= 0 or n_frames <= 0:
        raise ValueError(f"全曲包络分析需 16-bit 单声道 WAV：{full_wav_path}")

    arr = array("h")
    arr.frombytes(raw)
    n_samples = len(arr)
    dur_sec = n_samples / float(sr)
    inv_sq = 1.0 / (32768.0 * 32768.0)

    # 按 50ms 帧计算能量与过零，再按 1 秒聚合（兼顾高速与精准 onset 定位）
    hop_50 = max(1, sr // 20)
    hops_per_sec = max(1, sr // hop_50)
    n_hops = n_samples // hop_50
    hop_energies: list[float] = []
    total_sq = 0.0
    total_zc = 0
    prev_neg = arr[0] < 0

    for h in range(n_hops):
        start = h * hop_50
        end = start + hop_50
        sq = 0
        for v in arr[start:end]:
            sq += v * v
            cur_neg = v < 0
            if cur_neg != prev_neg:
                total_zc += 1
                prev_neg = cur_neg
        e_norm = (sq / float(hop_50)) * inv_sq
        hop_energies.append(e_norm)
        total_sq += sq * inv_sq

    global_rms_dbfs = _rms_to_dbfs(math.sqrt(total_sq / max(1, n_hops * hop_50)))
    global_zcr_hz = total_zc / max(1e-6, 2.0 * max(1e-6, (n_hops * hop_50) / float(sr)))

    # 全曲 50ms 能量正差分突增检测
    flux: list[float] = [0.0]
    for i in range(1, len(hop_energies)):
        d = math.log(hop_energies[i] + 1e-7) - math.log(hop_energies[i - 1] + 1e-7)
        flux.append(d if d > 0.0 else 0.0)

    onset_flags = [0] * len(flux)
    if len(flux) >= 3:
        mean_f = sum(flux) / len(flux)
        var_f = sum((x - mean_f) ** 2 for x in flux) / len(flux)
        thresh = max(0.35, mean_f + 1.0 * math.sqrt(var_f))
        for i in range(1, len(flux) - 1):
            if flux[i] >= thresh and flux[i] > flux[i - 1] and flux[i] >= flux[i + 1]:
                onset_flags[i] = 1

    # 聚合为每秒能量（线性均方）与每秒突增数
    n_secs = max(1, len(hop_energies) // hops_per_sec)
    sec_msq: list[float] = []
    sec_rms_db: list[float] = []
    sec_onsets: list[int] = []
    for s in range(n_secs):
        h0 = s * hops_per_sec
        h1 = min(len(hop_energies), (s + 1) * hops_per_sec)
        msq = sum(hop_energies[h0:h1]) / max(1, h1 - h0)
        sec_msq.append(msq)
        sec_rms_db.append(_rms_to_dbfs(math.sqrt(msq)))
        sec_onsets.append(sum(onset_flags[h0:h1]))

    active_sec_dbs = sorted(d for d in sec_rms_db if d > -75.0)
    db_pool = active_sec_dbs if len(active_sec_dbs) >= 4 else sorted(sec_rms_db)
    p20_rms_dbfs = _percentile(db_pool, 20.0)
    p90_rms_dbfs = _percentile(db_pool, 90.0)
    global_onset_density = sum(sec_onsets) / max(1e-6, float(n_secs))

    # 10 段全曲能量轮廓 energyArc
    energy_arc: list[float] = []
    for seg_idx in range(10):
        a = int(math.floor(seg_idx * n_secs / 10.0))
        b = int(math.floor((seg_idx + 1) * n_secs / 10.0))
        if b <= a:
            b = min(n_secs, a + 1)
        seg_msq = sum(sec_msq[a:b]) / max(1, b - a)
        energy_arc.append(round(_rms_to_dbfs(math.sqrt(seg_msq)), 1))

    # 1) 最高持续能量 12s 滑动窗 peakWindow12s
    peak_len = min(12, n_secs)
    tail_guard = 2 if n_secs >= 20 else 0
    max_start_peak = max(0, n_secs - peak_len - tail_guard)
    best_peak_start = 0
    best_peak_msq = -1.0
    for st in range(0, max_start_peak + 1):
        val = sum(sec_msq[st : st + peak_len]) / peak_len
        if val > best_peak_msq:
            best_peak_msq = val
            best_peak_start = st
    peak_end = best_peak_start + peak_len
    peak_rms_db = _rms_to_dbfs(math.sqrt(max(0.0, best_peak_msq)))
    peak_onset = sum(sec_onsets[best_peak_start:peak_end]) / max(1.0, float(peak_len))
    peak_window = {
        "startSec": best_peak_start,
        "endSec": peak_end,
        "rmsDbfs": round(peak_rms_db, 2),
        "onsetDensity": round(peak_onset, 3),
    }

    # 2) 与高潮窗严格不重叠的 8s 低谷/铺垫窗 calmWindow8s（取非重叠 8s 窗的 P25 目标）
    calm_window: dict[str, Any] | None = None
    dynamic_contrast_db = 0.0
    if n_secs >= 30:
        calm_len = 8
        non_overlap_cands: list[tuple[float, int, float]] = []
        end_limit = max(0, n_secs - calm_len - 1)
        for st in range(0, end_limit + 1):
            ed = st + calm_len
            # 严格不重叠（至少间隔 1 秒缓冲优先；无则零重叠即可）
            if ed <= best_peak_start or st >= peak_end:
                w_msq = sum(sec_msq[st:ed]) / calm_len
                w_db = _rms_to_dbfs(math.sqrt(w_msq))
                if w_db > -62.0:  # 跳过纯静音前导/尾白
                    non_overlap_cands.append((w_db, st, w_msq))
        if not non_overlap_cands:
            # 若全曲极安静（均低于 -62dB），放宽静音门限保底选不重叠窗
            for st in range(0, end_limit + 1):
                ed = st + calm_len
                if ed <= best_peak_start or st >= peak_end:
                    w_msq = sum(sec_msq[st:ed]) / calm_len
                    non_overlap_cands.append((_rms_to_dbfs(math.sqrt(w_msq)), st, w_msq))

        if non_overlap_cands:
            sorted_dbs = sorted(c[0] for c in non_overlap_cands)
            p25_target = _percentile(sorted_dbs, 25.0)
            # 选最贴近 P25 响度的低谷/铺垫窗（避免误选到纯静音，也确保暴露低能量铺垫段）
            chosen_db, chosen_st, _ = min(non_overlap_cands, key=lambda c: (abs(c[0] - p25_target), c[1]))
            chosen_ed = chosen_st + calm_len
            chosen_onset = sum(sec_onsets[chosen_st:chosen_ed]) / float(calm_len)
            calm_window = {
                "startSec": chosen_st,
                "endSec": chosen_ed,
                "rmsDbfs": round(chosen_db, 2),
                "onsetDensity": round(chosen_onset, 3),
            }
            dynamic_contrast_db = round(max(0.0, peak_rms_db - chosen_db), 2)

    return {
        "durationSec": round(dur_sec, 2),
        "globalRmsDbfs": round(global_rms_dbfs, 2),
        "p20RmsDbfs": round(p20_rms_dbfs, 2),
        "p90RmsDbfs": round(p90_rms_dbfs, 2),
        "globalOnsetDensity": round(global_onset_density, 3),
        "globalZcrHz": round(global_zcr_hz, 1),
        "dynamicContrastDb": dynamic_contrast_db,
        "peakWindow12s": peak_window,
        "calmWindow8s": calm_window,
        "energyArc": energy_arc,
    }


def build_smart_clip_from_full_wav(
    full_wav_path: Path,
    out_wav_path: Path,
    envelope: Mapping[str, Any],
    *,
    contrast_threshold_db: float = 5.0,
) -> dict[str, Any]:
    """根据全曲包络特征从全长 WAV 精准裁出稳态 20s 切片或大动态 20.5s 双段对比切片。"""
    with wave.open(str(full_wav_path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if ch != 1 or sw != 2 or sr <= 0:
        raise ValueError(f"输入全长 WAV 必须为 16-bit 单声道：{full_wav_path}")

    dur_sec = float(envelope["durationSec"])
    contrast = float(envelope["dynamicContrastDb"])
    peak_w = envelope["peakWindow12s"]
    calm_w = envelope.get("calmWindow8s")

    out_wav_path.parent.mkdir(parents=True, exist_ok=True)
    bytes_per_sec = sr * 2

    def _slice_bytes(s0: float, s1: float) -> bytes:
        f0 = max(0, min(n_frames, int(round(s0 * sr))))
        f1 = max(f0, min(n_frames, int(round(s1 * sr))))
        return raw[f0 * 2 : f1 * 2]

    if contrast >= contrast_threshold_db and dur_sec >= 30.0 and isinstance(calm_w, Mapping):
        cs, ce = int(calm_w["startSec"]), int(calm_w["endSec"])
        ps, pe = int(peak_w["startSec"]), int(peak_w["endSec"])
        seg_a = _slice_bytes(cs, ce)
        silence = b"\x00" * (bytes_per_sec // 2)  # 0.5 秒静音间隔
        seg_b = _slice_bytes(ps, pe)
        payload = seg_a + silence + seg_b
        clip_mode = "contrast_dual_20.5s"
        clip_layout = f"0-8s=铺垫({cs}s-{ce}s) | 8.5-20.5s=高潮({ps}s-{pe}s)"
        clip_dur_sec = round(len(payload) / float(bytes_per_sec), 2)
    else:
        ps, pe = int(peak_w["startSec"]), int(peak_w["endSec"])
        center = (ps + pe) / 2.0
        target_len = min(20.0, dur_sec)
        s0 = max(0.0, center - target_len / 2.0)
        s1 = s0 + target_len
        if s1 > dur_sec:
            s1 = dur_sec
            s0 = max(0.0, s1 - target_len)
        payload = _slice_bytes(s0, s1)
        clip_mode = "steady_peak_20s"
        clip_dur_sec = round(len(payload) / float(bytes_per_sec), 2)
        clip_layout = f"0-{clip_dur_sec:.1f}s=主体/高能段({int(round(s0))}s-{int(round(s1))}s)"

    with wave.open(str(out_wav_path), "wb") as out_wf:
        out_wf.setnchannels(1)
        out_wf.setsampwidth(2)
        out_wf.setframerate(sr)
        out_wf.writeframes(payload)

    return {
        "clipMode": clip_mode,
        "clipLayout": clip_layout,
        "clipDurationSec": clip_dur_sec,
        "clipRelPath": str(out_wav_path),
    }


def split_keys_into_batches(all_keys: Sequence[str], num_batches: int) -> list[list[str]]:
    """确定性地把已排序曲目均匀划分为 num_batches 批。"""
    ordered = sorted(all_keys)
    n = len(ordered)
    if num_batches < 1:
        raise ValueError("num_batches 必须 >= 1")
    batches: list[list[str]] = []
    base = n // num_batches
    rem = n % num_batches
    idx = 0
    for b in range(num_batches):
        size = base + (1 if b < rem else 0)
        batches.append(ordered[idx : idx + size])
        idx += size
    return batches


def run_smart_wash_batch(
    *,
    batch_index: int,
    num_batches: int = 5,
    catalog_path: Path = DEFAULT_BGM_CATALOG,
    semantics_path: Path = DEFAULT_BGM_SEMANTICS,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    tmp_root: Path = DEFAULT_TMP_ROOT,
    wash_root: Path = DEFAULT_WASH_ROOT,
    repo_root: Path = REPO_ROOT,
    ffmpeg_bin: str | None = None,
    max_workers: int = 4,
    only_keys: Sequence[str] | None = None,
    keep_raw: bool = False,
) -> dict[str, Any]:
    """执行单批全曲包络扫描 + 特征驱动智能切片，并在批次完成后自动清理原始 MP3 与全长临时 WAV。"""
    _assert_safe_output_path(tmp_root, repo_root)
    _assert_safe_output_path(wash_root, repo_root)

    ff_bin, _ = _discover_ffmpeg(ffmpeg_bin)
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")).get("bgm") or {}
    semantics = json.loads(semantics_path.read_text(encoding="utf-8")) if semantics_path.is_file() else {}

    if only_keys:
        keys = sorted(only_keys)
        batch_tag = f"batch_{batch_index:02d}"
    else:
        if not (1 <= batch_index <= num_batches):
            raise ValueError(f"batch_index 必须在 1..{num_batches} 之间，当前为 {batch_index}")
        keys = split_keys_into_batches(list(catalog.keys()), num_batches)[batch_index - 1]
        batch_tag = f"batch_{batch_index:02d}"

    raw_dir = tmp_root / "raw" / batch_tag
    full_dir = tmp_root / "full_wav" / batch_tag
    smart_dir = tmp_root / "smart_clips" / batch_tag
    raw_dir.mkdir(parents=True, exist_ok=True)
    full_dir.mkdir(parents=True, exist_ok=True)
    smart_dir.mkdir(parents=True, exist_ok=True)

    workers = max(1, min(int(max_workers), 4))

    def _process_one(key: str) -> tuple[str, dict[str, Any]]:
        entry = catalog.get(key)
        if not isinstance(entry, Mapping):
            return key, {"key": key, "status": "error", "error": "catalog 中不存在该键"}

        freq = _entry_frequency(entry)
        safe_name = _safe_clip_relpath(key)
        smart_wav = smart_dir / f"{safe_name}.wav"
        full_wav = full_dir / f"{safe_name}.full.wav"
        local_rel = entry.get("path")
        src_path: Path | None = None
        source_kind = "local"
        source_url: str | None = None
        source_role: str | None = None
        downloaded_raw: Path | None = None

        if isinstance(local_rel, str) and local_rel.strip():
            cand = assets_root / local_rel
            if cand.is_file():
                src_path = cand

        try:
            if src_path is None:
                source_kind = "online"
                source_url, source_role = _pick_online_url(entry)
                if not source_url:
                    return key, {
                        "key": key,
                        "status": "error",
                        "sourceKind": "none",
                        "frequency": freq,
                        "error": "无本地文件且 online 无可用 URL",
                    }
                ext = Path(source_url.split("?", 1)[0]).suffix.lower() or ".mp3"
                downloaded_raw = raw_dir / f"{safe_name}{ext}"
                ok_dl, dl_err = _download_one(source_url, downloaded_raw)
                if not ok_dl:
                    return key, {
                        "key": key,
                        "status": "error",
                        "sourceKind": "online",
                        "sourceUrl": source_url,
                        "sourceRole": source_role,
                        "frequency": freq,
                        "error": f"下载失败: {dl_err}",
                    }
                src_path = downloaded_raw

            ok_dec, dec_err = decode_full_to_16k_wav(src_path, full_wav, ffmpeg_bin=ff_bin)
            if not ok_dec:
                return key, {
                    "key": key,
                    "status": "error",
                    "sourceKind": source_kind,
                    "sourceUrl": source_url,
                    "frequency": freq,
                    "error": f"全长解码失败: {dec_err}",
                }

            envelope = analyze_full_track_envelope(full_wav)
            clip_info = build_smart_clip_from_full_wav(full_wav, smart_wav, envelope)
            sem = semantics.get(key) if isinstance(semantics.get(key), Mapping) else {}
            return key, {
                "key": key,
                "status": "ok",
                "sourceKind": source_kind,
                "sourceRole": source_role or ("local" if source_kind == "local" else None),
                "frequency": freq,
                "currentIntensity": sem.get("intensity"),
                "currentTitleZh": sem.get("titleZh"),
                "currentSummary": sem.get("summary"),
                **envelope,
                **clip_info,
            }
        except Exception as exc:
            return key, {
                "key": key,
                "status": "error",
                "sourceKind": source_kind,
                "frequency": freq,
                "error": f"特征提取/切片异常: {exc}",
            }
        finally:
            # 单曲处理完毕立即释放大体积临时全长 WAV 与原始 MP3
            if full_wav.is_file():
                try:
                    full_wav.unlink()
                except OSError:
                    pass
            if not keep_raw and downloaded_raw is not None and downloaded_raw.is_file():
                try:
                    downloaded_raw.unlink()
                except OSError:
                    pass

    tracks: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(_process_one, k): k for k in keys}
        for fut in as_completed(futs):
            k, rec = fut.result()
            tracks[k] = rec

    # 清理空临时目录
    for d in (full_dir, raw_dir):
        if d.is_dir() and not keep_raw:
            shutil.rmtree(d, ignore_errors=True)

    ordered_tracks = {k: tracks[k] for k in sorted(tracks.keys())}
    ok_list = [v for v in ordered_tracks.values() if v.get("status") == "ok"]
    failures = [v for v in ordered_tracks.values() if v.get("status") != "ok"]
    steady_cnt = sum(1 for v in ok_list if v.get("clipMode") == "steady_peak_20s")
    contrast_cnt = sum(1 for v in ok_list if v.get("clipMode") == "contrast_dual_20.5s")

    out_features = wash_root / f"{batch_tag}_features.json"
    out_features.parent.mkdir(parents=True, exist_ok=True)
    report = {
        "schemaVersion": 2,
        "batchIndex": batch_index,
        "numBatches": num_batches,
        "summary": {
            "totalRequested": len(keys),
            "succeeded": len(ok_list),
            "failed": len(failures),
            "steadyCount": steady_cnt,
            "contrastDualCount": contrast_cnt,
        },
        "failures": failures,
        "tracks": ordered_tracks,
    }
    out_features.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def run_inspect_clip(
    *,
    key: str,
    start_sec: float,
    duration_sec: float,
    catalog_path: Path = DEFAULT_BGM_CATALOG,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    tmp_root: Path = DEFAULT_TMP_ROOT,
    repo_root: Path = REPO_ROOT,
    ffmpeg_bin: str | None = None,
) -> dict[str, Any]:
    """对单曲指定 [start_sec, start_sec + duration_sec] 重切 16kHz 单声道 WAV 供精准复听。"""
    _assert_safe_output_path(tmp_root, repo_root)
    ff_bin, fp_bin = _discover_ffmpeg(ffmpeg_bin)
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")).get("bgm") or {}
    entry = catalog.get(key)
    if not isinstance(entry, Mapping):
        raise KeyError(f"bgm_catalog.json 中找不到曲目：{key}")

    safe_name = _safe_clip_relpath(key)
    inspect_dir = tmp_root / "inspect"
    raw_dir = tmp_root / "raw" / "_inspect"
    inspect_dir.mkdir(parents=True, exist_ok=True)
    out_wav = inspect_dir / f"{safe_name}_{int(round(start_sec))}s_{int(round(duration_sec))}s.wav"

    local_rel = entry.get("path")
    src_path: Path | None = None
    downloaded_raw: Path | None = None
    if isinstance(local_rel, str) and local_rel.strip():
        cand = assets_root / local_rel
        if cand.is_file():
            src_path = cand

    try:
        if src_path is None:
            url, _ = _pick_online_url(entry)
            if not url:
                raise RuntimeError(f"曲目 {key} 无本地文件且无 online URL")
            ext = Path(url.split("?", 1)[0]).suffix.lower() or ".mp3"
            downloaded_raw = raw_dir / f"{safe_name}{ext}"
            ok_dl, dl_err = _download_one(url, downloaded_raw)
            if not ok_dl:
                raise RuntimeError(f"下载失败：{dl_err}")
            src_path = downloaded_raw

        ok_sl, src_dur, actual_start, sl_err = slice_to_20s_wav(
            src_path,
            out_wav,
            ffmpeg_bin=ff_bin,
            ffprobe_bin=fp_bin,
            explicit_start=start_sec,
            explicit_duration=duration_sec,
        )
        if not ok_sl:
            raise RuntimeError(f"重切失败：{sl_err}")
        ac = analyze_bgm_wav(out_wav)
        return {
            "key": key,
            "sourceDurationSec": round(src_dur, 2) if src_dur else None,
            "startSec": actual_start,
            "requestedDurationSec": duration_sec,
            "outWav": str(out_wav),
            "acoustics": ac,
        }
    finally:
        if downloaded_raw is not None and downloaded_raw.is_file():
            try:
                downloaded_raw.unlink()
            except OSError:
                pass


def detect_semantic_contradictions(
    tracks: Mapping[str, Mapping[str, Any]],
    semantics: Mapping[str, Mapping[str, Any]],
) -> dict[str, Any]:
    """对照现有 bgm_semantics.json 自动筛出伪 intense / 伪 calm / 高频配器声明曲。"""
    valid_ac = [t["acoustics"] for t in tracks.values() if isinstance(t.get("acoustics"), Mapping)]
    rms_vals = sorted(float(a["rmsDbfs"]) for a in valid_ac)
    onset_vals = sorted(float(a["onsetDensity"]) for a in valid_ac)
    dr_vals = sorted(float(a["dynamicRangeDb"]) for a in valid_ac)
    zcr_vals = sorted(float(a["zcrHz"]) for a in valid_ac)

    percentiles = {
        "rmsDbfs": {f"p{p}": round(_percentile(rms_vals, p), 2) for p in (10, 25, 35, 50, 65, 75, 90)},
        "onsetDensity": {f"p{p}": round(_percentile(onset_vals, p), 3) for p in (10, 25, 40, 50, 70, 75, 90)},
        "dynamicRangeDb": {f"p{p}": round(_percentile(dr_vals, p), 2) for p in (10, 25, 50, 75, 90)},
        "zcrHz": {f"p{p}": round(_percentile(zcr_vals, p), 1) for p in (10, 25, 50, 75, 90)},
    }

    p35_rms = percentiles["rmsDbfs"]["p35"]
    p40_onset = percentiles["onsetDensity"]["p40"]
    p65_rms = percentiles["rmsDbfs"]["p65"]
    p75_onset = percentiles["onsetDensity"]["p75"]

    false_intense: list[dict[str, Any]] = []
    false_calm: list[dict[str, Any]] = []
    instrument_claims: list[dict[str, Any]] = []

    for key, rec in sorted(tracks.items()):
        ac = rec.get("acoustics")
        sem = semantics.get(key)
        if not isinstance(ac, Mapping) or not isinstance(sem, Mapping):
            continue
        inten = str(sem.get("intensity") or "")
        summary = str(sem.get("summary") or "")
        freq = int(rec.get("frequency") or 0)
        rms = float(ac["rmsDbfs"])
        onset = float(ac["onsetDensity"])

        base_row = {
            "key": key,
            "frequency": freq,
            "currentIntensity": inten,
            "currentMoods": list(sem.get("moods") or []),
            "currentSummary": summary,
            "rmsDbfs": rms,
            "peakDbfs": ac["peakDbfs"],
            "dynamicRangeDb": ac["dynamicRangeDb"],
            "onsetDensity": onset,
            "zcrHz": ac["zcrHz"],
        }

        if inten == "intense" and (rms <= p35_rms or rms < -19.5) and onset <= p40_onset:
            false_intense.append(
                {
                    **base_row,
                    "flagReason": f"intense 但低响度({rms}dBFS<=P35:{p35_rms})且低节奏({onset}/s<=P40:{p40_onset})",
                }
            )
        elif inten == "calm" and ((rms >= p65_rms and rms >= -14.5) or (onset >= p75_onset and onset >= 1.2)):
            false_calm.append(
                {
                    **base_row,
                    "flagReason": f"calm 但高响度({rms}dBFS)或高节奏密度({onset}/s)",
                }
            )

        hits = sorted(set(INSTRUMENT_STYLE_RE.findall(summary)))
        if hits:
            instrument_claims.append({**base_row, "claimedInstruments": hits})

    false_intense.sort(key=lambda r: (r["rmsDbfs"], r["onsetDensity"], -r["frequency"]))
    false_calm.sort(key=lambda r: (-r["rmsDbfs"], -r["onsetDensity"], -r["frequency"]))
    instrument_claims.sort(key=lambda r: (-r["frequency"], r["key"]))

    return {
        "percentiles": percentiles,
        "thresholds": {
            "falseIntenseRmsMax": p35_rms,
            "falseIntenseOnsetMax": p40_onset,
            "falseCalmRmsMin": p65_rms,
            "falseCalmOnsetMin": p75_onset,
        },
        "falseIntenseCount": len(false_intense),
        "falseCalmCount": len(false_calm),
        "totalIntensityContradictions": len(false_intense) + len(false_calm),
        "instrumentClaimCount": len(instrument_claims),
        "falseIntenseCandidates": false_intense,
        "falseCalmCandidates": false_calm,
        "instrumentClaimHighFreq": instrument_claims[:50],
    }


def run_bgm_audio_probe(
    *,
    catalog_path: Path = DEFAULT_BGM_CATALOG,
    semantics_path: Path = DEFAULT_BGM_SEMANTICS,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    tmp_root: Path = DEFAULT_TMP_ROOT,
    out_json: Path = DEFAULT_OUT_JSON,
    repo_root: Path = REPO_ROOT,
    ffmpeg_bin: str | None = None,
    max_workers: int = 4,
    only_keys: Sequence[str] | None = None,
    skip_download: bool = False,
) -> dict[str, Any]:
    """保留固定窗探针入口，兼容早期探针与单元测试。"""
    _assert_safe_output_path(tmp_root, repo_root)
    _assert_safe_output_path(out_json, repo_root)

    ff_bin, fp_bin = _discover_ffmpeg(ffmpeg_bin)
    catalog = json.loads(catalog_path.read_text(encoding="utf-8")).get("bgm") or {}
    semantics = json.loads(semantics_path.read_text(encoding="utf-8")) if semantics_path.is_file() else {}

    keys = sorted(only_keys) if only_keys else sorted(catalog.keys())
    raw_dir = tmp_root / "raw"
    clips_dir = tmp_root / "clips_20s"
    raw_dir.mkdir(parents=True, exist_ok=True)
    clips_dir.mkdir(parents=True, exist_ok=True)
    workers = max(1, min(int(max_workers), 4))

    def _process_one(key: str) -> tuple[str, dict[str, Any]]:
        entry = catalog.get(key)
        if not isinstance(entry, Mapping):
            return key, {"key": key, "status": "error", "error": "catalog 中不存在该键"}
        freq = _entry_frequency(entry)
        clip_path = clips_dir / f"{_safe_clip_relpath(key)}.wav"
        known_dur = (entry.get("durationMs") / 1000.0) if isinstance(entry.get("durationMs"), (int, float)) else None
        local_rel = entry.get("path")
        src_path: Path | None = None
        source_kind = "local"
        source_url: str | None = None
        source_role: str | None = None

        if isinstance(local_rel, str) and local_rel.strip():
            cand = assets_root / local_rel
            if cand.is_file():
                src_path = cand

        if src_path is None:
            source_kind = "online"
            source_url, source_role = _pick_online_url(entry)
            if not source_url:
                return key, {"key": key, "status": "error", "sourceKind": "none", "frequency": freq, "error": "无可用音频源"}
            ext = Path(source_url.split("?", 1)[0]).suffix.lower() or ".mp3"
            raw_path = raw_dir / f"{_safe_clip_relpath(key)}{ext}"
            if skip_download:
                if not raw_path.is_file():
                    return key, {"key": key, "status": "skipped", "sourceKind": "online", "frequency": freq, "error": "skip_download"}
            else:
                ok_dl, dl_err = _download_one(source_url, raw_path)
                if not ok_dl:
                    return key, {"key": key, "status": "error", "sourceKind": "online", "frequency": freq, "error": f"下载失败: {dl_err}"}
            src_path = raw_path

        ok_slice, src_dur, start_sec, slice_err = slice_to_20s_wav(
            src_path, clip_path, ffmpeg_bin=ff_bin, ffprobe_bin=fp_bin, known_duration_sec=known_dur
        )
        if not ok_slice:
            return key, {"key": key, "status": "error", "sourceKind": source_kind, "frequency": freq, "error": f"切片失败: {slice_err}"}
        ac = analyze_bgm_wav(clip_path)
        return key, {
            "key": key,
            "status": "ok",
            "sourceKind": source_kind,
            "sourceRole": source_role or ("local" if source_kind == "local" else None),
            "frequency": freq,
            "sourceDurationSec": round(src_dur, 2) if src_dur is not None else None,
            "clipStartSec": round(start_sec, 2),
            "clipRelPath": str(clip_path),
            "acoustics": ac,
        }

    tracks: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(_process_one, k): k for k in keys}
        for fut in as_completed(futs):
            k, rec = fut.result()
            tracks[k] = rec

    ordered_tracks = {k: tracks[k] for k in sorted(tracks.keys())}
    ok_tracks = {k: v for k, v in ordered_tracks.items() if v.get("status") == "ok"}
    failures = [v for v in ordered_tracks.values() if v.get("status") != "ok"]
    contradictions = detect_semantic_contradictions(ok_tracks, semantics)

    report = {
        "schemaVersion": 1,
        "summary": {
            "totalRequested": len(keys),
            "succeeded": len(ok_tracks),
            "failed": len(failures),
            "localCount": sum(1 for v in ok_tracks.values() if v.get("sourceKind") == "local"),
            "onlineCount": sum(1 for v in ok_tracks.values() if v.get("sourceKind") == "online"),
            "falseIntenseCount": contradictions["falseIntenseCount"],
            "falseCalmCount": contradictions["falseCalmCount"],
            "totalIntensityContradictions": contradictions["totalIntensityContradictions"],
            "instrumentClaimCount": contradictions["instrumentClaimCount"],
        },
        "percentiles": contradictions["percentiles"],
        "thresholds": contradictions["thresholds"],
        "contradictions": {
            "falseIntenseCandidates": contradictions["falseIntenseCandidates"],
            "falseCalmCandidates": contradictions["falseCalmCandidates"],
            "instrumentClaimHighFreq": contradictions["instrumentClaimHighFreq"],
        },
        "failures": failures,
        "tracks": ordered_tracks,
    }
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BGM 全曲包络扫描、特征驱动智能切片与单曲复听工具")
    parser.add_argument("--catalog", type=Path, default=DEFAULT_BGM_CATALOG)
    parser.add_argument("--semantics", type=Path, default=DEFAULT_BGM_SEMANTICS)
    parser.add_argument("--assets-root", type=Path, default=DEFAULT_ASSETS_ROOT)
    parser.add_argument("--tmp-root", type=Path, default=DEFAULT_TMP_ROOT)
    parser.add_argument("--out-json", type=Path, default=DEFAULT_OUT_JSON)
    parser.add_argument("--wash-root", type=Path, default=DEFAULT_WASH_ROOT)
    parser.add_argument("--ffmpeg-bin", type=str, default=None, help="显式指定 ffmpeg 可执行文件路径")
    parser.add_argument("--max-workers", type=int, default=4, help="并发数（上限 4，保护跨系统挂载盘 I/O）")
    parser.add_argument("--batch-index", type=int, default=None, help="智能洗牌批次编号 1..N（启用全曲包络+特征切片模式）")
    parser.add_argument("--num-batches", type=int, default=5, help="总批次数（默认 5，每批约 59 首）")
    parser.add_argument("--inspect-key", type=str, default=None, help="单曲指定秒数重切复听")
    parser.add_argument("--start", type=float, default=0.0, help="配合 --inspect-key 的起始秒数")
    parser.add_argument("--duration", type=float, default=20.0, help="配合 --inspect-key 的截取秒数")
    parser.add_argument("--keys", type=str, default=None, help="可选：逗号分隔的子集曲目键")
    parser.add_argument("--skip-download", action="store_true", help="仅固定窗模式有效")
    args = parser.parse_args(argv)

    t0 = time.time()
    if args.inspect_key:
        res = run_inspect_clip(
            key=args.inspect_key.strip(),
            start_sec=args.start,
            duration_sec=args.duration,
            catalog_path=args.catalog,
            assets_root=args.assets_root,
            tmp_root=args.tmp_root,
            ffmpeg_bin=args.ffmpeg_bin,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0

    only_keys = [k.strip() for k in args.keys.split(",") if k.strip()] if args.keys else None
    if args.batch_index is not None:
        report = run_smart_wash_batch(
            batch_index=args.batch_index,
            num_batches=args.num_batches,
            catalog_path=args.catalog,
            semantics_path=args.semantics,
            assets_root=args.assets_root,
            tmp_root=args.tmp_root,
            wash_root=args.wash_root,
            ffmpeg_bin=args.ffmpeg_bin,
            max_workers=args.max_workers,
            only_keys=only_keys,
        )
        elapsed = time.time() - t0
        s = report["summary"]
        print(
            f"[bgm-smart-wash] batch_{args.batch_index:02d}/{args.num_batches:02d} DONE in {elapsed:.1f}s: "
            f"ok={s['succeeded']}/{s['totalRequested']} failed={s['failed']} | "
            f"steady={s['steadyCount']} contrastDual={s['contrastDualCount']}"
        )
        return 0

    report = run_bgm_audio_probe(
        catalog_path=args.catalog,
        semantics_path=args.semantics,
        assets_root=args.assets_root,
        tmp_root=args.tmp_root,
        out_json=args.out_json,
        ffmpeg_bin=args.ffmpeg_bin,
        max_workers=args.max_workers,
        only_keys=only_keys,
        skip_download=args.skip_download,
    )
    elapsed = time.time() - t0
    s = report["summary"]
    print(
        f"[bgm-audio-probe] DONE in {elapsed:.1f}s: "
        f"ok={s['succeeded']}/{s['totalRequested']} failed={s['failed']} "
        f"(local={s['localCount']}, online={s['onlineCount']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
