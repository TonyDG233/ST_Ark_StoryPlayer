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

from tagging.aggregate_sfx_batch import aggregate_sfx_batches  # noqa: E402
from tagging.build_sfx_context import (  # noqa: E402
    analyze_wav_acoustics,
    extract_sfx_contexts,
    write_sfx_context_outputs,
)
from tagging.validate_sfx_results import (  # noqa: E402
    VALID_CATEGORIES,
    detect_sfx_cloning_warnings,
    load_sfx_key_pool,
    validate_sfx_cloning,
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

    def test_wav_acoustic_fingerprint_distinguishes_transient_and_loop(self) -> None:
        import math
        import struct
        import wave

        with tempfile.TemporaryDirectory() as tmp:
            sr = 8000
            # 1) 持续平稳 440Hz 正弦波（模拟可循环铺底音）
            loop_wav = Path(tmp) / "steady_loop.wav"
            with wave.open(str(loop_wav), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                frames = [
                    int(16000 * math.sin(2 * math.pi * 440.0 * i / sr))
                    for i in range(sr * 2)
                ]
                wf.writeframes(struct.pack(f"<{len(frames)}h", *frames))

            # 2) 前 10% 强脉冲随后自然衰减归零（模拟单发撞击/钟鸣余韵）
            imp_wav = Path(tmp) / "decay_hit.wav"
            with wave.open(str(imp_wav), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                frames = []
                for i in range(sr * 2):
                    env = math.exp(-8.0 * i / sr)
                    frames.append(int(30000 * env * math.sin(2 * math.pi * 120.0 * i / sr)))
                wf.writeframes(struct.pack(f"<{len(frames)}h", *frames))

            ac_loop = analyze_wav_acoustics(loop_wav)
            ac_imp = analyze_wav_acoustics(imp_wav)
            self.assertIsNotNone(ac_loop)
            self.assertIsNotNone(ac_imp)
            assert ac_loop is not None and ac_imp is not None
            self.assertGreater(ac_loop["tailEnergyRatio"], 0.85)
            self.assertLess(ac_loop["crestFactor"], 2.0)
            self.assertLess(ac_imp["tailEnergyRatio"], 0.15)
            self.assertGreater(ac_imp["crestFactor"], ac_loop["crestFactor"])
            self.assertGreater(ac_loop["zcrHz"], ac_imp["zcrHz"])

    def test_aggregate_sfx_batches_and_duplicate_rejection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cat_p = root / "sfx_catalog.json"
            cat_p.write_text(
                json.dumps(
                    {
                        "sfx": {"d_gen_explo_n": {}},
                        "missing": [{"id": "a_bat_poweron"}],
                    }
                ),
                encoding="utf-8",
            )
            b1 = root / "b1.json"
            b1.write_text(
                json.dumps(
                    {
                        "d_gen_explo_n": {
                            "category": "combat",
                            "nameZh": "剧烈爆炸轰鸣",
                            "scenes": ["炸弹引爆冲击", "炮击轰塌掩体"],
                            "intensity": "intense",
                            "isLoopable": False,
                            "keywords": ["爆炸", "轰鸣", "炮击"],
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
                        "a_bat_poweron": {
                            "category": "comm_ui",
                            "nameZh": "设施电力启动",
                            "scenes": ["基地通电启动", "恢复供电"],
                            "intensity": "mid",
                            "isLoopable": False,
                            "keywords": ["通电", "启动", "设施"],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            out_p = root / "sfx_semantics.json"
            merged = aggregate_sfx_batches(
                input_paths=[b1, b2],
                out_path=out_p,
                override_path=None,
                sfx_catalog_path=cat_p,
                require_full_coverage=True,
            )
            self.assertEqual(list(merged.keys()), ["a_bat_poweron", "d_gen_explo_n"])
            self.assertTrue(out_p.is_file())

            # 重复键必须报错
            with self.assertRaises(ValueError):
                aggregate_sfx_batches(
                    input_paths=[b1, b1],
                    out_path=out_p,
                    override_path=None,
                    sfx_catalog_path=cat_p,
                    require_full_coverage=False,
                )

    def test_cloning_hard_gates_and_single_scene_warning(self) -> None:
        def _entry(nz: str, sc: list[str]) -> dict[str, object]:
            return {
                "category": "movement",
                "nameZh": nz,
                "scenes": sc,
                "intensity": "calm",
                "isLoopable": False,
                "keywords": ["脚步", "行走", "测试"],
            }

        # 1) 10 条完全独立且满足所有门禁 -> PASS，0 软告警
        clean = {f"sfx_{i:02d}": _entry(f"独立音效名称{i:02d}", [f"专属触发情境甲{i}", f"专属触发情境乙{i}"]) for i in range(10)}
        self.assertEqual(validate_sfx_payload(clean, check_cloning=True), [])
        self.assertEqual(detect_sfx_cloning_warnings(clean), [])

        # 2) (nameZh+scenes) 复用 5 次 -> 命中 pair / nameZh / scenes / uniqueRatio / ge5Clusters 全部硬门禁
        cloned = dict(clean)
        for j in range(5):
            cloned[f"dup_{j}"] = _entry("克隆脚步模板", ["万能拷贝场景甲", "万能拷贝场景乙"])
        errs = validate_sfx_cloning(cloned)
        err_fields = {e.field for e in errs}
        self.assertIn("cloning.pair", err_fields)
        self.assertIn("cloning.nameZh", err_fields)
        self.assertIn("cloning.scenes", err_fields)
        self.assertIn("cloning.uniqueRatio", err_fields)
        self.assertIn("cloning.ge5Clusters", err_fields)

        # 3) 只改 nameZh 几字但照抄同一套 scenes 4 次 -> 仍被 cloning.scenes 硬拦截
        pseudo_dedup = {
            f"u_{i:02d}": _entry(f"正常独特名{i:02d}", [f"正常情景一{i}", f"正常情景二{i}"])
            for i in range(16)
        }
        for j in range(4):
            pseudo_dedup[f"sc_{j}"] = _entry(f"变体名称之{j}", ["被照抄的相同场景甲", "被照抄的相同场景乙"])
        errs_sc = validate_sfx_cloning(pseudo_dedup)
        self.assertTrue(any(e.field == "cloning.scenes" for e in errs_sc))

        # 4) 任意单条 scene 句跨库复用 >=10 次 -> 触发软告警
        warn_payload = {
            f"w_{i:02d}": _entry(f"单句套话测试{i:02d}", ["高频万能套话动作场景", f"各不相同补充场景{i}"])
            for i in range(10)
        }
        self.assertEqual(validate_sfx_cloning(warn_payload), [])
        warns = detect_sfx_cloning_warnings(warn_payload)
        self.assertEqual(len(warns), 1)
        self.assertIn("高频万能套话动作场景", warns[0])

    def test_real_repo_sfx_pool_and_full_semantics(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        cat_p = repo / "data/generated/sfx_catalog.json"
        if not cat_p.is_file():
            self.skipTest("缺少真实 sfx_catalog.json")
        pool = load_sfx_key_pool(cat_p)
        self.assertEqual(len(pool), 1586)
        sem_p = repo / "data/generated/sfx_semantics.json"
        if sem_p.is_file():
            data = json.loads(sem_p.read_text(encoding="utf-8"))
            self.assertEqual(len(data), 1586)
            errs = validate_sfx_payload(data, allowed_keys=pool, require_full_coverage=True)
            self.assertEqual(errs, [])


if __name__ == "__main__":
    unittest.main()
