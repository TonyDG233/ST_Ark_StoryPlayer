"""SFX 行为锚点上下文提取与 §17 6 维校验器单元测试（stdlib unittest）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.build_sfx_context import (  # noqa: E402
    extract_sfx_contexts,
    write_sfx_context_outputs,
)
from tagging.validate_sfx_results import (  # noqa: E402
    VALID_CATEGORIES,
    load_sfx_key_pool,
    validate_sfx_payload,
)


class SfxPipelineTests(unittest.TestCase):
    def test_validator_enforces_section_17_schema(self) -> None:
        self.assertEqual(len(VALID_CATEGORIES), 8)
        valid = {
            "d_gen_explo_n": {
                "category": "combat",
                "nameZh": "剧烈爆炸轰鸣",
                "scenes": ["炸弹引爆冲击", "炮击轰塌掩体", "战场剧烈震动"],
                "intensity": "intense",
                "isLoopable": False,
                "keywords": ["爆炸", "轰鸣", "炮击", "爆破"],
            },
            "d_gen_thunders_amb": {
                "category": "environment",
                "nameZh": "远方雷鸣环境铺底",
                "scenes": ["暴雨雷电户外场景", "压抑风暴前夜氛围"],
                "intensity": "mid",
                "isLoopable": True,
                "keywords": ["雷声", "雷鸣", "暴雨", "环境音"],
            },
        }
        self.assertEqual(
            validate_sfx_payload(valid, allowed_keys={"d_gen_explo_n", "d_gen_thunders_amb"}),
            [],
        )

        bad = {
            "d_gen_explo_n": {
                "category": "weapon",  # 非法枚举
                "nameZh": "爆",  # < 3 字
                "scenes": ["只有一条"],  # < 2
                "intensity": "high",  # 非法 intensity
                "isLoopable": "false",  # 非 bool
                "keywords": ["“轰”", "爆炸"],  # 引号 + < 3
            },
            "unknown_key": {
                "category": "combat",
                "nameZh": "未知音效测试名",
                "scenes": ["场景一", "场景二"],
                "intensity": "mid",
                "isLoopable": False,
                "keywords": ["一", "二", "三"],
            },
        }
        errs = validate_sfx_payload(bad, allowed_keys={"d_gen_explo_n"})
        fields = {(e.sfx_key, e.field) for e in errs}
        self.assertIn(("d_gen_explo_n", "category"), fields)
        self.assertIn(("d_gen_explo_n", "nameZh"), fields)
        self.assertIn(("d_gen_explo_n", "scenes"), fields)
        self.assertIn(("d_gen_explo_n", "intensity"), fields)
        self.assertIn(("d_gen_explo_n", "isLoopable"), fields)
        self.assertIn(("d_gen_explo_n", "keywords"), fields)
        self.assertIn(("unknown_key", "$"), fields)

    def test_context_extraction_and_data_isolation_guard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat_p = root / "sfx_catalog.json"
            cat_p.write_text(
                json.dumps(
                    {
                        "sfx": {
                            "d_gen_explo_n": {
                                "availability": "local+online",
                                "durationMs": 5897,
                                "frequency": {"key": 494},
                                "storyKeys": [],
                                "container": "audio/sound_beta_2/avg_se_0.ab",
                                "chapters": ["obt/main_01"],
                            },
                            "d_gen_thunders_amb": {
                                "availability": "local+online",
                                "durationMs": 12284,
                                "frequency": {"key": 154},
                                "storyKeys": ["thunders_amb"],
                                "container": "audio/sound_beta_2/avg_se_0.ab",
                                "chapters": ["obt/main_01"],
                            },
                        },
                        "missing": [
                            {"id": "a_bat_buildingshaking_1", "frequency": 48, "availability": "online-only"}
                        ],
                    }
                ),
                encoding="utf-8",
            )
            stories = root / "stories"
            (stories / "obt").mkdir(parents=True)
            (stories / "obt" / "level_main_01-01.txt").write_text(
                "\n".join(
                    [
                        '[Background(image="bg_ruins")]',
                        '[PlaySound(key="$d_gen_explo_n", volume=1)]',
                        '[CameraShake(duration=1, xstrength=30, ystrength=30)]',
                        '[Blocker(a=0.8, r=1, g=1, b=1, fadetime=0.1)]',
                        '[name="士兵"] 掩护！炮弹打过来了！',
                        '[PlaySound(key="$thunders_amb", volume=0.6, loop=true, channel="amb")]',
                    ]
                ),
                encoding="utf-8",
            )

            ctx = extract_sfx_contexts(
                ["d_gen_explo_n", "d_gen_thunders_amb", "a_bat_buildingshaking_1"],
                stories_root=stories,
                sfx_catalog_path=cat_p,
            )
            self.assertEqual(ctx["d_gen_explo_n"]["scriptHitCount"], 1)
            self.assertFalse(ctx["d_gen_explo_n"]["loopClue"]["suggestedLoopable"])
            stag_names = [k for k, _ in ctx["d_gen_explo_n"]["topStagingCommands"]]
            self.assertTrue(any(s.startswith("CameraShake") for s in stag_names))
            self.assertEqual(ctx["d_gen_thunders_amb"]["scriptHitCount"], 1)
            self.assertTrue(ctx["d_gen_thunders_amb"]["loopClue"]["suggestedLoopable"])

            # 隔离红线：禁止写入 data/
            with self.assertRaises(ValueError):
                write_sfx_context_outputs(
                    ctx,
                    out_json=root / "data" / "leak.json",
                    prompts_dir=root / "prompts",
                    repo_root=root,
                )

    def test_real_repo_sfx_pool_size(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        cat_p = repo / "data/generated/sfx_catalog.json"
        if not cat_p.is_file():
            self.skipTest("缺少真实 sfx_catalog.json")
        pool = load_sfx_key_pool(cat_p)
        self.assertEqual(len(pool), 1586)


if __name__ == "__main__":
    unittest.main()
