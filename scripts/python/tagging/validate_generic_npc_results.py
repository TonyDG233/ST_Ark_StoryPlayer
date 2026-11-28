"""通用 NPC 结构化语义结果硬校验器（严格对齐 ``docs/DATA_SCHEMAS.md`` §16）。

校验项：
- 顶层为 ``Record<packId, GenericNpcSemanticEntry>``，键必须属于 526 通用 NPC 池；
- 精确 6 字段：``region / role / gender / ageGroup / visualBrief / keywords``；
- ``region`` 复用泰拉规范地域词表 + ``巴别塔`` + ``通用``，严禁空串 / ``null`` / ``无`` / ``其他``；
- ``role`` 必须属于 18 项受控职业/身份枚举（15 项人类职业 + 3 项可交互非人角色：``动物生物`` / ``机械无人机`` / ``灵体异类``）；
- ``gender`` ∈ ``male | female | unknown``（``role`` 属于非人三类时强制 ``gender == "unknown"``）；
- ``ageGroup`` ∈ ``child | youth | adult | elder | unknown``；
- ``visualBrief`` 严格 **15–30 字**，严禁含对话引号；
- ``keywords`` 恰好 **3–6** 个非空去重词，严禁含对话引号。
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import sys
from typing import Any, Mapping, Sequence

DEFAULT_CHAR_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_NAMES_OVERRIDE = Path("data/overrides/character_names.json")

REQUIRED_FIELDS: frozenset[str] = frozenset(
    {"region", "role", "gender", "ageGroup", "visualBrief", "keywords"}
)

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

NON_HUMAN_ROLES: frozenset[str] = frozenset(
    {
        "动物生物",
        "机械无人机",
        "灵体异类",
    }
)

VALID_ROLES: frozenset[str] = frozenset(
    {
        "士兵",
        "佣兵",
        "警卫",
        "骑士武人",
        "平民",
        "学生",
        "村长长老",
        "贵族官员",
        "医生科研",
        "商贩工人",
        "演艺文媒",
        "帮派匪徒",
        "囚犯",
        "感染者",
        "宗教人员",
        *NON_HUMAN_ROLES,
    }
)

VALID_GENDERS: frozenset[str] = frozenset({"male", "female", "unknown"})
VALID_AGE_GROUPS: frozenset[str] = frozenset({"child", "youth", "adult", "elder", "unknown"})
FORBIDDEN_QUOTE_CHARS: tuple[str, ...] = ("“", "”", '"', "「", "」", "『", "』")


@dataclass(frozen=True)
class GenericNpcValidationError:
    pack_id: str
    field: str
    message: str


def _contains_quote(text: str) -> bool:
    return any(ch in text for ch in FORBIDDEN_QUOTE_CHARS)


def load_generic_npc_pool(
    *,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE,
) -> set[str]:
    pool: set[str] = set()
    if char_catalog_path.is_file():
        cat = json.loads(char_catalog_path.read_text(encoding="utf-8"))
        for pid, c in (cat.get("characters") or {}).items():
            if c.get("isGenericNpc") and not c.get("nonCharacter"):
                pool.add(pid)
    if names_override_path.is_file():
        ov = json.loads(names_override_path.read_text(encoding="utf-8"))
        for pid, entry in (ov.get("names") or {}).items():
            if entry.get("nonCharacter") is True:
                pool.discard(pid)
            elif entry.get("generic") is True:
                pool.add(pid)
            elif entry.get("name"):
                pool.discard(pid)
    return pool


def validate_generic_npc_entry(pack_id: str, entry: Any) -> list[GenericNpcValidationError]:
    if not isinstance(entry, Mapping):
        return [GenericNpcValidationError(pack_id, "$", "条目必须为 JSON 对象")]

    errs: list[GenericNpcValidationError] = []
    keys = set(entry.keys())
    missing = sorted(REQUIRED_FIELDS - keys)
    extra = sorted(keys - REQUIRED_FIELDS)
    if missing:
        errs.append(GenericNpcValidationError(pack_id, "$", f"缺少必填字段：{missing}"))
    if extra:
        errs.append(GenericNpcValidationError(pack_id, "$", f"存在未定义字段：{extra}"))

    region = entry.get("region")
    if not isinstance(region, str) or region not in VALID_REGIONS:
        errs.append(
            GenericNpcValidationError(
                pack_id, "region", f"非法地域：{region!r}（须为规范地域或'通用'，严禁空/无/其他/null）"
            )
        )

    role = entry.get("role")
    if not isinstance(role, str) or role not in VALID_ROLES:
        errs.append(
            GenericNpcValidationError(pack_id, "role", f"非法职业枚举：{role!r}")
        )

    gender = entry.get("gender")
    if not isinstance(gender, str) or gender not in VALID_GENDERS:
        errs.append(
            GenericNpcValidationError(pack_id, "gender", f"非法 gender：{gender!r}")
        )
    elif role in NON_HUMAN_ROLES and gender != "unknown":
        errs.append(
            GenericNpcValidationError(
                pack_id, "gender", f"role 为非人角色 {role!r} 时 gender 必须记为 'unknown'"
            )
        )

    age_group = entry.get("ageGroup")
    if not isinstance(age_group, str) or age_group not in VALID_AGE_GROUPS:
        errs.append(
            GenericNpcValidationError(pack_id, "ageGroup", f"非法 ageGroup：{age_group!r}")
        )

    brief = entry.get("visualBrief")
    if not isinstance(brief, str) or not brief.strip():
        errs.append(GenericNpcValidationError(pack_id, "visualBrief", "必须为非空字符串"))
    else:
        b_len = len(brief.strip())
        if not (15 <= b_len <= 30):
            errs.append(
                GenericNpcValidationError(
                    pack_id, "visualBrief", f"长度必须在 15–30 字之间，当前 {b_len} 字"
                )
            )
        if _contains_quote(brief):
            errs.append(
                GenericNpcValidationError(pack_id, "visualBrief", "严禁包含对话引号或台词")
            )

    keywords = entry.get("keywords")
    if not isinstance(keywords, list):
        errs.append(GenericNpcValidationError(pack_id, "keywords", "必须为字符串数组"))
    else:
        if not (3 <= len(keywords) <= 6):
            errs.append(
                GenericNpcValidationError(
                    pack_id, "keywords", f"长度必须在 3–6 之间，当前 {len(keywords)}"
                )
            )
        seen: set[str] = set()
        for idx, kw in enumerate(keywords):
            if not isinstance(kw, str) or not kw.strip():
                errs.append(
                    GenericNpcValidationError(pack_id, f"keywords[{idx}]", "元素必须为非空字符串")
                )
                continue
            cleaned = kw.strip()
            if cleaned != kw:
                errs.append(
                    GenericNpcValidationError(pack_id, f"keywords[{idx}]", "元素不得含首尾空白")
                )
            if cleaned in seen:
                errs.append(
                    GenericNpcValidationError(pack_id, f"keywords[{idx}]", f"存在重复词：{cleaned}")
                )
            seen.add(cleaned)
            if _contains_quote(cleaned):
                errs.append(
                    GenericNpcValidationError(pack_id, f"keywords[{idx}]", "严禁包含对话引号")
                )

    return errs


def validate_generic_npc_payload(
    payload: Any,
    *,
    allowed_packs: set[str] | frozenset[str] | None = None,
    require_full_coverage: bool = False,
) -> list[GenericNpcValidationError]:
    if not isinstance(payload, Mapping):
        return [GenericNpcValidationError("$", "$", "顶层必须为 Record<packId, GenericNpcSemanticEntry> 对象")]
    if not payload:
        return [GenericNpcValidationError("$", "$", "结果表不能为空")]

    errs: list[GenericNpcValidationError] = []
    for pid, entry in sorted(payload.items()):
        if not isinstance(pid, str) or not pid.strip():
            errs.append(GenericNpcValidationError(str(pid), "$", "packId 必须为非空字符串"))
            continue
        if allowed_packs is not None and pid not in allowed_packs:
            errs.append(
                GenericNpcValidationError(pid, "$", "该 packId 不在通用 NPC 池中")
            )
        errs.extend(validate_generic_npc_entry(pid, entry))

    if require_full_coverage and allowed_packs is not None:
        missing = sorted(allowed_packs - set(payload.keys()))
        if missing:
            errs.append(
                GenericNpcValidationError(
                    "$",
                    "$",
                    f"全量覆盖校验失败：缺少 {len(missing)} 条目（前 5 个：{missing[:5]}）",
                )
            )
    return errs


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="校验 generic_npc_semantics.json 批次结果")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CHAR_CATALOG)
    parser.add_argument("--names-override", type=Path, default=DEFAULT_NAMES_OVERRIDE)
    parser.add_argument("--require-full-coverage", action="store_true")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    payload = json.loads(args.input.read_text(encoding="utf-8"))
    pool = load_generic_npc_pool(
        char_catalog_path=args.catalog,
        names_override_path=args.names_override,
    )
    errs = validate_generic_npc_payload(
        payload,
        allowed_packs=pool if pool else None,
        require_full_coverage=args.require_full_coverage,
    )
    if errs:
        print(f"[validate-generic-npc] FAIL: {len(errs)} error(s) in {args.input}", file=sys.stderr)
        for err in errs[:40]:
            print(f"  - {err.pack_id}.{err.field}: {err.message}", file=sys.stderr)
        return 1
    print(f"[validate-generic-npc] PASS: {len(payload)} entries valid ({args.input})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
