"""剧本溯源提取器与 prompt 生成的合成测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import script_context

STORY = """[HEADER(key="title_test", is_skippable=true)]
[Background(image="bg_cher_1",screenadapt="coverall")]
[playMusic(intro="$bgm_test_intro", key="$bgm_test_loop", volume=0.4)]
7:10 A.M.  天气/晴
切尔诺伯格街道
[name="凯尔希"]  晚上没睡好。
[Character(name="char_003_kalts_1")]
[name="凯尔希"]  早上好，博士。
[name="凯尔希"]  今天的天气很好。
[Character(name="char_003_kalts_2")]
[name="凯尔希"]  我们出发吧。
[image(image="cg_test")]
[Character(name="avg_4046_ebnhlz_1#1$1")]
[name="黑键"]  我们出发吧。
[Character(name="avg_4046_ebnhlz_1#2$1", name2="avg_4046_ebnhlz_1#1$2", focus=2)]
[name="黑键"]  等等。
[Blocker(a=0.6, fadetime=0.1, block=true)]
[PlaySound(key="$b_char_rockexplo", volume=0.6)]
[CameraShake(duration=0.5, xstrength=3, ystrength=4, vibrato=30, randomness=90, block=true)]
"""


def _environment(tmp_path: Path) -> tuple[Path, Path]:
    stories = tmp_path / "stories"
    path = stories / "activities" / "level_act9_test.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(STORY, encoding="utf-8")

    layout = {
        "portraits": {
            "char_003_kalts_1": {
                "bodySprite": "char_003_kalts_1",
                "sprites": [
                    {"name": "char_003_kalts_1", "alias": "normal", "groupIndex": 0},
                    {"name": "char_003_kalts_2", "alias": "complex", "groupIndex": 0},
                ],
            },
            "avg_4046_ebnhlz_1": {
                "bodySprite": "avg_4046_ebnhlz_1$1",
                "sprites": [
                    {"name": "1$1", "alias": "", "groupIndex": 0},
                    {"name": "avg_4046_ebnhlz_1$1", "alias": "", "groupIndex": 0},
                    {"name": "1$2", "alias": "", "groupIndex": 1},
                    {"name": "avg_4046_ebnhlz_1$2", "alias": "", "groupIndex": 1},
                ],
            },
        }
    }
    layout_path = tmp_path / "layout.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    bgm_catalog = {
        "bgm": {
            "bgm_test": {
                "id": "bgm_test",
                "displayName": "测试曲",
                "bank": "sys.ON_ACTIVITY_LOADED.act9",
                "chapters": ["act9"],
            }
        }
    }
    (tmp_path / "bgm_catalog.json").write_text(
        json.dumps(bgm_catalog, ensure_ascii=False), encoding="utf-8"
    )
    return stories, layout_path


def _extractor(tmp_path: Path) -> script_context.ScriptContext:
    stories, layout_path = _environment(tmp_path)
    return script_context.ScriptContext(
        stories_root=stories,
        layout_path=layout_path,
        bgm_catalog_path=tmp_path / "bgm_catalog.json",
    )


def test_sprite_context_takes_stimulus_and_same_character_replies(tmp_path: Path) -> None:
    extractor = _extractor(tmp_path)
    context = extractor.sprite_context("char_003_kalts_1", "char_003_kalts_1")
    assert context["scriptHitCount"] == 1
    assert context["alias"] == "normal"
    assert context["chapters"] == ["act9"]
    entry = context["entries"][0]
    assert entry["stimulus"] == "晚上没睡好。"
    assert entry["replies"] == ["早上好，博士。", "今天的天气很好。"]
    assert entry["background"] == "bg_cher_1"
    assert entry["bgm"] == "bgm_test"

    diff = extractor.sprite_context("char_003_kalts_1", "char_003_kalts_2")
    assert diff["scriptHitCount"] == 1
    assert diff["entries"][0]["replies"] == ["我们出发吧。"]


def test_charslot_default_group_omitted_hash_and_slot_optional(tmp_path: Path) -> None:
    _stories, layout_path = _environment(tmp_path)
    slots_root = tmp_path / "slot_stories"
    path = slots_root / "activities" / "level_act9_slots.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(
            (
                '[charslot(slot="m",name="avg_4046_ebnhlz_1#1$1")]',
                '[charslot(slot="m",name="avg_4046_ebnhlz_1$1")]',
                '[charslot(name="avg_4046_ebnhlz_1#3$1")]',
                '[charslot(name="avg_4046_ebnhlz_1#3")]',
                '[charslot(name="avg_4046_ebnhlz_1")]',
                "[charslot]",
            )
        )
        + "\n",
        encoding="utf-8",
    )
    extractor = script_context.ScriptContext(
        stories_root=slots_root, layout_path=layout_path
    )

    base = extractor.sprite_context("avg_4046_ebnhlz_1", "avg_4046_ebnhlz_1$1")
    default_one = extractor.sprite_context("avg_4046_ebnhlz_1", "1$1")
    diff_three = extractor.sprite_context("avg_4046_ebnhlz_1", "3$1")

    # #1$1、$1（省略 #1）、裸 id（默认组）都应命中基体；#3 不命中基体。
    assert base["scriptHitCount"] == 3
    assert default_one["scriptHitCount"] == 3
    # #3$1 与省略 $k 的 #3（默认组 0）都应命中 3$1。
    assert diff_three["scriptHitCount"] == 2
    assert [entry["line"] for entry in default_one["entries"]] == [
        entry["line"] for entry in base["entries"]
    ]


def test_character_background_bgm_and_cg_context(tmp_path: Path) -> None:
    extractor = _extractor(tmp_path)

    character = extractor.character_context("avg_4046_ebnhlz_1")
    assert character["highFreqChapters"][0]["chapter"] == "act9"
    assert {item["groupIndex"] for item in character["groupHitCounts"]} == {0, 1}
    assert character["backgrounds"][0]["id"] == "bg_cher_1"

    background = extractor.background_context("bg_cher_1")
    clue_entry = background["entries"][0]
    assert any("7:10 A.M." in line for line in clue_entry["timeClues"])
    assert any("晴" in line for line in clue_entry["weatherClues"])
    assert any("切尔诺伯格" in line for line in clue_entry["placeClues"])
    assert clue_entry["bgm"] == "bgm_test"

    bgm = extractor.bgm_context("bgm_test")
    assert bgm["entries"][0]["background"] == "bg_cher_1"
    assert bgm["entries"][0]["atmosphere"]
    assert bgm["displayName"] == "测试曲"
    assert bgm["activity"] == "act9"
    assert bgm["officialChapters"] == ["act9"]
    assert bgm["chapters"][0] == {"chapter": "act9", "count": 1}

    cg = extractor.cg_context("cg_test")
    assert "avg_4046_ebnhlz_1" in cg["entries"][0]["presentCharacters"]
    assert cg["entries"][0]["sceneLines"]


def test_sfx_context_collects_companions_and_cooccurrence(tmp_path: Path) -> None:
    extractor = _extractor(tmp_path)
    sfx = extractor.sfx_context("b_char_rockexplo")
    assert sfx["key"] == "b_char_rockexplo"
    assert sfx["window"] == script_context.SFX_WINDOW
    entry = sfx["entries"][0]
    commands = {item["command"].lower() for item in entry["companions"]}
    assert {"camerashake", "blocker", "character"} <= commands
    assert entry["nearbyText"]
    names = {item["name"] for item in sfx["cooccurrence"]["commands"]}
    assert "camerashake" in names
    assert sfx["cooccurrence"]["characters"]


def _write_manifest(
    face_dir: Path, pack: str, group_index: int, sprites: list[tuple[str, str]]
) -> None:
    items = [
        {
            "id": f"{pack}|{group_index}|{sprite}",
            "role": "base" if index == 0 else "diff",
            "sprite": sprite,
            "diff": None if index == 0 else sprite,
            "alias": alias,
            "cellIndex": index + 1,
            "emotionPrior": [],
        }
        for index, (sprite, alias) in enumerate(sprites)
    ]
    payload = {
        "schemaVersion": 3,
        "pack": pack,
        "groupIndex": group_index,
        "groupId": f"{pack}:g{group_index}",
        "image": f"{pack}_g{group_index}.png",
        "crop": {"x": 0, "y": 0, "width": 100, "height": 100, "source": "faceRect"},
        "items": items,
        "singleSprite": False,
    }
    face_dir.mkdir(parents=True, exist_ok=True)
    (face_dir / f"{pack}_g{group_index}.manifest.json").write_text(
        json.dumps(payload, ensure_ascii=False), encoding="utf-8"
    )


def test_generate_prompts_writes_five_samples_and_three_prompts(tmp_path: Path) -> None:
    stories, layout_path = _environment(tmp_path)
    face_dir = tmp_path / "face"
    _write_manifest(face_dir, "char_003_kalts_1", 0, [("char_003_kalts_1", "normal")])
    _write_manifest(
        face_dir,
        "avg_4046_ebnhlz_1",
        0,
        [("avg_4046_ebnhlz_1$1", ""), ("1$1", "")],
    )
    _write_manifest(
        face_dir,
        "avg_4046_ebnhlz_1",
        1,
        [("avg_4046_ebnhlz_1$2", ""), ("1$2", "")],
    )
    prompts = tmp_path / "prompts"
    summary = script_context.generate_prompts(
        stories_root=stories,
        layout_path=layout_path,
        bgm_catalog_path=tmp_path / "bgm_catalog.json",
        face_dir=face_dir,
        prompts_dir=prompts,
    )

    assert set(summary["samples"]) == {
        "face",
        "character",
        "background",
        "bgm",
        "cg",
        "sfx",
    }
    for path in summary["samples"].values():
        assert Path(path).is_file()
        assert Path(path).parent == prompts
    assert len(summary["prompts"]) == 3
    manifest = json.loads((prompts / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["stateDimensions"] == list(script_context.STATE_DIMENSIONS)
    assert len(manifest["classes"]) == 6
    assert manifest["bgmPrompt"] == summary["bgmPrompt"]
    assert summary["bgmPrompt"] and Path(summary["bgmPrompt"]).is_file()
    bgm_prompt = Path(summary["bgmPrompt"]).read_text(encoding="utf-8")
    assert "测试曲" in bgm_prompt
    assert "act9" in bgm_prompt
    sfx_sample = Path(summary["samples"]["sfx"]).read_text(encoding="utf-8")
    assert "b_char_rockexplo" in sfx_sample
    assert "camerashake" in sfx_sample

    kalts_prompt = (prompts / "char_003_kalts_1_g0.prompt.md").read_text(encoding="utf-8")
    assert "微笑/开心/害羞/平静/沉思/疑惑/严肃/生气/惊讶/担忧/无奈/悲伤/痛苦" in kalts_prompt
    assert "REFERENCE ONLY - DO NOT LABEL" in kalts_prompt
    assert "只写 `items`" in kalts_prompt
    assert "晚上没睡好。" in kalts_prompt
    assert "nuance / usage 反例" in kalts_prompt
    assert "纯五官解剖" in kalts_prompt
    assert "常规对话" in kalts_prompt
    assert "面对沉重真相或棘手妥协时" in kalts_prompt
    assert (prompts / "avg_4046_ebnhlz_1_g0.prompt.md").is_file()
    assert (prompts / "avg_4046_ebnhlz_1_g1.prompt.md").is_file()
