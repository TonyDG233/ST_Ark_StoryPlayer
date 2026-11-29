"""SFX 行为锚点与伴随演出上下文提取器（对齐 ``docs/DATA_SCHEMAS.md`` §13.5 与 §17）。

数据源：
- ``data/generated/sfx_catalog.json``（本地+在线 1,338 条 + 仅线上 missing 248 条，含 ``durationMs``、``storyKeys``、``container``、频次）
- ``reference/game_assets/1_stories``（只读剧本，以 ``[PlaySound]`` 为锚点抽取前后 3–5 行内的伴随演出指令与共现模式）

隔离红线：
- 上下文与 prompt 仅允许写入 ``reference/tagging_tasks/sfx/``（已 gitignore）；
- 严禁向 ``data/`` 目录写入任何含剧本台词的上下文文件。
"""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
import re
import struct
import sys
from typing import Any, Mapping, Sequence
import wave

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from arkpipe.story_scan import (  # noqa: E402
    SPEAKER_RE,
    chapter_of,
    iter_commands,
    iter_story_files,
    parse_args,
    read_text,
    strip_commands,
)
from tagging.story_titles import resolve_story_meta  # noqa: E402

DEFAULT_STORIES = Path("reference/game_assets/1_stories")
DEFAULT_ASSETS_ROOT = Path("reference/game_assets")
DEFAULT_SFX_CATALOG = Path("data/generated/sfx_catalog.json")
DEFAULT_PROMPTS_DIR = Path("reference/tagging_tasks/sfx/prompts")
DEFAULT_PILOT_OUT = Path("reference/tagging_tasks/sfx/pilot_30/pilot_context.json")
MAX_WAV_WORKERS = 4


