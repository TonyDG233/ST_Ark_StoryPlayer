"""BGM 上下文提取与结果校验管线单测（stdlib unittest）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.aggregate_bgm_batch import aggregate_bgm_batches  # noqa: E402
from tagging.build_bgm_context import (  # noqa: E402
    extract_bgm_contexts,
    write_bgm_contexts,
)
from tagging.validate_bgm_results import validate_bgm_payload  # noqa: E402


class BgmPipelineTests(unittest.TestCase):
    def test_context_extraction_and_data_isolation_guard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stories = root / "stories" / "activities" / "act15side"
            stories.mkdir(parents=True)
            (stories / "level_act15side_01_beg.txt").write_text(
                "\n".join(
                    [
                        '[Background(image="25_g09_teahouse")]',
                        '[playMusic(intro="$m_sys_bitw_intro", key="$m_sys_bitw_loop", volume=0.6)]',
                        '[PlaySound(key="$d_gen_walk_n")]',
                        '[name="令"]山间清风徐来，正宜饮茶论诗。',
                        '[CameraShake(duration=0.4)]',
                    ]
                ),
                encoding="utf-8",
            )
            bgm_cat = root / "bgm_catalog.json"
            bgm_cat.write_text(
                json.dumps(
                    {
                        "bgm": {
                            "m_sys_bitw": {
                                "displayName": "敬属春山",
                                "bank": "sys.ON_MUSIC.bg_yan",
                                "container": "audio/sound_beta_2/music/act15side/m_sys_bitw.ab",
                                "availability": "online-only",
                                "frequency": 10,
                            }
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            bg_sem = root / "background_semantics.json"
            bg_sem.write_text(
                json.dumps(
                    {
                        "25_g09_teahouse": {
                            "label": "炎国·山水茶馆·昼",
                            "region": "炎国",
                            "timeOfDay": "day",
                            "setting": "indoor",
                            "keywords": ["炎国", "茶馆", "将进酒"],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            ctxs = extract_bgm_contexts(
                ["m_sys_bitw"],
                stories_root=root / "stories",
                bgm_catalog_path=bgm_cat,
                bg_semantics_path=bg_sem,
            )
            self.assertIn("m_sys_bitw", ctxs)
            ctx = ctxs["m_sys_bitw"]
            self.assertEqual(ctx["displayName"], "敬属春山")
            self.assertEqual(ctx["scriptHitCount"], 1)
            self.assertEqual(ctx["bankActivity"], "将进酒")
            self.assertEqual(ctx["bankRegion"], "炎国")
            self.assertEqual(ctx["cooccurringBackgrounds"][0]["label"], "炎国·山水茶馆·昼")
            self.assertEqual(ctx["samples"][0]["storyTitle"], "将进酒")

            # 隔离校验：写入 data/ 必须被硬拒绝
            (root / "data").mkdir()
            with self.assertRaises(ValueError):
                write_bgm_contexts(
                    ctxs,
                    prompts_dir=root / "data" / "prompts",
                    context_out=None,
                    repo_root=root,
                )

            # 写入隔离区成功
            out_dir = root / "reference" / "prompts"
            out_json = root / "reference" / "pilot_context.json"
            written = write_bgm_contexts(
                ctxs, prompts_dir=out_dir, context_out=out_json, repo_root=root
            )
            self.assertEqual(len(written), 1)
            self.assertTrue(out_json.is_file())
            self.assertIn("敬属春山", written[0].read_text(encoding="utf-8"))

    def test_validator_accepts_valid_and_rejects_violations(self) -> None:
        valid = {
            "ponder": {
                "titleZh": None,
                "activity": None,
                "region": "通用",
                "moods": ["沉思", "克制"],
                "scenes": ["密室复盘", "情报分析"],
                "intensity": "calm",
                "summary": "低回克制的通用思考铺垫曲，适合冷静推理与复盘；忌用于轻松搞笑或激战。",
                "contrastUse": None,
                "keywords": ["思考", "复盘", "调查", "低沉"],
            }
        }
        self.assertEqual(validate_bgm_payload(valid, catalog_keys={"ponder"}), [])

        # 1. 引号污染 summary
        bad_quote = json.loads(json.dumps(valid))
        bad_quote["ponder"]["summary"] = "“这是原话”低回克制的通用思考铺垫曲，适合复盘推理。"
        errs = validate_bgm_payload(bad_quote, catalog_keys={"ponder"})
        self.assertTrue(any(e.field == "summary" for e in errs))

        # 2. 非法 intensity / region / moods 数量不足
        bad_fields = json.loads(json.dumps(valid))
        bad_fields["ponder"]["intensity"] = "high"
        bad_fields["ponder"]["region"] = "泰拉大陆"
        bad_fields["ponder"]["moods"] = ["沉思"]
        bad_fields["ponder"]["extra"] = 1
        errs2 = validate_bgm_payload(bad_fields, catalog_keys={"ponder"})
        fields_hit = {e.field for e in errs2}
        self.assertIn("intensity", fields_hit)
        self.assertIn("region", fields_hit)
        self.assertIn("moods", fields_hit)
        self.assertIn("$", fields_hit)

        # 3. 未知 BGM key
        errs3 = validate_bgm_payload(valid, catalog_keys={"other_key"})
        self.assertTrue(any(e.key == "ponder" for e in errs3))

    def test_aggregate_bgm_batches_full_coverage_and_human_override(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat = root / "bgm_catalog.json"
            cat.write_text(
                json.dumps({"bgm": {"calm": {}, "ponder": {}}}, ensure_ascii=False),
                encoding="utf-8",
            )
            b1 = root / "b1.json"
            b1.write_text(
                json.dumps(
                    {
                        "ponder": {
                            "titleZh": None,
                            "activity": None,
                            "region": "通用",
                            "moods": ["沉思", "克制"],
                            "scenes": ["密室复盘", "情报分析"],
                            "intensity": "calm",
                            "summary": "低回克制的通用思考铺垫曲，适合冷静推理与复盘；忌用于轻松喜剧。",
                            "contrastUse": None,
                            "keywords": ["思考", "复盘", "调查", "低沉"],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            b2 = root / "b2.json"
            b2.write_text(
                json.dumps(
                    {
                        "calm": {
                            "titleZh": None,
                            "activity": None,
                            "region": "通用",
                            "moods": ["舒缓", "平静"],
                            "scenes": ["疗伤休整", "清晨漫步"],
                            "intensity": "calm",
                            "summary": "柔和舒缓的通用静谧曲，适合战后疗伤与平和谈心；忌用于激烈冲突。",
                            "contrastUse": None,
                            "keywords": ["舒缓", "平静", "疗伤"],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            ov = root / "bgm_semantics.override.json"
            ov.write_text(
                json.dumps(
                    {"items": {"calm": {"summary": "人工校准后的舒缓疗伤静谧曲，适合战后休整与温和长谈；忌用于激战。"}}},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            out = root / "bgm_semantics.json"
            stats = aggregate_bgm_batches(
                [b1, b2], catalog_path=cat, out_path=out, override_path=ov, require_full_coverage=True
            )
            self.assertEqual(stats["total"], 2)
            self.assertEqual(stats["humanOverrideApplied"], 1)
            saved = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(list(saved.keys()), ["calm", "ponder"])
            self.assertIn("人工校准", saved["calm"]["summary"])


if __name__ == "__main__":
    unittest.main()
