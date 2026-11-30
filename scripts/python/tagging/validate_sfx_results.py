"""SFX 结构化语义结果硬校验器（对齐主线 §17 6 维契约）。

校验项：
- 顶层为纯 ``Record<sfxKey, SfxSemanticEntry>``，键必须存在于 ``sfx_catalog.json``（含 ``sfx`` 与 ``missing``）；
- 精确 6 字段：``category / nameZh / scenes / intensity / isLoopable / keywords``；
- ``category`` ∈ 8 类受控英文大类枚举：
  ``combat | arts_magic | movement | object | environment | comm_ui | body_voice | stinger``；
- ``nameZh``：3–10 字简明中文声效名，严禁含对话引号；
- ``scenes``：恰好 2–4 个非空去重典型触发动作/演出情境，严禁含对话引号；
- ``intensity`` ∈ ``calm | mid | intense``（与 BGM 三档强度枚举一致）；
- ``isLoopable``：严格 ``bool``；
- ``keywords``：恰好 3–6 个非空去重检索同义词/拟声词，严禁含对话引号。
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import sys
from typing import Any, Mapping, Sequence

DEFAULT_SFX_CATALOG = Path("data/generated/sfx_catalog.json")

MAX_PAIR_REUSE: int = 3
MAX_NAME_ZH_REUSE: int = 4
MAX_SCENES_REUSE: int = 3
MIN_UNIQUE_PAIR_RATIO: float = 0.80
CLONE_CLUSTER_THRESHOLD: int = 5
SINGLE_SCENE_WARNING_THRESHOLD: int = 10

REQUIRED_FIELDS: frozenset[str] = frozenset(
    {"category", "nameZh", "scenes", "intensity", "isLoopable", "keywords"}
)

VALID_CATEGORIES: frozenset[str] = frozenset(
    {
        "combat",
        "arts_magic",
        "movement",
        "object",
        "environment",
        "comm_ui",
        "body_voice",
        "stinger",
    }
)

VALID_INTENSITIES: frozenset[str] = frozenset({"calm", "mid", "intense"})
FORBIDDEN_QUOTE_CHARS: tuple[str, ...] = ("“", "”", '"', "「", "」", "『", "』")


@dataclass(frozen=True)
class SfxValidationError:
    sfx_key: str
    field: str
    message: str


def _contains_quote(text: str) -> bool:
    return any(ch in text for ch in FORBIDDEN_QUOTE_CHARS)


def load_sfx_key_pool(sfx_catalog_path: Path = DEFAULT_SFX_CATALOG) -> set[str]:
    if not sfx_catalog_path.is_file():
        return set()
    doc = json.loads(sfx_catalog_path.read_text(encoding="utf-8"))
    pool = set((doc.get("sfx") or {}).keys())
    for m in doc.get("missing") or []:
        mid = m.get("id")
        if isinstance(mid, str) and mid:
            pool.add(mid)
    return pool


def _validate_str_list(
    sfx_key: str,
    field: str,
    val: Any,
    *,
    min_len: int,
    max_len: int,
) -> list[SfxValidationError]:
    errs: list[SfxValidationError] = []
    if not isinstance(val, list):
        return [SfxValidationError(sfx_key, field, "必须为字符串数组")]
    if not (min_len <= len(val) <= max_len):
        errs.append(SfxValidationError(sfx_key, field, f"长度必须在 {min_len}–{max_len} 之间，当前 {len(val)}"))
    seen: set[str] = set()
    for idx, item in enumerate(val):
        if not isinstance(item, str) or not item.strip():
            errs.append(SfxValidationError(sfx_key, f"{field}[{idx}]", "元素必须为非空字符串"))
            continue
        cleaned = item.strip()
        if cleaned != item:
            errs.append(SfxValidationError(sfx_key, f"{field}[{idx}]", "元素不得含首尾空白"))
        if cleaned in seen:
            errs.append(SfxValidationError(sfx_key, f"{field}[{idx}]", f"存在重复项：{cleaned}"))
        seen.add(cleaned)
        if _contains_quote(cleaned):
            errs.append(SfxValidationError(sfx_key, f"{field}[{idx}]", "严禁包含对话引号"))
    return errs


def validate_sfx_entry(sfx_key: str, entry: Any) -> list[SfxValidationError]:
    if not isinstance(entry, Mapping):
        return [SfxValidationError(sfx_key, "$", "条目必须为 JSON 对象")]

    errs: list[SfxValidationError] = []
    keys = set(entry.keys())
    missing = sorted(REQUIRED_FIELDS - keys)
    extra = sorted(keys - REQUIRED_FIELDS)
    if missing:
        errs.append(SfxValidationError(sfx_key, "$", f"缺少必填字段：{missing}"))
    if extra:
        errs.append(SfxValidationError(sfx_key, "$", f"存在未定义字段：{extra}"))

    cat = entry.get("category")
    if not isinstance(cat, str) or cat not in VALID_CATEGORIES:
        errs.append(SfxValidationError(sfx_key, "category", f"非法 category：{cat!r}"))

    name_zh = entry.get("nameZh")
    if not isinstance(name_zh, str) or not name_zh.strip():
        errs.append(SfxValidationError(sfx_key, "nameZh", "必须为非空字符串"))
    else:
        n_clean = name_zh.strip()
        if n_clean != name_zh:
            errs.append(SfxValidationError(sfx_key, "nameZh", "不得含首尾空白"))
        if not (3 <= len(n_clean) <= 10):
            errs.append(SfxValidationError(sfx_key, "nameZh", f"长度必须在 3–10 字之间，当前 {len(n_clean)} 字"))
        if _contains_quote(n_clean):
            errs.append(SfxValidationError(sfx_key, "nameZh", "严禁包含对话引号"))

    errs.extend(_validate_str_list(sfx_key, "scenes", entry.get("scenes"), min_len=2, max_len=4))

    intensity = entry.get("intensity")
    if not isinstance(intensity, str) or intensity not in VALID_INTENSITIES:
        errs.append(SfxValidationError(sfx_key, "intensity", f"非法 intensity：{intensity!r}"))

    is_loop = entry.get("isLoopable")
    if not isinstance(is_loop, bool):
        errs.append(SfxValidationError(sfx_key, "isLoopable", f"必须为布尔值，当前 {type(is_loop).__name__}"))

    errs.extend(_validate_str_list(sfx_key, "keywords", entry.get("keywords"), min_len=3, max_len=6))
    return errs


def detect_sfx_cloning_warnings(
    payload: Mapping[str, Any],
    *,
    single_scene_warn_threshold: int = SINGLE_SCENE_WARNING_THRESHOLD,
) -> list[str]:
    """检测任意单条 scene 句跨库高频复用（软告警，不阻断但必须可见）。"""
    scene_keys: dict[str, list[str]] = defaultdict(list)
    for skey, entry in sorted(payload.items()):
        if not isinstance(entry, Mapping):
            continue
        scenes = entry.get("scenes")
        if not isinstance(scenes, list):
            continue
        for s in scenes:
            if isinstance(s, str) and s.strip():
                scene_keys[s.strip()].append(str(skey))
    warnings: list[str] = []
    for text, keys in sorted(scene_keys.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        if len(keys) >= single_scene_warn_threshold:
            sample = ", ".join(keys[:5])
            warnings.append(
                f"单条 scene 句复用 {len(keys)} 次（阈值 {single_scene_warn_threshold}）："
                f"{text!r}（示例：{sample}）"
            )
    return warnings


def validate_sfx_cloning(
    payload: Mapping[str, Any],
    *,
    max_pair_reuse: int = MAX_PAIR_REUSE,
    max_name_zh_reuse: int = MAX_NAME_ZH_REUSE,
    max_scenes_reuse: int = MAX_SCENES_REUSE,
    min_unique_pair_ratio: float = MIN_UNIQUE_PAIR_RATIO,
    clone_cluster_threshold: int = CLONE_CLUSTER_THRESHOLD,
) -> list[SfxValidationError]:
    """跨条目文案去克隆硬门禁（防正则模板批处理套娃）。"""
    errs: list[SfxValidationError] = []
    name_keys: dict[str, list[str]] = defaultdict(list)
    scenes_keys: dict[tuple[str, ...], list[str]] = defaultdict(list)
    pair_keys: dict[tuple[str, tuple[str, ...]], list[str]] = defaultdict(list)
    valid_count = 0

    for skey, entry in sorted(payload.items()):
        if not isinstance(entry, Mapping):
            continue
        nz = entry.get("nameZh")
        sc = entry.get("scenes")
        if not isinstance(nz, str) or not nz.strip() or not isinstance(sc, list):
            continue
        sc_norm = tuple(s.strip() for s in sc if isinstance(s, str) and s.strip())
        if not sc_norm:
            continue
        nz_clean = nz.strip()
        valid_count += 1
        name_keys[nz_clean].append(str(skey))
        scenes_keys[sc_norm].append(str(skey))
        pair_keys[(nz_clean, sc_norm)].append(str(skey))

    if valid_count == 0:
        return errs

    # 硬门禁 1：单 (nameZh + scenes) 组合最大复用次数 <= 3
    for (nz, sc), keys in sorted(pair_keys.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        if len(keys) > max_pair_reuse:
            errs.append(
                SfxValidationError(
                    "$",
                    "cloning.pair",
                    f"(nameZh+scenes) 组合复用 {len(keys)} 次超过上限 {max_pair_reuse}："
                    f"{nz!r} / {'；'.join(sc)}（示例：{', '.join(keys[:5])}）",
                )
            )

    # 硬门禁 2：单 nameZh 最大复用次数 <= 4
    for nz, keys in sorted(name_keys.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        if len(keys) > max_name_zh_reuse:
            errs.append(
                SfxValidationError(
                    "$",
                    "cloning.nameZh",
                    f"nameZh 复用 {len(keys)} 次超过上限 {max_name_zh_reuse}："
                    f"{nz!r}（示例：{', '.join(keys[:5])}）",
                )
            )

    # 硬门禁 3：单 scenes 组合最大复用次数 <= 3
    for sc, keys in sorted(scenes_keys.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        if len(keys) > max_scenes_reuse:
            errs.append(
                SfxValidationError(
                    "$",
                    "cloning.scenes",
                    f"scenes 组合复用 {len(keys)} 次超过上限 {max_scenes_reuse}："
                    f"{'；'.join(sc)}（示例：{', '.join(keys[:5])}）",
                )
            )

    # 硬门禁 4：全局 (nameZh + scenes) 唯一率 >= 80.0%，且 >=5 次克隆簇数量必须为 0
    unique_ratio = len(pair_keys) / valid_count
    if unique_ratio < min_unique_pair_ratio:
        errs.append(
            SfxValidationError(
                "$",
                "cloning.uniqueRatio",
                f"全局 (nameZh+scenes) 唯一率 {unique_ratio * 100:.2f}%（{len(pair_keys)}/{valid_count}）"
                f"低于下限 {min_unique_pair_ratio * 100:.1f}%",
            )
        )
    ge5_clusters = [
        (nz, len(keys))
        for (nz, _), keys in pair_keys.items()
        if len(keys) >= clone_cluster_threshold
    ]
    if ge5_clusters:
        errs.append(
            SfxValidationError(
                "$",
                "cloning.ge5Clusters",
                f"存在 {len(ge5_clusters)} 个复用 >={clone_cluster_threshold} 次的克隆簇（必须为 0；"
                f"示例：{', '.join(f'{nz}×{cnt}' for nz, cnt in sorted(ge5_clusters, key=lambda x: -x[1])[:5])}）",
            )
        )
    return errs


def validate_sfx_payload(
    payload: Any,
    *,
    allowed_keys: set[str] | frozenset[str] | None = None,
    require_full_coverage: bool = False,
    check_cloning: bool | None = None,
) -> list[SfxValidationError]:
    if not isinstance(payload, Mapping):
        return [SfxValidationError("$", "$", "顶层必须为 Record<sfxKey, SfxSemanticEntry> 对象")]
    if not payload:
        return [SfxValidationError("$", "$", "结果表不能为空")]

    errs: list[SfxValidationError] = []
    for skey, entry in sorted(payload.items()):
        if not isinstance(skey, str) or not skey.strip():
            errs.append(SfxValidationError(str(skey), "$", "sfxKey 必须为非空字符串"))
            continue
        if allowed_keys is not None and skey not in allowed_keys:
            errs.append(SfxValidationError(skey, "$", "该 sfxKey 不在 sfx_catalog.json 中"))
        errs.extend(validate_sfx_entry(skey, entry))

    if require_full_coverage and allowed_keys is not None:
        missing = sorted(allowed_keys - set(payload.keys()))
        if missing:
            errs.append(
                SfxValidationError("$", "$", f"全量覆盖校验失败：缺少 {len(missing)} 条（前 5：{missing[:5]}）")
            )

    run_cloning = require_full_coverage if check_cloning is None else check_cloning
    if run_cloning:
        errs.extend(validate_sfx_cloning(payload))
    return errs


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验 sfx_semantics.json 批次结果（§17）")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_SFX_CATALOG)
    parser.add_argument("--require-full-coverage", action="store_true")
    parser.add_argument("--check-cloning", action="store_true", help="显式启用跨条目文案去克隆硬门禁")
    args = parser.parse_args(argv)

    payload = json.loads(args.input.read_text(encoding="utf-8"))
    pool = load_sfx_key_pool(args.catalog)
    run_cloning = args.require_full_coverage or args.check_cloning
    errs = validate_sfx_payload(
        payload,
        allowed_keys=pool if pool else None,
        require_full_coverage=args.require_full_coverage,
        check_cloning=run_cloning,
    )
    if run_cloning and isinstance(payload, Mapping):
        warnings = detect_sfx_cloning_warnings(payload)
        if warnings:
            print(f"[validate-sfx] WARNING: {len(warnings)} high-reuse single scene(s):", file=sys.stderr)
            for w in warnings[:30]:
                print(f"  ! {w}", file=sys.stderr)
    if errs:
        print(f"[validate-sfx] FAIL: {len(errs)} error(s) in {args.input}", file=sys.stderr)
        for e in errs[:40]:
            print(f"  - {e.sfx_key}.{e.field}: {e.message}", file=sys.stderr)
        return 1
    extra = ""
    if run_cloning and isinstance(payload, Mapping):
        pairs = {
            (e["nameZh"].strip(), tuple(s.strip() for s in e["scenes"]))
            for e in payload.values()
            if isinstance(e, Mapping)
        }
        extra = f", uniquePairs={len(pairs)}/{len(payload)} ({len(pairs)/max(len(payload),1)*100:.2f}%)"
    print(f"[validate-sfx] PASS: {len(payload)} entries valid{extra} ({args.input})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
