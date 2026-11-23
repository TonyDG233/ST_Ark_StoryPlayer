from __future__ import annotations

import json

from arkpipe.index_build import canonical_json
from verify_index import verify

STORY = "\n".join(
    [
        '[Background(image="bg_room")]',
        '[playMusic(key="$m_loop")]',
        '[Character(name="Pack_A#1$2")]名字',
    ]
)


def _setup(env, overrides=None):
    env.story("activities/act49side_01_a.txt", STORY)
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
    stats = env.stats()
    stats_path = env.root / "story_stats.json"
    stats_path.write_bytes(canonical_json(stats))
    files = env.index(stats=stats, overrides_dir=overrides)
    index_dir = env.root / "index"
    index_dir.mkdir(parents=True, exist_ok=True)
    for name, payload in files.items():
        (index_dir / name).write_bytes(payload)
    return stats_path, index_dir


def _verify(env, stats_path, index_dir, overrides=None):
    return verify(
        index_dir,
        stats_path=stats_path,
        mappings_dir=env.mappings_dir,
        sprite_hubs=env._hubs,
        bg_manifest=None,
        results_dir=None,
        overrides_dir=overrides,
    )


def test_valid_index_passes(env):
    stats_path, index_dir = _setup(env)
    summary = _verify(env, stats_path, index_dir)
    assert summary["ok"] is True, summary["errors"]
    assert summary["recomputed"]["differing"] == []
    assert set(summary["files"]) >= {
        "characters.json",
        "backgrounds.json",
        "audio.json",
        "stories.json",
        "source-version.json",
    }


def test_missing_required_field_fails(env):
    stats_path, index_dir = _setup(env)
    path = index_dir / "characters.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    del document["characters"][0]["packs"]
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    summary = _verify(env, stats_path, index_dir)
    assert summary["ok"] is False
    assert any("契约校验失败" in error for error in summary["errors"])


def test_forbidden_text_field_fails(env):
    stats_path, index_dir = _setup(env)
    path = index_dir / "stories.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["stories"][0]["text"] = "正文不应该出现在索引里"
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    summary = _verify(env, stats_path, index_dir)
    assert summary["ok"] is False
    assert any("正文字段" in error for error in summary["errors"])


def test_absolute_path_fails(env):
    stats_path, index_dir = _setup(env)
    path = index_dir / "backgrounds.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["backgrounds"][0]["path"] = "C:\\leak\\bg.png"
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    summary = _verify(env, stats_path, index_dir)
    assert summary["ok"] is False
    assert any("绝对路径" in error for error in summary["errors"])


def test_override_priority_is_applied_and_detected(env):
    overrides = env.write_layer(
        "overrides",
        "backgrounds",
        [{"id": "bg_room", "path": "human/bg.png"}],
    )
    stats_path, index_dir = _setup(env, overrides=overrides)
    summary = _verify(env, stats_path, index_dir, overrides=overrides)
    assert summary["ok"] is True, summary["errors"]
    assert summary["overrideChecks"]["humanItems"]["backgrounds"] == 1
    document = json.loads((index_dir / "backgrounds.json").read_text(encoding="utf-8"))
    assert document["backgrounds"][0]["path"] == "human/bg.png"
    assert document["backgrounds"][0]["source"] == "human"


def test_tampering_breaks_recompute(env):
    stats_path, index_dir = _setup(env)
    path = index_dir / "audio.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["audio"][0]["container"] = "tampered.ab"
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    summary = _verify(env, stats_path, index_dir)
    assert summary["ok"] is False
    assert any("复算 SHA 不一致" in error for error in summary["errors"])
