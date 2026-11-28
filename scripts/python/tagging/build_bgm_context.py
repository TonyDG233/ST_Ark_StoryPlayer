"""BGM 联合上下文提取器（剧本高频使用环境 + 背景语义 + 曲目元数据）。

数据源：
- ``data/generated/bgm_catalog.json``（曲名 ``displayName``、``bank``、``container``、频次）
- ``data/generated/background_semantics.json``（共现背景语义标签、地域与时段）
- ``reference/game_assets/1_stories``（只读剧本，单遍扫描指定 BGM 的高频章节、共现背景、演出特效与前后文摘录）

隔离红线：
- 剧本上下文与 prompt 仅允许写入 ``reference/tagging_tasks/bgm/``（已 gitignore）；
- 严禁向 ``data/`` 目录写入任何含剧本台词的上下文文件。
"""

from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import json
import re
import sys
from typing import Any, Iterable, Mapping, Sequence

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from arkpipe.normalize import normalize_id  # noqa: E402
from arkpipe.story_scan import (  # noqa: E402
    SPEAKER_RE,
    chapter_of,
    iter_commands,
    iter_story_files,
    parse_args,
    read_text,
    strip_commands,
)
from tagging.story_titles import ACTIVITY_META, resolve_story_meta  # noqa: E402

DEFAULT_STORIES = Path("reference/game_assets/1_stories")
DEFAULT_BGM_CATALOG = Path("data/generated/bgm_catalog.json")
DEFAULT_BG_SEMANTICS = Path("data/generated/background_semantics.json")
DEFAULT_PROMPTS_DIR = Path("reference/tagging_tasks/bgm/prompts")
DEFAULT_CONTEXT_OUT = Path("reference/tagging_tasks/bgm/pilot_20/pilot_context.json")

_MUSIC_PREFIXES = (
    "m_avg_",
    "m_dia_",
    "m_bat_",
    "m_sys3_",
    "m_sys_",
    "sys_",
)
_EFFECT_COMMANDS = frozenset(
    {
        "playsound",
        "camerashake",
        "bgeffect",
        "effect",
        "createeffect",
        "charactercutin",
        "playanim",
        "cameraeffect",
        "curtain",
        "blocker",
        "characteraction",
        "image",
        "cgitem",
    }
)
_ACT_CODE_RE = re.compile(
    r"(main_?\d+|act\d+(?:side|mini|d\d+)|a\d{3})", re.IGNORECASE
)
_BGM_WINDOW = 6
_MAX_SAMPLES = 6


def _assert_not_under_data(path: Path, repo_root: Path) -> None:
    resolved = path.resolve()
    data_dir = (repo_root / "data").resolve()
    try:
        resolved.relative_to(data_dir)
    except ValueError:
        return
    raise ValueError(
        f"隔离红线：BGM 上下文与 prompt 严禁写入 data/ 目录：{path}"
    )


def _catalog_freq(entry: Mapping[str, Any]) -> int:
    freq = entry.get("frequency")
    if isinstance(freq, int):
        return freq
    if isinstance(freq, Mapping):
        vals = [int(v) for v in freq.values() if isinstance(v, int)]
        return max(vals) if vals else 0
    return 0


def normalize_bgm_token(raw: str) -> str:
    text = raw.strip().strip('"').strip("'").lstrip("$").lower()
    for suffix in ("_intro", "_loop"):
        if text.endswith(suffix):
            text = text[: -len(suffix)]
            break
    return text