def analyze_wav_acoustics(wav_path: Path) -> dict[str, Any] | None:
    """使用 Python 标准库 wave + struct 提取单条 WAV 客观物理声学指纹。

    返回字段（绝不进入 data/，仅写 reference/tagging_tasks/sfx/ 上下文）：
    - durationMs: 真实波形时长（毫秒）
    - rmsDbfs: 整体均方根响度（dBFS，<= 0）
    - peakDbfs: 峰值电平（dBFS，<= 0）
    - crestFactor: 峰值/均值比（高值=瞬态劈砍/爆炸/撞击，低值=平稳环境铺底）
    - tailEnergyRatio: 末尾 15% RMS 与主体 70% RMS 之比（高值=平切可循环，低值=自然衰减余韵）
    - zcrHz: 过零率代理频率（Hz，高值=清脆金属/电音/风沙/尖啸，低值=低频轰鸣/闷响/心跳）
    """
    if not wav_path.is_file():
        return None
    try:
        with wave.open(str(wav_path), "rb") as wf:
            nchannels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            framerate = wf.getframerate()
            nframes = wf.getnframes()
            if nframes <= 0 or framerate <= 0 or sampwidth not in (1, 2, 3, 4):
                return None
            raw = wf.readframes(nframes)
    except (wave.Error, OSError, EOFError):
        return None

    # 为防止极长文件慢算，保持单声道下采样到 <= 48,000 点（保留足够精度分析能量/过零率）
    stride_frames = max(1, nframes // 48000)
    frame_bytes = nchannels * sampwidth
    max_val = float((1 << (8 * sampwidth - 1)) if sampwidth > 1 else 128)
    samples: list[float] = []

    if sampwidth == 2:
        fmt = f"<{nchannels}h"
        for fi in range(0, nframes, stride_frames):
            off = fi * frame_bytes
            if off + frame_bytes > len(raw):
                break
            ch_vals = struct.unpack_from(fmt, raw, off)
            samples.append(sum(ch_vals) / (nchannels * max_val))
    elif sampwidth == 1:
        for fi in range(0, nframes, stride_frames):
            off = fi * frame_bytes
            if off + frame_bytes > len(raw):
                break
            s = sum((raw[off + c] - 128) for c in range(nchannels))
            samples.append(s / (nchannels * max_val))
    elif sampwidth == 3:
        for fi in range(0, nframes, stride_frames):
            off = fi * frame_bytes
            if off + frame_bytes > len(raw):
                break
            acc = 0.0
            for c in range(nchannels):
                b0, b1, b2 = raw[off + c * 3 : off + c * 3 + 3]
                val = b0 | (b1 << 8) | (b2 << 16)
                if val & 0x800000:
                    val -= 0x1000000
                acc += val
            samples.append(acc / (nchannels * max_val))
    else:  # 32-bit signed PCM
        fmt = f"<{nchannels}i"
        for fi in range(0, nframes, stride_frames):
            off = fi * frame_bytes
            if off + frame_bytes > len(raw):
                break
            ch_vals = struct.unpack_from(fmt, raw, off)
            samples.append(sum(ch_vals) / (nchannels * max_val))

    n = len(samples)
    if n == 0:
        return None

    sq_sum = 0.0
    peak = 0.0
    zc = 0
    prev = samples[0]
    for x in samples:
        ax = abs(x)
        if ax > peak:
            peak = ax
        sq_sum += x * x
        if (x >= 0.0) != (prev >= 0.0):
            zc += 1
        prev = x

    rms = math.sqrt(sq_sum / n)
    rms_dbfs = round(20.0 * math.log10(max(rms, 1e-6)), 2)
    peak_dbfs = round(20.0 * math.log10(max(peak, 1e-6)), 2)
    crest = round(peak / max(rms, 1e-6), 2)

    # 尾段 15% vs 主体 70%（15%..85%）能量比
    i1 = max(1, int(n * 0.15))
    i2 = max(i1 + 1, int(n * 0.85))
    body_slice = samples[i1:i2]
    tail_slice = samples[i2:]
    body_rms = math.sqrt(sum(v * v for v in body_slice) / max(1, len(body_slice)))
    tail_rms = math.sqrt(sum(v * v for v in tail_slice) / max(1, len(tail_slice)))
    tail_ratio = round(tail_rms / max(body_rms, 1e-6), 3)

    duration_sec = nframes / float(framerate)
    eff_rate = framerate / float(stride_frames)
    # 半周期过零率 -> 近似主频代理 Hz = zc / (2 * effective_duration)
    zcr_hz = round((zc / max(1, n - 1)) * eff_rate * 0.5, 1)

    return {
        "durationMs": int(round(duration_sec * 1000)),
        "rmsDbfs": rms_dbfs,
        "peakDbfs": peak_dbfs,
        "crestFactor": crest,
        "tailEnergyRatio": tail_ratio,
        "zcrHz": zcr_hz,
    }


def extract_acoustics_batch(
    sfx_map: Mapping[str, Mapping[str, Any]],
    target_keys: Sequence[str],
    *,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    max_workers: int = MAX_WAV_WORKERS,
) -> dict[str, dict[str, Any] | None]:
    """受控并发（<=4 路）提取目标 SFX 的本地 WAV 物理声学指纹。"""
    workers = max(1, min(int(max_workers), MAX_WAV_WORKERS))
    work: list[tuple[str, Path]] = []
    out: dict[str, dict[str, Any] | None] = {}
    for k in target_keys:
        rel = (sfx_map.get(k) or {}).get("path")
        if isinstance(rel, str) and rel.strip():
            work.append((k, assets_root / rel))
        else:
            out[k] = None
    if not work:
        return out
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [(k, pool.submit(analyze_wav_acoustics, p)) for k, p in work]
        for k, fut in futs:
            out[k] = fut.result()
    return out

_PLAYSOUND_CMDS = frozenset({"playsound"})
_STAGING_CMDS = frozenset(
    {
        "camerashake",
        "blocker",
        "character",
        "charslot",
        "characteraction",
        "charactercutin",
        "background",
        "backgroundtween",
        "bgeffect",
        "effect",
        "createeffect",
        "playanim",
        "cameraeffect",
        "curtain",
        "image",
        "imagetween",
        "cgitem",
        "stopsound",
        "playmusic",
        "stopmusic",
    }
)
_WINDOW = 4
_MAX_SAMPLES = 6


def _assert_not_under_data(path: Path, repo_root: Path) -> None:
    resolved = path.resolve()
    data_dir = (repo_root / "data").resolve()
    try:
        resolved.relative_to(data_dir)
    except ValueError:
        return
    raise ValueError(f"隔离红线：SFX 上下文与 prompt 严禁写入 data/ 目录：{path}")


def normalize_sfx_token(raw: str) -> str:
    return raw.strip().strip('"').strip("'").lstrip("$").lower()


def load_all_sfx_catalog(sfx_catalog_path: Path = DEFAULT_SFX_CATALOG) -> dict[str, dict[str, Any]]:
    """合并 sfx_catalog.json 的本地/线上条目与 missing（online-only）条目，返回统一字典。"""
    doc = json.loads(sfx_catalog_path.read_text(encoding="utf-8"))
    out: dict[str, dict[str, Any]] = {}
    for key, entry in (doc.get("sfx") or {}).items():
        freq_obj = entry.get("frequency")
        freq_int = int(freq_obj.get("key") or 0) if isinstance(freq_obj, Mapping) else int(freq_obj or 0)
        out[key] = {
            "key": key,
            "availability": entry.get("availability") or "local+online",
            "durationMs": entry.get("durationMs"),
            "frequency": freq_int,
            "storyKeys": list(entry.get("storyKeys") or []),
            "container": entry.get("container"),
            "path": entry.get("path"),
            "chapters": list(entry.get("chapters") or []),
        }
    for m in doc.get("missing") or []:
        mid = m.get("id")
        if not isinstance(mid, str) or not mid or mid in out:
            continue
        out[mid] = {
            "key": mid,
            "availability": m.get("availability") or "online-only",
            "durationMs": None,
            "frequency": int(m.get("frequency") or 0),
            "storyKeys": [],
            "container": m.get("container"),
            "path": None,
            "chapters": [],
        }
    return out


def build_sfx_token_index(sfx_entries: Mapping[str, Mapping[str, Any]]) -> dict[str, str]:
    """构建剧本 key / storyKeys 别名 -> sfx_catalog 规范 key 的查找表。"""
    idx: dict[str, str] = {}
    for key in sorted(sfx_entries):
        idx[normalize_sfx_token(key)] = key
    for key, entry in sorted(sfx_entries.items()):
        for alias in entry.get("storyKeys") or []:
            if isinstance(alias, str) and alias.strip():
                idx.setdefault(normalize_sfx_token(alias), key)
        # 兼容 d_avg_xxx / d_gen_xxx 去前缀短名
        low = key.lower()
        for pref in ("d_avg_", "d_gen_", "d_amb_", "d_sp_"):
            if low.startswith(pref) and len(low) > len(pref):
                idx.setdefault(low[len(pref) :], key)
    return idx


def infer_loop_clue(key: str, duration_ms: int | None, loop_arg_hits: int, total_hits: int) -> dict[str, Any]:
    low = key.lower()
    name_loop_hint = (
        low.endswith(("_loop", "_lp", "flp", "_amb"))
        or "_amb_" in low
        or low.startswith(("d_amb_", "a_bat_", "a_env_", "amb_"))
        or "loop" in low
    )
    long_duration_hint = isinstance(duration_ms, int) and duration_ms >= 8000
    script_loop_ratio = round(loop_arg_hits / total_hits, 3) if total_hits > 0 else 0.0
    return {
        "nameLoopHint": name_loop_hint,
        "longDurationHint": long_duration_hint,
        "scriptLoopArgHits": loop_arg_hits,
        "scriptLoopRatio": script_loop_ratio,
        "suggestedLoopable": bool(name_loop_hint or script_loop_ratio >= 0.35 or (long_duration_hint and script_loop_ratio > 0)),
    }


def _extract_cmd_signature(name: str, args: Mapping[str, str]) -> str:
    cname = name.lower()
    if cname == "camerashake":
        s = args.get("xstrength") or args.get("ystrength") or ""
        return f"CameraShake(s={s})" if s else "CameraShake"
    if cname == "blocker":
        r = args.get("r")
        a = args.get("a")
        if r in ("1", "255") and a and a != "0":
            return "Blocker(flash_white_or_red)"
        return "Blocker(fade)"
    if cname == "characteraction":
        act = args.get("type") or ""
        return f"CharacterAction({act})" if act else "CharacterAction"
    if cname in ("bgeffect", "effect", "createeffect"):
        n = args.get("name") or ""
        return f"{name}({n})" if n else name
    if cname == "stopsound":
        return "StopSound"
    return name


def extract_sfx_contexts(
    target_keys: Sequence[str],
    *,
    stories_root: Path = DEFAULT_STORIES,
    sfx_catalog_path: Path = DEFAULT_SFX_CATALOG,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    max_samples: int = _MAX_SAMPLES,
    include_acoustics: bool = True,
    max_wav_workers: int = MAX_WAV_WORKERS,
) -> dict[str, dict[str, Any]]:
    """单遍扫描剧本目录 + 提取本地 WAV 物理声学指纹。"""
    sfx_map = load_all_sfx_catalog(sfx_catalog_path)
    token_index = build_sfx_token_index(sfx_map)

    targets = list(dict.fromkeys(target_keys))
    unknown = [k for k in targets if k not in sfx_map]
    if unknown:
        raise KeyError(f"未知 SFX key（不在 sfx_catalog.json 中）：{unknown}")
    target_set = set(targets)
    scan_all = len(target_set) >= len(sfx_map) * 0.5

    # 预计算目标相关反向 token（用于局部子集快速文本预筛；全量扫描跳过预筛避免 O(N*M) 开销）
    all_search_tokens: list[str] = []
    if not scan_all:
        target_tokens: dict[str, set[str]] = {k: set() for k in targets}
        for tok, mapped in token_index.items():
            if mapped in target_set:
                target_tokens[mapped].add(tok)
        all_search_tokens = sorted({tok for toks in target_tokens.values() for tok in toks if len(tok) >= 3})

    stats: dict[str, dict[str, Any]] = {
        k: {
            "scriptHitCount": 0,
            "loopArgHits": 0,
            "channels": Counter(),
            "stagingCooccur": Counter(),
            "coPlaySounds": Counter(),
            "stories": Counter(),
            "samples": [],
            "seenStories": set(),
        }
        for k in targets
    }

    info_briefs = stories_root / "info_briefs"
    briefs_root = info_briefs if info_briefs.is_dir() else None

    if stories_root.is_dir():
        for path in iter_story_files(stories_root):
            text = read_text(path)
            low = text.lower()
            if "playsound" not in low:
                continue
            if all_search_tokens and not any(tok in low for tok in all_search_tokens):
                continue

            raw_lines = text.splitlines()
            parsed: list[dict[str, Any]] = []
            hits: list[tuple[int, str, dict[str, str]]] = []

            for idx, raw in enumerate(raw_lines):
                cmds = list(iter_commands(raw))
                line_staging: list[str] = []
                line_sounds: list[str] = []
                for cmd in cmds:
                    cname = cmd.name.lower()
                    cargs = parse_args(cmd.args)
                    if cname in _PLAYSOUND_CMDS:
                        raw_key = cargs.get("key") or ""
                        norm = normalize_sfx_token(raw_key)
                        mapped = token_index.get(norm)
                        if mapped:
                            line_sounds.append(mapped)
                            if mapped in target_set:
                                hits.append((idx, mapped, cargs))
                    elif cname in _STAGING_CMDS:
                        line_staging.append(_extract_cmd_signature(cmd.name, cargs))

                plain = strip_commands(raw).strip()
                m_spk = SPEAKER_RE.match(raw.strip())
                if m_spk:
                    spk_name = m_spk.group(1).strip()
                    plain = f"{spk_name}: {plain}" if plain else spk_name
                parsed.append(
                    {
                        "staging": line_staging,
                        "sounds": line_sounds,
                        "plain": plain,
                    }
                )

            if not hits:
                continue

            chap = chapter_of(path)
            story_meta = resolve_story_meta(chap, info_briefs_root=briefs_root)
            story_title = str((story_meta.get("storyTitle") if isinstance(story_meta, Mapping) else None) or chap)

            for hit_idx, skey, cargs in hits:
                st = stats[skey]
                st["scriptHitCount"] += 1
                if str(cargs.get("loop") or "").strip().lower() == "true":
                    st["loopArgHits"] += 1
                ch = cargs.get("channel")
                if ch:
                    st["channels"][ch] += 1
                st["stories"][story_title] += 1

                lo = max(0, hit_idx - _WINDOW)
                hi = min(len(parsed), hit_idx + _WINDOW + 1)
                win_staging: list[str] = []
                win_lines: list[str] = []
                for j in range(lo, hi):
                    for sig in parsed[j]["staging"]:
                        st["stagingCooccur"][sig] += 1
                        if sig not in win_staging:
                            win_staging.append(sig)
                    for other_s in parsed[j]["sounds"]:
                        if other_s != skey:
                            st["coPlaySounds"][other_s] += 1
                    p_txt = parsed[j]["plain"]
                    if p_txt:
                        marker = ">> " if j == hit_idx else "   "
                        win_lines.append(f"{marker}{p_txt[:90]}")

                if len(st["samples"]) < max_samples and (
                    story_title not in st["seenStories"] or len(st["samples"]) < 2
                ):
                    st["seenStories"].add(story_title)
                    st["samples"].append(
                        {
                            "story": story_title,
                            "chapter": chap,
                            "loopArg": str(cargs.get("loop") or "").lower() == "true",
                            "staging": win_staging[:8],
                            "snippet": win_lines[:7],
                        }
                    )

    acoustics_map = (
        extract_acoustics_batch(
            sfx_map,
            targets,
            assets_root=assets_root,
            max_workers=max_wav_workers,
        )
        if include_acoustics
        else {k: None for k in targets}
    )

    result: dict[str, dict[str, Any]] = {}
    for skey in targets:
        meta = sfx_map[skey]
        st = stats[skey]
        ac = acoustics_map.get(skey)
        dur = ac["durationMs"] if isinstance(ac, Mapping) else meta["durationMs"]
        loop_clue = infer_loop_clue(
            skey,
            dur,
            st["loopArgHits"],
            st["scriptHitCount"],
        )
        if isinstance(ac, Mapping):
            # 声学尾段与波峰因数辅助修正循环判断
            if ac["tailEnergyRatio"] >= 0.55 and ac["crestFactor"] <= 5.5 and ac["durationMs"] >= 3500:
                loop_clue["acousticLoopHint"] = True
            else:
                loop_clue["acousticLoopHint"] = False
        result[skey] = {
            "key": skey,
            "availability": meta["availability"],
            "durationMs": dur,
            "catalogFrequency": meta["frequency"],
            "storyKeys": meta["storyKeys"],
            "container": meta["container"],
            "acoustics": ac,
            "scriptHitCount": st["scriptHitCount"],
            "loopClue": loop_clue,
            "topChannels": st["channels"].most_common(4),
            "topStagingCommands": st["stagingCooccur"].most_common(10),
            "topCoPlaySounds": st["coPlaySounds"].most_common(6),
            "topStories": st["stories"].most_common(6),
            "samples": st["samples"],
        }
    return result


def write_sfx_context_outputs(
    contexts: Mapping[str, Mapping[str, Any]],
    *,
    out_json: Path,
    prompts_dir: Path,
    repo_root: Path | None = None,
) -> None:
    root = repo_root or Path(__file__).resolve().parents[3]
    _assert_not_under_data(out_json, root)
    _assert_not_under_data(prompts_dir, root)

    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(contexts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    prompts_dir.mkdir(parents=True, exist_ok=True)
    digest_lines = ["# SFX 行为锚点与伴随演出上下文摘要（仅限 reference/ 隔离区）", ""]
    for skey, ctx in contexts.items():
        lc = ctx["loopClue"]
        stag = ", ".join(f"{k}({v})" for k, v in ctx["topStagingCommands"][:6]) or "-"
        co = ", ".join(f"{k}({v})" for k, v in ctx["topCoPlaySounds"][:4]) or "-"
        digest_lines.append(
            f"## {skey} | freq={ctx['catalogFrequency']} | hits={ctx['scriptHitCount']} | "
            f"dur={ctx['durationMs']}ms | avail={ctx['availability']} | loopHint={lc['suggestedLoopable']} "
            f"(name={lc['nameLoopHint']}, scriptLoop={lc['scriptLoopArgHits']}/{ctx['scriptHitCount']})"
        )
        digest_lines.append(f"- storyKeys={ctx['storyKeys']} | container={ctx['container']}")
        ac = ctx.get("acoustics")
        if isinstance(ac, Mapping):
            digest_lines.append(
                f"- 物理声学指纹: rms={ac['rmsDbfs']}dBFS | peak={ac['peakDbfs']}dBFS | "
                f"crest={ac['crestFactor']} | tailRatio={ac['tailEnergyRatio']} | zcr={ac['zcrHz']}Hz"
            )
        digest_lines.append(f"- 伴随演出指令: {stag}")
        digest_lines.append(f"- 共现音效: {co}")
        for sm in ctx["samples"][:2]:
            digest_lines.append(f"- 样例 [{sm['story']}] (loop={sm['loopArg']}, staging={sm['staging'][:4]}):")
            for ln in sm["snippet"][:4]:
                digest_lines.append(f"    {ln}")
        digest_lines.append("")
    (prompts_dir / "sfx_context_digest.md").write_text("\n".join(digest_lines), encoding="utf-8")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="提取 SFX 行为锚点与物理声学指纹上下文")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--keys", nargs="+", help="目标 SFX key 列表")
    group.add_argument("--all", action="store_true", help="提取全量 1,586 条 SFX 上下文与声学指纹")
    parser.add_argument("--stories", type=Path, default=DEFAULT_STORIES)
    parser.add_argument("--assets", type=Path, default=DEFAULT_ASSETS_ROOT)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_SFX_CATALOG)
    parser.add_argument("--out", type=Path, default=DEFAULT_PILOT_OUT)
    parser.add_argument("--prompts-dir", type=Path, default=DEFAULT_PROMPTS_DIR)
    parser.add_argument("--no-acoustics", action="store_true")
    parser.add_argument("--max-samples", type=int, default=_MAX_SAMPLES)
    args = parser.parse_args(argv)

    target_keys = sorted(load_all_sfx_catalog(args.catalog).keys()) if args.all else args.keys
    ctx = extract_sfx_contexts(
        target_keys,
        stories_root=args.stories,
        sfx_catalog_path=args.catalog,
        assets_root=args.assets,
        max_samples=args.max_samples,
        include_acoustics=not args.no_acoustics,
    )
    write_sfx_context_outputs(ctx, out_json=args.out, prompts_dir=args.prompts_dir)
    with_ac = sum(1 for v in ctx.values() if isinstance(v.get("acoustics"), Mapping))
    print(f"[sfx-context] extracted {len(ctx)} keys (acoustics={with_ac}) -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
