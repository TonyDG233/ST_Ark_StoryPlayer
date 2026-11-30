#!/usr/bin/env python3
"""校验 `worldbook_portrait_map.json`（含初稿与正式表）契约、去重红线与零正文泄露。"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_worldbook_portrait_map import (
    DEFAULT_CATALOG_PATH,
    DEFAULT_ENTITIES_PATH,
    DEFAULT_LAYOUTS_PATH,
    DEFAULT_NAMES_PATH,
    DEFAULT_OUT_DIR,
    DEFAULT_PRTS_CHAR_TABLE_PATH,
    DEFAULT_PRTS_META_TABLE_PATH,
    DEFAULT_PRTS_PATCH_TABLE_PATH,
    DEFAULT_STATES_PATH,
    load_unified_catalog,
)
from parse_worldbook_meta import CHARACTER_PREFIX_SET, CONTROLLED_FORM_TAG_SET

VALID_MATCH_STATUSES = frozenset({"exact", "fallback_only", "unmatched"})
VALID_REVIEW_STATUSES = frozenset({"auto", "verified"})
FORBIDDEN_KEYS = frozenset(
    {
        "content",
        "key",
        "keysecondary",
        "first_mes",
        "character_book",
        "alternate_greetings",
    }
)


def _walk_forbidden_keys(obj: Any, path: str, errors: list[str]) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in FORBIDDEN_KEYS:
                errors.append(f"{path}: 严禁出现敏感/正文键 `{k}`")
            _walk_forbidden_keys(v, f"{path}.{k}", errors)
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            _walk_forbidden_keys(item, f"{path}[{idx}]", errors)


def validate_worldbook_portrait_map_doc(
    doc: dict[str, Any],
    catalog: dict[str, Any] | None = None,
    merged_from_ids: set[str] | None = None,
) -> list[str]:
    """校验映射文档，返回所有错误列表（空列表表示 100% PASS）。"""
    errors: list[str] = []
    if not isinstance(doc, dict):
        return ["顶层必须是 JSON 对象"]

    _walk_forbidden_keys(doc, "$", errors)

    if doc.get("schemaVersion") != 1:
        errors.append(f"schemaVersion 必须为 1，实际: {doc.get('schemaVersion')!r}")

    versions = doc.get("versions")
    if not isinstance(versions, list) or not versions or not all(isinstance(v, str) and v for v in versions):
        errors.append("versions 必须为非空字符串数组")
        version_set: set[str] = set()
    else:
        if len(versions) != len(set(versions)):
            errors.append("versions 含重复项")
        version_set = set(versions)

    tags = doc.get("controlledFormTags")
    if not isinstance(tags, list) or set(tags) != set(CONTROLLED_FORM_TAG_SET):
        errors.append("controlledFormTags 与受控 11 项形态枚举不一致")

    if not isinstance(doc.get("uidReuseGuards"), list):
        errors.append("uidReuseGuards 必须为数组")

    entries = doc.get("entries")
    if not isinstance(entries, list) or not entries:
        errors.append("entries 必须为非空数组")
        return errors

    seen_ids: set[str] = set()
    prev_sort_key: tuple[int, str] | None = None
    status_counts: Counter[str] = Counter()
    low_conf_count = 0

    for idx, entry in enumerate(entries):
        prefix_path = f"entries[{idx}]"
        if not isinstance(entry, dict):
            errors.append(f"{prefix_path}: 必须为对象")
            continue

        eid_key = entry.get("id")
        if not isinstance(eid_key, str) or not eid_key.startswith("wb:"):
            errors.append(f"{prefix_path}: id 必须形如 wb:<uid>，实际 {eid_key!r}")
        elif eid_key in seen_ids:
            errors.append(f"{prefix_path}: 重复 id {eid_key!r}")
        else:
            seen_ids.add(eid_key)

        prefix = entry.get("prefix")
        if prefix not in CHARACTER_PREFIX_SET:
            errors.append(f"{prefix_path} ({eid_key}): 非法 prefix {prefix!r}")

        form_tag = entry.get("formTag")
        if form_tag not in CONTROLLED_FORM_TAG_SET:
            errors.append(f"{prefix_path} ({eid_key}): 非法 formTag {form_tag!r}")

        form_detail = entry.get("formDetail")
        if form_detail is not None and (not isinstance(form_detail, str) or not form_detail.strip()):
            errors.append(f"{prefix_path} ({eid_key}): formDetail 须为非空字符串或 null")

        for req_str in ("familyName", "coreName", "matchReason"):
            val = entry.get(req_str)
            if not isinstance(val, str) or not val.strip():
                errors.append(f"{prefix_path} ({eid_key}): {req_str} 必须为非空字符串")

        review_status = entry.get("reviewStatus")
        if review_status not in VALID_REVIEW_STATUSES:
            errors.append(f"{prefix_path} ({eid_key}): 非法 reviewStatus {review_status!r}")

        match_status = entry.get("matchStatus")
        if match_status not in VALID_MATCH_STATUSES:
            errors.append(f"{prefix_path} ({eid_key}): 非法 matchStatus {match_status!r}")
        else:
            status_counts[match_status] += 1

        conf = entry.get("confidence")
        if not isinstance(conf, (int, float)) or isinstance(conf, bool) or not (0.0 <= float(conf) <= 1.0):
            errors.append(f"{prefix_path} ({eid_key}): confidence 必须在 [0.0, 1.0]，实际 {conf!r}")
        elif float(conf) < 0.85:
            low_conf_count += 1

        e_vers = entry.get("versions")
        uids_by_ver = entry.get("uidsByVersion")
        uids = entry.get("uids")
        comments = entry.get("comments")

        if not isinstance(e_vers, list) or not e_vers or not set(e_vers).issubset(version_set):
            errors.append(f"{prefix_path} ({eid_key}): versions 必须为顶层 versions 的非空子集")
        if not isinstance(uids_by_ver, dict):
            errors.append(f"{prefix_path} ({eid_key}): uidsByVersion 必须为对象")
        else:
            if isinstance(e_vers, list) and set(uids_by_ver.keys()) != set(e_vers):
                errors.append(f"{prefix_path} ({eid_key}): uidsByVersion 键集与 versions 不一致")
            union_uids: set[int] = set()
            for v_key, v_uids in uids_by_ver.items():
                if not isinstance(v_uids, list) or not v_uids or not all(isinstance(u, int) and not isinstance(u, bool) for u in v_uids):
                    errors.append(f"{prefix_path} ({eid_key}): uidsByVersion[{v_key!r}] 必须为非空整数数组")
                else:
                    union_uids.update(v_uids)
            if not isinstance(uids, list) or uids != sorted(union_uids):
                errors.append(f"{prefix_path} ({eid_key}): uids 必须等于 uidsByVersion 的升序去重并集")

        if isinstance(uids, list) and uids and isinstance(eid_key, str):
            cur_sort_key = (uids[0], eid_key)
            if prev_sort_key is not None and cur_sort_key < prev_sort_key:
                errors.append(f"{prefix_path} ({eid_key}): entries 未按 (uids[0], id) 升序排列")
            prev_sort_key = cur_sort_key

        if (
            not isinstance(comments, list)
            or not comments
            or not all(isinstance(c, str) and c.strip() for c in comments)
            or len(comments) != len(set(comments))
        ):
            errors.append(f"{prefix_path} ({eid_key}): comments 必须为非空去重字符串数组")

        # 校验 entityId / packId / fallbackPackId 与 matchStatus 互斥一致性
        entity_id = entry.get("entityId")
        pack_id = entry.get("packId")
        fallback_pack_id = entry.get("fallbackPackId")

        if match_status == "exact":
            if not isinstance(entity_id, str) or not isinstance(pack_id, str) or fallback_pack_id is not None:
                errors.append(
                    f"{prefix_path} ({eid_key}): exact 状态要求 entityId!=null, packId!=null, fallbackPackId==null"
                )
        elif match_status == "fallback_only":
            if not isinstance(entity_id, str) or pack_id is not None or not isinstance(fallback_pack_id, str):
                errors.append(
                    f"{prefix_path} ({eid_key}): fallback_only 状态要求 entityId!=null, packId==null, fallbackPackId!=null"
                )
        elif match_status == "unmatched":
            if entity_id is not None or pack_id is not None or fallback_pack_id is not None:
                errors.append(
                    f"{prefix_path} ({eid_key}): unmatched 状态要求 entityId/packId/fallbackPackId 全为 null"
                )

        # 目录交叉校验（实体存在、已合流、包归属正确、绝不指向 visualDuplicateOf 冗余包）
        if catalog is not None:
            entities_map = catalog["entities"]
            all_packs = catalog["allPacks"]
            dup_packs = catalog["duplicatePacks"]

            if isinstance(entity_id, str):
                if merged_from_ids and entity_id in merged_from_ids:
                    errors.append(f"{prefix_path} ({eid_key}): entityId={entity_id!r} 为未合流的 fromEntityId")
                if entity_id not in entities_map:
                    errors.append(f"{prefix_path} ({eid_key}): entityId={entity_id!r} 不存在于合流目录中")

            for field_name, pid in (("packId", pack_id), ("fallbackPackId", fallback_pack_id)):
                if isinstance(pid, str):
                    if pid in dup_packs:
                        errors.append(
                            f"{prefix_path} ({eid_key}): {field_name}={pid!r} 违规指向 visualDuplicateOf 冗余包（应为 {dup_packs[pid]!r}）"
                        )
                    if pid not in all_packs:
                        errors.append(f"{prefix_path} ({eid_key}): {field_name}={pid!r} 不存在于合流目录立绘包中")
                    elif isinstance(entity_id, str) and all_packs[pid]["entityId"] != entity_id:
                        errors.append(
                            f"{prefix_path} ({eid_key}): {field_name}={pid!r} 归属实体 {all_packs[pid]['entityId']!r} 与条目 entityId={entity_id!r} 不一致"
                        )

    # 校验 stats 对账
    stats = doc.get("stats")
    expected_stats = {
        "totalEntries": len(entries),
        "exactMatched": status_counts.get("exact", 0),
        "fallbackOnly": status_counts.get("fallback_only", 0),
        "unmatched": status_counts.get("unmatched", 0),
        "lowConfidenceCount": low_conf_count,
    }
    if not isinstance(stats, dict) or stats != expected_stats:
        errors.append(f"stats 对账不一致: 实际={stats!r}, 期望={expected_stats!r}")

    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验世界书 ↔ 角色立绘映射 JSON。")
    parser.add_argument(
        "target",
        nargs="?",
        type=Path,
        default=DEFAULT_OUT_DIR / "draft_worldbook_portrait_map.json",
        help="待校验映射 JSON 路径",
    )
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG_PATH)
    parser.add_argument("--layouts", type=Path, default=DEFAULT_LAYOUTS_PATH)
    parser.add_argument("--entities", type=Path, default=DEFAULT_ENTITIES_PATH)
    parser.add_argument("--names", type=Path, default=DEFAULT_NAMES_PATH)
    parser.add_argument("--states", type=Path, default=DEFAULT_STATES_PATH)
    parser.add_argument("--prts-char-table", type=Path, default=DEFAULT_PRTS_CHAR_TABLE_PATH)
    parser.add_argument("--prts-patch-table", type=Path, default=DEFAULT_PRTS_PATCH_TABLE_PATH)
    parser.add_argument("--prts-meta-table", type=Path, default=DEFAULT_PRTS_META_TABLE_PATH)
    args = parser.parse_args(argv)

    doc = json.loads(args.target.read_text(encoding="utf-8"))
    catalog = load_unified_catalog(
        catalog_path=args.catalog,
        entities_path=args.entities,
        names_path=args.names,
        states_path=args.states,
        layouts_path=args.layouts,
        prts_char_table_path=args.prts_char_table,
        prts_patch_table_path=args.prts_patch_table,
        prts_meta_table_path=args.prts_meta_table,
    )
    ent_ov = json.loads(args.entities.read_text(encoding="utf-8"))
    merged_from_ids = {
        str(m["fromEntityId"]).strip()
        for m in ent_ov.get("merges", [])
        if isinstance(m, dict) and m.get("fromEntityId")
    }

    errors = validate_worldbook_portrait_map_doc(doc, catalog=catalog, merged_from_ids=merged_from_ids)
    if errors:
        for err in errors[:50]:
            print(f"[validate_worldbook_portrait_map] ERROR: {err}", file=sys.stderr)
        print(f"[validate_worldbook_portrait_map] FAILED with {len(errors)} error(s)", file=sys.stderr)
        return 1

    st = doc["stats"]
    print(
        f"[validate_worldbook_portrait_map] PASS: {st['totalEntries']} entries "
        f"(exact={st['exactMatched']}, fallback_only={st['fallbackOnly']}, "
        f"unmatched={st['unmatched']}, low_conf={st['lowConfidenceCount']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