def build_token_index(bgm_entries: Mapping[str, Mapping[str, Any]]) -> dict[str, str]:
    """构建 剧本/容器 token -> bgm_catalog 规范 key 的映射表。"""
    index: dict[str, str] = {}
    # 1. 精确规范 key 最优先
    for key in sorted(bgm_entries):
        norm = normalize_bgm_token(key)
        index[key.lower()] = key
        index.setdefault(norm, key)

    # 2. 从 intro / loop / container stem 补齐别名映射
    for key, entry in sorted(bgm_entries.items()):
        for fld in ("intro", "loop", "key"):
            val = entry.get(fld)
            if isinstance(val, str) and val.strip():
                index.setdefault(normalize_bgm_token(val), key)
        container = entry.get("container")
        if isinstance(container, str) and container.strip():
            stem = container.replace("\\", "/").rsplit("/", 1)[-1]
            if stem.lower().endswith(".ab"):
                stem = stem[:-3]
            norm_stem = normalize_bgm_token(stem)
            index.setdefault(norm_stem, key)
            for prefix in _MUSIC_PREFIXES:
                if norm_stem.startswith(prefix) and len(norm_stem) > len(prefix):
                    index.setdefault(norm_stem[len(prefix) :], key)
                    break

    # 3. 剥前缀兜底
    for key in sorted(bgm_entries):
        norm = normalize_bgm_token(key)
        for prefix in _MUSIC_PREFIXES:
            if norm.startswith(prefix) and len(norm) > len(prefix):
                index.setdefault(norm[len(prefix) :], key)
                break
    return index


def resolve_bank_activity(bank: str | None, container: str | None) -> tuple[str | None, str | None]:
    """从 bank 或 container 路径推导所属活动中文名与地域。"""
    for src in (bank, container):
        if not isinstance(src, str) or not src:
            continue
        m = _ACT_CODE_RE.search(src.lower())
        if not m:
            continue
        code = m.group(1).lower()
        if code.startswith("main") and not code.startswith("main_"):
            digits = code[4:]
            code = f"main_{int(digits):02d}" if digits.isdigit() else code
        elif code.startswith("main_"):
            digits = code[5:]
            if digits.isdigit():
                code = f"main_{int(digits):02d}"
        if code in ACTIVITY_META:
            return ACTIVITY_META[code]
        # 兼容 act15d0d0 -> act15d0
        if code.endswith("d0") and code[:-2] in ACTIVITY_META:
            return ACTIVITY_META[code[:-2]]
    return None, None


