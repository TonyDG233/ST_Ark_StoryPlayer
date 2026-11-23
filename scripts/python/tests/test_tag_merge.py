"""AI / human 情绪批标合并：index→sprite 映射、逐键覆盖、幂等与契约校验。"""

from __future__ import annotations

import json

import pytest
from pydantic import ValidationError

from arkpipe.index_build import EmotionTag, canonical_json, deep_merge, emotion_tags_layer
from arkpipe.tagging import EMOTIONS as TAGGING_EMOTIONS
from verify_index import verify

STORY = '[Character(name="Pack_A#1$1")]文本'


def _env(env):
    env.story("activities/act49side_01_a.txt", STORY)
    env.hubs({"Pack_A": ["1$1", "2$1"]})
    env.mappings()
    return env.stats()


def _env3(env):
    env.story("activities/act49side_01_a.txt", STORY)
    env.hubs({"Pack_A": ["1$1", "2$1", "3$1"]})
    env.mappings()
    return env.stats()


def _load(files: dict[str, bytes], name: str) -> dict:
    return json.loads(files[name].decode("utf-8"))


def _entry(files: dict[str, bytes], identity: str = "pack_a") -> dict:
    for entry in _load(files, "characters.json")["characters"]:
        if entry["id"] == identity:
            return entry
    raise AssertionError(f"characters.json 缺少 {identity}")


def _tags(*cells: dict) -> list[dict]:
    return list(cells)


def test_emotion_constants_match_tagging():
    from arkpipe.index_build import EMOTIONS

    assert EMOTIONS == TAGGING_EMOTIONS


def test_results_map_index_to_sprite(env):
    stats = _env(env)
    env.write_batch("Pack_A", ["1$1", "2$1"])
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags(
            {"index": 1, "emotion": "开心", "confidence": 0.8, "notes": ""},
            {"index": 2, "emotion": "生气", "confidence": 0.3, "notes": "眉压低"},
        ),
    )
    files = env.index(stats=stats, results_dir=results)
    tags = _entry(files)["emotionTags"]
    assert tags == {
        "1$1": {"emotion": "开心", "confidence": 0.8, "source": "ai"},
        "2$1": {"emotion": "生气", "confidence": 0.3, "source": "ai"},
    }
    assert _entry(files)["source"] == "ai"


def test_missing_manifest_skips_and_counts(env):
    stats = _env(env)
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags({"index": 1, "emotion": "平静"}, {"index": 2, "emotion": "微笑"}),
    )
    files = env.index(stats=stats, results_dir=results, batches_dir=None)
    assert "emotionTags" not in _entry(files)
    provenance = _load(files, "provenance.json")
    assert provenance["tagMerge"]["ai"]["skippedUnmapped"] == 2
    assert provenance["fields"]["characters"]["emotionTags"]["total"] == 0


def _baseline_packs() -> list[dict]:
    return [
        {"packId": "characters/pack_a", "items": ["1$1", "2$1", "3$1"]},
        {"packId": "characters/pack_a_alt", "items": ["1$2", "2$2"]},
        {"packId": "characters/pack_a_skin", "items": ["1$3"]},
    ]


def test_deep_merge_keeps_base_arrays_when_patch_omits_key():
    base = {"id": "pack_a", "packs": _baseline_packs()}
    patch = {"id": "pack_a", "emotionTags": {"1$1": {"emotion": "开心", "source": "ai"}}}
    merged = deep_merge(base, patch)
    assert merged["packs"] == _baseline_packs()
    assert merged["emotionTags"] == {
        "1$1": {"emotion": "开心", "source": "ai"}
    }


def test_deep_merge_empty_array_never_overwrites_non_empty():
    base = {"id": "pack_a", "packs": _baseline_packs(), "aliases": ["旧名"]}
    merged = deep_merge(base, {"packs": [], "aliases": []})
    assert merged["packs"] == _baseline_packs()
    assert merged["aliases"] == ["旧名"]
    replaced = deep_merge(base, {"aliases": ["新名"]})
    assert replaced["aliases"] == ["新名"]


