"""BGM 20 秒代表切片、物理声学指纹提取与语义矛盾筛查脚本（只读 data/，产物仅落 reference/tagging_tasks/）。

职责：
1. 读取 data/generated/bgm_catalog.json 全部 295 首 BGM（13 首本地 WAV + 282 首 PRTS online-only）；
2. 按需拉取 online MP3 至 reference/tagging_tasks/_tmp/online/bgm/raw/（支持断点续传、并发 <= 4、失败不崩溃）；
3. 通过 ffmpeg（支持 Linux ffmpeg 或经 --ffmpeg-bin/BGM_FFMPEG_BIN 指定的外部 ffmpeg，纯 WAV 亦支持标准库兜底）
   截取中段 20 秒代表片段（曲长 > 35s 取 12s–32s 避开淡入，否则取 0s–min(20s, dur)），
   转码为 16kHz 单声道 16-bit WAV 存入 reference/tagging_tasks/_tmp/online/bgm/clips_20s/<key>.wav；
4. 用纯 Python wave+struct 提取客观声学指纹：
   - rmsDbfs / peakDbfs / dynamicRangeDb (P95 - P20 分帧响度) / onsetDensity (每秒短时能量突增峰值) / zcrHz；
5. 对照 data/generated/bgm_semantics.json 自动筛查高危矛盾曲（伪 intense / 伪 calm / 高频配器声明曲），
   落盘至 reference/tagging_tasks/bgm/audio_probe/bgm_acoustics.json（绝不修改 data/generated/bgm_semantics.json）。
"""

from __future__ import annotations

import argparse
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


def _download_one(url: str, dest: Path, timeout_sec: float = 25.0, retries: int = 2) -> tuple[bool, str | None]:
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
                    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) ST_Ark_StoryPlayer-BgmProbe/1.0",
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
    """曲长 > 35s 取 12s–32s 避开淡入；否则从 0s 取至多 20s。"""
    if duration_sec is not None and duration_sec > 35.0:
        return 12.0, 20.0
    if duration_sec is not None and duration_sec > 0:
        return 0.0, min(20.0, duration_sec)
    return 0.0, 20.0


def _slice_wav_pure_python(src: Path, dest: Path, start_sec: float, dur_sec: float, target_sr: int = 16000) -> None:
    """无 ffmpeg 时的本地 WAV 兜底切片（线性重采样至 16kHz 单声道 16-bit PCM）。"""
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

    n_samples = len(raw) // (2 * ch)
    if n_samples == 0:
        raise ValueError("切片后无有效采样帧")
    vals = struct.unpack(f"<{n_samples * ch}h", raw)
    if ch == 1:
        mono = vals
    else:
        mono = tuple(int(sum(vals[i * ch : (i + 1) * ch]) / ch) for i in range(n_samples))

    if sr == target_sr:
        out_samples = mono
    else:
        out_len = max(1, int(round(n_samples * target_sr / float(sr))))
        ratio = (n_samples - 1) / float(max(1, out_len - 1)) if out_len > 1 else 0.0
        out_list: list[int] = []
        for i in range(out_len):
            pos = i * ratio
            i0 = int(pos)
            i1 = min(n_samples - 1, i0 + 1)
            frac = pos - i0
            v = mono[i0] * (1.0 - frac) + mono[i1] * frac
            out_list.append(max(-32768, min(32767, int(round(v)))))
        out_samples = tuple(out_list)

    dest.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(dest), "wb") as out_wf:
        out_wf.setnchannels(1)
        out_wf.setsampwidth(2)
        out_wf.setframerate(target_sr)
        out_wf.writeframes(struct.pack(f"<{len(out_samples)}h", *out_samples))


def slice_to_20s_wav(
    src: Path,
    dest: Path,
    *,
    ffmpeg_bin: str | None,
    ffprobe_bin: str | None,
    known_duration_sec: float | None = None,
) -> tuple[bool, float | None, float, str | None]:
    """将输入音频裁为 20s 16kHz 单声道 16-bit WAV。返回 (ok, srcDurationSec, startSec, error)。"""
    dur_sec = known_duration_sec or _probe_duration_sec(src, ffprobe_bin, ffmpeg_bin)
    start_sec, clip_sec = compute_clip_window(dur_sec)

    if dest.is_file() and dest.stat().st_size > 4096:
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


