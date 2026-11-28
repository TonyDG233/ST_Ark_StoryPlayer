"""BGM 语义打标结果硬校验器（严格对齐 ``docs/DATA_SCHEMAS.md`` §15）。

校验项：
- 顶层为 ``Record<bgmKey, BgmSemanticEntry>``，键必须存在于 ``bgm_catalog.json``；
- 精确字段集：``titleZh / activity / region / moods / scenes / intensity / summary / contrastUse / keywords``；
- ``region`` 为 ``null`` 或规范泰拉地域词表 + ``巴别塔`` + ``通用``；
- ``moods`` 2–4 个非空去重词、``scenes`` 2–4 个非空去重词、``keywords`` 3–8 个非空去重词；
- ``intensity`` 仅允许 ``calm`` / ``mid`` / ``intense``；
- ``summary`` 12–90 字且严禁出现对话引号（``“”""「」『』``）；
- ``contrastUse`` 可为 ``null`` 或不含对话引号的非空简述（≤90 字）。
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
import json
import sys
from typing import Any, Mapping, Sequence

DEFAULT_BGM_CATALOG = Path("data/generated/bgm_catalog.json")

REQUIRED_FIELDS: frozenset[str] = frozenset(
    {
        "titleZh",
        "activity",
        "region",
        "moods",
        "scenes",
        "intensity",
        "summary",
        "contrastUse",
        "keywords",
    }
)

VALID_INTENSITIES: frozenset[str] = frozenset({"calm", "mid", "intense"})

VALID_REGIONS: frozenset[str] = frozenset(
    {
        "维多利亚",
        "乌萨斯",
        "炎国",
        "哥伦比亚",
        "罗德岛",
        "拉特兰",
        "伊比利亚",
        "萨尔贡",
        "谢拉格",
        "莱塔尼亚",
        "龙门",
        "叙拉古",
        "雷姆必拓",
        "东国",
        "汐斯塔",
        "卡西米尔",
        "卡兹戴尔",
        "米诺斯",
        "玻利瓦尔",
        "萨米",
        "阿戈尔",
        "巴别塔",
        "通用",
    }
)

FORBIDDEN_QUOTE_CHARS: tuple[str, ...] = ("“", "”", '"', "「", "」", "『", "』")


def validate_cell(item: Mapping[str, Any]) -> list[str]:
    """保留旧版 B1 合成用例接口（``test_tagging_batches_b1.py`` 兼容层）。"""
    errors: list[str] = []
    for field in ("mood", "region", "aliases"):
        val = item.get(field)
        if not isinstance(val, list) or not all(isinstance(x, str) for x in val):
            errors.append(f"{field} 必须是字符串数组")
    intensity = item.get("intensity")
    if isinstance(intensity, bool) or not isinstance(intensity, int) or not (1 <= intensity <= 5):
        errors.append("intensity 必须是 1–5 的整数")
    if "key" not in item and "id" not in item:
        errors.append("缺少 key")
    return errors


@dataclass(frozen=True)
class ValidationErrorItem:
    key: str
    field: str
    message: str


def _contains_quote(text: str) -> bool:
    return any(ch in text for ch in FORBIDDEN_QUOTE_CHARS)


def _validate_str_list(
    key: str,
    field: str,
    value: Any,
    *,
    min_len: int,
    max_len: int,
) -> list[ValidationErrorItem]:
    errs: list[ValidationErrorItem] = []
    if not isinstance(value, list):
        return [ValidationErrorItem(key, field, f"必须为数组，实际为 {type(value).__name__}")]
    if not (min_len <= len(value) <= max_len):
        errs.append(
            ValidationErrorItem(
                key, field, f"长度必须在 {min_len}–{max_len} 之间，当前为 {len(value)}"
            )
        )
    seen: set[str] = set()
    for idx, item in enumerate(value):
        if not isinstance(item, str) or not item.strip():
            errs.append(ValidationErrorItem(key, f"{field}[{idx}]", "元素必须为非空字符串"))
            continue
        cleaned = item.strip()
        if cleaned != item:
            errs.append(ValidationErrorItem(key, f"{field}[{idx}]", "元素不得含首尾空白"))
        if cleaned in seen:
            errs.append(ValidationErrorItem(key, f"{field}[{idx}]", f"存在重复词：{cleaned}"))
        seen.add(cleaned)
        if _contains_quote(cleaned):
            errs.append(ValidationErrorItem(key, f"{field}[{idx}]", "严禁包含对话引号"))
    return errs


def validate_bgm_entry(key: str, entry: Any) -> list[ValidationErrorItem]:
    if not isinstance(entry, Mapping):
        return [ValidationErrorItem(key, "$", "条目必须为 JSON 对象")]

    errs: list[ValidationErrorItem] = []
    keys = set(entry.keys())
    missing = sorted(REQUIRED_FIELDS - keys)
    extra = sorted(keys - REQUIRED_FIELDS)
    if missing:
        errs.append(ValidationErrorItem(key, "$", f"缺少必填字段：{missing}"))
    if extra:
        errs.append(ValidationErrorItem(key, "$", f"存在未定义字段：{extra}"))

    for nullable_field in ("titleZh", "activity"):
        val = entry.get(nullable_field)
        if val is not None:
            if not isinstance(val, str) or not val.strip():
                errs.append(
                    ValidationErrorItem(key, nullable_field, "必须为非空字符串或 null")
                )

    region = entry.get("region")
    if region is not None:
        if not isinstance(region, str) or region not in VALID_REGIONS:
            errs.append(
                ValidationErrorItem(
                    key, "region", f"地域值非法：{region!r}（须为规范地域表/通用/null）"
                )
            )

    intensity = entry.get("intensity")
    if not isinstance(intensity, str) or intensity not in VALID_INTENSITIES:
        errs.append(
            ValidationErrorItem(
                key,
                "intensity",
                f"intensity 非法：{intensity!r}（仅允许 calm / mid / intense）",
            )
        )

    errs.extend(_validate_str_list(key, "moods", entry.get("moods"), min_len=2, max_len=4))
    errs.extend(_validate_str_list(key, "scenes", entry.get("scenes"), min_len=2, max_len=4))
    errs.extend(
        _validate_str_list(key, "keywords", entry.get("keywords"), min_len=3, max_len=8)
    )

    summary = entry.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        errs.append(ValidationErrorItem(key, "summary", "必须为非空字符串"))
    else:
        s_len = len(summary.strip())
        if not (12 <= s_len <= 90):
            errs.append(
                ValidationErrorItem(
                    key, "summary", f"长度必须在 12–90 字之间，当前 {s_len} 字"
                )
            )
        if _contains_quote(summary):
            errs.append(
                ValidationErrorItem(key, "summary", "严禁包含对话引号或台词原句")
            )

    contrast = entry.get("contrastUse")
    if contrast is not None:
        if not isinstance(contrast, str) or not contrast.strip():
            errs.append(
                ValidationErrorItem(key, "contrastUse", "必须为非空字符串或 null")
            )
        else:
            if len(contrast.strip()) > 90:
                errs.append(
                    ValidationErrorItem(key, "contrastUse", "长度不得超过 90 字")
                )
            if _contains_quote(contrast):
                errs.append(
                    ValidationErrorItem(key, "contrastUse", "严禁包含对话引号")
                )

    return errs


def validate_bgm_payload(
    payload: Any,
    *,
    catalog_keys: frozenset[str] | set[str] | None = None,
    require_full_coverage: bool = False,
) -> list[ValidationErrorItem]:
    if not isinstance(payload, Mapping):
        return [ValidationErrorItem("$", "$", "顶层必须为 Record<bgmKey, BgmSemanticEntry> 对象")]

    errs: list[ValidationErrorItem] = []
    if not payload:
        errs.append(ValidationErrorItem("$", "$", "结果表不能为空"))
        return errs

    for key, entry in sorted(payload.items()):
        if not isinstance(key, str) or not key.strip():
            errs.append(ValidationErrorItem(str(key), "$", "键必须为非空字符串"))
            continue
        if catalog_keys is not None and key not in catalog_keys:
            errs.append(
                ValidationErrorItem(key, "$", "该 BGM key 不存在于 bgm_catalog.json")
            )
        errs.extend(validate_bgm_entry(key, entry))

    if require_full_coverage and catalog_keys is not None:
        missing_keys = sorted(catalog_keys - set(payload.keys()))
        if missing_keys:
            errs.append(
                ValidationErrorItem(
                    "$",
                    "$",
                    f"全量覆盖校验失败：缺少 {len(missing_keys)} 条目（前 5 个：{missing_keys[:5]}）",
                )
            )
    return errs


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="校验 bgm_semantics.json 批次结果")
    parser.add_argument("--input", type=Path, required=True, help="待校验的 BGM 语义 JSON")
    parser.add_argument("--catalog", type=Path, default=DEFAULT_BGM_CATALOG)
    parser.add_argument(
        "--require-full-coverage",
        action="store_true",
        help="要求覆盖 bgm_catalog.json 全量 295 曲（全量合并前使用）",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    payload = json.loads(args.input.read_text(encoding="utf-8"))
    catalog_keys: set[str] | None = None
    if args.catalog and args.catalog.is_file():
        cat = json.loads(args.catalog.read_text(encoding="utf-8"))
        catalog_keys = set((cat.get("bgm") or {}).keys())

    errors = validate_bgm_payload(
        payload,
        catalog_keys=catalog_keys,
        require_full_coverage=args.require_full_coverage,
    )
    if errors:
        print(f"[validate-bgm] FAIL: {len(errors)} error(s) in {args.input}", file=sys.stderr)
        for err in errors[:50]:
            print(f"  - {err.key}.{err.field}: {err.message}", file=sys.stderr)
        return 1
    print(f"[validate-bgm] PASS: {len(payload)} entries valid ({args.input})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
