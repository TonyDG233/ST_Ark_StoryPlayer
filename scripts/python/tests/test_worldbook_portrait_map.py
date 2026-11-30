"""世界书元数据解析、跨版本 Diff 与立绘映射初稿管线单测（stdlib unittest，含零正文泄露硬断言）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
from typing import Any
import unittest

TAGGING_DIR = Path(__file__).resolve().parents[1] / "tagging"
if str(TAGGING_DIR) not in sys.path:
    sys.path.insert(0, str(TAGGING_DIR))

from build_worldbook_portrait_map import (  # noqa: E402
    build_worldbook_portrait_map,
    load_unified_catalog,
    render_review_markdown,
    render_schema_s18_proposal,
)
from parse_worldbook_meta import (  # noqa: E402
    RawMetaEntry,
    analyze_worldbooks,
    load_worldbook_metadata,
    parse_character_comment,
    write_diff_reports,
)
from validate_worldbook_portrait_map import validate_worldbook_portrait_map_doc  # noqa: E402

SENTINEL_CHAR_BODY = "SENTINEL_WORLDBOOK_CHAR_CONTENT_MUST_NEVER_LEAK_9f8a7b6c"
SENTINEL_NONCHAR_BODY = "SENTINEL_WORLDBOOK_NONCHAR_CONTENT_MUST_NEVER_LEAK_1a2b3c"
SENTINEL_TRIGGER_KEY = "SENTINEL_TRIGGER_KEY_DO_NOT_DUMP_778899"


def _make_entry(uid: int, comment: str, content: str, disable: bool = False) -> dict[str, Any]:
    return {
        "uid": uid,
        "comment": comment,
        "content": content,
        "key": [SENTINEL_TRIGGER_KEY],
        "keysecondary": [f"{SENTINEL_TRIGGER_KEY}_SEC"],
        "disable": disable,
    }


def _write_synthetic_catalog(tmp_path: Path) -> tuple[Path, Path, Path, Path]:
    cat_path = tmp_path / "character_catalog.json"
    ent_path = tmp_path / "character_entities.json"
    nam_path = tmp_path / "character_names.json"
    sta_path = tmp_path / "character_states.json"

    cat_doc = {
        "schemaVersion": 8,
        "characters": {
            "avg_003_kalts_1": {
                "entityId": "char_003_kalts",
                "canonicalName": "凯尔希",
                "nameStatus": "mapped",
                "packRole": "story_default",
                "frequency": 1000,
                "aliases": [],
            },
            "char_003_kalts_1": {
                "entityId": "char_003_kalts",
                "canonicalName": "凯尔希",
                "nameStatus": "mapped",
                "packRole": "operator",
                "frequency": 2000,
                "aliases": [],
            },
            "avg_1052_kalts2_1": {
                "entityId": "char_003_kalts",
                "canonicalName": "凯尔希",
                "nameStatus": "mapped",
                "packRole": "alter",
                "frequency": 50,
                "aliases": [],
            },
            "avg_npc_049": {
                "entityId": "char_003_kalts",
                "canonicalName": "凯尔希",
                "nameStatus": "mapped",
                "packRole": "young_or_past",
                "frequency": 30,
                "aliases": [],
            },
            "avg_npc_2252_1": {
                "entityId": "pack:avg_npc_2252_1",
                "canonicalName": "avg_npc_2252_1",
                "nameStatus": "unmapped",
                "packRole": "early_npc",
                "frequency": 10,
                "aliases": [],
            },
            "avg_4098_vvana_1": {
                "entityId": "char_4098_vvana",
                "canonicalName": "薇薇安娜",
                "nameStatus": "mapped",
                "packRole": "story_default",
                "frequency": 300,
                "aliases": [],
            },
            "avg_npc_1121_1": {
                "entityId": "npc:薇薇安",
                "canonicalName": "薇薇安",
                "nameStatus": "mapped",
                "packRole": "young_or_past",
                "frequency": 80,
                "aliases": [],
            },
            "avg_502_yato_1": {
                "entityId": "char_502_nblade",
                "canonicalName": "夜刀",
                "nameStatus": "mapped",
                "packRole": "story_default",
                "frequency": 120,
                "aliases": ["麒麟R夜刀"],
            },
            "npc_2003_frost_1": {
                "entityId": "npc:Frost",
                "canonicalName": "Frost",
                "nameStatus": "mapped",
                "packRole": "story_default",
                "frequency": 40,
                "aliases": [],
            },
            "avg_npc_9001": {
                "entityId": "npc:黎",
                "canonicalName": "黎",
                "nameStatus": "mapped",
                "packRole": "early_npc",
                "frequency": 25,
                "aliases": [],
            },
        },
    }
    ent_doc = {
        "schemaVersion": 1,
        "merges": [
            {"entityId": "char_4098_vvana", "fromEntityId": "npc:薇薇安"},
        ],
        "splits": [],
        "packOverrides": {},
    }
    nam_doc = {
        "schemaVersion": 1,
        "names": {
            "avg_npc_2252_1": {"name": "凯尔希", "extraAliases": []},
            "avg_4098_vvana_1": {"name": "薇薇安娜", "extraAliases": ["薇薇安"]},
        },
    }
    sta_doc = {
        "schemaVersion": 1,
        "packs": {
            "avg_003_kalts_1": {
                "entityId": "char_003_kalts",
                "packRole": "story_default",
                "stateLabel": "常规·白大褂",
            },
            "char_003_kalts_1": {
                "entityId": "char_003_kalts",
                "packRole": "operator",
                "stateLabel": "常规",
                "visualDuplicateOf": "avg_003_kalts_1",
            },
            "avg_1052_kalts2_1": {
                "entityId": "char_003_kalts",
                "packRole": "alter",
                "stateLabel": "凯尔希·思衡托",
            },
            "avg_npc_049": {
                "entityId": "char_003_kalts",
                "packRole": "young_or_past",
                "stateLabel": "巴别塔无徽章旧装",
            },
            "avg_npc_2252_1": {
                "entityId": "pack:avg_npc_2252_1",
                "packRole": "disguise",
                "stateLabel": "愚人节Q版假冒形态",
                "specialTags": ["april_fools"],
            },
            "avg_npc_1121_1": {
                "entityId": "char_4098_vvana",
                "packRole": "young_or_past",
                "stateLabel": "幼年蓝裙少女",
            },
        },
    }

    cat_path.write_text(json.dumps(cat_doc, ensure_ascii=False), encoding="utf-8")
    ent_path.write_text(json.dumps(ent_doc, ensure_ascii=False), encoding="utf-8")
    nam_path.write_text(json.dumps(nam_doc, ensure_ascii=False), encoding="utf-8")
    sta_path.write_text(json.dumps(sta_doc, ensure_ascii=False), encoding="utf-8")
    return cat_path, ent_path, nam_path, sta_path


def _write_synthetic_worldbooks(tmp_path: Path) -> list[tuple[str, Path]]:
    v1_path = tmp_path / "wb_v0.1.json"
    v2_path = tmp_path / "wb_v0.2.json"

    v1_entries = {
        "11": _make_entry(11, "[角色]:凯尔希(简略本格,与巴别塔选一开)", SENTINEL_CHAR_BODY, False),
        "384": _make_entry(384, "[角色]:凯尔希(巴别塔,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "791": _make_entry(791, "[变格角色]:凯尔希炭(本格为凯尔希)", SENTINEL_CHAR_BODY, True),
        "195": _make_entry(195, "[角色]:薇薇安娜(本格,与幼年选一开)", SENTINEL_CHAR_BODY, False),
        "631": _make_entry(631, "[角色]:薇薇安娜·冯·霍赫贝格(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "286": _make_entry(286, "[角色]:麒麟R夜刀(异格,与本格选一开)", SENTINEL_CHAR_BODY, False),
        "419": _make_entry(419, "[角色]:Frost（彩六）", SENTINEL_CHAR_BODY, False),
        "576": _make_entry(576, "[角色]:Frost（日落即逝）", SENTINEL_CHAR_BODY, False),
        "358": _make_entry(358, "[角色]:佩丽卡(同终末地条目)", SENTINEL_CHAR_BODY, False),
        # 非角色条目：uid=465 将在 v0.2 被复用为角色「黎」
        "465": _make_entry(465, "[设定]:泰拉经济体系", SENTINEL_NONCHAR_BODY, False),
        "970": _make_entry(970, "[阿米娅的衣柜]:阿米娅的衣柜", SENTINEL_NONCHAR_BODY, True),
    }

    v2_entries = {
        "11": _make_entry(11, "[角色]:凯尔希(简略本格,与异格、巴别塔选一开)", SENTINEL_CHAR_BODY, False),
        "384": _make_entry(384, "[角色]:凯尔希(巴别塔,与本格、异格选一开)", SENTINEL_CHAR_BODY, True),
        "841": _make_entry(841, "[角色]:凯尔希·思衡托(异格,与本格、巴别塔选一开)", SENTINEL_CHAR_BODY, True),
        "791": _make_entry(791, "[变格角色]:凯尔希炭(本格为凯尔希)", SENTINEL_CHAR_BODY, True),
        "195": _make_entry(195, "[角色]:薇薇安娜(本格,与幼年选一开)", SENTINEL_CHAR_BODY, False),
        "631": _make_entry(631, "[角色]:薇薇安娜·冯·霍赫贝格(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "286": _make_entry(286, "[联动角色]:麒麟R夜刀(异格,与本格选一开)", SENTINEL_CHAR_BODY, False),
        "419": _make_entry(419, "[联动角色]:Frost", SENTINEL_CHAR_BODY, False),
        "576": _make_entry(576, "[角色]:Frost（日落即逝）", SENTINEL_CHAR_BODY, False),
        "358": _make_entry(358, "[角色]:佩丽卡(同终末地条目)", SENTINEL_CHAR_BODY, False),
        "465": _make_entry(465, "[角色]:黎", SENTINEL_CHAR_BODY, False),
        "970": _make_entry(970, "[阿米娅的衣柜]:阿米娅的衣柜", SENTINEL_NONCHAR_BODY, True),
    }

    v1_path.write_text(json.dumps({"entries": v1_entries}, ensure_ascii=False), encoding="utf-8")
    v2_path.write_text(json.dumps({"entries": v2_entries}, ensure_ascii=False), encoding="utf-8")
    return [("v0.1", v1_path), ("v0.2", v2_path)]


class WorldbookPortraitMapTests(unittest.TestCase):
    def test_zero_content_leakage_across_all_outputs(self) -> None:
        """硬断言：向临时世界书注入特殊哨兵正文后，所有内存结构与输出文件均绝不包含哨兵字符串。"""
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            version_files = _write_synthetic_worldbooks(tmp_path)
            cat_paths = _write_synthetic_catalog(tmp_path)

            # 1. 读取层即刻丢弃 content
            for ver, path in version_files:
                raw_meta = load_worldbook_metadata(path, ver)
                for item in raw_meta:
                    self.assertFalse(hasattr(item, "content"))
                    self.assertNotIn(SENTINEL_CHAR_BODY, repr(item))
                    self.assertNotIn(SENTINEL_NONCHAR_BODY, repr(item))
                    self.assertNotIn(SENTINEL_TRIGGER_KEY, repr(item))

            # 2. 跨版本 Diff 报告 JSON & Markdown
            diff_report = analyze_worldbooks(version_files)
            diff_json_path = tmp_path / "worldbook_version_diff.json"
            diff_md_path = tmp_path / "worldbook_version_diff.md"
            write_diff_reports(diff_report, diff_json_path, diff_md_path)

            # 3. 映射初稿 JSON、人工审查清单、§18 草案
            catalog = load_unified_catalog(*cat_paths)
            map_doc, notes = build_worldbook_portrait_map(diff_report, catalog)
            draft_path = tmp_path / "draft_worldbook_portrait_map.json"
            review_path = tmp_path / "worldbook_map_review_needed.md"
            schema_path = tmp_path / "schema_s18_proposal.md"

            draft_path.write_text(
                json.dumps(map_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
            review_path.write_text(
                render_review_markdown(map_doc, notes, catalog, {}), encoding="utf-8"
            )
            schema_path.write_text(render_schema_s18_proposal(map_doc), encoding="utf-8")

            # 4. 逐文件全量扫描零哨兵泄露
            for out_file in (diff_json_path, diff_md_path, draft_path, review_path, schema_path):
                text = out_file.read_text(encoding="utf-8")
                self.assertNotIn(SENTINEL_CHAR_BODY, text, f"{out_file.name} 泄露角色正文哨兵！")
                self.assertNotIn(SENTINEL_NONCHAR_BODY, text, f"{out_file.name} 泄露非角色正文哨兵！")
                self.assertNotIn(SENTINEL_TRIGGER_KEY, text, f"{out_file.name} 泄露触发词哨兵！")

    def test_comment_parsing_and_disambiguation(self) -> None:
        """验证括号互斥剥离、形态受控标签与 Frost 消歧。"""
        p_amiya = parse_character_comment(
            RawMetaEntry(
                "v0.5",
                297,
                "[角色]:阿米娅(医疗,与幼年、本格、近卫、炉芯终曲、又一年秋季选一开)",
                True,
            )
        )
        self.assertEqual(p_amiya.coreName, "阿米娅")
        self.assertEqual(p_amiya.formTag, "升变")
        self.assertEqual(p_amiya.formDetail, "医疗")
        self.assertEqual(p_amiya.familyName, "阿米娅")

        p_var = parse_character_comment(
            RawMetaEntry("v0.5", 791, "[变格角色]:凯尔希炭(本格为凯尔希)", True)
        )
        self.assertEqual(p_var.formTag, "变格")
        self.assertEqual(p_var.familyName, "凯尔希")

        p_frost_r6 = parse_character_comment(RawMetaEntry("v0.2", 419, "[联动角色]:Frost", False))
        p_frost_aus = parse_character_comment(
            RawMetaEntry("v0.2", 576, "[角色]:Frost（日落即逝）", False)
        )
        self.assertNotEqual(p_frost_r6.familyName, p_frost_aus.familyName)

    def test_diff_and_portrait_map_invariants(self) -> None:
        """验证跨版本 Diff、UID 复用护栏、实体合流、visualDuplicateOf 防线与 fallbackPackId。"""
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            version_files = _write_synthetic_worldbooks(tmp_path)
            cat_paths = _write_synthetic_catalog(tmp_path)

            diff_report = analyze_worldbooks(version_files)
            self.assertEqual(diff_report["versionStats"][0]["characterEntries"], 9)
            self.assertEqual(diff_report["versionStats"][1]["characterEntries"], 11)
            self.assertEqual(diff_report["summary"]["totalUidRepurposedEvents"], 1)
            self.assertEqual(
                diff_report["transitions"][0]["uidRepurposedFromNonChar"][0]["uid"], 465
            )
            fam_names = {f["familyName"] for f in diff_report["multiFormFamilies"]}
            self.assertNotIn("Frost", fam_names)
            self.assertTrue({"凯尔希", "薇薇安娜"}.issubset(fam_names))

            catalog = load_unified_catalog(*cat_paths)
            map_doc, _ = build_worldbook_portrait_map(diff_report, catalog)
            errors = validate_worldbook_portrait_map_doc(
                map_doc,
                catalog=catalog,
                merged_from_ids={"npc:薇薇安"},
            )
            self.assertEqual(errors, [], f"校验不应报错: {errors}")

            by_id = {e["id"]: e for e in map_doc["entries"]}

            # 1. 凯尔希常规：绝不指向 visualDuplicateOf 冗余包 char_003_kalts_1
            self.assertEqual(by_id["wb:11"]["entityId"], "char_003_kalts")
            self.assertEqual(by_id["wb:11"]["packId"], "avg_003_kalts_1")
            self.assertEqual(by_id["wb:11"]["matchStatus"], "exact")

            # 2. 凯尔希巴别塔 & 异格 & 愚人节变格
            self.assertEqual(by_id["wb:384"]["packId"], "avg_npc_049")
            self.assertEqual(by_id["wb:841"]["packId"], "avg_1052_kalts2_1")
            self.assertEqual(by_id["wb:791"]["entityId"], "pack:avg_npc_2252_1")
            self.assertEqual(by_id["wb:791"]["packId"], "avg_npc_2252_1")

            # 3. 薇薇安娜幼年：已合流至 char_4098_vvana
            self.assertEqual(by_id["wb:631"]["entityId"], "char_4098_vvana")
            self.assertEqual(by_id["wb:631"]["packId"], "avg_npc_1121_1")

            # 4. 麒麟R夜刀异格：仓库无异格包 -> packId=None + fallbackPackId=avg_502_yato_1
            self.assertEqual(by_id["wb:286"]["entityId"], "char_502_nblade")
            self.assertIsNone(by_id["wb:286"]["packId"])
            self.assertEqual(by_id["wb:286"]["fallbackPackId"], "avg_502_yato_1")
            self.assertEqual(by_id["wb:286"]["matchStatus"], "fallback_only")

            # 5. Frost 消歧
            self.assertIsNone(by_id["wb:419"]["entityId"])
            self.assertEqual(by_id["wb:419"]["matchStatus"], "unmatched")
            self.assertEqual(by_id["wb:576"]["entityId"], "npc:Frost")
            self.assertEqual(by_id["wb:576"]["packId"], "npc_2003_frost_1")

            # 6. 终末地佩丽卡
            self.assertIsNone(by_id["wb:358"]["entityId"])
            self.assertEqual(by_id["wb:358"]["matchReason"], "endfield_not_in_ak_catalog")

            # 7. uid=465 复用护栏
            self.assertEqual(by_id["wb:465"]["versions"], ["v0.2"])
            self.assertEqual(map_doc["uidReuseGuards"][0]["uid"], 465)
            self.assertEqual(map_doc["uidReuseGuards"][0]["nonCharVersions"], ["v0.1"])

    def test_validator_catches_forbidden_and_redundant_violations(self) -> None:
        """负向测试：校验器必须拦截正文泄露、冗余包指向、未合流实体与状态字段冲突。"""
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            version_files = _write_synthetic_worldbooks(tmp_path)
            cat_paths = _write_synthetic_catalog(tmp_path)
            diff_report = analyze_worldbooks(version_files)
            catalog = load_unified_catalog(*cat_paths)
            map_doc, _ = build_worldbook_portrait_map(diff_report, catalog)

            # 场景 A：违规指向 visualDuplicateOf 冗余包
            bad_dup = json.loads(json.dumps(map_doc))
            for e in bad_dup["entries"]:
                if e["id"] == "wb:11":
                    e["packId"] = "char_003_kalts_1"
            errs_dup = validate_worldbook_portrait_map_doc(bad_dup, catalog=catalog)
            self.assertTrue(any("visualDuplicateOf" in err for err in errs_dup))

            # 场景 B：违规出现 content 字段
            bad_content = json.loads(json.dumps(map_doc))
            bad_content["entries"][0]["content"] = "leak"
            errs_content = validate_worldbook_portrait_map_doc(bad_content, catalog=catalog)
            self.assertTrue(any("content" in err for err in errs_content))

            # 场景 C：违规使用未合流 fromEntityId
            bad_merge = json.loads(json.dumps(map_doc))
            for e in bad_merge["entries"]:
                if e["id"] == "wb:631":
                    e["entityId"] = "npc:薇薇安"
            errs_merge = validate_worldbook_portrait_map_doc(
                bad_merge,
                catalog=catalog,
                merged_from_ids={"npc:薇薇安"},
            )
            self.assertTrue(any("未合流" in err for err in errs_merge))

            # 场景 D：fallback_only 缺少 fallbackPackId
            bad_fb = json.loads(json.dumps(map_doc))
            for e in bad_fb["entries"]:
                if e["id"] == "wb:286":
                    e["fallbackPackId"] = None
            errs_fb = validate_worldbook_portrait_map_doc(bad_fb, catalog=catalog)
            self.assertTrue(any("fallback_only" in err for err in errs_fb))


if __name__ == "__main__":
    unittest.main()
