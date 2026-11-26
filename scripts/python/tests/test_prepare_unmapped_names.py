"""MVP-2 unmapped 角色核验队列生成器单测（纯标准库 unittest）。"""

from __future__ import annotations

from pathlib import Path
import sys
import unittest

PY_ROOT = Path(__file__).resolve().parents[1]
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

from tagging import prepare_unmapped_names as pun  # noqa: E402
from tagging.aggregate_unmapped_drafts import aggregate_unmapped_drafts  # noqa: E402
from build_character_catalog import _load_name_overrides  # noqa: E402
import json
import tempfile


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

    def test_aggregate_unmapped_drafts_preserves_human_and_passes_catalog_loader(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            batch = root / "batch"
            (batch / "results").mkdir(parents=True)
            (root / "data" / "overrides").mkdir(parents=True)
            (root / "data" / "checks").mkdir(parents=True)

            (batch / "batch_manifest.json").write_text(
                json.dumps(
                    {
                        "pages": [
                            {
                                "pageKey": "un_p01",
                                "items": [
                                    {"packId": "p_human", "prtsUrl": None},
                                    {"packId": "p_named", "prtsUrl": "https://prts.wiki/w/X"},
                                    {"packId": "p_generic", "prtsUrl": None},
                                    {"packId": "p_prop", "prtsUrl": None},
                                ],
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (batch / "results" / "un_p01.json").write_text(
                json.dumps(
                    {
                        "pageKey": "un_p01",
                        "items": [
                            {"packId": "p_human", "decision": "generic", "archetypeTags": ["自动覆盖"], "confidenceScore": 0.72, "note": "不应覆盖人工"},
                            {"packId": "p_named", "decision": "named", "name": "测试具名", "extraAliases": ["别名"], "confidenceScore": 0.92, "note": "PRTS核验"},
                            {"packId": "p_generic", "decision": "generic", "archetypeTags": ["通用士兵"], "extraAliases": ["士兵"], "confidenceScore": 0.80, "note": "复用"},
                            {"packId": "p_prop", "decision": "non_character", "assetKind": "item_or_prop", "confidenceScore": 0.91, "note": "道具"},
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            ov_path = root / "data" / "overrides" / "character_names.json"
            ov_path.write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "names": {
                            "p_human": {
                                "name": "人工锁死名",
                                "extraAliases": [],
                                "archetypeTags": [],
                                "source": "prts-wiki",
                                "confidence": "high",
                            }
                        },
                        "uncertain": [],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            q_path = root / "data" / "checks" / "unmapped_review_queue.json"
            q_path.write_text(
                json.dumps({"items": {"p_human": {}, "p_named": {}, "p_generic": {}, "p_prop": {}}, "summary": {}}),
                encoding="utf-8",
            )

            stats = aggregate_unmapped_drafts(repo_root=root, batch_dir=batch, names_override_path=ov_path, queue_path=q_path)
            self.assertEqual(stats["preservedHuman"], 1)
            self.assertEqual(stats["writtenAuto"], 3)
            loaded = _load_name_overrides(ov_path)
            self.assertEqual(loaded["p_human"]["name"], "人工锁死名")
            self.assertEqual(loaded["p_named"]["name"], "测试具名")
            self.assertTrue(loaded["p_generic"]["generic"])
            self.assertTrue(loaded["p_prop"]["nonCharacter"])

    def test_real_repo_character_names_loads_cleanly_and_covers_all_484(self) -> None:
        repo_root = Path(__file__).resolve().parents[3]
        ov_path = repo_root / "data" / "overrides" / "character_names.json"
        q_path = repo_root / "data" / "checks" / "unmapped_review_queue.json"
        if not ov_path.is_file() or not q_path.is_file():
            self.skipTest("overrides/queue 缺失")
        loaded = _load_name_overrides(ov_path)
        q = json.loads(q_path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(loaded), 506)
        for pid in q["items"]:
            self.assertIn(pid, loaded, f"未映射包 {pid} 缺少可用初稿")


if __name__ == "__main__":
    unittest.main()
