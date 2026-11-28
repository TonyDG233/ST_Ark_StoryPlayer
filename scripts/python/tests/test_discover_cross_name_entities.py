"""discover_cross_name_entities.py 单元测试（4 层发现 + 同屏共存防误合并硬锁）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.discover_cross_name_entities import (  # noqa: E402
    discover_cross_name_entities,
    scan_onscreen_cooccurrence,
)


def _w(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


class DiscoverCrossNameEntitiesTests(unittest.TestCase):
    def test_four_layers_and_onscreen_cooccurrence_guard(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            assets = root / "assets"
            stories = assets / "1_stories" / "activities" / "act_demo"
            stories.mkdir(parents=True, exist_ok=True)

            # 剧情 1：姐姐(avg_npc_sis) 与 目标干员(avg_100_hero_1) 同屏站场 -> 必须拦截！
            (stories / "stage_01.txt").write_text(
                '[charslot(slot="l", name="avg_npc_sis")]\n'
                '[charslot(slot="r", name="avg_100_hero_1#2")]\n'
                '[name="海伦"]你好。\n'
                '[charslot]\n'
                '[charslot(slot="m", name="avg_npc_young")]\n'
                '[name="海"]小时候。\n',
                encoding="utf-8",
            )

            char_cat = root / "character_catalog.json"
            _w(
                char_cat,
                {
                    "characters": {
                        "avg_100_hero_1": {
                            "name": "海伦娜",
                            "canonicalName": "海伦娜",
                            "charId": "char_100_hero",
                            "entityId": "char_100_hero",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "story_default",
                            "stateLabel": "常规",
                            "frequency": 50,
                            "chapters": ["activities/act_demo/stage_01.txt"],
                            "observedSpeakers": [
                                {"name": "海伦娜", "count": 40},
                                {"name": "海", "count": 3},
                                {"name": "海伦", "count": 4},
                            ],
                        },
                        "char_100_hero_1": {
                            "name": "海伦娜",
                            "canonicalName": "海伦娜",
                            "charId": "char_100_hero",
                            "entityId": "char_100_hero",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "operator",
                            "stateLabel": "常规",
                            "frequency": 10,
                            "chapters": [],
                            "observedSpeakers": [],
                        },
                        "avg_npc_young": {
                            "name": "海",
                            "canonicalName": "海",
                            "charId": None,
                            "entityId": "npc:海",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "story_default",
                            "stateLabel": None,
                            "frequency": 12,
                            "chapters": ["activities/act_demo/stage_01.txt"],
                            "observedSpeakers": [{"name": "海", "count": 12}],
                        },
                        "avg_npc_sis": {
                            "name": "海伦",
                            "canonicalName": "海伦",
                            "charId": None,
                            "entityId": "npc:海伦",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "story_default",
                            "stateLabel": None,
                            "frequency": 15,
                            "chapters": ["activities/act_demo/stage_01.txt"],
                            "observedSpeakers": [{"name": "海伦", "count": 15}],
                        },
                        "avg_npc_q": {
                            "name": "海伦娜？",
                            "canonicalName": "海伦娜?",
                            "charId": None,
                            "entityId": "npc:海伦娜?",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "story_default",
                            "stateLabel": None,
                            "frequency": 8,
                            "chapters": [],
                            "observedSpeakers": [],
                        },
                        "avg_100_altname_1": {
                            "name": "本名乙",
                            "canonicalName": "本名乙",
                            "charId": None,
                            "entityId": "npc:本名乙",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "story_default",
                            "stateLabel": None,
                            "frequency": 20,
                            "chapters": [],
                            "observedSpeakers": [],
                        },
                        "avg_npc_title": {
                            "name": "星光骑士",
                            "canonicalName": "星光骑士",
                            "charId": None,
                            "entityId": "npc:星光骑士",
                            "nameStatus": "mapped",
                            "isGenericNpc": False,
                            "packRole": "story_default",
                            "stateLabel": None,
                            "frequency": 30,
                            "chapters": [],
                            "observedSpeakers": [],
                        },
                    },
                    "entities": {
                        "char_100_hero": {
                            "canonicalName": "海伦娜",
                            "packs": ["avg_100_hero_1", "char_100_hero_1"],
                        },
                        "npc:海": {"canonicalName": "海", "packs": ["avg_npc_young"]},
                        "npc:海伦": {"canonicalName": "海伦", "packs": ["avg_npc_sis"]},
                        "npc:海伦娜?": {"canonicalName": "海伦娜?", "packs": ["avg_npc_q"]},
                        "npc:本名乙": {"canonicalName": "本名乙", "packs": ["avg_100_altname_1"]},
                        "npc:星光骑士": {"canonicalName": "星光骑士", "packs": ["avg_npc_title"]},
                    },
                },
            )
            prts_cache = root / "prts_cache.json"
            _w(
                prts_cache,
                {
                    "redirects": {"星光骑士": "海伦娜"},
                    "fileusage": {"avg_npc_title": ["海伦娜"]},
                },
            )

            res = discover_cross_name_entities(
                char_catalog_path=char_cat,
                names_override_path=root / "none.json",
                states_override_path=root / "none2.json",
                entities_override_path=root / "none3.json",
                assets_root=assets,
                prts_cache_path=prts_cache,
                enable_prts=False,
            )
            by_src = {c["sourcePack"]: c for c in res["candidates"]}
            # L1 ?-strip
            self.assertIn("avg_npc_q", by_src)
            self.assertEqual(by_src["avg_npc_q"]["mergeRule"], {"entityId": "char_100_hero", "fromEntityId": "npc:海伦娜?"})
            # L1 numeric code
            self.assertIn("avg_100_altname_1", by_src)
            self.assertIn("L1", by_src["avg_100_altname_1"]["layers"])
            # L3 PRTS redirect + fileusage
            self.assertIn("avg_npc_title", by_src)
            self.assertIn("L3", by_src["avg_npc_title"]["layers"])
            # Co-occurrence hard guard blocks sister!
            self.assertIn("avg_npc_sis", by_src)
            self.assertTrue(by_src["avg_npc_sis"]["coOccurWarning"])
            self.assertEqual(by_src["avg_npc_sis"]["coOccursOnScreen"], 1)
            self.assertEqual(by_src["avg_npc_sis"]["riskLevel"], "HIGH_COOCCUR_BLOCK")
            # Regular base packs inventory
            self.assertEqual(res["summary"]["regularBasePacksTotal"], 2)


if __name__ == "__main__":
    unittest.main()
