"""MVP-3 角色多形态与 4D groupState 管线单元测试。"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

_SCRIPTS_PY = Path(__file__).resolve().parents[1]
if str(_SCRIPTS_PY) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_PY))

from tagging.aggregate_pose_batch import (  # noqa: E402
    FOUR_D_FIELDS,
    PACK_ROLES,
    aggregate_character_states,
    validate_character_states,
    validate_pose_batch,
)


class PosePipelineTests(unittest.TestCase):
    def test_preserve_human_verified_entries_and_4d_field_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "data" / "generated").mkdir(parents=True)
            (root / "data" / "overrides").mkdir(parents=True)
            batch = root / "batch"
            (batch / "results").mkdir(parents=True)

            (root / "data" / "generated" / "character_catalog.json").write_text(
                json.dumps(
                    {
                        "entities": {
                            "ent_a": {"packs": ["pack_a_1", "pack_a_2", "pack_a_alt"]},
                        },
                        "characters": {
                            "pack_a_1": {"charId": "char_a", "packRole": "operator", "stateLabel": None},
                            "pack_a_2": {"charId": "char_a", "packRole": "outfit_or_state", "stateLabel": "换装"},
                            "pack_a_alt": {"charId": "char_a_alt", "packRole": "alter", "stateLabel": None},
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (root / "data" / "generated" / "alter_groups.json").write_text(
                json.dumps(
                    {
                        "groups": [
                            {
                                "members": [
                                    {"charId": "char_a", "name": "示例干员"},
                                    {"charId": "char_a_alt", "name": "异格示例干员"},
                                ]
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (batch / "batch_manifest.json").write_text(
                json.dumps(
                    {
                        "tracks": {
                            "track_m": [
                                {
                                    "pageKey": "m_p01",
                                    "items": [{"groupKey": "pack_a_1|g0"}, {"groupKey": "pack_a_1|g1"}],
                                }
                            ],
                            "track_s": [],
                            "track_p": [
                                {
                                    "pageKey": "p_p01",
                                    "items": [{"packId": "pack_a_2", "entityId": "ent_a"}],
                                }
                            ],
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (batch / "results" / "m_p01.json").write_text(
                json.dumps(
                    {
                        "pageKey": "m_p01",
                        "items": [
                            {
                                "groupKey": "pack_a_1|g0",
                                "outfit": "常规制服",
                                "prop": "无道具",
                                "pose": "正面站姿",
                                "sceneUsage": "日常对话",
                                "shortLabel": "常规站姿",
                            },
                            {
                                "groupKey": "pack_a_1|g1",
                                "outfit": "常规制服",
                                "prop": "手持法杖",
                                "pose": "战斗警戒",
                                "sceneUsage": "战时交锋",
                                "shortLabel": "持杖警戒",
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (batch / "results" / "p_p01.json").write_text(
                json.dumps(
                    {
                        "pageKey": "p_p01",
                        "items": [
                            {"packId": "pack_a_2", "packRole": "outfit_or_state", "stateLabel": "自动泳装标签"}
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            out_path = root / "data" / "overrides" / "character_states.json"
            out_path.write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "packs": {
                            "pack_a_2": {
                                "entityId": "ent_a",
                                "packRole": "outfit_or_state",
                                "stateLabel": "人工终审泳装",
                                "reviewStatus": "verified",
                                "source": "calibrator",
                            }
                        },
                        "groups": {
                            "pack_a_1|g0": {
                                "outfit": "人工制服",
                                "prop": "人工道具",
                                "pose": "人工站姿",
                                "sceneUsage": "人工场景",
                                "shortLabel": "人工短签",
                                "reviewStatus": "verified",
                            }
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            stats = aggregate_character_states(repo_root=root, batch_dir=batch, out_path=out_path)
            self.assertEqual(stats["packsTotal"], 3)
            self.assertEqual(stats["groupsTotal"], 2)

            saved = json.loads(out_path.read_text(encoding="utf-8"))
            # 人工 verified 绝对不被覆盖
            self.assertEqual(saved["packs"]["pack_a_2"]["stateLabel"], "人工终审泳装")
            self.assertEqual(saved["packs"]["pack_a_2"]["reviewStatus"], "verified")
            self.assertEqual(saved["groups"]["pack_a_1|g0"]["shortLabel"], "人工短签")
            self.assertEqual(saved["groups"]["pack_a_1|g0"]["reviewStatus"], "verified")

            # alter 规范名自动补全
            self.assertEqual(saved["packs"]["pack_a_alt"]["stateLabel"], "异格示例干员")
            self.assertEqual(saved["packs"]["pack_a_alt"]["packRole"], "alter")

            # 4D 字段顺序严格满足 §13.4
            g1 = saved["groups"]["pack_a_1|g1"]
            self.assertEqual(list(g1.keys())[:5], list(FOUR_D_FIELDS))
            for field in FOUR_D_FIELDS:
                self.assertTrue(g1[field].strip())

    def test_guards_reject_duplicate_outfit_and_multi_story_default(self) -> None:
        cat = {
            "entities": {"ent_x": {"canonicalName": "测试干员", "packs": ["p_main", "p_dup", "p_alt"]}},
            "characters": {
                "p_main": {"packRole": "story_default", "stateLabel": "常规"},
                "p_dup": {"packRole": "outfit_or_state", "stateLabel": "换装"},
                "p_alt": {"packRole": "early_npc", "stateLabel": "早期"},
            },
        }
        bad_dup = {
            "schemaVersion": 1,
            "packs": {
                "p_dup": {
                    "entityId": "ent_x",
                    "packRole": "outfit_or_state",
                    "stateLabel": "常规",
                    "visualDuplicateOf": "p_main",
                }
            },
            "groups": {},
        }
        ok, errs = validate_character_states(bad_dup, cat)
        self.assertFalse(ok)
        self.assertTrue(any("outfit_or_state" in e for e in errs))

        bad_multi_sd = {
            "schemaVersion": 1,
            "packs": {
                "p_dup": {"entityId": "ent_x", "packRole": "operator", "stateLabel": "常规", "visualDuplicateOf": "p_main"},
                "p_alt": {"entityId": "ent_x", "packRole": "story_default", "stateLabel": "重复默认"},
            },
            "groups": {},
        }
        ok2, errs2 = validate_character_states(bad_multi_sd, cat)
        self.assertFalse(ok2)
        self.assertTrue(any("story_default" in e for e in errs2))

    def test_real_character_states_in_repo_valid(self) -> None:
        repo_root = Path(__file__).resolve().parents[3]
        states_path = repo_root / "data" / "overrides" / "character_states.json"
        if not states_path.is_file():
            self.skipTest("character_states.json 尚未生成")
        doc = json.loads(states_path.read_text(encoding="utf-8"))
        self.assertEqual(doc["schemaVersion"], 1)
        self.assertGreaterEqual(len(doc["groups"]), 195)
        self.assertGreaterEqual(len(doc["packs"]), 350)

        for pid, p in doc["packs"].items():
            self.assertIn(p["packRole"], PACK_ROLES, pid)
            self.assertTrue(str(p.get("stateLabel") or "").strip(), pid)

        for gk, g in doc["groups"].items():
            self.assertEqual(list(g.keys())[:5], list(FOUR_D_FIELDS), gk)
            for field in FOUR_D_FIELDS:
                self.assertTrue(str(g.get(field) or "").strip(), f"{gk}.{field}")

        # 三项硬防呆校验 + 5 典型案例回归验收
        cat_path = repo_root / "data" / "generated" / "character_catalog.json"
        if cat_path.is_file():
            cat = json.loads(cat_path.read_text(encoding="utf-8"))
            ok_state, state_errs = validate_character_states(doc, cat)
            self.assertTrue(ok_state, f"validate_character_states failed: {state_errs[:8]}")

            packs = doc["packs"]
            # 1) 苦艾：char_405_absin_4 / char_405_absin_ed_1 均标 visualDuplicateOf 且非 outfit_or_state
            for pid in ("char_405_absin_4", "char_405_absin_ed_1"):
                self.assertEqual(packs[pid].get("visualDuplicateOf"), "avg_405_absin_1")
                self.assertNotEqual(packs[pid]["packRole"], "outfit_or_state")
                self.assertEqual(packs[pid]["stateLabel"], "常规")
            # 2) 雪雉：char_383_snsant_1 同图冗余；avg_npc_1005_1 泳装为 outfit_or_state
            self.assertEqual(packs["char_383_snsant_1"].get("visualDuplicateOf"), "avg_383_snsant_1")
            self.assertEqual(packs["avg_npc_1005_1"]["packRole"], "outfit_or_state")
            self.assertIn("泳装", packs["avg_npc_1005_1"]["stateLabel"])
            # 3) 贝娜：avg_npc_151 同图冗余 -> avg_369_bena_1
            self.assertEqual(packs["avg_npc_151"].get("visualDuplicateOf"), "avg_369_bena_1")
            self.assertEqual(packs["avg_npc_151"]["stateLabel"], "常规")
            # 4) 克莱门莎：avg_npc_1382_1 保留 early_npc（不与 avg_4231_clemnt_1 冲突 story_default）
            self.assertEqual(packs["avg_npc_1382_1"]["packRole"], "early_npc")
            # 5) 黑：char_340_shwaz_2 同图冗余；avg_npc_166 源石尘战术装为 outfit_or_state
            self.assertEqual(packs["char_340_shwaz_2"].get("visualDuplicateOf"), "avg_340_shwaz_1")
            self.assertNotEqual(packs["char_340_shwaz_2"]["packRole"], "outfit_or_state")
            self.assertEqual(packs["avg_npc_166"]["packRole"], "outfit_or_state")

        batch_dir = repo_root / "reference" / "tagging_tasks" / "portrait_pose" / "mvp3_states"
        if (batch_dir / "batch_manifest.json").is_file():
            ok, errors, vp, vg = validate_pose_batch(batch_dir)
            self.assertTrue(ok, f"validate_pose_batch errors: {errors[:5]}")
            self.assertEqual(len(vp), 108)
            self.assertEqual(len(vg), 195)

    def test_special_tags_and_visual_effect_validation(self) -> None:
        cat = {
            "entities": {"npc:阿米娅?": {"canonicalName": "阿米娅?", "packs": ["avg_npc_2251_1"]}},
            "characters": {"avg_npc_2251_1": {"packRole": "early_npc", "stateLabel": None}},
        }
        valid_doc = {
            "schemaVersion": 1,
            "packs": {
                "avg_npc_2251_1": {
                    "entityId": "npc:阿米娅?",
                    "packRole": "disguise",
                    "stateLabel": "愚人节Q版假冒形态",
                    "specialTags": ["april_fools"],
                    "visualEffect": "none",
                },
                "avg_shadow_test": {
                    "entityId": "npc:黑影测试",
                    "packRole": "disguise",
                    "stateLabel": "黑影遮罩未露面态",
                    "specialTags": ["shadow_mask"],
                    "visualEffect": "shadow_mask",
                },
                "avg_holo_test": {
                    "entityId": "char_4212_nasti",
                    "packRole": "outfit_or_state",
                    "stateLabel": "绿色半透明全息投影态",
                    "specialTags": ["hologram"],
                    "visualEffect": "hologram",
                },
            },
            "groups": {},
        }
        ok, errs = validate_character_states(valid_doc, cat)
        self.assertTrue(ok, f"合法 specialTags/visualEffect 应通过：{errs}")

        bad_doc = json.loads(json.dumps(valid_doc))
        bad_doc["packs"]["avg_npc_2251_1"]["specialTags"] = ["unknown_tag"]
        bad_doc["packs"]["avg_shadow_test"]["visualEffect"] = "rainbow_glow"
        ok2, errs2 = validate_character_states(bad_doc, cat)
        self.assertFalse(ok2)
        joined = "\n".join(errs2)
        self.assertIn("specialTags", joined)
        self.assertIn("visualEffect", joined)


if __name__ == "__main__":
    unittest.main()
