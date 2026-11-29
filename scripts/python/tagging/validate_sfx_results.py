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
from dataclasses import dataclass
import json
from pathlib import Path
import sys
from typing import Any, Mapping, Sequence

DEFAULT_SFX_CATALOG = Path("data/generated/sfx_catalog.json")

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


def validate_sfx_payload(
    payload: Any,
    *,
    allowed_keys: set[str] | frozenset[str] | None = None,
    require_full_coverage: bool = False,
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
    return errs


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验 sfx_semantics.json 批次结果（§17）")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_SFX_CATALOG)
    parser.add_argument("--require-full-coverage", action="store_true")
    args = parser.parse_args(argv)

    payload = json.loads(args.input.read_text(encoding="utf-8"))
    pool = load_sfx_key_pool(args.catalog)
    errs = validate_sfx_payload(
        payload,
        allowed_keys=pool if pool else None,
        require_full_coverage=args.require_full_coverage,
    )
    if errs:
        print(f"[validate-sfx] FAIL: {len(errs)} error(s) in {args.input}", file=sys.stderr)
        for e in errs[:40]:
            print(f"  - {e.sfx_key}.{e.field}: {e.message}", file=sys.stderr)
        return 1
    print(f"[validate-sfx] PASS: {len(payload)} entries valid ({args.input})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
