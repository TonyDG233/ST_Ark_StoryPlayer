"""世界书元数据解析、跨版本 Diff、漏网归因与立绘映射初稿管线单测（stdlib unittest，含零正文泄露硬断言）。"""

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
    build_forensics_report,
    build_worldbook_portrait_map,
    load_unified_catalog,
    render_forensics_markdown,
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


def _write_synthetic_catalog(tmp_path: Path) -> dict[str, Path]:
    cat_path = tmp_path / "character_catalog.json"
    layouts_path = tmp_path / "portrait_layouts.json"
    ent_path = tmp_path / "character_entities.json"
    nam_path = tmp_path / "character_names.json"
    sta_path = tmp_path / "character_states.json"
    prts_char_path = tmp_path / "character_table.json"
    prts_patch_path = tmp_path / "char_patch_table.json"
    prts_meta_path = tmp_path / "char_meta_table.json"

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
            "char_456_ash_1": {
                "entityId": "char_456_ash",
                "canonicalName": "灰烬",
                "nameStatus": "mapped",
                "packRole": "operator",
                "frequency": 500,
                "aliases": [],
            },
            "char_458_rfrost_1": {
                "entityId": "char_458_rfrost",
                "canonicalName": "霜华",
                "nameStatus": "mapped",
                "packRole": "operator",
                "frequency": 175,
                "aliases": [],
            },
            "npc_2003_frost_1": {
                "entityId": "npc:Frost",
                "canonicalName": "Frost",
                "nameStatus": "mapped",
                "packRole": "story_default",
                "frequency": 40,
                "aliases": [],
            },
            "avg_npc_061": {
                "entityId": "npc:玛莉娅",
                "canonicalName": "玛莉娅",
                "nameStatus": "mapped",
                "packRole": "early_npc",
                "frequency": 400,
                "aliases": [],
            },
            "avg_npc_171_1": {
                "entityId": "npc:艾利奥特",
                "canonicalName": "艾利奥特",
                "nameStatus": "mapped",
                "packRole": "early_npc",
                "frequency": 200,
                "aliases": [],
            },
            "avg_npc_249_1": {
                "entityId": "pack:avg_npc_249_1",
                "canonicalName": "avg_npc_249_1",
                "nameStatus": "unmapped",
                "packRole": "early_npc",
                "frequency": 0,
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
            "char_010_chen_1": {
                "entityId": "char_010_chen",
                "canonicalName": "陈",
                "nameStatus": "mapped",
                "packRole": "operator",
                "frequency": 600,
                "aliases": [],
            },
        },
    }
    layouts_doc = {
        "schemaVersion": 2,
        "portraits": {
            # online-only 大写异格包与新干员包
            "avg_1029_Yato2_1": {"sprites": [{"name": "avg_1029_Yato2_1$1"}]},
            "avg_4246_dminon_1": {"sprites": [{"name": "avg_4246_dminon_1$1"}]},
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
            # 模拟被误标为 generic 的 Touch 立绘包
            "avg_npc_249_1": {"generic": True, "extraAliases": ["罗德岛女干员"]},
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
    prts_char_doc = {
        "char_456_ash": {"name": "灰烬", "appellation": "Ash"},
        "char_458_rfrost": {"name": "霜华", "appellation": "Frost"},
        "char_502_nblade": {"name": "夜刀", "appellation": "Yato"},
        "char_1029_yato2": {"name": "麒麟R夜刀", "appellation": "Kirin R Yato"},
        "char_4246_dminon": {"name": "国度", "appellation": "Территория"},
    }
    prts_patch_doc = {"patchChars": {}}
    prts_meta_doc = {
        "spCharGroups": {
            "char_502_nblade": ["char_502_nblade", "char_1029_yato2"],
        }
    }

    cat_path.write_text(json.dumps(cat_doc, ensure_ascii=False), encoding="utf-8")
    layouts_path.write_text(json.dumps(layouts_doc, ensure_ascii=False), encoding="utf-8")
    ent_path.write_text(json.dumps(ent_doc, ensure_ascii=False), encoding="utf-8")
    nam_path.write_text(json.dumps(nam_doc, ensure_ascii=False), encoding="utf-8")
    sta_path.write_text(json.dumps(sta_doc, ensure_ascii=False), encoding="utf-8")
    prts_char_path.write_text(json.dumps(prts_char_doc, ensure_ascii=False), encoding="utf-8")
    prts_patch_path.write_text(json.dumps(prts_patch_doc, ensure_ascii=False), encoding="utf-8")
    prts_meta_path.write_text(json.dumps(prts_meta_doc, ensure_ascii=False), encoding="utf-8")

    return {
        "catalog_path": cat_path,
        "layouts_path": layouts_path,
        "entities_path": ent_path,
        "names_path": nam_path,
        "states_path": sta_path,
        "prts_char_table_path": prts_char_path,
        "prts_patch_table_path": prts_patch_path,
        "prts_meta_table_path": prts_meta_path,
    }


def _write_synthetic_worldbooks(tmp_path: Path) -> list[tuple[str, Path]]:
    v1_path = tmp_path / "wb_v0.1.json"
    v2_path = tmp_path / "wb_v0.2.json"

    v1_entries = {
        "11": _make_entry(11, "[角色]:凯尔希(简略本格,与巴别塔选一开)", SENTINEL_CHAR_BODY, False),
        "71": _make_entry(71, "[角色]:瑕光", SENTINEL_CHAR_BODY, False),
        "181": _make_entry(181, "[角色]:Touch", SENTINEL_CHAR_BODY, False),
        "384": _make_entry(384, "[角色]:凯尔希(巴别塔,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "791": _make_entry(791, "[变格角色]:凯尔希炭(本格为凯尔希)", SENTINEL_CHAR_BODY, True),
        "195": _make_entry(195, "[角色]:薇薇安娜(本格,与幼年选一开)", SENTINEL_CHAR_BODY, False),
        "631": _make_entry(631, "[角色]:薇薇安娜·冯·霍赫贝格(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "286": _make_entry(286, "[角色]:麒麟R夜刀(异格,与本格选一开)", SENTINEL_CHAR_BODY, False),
        "416": _make_entry(416, "[角色]:Ash", SENTINEL_CHAR_BODY, False),
        "419": _make_entry(419, "[角色]:Frost（彩六）", SENTINEL_CHAR_BODY, False),
        "576": _make_entry(576, "[角色]:Frost（日落即逝）", SENTINEL_CHAR_BODY, False),
        "589": _make_entry(589, "[角色]:陈晖洁(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "674": _make_entry(674, "[角色]:艾利奥特·格罗夫(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "358": _make_entry(358, "[角色]:佩丽卡(同终末地条目)", SENTINEL_CHAR_BODY, False),
        "465": _make_entry(465, "[设定]:泰拉经济体系", SENTINEL_NONCHAR_BODY, False),
        "970": _make_entry(970, "[阿米娅的衣柜]:阿米娅的衣柜", SENTINEL_NONCHAR_BODY, True),
    }

    v2_entries = {
        "11": _make_entry(11, "[角色]:凯尔希(简略本格,与异格、巴别塔选一开)", SENTINEL_CHAR_BODY, False),
        "71": _make_entry(71, "[角色]:瑕光", SENTINEL_CHAR_BODY, False),
        "181": _make_entry(181, "[角色]:Touch", SENTINEL_CHAR_BODY, False),
        "384": _make_entry(384, "[角色]:凯尔希(巴别塔,与本格、异格选一开)", SENTINEL_CHAR_BODY, True),
        "841": _make_entry(841, "[角色]:凯尔希·思衡托(异格,与本格、巴别塔选一开)", SENTINEL_CHAR_BODY, True),
        "791": _make_entry(791, "[变格角色]:凯尔希炭(本格为凯尔希)", SENTINEL_CHAR_BODY, True),
        "195": _make_entry(195, "[角色]:薇薇安娜(本格,与幼年选一开)", SENTINEL_CHAR_BODY, False),
        "631": _make_entry(631, "[角色]:薇薇安娜·冯·霍赫贝格(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "286": _make_entry(286, "[联动角色]:麒麟R夜刀(异格,与本格选一开)", SENTINEL_CHAR_BODY, False),
        "416": _make_entry(416, "[联动角色]:Ash", SENTINEL_CHAR_BODY, False),
        "419": _make_entry(419, "[联动角色]:Frost", SENTINEL_CHAR_BODY, False),
        "576": _make_entry(576, "[角色]:Frost（日落即逝）", SENTINEL_CHAR_BODY, False),
        "589": _make_entry(589, "[角色]:陈晖洁(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "674": _make_entry(674, "[角色]:艾利奥特·格罗夫(幼年,与本格选一开)", SENTINEL_CHAR_BODY, True),
        "358": _make_entry(358, "[角色]:佩丽卡(同终末地条目)", SENTINEL_CHAR_BODY, False),
        "465": _make_entry(465, "[角色]:黎", SENTINEL_CHAR_BODY, False),
        "1026": _make_entry(1026, "[角色]:国度", SENTINEL_CHAR_BODY, False),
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
            cat_kw = _write_synthetic_catalog(tmp_path)

            for ver, path in version_files:
                raw_meta = load_worldbook_metadata(path, ver)
                for item in raw_meta:
                    self.assertFalse(hasattr(item, "content"))
                    self.assertNotIn(SENTINEL_CHAR_BODY, repr(item))
                    self.assertNotIn(SENTINEL_NONCHAR_BODY, repr(item))
                    self.assertNotIn(SENTINEL_TRIGGER_KEY, repr(item))

            diff_report = analyze_worldbooks(version_files)
            diff_json_path = tmp_path / "worldbook_version_diff.json"
            diff_md_path = tmp_path / "worldbook_version_diff.md"
            write_diff_reports(diff_report, diff_json_path, diff_md_path)

            catalog = load_unified_catalog(**cat_kw)
            map_doc, notes = build_worldbook_portrait_map(diff_report, catalog)
            forensics = build_forensics_report(
                map_doc,
                catalog,
                round1_unmatched_ids={"wb:71", "wb:181", "wb:416", "wb:419", "wb:358", "wb:1026"},
                round1_fallback_ids={"wb:286", "wb:589", "wb:674"},
            )

            draft_path = tmp_path / "draft_worldbook_portrait_map.json"
            review_path = tmp_path / "worldbook_map_review_needed.md"
            schema_path = tmp_path / "schema_s18_proposal.md"
            forensics_json_path = tmp_path / "unmatched_forensics.json"
            forensics_md_path = tmp_path / "unmatched_forensics.md"

            draft_path.write_text(json.dumps(map_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            review_path.write_text(render_review_markdown(map_doc, notes, catalog, {}), encoding="utf-8")
            schema_path.write_text(render_schema_s18_proposal(map_doc), encoding="utf-8")
            forensics_json_path.write_text(json.dumps(forensics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            forensics_md_path.write_text(render_forensics_markdown(forensics), encoding="utf-8")

            for out_file in (
                diff_json_path,
                diff_md_path,
                draft_path,
                review_path,
                schema_path,
                forensics_json_path,
                forensics_md_path,
            ):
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

    def test_diff_and_upgraded_portrait_map_invariants(self) -> None:
        """验证英文 appellation、online-only 大写包、本名 NPC、generic 捞回与 visualDuplicateOf 防线。"""
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            version_files = _write_synthetic_worldbooks(tmp_path)
            cat_kw = _write_synthetic_catalog(tmp_path)

            diff_report = analyze_worldbooks(version_files)
            self.assertEqual(diff_report["summary"]["totalUidRepurposedEvents"], 1)
            self.assertEqual(
                diff_report["transitions"][0]["uidRepurposedFromNonChar"][0]["uid"], 465
            )
            fam_names = {f["familyName"] for f in diff_report["multiFormFamilies"]}
            self.assertNotIn("Frost", fam_names)
            self.assertTrue({"凯尔希", "薇薇安娜"}.issubset(fam_names))

            catalog = load_unified_catalog(**cat_kw)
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

            # 2. PRTS 英文 appellation 自动命中：Ash -> char_456_ash；彩六 Frost -> char_458_rfrost；乐队 Frost -> npc:Frost
            self.assertEqual(by_id["wb:416"]["entityId"], "char_456_ash")
            self.assertEqual(by_id["wb:416"]["packId"], "char_456_ash_1")
            self.assertEqual(by_id["wb:419"]["entityId"], "char_458_rfrost")
            self.assertEqual(by_id["wb:419"]["packId"], "char_458_rfrost_1")
            self.assertEqual(by_id["wb:576"]["entityId"], "npc:Frost")
            self.assertEqual(by_id["wb:576"]["packId"], "npc_2003_frost_1")

            # 3. online-only 大写异格包 avg_1029_Yato2_1 & 线上干员包 avg_4246_dminon_1 精确命中
            self.assertEqual(by_id["wb:286"]["entityId"], "char_502_nblade")
            self.assertEqual(by_id["wb:286"]["packId"], "avg_1029_Yato2_1")
            self.assertEqual(by_id["wb:286"]["matchStatus"], "exact")
            self.assertEqual(by_id["wb:1026"]["entityId"], "char_4246_dminon")
            self.assertEqual(by_id["wb:1026"]["packId"], "avg_4246_dminon_1")

            # 4. 干员本名 NPC 命中 & 幼年合并包命中 & generic 池捞回 Touch
            self.assertEqual(by_id["wb:71"]["entityId"], "npc:玛莉娅")
            self.assertEqual(by_id["wb:71"]["packId"], "avg_npc_061")
            self.assertEqual(by_id["wb:181"]["entityId"], "pack:avg_npc_249_1")
            self.assertEqual(by_id["wb:181"]["packId"], "avg_npc_249_1")

            # 5. 真正缺幼年包的陈晖洁(幼年) 保持 fallback_only
            self.assertEqual(by_id["wb:589"]["entityId"], "char_010_chen")
            self.assertIsNone(by_id["wb:589"]["packId"])
            self.assertEqual(by_id["wb:589"]["fallbackPackId"], "char_010_chen_1")
            self.assertEqual(by_id["wb:589"]["matchStatus"], "fallback_only")

            # 6. 终末地佩丽卡保持 unmatched
            self.assertIsNone(by_id["wb:358"]["entityId"])
            self.assertEqual(by_id["wb:358"]["matchReason"], "endfield_not_in_ak_catalog")

            # 7. 二分归因报告准确切分 A/B 栏
            forensics = build_forensics_report(
                map_doc,
                catalog,
                round1_unmatched_ids={"wb:71", "wb:181", "wb:416", "wb:419", "wb:358", "wb:1026"},
                round1_fallback_ids={"wb:286", "wb:589"},
            )
            self.assertEqual(forensics["summary"]["columnARecoveredFromUnmatched"], 5)
            self.assertEqual(forensics["summary"]["columnBConfirmedNoAvgPortrait"], 1)
            self.assertEqual(forensics["summary"]["columnARecoveredFromFallback"], 1)
            self.assertEqual(forensics["summary"]["columnBConfirmedNoFormPack"], 1)

    def test_real_repo_worldbook_portrait_map_passes_all_invariants(self) -> None:
        """实库回归：校验已正式落盘的 data/generated/worldbook_portrait_map.json 全量通过 §18 硬校验。"""
        repo = Path(__file__).resolve().parents[3]
        target = repo / "data" / "generated" / "worldbook_portrait_map.json"
        if not target.is_file():
            return
        doc = json.loads(target.read_text(encoding="utf-8"))
        catalog = load_unified_catalog(
            catalog_path=repo / "data/generated/character_catalog.json",
            entities_path=repo / "data/overrides/character_entities.json",
            names_path=repo / "data/overrides/character_names.json",
            states_path=repo / "data/overrides/character_states.json",
            layouts_path=repo / "data/generated/portrait_layouts.json",
            prts_char_table_path=repo / "reference/prts_cache/character_table.json",
            prts_patch_table_path=repo / "reference/prts_cache/char_patch_table.json",
            prts_meta_table_path=repo / "reference/prts_cache/char_meta_table.json",
        )
        ent_ov = json.loads((repo / "data/overrides/character_entities.json").read_text(encoding="utf-8"))
        merged_from_ids = {
            str(m["fromEntityId"]).strip()
            for m in ent_ov.get("merges", [])
            if isinstance(m, dict) and m.get("fromEntityId")
        }
        errors = validate_worldbook_portrait_map_doc(
            doc, catalog=catalog, merged_from_ids=merged_from_ids
        )
        self.assertEqual(errors, [], f"正式表校验不应有错误: {errors[:5]}")
        self.assertEqual(doc["stats"]["totalEntries"], 813)
        self.assertEqual(doc["stats"]["lowConfidenceCount"], 0)
        by_id = {e["id"]: e for e in doc["entries"]}
        self.assertEqual(by_id["wb:286"]["packId"], "avg_1029_Yato2_1")
        self.assertEqual(by_id["wb:291"]["packId"], "avg_1030_noirc2_1")
        self.assertEqual(by_id["wb:1011"]["entityId"], "char_450_necras")
        self.assertEqual(by_id["wb:1011"]["packId"], "avg_npc_722_1")
        self.assertEqual(by_id["wb:1011"]["reviewStatus"], "verified")
        self.assertEqual(by_id["wb:674"]["entityId"], "char_472_pasngr")
        self.assertEqual(by_id["wb:674"]["packId"], "avg_npc_171_1")
        self.assertEqual(by_id["wb:424"]["entityId"], "npc:孽茨雷")
        self.assertEqual(by_id["wb:424"]["packId"], "avg_npc_420_1")

    def test_validator_catches_forbidden_and_redundant_violations(self) -> None:
        """负向测试：校验器必须拦截正文泄露、冗余包指向、未合流实体与状态字段冲突。"""
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            version_files = _write_synthetic_worldbooks(tmp_path)
            cat_kw = _write_synthetic_catalog(tmp_path)
            diff_report = analyze_worldbooks(version_files)
            catalog = load_unified_catalog(**cat_kw)
            map_doc, _ = build_worldbook_portrait_map(diff_report, catalog)

            bad_dup = json.loads(json.dumps(map_doc))
            for e in bad_dup["entries"]:
                if e["id"] == "wb:11":
                    e["packId"] = "char_003_kalts_1"
            errs_dup = validate_worldbook_portrait_map_doc(bad_dup, catalog=catalog)
            self.assertTrue(any("visualDuplicateOf" in err for err in errs_dup))

            bad_content = json.loads(json.dumps(map_doc))
            bad_content["entries"][0]["content"] = "leak"
            errs_content = validate_worldbook_portrait_map_doc(bad_content, catalog=catalog)
            self.assertTrue(any("content" in err for err in errs_content))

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

            bad_fb = json.loads(json.dumps(map_doc))
            for e in bad_fb["entries"]:
                if e["id"] == "wb:589":
                    e["fallbackPackId"] = None
            errs_fb = validate_worldbook_portrait_map_doc(bad_fb, catalog=catalog)
            self.assertTrue(any("fallback_only" in err for err in errs_fb))


if __name__ == "__main__":
    unittest.main()
