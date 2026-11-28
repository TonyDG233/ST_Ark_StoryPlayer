"""通用 NPC 结构化语义校验与批次选样单测（stdlib unittest）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.build_generic_npc_batch import select_diverse_pilot  # noqa: E402
from tagging.validate_generic_npc_results import (  # noqa: E402
    load_generic_npc_pool,
    validate_generic_npc_payload,
)


class GenericNpcPipelineTests(unittest.TestCase):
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
                "role": "动物非人",
                "gender": "unknown",
                "ageGroup": "unknown",
                "visualBrief": "全身银灰金属壳体的圆润小型工业无人机",
                "keywords": ["无人机", "机械体", "工业机器人"],
            },
        }
        self.assertEqual(
            validate_generic_npc_payload(valid, allowed_packs={"avg_npc_228_1", "avg_npc_900_1"}),
            [],
        )

        # 1. region 禁止空/其他/无；动物非人禁止 male/female；visualBrief 长度与引号禁令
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
                "role": "动物非人",
                "gender": "male",  # 动物非人必须 unknown
                "ageGroup": "unknown",
                "visualBrief": "“喵呜”全身黑色短毛流浪猫蜷缩待机状",  # 含引号
                "keywords": ["猫", "黑猫", "猫"],  # 重复词
            },
        }
        errs = validate_generic_npc_payload(bad, allowed_packs={"avg_npc_228_1", "avg_npc_900_1"})
        fields = {(e.pack_id, e.field) for e in errs}
        self.assertIn(("avg_npc_228_1", "region"), fields)
        self.assertIn(("avg_npc_228_1", "visualBrief"), fields)
        self.assertIn(("avg_npc_228_1", "keywords"), fields)
        self.assertIn(("avg_npc_900_1", "region"), fields)
        self.assertIn(("avg_npc_900_1", "gender"), fields)
        self.assertIn(("avg_npc_900_1", "visualBrief"), fields)

    def test_diverse_pilot_selection_and_real_pool_size(self) -> None:
        synth = [
            {"packId": f"p_{i}", "frequency": 100 - i, "roleBucketHint": r, "hasLocalImage": True}
            for i, r in enumerate(["士兵", "平民", "贵族官员", "动物非人", "医生科研", "宗教人员"] * 3)
        ]
        picked = select_diverse_pilot(synth, count=12)
        self.assertEqual(len(picked), 12)
        buckets = {x["roleBucketHint"] for x in picked}
        self.assertEqual(len(buckets), 6)

        repo = Path(__file__).resolve().parents[3]
        cat_p = repo / "data/generated/character_catalog.json"
        ov_p = repo / "data/overrides/character_names.json"
        if cat_p.is_file() and ov_p.is_file():
            pool = load_generic_npc_pool(char_catalog_path=cat_p, names_override_path=ov_p)
            self.assertEqual(len(pool), 526)


if __name__ == "__main__":
    unittest.main()
