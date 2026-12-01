"""prepare_face_expand_batch.py 单元测试（纯 stdlib + 合成 PNG，含端到端下游聚合/构建联调）。"""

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

import build_face_emotions as bfe  # noqa: E402
from tagging.aggregate_face_batch import aggregate  # noqa: E402
from tagging.prepare_face_expand_batch import (  # noqa: E402
    FACE_CROP_TOOL,
    _choose_group_base,
    build_expand_queue,
    find_next_pending_expand_packs,
    prepare_expand_batches,
)
from tagging.prepare_face_wash_batch import _build_sprite_cell_spec  # noqa: E402
from tagging.audit_portrait_readiness import _find_node_bin  # noqa: E402
from tagging.report_face_wash import generate_wash_report  # noqa: E402
from tagging.validate_face_pages import validate_face_pages  # noqa: E402
import subprocess  # noqa: E402


def _make_png(
    width: int,
    height: int,
    rgba: tuple[int, int, int, int],
    *,
    box: tuple[int, int, int, int, tuple[int, int, int, int]] | None = None,
) -> bytes:
    def _chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            if box is not None and box[0] <= x < box[2] and box[1] <= y < box[3]:
                raw.extend(box[4])
            else:
                raw.extend(rgba)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(bytes(raw), 1))
        + _chunk(b"IEND", b"")
    )


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class PrepareFaceExpandBatchTests(unittest.TestCase):
    def _build_synthetic_repo(self, root: Path) -> dict[str, Path]:
        assets_root = root / "reference" / "game_assets" / "4_visual_assets" / "characters"
        stories_root = root / "reference" / "game_assets" / "1_stories"
        face_root = root / "reference" / "tagging_tasks" / "portrait_face"

        # 1) 具名多组带 faceRect 且 g1 与 g0 结构对齐可继承的包
        p_multi = "avg_syn_hero_1"
        (assets_root / p_multi).mkdir(parents=True)
        (assets_root / p_multi / f"{p_multi}$1.png").write_bytes(_make_png(128, 128, (200, 180, 160, 255)))
        (assets_root / p_multi / "1$1.png").write_bytes(_make_png(32, 32, (230, 130, 130, 255)))
        (assets_root / p_multi / "2$1.png").write_bytes(_make_png(32, 32, (130, 180, 230, 255)))
        (assets_root / p_multi / f"{p_multi}$2.png").write_bytes(_make_png(128, 128, (180, 170, 150, 255)))
        (assets_root / p_multi / "1$2.png").write_bytes(_make_png(32, 32, (230, 130, 130, 255)))
        (assets_root / p_multi / "2$2.png").write_bytes(_make_png(32, 32, (130, 180, 230, 255)))

        # 2) 从通用池转正的整图无 faceRect 具名包（模拟 b8f33c0 科瓦尔类场景）
        p_promoted = "avg_syn_promoted_1"
        (assets_root / p_promoted).mkdir(parents=True)
        (assets_root / p_promoted / f"{p_promoted}_1.png").write_bytes(
            _make_png(256, 256, (180, 180, 180, 255))
        )
        (assets_root / p_promoted / f"{p_promoted}_2.png").write_bytes(
            _make_png(256, 256, (180, 180, 180, 255), box=(96, 32, 160, 88, (240, 100, 100, 255)))
        )

        # 3) 各类应被排除的包
        for pid in (
            "avg_done_1",
            "avg_single_1",
            "avg_nonchar_1",
            "avg_vdup_1",
            "avg_generic_1",
            "avg_af_1",
        ):
            (assets_root / pid).mkdir(parents=True)
            (assets_root / pid / f"{pid}$1.png").write_bytes(_make_png(64, 64, (100, 100, 100, 255)))
            (assets_root / pid / "1$1.png").write_bytes(_make_png(16, 16, (120, 120, 120, 255)))

        layouts_path = root / "data" / "generated" / "portrait_layouts.json"
        _write_json(
            layouts_path,
            {
                "schemaVersion": 2,
                "sourceVersion": {"hubsSha256": "syn_sha"},
                "portraits": {
                    p_multi: {
                        "bodySprite": f"{p_multi}$1",
                        "sprites": [
                            {"name": f"{p_multi}$1", "groupIndex": 0, "isBody": True, "face": [32, 24, 96, 88]},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                            {"name": "2$1", "groupIndex": 0, "isBody": False},
                            {"name": f"{p_multi}$2", "groupIndex": 1, "isBody": True, "face": [32, 24, 96, 88]},
                            {"name": "1$2", "groupIndex": 1, "isBody": False},
                            {"name": "2$2", "groupIndex": 1, "isBody": False},
                        ],
                    },
                    p_promoted: {
                        "sprites": [
                            {"name": f"{p_promoted}_1", "groupIndex": 0, "isBody": True, "isWholeBody": True},
                            {"name": f"{p_promoted}_2", "groupIndex": 0, "isBody": False, "isWholeBody": True},
                        ]
                    },
                    "avg_done_1": {
                        "sprites": [
                            {"name": "avg_done_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                        ]
                    },
                    "avg_single_1": {
                        "sprites": [{"name": "avg_single_1$1", "groupIndex": 0, "isBody": True}]
                    },
                    "avg_online_1": {
                        "availability": "online-only",
                        "sprites": [
                            {"name": "avg_online_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                        ],
                    },
                    "avg_nonchar_1": {
                        "sprites": [
                            {"name": "avg_nonchar_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                        ]
                    },
                    "avg_vdup_1": {
                        "sprites": [
                            {"name": "avg_vdup_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                        ]
                    },
                    "avg_generic_1": {
                        "sprites": [
                            {"name": "avg_generic_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                        ]
                    },
                    "avg_af_1": {
                        "sprites": [
                            {"name": "avg_af_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "1$1", "groupIndex": 0, "isBody": False},
                        ]
                    },
                },
            },
        )

        char_cat_path = root / "data" / "generated" / "character_catalog.json"
        _write_json(
            char_cat_path,
            {
                "sourceVersion": {},
                "characters": {
                    p_multi: {"canonicalName": "合成主角", "frequency": 500, "packRole": "story_default", "stateLabel": "主线常服"},
                    # 模拟 catalog 中仍是 isGenericNpc=True，但 names_override 已转正具名
                    p_promoted: {"canonicalName": "旧通用名", "frequency": 342, "isGenericNpc": True, "packRole": "early_npc", "stateLabel": "工坊常服"},
                    "avg_done_1": {"canonicalName": "已完成", "frequency": 999},
                    "avg_single_1": {"canonicalName": "单图", "frequency": 888},
                    "avg_online_1": {"canonicalName": "线上包", "frequency": 777},
                    "avg_nonchar_1": {"canonicalName": "道具", "frequency": 666, "nonCharacter": True},
                    "avg_vdup_1": {"canonicalName": "冗余包", "frequency": 555},
                    "avg_generic_1": {"canonicalName": "路人甲", "frequency": 444, "isGenericNpc": True},
                    "avg_af_1": {"canonicalName": "愚人节", "frequency": 333},
                },
            },
        )

        face_em_path = root / "data" / "generated" / "face_emotions.json"
        _write_json(
            face_em_path,
            {"schemaVersion": 3, "sourceVersion": {"portraitLayoutsSchema": 2, "hubsSha256": "syn_sha"}, "faces": {"avg_done_1": {"groups": []}}, "missing": []},
        )

        names_ov_path = root / "data" / "overrides" / "character_names.json"
        _write_json(
            names_ov_path,
            {
                "schemaVersion": 1,
                "names": {
                    p_promoted: {"name": "转正科瓦尔", "reviewStatus": "verified"},
                    "avg_generic_1": {"name": "路人甲", "generic": True},
                },
            },
        )

        states_ov_path = root / "data" / "overrides" / "character_states.json"
        _write_json(
            states_ov_path,
            {
                "schemaVersion": 1,
                "packs": {
                    "avg_vdup_1": {"visualDuplicateOf": p_multi},
                    "avg_af_1": {"specialTags": ["april_fools"]},
                    p_multi: {"packRole": "story_default", "stateLabel": "主线常服"},
                },
                "groups": {},
            },
        )

        entities_ov_path = root / "data" / "overrides" / "character_entities.json"
        _write_json(entities_ov_path, {"schemaVersion": 1, "merges": [], "splits": [], "packOverrides": {}})

        # 合成一份极简剧本以验证 scriptHitCount 与台词片段抽取
        (stories_root / "obt" / "main").mkdir(parents=True)
        (stories_root / "obt" / "main" / "level_syn_01.txt").write_text(
            '[PlayMusic(key="$calm_loop")]\n'
            '[name="同伴"]准备好了吗？\n'
            f'[charslot(slot="m", name="{p_multi}#1$1")]\n'
            '[name="合成主角"]当然，走吧！\n',
            encoding="utf-8",
        )

        return {
            "assets_root": assets_root,
            "stories_root": stories_root,
            "face_root": face_root,
            "layouts_path": layouts_path,
            "char_cat_path": char_cat_path,
            "face_em_path": face_em_path,
            "names_ov_path": names_ov_path,
            "states_ov_path": states_ov_path,
            "entities_ov_path": entities_ov_path,
        }

    def test_queue_filtering_batch_prep_resume_and_downstream_e2e(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            p = self._build_synthetic_repo(root)

            # 1) 队列过滤精确性（含转正角色自动纳回 + 7 类排除）
            qm = build_expand_queue(
                layouts_path=p["layouts_path"],
                char_catalog_path=p["char_cat_path"],
                face_emotions_path=p["face_em_path"],
                names_override_path=p["names_ov_path"],
                states_override_path=p["states_ov_path"],
                entities_override_path=p["entities_ov_path"],
                assets_root=p["assets_root"],
                batch_size=60,
                fixed_time="2026-12-01T00:00:00Z",
            )
            self.assertEqual(qm["totalRemainingPacks"], 2)
            self.assertEqual([x["pack"] for x in qm["packs"]], ["avg_syn_hero_1", "avg_syn_promoted_1"])
            self.assertEqual(qm["packs"][1]["canonicalName"], "转正科瓦尔")
            self.assertEqual(qm["excludedCounts"]["done_in_face_emotions"], 1)
            self.assertEqual(qm["excludedCounts"]["single_sprite"], 1)
            self.assertEqual(qm["excludedCounts"]["online_only"], 1)
            self.assertEqual(qm["excludedCounts"]["non_character"], 1)
            self.assertEqual(qm["excludedCounts"]["visual_duplicate"], 1)
            self.assertEqual(qm["excludedCounts"]["generic_npc"], 1)
            self.assertEqual(qm["excludedCounts"]["april_fools"], 1)

            # 2) 真实备料（含跨组结构继承 + 整图 diffUnion 裁剪框 + 像素指纹 + 剧本上下文）
            res = prepare_expand_batches(
                batch_ids=["b4_s1"],
                face_root=p["face_root"],
                assets_root=p["assets_root"],
                stories_root=p["stories_root"],
                layouts_path=p["layouts_path"],
                char_catalog_path=p["char_cat_path"],
                face_emotions_path=p["face_em_path"],
                names_override_path=p["names_ov_path"],
                states_override_path=p["states_ov_path"],
                entities_override_path=p["entities_ov_path"],
                repo_root=root,
                batch_size=60,
                cell_size=64,
                fixed_time="2026-12-01T00:00:00Z",
            )
            batch_dir = p["face_root"] / "b4_s1"
            self.assertTrue((p["face_root"] / "expand_queue_manifest.json").is_file())
            self.assertTrue((batch_dir / "plan.json").is_file())
            self.assertTrue((batch_dir / "batch_manifest.json").is_file())

            totals = res["preparedBatches"][0]["totals"]
            self.assertEqual(totals["packs"], 2)
            self.assertEqual(totals["generatedGroups"], 2)
            self.assertEqual(totals["inheritedGroups"], 1)
            self.assertEqual(totals["nativeDiffCount"], 3)
            self.assertEqual(totals["inheritedDiffCount"], 2)
            self.assertEqual(totals["pages"], 2)
            self.assertEqual(totals["fingerprintSummary"]["totalFingerprinted"], 3)

            # 验证整图无 faceRect 包成功命中 diffUnion 自动人脸框
            promo_man = json.loads((batch_dir / "pages" / "avg_syn_promoted_1__g0__p1.manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(promo_man["crop"]["source"], "diffUnion")
            self.assertTrue((batch_dir / promo_man["image"]).read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))

            # 验证剧本上下文命中
            hero_prompt = json.loads((batch_dir / "prompts" / "avg_syn_hero_1__g0.prompt.json").read_text(encoding="utf-8"))
            c0 = hero_prompt["pages"][0]["cells"][0]
            self.assertEqual(c0["scriptHitCount"], 1)
            self.assertTrue(c0["scriptSnippets"])
            self.assertIn("pixelFingerprint", c0)

            # 3) --next-pending 断点查询：pending -> invalid -> done
            prog0 = find_next_pending_expand_packs(batch_dir, limit=5)
            self.assertEqual(prog0["remainingPacks"], 2)
            self.assertEqual(prog0["invalidPacks"], 0)

            # 写入合法页结果
            _write_json(
                batch_dir / "results" / "avg_syn_hero_1__g0__p1.json",
                {
                    "schemaVersion": 1,
                    "pageKey": "avg_syn_hero_1|0|1",
                    "pack": "avg_syn_hero_1",
                    "groupIndex": 0,
                    "page": 1,
                    "imageIssues": [],
                    "items": [
                        {
                            "id": "avg_syn_hero_1|0|1$1",
                            "coreEmotion": "微笑",
                            "faceOccluded": False,
                            "nuanceTags": ["温和致意", "从容自信"],
                            "eyes": "open",
                            "mouth": "smile",
                            "usageContexts": ["向同伴从容回应准备出发时"],
                            "evidenceSource": "visual+script",
                            "confidence": 0.9,
                            "visualCue": "眼角微弯嘴角上扬。",
                        },
                        {
                            "id": "avg_syn_hero_1|0|2$1",
                            "coreEmotion": "惊讶",
                            "faceOccluded": False,
                            "nuanceTags": ["意外愕然", "瞬间警觉"],
                            "eyes": "wide",
                            "mouth": "open_wide",
                            "usageContexts": ["目睹突发异象而错愕时"],
                            "evidenceSource": "visual",
                            "confidence": 0.82,
                            "visualCue": "双眼圆睁嘴巴大张。",
                        },
                    ],
                },
            )
            _write_json(
                batch_dir / "results" / "avg_syn_promoted_1__g0__p1.json",
                {
                    "schemaVersion": 1,
                    "pageKey": "avg_syn_promoted_1|0|1",
                    "pack": "avg_syn_promoted_1",
                    "groupIndex": 0,
                    "page": 1,
                    "imageIssues": [],
                    "items": [
                        {
                            "id": "avg_syn_promoted_1|0|avg_syn_promoted_1_2",
                            "coreEmotion": "严肃",
                            "faceOccluded": False,
                            "nuanceTags": ["沉稳凝重", "专注审视"],
                            "eyes": "narrowed",
                            "mouth": "closed",
                            "usageContexts": ["工坊交谈中认真审视来意时"],
                            "evidenceSource": "visual",
                            "confidence": 0.81,
                            "visualCue": "双眉微压嘴唇抿紧。",
                        }
                    ],
                },
            )

            prog_done = find_next_pending_expand_packs(batch_dir, limit=5)
            self.assertEqual(prog_done["completedPacks"], 2)
            self.assertEqual(prog_done["remainingPacks"], 0)
            self.assertEqual(prog_done["invalidPacks"], 0)

            # 4) 无缝衔接 validate_face_pages -> aggregate_face_batch（自动跨组继承） -> report_face_wash --mode expand -> build_face_emotions
            val_res = validate_face_pages(batch_dir=batch_dir, results_dir=batch_dir / "results")
            self.assertTrue(val_res["ok"], val_res.get("failures"))

            agg_res = aggregate(
                batch_name="b4_s1",
                batch_dir=batch_dir,
                check_out=root / "data" / "checks" / "needs_review_b4_s1.json",
                overrides_dir=root / "data" / "overrides",
                fixed_time="2026-12-01T00:00:00Z",
            )
            self.assertTrue(agg_res["ok"], agg_res.get("failures"))
            self.assertEqual(agg_res["totals"]["labelItems"], 3)
            self.assertEqual(agg_res["totals"]["inheritedItems"], 2)
            self.assertTrue((batch_dir / "merged" / "avg_syn_hero_1__g1.json").is_file())
            self.assertTrue((root / "data" / "checks" / "needs_review_b4_s1.json").is_file())

            exp_rep = generate_wash_report(
                batches=["b4_s1"],
                wash_dir=batch_dir / "reports",
                report_stem="b4_s1",
                mode="expand",
                face_root=p["face_root"],
                assets_root=p["assets_root"],
                layouts_path=p["layouts_path"],
                cards_per_page=6,
                cols=2,
                cell_size=64,
                cluster_cols=4,
                cluster_tile_size=64,
            )
            self.assertEqual(exp_rep["mode"], "expand")
            self.assertEqual(exp_rep["summary"]["totalNativeSprites"], 3)
            self.assertEqual(exp_rep["summary"]["totalInheritedRefreshed"], 2)
            self.assertGreaterEqual(exp_rep["summary"]["tier1Count"], 1)
            self.assertTrue((batch_dir / "reports" / "b4_s1_tier1_triage_p01.png").is_file())
            self.assertTrue((batch_dir / "reports" / "b4_s1_emotion_cluster_wall_p01.png").is_file())

            # 5) build_face_emotions 自动发现 b4_s1 并生成合规 schemaVersion 3
            doc, stats = bfe.build_face_emotions_document(repo_root=root, batches=None)
            self.assertEqual(stats["packs"], 2)
            self.assertEqual(stats["groups"], 3)
            self.assertEqual(stats["items"], 5)
            self.assertEqual(bfe.validate_face_emotions_doc(doc), [])

    def test_body_selection_prefers_face_body_and_small_patch_compositing(self) -> None:
        """复现 avg_4144_chilc_1 混装 256 贴片与 1024 整图场景：优先选带 face 的真底图并把小图当作贴片合成。"""
        with tempfile.TemporaryDirectory() as tmp:
            pdir = Path(tmp)
            for fname, sz in (
                ("T_2_2.png", 64),
                ("T_8_2.png", 256),
                ("T_avg_mix_2.png", 256),
            ):
                (pdir / fname).write_bytes(_make_png(sz, sz, (180, 120, 90, 255)))
            char_idx = {
                "2$2": pdir / "T_2_2.png",
                "8$2": pdir / "T_8_2.png",
                "avg_mix$2": pdir / "T_avg_mix_2.png",
            }
            members = [
                {"name": "2$2", "groupIndex": 1, "isBody": True, "isWholeBody": True, "rawWidth": 64, "rawHeight": 64},
                {"name": "8$2", "groupIndex": 1, "isBody": True, "isWholeBody": True, "rawWidth": 256, "rawHeight": 256},
                {
                    "name": "avg_mix$2",
                    "groupIndex": 1,
                    "isBody": True,
                    "isWholeBody": False,
                    "face": [96, 16, 160, 80],
                    "rawWidth": 256,
                    "rawHeight": 256,
                },
            ]
            chosen = _choose_group_base(members, body_sprite="avg_mix$1")
            self.assertEqual(chosen["name"], "avg_mix$2")

            layout = {"sprites": members}
            patch_spec = _build_sprite_cell_spec(
                pack_id="avg_mix",
                group_index=1,
                sprite_name="2$2",
                is_base=False,
                layout=layout,
                char_idx=char_idx,
                crop_box=[0, 0, 64, 64],
                label="#1",
            )
            self.assertIsNotNone(patch_spec)
            assert patch_spec is not None
            self.assertEqual(patch_spec["faceRect"], [96, 16, 160, 80])
            self.assertFalse(patch_spec["isWholeBody"])
            self.assertTrue(patch_spec["baseRgb"].endswith("T_avg_mix_2.png"))

            whole_spec = _build_sprite_cell_spec(
                pack_id="avg_mix",
                group_index=1,
                sprite_name="8$2",
                is_base=False,
                layout=layout,
                char_idx=char_idx,
                crop_box=[0, 0, 64, 64],
                label="#2",
            )
            self.assertIsNotNone(whole_spec)
            assert whole_spec is not None
            self.assertTrue(whole_spec["isWholeBody"])
            self.assertEqual(whole_spec["faceRect"], [96, 16, 160, 80])

    def test_crop_tool_empty_and_oob_fallback_guard(self) -> None:
        """验证 _face_crop_tools.mjs 对越界 cropBox 与透明空角（<5% 不透明）自动回退自身头部框并告警。"""
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            # 1) 透明画布仅在中间 [140..220, 40..240] 有实心角色，给定左上透明空角 cropBox=[0,0,100,100]
            sparse_png = tdir / "sparse.png"
            sparse_png.write_bytes(
                _make_png(256, 256, (0, 0, 0, 0), box=(140, 40, 220, 240, (230, 80, 60, 255)))
            )
            # 2) 小贴片 64x64 收到来自 1024 坐标系的越界 cropBox=[457,30,593,178]
            small_png = tdir / "small.png"
            small_png.write_bytes(_make_png(64, 64, (50, 210, 90, 255)))

            out_sheet = tdir / "sheet.png"
            payload = {
                "mode": "compose_faces",
                "sheets": [
                    {
                        "outPath": str(out_sheet),
                        "cols": 2,
                        "rows": 1,
                        "cellSize": 64,
                        "cells": [
                            {
                                "label": "#1",
                                "baseRgb": str(sparse_png),
                                "isWholeBody": True,
                                "cropBox": [0, 0, 100, 100],
                            },
                            {
                                "label": "#2",
                                "baseRgb": str(small_png),
                                "isWholeBody": True,
                                "cropBox": [457, 30, 593, 178],
                            },
                        ],
                    }
                ],
            }
            proc = subprocess.run(
                [_find_node_bin(), str(FACE_CROP_TOOL)],
                input=json.dumps(payload),
                text=True,
                capture_output=True,
                check=True,
            )
            self.assertIn("[face-crop-warn]", proc.stderr)
            self.assertIn("empty crop", proc.stderr)
            self.assertIn("out-of-bounds", proc.stderr)
            self.assertTrue(out_sheet.is_file())
            self.assertTrue(out_sheet.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))


if __name__ == "__main__":
    unittest.main()