def analyze_bgm_wav(wav_path: Path) -> dict[str, Any]:
    """用纯 Python wave+struct 提取 20s 切片的 5 维客观声学指纹。"""
    with wave.open(str(wav_path), "rb") as wf:
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sr <= 0 or n_frames <= 0 or sw != 2:
        raise ValueError(f"非法 WAV 格式：{wav_path} (ch={ch}, sw={sw}, sr={sr}, frames={n_frames})")

    total_vals = len(raw) // 2
    ints = struct.unpack(f"<{total_vals}h", raw)
    if ch == 1:
        samples = [v / 32768.0 for v in ints]
    else:
        n_m = total_vals // ch
        inv = 1.0 / (32768.0 * ch)
        samples = [sum(ints[i * ch : (i + 1) * ch]) * inv for i in range(n_m)]

    n = len(samples)
    dur_sec = n / float(sr)

    # 1. 全局 rmsDbfs / peakDbfs / zcrHz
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
    rms_dbfs = max(-96.0, 20.0 * math.log10(max(rms, 1e-5)))
    peak_dbfs = max(-96.0, 20.0 * math.log10(max(peak, 1e-5)))
    zcr_hz = zc / max(1e-6, 2.0 * dur_sec)

    # 2. dynamicRangeDb：200ms 分帧 RMS dBFS 的 P95 - P20
    frame_200 = max(1, int(sr * 0.2))
    frame_dbs: list[float] = []
    for off in range(0, n - frame_200 + 1, frame_200):
        seg = samples[off : off + frame_200]
        f_rms = math.sqrt(sum(x * x for x in seg) / frame_200)
        frame_dbs.append(max(-96.0, 20.0 * math.log10(max(f_rms, 1e-5))))
    non_silent = sorted(d for d in frame_dbs if d > -85.0)
    db_pool = non_silent if len(non_silent) >= 5 else sorted(frame_dbs)
    dynamic_range_db = max(0.0, _percentile(db_pool, 95.0) - _percentile(db_pool, 20.0)) if db_pool else 0.0

    # 3. onsetDensity：50ms 帧短时对数能量正差分（半波整流 spectral/energy flux）局部峰值频次（次/秒）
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

        # 伪 intense：标为 intense，但响度偏低（<= P35 或 < -19.5）且节奏突增偏慢（<= P40）
        if inten == "intense" and (rms <= p35_rms or rms < -19.5) and onset <= p40_onset:
            false_intense.append(
                {
                    **base_row,
                    "flagReason": f"intense 但低响度({rms}dBFS<=P35:{p35_rms})且低节奏({onset}/s<=P40:{p40_onset})",
                }
            )
        # 伪 calm：标为 calm，但实测高响度（>= P65 且 >= -14.5）或高节奏密度（>= P75 且 >= 1.2/s）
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
        clip_path = clips_dir / f"{key}.wav"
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

        # 若切片已存在则直接跳过下载与裁切，支持断点复用
        if clip_path.is_file() and clip_path.stat().st_size > 4096:
            try:
                ac = analyze_bgm_wav(clip_path)
                return key, {
                    "key": key,
                    "status": "ok",
                    "cachedClip": True,
                    "sourceKind": "local" if src_path else "online",
                    "frequency": freq,
                    "clipRelPath": str(clip_path),
                    "acoustics": ac,
                }
            except Exception:
                try:
                    clip_path.unlink()
                except OSError:
                    pass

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
            raw_path = raw_dir / f"{key}{ext}"
            if skip_download:
                if not raw_path.is_file():
                    return key, {
                        "key": key,
                        "status": "skipped",
                        "sourceKind": "online",
                        "sourceUrl": source_url,
                        "frequency": freq,
                        "error": "skip_download 且本地无缓存",
                    }
            else:
                ok_dl, dl_err = _download_one(source_url, raw_path)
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
            src_path = raw_path

        ok_slice, src_dur, start_sec, slice_err = slice_to_20s_wav(
            src_path,
            clip_path,
            ffmpeg_bin=ff_bin,
            ffprobe_bin=fp_bin,
            known_duration_sec=known_dur,
        )
        if not ok_slice:
            return key, {
                "key": key,
                "status": "error",
                "sourceKind": source_kind,
                "sourceUrl": source_url,
                "sourceRole": source_role,
                "frequency": freq,
                "error": f"切片失败: {slice_err}",
            }

        try:
            ac = analyze_bgm_wav(clip_path)
        except Exception as exc:
            return key, {
                "key": key,
                "status": "error",
                "sourceKind": source_kind,
                "frequency": freq,
                "error": f"声学提取失败: {exc}",
            }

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
    parser = argparse.ArgumentParser(description="BGM 20s 切片、物理声学指纹扫描与语义矛盾筛查")
    parser.add_argument("--catalog", type=Path, default=DEFAULT_BGM_CATALOG)
    parser.add_argument("--semantics", type=Path, default=DEFAULT_BGM_SEMANTICS)
    parser.add_argument("--assets-root", type=Path, default=DEFAULT_ASSETS_ROOT)
    parser.add_argument("--tmp-root", type=Path, default=DEFAULT_TMP_ROOT)
    parser.add_argument("--out-json", type=Path, default=DEFAULT_OUT_JSON)
    parser.add_argument("--ffmpeg-bin", type=str, default=None, help="显式指定 ffmpeg 可执行文件路径")
    parser.add_argument("--max-workers", type=int, default=4, help="并发数（上限 4，保护 WSL2 /mnt/d/ I/O）")
    parser.add_argument("--keys", type=str, default=None, help="可选：逗号分隔的子集曲目键，用于局部调试")
    parser.add_argument("--skip-download", action="store_true", help="跳过网络下载，仅处理本地或已缓存音频")
    args = parser.parse_args(argv)

    only_keys = [k.strip() for k in args.keys.split(",") if k.strip()] if args.keys else None
    t0 = time.time()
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
        f"(local={s['localCount']}, online={s['onlineCount']}) | "
        f"falseIntense={s['falseIntenseCount']} falseCalm={s['falseCalmCount']} "
        f"instrumentClaims={s['instrumentClaimCount']} -> {args.out_json}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
