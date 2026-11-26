"""MVP-2 unmapped 角色核验队列生成器单测（纯标准库 unittest）。"""

from __future__ import annotations

from pathlib import Path
import sys
import unittest

PY_ROOT = Path(__file__).resolve().parents[1]
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from tagging import prepare_unmapped_names as pun  # noqa: E402


class PrepareUnmappedNamesTest(unittest.TestCase):
    def test_classification_respects_spec_1_6(self) -> None:
        char_cat = {
            "characters": {
                "avg_npc_356_1": {
                    "nameStatus": "unmapped",
                    "frequency": 300,
                    "chapters": ["activities/level_act16side_01_beg.txt"],
                    "observedSpeakers": [{"name": "伊万杰利斯塔十一世", "count": 200}, {"name": "教宗", "count": 80}],
                    "sprites": [{"name": f"s{i}"} for i in range(10)],
                },
                "avg_npc_001": {
                    "nameStatus": "unmapped",
                    "frequency": 500,
                    "chapters": ["activities/level_act16side_01_beg.txt"],
                    "observedSpeakers": [{"name": "市民", "count": 40}, {"name": "路人甲", "count": 30}],
                    "sprites": [{"name": "s1"}],
                },
                "avg_npc_1728_1": {
                    "nameStatus": "unmapped",
                    "frequency": 20,
                    "chapters": ["obt/main/level_main_15-01_beg.txt"],
                    "observedSpeakers": [{"name": "源石结晶体", "count": 3}],
                    "sprites": [{"name": "s1"}],
                },
                "avg_npc_298_1": {
                    "nameStatus": "unmapped",
                    "frequency": 466,
                    "chapters": ["activities/level_act15side_01_beg.txt"],
                    "observedSpeakers": [{"name": "宁小姐", "count": 100}],
                    "sprites": [{"name": "s1"}],
                },
            },
            "entities": {},
        }
        layouts = {"portraits": {}}
        overrides = {"names": {"avg_npc_298_1": {"name": "宁辞秋"}}}

        q = pun.build_unmapped_review_queue(char_cat, layouts, overrides)
        self.assertEqual(q["summary"]["totalUnmapped"], 4)
        self.assertEqual(q["items"]["avg_npc_298_1"]["candidateClass"], "already_overridden")
        self.assertEqual(q["items"]["avg_npc_356_1"]["candidateClass"], "A_prts_verified")
        self.assertEqual(q["items"]["avg_npc_356_1"]["suggestedName"], "伊万杰利斯塔十一世")
        self.assertEqual(q["items"]["avg_npc_001"]["candidateClass"], "B_generic_or_multi")
        self.assertEqual(q["items"]["avg_npc_1728_1"]["candidateClass"], "B_non_character_or_creature_suspect")
        self.assertEqual(q["items"]["avg_npc_1728_1"]["suggestedAssetKind"], "item_or_prop")


if __name__ == "__main__":
    unittest.main()
