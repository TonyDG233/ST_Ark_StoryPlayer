"""全资产本地 Web 人工审查台（scripts/calibrator/server.py）单元与端到端 HTTP 测试。

纯 Python 标准库 unittest 编写，零第三方依赖（同时兼容 pytest 直接运行）。
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parents[3]
CALIBRATOR_DIR = REPO_ROOT / "scripts" / "calibrator"
if str(CALIBRATOR_DIR) not in sys.path:
    sys.path.insert(0, str(CALIBRATOR_DIR))

import server as cal_server  # noqa: E402


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _http_json(url: str, *, method: str = "GET", body: object | None = None, content_type: str = "application/json") -> tuple[int, dict]:
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    headers = {"Content-Type": content_type} if data is not None else {}
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as err:
        try:
            return err.code, json.loads(err.read().decode("utf-8"))
        finally:
            err.close()


class CalibratorServerTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

        # 构造最小合成目录夹具（零官方素材）
        _write_json(
            self.root / "data" / "generated" / "character_catalog.json",
            {
                "schemaVersion": 8,
                "characters": {
                    "avg_npc_test_1": {
                        "name": None,
                        "nameStatus": "unmapped",
                        "frequency": 250,
                        "packRole": "story_default",
                        "stateLabel": None,
                        "isGenericNpc": False,
                        "chapters": ["activities/act01.txt"],
                        "observedSpeakers": [{"name": "测试角色甲", "count": 12}],
                        "sprites": [{"name": "avg_npc_test_1$1"}],
                    },
                    "avg_hero_1": {
                        "name": "英雄",
                        "canonicalName": "英雄",
                        "entityId": "char_hero",
                        "nameStatus": "mapped",
                        "frequency": 400,
                        "packRole": "story_default",
                        "stateLabel": "常规",
                        "isGenericNpc": False,
                        "chapters": ["obt/main_01.txt"],
                        "observedSpeakers": [{"name": "英雄", "count": 80}],
                        "sprites": [{"name": "avg_hero_1$1"}],
                    },
                    "avg_hero_2": {
                        "name": "英雄",
                        "canonicalName": "英雄",
                        "entityId": "char_hero",
                        "nameStatus": "mapped",
                        "frequency": 120,
                        "packRole": "outfit_or_state",
                        "stateLabel": None,
                        "isGenericNpc": False,
                        "chapters": ["activities/act02.txt"],
                        "observedSpeakers": [{"name": "英雄", "count": 20}],
                        "sprites": [{"name": "avg_hero_2$1"}],
                    },
                    "avg_npc_gen_1": {
                        "name": None,
                        "nameStatus": "generic",
                        "frequency": 90,
                        "packRole": "story_default",
                        "stateLabel": None,
                        "isGenericNpc": True,
                        "chapters": ["obt/main_01.txt"],
                        "observedSpeakers": [{"name": "路人甲", "count": 10}],
                        "sprites": [{"name": "avg_npc_gen_1$1"}],
                    },
                },
                "entities": {
                    "char_hero": {
                        "canonicalName": "英雄",
                        "packs": ["avg_hero_1", "avg_hero_2"],
                        "packRoles": {"avg_hero_1": "story_default", "avg_hero_2": "outfit_or_state"},
                    }
                },
            },
        )
        _write_json(
            self.root / "data" / "generated" / "portrait_layouts.json",
            {
                "schemaVersion": 2,
                "portraits": {
                    "avg_npc_test_1": {
                        "sprites": [
                            {"name": "avg_npc_test_1$1", "groupIndex": 0, "isBody": True, "face": [10, 10, 90, 90]}
                        ]
                    },
                    "avg_hero_1": {
                        "sprites": [
                            {"name": "avg_hero_1$1", "groupIndex": 0, "isBody": True},
                            {"name": "avg_hero_1$2", "groupIndex": 1, "isBody": True},
                        ]
                    },
                },
            },
        )
        _write_json(
            self.root / "data" / "generated" / "background_catalog.json",
            {
                "schemaVersion": 1,
                "backgrounds": {
                    "bg_test_room": {
                        "kind": "scene",
                        "availability": "local+online",
                        "frequency": 88,
                        "path": "4_visual_assets/bg/bg_test_room.png",
                        "chapters": ["obt/main_01.txt"],
                    },
                    "bg_solid_black": {
                        "kind": "solid",
                        "availability": "local+online",
                        "frequency": 999,
                    },
                },
                "missing": [],
            },
        )
        _write_json(self.root / "data" / "generated" / "cg_catalog.json", {"schemaVersion": 1, "cgs": {}})
        _write_json(
            self.root / "data" / "generated" / "bgm_catalog.json",
            {
                "schemaVersion": 1,
                "bgm": {
                    "m_bat_test": {
                        "frequency": 42,
                        "chapters": ["obt/main_01.txt"],
                    }
                },
            },
        )
        _write_json(
            self.root / "data" / "generated" / "sfx_catalog.json",
            {
                "schemaVersion": 1,
                "sfx": {
                    "d_gen_test_boom": {
                        "frequency": 30,
                        "chapters": ["obt/main_01.txt"],
                    }
                },
            },
        )
        _write_json(
            self.root / "data" / "generated" / "generic_npc_semantics.json",
            {
                "avg_npc_gen_1": {
                    "region": "维多利亚",
                    "role": "平民",
                    "gender": "male",
                    "ageGroup": "adult",
                    "visualBrief": "戴报童帽穿灰褐马甲的普通维多利亚男市民",
                    "keywords": ["男市民", "路人", "报童帽"],
                }
            },
        )

        # 合成一份已合并表情批次
        _write_json(
            self.root / "reference" / "tagging_tasks" / "portrait_face" / "b_test" / "merged" / "avg_hero_1__g0.json",
            {
                "pack": "avg_hero_1",
                "groupIndex": 0,
                "items": [
                    {
                        "id": "avg_hero_1|0|1$1",
                        "coreEmotion": "平静",
                        "faceOccluded": False,
                        "nuanceTags": ["沉静自持", "从容淡然"],
                        "eyes": "open",
                        "mouth": "closed",
                        "usageContexts": ["平静回应日常提问时"],
                        "evidenceSource": "visual+ref",
                        "confidence": 0.86,
                        "visualCue": "双眉平缓，唇线闭合。",
                        "reviewStatus": "auto",
                    }
                ],
            },
        )
        # 合成一份 face_emotions.json（schemaVersion 3）+ body_diff_candidates.json 供 v2 整包表情台测试
        _write_json(
            self.root / "data" / "generated" / "face_emotions.json",
            {
                "schemaVersion": 3,
                "faces": {
                    "avg_hero_1": {
                        "groups": [
                            {
                                "groupIndex": 0,
                                "state": {
                                    "outfit": "常规制服",
                                    "prop": "无",
                                    "pose": "正面站立",
                                    "sceneUsage": "日常对话",
                                    "shortLabel": "常规",
                                },
                                "items": [
                                    {
                                        "id": "avg_hero_1|0|1$1",
                                        "coreEmotion": "平静",
                                        "faceOccluded": False,
                                        "nuanceTags": ["沉静自持", "从容淡然"],
                                        "eyes": "open",
                                        "mouth": "closed",
                                        "usageContexts": ["平静回应日常提问时"],
                                        "evidenceSource": "visual+ref",
                                        "confidence": 0.86,
                                        "visualCue": "双眉平缓，唇线闭合。",
                                        "reviewStatus": "auto",
                                    }
                                ],
                            }
                        ]
                    }
                },
            },
        )
        _write_json(
            self.root / "data" / "checks" / "body_diff_candidates.json",
            {
                "schemaVersion": 1,
                "summary": {"totalCandidates": 1, "totalPacks": 1},
                "items": [
                    {
                        "id": "avg_hero_1|0|1$1",
                        "packId": "avg_hero_1",
                        "groupIndex": 0,
                        "diffToken": "1$1",
                        "tier": "high",
                        "reasons": ["pixel_high"],
                        "bodyDiffPct": 58.2,
                        "bodyDarkShift": -32.4,
                        "bodyRedShift": 4.1,
                    }
                ],
            },
        )

        # 合成 1x1 占位 PNG 供安全资产代理测试
        bg_png = self.root / "reference" / "game_assets" / "4_visual_assets" / "bg" / "bg_test_room.png"
        bg_png.parent.mkdir(parents=True, exist_ok=True)
        bg_png.write_bytes(b"\x89PNG\r\n\x1a\n")

        self.server, self.store = cal_server.create_server(self.root, port=0)
        self.port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self._tmp.cleanup()

    def test_overview_and_all_four_tabs_roundtrip(self) -> None:
        code, ov = _http_json(f"{self.base}/api/overview")
        self.assertEqual(code, 200)
        self.assertEqual(ov["counts"]["namesUnmapped"], 1)
        self.assertEqual(ov["counts"]["multiPackEntities"], 1)
        self.assertEqual(ov["counts"]["multiGroupPacks"], 1)
        self.assertEqual(ov["counts"]["bgNonSolid"], 1)
        self.assertEqual(ov["faceBatches"], ["b_test"])

        # Tab 1: 保存具名覆盖并验证进度持久化与过滤
        code, res = _http_json(
            f"{self.base}/api/names/override",
            method="POST",
            body={
                "packId": "avg_npc_test_1",
                "decision": "named",
                "name": "测试角色甲",
                "aliases": "甲小姐, 测试甲",
                "packRole": "story_default",
            },
        )
        self.assertEqual(code, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(res["reviewStatus"], "verified")
        saved_names = json.loads((self.root / "data" / "overrides" / "character_names.json").read_text("utf-8"))
        self.assertEqual(saved_names["names"]["avg_npc_test_1"]["name"], "测试角色甲")
        self.assertEqual(saved_names["names"]["avg_npc_test_1"]["source"], "manual-calibrator")
        self.assertEqual(saved_names["names"]["avg_npc_test_1"]["confidence"], "high")

        code, unrev = _http_json(f"{self.base}/api/names?scope=unmapped&onlyUnreviewed=1")
        self.assertEqual(code, 200)
        self.assertEqual(unrev["total"], 0)

        # Tab 2: 保存多包实体与 4D 多组状态
        code, res = _http_json(
            f"{self.base}/api/states/override",
            method="POST",
            body={
                "mode": "entities",
                "entityId": "char_hero",
                "packs": [
                    {"packId": "avg_hero_1", "packRole": "story_default", "stateLabel": "常规"},
                    {"packId": "avg_hero_2", "packRole": "outfit_or_state", "stateLabel": "礼服"},
                ],
            },
        )
        self.assertEqual(code, 200)
        code, res = _http_json(
            f"{self.base}/api/states/override",
            method="POST",
            body={
                "mode": "groups",
                "packId": "avg_hero_1",
                "groups": [
                    {
                        "groupIndex": 0,
                        "outfit": "常规制服",
                        "prop": "无",
                        "pose": "正面站立",
                        "sceneUsage": "日常对话",
                        "shortLabel": "常规",
                    },
                    {
                        "groupIndex": 1,
                        "outfit": "披风制服",
                        "prop": "长剑",
                        "pose": "拔剑戒备",
                        "sceneUsage": "战斗对峙",
                        "shortLabel": "披风持剑",
                    },
                ],
            },
        )
        self.assertEqual(code, 200)
        st_doc = json.loads((self.root / "data" / "overrides" / "character_states.json").read_text("utf-8"))
        self.assertEqual(list(st_doc["groups"]["avg_hero_1|g1"].keys())[:5], ["outfit", "prop", "pose", "sceneUsage", "shortLabel"])

        # Tab 3: 表情纠偏并标 verified
        code, faces = _http_json(f"{self.base}/api/faces?batch=b_test&onlyWeak=1")
        self.assertEqual(code, 200)
        self.assertEqual(faces["total"], 1)

        code, res = _http_json(
            f"{self.base}/api/faces/override",
            method="POST",
            body={
                "id": "avg_hero_1|0|1$1",
                "coreEmotion": "微笑",
                "faceOccluded": False,
                "eyes": "open",
                "mouth": "smile",
                "nuanceTags": ["温和致意", "轻松从容"],
                "usageContexts": ["向同伴温和致意时"],
                "visualCue": "双眉舒展，嘴角轻扬。",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(res["entry"]["evidenceSource"], "human")
        self.assertEqual(res["entry"]["reviewStatus"], "verified")

        # Tab 4: 背景语义人工修正
        code, res = _http_json(
            f"{self.base}/api/media/override",
            method="POST",
            body={
                "domain": "bg",
                "id": "bg_test_room",
                "label": "罗德岛·测试大厅·白",
                "region": "罗德岛",
                "setting": "indoor",
                "timeOfDay": "day",
                "keywords": "罗德岛, 大厅, 室内",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(res["entry"]["indoor"], True)

        # Tab 4: 通用 NPC 浏览检索与人工覆写
        code, gnpc_list = _http_json(f"{self.base}/api/media?domain=generic_npc&onlyTagged=1&q=%E6%8A%A5%E7%AB%A5%E5%B8%BD")
        self.assertEqual(code, 200)
        self.assertEqual(gnpc_list["total"], 1)
        self.assertEqual(gnpc_list["items"][0]["id"], "avg_npc_gen_1")
        code, res = _http_json(
            f"{self.base}/api/media/override",
            method="POST",
            body={
                "domain": "generic_npc",
                "id": "avg_npc_gen_1",
                "region": "维多利亚",
                "role": "商贩工人",
                "gender": "male",
                "ageGroup": "adult",
                "visualBrief": "戴报童帽穿灰褐马甲提工具箱的维多利亚工人",
                "keywords": "工人, 报童帽, 技工",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(res["entry"]["role"], "商贩工人")

    def test_security_guards(self) -> None:
        # 路径穿越必须 404
        code, _ = _http_json(f"{self.base}/api/asset/raw/../../data/generated/character_catalog.json")
        self.assertEqual(code, 404)

        # 非 application/json 必须 415
        code, _ = _http_json(
            f"{self.base}/api/media/override",
            method="POST",
            body={"domain": "bg", "id": "bg_test_room", "label": "x"},
            content_type="text/plain",
        )
        self.assertEqual(code, 415)

        # 非法核心情绪必须 400
        code, _ = _http_json(
            f"{self.base}/api/faces/override",
            method="POST",
            body={
                "id": "avg_hero_1|0|1$1",
                "coreEmotion": "得意",
                "faceOccluded": False,
                "eyes": "open",
                "mouth": "smile",
                "nuanceTags": ["a", "b"],
                "usageContexts": ["日常问候时"],
                "visualCue": "嘴角上扬。",
            },
        )
        self.assertEqual(code, 400)

    def test_case_insensitive_t_prefix_and_url_encoded_fallback(self) -> None:
        # 1) 合成夹具：T_ 前缀 + 大写 + # 文件名本地 200；缺失包线上回退 URL 编码 # 并小写化
        char_dir = self.root / "reference" / "game_assets" / "4_visual_assets" / "characters" / "char_259_jessica_1"
        char_dir.mkdir(parents=True, exist_ok=True)
        (char_dir / "T_char_259_Jessica_1.png").write_bytes(b"\x89PNG\r\n\x1a\nJESS")
        (char_dir / "T_char_259_Jessica_1[alpha].png").write_bytes(b"\x89PNG\r\n\x1a\nALPH")

        silent_dir = self.root / "reference" / "game_assets" / "4_visual_assets" / "characters" / "char_108_silent_1"
        silent_dir.mkdir(parents=True, exist_ok=True)
        (silent_dir / "T_char_108_silent_1#1.png").write_bytes(b"\x89PNG\r\n\x1a\nSIL1")
        (silent_dir / "T_char_108_silent_1#1[alpha].png").write_bytes(b"\x89PNG\r\n\x1a\nSILA")

        jess_media = self.store._sprite_urls(
            "char_259_jessica_1",
            {
                "onlineBase": "https://torappu.prts.wiki/assets/avg/characters/char_259_jessica_1/",
                "sprites": [
                    {
                        "name": "char_259_Jessica_1",
                        "alpha": "char_259_Jessica_1[alpha]",
                        "groupIndex": 0,
                        "isBody": True,
                    }
                ],
            },
            0,
        )
        self.assertIsNotNone(jess_media["imageUrl"])
        self.assertTrue(jess_media["imageUrl"].startswith("/api/asset/char/"))
        self.assertNotIn("torappu.prts.wiki", jess_media["imageUrl"])
        self.assertIsNotNone(jess_media["alphaUrl"])
        with urlopen(f"{self.base}{jess_media['imageUrl']}", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            self.assertTrue(resp.read().startswith(b"\x89PNG"))
        with urlopen(f"{self.base}{jess_media['alphaUrl']}", timeout=5) as resp:
            self.assertEqual(resp.status, 200)

        silent_media = self.store._sprite_urls(
            "char_108_silent_1",
            {
                "onlineBase": "https://torappu.prts.wiki/assets/avg/characters/char_108_silent_1/",
                "sprites": [
                    {
                        "name": "char_108_silent_1#1",
                        "alpha": "char_108_silent_1#1[alpha]",
                        "groupIndex": 0,
                        "isBody": True,
                    }
                ],
            },
            0,
        )
        self.assertIn("%23", silent_media["imageUrl"])
        self.assertNotIn("#", silent_media["imageUrl"])
        self.assertTrue(silent_media["imageUrl"].startswith("/api/asset/char/"))
        with urlopen(f"{self.base}{silent_media['imageUrl']}", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            self.assertTrue(resp.read().startswith(b"\x89PNG"))

        # 线上回退：必须小写并把 # 编码为 %23、$ 编码为 %24
        online_only = self.store._sprite_urls(
            "char_999_remote_1",
            {
                "onlineBase": "https://torappu.prts.wiki/assets/avg/characters/char_999_remote_1/",
                "sprites": [
                    {
                        "name": "char_999_Remote_1#2$1",
                        "groupIndex": 0,
                        "isBody": True,
                    }
                ],
            },
            0,
        )
        self.assertEqual(
            online_only["imageUrl"],
            "https://torappu.prts.wiki/assets/avg/characters/char_999_remote_1/char_999_remote_1%232%241.png",
        )

    def test_real_repo_early_char_packs_resolve_locally(self) -> None:
        # 若本机存在完整解包素材库，实测 char_259_jessica_1 / char_108_silent_1 必须本地 200 返回
        chars_dir = REPO_ROOT / "reference" / "game_assets" / "4_visual_assets" / "characters"
        if not (chars_dir / "char_259_jessica_1").is_dir() or not (chars_dir / "char_108_silent_1").is_dir():
            self.skipTest("本地未解包早期 char_* 素材，跳过实库路由核验")
        real_server, real_store = cal_server.create_server(REPO_ROOT, port=0)
        real_port = real_server.server_address[1]
        t = threading.Thread(target=real_server.serve_forever, daemon=True)
        t.start()
        try:
            layouts = real_store._portrait_layouts().get("portraits", {})
            for pid in ("char_259_jessica_1", "char_108_silent_1", "char_1011_purgatory_1"):
                media = real_store._sprite_urls(pid, layouts.get(pid), 0)
                self.assertIsNotNone(media["imageUrl"], f"{pid} imageUrl 不应为空")
                self.assertTrue(
                    media["imageUrl"].startswith("/api/asset/char/"),
                    f"{pid} 不应回退线上：{media['imageUrl']}",
                )
                self.assertNotIn("#", media["imageUrl"], f"{pid} URL 未编码 #：{media['imageUrl']}")
                with urlopen(f"http://127.0.0.1:{real_port}{media['imageUrl']}", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertTrue(resp.read(8).startswith(b"\x89PNG"))
            gnpc_res = real_store.get_media(domain="generic_npc", only_tagged=True, limit=10)
            self.assertEqual(gnpc_res["total"], 520)
            self.assertEqual(gnpc_res["taggedTotal"], 520)
            sfx_res = real_store.get_media(domain="sfx", only_tagged=True, limit=10)
            self.assertEqual(sfx_res["total"], 1586)
            self.assertEqual(sfx_res["taggedTotal"], 1586)
            bgm_res = real_store.get_media(domain="bgm", only_tagged=True, limit=10)
            self.assertEqual(bgm_res["total"], 295)
            self.assertEqual(bgm_res["taggedTotal"], 295)
            bgm_guitar = real_store.get_media(domain="bgm", query="电吉他", limit=20)
            self.assertGreaterEqual(bgm_guitar["total"], 5)
            bgm_piano = real_store.get_media(domain="bgm", query="钢琴", limit=20)
            self.assertGreaterEqual(bgm_piano["total"], 10)
            bgm_sui = real_store.get_media(domain="bgm", query="suilaststrick", limit=5)
            self.assertEqual(bgm_sui["total"], 1)
            self.assertEqual(bgm_sui["items"][0]["semantic"]["intensity"], "mid")
            sfx_search = real_store.get_media(domain="sfx", query="惊雷", limit=10)
            self.assertGreaterEqual(sfx_search["total"], 1)
            self.assertTrue(any(it["id"] == "d_gen_thunders_amb" for it in sfx_search["items"]))
            # 验证本地 SFX 音频代理可试听返回 RIFF/WAV
            sample_local = next(
                (it for it in sfx_search["items"] if str(it.get("audioUrl") or "").startswith("/api/asset/raw/")),
                None,
            )
            self.assertIsNotNone(sample_local)
            assert sample_local is not None
            with urlopen(f"http://127.0.0.1:{real_port}{sample_local['audioUrl']}", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                self.assertTrue(resp.read().startswith(b"RIFF"))
            # 实库核验：阿丽娜 avg_npc_079_6 体态备注 + 像素候选 + 阿米娅炉芯终曲跨名合并
            alina_res = real_store.get_face_packs(scope="body_candidates", query="avg_npc_079", limit=5)
            self.assertEqual(alina_res["total"], 1)
            alina_pack = alina_res["items"][0]
            self.assertEqual(alina_pack["pack"], "avg_npc_079")
            alina_items = alina_pack["groups"][0]["items"]
            alina_6 = next((x for x in alina_items if x["id"] == "avg_npc_079|0|avg_npc_079_6"), None)
            self.assertIsNotNone(alina_6)
            assert alina_6 is not None
            self.assertEqual(alina_6["bodyCondition"], "injured")
            self.assertEqual(alina_6["bodyNote"], "焦黑血衣濒死")
            self.assertIsNotNone(alina_6["bodyDiff"])
            self.assertEqual(alina_6["bodyDiff"]["tier"], "high")

            # 实库核验：官方同步 story_titles.json 零硬编码错位（17章=相变临界、act20mini=十字路口、act15d0=孤岛风云）
            self.assertIn("孤岛风云", real_store._format_chapter_label("activities/level_act15d0_02_end"))
            self.assertNotIn("洪炉示岁", real_store._format_chapter_label("activities/level_act15d0_02_end"))
            self.assertIn("相变临界", real_store._format_chapter_label("obt/level_main_17-02_beg"))
            self.assertNotIn("残垣", real_store._format_chapter_label("obt/level_main_17-02_beg"))
            self.assertIn("十字路口", real_store._format_chapter_label("activities/level_act20mini_st05"))
            self.assertIn("干员密录", real_store._format_chapter_label("obt/story_tanya_1_1"))
            self.assertIn("洪炉示岁", real_store._format_chapter_label("activities/level_act6d5_st01"))
            self.assertIn("人们，我们", real_store._format_chapter_label("activities/level_act51side_01_beg"))

            # 实库核验：通用 NPC 多差分（如 avg_npc_092 5张差分）可直接进入 3. 表情逐格打标
            gnpc_faces = real_store.get_face_packs(scope="generic_multi", query="avg_npc_092", limit=5)
            self.assertEqual(gnpc_faces["total"], 1)
            self.assertEqual(len(gnpc_faces["items"][0]["groups"][0]["items"]), 5)

            # 实库核验：顶栏 SFX 分母等于本地+仅在线全集 1586，不再出现 1586/1338
            real_ov = real_store.get_overview()
            self.assertEqual(real_ov["counts"]["sfxTotal"], 1586)
            self.assertEqual(real_ov["counts"]["sfxTagged"], 1586)

            # 实库核验：/api/entities 按中文名检索阿米娅返回其名下包（含炉芯终曲）
            ents = real_store.get_entities(query="阿米娅", limit=10)
            amiya_ent = next((e for e in ents["items"] if e["entityId"] == "char_002_amiya"), None)
            self.assertIsNotNone(amiya_ent)
            assert amiya_ent is not None
            self.assertTrue(any(p["packId"] == "avg_npc_6666_1" for p in amiya_ent["packs"]))

            # 实库核验：早期整身包（煌 char_017_homura_3）BASE 自动前置为可点击补录项；现代拼脸包（凯尔希）不误注入底图
            blaze_res = real_store.get_face_packs(scope="all", query="char_017_homura_3", limit=5)
            self.assertEqual(blaze_res["total"], 1)
            blaze_g0 = blaze_res["items"][0]["groups"][0]
            self.assertTrue(blaze_g0["isWholeBodyGroup"])
            self.assertEqual(blaze_g0["items"][0]["id"], "char_017_homura_3|0|char_017_homura_3")
            self.assertTrue(blaze_g0["items"][0]["isWholeBodyBase"])
            self.assertTrue(blaze_g0["items"][0]["isOmittedBase"])
            self.assertTrue(str(blaze_g0["items"][0]["diffMedia"]["imageUrl"]).startswith("/api/asset/char/"))

            kalts_res = real_store.get_face_packs(scope="all", query="avg_003_kalts_1", limit=5)
            self.assertEqual(kalts_res["total"], 1)
            kalts_g0 = kalts_res["items"][0]["groups"][0]
            self.assertFalse(kalts_g0["isWholeBodyGroup"])
            self.assertFalse(any(it.get("isOmittedBase") for it in kalts_g0["items"]))

            amiya_states = real_store.get_states(mode="entities", query="char_002_amiya", limit=5)
            self.assertEqual(amiya_states["total"], 1)
            amiya_packs = {p["packId"]: p for p in amiya_states["items"][0]["packs"]}
            self.assertIn("avg_npc_6666_1", amiya_packs)
            self.assertIn("炉芯终曲", amiya_packs["avg_npc_6666_1"]["stateLabel"])
        finally:
            real_server.shutdown()
            real_server.server_close()

    def test_v2_face_packs_body_condition_and_media_v2_roundtrip(self) -> None:
        # 1) GET /api/face-packs 支持 body_candidates 筛选与整包结构
        code, fp = _http_json(f"{self.base}/api/face-packs?scope=body_candidates")
        self.assertEqual(code, 200)
        self.assertEqual(fp["total"], 1)
        self.assertEqual(fp["items"][0]["pack"], "avg_hero_1")
        it0 = fp["items"][0]["groups"][0]["items"][0]
        self.assertEqual(it0["bodyDiff"]["tier"], "high")

        # 2) POST /api/faces/override 仅写 bodyNote（省略 bodyCondition）也能独立生效（对齐主线 fad2f51）
        code, res_note_only = _http_json(
            f"{self.base}/api/faces/override",
            method="POST",
            body={
                "id": "avg_hero_1|0|1$1",
                "coreEmotion": "平静",
                "faceOccluded": False,
                "eyes": "open",
                "mouth": "closed",
                "nuanceTags": ["沉静持械", "戒备从容"],
                "usageContexts": ["背负武器箱备战时"],
                "visualCue": "双目平视，肩背大型武器箱。",
                "bodyCondition": "normal",
                "bodyNote": "背武器箱",
            },
        )
        self.assertEqual(code, 200)
        self.assertNotIn("bodyCondition", res_note_only["entry"])
        self.assertEqual(res_note_only["entry"]["bodyNote"], "背武器箱")

        # 再测试带精简分类 injured + bodyNote
        code, res = _http_json(
            f"{self.base}/api/faces/override",
            method="POST",
            body={
                "id": "avg_hero_1|0|1$1",
                "coreEmotion": "悲伤",
                "faceOccluded": False,
                "eyes": "closed",
                "mouth": "frown",
                "nuanceTags": ["濒死闭目", "焦黑血衣"],
                "usageContexts": ["重伤倒地濒死时"],
                "visualCue": "双目紧闭，全身焦黑血衣。",
                "bodyCondition": "injured",
                "bodyNote": "焦黑血衣濒死",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(res["entry"]["bodyCondition"], "injured")
        self.assertEqual(res["entry"]["bodyNote"], "焦黑血衣濒死")

        code, fp_tagged = _http_json(f"{self.base}/api/face-packs?scope=body_tagged")
        self.assertEqual(code, 200)
        self.assertEqual(fp_tagged["total"], 1)
        self.assertEqual(fp_tagged["items"][0]["groups"][0]["items"][0]["bodyNote"], "焦黑血衣濒死")

        # 非法 bodyCondition 必须 400
        code, _ = _http_json(
            f"{self.base}/api/faces/override",
            method="POST",
            body={
                "id": "avg_hero_1|0|1$1",
                "coreEmotion": "平静",
                "bodyCondition": "invalid_cond",
            },
        )
        self.assertEqual(code, 400)

        # 3) POST /api/faces/verify-group 整组确认
        code, vg = _http_json(
            f"{self.base}/api/faces/verify-group",
            method="POST",
            body={"ids": ["avg_hero_1|0|1$1"]},
        )
        self.assertEqual(code, 200)
        self.assertEqual(vg["verifiedCount"], 1)

        # 4) Tab 1 保存 mergeIntoEntity / packRole / stateLabel 不静默丢弃
        code, nres = _http_json(
            f"{self.base}/api/names/override",
            method="POST",
            body={
                "packId": "avg_npc_test_1",
                "decision": "named",
                "name": "英雄",
                "mergeIntoEntity": "char_hero",
                "packRole": "outfit_or_state",
                "stateLabel": "终曲形态",
            },
        )
        self.assertEqual(code, 200)
        ent_doc = json.loads((self.root / "data" / "overrides" / "character_entities.json").read_text("utf-8"))
        self.assertEqual(ent_doc["packOverrides"]["avg_npc_test_1"]["entityId"], "char_hero")
        st_doc = json.loads((self.root / "data" / "overrides" / "character_states.json").read_text("utf-8"))
        self.assertEqual(st_doc["packs"]["avg_npc_test_1"]["stateLabel"], "终曲形态")

        # 内存读取 char_hero 实体自动包含跨名归并来的 avg_npc_test_1
        code, states = _http_json(f"{self.base}/api/states?mode=entities&q=char_hero")
        self.assertEqual(code, 200)
        pack_ids = [p["packId"] for p in states["items"][0]["packs"]]
        self.assertIn("avg_npc_test_1", pack_ids)

        # 5) BGM / SFX 精确 schema 写回测试
        code, bres = _http_json(
            f"{self.base}/api/media/override",
            method="POST",
            body={
                "domain": "bgm",
                "id": "m_bat_test",
                "titleZh": "测试曲目",
                "activity": "主线第一章",
                "intensity": "mid",
                "moods": "紧张, 史诗",
                "scenes": "战前动员",
                "contrastUse": "反差回忆",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(bres["entry"]["titleZh"], "测试曲目")
        self.assertEqual(bres["entry"]["intensity"], "mid")

        code, sres = _http_json(
            f"{self.base}/api/media/override",
            method="POST",
            body={
                "domain": "sfx",
                "id": "d_gen_test_boom",
                "nameZh": "低沉闷雷",
                "category": "environment",
                "intensity": "intense",
                "isLoopable": True,
                "scenes": "暴雨前夕",
            },
        )
        self.assertEqual(code, 200)
        self.assertEqual(sres["entry"]["nameZh"], "低沉闷雷")
        self.assertEqual(sres["entry"]["isLoopable"], True)


if __name__ == "__main__":
    unittest.main()
