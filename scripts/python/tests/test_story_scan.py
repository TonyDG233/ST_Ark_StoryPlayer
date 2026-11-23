from __future__ import annotations

import json

from arkpipe.index_build import canonical_json
from arkpipe.story_scan import chapter_of


SAMPLE = "\n".join(
    [
        '[HEADER(key="t")]',
        '[Background(image="bg_room", fadetime=1)]',
        '[playMusic(intro="$m_loop_intro", key="$m_loop")]',
        '[name="Amiya"]你好世界朋友们',
        '[Character(name="Pack_A#1$2")]你好世界朋友们',
        '[Character(name="p2",name2="PACK_b#2$1")]别走啊朋友',
        '[BackgroundTween(image="bg_room", xTo=20)]',
        '[Decision(option1="ignored")]',
    ]
)


def _env_with_sample(env):
    env.story("activities/level_act14side_03_end.txt", SAMPLE)
    env.hubs({"Pack_A": ["1$2"], "PACK_b": ["2$1"]})
    env.mappings(
        variables={"m_loop": "Sound_Beta_2/Music/x/m_loop"},
        containers={
            "sound_beta_2/music/x/m_loop": {
                "bundle": "audio/sound_beta_2/music/x/m_loop.ab",
                "container_path": "dyn/audio/x/m_loop.ogg",
                "path_id": 42,
            }
        },
    )
    return env.stats()


def test_speaker_counts_and_case_fold(env):
    stats = _env_with_sample(env)
    assert stats["counts"]["speakers"] == {"total": 1, "unique": 1}
    assert stats["speakersTop"][0]["name"] == "Amiya"


def test_sprite_refs_include_name_and_name2(env):
    stats = _env_with_sample(env)
    sprite = stats["counts"]["spriteRefs"]
    assert sprite["total"] == 3
    assert sprite["uniquePacks"] == 3
    assert sprite["uniqueSprites"] == 2
    assert sprite["uniqueSpritesWithHub"] == 2
    assert stats["counts"]["name2Refs"] == 1


def test_bgm_resolution_and_backgrounds(env):
    stats = _env_with_sample(env)
    bgm = stats["counts"]["bgm"]
    assert bgm == {
        "total": 1,
        "unique": 1,
        "resolvedInVariables": 1,
        "resolvedInContainers": 1,
    }
    assert stats["bgmKeys"][0]["key"] == "m_loop"
    assert stats["counts"]["backgrounds"] == {"total": 2, "unique": 1}
    assert stats["backgroundIds"] == [{"id": "bg_room", "count": 2}]


def test_emotion_hints_keep_only_tokens_and_lengths(env):
    stats = _env_with_sample(env)
    hint = stats["emotionHints"]["pack_a#1$2"]
    assert hint["textSampleCount"] == 1
    assert hint["charCountTotal"] == len("你好世界朋友们")
    assert 0 < len(hint["topTokens"]) <= 3
    serialized = json.dumps(stats, ensure_ascii=False)
    assert "你好世界朋友们" not in serialized
    assert "别走啊朋友" not in serialized


def test_context_emotion_prior_uses_nearest_sprite(env):
    env.story(
        "activities/act1_01.txt",
        '[Character(name="Pack_A#1$2")]\n[name="甲"]后续对白在这里',
    )
    env.hubs({"Pack_A": ["1$2"]})
    env.mappings()
    stats = env.stats()
    assert stats["emotionHints"] == {}
    context = stats["emotionHintsContext"]["pack_a#1$2"]
    assert context["textSampleCount"] == 1
    assert context["charCountTotal"] == len("后续对白在这里")
    assert 0 < len(context["topTokens"]) <= 3
    assert "后续对白在这里" not in json.dumps(stats, ensure_ascii=False)


def test_empty_and_malformed_lines_do_not_raise(env):
    env.story("obt/0_malformed.txt", '[Character(name="x#1$1"\n][\n[Background(image=')
    stats = env.stats()
    assert stats["counts"]["stories"] == 1
    assert stats["counts"]["lines"] == 3
    assert stats["counts"]["backgrounds"]["total"] == 0


def test_empty_file_is_counted_without_error(env):
    env.story("obt/0_empty.txt", "")
    stats = env.stats()
    assert stats["counts"]["stories"] == 1
    assert stats["counts"]["speakers"]["total"] == 0
    assert stats["files"][0]["commands"] == 0


def test_chapter_extraction_rules():
    assert chapter_of("activities/level_act14side_03_end.txt") == "act14side"
    assert chapter_of("activities/act49side_11_a.txt") == "act49side"
    assert chapter_of("activities/act11d0_04.txt") == "act11d0"
    assert chapter_of("activities/act17d7_01a.txt") == "act17d7"
    assert chapter_of("obt/0_building_control.txt") == "0"
    assert chapter_of("info_briefs/main_11-17_b2.txt") == "main_11"
    assert chapter_of("activities/story_amgoat_2_1.txt") == "story_amgoat"


def test_chapter_cooccurrence_and_stable_order(env):
    env.story("activities/level_act14side_01_beg.txt", SAMPLE)
    env.story("activities/level_act14side_02_end.txt", SAMPLE)
    env.hubs({"Pack_A": ["1$2"], "PACK_b": ["2$1"]})
    env.mappings()
    stats = env.stats()
    chapters = stats["chapterCooccurrence"]
    assert chapters[0]["chapter"] == "act14side"
    assert chapters[0]["stories"] == 2
    assert chapters[0]["backgrounds"][0] == {"id": "bg_room", "count": 2}
    assert [item["chapter"] for item in chapters] == sorted(
        item["chapter"] for item in chapters
    )


def test_scan_output_is_independent_of_file_creation_order(tmp_path):
    from conftest import Env

    left = Env(tmp_path / "left")
    right = Env(tmp_path / "right")
    for env in (left, right):
        env.hubs({"Pack_A": ["1$2"]})
        env.mappings()
    left.story("activities/level_act14side_01_beg.txt", SAMPLE)
    left.story("activities/level_act14side_02_end.txt", SAMPLE)
    right.story("activities/level_act14side_02_end.txt", SAMPLE)
    right.story("activities/level_act14side_01_beg.txt", SAMPLE)
    assert canonical_json(left.stats()) == canonical_json(right.stats())
