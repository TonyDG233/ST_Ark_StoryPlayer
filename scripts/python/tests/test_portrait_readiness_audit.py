"""立绘全库体检脚本 audit_portrait_readiness.py 单元测试（stdlib unittest）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.audit_portrait_readiness import (  # noqa: E402
    audit_cross_table_keys,
    audit_high_diff_generics,
    compute_remaining_funnel,
    run_audit,
)


class PortraitReadinessAuditTests(unittest.TestCase):
    def test_synthetic_funnel_cross_keys_and_high_diff_generics(self) -> None:
        layouts = {
            "portraits": {
                "p_covered": {"availability": "local+online", "sprites": [{"name": "1$1"}, {"name": "2$1"}]},
                "p_dup": {"availability": "local+online", "sprites": [{"name": "1$1"}, {"name": "2$1"}]},
                "p_gen_hi": {
                    "availability": "local+online",
                    "sprites": [{"name": f"{i}$1"} for i in range(1, 10)],
                },
                "p_april": {"availability": "local+online", "sprites": [{"name": "1$1"}, {"name": "2$1"}]},
                "p_named_1": {"availability": "local+online", "sprites": [{"name": "1$1"}, {"name": "2$1"}]},
                "p_named_2": {"availability": "local+online", "sprites": [{"name": "1$1"}, {"name": "2$1"}]},
                "p_single": {"availability": "local+online", "sprites": [{"name": "1$1"}]},
                "p_online": {"availability": "online-only", "sprites": [{"name": "1$1"}, {"name": "2$1"}]},
            }
        }
        catalog = {
            "characters": {
                "p_covered": {"name": "已标", "frequency": 900},
                "p_dup": {"name": "冗余", "frequency": 500},
                "p_gen_hi": {"name": None, "isGenericNpc": True, "frequency": 120},
                "p_april": {"name": "愚人", "frequency": 80},
                "p_named_1": {"name": "主配一", "frequency": 300},
                "p_named_2": {"name": "主配二", "frequency": 100},
                "p_single": {"name": "单图", "frequency": 50},
                "P_NAMED_2": {"name": "大小写冲突", "frequency": 1},
            }
        }
        names_ov = {"names": {"p_orphan_name": {"name": "孤儿"}}}
        states_ov = {
            "packs": {
                "p_dup": {"visualDuplicateOf": "p_covered"},
                "p_april": {"specialTags": ["april_fools"]},
                "p_dangling": {"visualDuplicateOf": "not_exists"},
            }
        }
        faces = {"faces": {"p_covered": {"groups": []}}}

        funnel = compute_remaining_funnel(
            portrait_layouts=layouts,
            char_catalog=catalog,
            names_override=names_ov,
            states_override=states_ov,
            face_emotions=faces,
        )
        self.assertEqual(funnel["labelableLocalMultiPacks"], 6)
        self.assertEqual(funnel["alreadyCoveredFacePacks"], 1)
        self.assertEqual(funnel["remainingLocalMultiPacks"], 5)
        self.assertEqual(funnel["exclusiveBreakdown"]["visual_duplicate"], 1)
        self.assertEqual(funnel["exclusiveBreakdown"]["generic_npc"], 1)
        self.assertEqual(funnel["exclusiveBreakdown"]["april_fools"], 1)
        self.assertEqual(funnel["independentNamedTotal"], 2)
        self.assertEqual(funnel["independentNamedFreqTotal"], 400)
        self.assertEqual(funnel["namedCoverageTiers"]["top100"]["freqCoveragePct"], 100.0)

        keys = audit_cross_table_keys(
            portrait_layouts=layouts,
            char_catalog=catalog,
            names_override=names_ov,
            states_override=states_ov,
            face_emotions=faces,
        )
        self.assertEqual(keys["caseMismatchCount"], 1)
        self.assertEqual(keys["orphanCounts"]["inNamesNotInCatalog"], 1)
        self.assertEqual(len(keys["danglingVisualDuplicates"]), 1)

        hgen = audit_high_diff_generics(
            portrait_layouts=layouts,
            char_catalog=catalog,
            names_override=names_ov,
            min_sprites=8,
            known_anomalies={"p_gen_hi"},
        )
        self.assertEqual(hgen["totalCount"], 1)
        self.assertEqual(hgen["inExistingAnomalies"], 1)

    def test_real_repo_readiness_audit_invariants(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        if not (repo / "data/generated/portrait_layouts.json").is_file():
            self.skipTest("缺少真实 data/generated 数据")
        with tempfile.TemporaryDirectory() as tmp:
            rep = run_audit(
                generated_dir=repo / "data/generated",
                overrides_dir=repo / "data/overrides",
                assets_root=repo / "reference/game_assets/4_visual_assets/characters",
                out_dir=Path(tmp),
                anomalies_md=repo / "reference/tagging_tasks/reports/generic_npc_pool_anomalies.md",
                run_pixel_check=False,
            )
            f = rep["remainingFunnel"]
            self.assertEqual(f["alreadyCoveredFacePacks"], 153)
            self.assertEqual(f["remainingLocalMultiPacks"], 942)
            self.assertGreater(f["independentNamedTotal"], 0)
            self.assertLess(f["independentNamedTotal"], 942)
            self.assertTrue((Path(tmp) / "portrait_readiness_audit.md").is_file())


if __name__ == "__main__":
    unittest.main()