def _safe_filename(key: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", key).strip("_") or "bgm"


def extract_bgm_contexts(
    target_keys: Sequence[str],
    *,
    stories_root: Path = DEFAULT_STORIES,
    bgm_catalog_path: Path = DEFAULT_BGM_CATALOG,
    bg_semantics_path: Path = DEFAULT_BG_SEMANTICS,
    max_samples: int = _MAX_SAMPLES,
) -> dict[str, dict[str, Any]]:
    """单遍扫描剧本目录，提取目标 BGM 列表的联合上下文。"""
    bgm_raw = json.loads(bgm_catalog_path.read_text(encoding="utf-8"))
    bgm_map: dict[str, dict[str, Any]] = bgm_raw.get("bgm", {})
    bg_sem: dict[str, dict[str, Any]] = (
        json.loads(bg_semantics_path.read_text(encoding="utf-8"))
        if bg_semantics_path.is_file()
        else {}
    )
    token_index = build_token_index(bgm_map)

    targets = list(dict.fromkeys(target_keys))
    unknown = [k for k in targets if k not in bgm_map]
    if unknown:
        raise KeyError(f"未知 BGM key（不在 bgm_catalog.json 中）：{unknown}")
    target_set = set(targets)

    # 预计算目标相关反向 token（用于快速文本预筛）
    target_tokens: dict[str, set[str]] = {k: set() for k in targets}
    for tok, mapped in token_index.items():
        if mapped in target_set:
            target_tokens[mapped].add(tok)
    all_search_tokens = sorted(
        {tok for toks in target_tokens.values() for tok in toks if len(tok) >= 3}
    )

    stats: dict[str, dict[str, Any]] = {
        k: {
            "scriptHitCount": 0,
            "chapters": Counter(),
            "stories": Counter(),
            "storyRegions": Counter(),
            "bgRegions": Counter(),
            "backgrounds": Counter(),
            "effects": Counter(),
            "sounds": Counter(),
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
            if "playmusic" not in low:
                continue
            if all_search_tokens and not any(tok in low for tok in all_search_tokens):
                continue

            raw_lines = text.splitlines()
            parsed_lines: list[dict[str, Any]] = []
            current_bg: str | None = None
            hit_indices: list[tuple[int, str]] = []

            for idx, raw in enumerate(raw_lines):
                cmds = list(iter_commands(raw))
                line_bgs: list[str] = []
                line_effects: list[str] = []
                line_sounds: list[str] = []
                matched_bgms: list[str] = []

                for cmd in cmds:
                    cname = cmd.name.lower()
                    cargs = parse_args(cmd.args)
                    if cname in ("background", "backgroundtween"):
                        img = cargs.get("image")
                        if img:
                            nid = normalize_id(img)
                            current_bg = nid
                            line_bgs.append(nid)
                    elif cname == "playmusic":
                        found_for_cmd: str | None = None
                        for arg_name in ("key", "intro"):
                            val = cargs.get(arg_name)
                            if not val:
                                continue
                            norm = normalize_bgm_token(val)
                            mapped = token_index.get(norm)
                            if mapped is None:
                                for prefix in _MUSIC_PREFIXES:
                                    if norm.startswith(prefix) and len(norm) > len(prefix):
                                        mapped = token_index.get(norm[len(prefix) :])
                                        if mapped:
                                            break
                            if mapped in target_set:
                                found_for_cmd = mapped
                                break
                        if found_for_cmd and found_for_cmd not in matched_bgms:
                            matched_bgms.append(found_for_cmd)
                    elif cname in _EFFECT_COMMANDS:
                        line_effects.append(cname)
                        if cname == "playsound":
                            skey = cargs.get("key")
                            if skey:
                                line_sounds.append(skey.lstrip("$").lower())

                dialogue = strip_commands(raw)
                speaker: str | None = None
                if dialogue:
                    sm = SPEAKER_RE.match(raw)
                    if sm:
                        speaker = sm.group(1).strip()

                parsed_lines.append(
                    {
                        "raw": raw,
                        "bg": current_bg,
                        "bgs": line_bgs,
                        "effects": line_effects,
                        "sounds": line_sounds,
                        "dialogue": dialogue,
                        "speaker": speaker,
                    }
                )
                for bgm_k in matched_bgms:
                    hit_indices.append((idx, bgm_k))

            if not hit_indices:
                continue

            rel_path = path.relative_to(stories_root).as_posix()
            chap = chapter_of(path)
            meta = resolve_story_meta(rel_path, info_briefs_root=briefs_root)
            st_title = meta.get("storyTitle") or chap
            st_stage = meta.get("stageTitle")
            st_region = meta.get("activityRegion")

            for idx, bgm_k in hit_indices:
                st = stats[bgm_k]
                st["scriptHitCount"] += 1
                st["chapters"][chap] += 1
                st["stories"][st_title] += 1
                if st_region:
                    st["storyRegions"][st_region] += 1

                win_start = max(0, idx - _BGM_WINDOW)
                win_end = min(len(parsed_lines), idx + _BGM_WINDOW + 1)
                win_bg = parsed_lines[idx]["bg"]
                win_effects: set[str] = set()
                win_sounds: set[str] = set()

                for item in parsed_lines[win_start:win_end]:
                    for bg_id in item["bgs"]:
                        st["backgrounds"][bg_id] += 1
                        if win_bg is None:
                            win_bg = bg_id
                    for eff in item["effects"]:
                        st["effects"][eff] += 1
                        win_effects.add(eff)
                    for snd in item["sounds"]:
                        st["sounds"][snd] += 1
                        win_sounds.add(snd)

                if win_bg and not parsed_lines[idx]["bgs"]:
                    st["backgrounds"][win_bg] += 1
                if win_bg and win_bg in bg_sem:
                    reg = bg_sem[win_bg].get("region")
                    if isinstance(reg, str) and reg and reg != "通用":
                        st["bgRegions"][reg] += 1

                if len(st["samples"]) < max_samples and rel_path not in st["seenStories"]:
                    st["seenStories"].add(rel_path)
                    excerpt: list[str] = []
                    for item in parsed_lines[win_start : min(len(parsed_lines), idx + 10)]:
                        d = item["dialogue"]
                        if not d:
                            continue
                        snip = d[:76] + "…" if len(d) > 76 else d
                        prefix = f"[{item['speaker']}] " if item["speaker"] else "[旁白] "
                        excerpt.append(f"{prefix}{snip}")
                        if len(excerpt) >= 5:
                            break
                    bg_info = bg_sem.get(win_bg or "") if win_bg else None
                    st["samples"].append(
                        {
                            "story": rel_path,
                            "chapter": chap,
                            "storyTitle": st_title,
                            "stageTitle": st_stage,
                            "activityRegion": st_region,
                            "line": idx + 1,
                            "background": win_bg,
                            "backgroundLabel": bg_info.get("label") if bg_info else None,
                            "backgroundRegion": bg_info.get("region") if bg_info else None,
                            "effects": sorted(win_effects),
                            "sounds": sorted(win_sounds)[:5],
                            "excerpt": excerpt,
                        }
                    )

    results: dict[str, dict[str, Any]] = {}
    for k in targets:
        meta = bgm_map[k]
        st = stats[k]
        bank = meta.get("bank") if isinstance(meta.get("bank"), str) else None
        container = meta.get("container") if isinstance(meta.get("container"), str) else None
        display_name = (
            meta.get("displayName")
            if isinstance(meta.get("displayName"), str) and meta.get("displayName")
            else None
        )
        bank_act, bank_reg = resolve_bank_activity(bank, container)

        co_bgs: list[dict[str, Any]] = []
        for bg_id, cnt in st["backgrounds"].most_common(10):
            info = bg_sem.get(bg_id) or {}
            co_bgs.append(
                {
                    "id": bg_id,
                    "count": cnt,
                    "label": info.get("label"),
                    "region": info.get("region"),
                    "timeOfDay": info.get("timeOfDay"),
                    "setting": info.get("setting"),
                    "keywords": (info.get("keywords") or [])[:6],
                }
            )

        combined_regions = Counter(st["storyRegions"]) + Counter(st["bgRegions"])
        if bank_reg:
            combined_regions[bank_reg] += 2

        results[k] = {
            "key": k,
            "displayName": display_name,
            "bank": bank,
            "container": container,
            "availability": meta.get("availability"),
            "catalogFrequency": _catalog_freq(meta),
            "scriptHitCount": st["scriptHitCount"],
            "bankActivity": bank_act,
            "bankRegion": bank_reg,
            "inferredRegions": [
                {"region": r, "score": c} for r, c in combined_regions.most_common(5)
            ],
            "topStories": [
                {"title": t, "count": c} for t, c in st["stories"].most_common(8)
            ],
            "topChapters": [
                {"chapter": ch, "count": c} for ch, c in st["chapters"].most_common(8)
            ],
            "cooccurringBackgrounds": co_bgs,
            "cooccurringEffects": [
                {"effect": e, "count": c} for e, c in st["effects"].most_common(10)
            ],
            "cooccurringSounds": [
                {"sound": s, "count": c} for s, c in st["sounds"].most_common(8)
            ],
            "samples": st["samples"],
        }
    return results


def render_prompt_markdown(ctx: Mapping[str, Any]) -> str:
    """渲染单曲隔离区 prompt Markdown（供人工或模型打标阅读，绝不入库）。"""
    lines = [
        f"# BGM 打标上下文：`{ctx['key']}`",
        "",
        "## 1. 元数据与活动归属",
        f"- **BGM Key**：`{ctx['key']}`",
        f"- **官方展示名（displayName）**：{ctx.get('displayName') or '（无）'}",
        f"- **Bank**：`{ctx.get('bank') or '（无）'}`",
        f"- **Container**：`{ctx.get('container') or '（无）'}`",
        f"- **目录频次 / 剧本命中**：{ctx.get('catalogFrequency', 0)} / {ctx.get('scriptHitCount', 0)}",
        f"- **Bank/路径推导活动**：{ctx.get('bankActivity') or '（无）'}（地域：{ctx.get('bankRegion') or '—'}）",
        "",
        "## 2. 高频使用剧情与地域分布",
    ]
    regions = ctx.get("inferredRegions") or []
    if regions:
        lines.append(
            "- **地域分布**："
            + "、".join(f"{r['region']}({r['score']})" for r in regions)
        )
    stories = ctx.get("topStories") or []
    if stories:
        lines.append(
            "- **高频剧情**："
            + "、".join(f"{s['title']}({s['count']})" for s in stories)
        )
    else:
        lines.append("- **高频剧情**：（剧本中未检出直接命中，需结合 bank/曲名判断）")

    lines.extend(["", "## 3. 共现背景语义（来自 `background_semantics.json`）"])
    bgs = ctx.get("cooccurringBackgrounds") or []
    if bgs:
        for b in bgs[:8]:
            lbl = b.get("label") or "（未标背景）"
            reg = b.get("region") or "—"
            tod = b.get("timeOfDay") or "—"
            kws = "、".join(b.get("keywords") or [])
            lines.append(f"- `{b['id']}` ×{b['count']}：{lbl} [{reg}/{tod}] ({kws})")
    else:
        lines.append("- （无共现背景记录）")

    effs = ctx.get("cooccurringEffects") or []
    snds = ctx.get("cooccurringSounds") or []
    lines.extend(["", "## 4. 伴随演出指令与音效"])
    if effs:
        lines.append(
            "- **高频指令**：" + "、".join(f"{e['effect']}({e['count']})" for e in effs)
        )
    if snds:
        lines.append(
            "- **共现音效**：" + "、".join(f"`{s['sound']}`({s['count']})" for s in snds)
        )
    if not effs and not snds:
        lines.append("- （无高频伴随特效）")

    lines.extend(["", "## 5. 剧本情景摘录（隔离区只读，严禁抄入 summary）"])
    samples = ctx.get("samples") or []
    if not samples:
        lines.append("- （无剧本摘录）")
    for idx, sp in enumerate(samples, 1):
        stage = f" / {sp['stageTitle']}" if sp.get("stageTitle") else ""
        bg_desc = sp.get("backgroundLabel") or sp.get("background") or "无背景"
        eff_str = ",".join(sp.get("effects") or []) or "无"
        lines.append(
            f"### 样例 {idx}：{sp['storyTitle']}{stage}（`{sp['story']}` L{sp['line']}）"
        )
        lines.append(f"- 背景：{bg_desc} ｜ 特效：{eff_str}")
        for ex in sp.get("excerpt") or []:
            lines.append(f"  - {ex}")
    lines.append("")
    return "\n".join(lines)


def write_bgm_contexts(
    contexts: Mapping[str, Mapping[str, Any]],
    *,
    prompts_dir: Path = DEFAULT_PROMPTS_DIR,
    context_out: Path | None = DEFAULT_CONTEXT_OUT,
    repo_root: Path = Path("."),
) -> list[Path]:
    """将联合上下文写入隔离区（严格校验不得落入 ``data/``）。"""
    _assert_not_under_data(prompts_dir, repo_root)
    if context_out is not None:
        _assert_not_under_data(context_out, repo_root)

    prompts_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for key, ctx in sorted(contexts.items()):
        p = prompts_dir / f"{_safe_filename(key)}.prompt.md"
        p.write_text(render_prompt_markdown(ctx), encoding="utf-8")
        written.append(p)

    if context_out is not None:
        context_out.parent.mkdir(parents=True, exist_ok=True)
        context_out.write_text(
            json.dumps(dict(sorted(contexts.items())), ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    return written


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="提取 BGM 剧本+元数据联合打标上下文")
    parser.add_argument(
        "--keys",
        nargs="+",
        required=True,
        help="要提取上下文的 BGM key 列表（可逗号或空格分隔）",
    )
    parser.add_argument("--stories", type=Path, default=DEFAULT_STORIES)
    parser.add_argument("--bgm-catalog", type=Path, default=DEFAULT_BGM_CATALOG)
    parser.add_argument("--bg-semantics", type=Path, default=DEFAULT_BG_SEMANTICS)
    parser.add_argument("--prompts-dir", type=Path, default=DEFAULT_PROMPTS_DIR)
    parser.add_argument("--out", type=Path, default=DEFAULT_CONTEXT_OUT)
    parser.add_argument("--max-samples", type=int, default=_MAX_SAMPLES)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    keys: list[str] = []
    for item in args.keys:
        for part in item.split(","):
            part = part.strip()
            if part:
                keys.append(part)
    contexts = extract_bgm_contexts(
        keys,
        stories_root=args.stories,
        bgm_catalog_path=args.bgm_catalog,
        bg_semantics_path=args.bg_semantics,
        max_samples=args.max_samples,
    )
    written = write_bgm_contexts(
        contexts,
        prompts_dir=args.prompts_dir,
        context_out=args.out,
    )
    print(
        f"[build-bgm-context] extracted={len(contexts)} prompts={len(written)} -> {args.out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
