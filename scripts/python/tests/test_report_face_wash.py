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

from tagging.report_face_wash import generate_wash_report  # noqa: E402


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
            )
            self.assertEqual(rep["summary"]["totalNativeSprites"], 2)
            self.assertEqual(rep["summary"]["coreFlipped"], 1)
            self.assertEqual(rep["summary"]["mouthFlipped"], 1)
            self.assertEqual(rep["summary"]["severePolarityOrClosedEyeFlips"], 1)
            self.assertTrue((wash_dir / "wash_syn_report.json").is_file())
            self.assertTrue((wash_dir / "wash_syn_report.md").is_file())
            png = wash_dir / "wash_syn_diff_compare_p01.png"
            self.assertTrue(png.is_file())
            self.assertTrue(png.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))


if __name__ == "__main__":
    unittest.main()
