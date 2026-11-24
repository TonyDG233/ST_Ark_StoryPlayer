"""``build_background_catalog`` 的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

import pytest
from PIL import Image

from build_background_catalog import (
    ONLINE_TEMPLATE,
    PRTS_SOURCE,
    background_id_from_filename,
    build_catalog,
    build_online_check,
    fetch_online_ids,
    fetch_prts_version,
    parse_online_ids,
    parse_prts_version,
    select_check_ids,
    serialize_catalog,
    validate_catalog,
    write_catalog,
    write_online_check,
)

WIDTH = 32
HEIGHT = 32


def _save_scene(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image = Image.new("RGB", (WIDTH, HEIGHT))
    image.putdata(
        [
            (x * 8 % 256, y * 8 % 256, (x + y) * 4 % 256)
            for y in range(HEIGHT)
            for x in range(WIDTH)
        ]
    )
    image.save(path)


def _save_solid(path: Path, value: int = 0) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (WIDTH, HEIGHT), (value, value, value)).save(path)


def _fixture(tmp_path: Path) -> Path:
    assets = tmp_path / "game_assets"
    bg = assets / "4_visual_assets" / "bg"
    _save_scene(bg / "avg_bkg_h1_01_0" / "S_bg_a.png")
    _save_solid(bg / "avg_bkg_h1_01_0" / "S_bg_black.png")
    _save_scene(bg / "avg_bkg_h1_02_0" / "S_bg_c.png")

    story = assets / "1_stories" / "act1" / "st01.txt"
    story.parent.mkdir(parents=True, exist_ok=True)
    story.write_text(
        '[Background(image="bg_a")]\n'
        '[Background(image="bg_a",screenadapt="showall")]\n'
        '[bgeffect(name="$eb_snow",layer=1)]\n'
        '[bgeffect(name="bg_c")]\n'
        '[Background(image="bg_missing")]\n',
        encoding="utf-8",
    )
    return assets


def test_catalog_shape_and_references(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)

    assert catalog["schemaVersion"] == 1
    assert catalog["sourceVersion"] == {"bgDirCount": 3}

    backgrounds = catalog["backgrounds"]
    assert isinstance(backgrounds, dict)
    assert set(backgrounds) == {"bg_a", "bg_black", "bg_c"}

    entry = backgrounds["bg_a"]
    assert entry["path"] == "4_visual_assets/bg/avg_bkg_h1_01_0/S_bg_a.png"
    assert entry["width"] == WIDTH
    assert entry["height"] == HEIGHT
    assert entry["kind"] == "scene"
    assert entry["group"] == "avg_bkg_h1_01_0"
    assert entry["frequency"] == 2
    assert entry["chapters"] == ["act1/st01.txt"]

    solid = backgrounds["bg_black"]
    assert solid["kind"] == "solid"
    assert solid["frequency"] == 0
    assert solid["chapters"] == []

    assert backgrounds["bg_c"]["frequency"] == 1
    assert catalog["missing"] == [{"id": "bg_missing", "frequency": 1}]
    assert "eb_snow" not in {item["id"] for item in catalog["missing"]}


def test_id_from_filename() -> None:
    assert background_id_from_filename("S_bg_a.png") == "bg_a"
    assert background_id_from_filename("s_lower.PNG") == "lower"
    assert background_id_from_filename("S_21_G1_x.png") == "21_g1_x"
    assert background_id_from_filename("bg_plain.jpg") == "bg_plain"
    assert background_id_from_filename("S_.png") == ""


def test_stable_ordering(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    ids = list(catalog["backgrounds"])
    assert ids == sorted(ids)
    for entry in catalog["backgrounds"].values():
        assert entry["chapters"] == sorted(entry["chapters"])


def test_dead_link_is_rejected(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["backgrounds"]["bg_a"]["path"] = "4_visual_assets/bg/nope.png"
    with pytest.raises(ValueError, match="死链"):
        validate_catalog(catalog, assets)


def test_missing_entry_must_not_have_path(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["missing"] = [
        {"id": "bg_missing", "frequency": 1, "path": "4_visual_assets/bg/x.png"}
    ]
    with pytest.raises(ValueError, match="missing"):
        validate_catalog(catalog, assets)


def test_write_is_idempotent_and_timestamp_free(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    out = tmp_path / "generated" / "background_catalog.json"

    write_catalog(assets_root=assets, out=out)
    first = out.read_bytes()
    write_catalog(assets_root=assets, out=out)
    second = out.read_bytes()

    assert first == second
    assert b"generatedAt" not in first
    assert first == serialize_catalog(build_catalog(assets))

PRTS_VERSION = {"latestId": 368, "resVersion": "26-11-13-06-37-23-89286612"}
ONLINE_IDS = {"bg_a", "bg_black", "bg_c", "bg_new", "bg_online_2"}


def _online_catalog(tmp_path: Path) -> tuple[dict[str, object], Path]:
    assets = _fixture(tmp_path)
    catalog = build_catalog(
        assets,
        online_ids=ONLINE_IDS,
        prts_version=PRTS_VERSION,
    )
    return catalog, assets


def test_online_enrichment_and_online_only(tmp_path: Path) -> None:
    catalog, assets = _online_catalog(tmp_path)
    validate_catalog(catalog, assets)

    backgrounds = catalog["backgrounds"]
    assert isinstance(backgrounds, dict)
    local = backgrounds["bg_a"]
    assert local["availability"] == "local+online"
    assert local["online"] == "https://torappu.prts.wiki/assets/avg/background/bg_a.png"
    assert local["path"] == "4_visual_assets/bg/avg_bkg_h1_01_0/S_bg_a.png"
    assert local["width"] == WIDTH

    online_only = backgrounds["bg_new"]
    assert online_only == {
        "online": "https://torappu.prts.wiki/assets/avg/background/bg_new.png",
        "availability": "online-only",
        "kind": "unknown",
        "width": None,
        "height": None,
        "source": PRTS_SOURCE,
    }

    assert catalog["onlineRules"] == {
        "template": ONLINE_TEMPLATE,
        "source": PRTS_SOURCE,
    }
    source_version = catalog["sourceVersion"]
    assert isinstance(source_version, dict)
    assert source_version["bgDirCount"] == 3
    assert source_version["prts"] == PRTS_VERSION

    assert list(backgrounds) == sorted(backgrounds)
    assert "bg_new" not in {item["id"] for item in catalog["missing"]}


def test_local_entry_missing_online_stays_local(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(
        assets,
        online_ids={"bg_a"},
        prts_version=PRTS_VERSION,
    )
    validate_catalog(catalog, assets)
    backgrounds = catalog["backgrounds"]
    assert isinstance(backgrounds, dict)
    assert backgrounds["bg_a"]["availability"] == "local+online"
    assert backgrounds["bg_black"]["availability"] == "local"
    assert "online" not in backgrounds["bg_black"]


def test_online_only_forbids_path_and_fake_size(tmp_path: Path) -> None:
    catalog, assets = _online_catalog(tmp_path)
    backgrounds = catalog["backgrounds"]
    assert isinstance(backgrounds, dict)
    entry = backgrounds["bg_new"]
    assert isinstance(entry, dict)
    entry["path"] = "4_visual_assets/bg/x.png"
    with pytest.raises(ValueError, match="online-only"):
        validate_catalog(catalog, assets)

    catalog, assets = _online_catalog(tmp_path)
    backgrounds = catalog["backgrounds"]
    assert isinstance(backgrounds, dict)
    entry = backgrounds["bg_new"]
    assert isinstance(entry, dict)
    entry["width"] = 1024
    with pytest.raises(ValueError, match="宽高"):
        validate_catalog(catalog, assets)


def test_local_plus_online_requires_url(tmp_path: Path) -> None:
    catalog, assets = _online_catalog(tmp_path)
    backgrounds = catalog["backgrounds"]
    assert isinstance(backgrounds, dict)
    entry = backgrounds["bg_a"]
    assert isinstance(entry, dict)
    del entry["online"]
    with pytest.raises(ValueError, match="online"):
        validate_catalog(catalog, assets)


def test_online_rules_require_prts_version(tmp_path: Path) -> None:
    catalog, assets = _online_catalog(tmp_path)
    source_version = catalog["sourceVersion"]
    assert isinstance(source_version, dict)
    source_version.pop("prts")
    with pytest.raises(ValueError, match="sourceVersion.prts"):
        validate_catalog(catalog, assets)


def test_parse_prts_version_picks_latest_id() -> None:
    payload = [
        {"id": 1, "resVersion": "old"},
        {"id": 368, "resVersion": PRTS_VERSION["resVersion"]},
        {"id": 200, "resVersion": "middle"},
    ]
    assert parse_prts_version(payload) == PRTS_VERSION


def test_parse_online_ids_unions_background_and_explore() -> None:
    background = {"bg_a": 80.0, "bg_b": 100.0}
    pages = [
        {"entries": [{"resource": {"id": "bg_c"}}], "pageCount": 2},
        {
            "entries": [
                {"resource": {"id": "bg_a"}},
                {"resource": {"id": "bg_d"}},
            ],
            "pageCount": 2,
        },
    ]
    assert parse_online_ids(background, pages) == {"bg_a", "bg_b", "bg_c", "bg_d"}


def test_fetch_version_uses_cache(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        return json.dumps([{"id": 1, "resVersion": "res-1"}]).encode("utf-8")

    first = fetch_prts_version(cache_dir=tmp_path, fetch=fetch)
    second = fetch_prts_version(cache_dir=tmp_path, fetch=fetch)
    assert first == second == {"latestId": 1, "resVersion": "res-1"}
    assert len(calls) == 1

    fetch_prts_version(cache_dir=tmp_path, fetch=fetch, refresh=True)
    assert len(calls) == 2


def test_fetch_online_ids_walks_all_pages(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        if url.endswith("background.json"):
            return json.dumps({"bg_a": 80.0}).encode("utf-8")
        if "page=1" in url:
            return json.dumps(
                {
                    "entries": [{"resource": {"id": "bg_b"}}],
                    "pageCount": 2,
                }
            ).encode("utf-8")
        if "page=2" in url:
            return json.dumps(
                {
                    "entries": [{"resource": {"id": "bg_c"}}],
                    "pageCount": 2,
                }
            ).encode("utf-8")
        raise AssertionError(url)

    assert fetch_online_ids(cache_dir=tmp_path, fetch=fetch) == {
        "bg_a",
        "bg_b",
        "bg_c",
    }
    assert len(calls) == 3


def test_select_check_ids_is_deterministic() -> None:
    assert select_check_ids(
        ["bg_c", "bg_a", "bg_b", "bg_d"],
        ["bg_z2", "bg_z1", "bg_z3", "bg_z4"],
    ) == ["bg_a", "bg_b", "bg_c", "bg_z1", "bg_z2"]
    assert select_check_ids(["only"], ["one"]) == ["only", "one"]


def test_online_check_records_evidence() -> None:
    seen: list[str] = []

    def probe(url: str) -> tuple[int, str, int]:
        seen.append(url)
        return 200, "image/png", 1234

    payload = build_online_check(["bg_a", "bg_new"], probe=probe)
    assert payload["schemaVersion"] == 1
    checks = payload["checks"]
    assert checks == [
        {
            "id": "bg_a",
            "url": "https://torappu.prts.wiki/assets/avg/background/bg_a.png",
            "status": 200,
            "type": "image/png",
            "bytes": 1234,
        },
        {
            "id": "bg_new",
            "url": "https://torappu.prts.wiki/assets/avg/background/bg_new.png",
            "status": 200,
            "type": "image/png",
            "bytes": 1234,
        },
    ]
    assert seen == [
        "https://torappu.prts.wiki/assets/avg/background/bg_a.png",
        "https://torappu.prts.wiki/assets/avg/background/bg_new.png",
    ]


def test_online_check_rejects_non_png_or_error() -> None:
    with pytest.raises(ValueError, match="在线背景实测失败"):
        build_online_check(
            ["bg_a"],
            probe=lambda url: (404, "text/html", 0),
        )
    with pytest.raises(ValueError, match="在线背景实测失败"):
        build_online_check(
            ["bg_a"],
            probe=lambda url: (200, "image/jpeg", 10),
        )


def test_write_online_check_is_idempotent(tmp_path: Path) -> None:
    out = tmp_path / "checks" / "background_online_check.json"

    def probe(url: str) -> tuple[int, str, int]:
        return 200, "image/png", 42

    write_online_check(out=out, ids=["bg_a", "bg_new"], probe=probe)
    first = out.read_bytes()
    write_online_check(out=out, ids=["bg_a", "bg_new"], probe=probe)
    second = out.read_bytes()

    assert first == second
    assert b"generatedAt" not in first
