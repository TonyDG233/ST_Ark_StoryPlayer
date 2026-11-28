"""build_coverage_dashboard.py 单元测试（合成夹具 + 真实仓库烟测）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.build_coverage_dashboard import build_coverage_dashboard  # noqa: E402


def _w(path: Path, data: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


class CoverageDashboardTests(unittest.TestCase):
    def test_synthetic_all_eight_domains(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gen = root / "generated"
            ov = root / "overrides"
            chk = root / "checks"
            out = root / "out"

            _w(
                gen / "character_catalog.json",
                {
                    "characters": {
                        "avg_001_a": {"nameStatus": "mapped", "isGenericNpc": False, "packRole": "story_default", "stateLabel": "常规"},
                        "char_001_a": {"nameStatus": "mapped", "isGenericNpc": False, "packRole": "operator", "stateLabel": "常规"},
                        "avg_npc_1": {"nameStatus": "unmapped", "isGenericNpc": False, "packRole": "story_default", "stateLabel": None},
                        "avg_npc_2": {"nameStatus": "generic", "isGenericNpc": True, "packRole": "story_default", "stateLabel": None},
                        "avg_non": {"nameStatus": "non_character", "nonCharacter": True, "isGenericNpc": False, "packRole": "story_default", "stateLabel": None},
                    },
                    "entities": {
                        "char_001_a": {"canonicalName": "甲", "packs": ["avg_001_a", "char_001_a"]},
                        "pack:avg_npc_1": {"canonicalName": "avg_npc_1", "packs": ["avg_npc_1"]},
                        "pack:avg_npc_2": {"canonicalName": "士兵", "packs": ["avg_npc_2"], "isGenericNpc": True},
                    },
                },
            )
            _w(
                gen / "portrait_layouts.json",
                {
                    "portraits": {
                        "avg_001_a": {"availability": "local", "sprites": [{"name": "1"}, {"name": "2"}]},
                        "avg_npc_1": {"availability": "local", "sprites": [{"name": "1"}]},
                        "avg_online": {"availability": "online-only", "sprites": [{"name": "1"}, {"name": "2"}]},
                    }
                },
            )
            _w(
                gen / "face_emotions.json",
                {"faces": {"avg_001_a": {"groups": [{"groupIndex": 0, "items": [{"id": "1"}, {"id": "2"}]}]}}, "missing": []},
            )
            _w(
                gen / "background_catalog.json",
                {
                    "backgrounds": {
                        "bg_black": {"kind": "solid", "availability": "local+online"},
                        "bg_1": {"kind": "scene", "availability": "local+online"},
                        "bg_2": {"kind": "unknown", "availability": "online-only"},
                    }
                },
            )
            _w(gen / "background_semantics.json", {"bg_1": {"label": "A"}, "bg_2": {"label": "B"}})
            _w(gen / "bgm_catalog.json", {"bgm": {"ponder": {"bank": "sys"}, "act1": {"displayName": "曲1"}}})
            _w(gen / "sfx_catalog.json", {"sfx": {"s1": {"availability": "local+online"}}, "missing": [{"id": "s2"}]})
            _w(gen / "cg_catalog.json", {"cgs": {"cg1": {"availability": "local+online"}}, "missing": []})

            _w(
                ov / "character_names.json",
                {"names": {"avg_npc_1": {"generic": True, "source": "ai-visual-auto", "confidence": "low"}}},
            )
            _w(
                ov / "character_states.json",
                {
                    "packs": {
                        "char_001_a": {"packRole": "operator", "stateLabel": "常规", "visualDuplicateOf": "avg_001_a"},
                    },
                    "groups": {"avg_001_a#0": {"shortLabel": "常规"}},
                },
            )
            _w(ov / "character_entities.json", {"merges": [{"entityId": "char_001_a", "fromEntityId": "npc:x"}]})
            _w(
                chk / "unmapped_review_queue.json",
                {"items": [{"id": "avg_npc_1", "confidenceScore": 0.70, "reviewStatus": "auto"}]},
            )
            _w(chk / "needs_review.json", {"items": [{"id": "avg_001_a|0|1"}]})

            res = build_coverage_dashboard(generated_dir=gen, overrides_dir=ov, checks_dir=chk, out_dir=out)
            by_dom = {d["domain"]: d for d in res["domains"]}
            self.assertEqual(len(by_dom), 8)
            self.assertEqual(by_dom["背景"]["covered"], 2)
            self.assertEqual(by_dom["背景"]["coveragePct"], 100.0)
            self.assertEqual(by_dom["通用 NPC"]["totalAssets"], 2)
            self.assertEqual(by_dom["多形态状态"]["coveredBreakdown"]["visualDuplicatesFilteredInMainline"], 1)
            self.assertEqual(by_dom["微表情差分"]["lowConfidenceReview"], 1)
            self.assertTrue((out / "asset_coverage_dashboard.md").is_file())
            self.assertTrue((out / "asset_coverage_dashboard.json").is_file())

    def test_real_repo_dashboard_matches_known_invariants(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        with tempfile.TemporaryDirectory() as td:
            res = build_coverage_dashboard(
                generated_dir=repo / "data/generated",
                overrides_dir=repo / "data/overrides",
                checks_dir=repo / "data/checks",
                out_dir=Path(td),
            )
            by_dom = {d["domain"]: d for d in res["domains"]}
            self.assertEqual(by_dom["背景"]["covered"], 1081)
            self.assertEqual(by_dom["背景"]["coveragePct"], 100.0)
            self.assertGreaterEqual(by_dom["多形态状态"]["coveredBreakdown"]["visualDuplicatesFilteredInMainline"], 130)
            self.assertEqual(by_dom["BGM"]["totalAssets"], 295)


if __name__ == "__main__":
    unittest.main()
