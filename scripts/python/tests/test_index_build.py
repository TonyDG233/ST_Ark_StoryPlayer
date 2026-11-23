from __future__ import annotations

import json

import pytest
from pydantic import ValidationError

STORY = '[Character(name="Pack_A#1$2")]文本'


def _env_with_story(env):
    env.story("activities/act49side_01_a.txt", STORY)
    env.story("obt/0_other.txt", '[playMusic(key="$m_loop")]')
    env.hubs({"Pack_A": ["1$2"]})
    env.mappings(
        variables={"m_loop": "Sound_Beta_2/Music/x/m_loop"},
        containers={
            "sound_beta_2/music/x/m_loop": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_loop.ogg",
                "path_id": 7,
            }
        },
    )
    return env.stats()


def _load(files: dict[str, bytes], name: str) -> dict:
    return json.loads(files[name].decode("utf-8"))


def test_three_layer_priority_auto_ai_human(env):
    stats = _env_with_story(env)
    ai = env.write_layer(
        "results",
        "characters",
        [
            {
                "id": "pack_a",
                "aliases": ["from-ai", "from-ai-2"],
                "packs": [{"packId": "ai/pack", "items": ["1$2"]}],
            }
        ],
    )
    human = env.write_layer(
        "overrides",
        "characters",
        [{"id": "pack_a", "aliases": ["from-human"]}],
    )
    files = env.index(stats=stats, results_dir=ai, overrides_dir=human)
    entry = _load(files, "characters.json")["characters"][0]
    assert entry["source"] == "human"
    assert entry["aliases"] == ["from-human"]
    assert entry["packs"][0]["packId"] == "ai/pack"


def test_deep_merge_objects_but_replace_arrays(env):
    stats = _env_with_story(env)
    ai = env.write_layer(
        "results",
        "characters",
        [{"id": "pack_a", "faces": {"1": {"b": 1, "e": 2}}, "aliases": ["a1", "a2"]}],
    )
    human = env.write_layer(
        "overrides",
        "characters",
        [{"id": "pack_a", "faces": {"1": {"b": 9}}, "aliases": ["h1"]}],
    )
    files = env.index(stats=stats, results_dir=ai, overrides_dir=human)
    entry = _load(files, "characters.json")["characters"][0]
    assert entry["faces"] == {"1": {"b": 9, "e": 2}}
    assert entry["aliases"] == ["h1"]


def test_provenance_recorded_in_source_and_sidecar(env):
    stats = _env_with_story(env)
    human = env.write_layer(
        "overrides",
        "stories",
        [{"id": "activities/act49side_01_a", "chapter": "human-chapter"}],
    )
    files = env.index(stats=stats, overrides_dir=human)
    provenance = _load(files, "provenance.json")["files"]
    assert provenance["stories"]["activities/act49side_01_a"] == "human"
    assert provenance["characters"]["pack_a"] == "auto"
    assert provenance["audio"]["m_loop"] == "auto"
    stories = _load(files, "stories.json")["stories"]
    story = next(item for item in stories if item["id"] == "activities/act49side_01_a")
    assert story["chapter"] == "human-chapter"


def test_build_is_idempotent_with_fixed_time(env):
    stats = _env_with_story(env)
    first = env.index(stats=stats, built_at="2026-01-02T03:04:05Z")
    second = env.index(stats=stats, built_at="2026-01-02T03:04:05Z")
    assert first == second
    third = env.index(stats=stats, built_at="2027-01-01T00:00:00Z")
    assert third["source-version.json"] != first["source-version.json"]
    assert third["characters.json"] == first["characters.json"]


def test_all_files_conform_to_strict_contract(env):
    stats = _env_with_story(env)
    files = env.index(stats=stats)
    for name in ("characters.json", "backgrounds.json", "audio.json", "stories.json"):
        document = _load(files, name)
        assert document["schemaVersion"] == 1
    assert _load(files, "characters.json")["characters"][0]["id"] == "pack_a"
    assert _load(files, "audio.json")["audio"][0]["key"] == "m_loop"
    assert _load(files, "audio.json")["audio"][0]["pathId"] == "7"
    assert _load(files, "backgrounds.json")["backgrounds"] == []
    assert _load(files, "stories.json")["stories"][0]["actors"] == ["pack_a"]


def test_unknown_fields_and_text_fields_are_rejected(env):
    stats = _env_with_story(env)
    extra = env.write_layer(
        "overrides", "backgrounds", [{"id": "bg", "path": "x.png", "foo": 1}]
    )
    with pytest.raises(ValidationError):
        env.index(stats=stats, overrides_dir=extra)
    with pytest.raises((ValidationError, ValueError)):
        env.write_layer("overrides2", "stories", [{"id": "s", "text": "正文"}])
        env.index(stats=stats, overrides_dir=env.root / "overrides2")


def test_size_and_forbidden_checks_keep_outputs_small(env):
    stats = _env_with_story(env)
    files = env.index(stats=stats)
    for name, payload in files.items():
        assert len(payload) < 5 * 1024 * 1024
        assert "文本" not in payload.decode("utf-8")