def test_emotion_tags_layer_emits_only_id_and_tags():
    layer = emotion_tags_layer(
        {"Pack_A": {"1$1": {"emotion": "微笑", "source": "ai"}}}, "ai"
    )
    assert layer.items["characters"] == {
        "pack_a": {
            "id": "pack_a",
            "emotionTags": {"1$1": {"emotion": "微笑", "source": "ai"}},
        }
    }


def test_ai_layer_does_not_clear_baseline_packs(env):
    stats = _env3(env)
    env.write_batch("Pack_A", ["1$1", "2$1", "3$1"])
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags({"index": 1, "emotion": "开心", "confidence": 0.7}),
    )
    baseline = _entry(env.index(stats=stats), "pack_a")["packs"]
    files = env.index(stats=stats, results_dir=results)
    entry = _entry(files)
    assert entry["packs"] == baseline
    assert len(entry["packs"]) == 1
    assert len(entry["packs"][0]["items"]) == 3
    assert entry["emotionTags"]["1$1"]["emotion"] == "开心"
    assert entry["source"] == "ai"


def test_human_layer_does_not_clear_baseline_packs(env):
    stats = _env3(env)
    env.write_batch("Pack_A", ["1$1", "2$1", "3$1"])
    results = env.write_tags(
        "results", "Pack_A", _tags({"index": 1, "emotion": "开心"})
    )
    overrides = env.write_tags(
        "overrides", "Pack_A", _tags({"index": 2, "emotion": "生气"}), shell=True
    )
    baseline = _entry(env.index(stats=stats), "pack_a")["packs"]
    files = env.index(stats=stats, results_dir=results, overrides_dir=overrides)
    entry = _entry(files)
    assert entry["packs"] == baseline
    assert len(entry["packs"][0]["items"]) == 3
    assert entry["emotionTags"]["1$1"]["source"] == "ai"
    assert entry["emotionTags"]["2$1"]["source"] == "human"


def test_orphan_tagged_pack_keeps_contract_valid(env):
    stats = _env(env)
    env.write_batch("Ghost_Pack", ["9$9"])
    results = env.write_tags(
        "results", "Ghost_Pack", _tags({"index": 1, "emotion": "惊讶"})
    )
    files = env.index(stats=stats, results_dir=results)
    entry = _entry(files, "ghost_pack")
    assert entry["packs"] == []
    assert entry["emotionTags"]["9$9"]["emotion"] == "惊讶"


def test_human_override_wins_per_sprite_only(env):
    stats = _env(env)
    env.write_batch("Pack_A", ["1$1", "2$1"])
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags(
            {"index": 1, "emotion": "开心", "confidence": 0.8},
            {"index": 2, "emotion": "平静", "confidence": 0.4},
        ),
    )
    overrides = env.write_tags(
        "overrides",
        "Pack_A",
        _tags({"index": 1, "emotion": "生气", "confidence": 0.95}),
        shell=True,
    )
    files = env.index(stats=stats, results_dir=results, overrides_dir=overrides)
    tags = _entry(files)["emotionTags"]
    assert tags["1$1"] == {"emotion": "生气", "confidence": 0.95, "source": "human"}
    assert tags["2$1"] == {"emotion": "平静", "confidence": 0.4, "source": "ai"}
    fields = _load(files, "provenance.json")["fields"]["characters"]["emotionTags"]
    assert fields["ai"] == 1
    assert fields["human"] == 1
    assert fields["total"] == 2


def test_duplicate_sprite_falls_back_to_index_key(env):
    stats = _env(env)
    env.write_batch("Pack_A", ["1$1", "1$1", ""])
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags(
            {"index": 1, "emotion": "平静"},
            {"index": 2, "emotion": "微笑"},
            {"index": 3, "emotion": "担忧"},
        ),
    )
    files = env.index(stats=stats, results_dir=results)
    assert set(_entry(files)["emotionTags"]) == {"#1", "#2", "#3"}
    report = _load(files, "provenance.json")["tagMerge"]["ai"]
    assert report["fallbackKeys"] == 3


