"""report_face_wash.py 单元测试（纯 stdlib + 最小合成 PNG，不依赖官方素材）。"""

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

from tagging.report_face_wash import detect_fingerprint_conflicts, generate_wash_report  # noqa: E402


def _make_png(width: int, height: int, rgba: tuple[int, int, int, int]) -> bytes:
    def _chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    row = bytes(rgba) * width
    for _ in range(height):
        raw.append(0)
        raw.extend(row)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(bytes(raw), 1))
        + _chunk(b"IEND", b"")
    )


class ReportFaceWashTests(unittest.TestCase):
    def test_generate_wash_report_and_diff_montage(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            face_root = root / "portrait_face"
            batch_dir = face_root / "b1_verify_3packs"
            old_merged = batch_dir / "_discarded_ds_wash" / "merged"
            new_merged = batch_dir / "merged"
            pages_dir = batch_dir / "pages"
            wash_dir = face_root / "wash_b1_b2"
            assets_root = root / "characters"
            pack = "avg_syn_001"
            (assets_root / pack).mkdir(parents=True)
            for d in (old_merged, new_merged, pages_dir, wash_dir):
                d.mkdir(parents=True)

            (assets_root / pack / f"{pack}$1.png").write_bytes(_make_png(64, 64, (200, 180, 160, 255)))
            (assets_root / pack / "1$1.png").write_bytes(_make_png(16, 16, (220, 120, 120, 255)))
            (assets_root / pack / "2$1.png").write_bytes(_make_png(16, 16, (120, 180, 220, 255)))

            layouts_path = root / "portrait_layouts.json"
            layouts_path.write_text(
                json.dumps(
                    {
                        "portraits": {
                            pack: {
                                "sprites": [
                                    {
                                        "name": f"{pack}$1",
                                        "groupIndex": 0,
                                        "isBody": True,
                                        "face": [16, 16, 48, 48],
                                    },
                                    {"name": "1$1", "groupIndex": 0, "isBody": False},
                                    {"name": "2$1", "groupIndex": 0, "isBody": False},
                                ]
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )

            (pages_dir / f"{pack}__g0__p1.manifest.json").write_text(
                json.dumps(
                    {
                        "pack": pack,
                        "groupIndex": 0,
                        "page": 1,
                        "base": {"sprite": f"{pack}$1"},
                        "diffs": [
                            {"id": f"{pack}|0|1$1", "sprite": "1$1", "diffIndex": 1},
                            {"id": f"{pack}|0|2$1", "sprite": "2$1", "diffIndex": 2},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            (wash_dir / "wash_manifest.json").write_text(
                json.dumps(
                    {
                        "packs": [
                            {
                                "pack": pack,
                                "canonicalName": "合成测试角色",
                                "sourceBatch": "b1_verify_3packs",
                                "frequency": 100,
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            def _item(iid: str, emo: str, eyes: str, mouth: str, cue: str) -> dict[str, object]:
                return {
                    "id": iid,
                    "coreEmotion": emo,
                    "faceOccluded": False,
                    "nuanceTags": ["测试标签一", "测试标签二"],
                    "eyes": eyes,
                    "mouth": mouth,
                    "usageContexts": ["用于合成单元测试校验时"],
                    "evidenceSource": "visual+ref",
                    "confidence": 0.9,
                    "visualCue": cue,
                }

            (old_merged / f"{pack}__g0.json").write_text(
                json.dumps(
                    {
                        "pack": pack,
                        "groupIndex": 0,
                        "items": [
                            _item(f"{pack}|0|1$1", "开心", "closed", "smile", "旧幻觉笑眼"),
                            _item(f"{pack}|0|2$1", "平静", "open", "closed", "旧平静"),
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (new_merged / f"{pack}__g0.json").write_text(
                json.dumps(
                    {
                        "pack": pack,
                        "groupIndex": 0,
                        "items": [
                            _item(f"{pack}|0|1$1", "痛苦", "closed", "frown", "新紧闭忍痛"),
                            _item(f"{pack}|0|2$1", "平静", "open", "closed", "新平静"),
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            # 模拟半批次洗牌：同批中未入洗牌清单的既有精修包保留在 merged/ 下，应被安全跳过
            (new_merged / "avg_syn_protected__g0.json").write_text(
                json.dumps(
                    {
                        "pack": "avg_syn_protected",
                        "groupIndex": 0,
                        "items": [
                            _item("avg_syn_protected|0|1$1", "微笑", "open", "smile", "受保护既有精修包"),
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            rep = generate_wash_report(
                batches=["b1_verify_3packs"],
                wash_dir=wash_dir,
                report_stem="wash_syn",
                face_root=face_root,
                assets_root=assets_root,
                layouts_path=layouts_path,
                cards_per_page=4,
                cols=2,
                cell_size=64,
                cluster_cols=4,
                cluster_tile_size=64,
                full_diff=False,
            )
            self.assertEqual(rep["summary"]["totalNativeSprites"], 2)
            self.assertEqual(rep["summary"]["coreFlipped"], 1)
            self.assertEqual(rep["summary"]["mouthFlipped"], 1)
            self.assertEqual(rep["summary"]["severePolarityOrClosedEyeFlips"], 1)
            self.assertEqual(rep["summary"]["tier1Count"], 1)
            self.assertEqual(rep["summary"]["tier1PageCount"], 1)
            self.assertGreaterEqual(rep["summary"]["clusterWallPageCount"], 1)
            self.assertFalse(rep["summary"]["fullDiffGenerated"])
            self.assertEqual(rep["summary"]["montagePageCount"], 0)
            self.assertTrue((wash_dir / "wash_syn_report.json").is_file())
            self.assertTrue((wash_dir / "wash_syn_report.md").is_file())
            t1_png = wash_dir / "wash_syn_tier1_triage_p01.png"
            cw_png = wash_dir / "wash_syn_emotion_cluster_wall_p01.png"
            self.assertTrue(t1_png.is_file())
            self.assertTrue(t1_png.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertTrue(cw_png.is_file())
            self.assertTrue(cw_png.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertFalse((wash_dir / "wash_syn_diff_compare_p01.png").exists())

            # 显式开启 --full-diff 才生成全量逐条对照拼图
            rep_full = generate_wash_report(
                batches=["b1_verify_3packs"],
                wash_dir=wash_dir,
                report_stem="wash_syn_full",
                face_root=face_root,
                assets_root=assets_root,
                layouts_path=layouts_path,
                cards_per_page=4,
                cols=2,
                cell_size=64,
                cluster_cols=4,
                cluster_tile_size=64,
                full_diff=True,
            )
            self.assertTrue(rep_full["summary"]["fullDiffGenerated"])
            self.assertEqual(rep_full["summary"]["montagePageCount"], 1)
            full_png = wash_dir / "wash_syn_full_diff_compare_p01.png"
            self.assertTrue(full_png.is_file())
            self.assertTrue(full_png.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))

    def test_detect_fingerprint_conflicts_rules(self) -> None:
        # 1) 近零差异却标高唤醒
        c1 = detect_fingerprint_conflicts(
            {"coreEmotion": "生气", "faceOccluded": False, "eyes": "open", "visualCue": "皱眉怒视"},
            {"rgbNcc": 0.9995, "isNearZeroDiff": True, "upperEnergy": 0.001, "eyeEnergy": 0.001, "deltaBlush": 0.0, "physicalFlags": ["near_zero_diff"]},
        )
        self.assertTrue(any(c["code"] == "near_zero_diff_vs_intense" for c in c1))

        # 2) 仅嘴动却标痛苦
        c2 = detect_fingerprint_conflicts(
            {"coreEmotion": "痛苦", "faceOccluded": False, "eyes": "open", "visualCue": "咬牙忍痛"},
            {"rgbNcc": 0.97, "isNearZeroDiff": False, "upperEnergy": 0.003, "lowerRatio": 0.82, "eyeEnergy": 0.003, "deltaBlush": 0.2, "physicalFlags": ["mouth_only_change"]},
        )
        self.assertTrue(any(c["code"] == "mouth_only_vs_intense" for c in c2))

        # 3) 标害羞却零红度增量
        c3 = detect_fingerprint_conflicts(
            {"coreEmotion": "害羞", "faceOccluded": False, "eyes": "open", "visualCue": "双颊脸红"},
            {"rgbNcc": 0.96, "isNearZeroDiff": False, "upperEnergy": 0.02, "eyeEnergy": 0.02, "deltaBlush": -0.3, "physicalFlags": []},
        )
        self.assertTrue(any(c["code"] == "blush_missing_on_shy" for c in c3))

        # 4) 显著脸红却标平静未提红晕
        c4 = detect_fingerprint_conflicts(
            {"coreEmotion": "平静", "faceOccluded": False, "eyes": "open", "visualCue": "平视前方"},
            {"rgbNcc": 0.95, "isNearZeroDiff": False, "upperEnergy": 0.01, "eyeEnergy": 0.01, "deltaBlush": 8.4, "physicalFlags": ["cheek_blush_increase"]},
        )
        self.assertTrue(any(c["code"] == "blush_unmentioned_strong" for c in c4))

    def test_expand_mode_without_legacy_ds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            face_root = root / "portrait_face"
            batch_dir = face_root / "b4_s1"
            merged_dir = batch_dir / "merged"
            pages_dir = batch_dir / "pages"
            out_dir = batch_dir / "reports"
            assets_root = root / "characters"
            pack = "avg_syn_exp_1"
            (assets_root / pack).mkdir(parents=True)
            for d in (merged_dir, pages_dir):
                d.mkdir(parents=True)

            (assets_root / pack / f"{pack}$1.png").write_bytes(_make_png(64, 64, (200, 180, 160, 255)))
            (assets_root / pack / "1$1.png").write_bytes(_make_png(16, 16, (200, 180, 160, 255)))
            (assets_root / pack / "2$1.png").write_bytes(_make_png(16, 16, (235, 110, 110, 255)))

            layouts_path = root / "portrait_layouts.json"
            layouts_path.write_text(
                json.dumps(
                    {
                        "portraits": {
                            pack: {
                                "sprites": [
                                    {"name": f"{pack}$1", "groupIndex": 0, "isBody": True, "face": [16, 16, 48, 48]},
                                    {"name": "1$1", "groupIndex": 0, "isBody": False},
                                    {"name": "2$1", "groupIndex": 0, "isBody": False},
                                ]
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            (batch_dir / "plan.json").write_text(
                json.dumps({"packs": [{"pack": pack, "canonicalName": "扩包角色", "frequency": 200}]}),
                encoding="utf-8",
            )
            (pages_dir / f"{pack}__g0__p1.manifest.json").write_text(
                json.dumps(
                    {
                        "pack": pack,
                        "groupIndex": 0,
                        "page": 1,
                        "base": {"sprite": f"{pack}$1"},
                        "diffs": [
                            {"id": f"{pack}|0|1$1", "sprite": "1$1", "diffIndex": 1},
                            {"id": f"{pack}|0|2$1", "sprite": "2$1", "diffIndex": 2},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            (merged_dir / f"{pack}__g0.json").write_text(
                json.dumps(
                    {
                        "pack": pack,
                        "groupIndex": 0,
                        "items": [
                            {
                                "id": f"{pack}|0|1$1",
                                "coreEmotion": "生气",
                                "faceOccluded": False,
                                "nuanceTags": ["怒气上涌", "神色冷峻"],
                                "eyes": "closed",
                                "mouth": "frown",
                                "usageContexts": ["冲突对峙时"],
                                "evidenceSource": "visual",
                                "confidence": 0.8,
                                "visualCue": "与基图完全一致却误标高唤醒。",
                            },
                            {
                                "id": f"{pack}|0|2$1",
                                "coreEmotion": "平静",
                                "faceOccluded": False,
                                "nuanceTags": ["克制沉静", "安稳注视"],
                                "eyes": "open",
                                "mouth": "open_wide",
                                "usageContexts": ["常规交谈说明情况时"],
                                "evidenceSource": "visual",
                                "confidence": 0.82,
                                "visualCue": "平静开口说明。",
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            rep = generate_wash_report(
                batches=["b4_s1"],
                wash_dir=out_dir,
                report_stem="b4_s1",
                mode="expand",
                face_root=face_root,
                assets_root=assets_root,
                layouts_path=layouts_path,
                cards_per_page=4,
                cols=2,
                cell_size=64,
                cluster_cols=4,
                cluster_tile_size=64,
            )
            self.assertEqual(rep["mode"], "expand")
            self.assertEqual(rep["summary"]["totalNativeSprites"], 2)
            self.assertGreaterEqual(rep["summary"]["fingerprintConflictCount"], 1)
            self.assertGreaterEqual(rep["summary"]["tier1Count"], 1)
            self.assertEqual(rep["summary"]["clusterSummary"] if "clusterSummary" in rep["summary"] else rep["clusterSummary"]["PHYSICAL:EYES=CLOSED"], 1)
            self.assertEqual(rep["clusterSummary"]["PHYSICAL:MOUTH=OPEN_WIDE"], 1)
            self.assertTrue((out_dir / "b4_s1_report.json").is_file())
            self.assertTrue((out_dir / "b4_s1_report.md").is_file())
            self.assertIn("增量扩包省力三件套验收报告", (out_dir / "b4_s1_report.md").read_text(encoding="utf-8"))
            self.assertTrue((out_dir / "b4_s1_tier1_triage_p01.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertTrue((out_dir / "b4_s1_emotion_cluster_wall_p01.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))


if __name__ == "__main__":
    unittest.main()
