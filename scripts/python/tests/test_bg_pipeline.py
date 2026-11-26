"""背景语义管线（story_titles / script_context 增强 / validate_background_results / aggregate_bg_batch）单测。

纯 Python 标准库 unittest，零第三方依赖（兼容 pytest）。
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS_PY = REPO_ROOT / "scripts" / "python"
if str(SCRIPTS_PY) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_PY))

from tagging.aggregate_bg_batch import aggregate_bg_batch  # noqa: E402
from tagging.script_context import ScriptContext  # noqa: E402
from tagging.story_titles import resolve_story_meta  # noqa: E402
from tagging.validate_background_results import validate_bg_batch, validate_bg_item  # noqa: E402


class BackgroundPipelineTest(unittest.TestCase):
    def test_story_titles_resolution(self) -> None:
        m1 = resolve_story_meta("activities/level_act18side_07_beg.txt")
        self.assertEqual(m1["storyTitle"], "尘影余音")
        self.assertEqual(m1["activityRegion"], "莱塔尼亚")
        self.assertIn("行动前", m1["stageTitle"])

        m2 = resolve_story_meta("obt/main/level_main_14-10_end.txt")
        self.assertEqual(m2["storyTitle"], "第十四章·慈悲灯塔")
        self.assertEqual(m2["activityRegion"], "维多利亚")

    def test_script_context_background_following_scene_lines_and_titles(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            story_file = root / "activities" / "level_act18side_01_beg.txt"
            story_file.parent.mkdir(parents=True)
            story_file.write_text(
                "\n".join(
                    [
                        '[Background(image="bg_ltroom", fadetime=1)]',
                        '[PlayMusic(key="$drift_loop")]',
                        '[Character(name="avg_npc_484_1")]',
                        '[name="格特鲁德"]今晚的维谢海姆音乐厅格外安静。',
                        "大厅穹顶的吊灯映照着大理石地面。",
                        '[name="黑键"]我只是来确认演出曲目。',
                        '[Background(image="bg_street", fadetime=1)]',
                        '[name="路人"]外面的雨下大了。',
                    ]
                ),
                encoding="utf-8",
            )
            brief_file = root / "info_briefs" / "level_act18side_01_beg.txt"
            brief_file.parent.mkdir(parents=True)
            brief_file.write_text("夕照区音乐会开幕前夜，黑键受邀赴约。\n", encoding="utf-8")

            ctx = ScriptContext(stories_root=root).background_context(
                "bg_ltroom",
                candidate_files=[story_file],
                char_names={"avg_npc_484_1": "格特鲁德"},
            )
            self.assertEqual(ctx["inferredRegions"], ["莱塔尼亚"])
            self.assertEqual(ctx["topStories"][0]["title"], "尘影余音")
            self.assertEqual(ctx["topCharacters"][0]["name"], "格特鲁德")
            ent = ctx["entries"][0]
            self.assertEqual(ent["storyTitle"], "尘影余音")
            self.assertEqual(ent["brief"], "夕照区音乐会开幕前夜，黑键受邀赴约。")
            # 遇到 bg_street 切换后提前截止，不混入“外面的雨下大了”
            self.assertEqual(len(ent["followingSceneLines"]), 3)
            self.assertFalse(any("雨下大了" in ln for ln in ent["followingSceneLines"]))

    def test_validate_and_aggregate_respects_human_override(self) -> None:
        self.assertTrue(
            validate_bg_item(
                {
                    "id": "bg_test",
                    "label": "莱塔尼亚·大厅·夜",
                    "region": "莱塔尼亚",
                    "setting": "indoor",
                    "indoor": False,  # 矛盾
                    "timeOfDay": "night",
                    "keywords": ["莱塔尼亚", "大厅", "室内"],
                    "confidence": 0.9,
                }
            )
        )

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp) / "bg_b_test"
            (base / "pages").mkdir(parents=True)
            (base / "results").mkdir(parents=True)
            (base / "pages" / "bg_p01.manifest.json").write_text(
                json.dumps({"pageKey": "bg_b_test|bg_p01", "expectedIds": ["bg_a", "bg_b"]}),
                encoding="utf-8",
            )
            (base / "results" / "bg_p01.json").write_text(
                json.dumps(
                    {
                        "pageKey": "bg_b_test|bg_p01",
                        "items": [
                            {
                                "id": "bg_a",
                                "label": "罗德岛·金属走廊·白",
                                "region": "罗德岛",
                                "setting": "indoor",
                                "indoor": True,
                                "timeOfDay": "day",
                                "keywords": ["罗德岛", "走廊", "舰船", "室内"],
                                "confidence": 0.91,
                            },
                            {
                                "id": "bg_b",
                                "label": "荒野·沙漠公路·白",
                                "region": "通用",
                                "setting": "outdoor",
                                "indoor": False,
                                "timeOfDay": "day",
                                "keywords": ["荒野", "沙漠", "公路", "室外"],
                                "confidence": 0.90,
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            val = validate_bg_batch(base)
            self.assertTrue(val["ok"])

            ov_path = Path(tmp) / "bg_semantics.override.json"
            ov_path.write_text(
                json.dumps(
                    {"items": {"bg_a": {"label": "罗德岛·主干道走廊·白", "reviewStatus": "verified"}}},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            out_path = Path(tmp) / "background_semantics.json"
            rep = aggregate_bg_batch(batch_dir=base, out_path=out_path, override_path=ov_path)
            self.assertTrue(rep["ok"])
            merged = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(merged["bg_a"]["label"], "罗德岛·主干道走廊·白")
            self.assertEqual(merged["bg_b"]["setting"], "outdoor")
            # 确保不含冗余 reviewStatus / confidence 污染主线 schema
            self.assertNotIn("confidence", merged["bg_b"])


if __name__ == "__main__":
    unittest.main()
