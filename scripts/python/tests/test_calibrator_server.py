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
        _write_json(self.root / "data" / "generated" / "bgm_catalog.json", {"schemaVersion": 1, "bgm": {}})
        _write_json(self.root / "data" / "generated" / "sfx_catalog.json", {"schemaVersion": 1, "sfx": {}})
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
        finally:
            real_server.shutdown()
            real_server.server_close()


if __name__ == "__main__":
    unittest.main()
