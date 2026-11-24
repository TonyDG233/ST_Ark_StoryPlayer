"""``build_audio_catalog`` 的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json
import wave

import pytest

from build_audio_catalog import (
    AUDIO_DATA_URL,
    PRTS_SOURCE,
    audio_kind_for_file,
    build_catalog,
    build_online_check,
    fetch_audio_meta,
    fetch_prts_version,
    music_base,
    music_role,
    parse_audio_meta,
    parse_prts_version,
    select_check_entries,
    serialize_kind_catalog,
    split_catalog,
    validate_catalog,
    validate_kind_catalog,
    write_kind_catalogs,
    write_online_check,
)


def _write_wav(path: Path, seconds: float, *, rate: int = 8000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _fixture(tmp_path: Path) -> Path:
    assets = tmp_path / "game_assets"

    audio = assets / "5_audio" / "avg_sfx" / "avg_se_0"
    _write_wav(audio / "d_avg_step.wav", 0.2)
    _write_wav(audio / "fireworks.wav", 0.15)

    demo = assets / "0_demo_player" / "demo" / "assets" / "audio"
    _write_wav(demo / "drift_intro.wav", 0.1)
    _write_wav(demo / "drift_loop.wav", 0.3)

    _write_json(
        assets / "2_mappings" / "audio_container_index.json",
        {
            "sound_beta_2/music/x/m_avg_drift_intro": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_drift_intro.ogg",
                "path_id": 111,
            },
            "sound_beta_2/music/x/m_avg_drift_loop": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_drift_loop.ogg",
                "path_id": 222,
            },
            "sound_beta_2/avg/d_avg_step": {
                "bundle": "audio/sound_beta_2/avg_se_0.ab",
                "container_path": "dyn/audio/sound_beta_2/avg/d_avg_step.wav",
                "path_id": 333,
            },
        },
    )
    _write_json(
        assets / "2_mappings" / "story_variables.json",
        {
            "drift_intro": "Sound_Beta_2/Music/x/m_avg_drift_intro",
            "drift_loop": "Sound_Beta_2/Music/x/m_avg_drift_loop",
            "d_avg_step": "Sound_Beta_2/Avg/d_avg_step",
        },
    )
    _write_json(assets / "3_ui_and_specs" / "avg_materials.json", [{"m_Name": "a"}])

    story = assets / "1_stories" / "act1_st01.txt"
    story.parent.mkdir(parents=True, exist_ok=True)
    story.write_text(
        '[playMusic(intro="$drift_intro", key="$drift_loop")]\n'
        '[PlaySound(key="$d_avg_step")]\n'
        '[PlaySound(key="$ghost_sfx")]\n'
        '[playMusic(intro="$ghost_intro", key="$ghost_loop")]\n'
        "[stopmusic]\n"
        '[StopSound(channel="bgs")]\n'
        "[stopsound]\n",
        encoding="utf-8",
    )
    return assets


def test_bgm_intro_loop_pair_is_merged(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))

    entry = catalog["audio"]["drift"]
    assert entry["kind"] == "bgm"
    assert entry["intro"] == "drift_intro"
    assert entry["loop"] == "drift_loop"
    assert entry["path"] == "0_demo_player/demo/assets/audio/drift_loop.wav"
    assert entry["durationMs"] == 300
    assert entry["durationSource"] == "wave"
    assert entry["container"] == "audio/x.ab"
    assert entry["pathId"] == "222"
    assert entry["frequency"] == {"key": 0, "intro": 1, "loop": 1}
    assert entry["chapters"] == ["act1"]

    variants = entry["variants"]
    assert [variant["role"] for variant in variants] == ["intro", "loop"]
    assert [variant["durationMs"] for variant in variants] == [100, 300]
    assert variants[0]["pathId"] == "111"
    assert variants[1]["pathId"] == "222"


def test_sfx_duration_and_usage(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))

    entry = catalog["audio"]["d_avg_step"]
    assert entry["kind"] == "sfx"
    assert entry["path"] == "5_audio/avg_sfx/avg_se_0/d_avg_step.wav"
    assert entry["durationMs"] == 200
    assert entry["durationSource"] == "wave"
    assert entry["container"] == "audio/sound_beta_2/avg_se_0.ab"
    assert entry["pathId"] == "333"
    assert entry["frequency"] == {"key": 1, "intro": 0, "loop": 0}
    assert entry["chapters"] == ["act1"]
    assert entry["variants"][0]["role"] == "single"
    assert "storyKeys" not in entry

    unreferenced = catalog["audio"]["fireworks"]
    assert unreferenced["kind"] == "sfx"
    assert unreferenced["frequency"] == {"key": 0, "intro": 0, "loop": 0}
    assert unreferenced["chapters"] == []
    assert unreferenced["online"] is None
    assert unreferenced["availability"] == "local"
    assert unreferenced["reason"]


def test_missing_entries_have_no_path(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))

    missing = {item["id"]: item for item in catalog["missing"]}
    assert set(missing) == {"ghost", "ghost_sfx"}
    assert missing["ghost"]["kind"] == "bgm"
    assert missing["ghost"]["frequency"] == 1
    assert missing["ghost_sfx"]["kind"] == "sfx"
    assert missing["ghost_sfx"]["frequency"] == 1
    for item in catalog["missing"]:
        assert "path" not in item
        assert "variants" not in item
        assert set(item) <= {
            "id",
            "kind",
            "frequency",
            "container",
            "pathId",
            "online",
            "availability",
            "reason",
            "bank",
            "bankVerified",
            "displayName",
        }
    assert missing["ghost"]["container"] is None
    assert missing["ghost"]["pathId"] is None
    assert missing["ghost"]["online"] is None
    assert missing["ghost"]["availability"] == "unavailable"
    assert missing["ghost"]["reason"]
    for entry in catalog["audio"].values():
        assert "container" in entry and "pathId" in entry


def test_source_version_counts(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    source = catalog["sourceVersion"]

    assert source["audioFileCount"] == 4
    assert source["audioBytes"] > 0
    assert source["storyFileCount"] == 1
    assert source["containerIndexEntries"] == 3
    assert source["avgMaterialsEntries"] == 1
    assert source["commands"] == {
        "playMusic": 2,
        "stopMusic": 1,
        "playSound": 2,
        "stopSound": 2,
    }


def test_non_wav_duration_is_unavailable(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    ogg = assets / "5_audio" / "avg_sfx" / "avg_se_0" / "d_avg_mystery.ogg"
    ogg.write_bytes(b"OggS" + b"\x00" * 32)

    catalog = build_catalog(assets)
    entry = catalog["audio"]["d_avg_mystery"]
    assert entry["durationMs"] is None
    assert entry["durationSource"] == "unavailable"


def test_duplicate_stem_prefers_pack_copy(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    _write_wav(assets / "0_demo_player" / "demo" / "assets" / "audio" / "fireworks.wav", 0.4)

    catalog = build_catalog(assets)
    entry = catalog["audio"]["fireworks"]
    assert entry["path"] == "5_audio/avg_sfx/avg_se_0/fireworks.wav"
    assert entry["durationMs"] == 150
    assert catalog["sourceVersion"]["duplicateStemCount"] == 1


def test_stable_ordering(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    keys = list(catalog["audio"])
    assert keys == sorted(keys)
    missing = catalog["missing"]
    assert missing == sorted(missing, key=lambda item: (item["kind"], item["id"]))
    for entry in catalog["audio"].values():
        assert entry["chapters"] == sorted(entry["chapters"])


def test_dead_link_is_rejected(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["audio"]["drift"]["path"] = "0_demo_player/nope.wav"
    with pytest.raises(ValueError, match="死链"):
        validate_catalog(catalog, assets)


def test_missing_entry_must_not_have_path(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["missing"] = [
        {"id": "ghost", "kind": "bgm", "frequency": 1, "path": "5_audio/x.wav"}
    ]
    with pytest.raises(ValueError, match="missing"):
        validate_catalog(catalog, assets)


def test_split_keeps_bgm_online_only_and_sfx_missing(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    bgm, sfx = split_catalog(build_catalog(assets))

    assert set(bgm["bgm"]) == {"drift", "ghost"}
    assert bgm["bgm"]["ghost"]["kind"] == "bgm"
    assert "missing" not in bgm

    assert set(sfx["sfx"]) == {"d_avg_step", "fireworks"}
    assert [item["id"] for item in sfx["missing"]] == ["ghost_sfx"]
    assert sfx["missing"][0]["kind"] == "sfx"

    validate_kind_catalog(bgm, "bgm", assets)
    validate_kind_catalog(sfx, "sfx", assets)


def test_split_rejects_kind_mismatch(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    bgm, _sfx = split_catalog(build_catalog(assets))
    bgm["bgm"]["drift"]["kind"] = "sfx"
    with pytest.raises(ValueError, match="kind"):
        validate_kind_catalog(bgm, "bgm", assets)


def test_write_kind_catalogs_is_idempotent_and_relative(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    bgm_out = tmp_path / "generated" / "bgm_catalog.json"
    sfx_out = tmp_path / "generated" / "sfx_catalog.json"

    write_kind_catalogs(
        assets_root=assets, bgm_out=bgm_out, sfx_out=sfx_out
    )
    first = bgm_out.read_bytes() + sfx_out.read_bytes()
    write_kind_catalogs(
        assets_root=assets, bgm_out=bgm_out, sfx_out=sfx_out
    )
    second = bgm_out.read_bytes() + sfx_out.read_bytes()

    assert first == second
    assert b"generatedAt" not in first
    assert str(tmp_path).replace("\\", "/").encode() not in first
    bgm, sfx = split_catalog(build_catalog(assets))
    assert bgm_out.read_bytes() == serialize_kind_catalog(bgm)
    assert sfx_out.read_bytes() == serialize_kind_catalog(sfx)


def test_id_and_kind_helpers() -> None:
    assert music_base("$drift_loop") == "drift"
    assert music_base("Mist_Intro") == "mist"
    assert music_base("m_dia_street") == "m_dia_street"
    assert music_role("$drift_intro") == "intro"
    assert music_role("$drift_loop") == "loop"
    assert music_role("$m_dia_street") == "single"
    assert audio_kind_for_file("d_avg_ekg_loop") == "sfx"
    assert audio_kind_for_file("calamity_intro") == "bgm"
    assert audio_kind_for_file("rungeneral") == "sfx"


def test_bgm_online_urls_from_variables(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))

    entry = catalog["audio"]["drift"]
    assert entry["availability"] == "local+online"
    assert entry["online"] == {
        "intro": "https://torappu.prts.wiki/assets/audio/music/x/m_avg_drift_intro.mp3",
        "loop": "https://torappu.prts.wiki/assets/audio/music/x/m_avg_drift_loop.mp3",
    }


def test_sfx_online_url_from_path_id(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))

    entry = catalog["audio"]["d_avg_step"]
    assert entry["availability"] == "local+online"
    assert entry["online"] == {
        "single": "https://torappu.prts.wiki/assets/audio/avg/d_avg_step.mp3"
    }


def test_missing_bgm_gets_online_only(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    _write_json(
        assets / "2_mappings" / "story_variables.json",
        {
            "drift_intro": "Sound_Beta_2/Music/x/m_avg_drift_intro",
            "drift_loop": "Sound_Beta_2/Music/x/m_avg_drift_loop",
            "d_avg_step": "Sound_Beta_2/Avg/d_avg_step",
            "ghost_intro": "Sound_Beta_2/Music/x/m_avg_ghost_intro",
            "ghost_loop": "Sound_Beta_2/Music/x/m_avg_ghost_loop",
        },
    )
    _write_json(
        assets / "2_mappings" / "audio_container_index.json",
        {
            "sound_beta_2/music/x/m_avg_drift_intro": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_drift_intro.ogg",
                "path_id": 111,
            },
            "sound_beta_2/music/x/m_avg_drift_loop": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_drift_loop.ogg",
                "path_id": 222,
            },
            "sound_beta_2/avg/d_avg_step": {
                "bundle": "audio/sound_beta_2/avg_se_0.ab",
                "container_path": "dyn/audio/sound_beta_2/avg/d_avg_step.wav",
                "path_id": 333,
            },
            "sound_beta_2/music/x/m_avg_ghost_intro": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_ghost_intro.ogg",
                "path_id": 444,
            },
            "sound_beta_2/music/x/m_avg_ghost_loop": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_ghost_loop.ogg",
                "path_id": 555,
            },
        },
    )

    catalog = build_catalog(assets)
    ghost = {item["id"]: item for item in catalog["missing"]}["ghost"]
    assert ghost["availability"] == "online-only"
    assert ghost["online"] == {
        "intro": "https://torappu.prts.wiki/assets/audio/music/x/m_avg_ghost_intro.mp3",
        "loop": "https://torappu.prts.wiki/assets/audio/music/x/m_avg_ghost_loop.mp3",
    }
    assert "reason" not in ghost


def test_sfx_missing_gets_online_only_from_path_id(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    _write_json(
        assets / "2_mappings" / "story_variables.json",
        {
            "drift_intro": "Sound_Beta_2/Music/x/m_avg_drift_intro",
            "drift_loop": "Sound_Beta_2/Music/x/m_avg_drift_loop",
            "d_avg_step": "Sound_Beta_2/Avg/d_avg_step",
            "ghost_sfx": "Sound_Beta_2/Ambience/a_bat/a_bat_ghost",
        },
    )
    _write_json(
        assets / "2_mappings" / "audio_container_index.json",
        {
            "sound_beta_2/music/x/m_avg_drift_intro": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_drift_intro.ogg",
                "path_id": 111,
            },
            "sound_beta_2/music/x/m_avg_drift_loop": {
                "bundle": "audio/x.ab",
                "container_path": "dyn/audio/x/m_avg_drift_loop.ogg",
                "path_id": 222,
            },
            "sound_beta_2/avg/d_avg_step": {
                "bundle": "audio/sound_beta_2/avg_se_0.ab",
                "container_path": "dyn/audio/sound_beta_2/avg/d_avg_step.wav",
                "path_id": 333,
            },
            "sound_beta_2/ambience/a_bat/a_bat_ghost": {
                "bundle": "audio/sound_beta_2/ambience.ab",
                "container_path": "dyn/audio/sound_beta_2/ambience/a_bat/a_bat_ghost.wav",
                "path_id": 666,
            },
        },
    )

    catalog = build_catalog(assets)
    ghost = {item["id"]: item for item in catalog["missing"]}["ghost_sfx"]
    assert ghost["availability"] == "online-only"
    assert ghost["online"] == {
        "single": "https://torappu.prts.wiki/assets/audio/ambience/a_bat/a_bat_ghost.mp3"
    }


def test_bank_metadata_sets_display_name(tmp_path: Path) -> None:
    meta = parse_audio_meta(
        {
            "bgmBanks": [
                {
                    "name": "sys.ON_MUSIC.bg_drift",
                    "intro": "Audio/Sound_Beta_2/Music/x/m_avg_drift_intro",
                    "loop": "Audio/Sound_Beta_2/Music/x/m_avg_drift_loop",
                }
            ],
            "musics": [
                {"id": "music_bg_drift", "name": "漂流", "bank": "sys.ON_MUSIC.bg_drift"}
            ],
        }
    )
    catalog = build_catalog(_fixture(tmp_path), audio_meta=meta)

    entry = catalog["audio"]["drift"]
    assert entry["bank"] == "sys.ON_MUSIC.bg_drift"
    assert entry["bankVerified"] is True
    assert entry["displayName"] == "漂流"
    assert catalog["sourceVersion"]["audioMeta"] == {
        "bgmBankCount": 1,
        "musicCount": 1,
    }


def test_online_validation_rejects_bad_url(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["audio"]["drift"]["online"]["intro"] = "https://example.com/x.mp3"
    with pytest.raises(ValueError, match="online URL"):
        validate_catalog(catalog, assets)


def test_unavailable_missing_requires_reason(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    ghost = {item["id"]: item for item in catalog["missing"]}["ghost"]
    del ghost["reason"]
    with pytest.raises(ValueError, match="reason"):
        validate_catalog(catalog, assets)


PRTS_VERSION = {"latestId": 368, "resVersion": "26-11-13-06-37-23-89286612"}


def test_parse_prts_version_picks_latest_id() -> None:
    payload = [
        {"id": 1, "resVersion": "old"},
        {"id": 368, "resVersion": PRTS_VERSION["resVersion"]},
        {"id": 200, "resVersion": "middle"},
    ]
    assert parse_prts_version(payload) == PRTS_VERSION


def test_fetch_metadata_uses_cache(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        if url == AUDIO_DATA_URL:
            return json.dumps(
                {
                    "bgmBanks": [],
                    "musics": [
                        {"id": "music_bg_x", "name": "X", "bank": "sys.ON_MUSIC.bg_x"}
                    ],
                }
            ).encode("utf-8")
        return json.dumps([{"id": 1, "resVersion": "res-1"}]).encode("utf-8")

    meta = fetch_audio_meta(cache_dir=tmp_path, fetch=fetch)
    version = fetch_prts_version(cache_dir=tmp_path, fetch=fetch)
    assert meta["musicCount"] == 1
    assert version == {"latestId": 1, "resVersion": "res-1"}
    fetch_audio_meta(cache_dir=tmp_path, fetch=fetch)
    fetch_prts_version(cache_dir=tmp_path, fetch=fetch)
    assert len(calls) == 2


def test_select_check_entries_picks_online_only_and_local() -> None:
    catalog = {
        "audio": {
            "bgm_local": {
                "kind": "bgm",
                "online": {"loop": "https://x/loop.mp3"},
            },
            "bgm_local_2": {
                "kind": "bgm",
                "online": {"intro": "https://x/intro.mp3"},
            },
            "sfx_local": {
                "kind": "sfx",
                "online": {"single": "https://x/sfx.mp3"},
            },
        },
        "missing": [
            {"id": "a_bgm", "kind": "bgm", "online": {"intro": "https://x/a.mp3"}},
            {"id": "b_bgm", "kind": "bgm", "online": {"loop": "https://x/b.mp3"}},
            {"id": "c_bgm", "kind": "bgm", "online": {"loop": "https://x/c.mp3"}},
            {"id": "a_sfx", "kind": "sfx", "online": {"single": "https://x/as.mp3"}},
        ],
    }
    picks = select_check_entries(catalog)

    assert [(item["kind"], item["id"], item["availability"]) for item in picks] == [
        ("bgm", "a_bgm", "online-only"),
        ("bgm", "b_bgm", "online-only"),
        ("bgm", "c_bgm", "online-only"),
        ("bgm", "bgm_local", "local+online"),
        ("bgm", "bgm_local_2", "local+online"),
        ("sfx", "sfx_local", "local+online"),
        ("sfx", "a_sfx", "online-only"),
    ]


def test_online_check_records_evidence() -> None:
    entries = [
        {
            "id": "a_bgm",
            "kind": "bgm",
            "role": "intro",
            "availability": "online-only",
            "url": "https://torappu.prts.wiki/assets/audio/music/a_intro.mp3",
        }
    ]

    def probe(url: str) -> tuple[int, str, int]:
        assert url.endswith("a_intro.mp3")
        return 200, "audio/mpeg", 1234

    payload = build_online_check(entries, probe=probe)
    assert payload["schemaVersion"] == 1
    assert payload["checks"] == [
        {
            "id": "a_bgm",
            "kind": "bgm",
            "role": "intro",
            "availability": "online-only",
            "url": "https://torappu.prts.wiki/assets/audio/music/a_intro.mp3",
            "status": 200,
            "type": "audio/mpeg",
            "bytes": 1234,
        }
    ]


def test_online_check_accepts_range_and_rejects_html() -> None:
    entry = {
        "id": "a",
        "kind": "sfx",
        "role": "single",
        "availability": "local+online",
        "url": "https://torappu.prts.wiki/assets/audio/x.mp3",
    }
    assert build_online_check([entry], probe=lambda url: (206, "audio/mpeg", 16))["checks"][0]["status"] == 206
    with pytest.raises(ValueError, match="在线音频实测失败"):
        build_online_check([entry], probe=lambda url: (200, "text/html", 10))


def test_write_online_check_is_idempotent(tmp_path: Path) -> None:
    out = tmp_path / "checks" / "bgm_sfx_online_check.json"
    entry = {
        "id": "a",
        "kind": "sfx",
        "role": "single",
        "availability": "local+online",
        "url": "https://torappu.prts.wiki/assets/audio/x.mp3",
    }
    write_online_check(out=out, entries=[entry], probe=lambda url: (200, "audio/mpeg", 42))
    first = out.read_bytes()
    write_online_check(out=out, entries=[entry], probe=lambda url: (200, "audio/mpeg", 42))
    assert first == out.read_bytes()
    assert b"generatedAt" not in first
