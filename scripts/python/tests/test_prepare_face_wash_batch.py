"""旧表情批次盲审洗牌备料脚本（prepare_face_wash_batch.py）单元测试。"""

from __future__ import annotations

import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
import zlib

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.prepare_face_wash_batch import (  # noqa: E402
    FORBIDDEN_LEGACY_KEYS,
    _assert_no_legacy_leakage,
    find_next_pending_packs,
    prepare_face_wash_batch,
)


def _make_solid_rgba_png(width: int, height: int, rgba: tuple[int, int, int, int]) -> bytes:
    """用标准库 zlib+struct 生成合法 RGBA PNG，供无 PIL 环境的端到端合成测试。"""
    sig = b"\x89PNG\r\n\x1a\n"

    def chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    row = b"\x00" + bytes(rgba) * width
    raw = row * height
    idat = zlib.compress(raw, level=1)
    return sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


class PrepareFaceWashBatchTests(unittest.TestCase):
    def test_synthetic_blind_wash_strips_legacy_labels_and_excludes_inherited(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            face_root = root / "reference" / "tagging_tasks" / "portrait_face"
            batch_dir = face_root / "b_synth"
            (batch_dir / "merged").mkdir(parents=True)
            (batch_dir / "pages").mkdir(parents=True)
            (batch_dir / "prompts").mkdir(parents=True)
            assets_root = root / "reference" / "game_assets" / "4_visual_assets" / "characters"
            pack_dir = assets_root / "avg_hero_1"
            pack_dir.mkdir(parents=True)

            # 合成 160x160 基体图 + 40x40 脸部贴片图
            (pack_dir / "avg_hero_1#1$1.png").write_bytes(_make_solid_rgba_png(160, 160, (180, 170, 160, 255)))
            (pack_dir / "avg_hero_1#2$1.png").write_bytes(_make_solid_rgba_png(40, 40, (220, 190, 180, 255)))
            (pack_dir / "avg_hero_1#3$1.png").write_bytes(_make_solid_rgba_png(40, 40, (140, 150, 210, 255)))

            # 旧 merged JSON：含 2 条原生 + 1 条 inheritedFromGroup，且全带旧版 DS 预测字段
            (batch_dir / "merged" / "avg_hero_1__g0.json").write_text(
                json.dumps(
                    {
                        "pack": "avg_hero_1",
                        "groupIndex": 0,
                        "items": [
                            {
                                "id": "avg_hero_1|0|avg_hero_1#2$1",
                                "coreEmotion": "平静",
                                "faceOccluded": False,
                                "nuanceTags": ["旧标签误导"],
                                "eyes": "open",
                                "mouth": "closed",
                                "usageContexts": ["旧用途"],
                                "evidenceSource": "visual+script",
                                "confidence": 0.9,
                                "visualCue": "旧视觉描述",
                                "reviewStatus": "auto",
                            },
                            {
                                "id": "avg_hero_1|0|avg_hero_1#3$1",
                                "coreEmotion": "生气",
                                "faceOccluded": False,
                                "nuanceTags": ["旧愤怒"],
                                "eyes": "narrowed",
                                "mouth": "frown",
                                "usageContexts": ["旧愤怒用途"],
                                "evidenceSource": "visual",
                                "confidence": 0.72,
                                "visualCue": "旧皱眉",
                                "reviewStatus": "auto",
                            },
                            {
                                "id": "avg_hero_1|0|avg_hero_1#9$1",
                                "inheritedFromGroup": 1,
                                "coreEmotion": "悲伤",
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            # 纯净剧本提示 md
            (batch_dir / "prompts" / "avg_hero_1__g0__p1.prompt.md").write_text(
                "\n".join(
                    [
                        "# 表情打标 Prompt",
                        "## 剧本溯源证据",
                        "### BASE avg_hero_1#1$1（hit=10）",
                        "- `main_01.txt` L1｜bg=bg_room",
                        "> 大家先坐下吧。",
                        "### avg_hero_1#2$1（diffIndex=1, hit=5）",
                        "- `main_01.txt` L8｜bg=bg_room",
                        "> 原来如此，我明白了。",
                    ]
                ),
                encoding="utf-8",
            )

            (batch_dir / "pages" / "avg_hero_1__g0__p1.manifest.json").write_text(
                json.dumps(
                    {
                        "pack": "avg_hero_1",
                        "groupIndex": 0,
                        "cropDecision": {"box": [50, 20, 110, 80]},
                        "base": {"id": "avg_hero_1|0|avg_hero_1#1$1", "sprite": "avg_hero_1#1$1"},
                        "diffs": [
                            {
                                "id": "avg_hero_1|0|avg_hero_1#2$1",
                                "sprite": "avg_hero_1#2$1",
                                "diffIndex": 1,
                                "alias": "smile",
                                "scriptHitCount": 5,
                            },
                            {
                                "id": "avg_hero_1|0|avg_hero_1#3$1",
                                "sprite": "avg_hero_1#3$1",
                                "diffIndex": 2,
                                "alias": "",
                                "scriptHitCount": 0,
                            },
                        ],
                        "scriptContext": {"promptPath": "prompts/avg_hero_1__g0__p1.prompt.md"},
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            layouts_p = root / "portrait_layouts.json"
            layouts_p.write_text(
                json.dumps(
                    {
                        "portraits": {
                            "avg_hero_1": {
                                "sprites": [
                                    {
                                        "name": "avg_hero_1#1$1",
                                        "groupIndex": 0,
                                        "isBody": True,
                                        "face": [60, 30, 100, 70],
                                    },
                                    {
                                        "name": "avg_hero_1#2$1",
                                        "groupIndex": 0,
                                        "isBody": False,
                                    },
                                    {
                                        "name": "avg_hero_1#3$1",
                                        "groupIndex": 0,
                                        "isBody": False,
                                    },
                                ]
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            cat_p = root / "character_catalog.json"
            cat_p.write_text(
                json.dumps({"characters": {"avg_hero_1": {"canonicalName": "测试英雄", "frequency": 120}}}),
                encoding="utf-8",
            )

            # 隔离红线：禁止写入 data/
            with self.assertRaises(ValueError):
                prepare_face_wash_batch(
                    batches=["b_synth"],
                    out_dir=root / "data" / "leak_wash",
                    face_root=face_root,
                    assets_root=assets_root,
                    layouts_path=layouts_p,
                    char_catalog_path=cat_p,
                    names_override_path=root / "missing_names.json",
                    states_override_path=root / "missing_states.json",
                    repo_root=root,
                )

            out_dir = face_root / "wash_synth"
            manifest = prepare_face_wash_batch(
                batches=["b_synth"],
                out_dir=out_dir,
                face_root=face_root,
                assets_root=assets_root,
                layouts_path=layouts_p,
                char_catalog_path=cat_p,
                names_override_path=root / "missing_names.json",
                states_override_path=root / "missing_states.json",
                repo_root=root,
                diffs_per_sheet=8,
                cell_size=120,
            )

            s = manifest["summary"]
            self.assertEqual(s["totalPacks"], 1)
            self.assertEqual(s["totalGroups"], 1)
            self.assertEqual(s["totalNativeSprites"], 2)
            self.assertEqual(s["totalInheritedSkipped"], 1)
            self.assertEqual(s["totalSheets"], 1)

            # 验证生成的 PNG 有效且可读
            sheet_png = out_dir / "sheets" / "avg_hero_1__g0__p1.png"
            self.assertTrue(sheet_png.is_file())
            self.assertTrue(sheet_png.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))

            # 验证盲审 prompt 严格剥离全部旧版 DS 预测字段且保留纯净剧本台词
            prompt_json = out_dir / "prompts" / "avg_hero_1__g0.prompt.json"
            self.assertTrue(prompt_json.is_file())
            prompt_text = prompt_json.read_text(encoding="utf-8")
            prompt_doc = json.loads(prompt_text)
            _assert_no_legacy_leakage(prompt_doc)
            for forbidden in FORBIDDEN_LEGACY_KEYS:
                self.assertNotIn(f'"{forbidden}"', prompt_text)
            self.assertNotIn("旧标签误导", prompt_text)
            self.assertEqual(prompt_doc["expectedIds"], ["avg_hero_1|0|avg_hero_1#2$1", "avg_hero_1|0|avg_hero_1#3$1"])
            self.assertEqual(prompt_doc["pages"][0]["cells"][0]["alias"], "smile")
            self.assertEqual(
                prompt_doc["pages"][0]["cells"][0]["scriptSnippets"][0]["lines"],
                ["原来如此，我明白了。"],
            )
            # 验证三分区像素物理指纹已自动注入且不含旧标签
            fp0 = prompt_doc["pages"][0]["cells"][0].get("pixelFingerprint")
            self.assertIsInstance(fp0, dict)
            for key in (
                "rgbNcc",
                "isNearZeroDiff",
                "upperRatio",
                "midRatio",
                "lowerRatio",
                "eyeEnergy",
                "mouthEnergy",
                "deltaBlush",
                "dominantZone",
                "physicalFlags",
            ):
                self.assertIn(key, fp0)
            # 贴片 #2 (220,190,180) vs 底图 (180,170,160)：ΔR=+40, ΔG=+20 => deltaBlush ≈ +20.0
            self.assertGreater(fp0["deltaBlush"], 10.0)
            self.assertIn("cheek_blush_increase", fp0["physicalFlags"])

            # 验证 --next-pending 断点续跑查询：未写结果 -> 0/1 done；写入合法结果 -> 1/1 done
            res0 = find_next_pending_packs(out_dir, limit=10)
            self.assertEqual(res0["totalPacks"], 1)
            self.assertEqual(res0["completedPacks"], 0)
            self.assertEqual(res0["remainingPacks"], 1)
            self.assertEqual(res0["nextPending"][0]["pack"], "avg_hero_1")

            # 写入缺条目结果应识别为 invalid
            (out_dir / "new_results").mkdir(parents=True, exist_ok=True)
            (out_dir / "new_results" / "avg_hero_1__g0.json").write_text(
                json.dumps({"pack": "avg_hero_1", "groupIndex": 0, "items": []}),
                encoding="utf-8",
            )
            res_inv = find_next_pending_packs(out_dir, limit=10)
            self.assertEqual(res_inv["completedPacks"], 0)
            self.assertEqual(res_inv["invalidPacks"], 1)
            self.assertEqual(res_inv["nextPending"][0]["status"], "invalid")

            # 写入完整通过 §13 校验的结果 -> 1/1 done
            (out_dir / "new_results" / "avg_hero_1__g0.json").write_text(
                json.dumps(
                    {
                        "pack": "avg_hero_1",
                        "groupIndex": 0,
                        "items": [
                            {
                                "id": "avg_hero_1|0|avg_hero_1#2$1",
                                "coreEmotion": "害羞",
                                "faceOccluded": False,
                                "nuanceTags": ["局促", "赧然"],
                                "eyes": "open",
                                "mouth": "smile",
                                "usageContexts": ["被同伴夸奖后略显害羞回应"],
                                "evidenceSource": "visual+ref+script+alias",
                                "confidence": 0.9,
                                "visualCue": "双颊泛红微带笑意",
                            },
                            {
                                "id": "avg_hero_1|0|avg_hero_1#3$1",
                                "coreEmotion": "平静",
                                "faceOccluded": False,
                                "nuanceTags": ["沉静", "从容"],
                                "eyes": "open",
                                "mouth": "closed",
                                "usageContexts": ["日常平静听取汇报时"],
                                "evidenceSource": "visual+ref",
                                "confidence": 0.85,
                                "visualCue": "目光平和闭口无波澜",
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            res_done = find_next_pending_packs(out_dir, limit=10)
            self.assertEqual(res_done["completedPacks"], 1)
            self.assertEqual(res_done["remainingPacks"], 0)
            self.assertEqual(res_done["completedSprites"], 2)
            self.assertEqual(res_done["nextPending"], [])

            # 验证 --exclude-packs 精准跳过指定包
            out_excl = face_root / "wash_synth_excl"
            m_excl = prepare_face_wash_batch(
                batches=["b_synth"],
                out_dir=out_excl,
                exclude_packs=["avg_hero_1", "avg_nonexistent_9"],
                face_root=face_root,
                assets_root=assets_root,
                layouts_path=layouts_p,
                char_catalog_path=cat_p,
                names_override_path=root / "missing_names.json",
                states_override_path=root / "missing_states.json",
                repo_root=root,
                dry_run=True,
            )
            self.assertEqual(m_excl["summary"]["totalPacks"], 0)
            self.assertEqual(m_excl["excludedPacks"], ["avg_hero_1"])
            self.assertEqual(m_excl["missingExcludePacks"], ["avg_nonexistent_9"])

            # 反向断言：泄漏保护必须能拦住非法键
            with self.assertRaises(ValueError):
                _assert_no_legacy_leakage({"pages": [{"cells": [{"coreEmotion": "平静"}]}]})

    def test_real_repo_b1_b2_wash_dry_run_counts(self) -> None:
        repo = Path(__file__).resolve().parents[3]
        face_root = repo / "reference" / "tagging_tasks" / "portrait_face"
        if not (face_root / "b1_verify_3packs" / "merged").is_dir() or not (face_root / "b2_top30" / "merged").is_dir():
            self.skipTest("缺少本地 b1_verify_3packs / b2_top30 批次目录")
        manifest = prepare_face_wash_batch(
            batches=["b1_verify_3packs", "b2_top30"],
            out_dir=face_root / "wash_b1_b2",
            dry_run=True,
        )
        s = manifest["summary"]
        self.assertEqual(s["totalPacks"], 33)
        self.assertEqual(s["totalNativeSprites"], 312)
        self.assertEqual(s["totalInheritedSkipped"], 115)
        self.assertGreaterEqual(s["totalSheets"], 33)


if __name__ == "__main__":
    unittest.main()
