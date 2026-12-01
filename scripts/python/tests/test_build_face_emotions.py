"""MVP-4 build_face_emotions.py 严格契约与确定性单测（纯标准库 unittest）。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

PY_ROOT = Path(__file__).resolve().parents[1]
if str(PY_ROOT) not in sys.path:
    sys.path.insert(0, str(PY_ROOT))

import build_face_emotions as bfe  # noqa: E402


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class BuildFaceEmotionsTest(unittest.TestCase):
    def test_build_merge_override_and_determinism(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_json(
                root / "data" / "generated" / "portrait_layouts.json",
                {
                    "schemaVersion": 2,
                    "sourceVersion": {
                        "hubsSha256": "abc123",
                        "online": {"latestId": 99, "resVersion": "26-01-01"},
                    },
                    "portraits": {
                        "avg_hero_1": {"sprites": [{"name": "a$1"}, {"name": "a$2"}]},
                        "avg_other_1": {"sprites": [{"name": "b$1"}, {"name": "b$2"}]},
                        "avg_solo_1": {"sprites": [{"name": "c$1"}]},
                    },
                },
            )
            _write_json(
                root / "data" / "generated" / "character_catalog.json",
                {"characters": {}, "sourceVersion": {}},
            )
            _write_json(
                root / "data" / "overrides" / "character_states.json",
                {
                    "schemaVersion": 1,
                    "packs": {},
                    "groups": {
                        "avg_hero_1|g0": {
                            "outfit": "常规制服",
                            "prop": "无",
                            "pose": "正面站立",
                            "sceneUsage": "日常对话",
                            "shortLabel": "常规",
                            "reviewStatus": "verified",
                        }
                    },
                },
            )
            _write_json(
                root / "reference" / "tagging_tasks" / "portrait_face" / "b1" / "merged" / "avg_hero_1__g0.json",
                {
                    "pack": "avg_hero_1",
                    "groupIndex": 0,
                    "items": [
                        {
                            "id": "avg_hero_1|0|1$1",
                            "coreEmotion": "平静",
                            "faceOccluded": False,
                            "nuanceTags": ["沉静", "从容"],
                            "eyes": "open",
                            "mouth": "closed",
                            "usageContexts": ["日常回应时"],
                            "evidenceSource": "visual+ref",
                            "confidence": 0.85,
                            "visualCue": "双眉舒展，唇线闭合。",
                            "reviewStatus": "auto",
                        },
                        {
                            "id": "avg_hero_1|0|2$1",
                            "coreEmotion": None,
                            "faceOccluded": True,
                            "nuanceTags": ["面罩遮挡", "冷峻戒备"],
                            "eyes": "occluded",
                            "mouth": "occluded",
                            "usageContexts": ["战斗潜行出场时"],
                            "evidenceSource": "visual",
                            "confidence": 0.92,
                            "visualCue": "全脸被面罩遮挡。",
                        },
                    ],
                },
            )
            _write_json(
                root / "data" / "overrides" / "face_emotions.override.json",
                {
                    "schemaVersion": 1,
                    "items": {
                        "avg_hero_1|0|1$1": {
                            "id": "avg_hero_1|0|1$1",
                            "coreEmotion": "微笑",
                            "faceOccluded": False,
                            "nuanceTags": ["温和致意", "轻松友善"],
                            "eyes": "open",
                            "mouth": "smile",
                            "usageContexts": ["向同伴微笑打招呼时"],
                            "evidenceSource": "human",
                            "confidence": 0.96,
                            "visualCue": "眼角微弯，嘴角轻扬。",
                            "reviewStatus": "verified",
                            "verifiedAt": "2026-11-26T00:00:00Z",
                        }
                    },
                },
            )

            doc1, stats1 = bfe.build_face_emotions_document(repo_root=root, batches=("b1",))
            doc2, _ = bfe.build_face_emotions_document(repo_root=root, batches=("b1",))
            self.assertEqual(json.dumps(doc1, ensure_ascii=False), json.dumps(doc2, ensure_ascii=False))
            self.assertEqual(doc1["schemaVersion"], 3)
            self.assertEqual(stats1["packs"], 1)
            self.assertEqual(stats1["items"], 2)
            self.assertEqual(stats1["missing"], 2)
            self.assertEqual(stats1["overriddenItems"], 1)
            it0 = doc1["faces"]["avg_hero_1"]["groups"][0]["items"][0]
            self.assertEqual(it0["coreEmotion"], "微笑")
            self.assertEqual(it0["reviewStatus"], "verified")
            self.assertNotIn("verifiedAt", it0)
            self.assertEqual(bfe.validate_face_emotions_doc(doc1), [])

    def test_missing_4d_state_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_json(
                root / "data" / "generated" / "portrait_layouts.json",
                {"schemaVersion": 2, "sourceVersion": {"hubsSha256": "abc"}, "portraits": {"p1": {"sprites": []}}},
            )
            _write_json(
                root / "reference" / "tagging_tasks" / "portrait_face" / "b1" / "merged" / "p1__g0.json",
                {"pack": "p1", "groupIndex": 0, "items": []},
            )
            with self.assertRaises(ValueError):
                bfe.build_face_emotions_document(repo_root=root, batches=("b1",))

    def test_auto_discover_expand_batches_and_fallback_state(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            t_root = root / "reference" / "tagging_tasks" / "portrait_face"
            # 备料但尚未聚合的 b4_s2 不应被自动纳入；已聚合的 b4_s1 应按序自动发现
            (t_root / "b4_s2" / "pages").mkdir(parents=True)
            (t_root / "wash_b3_s1" / "merged").mkdir(parents=True)
            _write_json(t_root / "wash_b3_s1" / "merged" / "ignore__g0.json", {"pack": "ignore", "groupIndex": 0, "items": []})
            _write_json(
                t_root / "b4_s1" / "merged" / "avg_exp_1__g0.json",
                {
                    "pack": "avg_exp_1",
                    "groupIndex": 0,
                    "items": [
                        {
                            "id": "avg_exp_1|0|1$1",
                            "coreEmotion": "平静",
                            "faceOccluded": False,
                            "nuanceTags": ["沉静", "从容"],
                            "eyes": "open",
                            "mouth": "closed",
                            "usageContexts": ["日常对话交谈时"],
                            "evidenceSource": "visual",
                            "confidence": 0.82,
                            "visualCue": "神色平和。",
                        }
                    ],
                },
            )
            discovered = bfe.discover_face_batches(t_root)
            self.assertIn("b4_s1", discovered)
            self.assertNotIn("b4_s2", discovered)
            self.assertNotIn("wash_b3_s1", discovered)

            _write_json(
                root / "data" / "generated" / "portrait_layouts.json",
                {
                    "schemaVersion": 2,
                    "sourceVersion": {"hubsSha256": "abc"},
                    "portraits": {"avg_exp_1": {"sprites": [{"name": "a$1"}, {"name": "1$1"}]}},
                },
            )
            _write_json(
                root / "data" / "generated" / "character_catalog.json",
                {"sourceVersion": {}, "characters": {"avg_exp_1": {"packRole": "story_default", "stateLabel": "主线常服"}}},
            )
            doc, stats = bfe.build_face_emotions_document(repo_root=root, batches=None)
            self.assertEqual(stats["packs"], 1)
            self.assertEqual(doc["faces"]["avg_exp_1"]["groups"][0]["state"]["shortLabel"], "主线常服")
            self.assertEqual(bfe.validate_face_emotions_doc(doc), [])


if __name__ == "__main__":
    unittest.main()
