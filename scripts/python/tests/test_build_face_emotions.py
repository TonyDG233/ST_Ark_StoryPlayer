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

    def test_body_condition_and_note_passthrough_and_validation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_json(
                root / "data" / "generated" / "portrait_layouts.json",
                {
                    "schemaVersion": 2,
                    "sourceVersion": {"hubsSha256": "abc"},
                    "portraits": {"avg_npc_079": {"sprites": [{"name": "avg_npc_079_1"}, {"name": "avg_npc_079_6"}]}},
                },
            )
            _write_json(
                root / "data" / "generated" / "character_catalog.json",
                {"sourceVersion": {}, "characters": {"avg_npc_079": {"packRole": "story_default", "stateLabel": "常规"}}},
            )
            _write_json(
                root / "reference" / "tagging_tasks" / "portrait_face" / "b1" / "merged" / "avg_npc_079__g0.json",
                {
                    "pack": "avg_npc_079",
                    "groupIndex": 0,
                    "items": [
                        {
                            "id": "avg_npc_079|0|avg_npc_079_6",
                            "coreEmotion": "悲伤",
                            "faceOccluded": False,
                            "nuanceTags": ["虚弱绝望", "重伤垂危"],
                            "eyes": "closed",
                            "mouth": "frown",
                            "usageContexts": ["濒死重伤时"],
                            "evidenceSource": "visual",
                            "confidence": 0.9,
                            "visualCue": "双目紧闭，面容苍白。",
                        }
                    ],
                },
            )
            _write_json(
                root / "data" / "overrides" / "face_emotions.override.json",
                {
                    "schemaVersion": 1,
                    "items": {
                        "avg_npc_079|0|avg_npc_079_6": {
                            "id": "avg_npc_079|0|avg_npc_079_6",
                            "coreEmotion": "悲伤",
                            "bodyCondition": "dying",
                            "bodyNote": "焦黑血衣濒死",
                            "reviewStatus": "verified",
                        }
                    },
                },
            )
            doc, stats = bfe.build_face_emotions_document(repo_root=root, batches=("b1",))
            self.assertEqual(stats["overriddenItems"], 1)
            it = doc["faces"]["avg_npc_079"]["groups"][0]["items"][0]
            self.assertEqual(it["bodyCondition"], "dying")
            self.assertEqual(it["bodyNote"], "焦黑血衣濒死")
            self.assertEqual(bfe.validate_face_emotions_doc(doc), [])

            # 仅填 bodyNote、省略 bodyCondition（主线 fad2f51 推荐用法）及新 5 分类均须通过
            it.pop("bodyCondition", None)
            self.assertEqual(bfe.validate_face_emotions_doc(doc), [])
            for valid_cond in ("injured", "armed_or_prop", "silhouette", "special_form"):
                it["bodyCondition"] = valid_cond
                self.assertEqual(bfe.validate_face_emotions_doc(doc), [])

            # 非法 bodyCondition 应被校验拦截
            it["bodyCondition"] = "bad_value"
            errs = bfe.validate_face_emotions_doc(doc)
            self.assertTrue(any("bodyCondition" in e for e in errs))

    def test_override_can_add_complete_omitted_base_and_rejects_partial(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _write_json(
                root / "data" / "generated" / "portrait_layouts.json",
                {
                    "schemaVersion": 2,
                    "sourceVersion": {"hubsSha256": "abc"},
                    "portraits": {
                        "char_017_homura_3": {
                            "sprites": [
                                {"name": "char_017_homura_3", "groupIndex": 0, "isBody": True},
                                {"name": "char_017_homura_1", "groupIndex": 0, "isBody": True},
                            ]
                        }
                    },
                },
            )
            _write_json(
                root / "data" / "generated" / "character_catalog.json",
                {"sourceVersion": {}, "characters": {"char_017_homura_3": {"packRole": "outfit_or_state", "stateLabel": "早期常服"}}},
            )
            _write_json(
                root / "reference" / "tagging_tasks" / "portrait_face" / "b1" / "merged" / "char_017_homura_3__g0.json",
                {
                    "pack": "char_017_homura_3",
                    "groupIndex": 0,
                    "items": [
                        {
                            "id": "char_017_homura_3|0|char_017_homura_1",
                            "coreEmotion": "平静",
                            "faceOccluded": False,
                            "nuanceTags": ["自然从容", "爽朗稳重"],
                            "eyes": "open",
                            "mouth": "closed",
                            "usageContexts": ["日常坦率交流时"],
                            "evidenceSource": "visual",
                            "confidence": 0.9,
                            "visualCue": "双眉自然平展，唇线闭合。",
                        }
                    ],
                },
            )
            # 1) 完整补录漏掉的整身 BASE 条目（仅填 bodyNote 省略 bodyCondition）应成功并入并过严格校验
            _write_json(
                root / "data" / "overrides" / "face_emotions.override.json",
                {
                    "schemaVersion": 1,
                    "items": {
                        "char_017_homura_3|0|char_017_homura_3": {
                            "id": "char_017_homura_3|0|char_017_homura_3",
                            "coreEmotion": "严肃",
                            "faceOccluded": False,
                            "nuanceTags": ["战意高昂", "干练锐利"],
                            "eyes": "open",
                            "mouth": "closed",
                            "usageContexts": ["持电锯出击迎敌时"],
                            "evidenceSource": "human",
                            "confidence": 0.95,
                            "visualCue": "目光坚毅，手持电锯背负武器箱。",
                            "bodyNote": "持电锯与武器箱",
                            "reviewStatus": "verified",
                        }
                    },
                },
            )
            doc, stats = bfe.build_face_emotions_document(repo_root=root, batches=("b1",))
            self.assertEqual(stats["items"], 2)
            ids = [it["id"] for it in doc["faces"]["char_017_homura_3"]["groups"][0]["items"]]
            self.assertIn("char_017_homura_3|0|char_017_homura_3", ids)
            self.assertEqual(bfe.validate_face_emotions_doc(doc), [])

            # 2) 若强行塞入残缺新条目（缺 nuanceTags/visualCue 等），必须报错拦截绝不生成坏表
            _write_json(
                root / "data" / "overrides" / "face_emotions.override.json",
                {
                    "schemaVersion": 1,
                    "items": {
                        "char_017_homura_3|0|char_017_homura_3": {
                            "id": "char_017_homura_3|0|char_017_homura_3",
                            "bodyNote": "持电锯与武器箱",
                        }
                    },
                },
            )
            with self.assertRaises(ValueError):
                bfe.build_face_emotions_document(repo_root=root, batches=("b1",))


if __name__ == "__main__":
    unittest.main()