def test_tag_merge_is_idempotent(env):
    stats = _env(env)
    env.write_batch("Pack_A", ["2$1", "1$1"])
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags({"index": 1, "emotion": "沉思"}, {"index": 2, "emotion": "严肃"}),
    )
    first = env.index(stats=stats, results_dir=results, built_at="2026-01-02T03:04:05Z")
    second = env.index(stats=stats, results_dir=results, built_at="2026-01-02T03:04:05Z")
    assert first == second
    assert _entry(first)["emotionTags"]["2$1"]["emotion"] == "沉思"


def test_contract_rejects_invalid_emotion_and_confidence():
    with pytest.raises(ValidationError):
        EmotionTag.model_validate({"emotion": "暴怒"})
    with pytest.raises(ValidationError):
        EmotionTag.model_validate({"emotion": "平静", "confidence": 2})
    with pytest.raises(ValidationError):
        EmotionTag.model_validate({"emotion": "平静", "notes": "多余字段"})


def test_verify_reports_and_enforces_emotion_tags(env):
    stats = _env(env)
    env.write_batch("Pack_A", ["1$1", "2$1"])
    results = env.write_tags(
        "results",
        "Pack_A",
        _tags({"index": 1, "emotion": "开心"}, {"index": 2, "emotion": "微笑"}),
    )
    stats_path = env.root / "story_stats.json"
    stats_path.write_bytes(canonical_json(stats))
    files = env.index(stats=stats, results_dir=results)
    index_dir = env.root / "index"
    index_dir.mkdir(parents=True, exist_ok=True)
    for name, payload in files.items():
        (index_dir / name).write_bytes(payload)

    summary = verify(
        index_dir,
        stats_path=stats_path,
        mappings_dir=env.mappings_dir,
        sprite_hubs=env._hubs,
        bg_manifest=None,
        results_dir=results,
        overrides_dir=None,
        batches_dir=env.root / "batches",
        expect_tags=True,
    )
    assert summary["ok"] is True, summary["errors"]
    assert summary["emotionTags"]["total"] == 2
    assert summary["emotionTags"]["ai"] == 2

    path = index_dir / "characters.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["characters"][0]["emotionTags"]["1$1"]["emotion"] = "暴怒"
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    broken = verify(
        index_dir,
        stats_path=stats_path,
        mappings_dir=env.mappings_dir,
        sprite_hubs=env._hubs,
        bg_manifest=None,
        results_dir=results,
        overrides_dir=None,
        batches_dir=env.root / "batches",
        expect_tags=True,
    )
    assert broken["ok"] is False
    assert any("emotion 非法值" in error for error in broken["errors"])


def test_verify_checks_human_tag_override(env):
    stats = _env(env)
    env.write_batch("Pack_A", ["1$1", "2$1"])
    results = env.write_tags(
        "results", "Pack_A", _tags({"index": 1, "emotion": "开心"})
    )
    overrides = env.write_tags(
        "overrides", "Pack_A", _tags({"index": 1, "emotion": "生气"}), shell=True
    )
    stats_path = env.root / "story_stats.json"
    stats_path.write_bytes(canonical_json(stats))
    files = env.index(stats=stats, results_dir=results, overrides_dir=overrides)
    index_dir = env.root / "index"
    index_dir.mkdir(parents=True, exist_ok=True)
    for name, payload in files.items():
        (index_dir / name).write_bytes(payload)
    summary = verify(
        index_dir,
        stats_path=stats_path,
        mappings_dir=env.mappings_dir,
        sprite_hubs=env._hubs,
        bg_manifest=None,
        results_dir=results,
        overrides_dir=overrides,
        batches_dir=env.root / "batches",
    )
    assert summary["ok"] is True, summary["errors"]
    assert summary["overrideChecks"]["humanEmotionTags"] == 1
    assert summary["emotionTags"]["human"] == 1
