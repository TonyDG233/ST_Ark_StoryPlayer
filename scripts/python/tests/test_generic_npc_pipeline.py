"""通用 NPC 结构化语义校验、批次选样与聚合单测（stdlib unittest）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.aggregate_generic_npc_batch import aggregate_generic_npc_batches  # noqa: E402
from tagging.build_generic_npc_batch import select_diverse_pilot  # noqa: E402
from tagging.validate_generic_npc_results import (  # noqa: E402
    NON_HUMAN_ROLES,
    RACE_FALLBACKS,
    TERRA_RACES,
    VALID_RACES,
    VALID_ROLES,
    load_generic_npc_pool,
    validate_generic_npc_payload,
)


class GenericNpcPipelineTests(unittest.TestCase):
    def test_role_enum_controlled_size_and_non_human_split(self) -> None:
        self.assertLessEqual(len(VALID_ROLES), 20)
        self.assertEqual(len(VALID_ROLES), 18)
        self.assertEqual(NON_HUMAN_ROLES, frozenset({"动物生物", "机械无人机", "灵体异类"}))
        self.assertNotIn("动物非人", VALID_ROLES)
        # PRTS 真源 36 泰拉种族 + 4 工程安全兜底值
        self.assertEqual(len(TERRA_RACES), 36)
        self.assertEqual(len(RACE_FALLBACKS), 4)
        self.assertEqual(len(VALID_RACES), 40)
        self.assertIn("札拉克", VALID_RACES)
        self.assertNotIn("扎拉克", VALID_RACES)
        self.assertIn("阿纳缇", VALID_RACES)
        self.assertNotIn("阿纳提", VALID_RACES)

    def test_validator_enforces_schema_16_constraints(self) -> None:
        valid = {
            "avg_npc_228_1": {
                "region": "维多利亚",
                "role": "士兵",
                "gender": "male",
                "ageGroup": "adult",
                "visualBrief": "维多利亚灰甲步兵、持长枪、戴半面罩",
                "keywords": ["维多利亚士兵", "城防兵", "步兵", "守卫"],
            },
            "avg_npc_900_1": {
                "region": "通用",
                "role": "机械无人机",
                "gender": "unknown",
                "ageGroup": "unknown",
                "visualBrief": "全身银灰金属壳体的圆润小型工业无人机",
                "keywords": ["无人机", "机械体", "工业机器人"],
            },
            "avg_npc_901_1": {
                "region": "炎国",
                "role": "灵体异类",
                "gender": "unknown",
                "ageGroup": "unknown",
                "visualBrief": "通体黑墨勾红边的圆润古怪炎国水墨小兽",
                "keywords": ["墨魉", "水墨精怪", "画中造物"],
            },
            "avg_npc_902_1": {
                "region": "卡兹戴尔",
                "role": "动物生物",
                "gender": "unknown",
                "ageGroup": "unknown",
                "visualBrief": "深灰体毛背覆米白骨甲的成年四足沙地兽",
                "keywords": ["沙地兽", "荒野动物", "骨甲小兽"],
            },
        }
        self.assertEqual(
            validate_generic_npc_payload(
                valid,
                allowed_packs={"avg_npc_228_1", "avg_npc_900_1", "avg_npc_901_1", "avg_npc_902_1"},
            ),
            [],
        )

        # 1. region 禁止空/其他/无；非人三类禁止 male/female；visualBrief 长度与引号禁令
        bad = {
            "avg_npc_228_1": {
                "region": "其他",
                "role": "士兵",
                "gender": "male",
                "ageGroup": "adult",
                "visualBrief": "士兵",  # < 15 字
                "keywords": ["士兵", "守卫"],  # < 3
            },
            "avg_npc_900_1": {
                "region": "",
                "role": "动物生物",
                "gender": "male",  # 非人三类必须 unknown
                "ageGroup": "unknown",
                "visualBrief": "“喵呜”全身黑色短毛流浪猫蜷缩待机状",  # 含引号
                "keywords": ["猫", "黑猫", "猫"],  # 重复词
            },
            "avg_npc_901_1": {
                "region": "炎国",
                "role": "灵体异类",
                "gender": "female",  # 灵体异类必须 unknown
                "ageGroup": "unknown",
                "visualBrief": "通体黑墨勾红边的圆润古怪炎国水墨小兽",
                "keywords": ["墨魉", "精怪", "水墨"],
            },
        }
        errs = validate_generic_npc_payload(
            bad,
            allowed_packs={"avg_npc_228_1", "avg_npc_900_1", "avg_npc_901_1"},
        )
        fields = {(e.pack_id, e.field) for e in errs}
        self.assertIn(("avg_npc_228_1", "region"), fields)
        self.assertIn(("avg_npc_228_1", "visualBrief"), fields)
        self.assertIn(("avg_npc_228_1", "keywords"), fields)
        self.assertIn(("avg_npc_900_1", "region"), fields)
        self.assertIn(("avg_npc_900_1", "gender"), fields)
        self.assertIn(("avg_npc_900_1", "visualBrief"), fields)
        self.assertIn(("avg_npc_901_1", "gender"), fields)

        # 2. race 校验：拒绝错字（扎拉克/阿纳提）以及非人角色与人类种族错配
        bad_race = {
            "avg_npc_228_1": {
                "region": "维多利亚",
                "role": "士兵",
                "gender": "male",
                "ageGroup": "adult",
                "race": "扎拉克",
                "visualBrief": "维多利亚灰甲步兵、持长枪、戴半面罩",
                "keywords": ["维多利亚士兵", "城防兵", "步兵"],
            },
            "avg_npc_900_1": {
                "region": "通用",
                "role": "机械无人机",
                "gender": "unknown",
                "ageGroup": "unknown",
                "race": "菲林",
                "visualBrief": "全身银灰金属壳体的圆润小型工业无人机",
                "keywords": ["无人机", "机械体", "工业机器人"],
            },
        }
        race_errs = validate_generic_npc_payload(
            bad_race,
            allowed_packs={"avg_npc_228_1", "avg_npc_900_1"},
            require_race=True,
        )
        race_fields = {(e.pack_id, e.field) for e in race_errs}
        self.assertIn(("avg_npc_228_1", "race"), race_fields)
        self.assertIn(("avg_npc_900_1", "race"), race_fields)

    def test_aggregator_merges_overrides_and_rejects_duplicates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat_p = root / "character_catalog.json"
            ov_names = root / "character_names.json"
            cat_p.write_text(
                json.dumps(
                    {
                        "characters": {
                            "npc_b": {"isGenericNpc": True},
                            "npc_a": {"isGenericNpc": True},
                        }
                    }
                ),
                encoding="utf-8",
            )
            ov_names.write_text(json.dumps({"names": {}}), encoding="utf-8")

            b1 = root / "batch_1.json"
            b2 = root / "batch_2.json"
            b1.write_text(
                json.dumps(
                    {
                        "npc_b": {
                            "region": "维多利亚",
                            "role": "平民",
                            "gender": "male",
                            "ageGroup": "adult",
                            "visualBrief": "穿白衬衫褐马甲戴报童帽的维多利亚市民",
                            "keywords": ["市民", "平民", "报童帽"],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            b2.write_text(
                json.dumps(
                    {
                        "npc_a": {
                            "region": "哥伦比亚",
                            "role": "囚犯",
                            "gender": "male",
                            "ageGroup": "adult",
                            "visualBrief": "穿灰白条纹连体囚服拖脚镣的监狱男囚犯",
                            "keywords": ["囚犯", "犯人", "曼斯菲尔德"],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            ov_sem = root / "override.json"
            ov_sem.write_text(
                json.dumps({"items": {"npc_b": {"role": "演艺文媒"}}}, ensure_ascii=False),
                encoding="utf-8",
            )
            out_p = root / "generic_npc_semantics.json"
            ordered = aggregate_generic_npc_batches(
                input_paths=[b1, b2],
                out_path=out_p,
                override_path=ov_sem,
                char_catalog_path=cat_p,
                names_override_path=ov_names,
                require_full_coverage=True,
            )
            self.assertEqual(list(ordered.keys()), ["npc_a", "npc_b"])
            self.assertEqual(ordered["npc_b"]["role"], "演艺文媒")
            self.assertTrue(out_p.read_text(encoding="utf-8").endswith("\n"))

            # 重复定义必须抛错
            with self.assertRaises(ValueError):
                aggregate_generic_npc_batches(
                    input_paths=[b1, b1],
                    out_path=out_p,
                    override_path=None,
                    char_catalog_path=cat_p,
                    names_override_path=ov_names,
                    require_full_coverage=False,
                )

    def test_diverse_pilot_selection_and_real_repo_full_table(self) -> None:
        synth = [
            {"packId": f"p_{i}", "frequency": 100 - i, "roleBucketHint": r, "hasLocalImage": True}
            for i, r in enumerate(["士兵", "平民", "贵族官员", "动物生物", "医生科研", "宗教人员"] * 3)
        ]
        picked = select_diverse_pilot(synth, count=12)
        self.assertEqual(len(picked), 12)
        buckets = {x["roleBucketHint"] for x in picked}
        self.assertEqual(len(buckets), 6)

        repo = Path(__file__).resolve().parents[3]
        cat_p = repo / "data/generated/character_catalog.json"
        ov_p = repo / "data/overrides/character_names.json"
        sem_p = repo / "data/generated/generic_npc_semantics.json"
        if cat_p.is_file() and ov_p.is_file():
            pool = load_generic_npc_pool(char_catalog_path=cat_p, names_override_path=ov_p)
            self.assertEqual(len(pool), 529)
            if sem_p.is_file():
                payload = json.loads(sem_p.read_text(encoding="utf-8"))
                errs = validate_generic_npc_payload(
                    payload,
                    allowed_packs=pool,
                    require_full_coverage=True,
                    require_race=True,
                )
                self.assertEqual(errs, [])
                self.assertEqual(len(payload), 529)


if __name__ == "__main__":
    unittest.main()
