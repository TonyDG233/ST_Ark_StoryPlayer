"""``build_cg_catalog`` 的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

import pytest
from PIL import Image

from build_cg_catalog import (
    CG_CUTIN_TEMPLATE,
    CG_ONLINE_TEMPLATE,
    PRTS_SOURCE,
    build_catalog,
    build_online_check,
    cg_id_from_filename,
    fetch_online_ids,
    fetch_prts_version,
    parse_prts_version,
    select_check_ids,
    serialize_catalog,
    validate_catalog,
    write_catalog,
    write_online_check,
)

FILLER = "\n".join(f'[delay(seconds=0.1)]' for _ in range(12))


def _save(path: Path, size: tuple[int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, (10, 20, 30)).save(path)


def _fixture(tmp_path: Path) -> Path:
    assets = tmp_path / "game_assets"
    _save(assets / "4_visual_assets" / "images" / "cg_a" / "T_cg_a.png", (16, 8))
    _save(assets / "4_visual_assets" / "imgs" / "avg_img_b_0" / "T_b.png", (20, 10))
    _save(
        assets / "4_visual_assets" / "items" / "cgitem_c" / "T_cgitem_c.png", (4, 4)
    )

    story = assets / "1_stories" / "act1_st01.txt"
    story.parent.mkdir(parents=True, exist_ok=True)
    story.write_text(
        '[Character(name="amiya#1")]\n'
        '[Image(image="cg_a")]\n'
        '[image(image="b")]\n'
        '[cgitem(image="cgitem_c")]\n'
        f"{FILLER}\n"
        '[Character(name="knight#2")]\n'
        '[Image(image="missing_cg")]\n'
        "[Image]\n"
        "[image(fadetime=1)]\n",
        encoding="utf-8",
    )
    return assets


def test_cg_shape_and_nearby_characters(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))

    assert catalog["schemaVersion"] == 1
    cgs = catalog["cgs"]
    assert set(cgs) == {"b", "cg_a", "cgitem_c"}

    cg_a = cgs["cg_a"]
    assert cg_a["path"] == "4_visual_assets/images/cg_a/T_cg_a.png"
    assert cg_a["group"] == "images"
    assert cg_a["width"] == 16
    assert cg_a["height"] == 8
    assert cg_a["frequency"] == 1
    assert cg_a["chapters"] == [{"chapter": "act1", "count": 1}]
    assert cg_a["nearbyCharacters"] == ["amiya"]

    assert cgs["b"]["group"] == "imgs"
    assert cgs["b"]["path"] == "4_visual_assets/imgs/avg_img_b_0/T_b.png"
    assert cgs["b"]["width"] == 20
    assert cgs["cgitem_c"]["group"] == "items"
    assert cgs["cgitem_c"]["width"] == 4


def test_nearby_window_excludes_distant_character(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    cgs = catalog["cgs"]

    assert "knight" not in cgs["cg_a"]["nearbyCharacters"]
    # missing_cg 与 knight 相邻，但缺图只能进 missing（不写 path，也不写近邻）。
    missing = {item["id"]: item for item in catalog["missing"]}
    assert missing == {"missing_cg": {"id": "missing_cg", "frequency": 1}}
    assert "path" not in missing["missing_cg"]


def test_bare_image_tags_are_ignored(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    assert catalog["sourceVersion"]["commands"] == {"image": 6, "character": 2}
    assert set(catalog["cgs"]) == {"b", "cg_a", "cgitem_c"}


def test_source_version_counts(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    source = catalog["sourceVersion"]

    assert source["imageFileCount"] == 3
    assert source["imageBytes"] > 0
    assert source["storyFileCount"] == 1
    assert source["cgDirs"] == ["images", "imgs", "items"]


def test_stable_ordering(tmp_path: Path) -> None:
    catalog = build_catalog(_fixture(tmp_path))
    ids = list(catalog["cgs"])
    assert ids == sorted(ids)
    for entry in catalog["cgs"].values():
        assert entry["nearbyCharacters"] == sorted(entry["nearbyCharacters"])
        chapters = [item["chapter"] for item in entry["chapters"]]
        assert chapters == sorted(chapters)


def test_dead_link_is_rejected(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["cgs"]["cg_a"]["path"] = "4_visual_assets/images/nope.png"
    with pytest.raises(ValueError, match="死链"):
        validate_catalog(catalog, assets)


def test_missing_entry_must_not_have_path(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(assets)
    catalog["missing"] = [{"id": "missing_cg", "frequency": 1, "path": "x.png"}]
    with pytest.raises(ValueError, match="missing"):
        validate_catalog(catalog, assets)


def test_write_is_idempotent_and_relative(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    out = tmp_path / "generated" / "cg_catalog.json"

    write_catalog(assets_root=assets, out=out)
    first = out.read_bytes()
    write_catalog(assets_root=assets, out=out)
    second = out.read_bytes()

    assert first == second
    assert b"generatedAt" not in first
    assert str(tmp_path).replace("\\", "/").encode() not in first
    assert first == serialize_catalog(build_catalog(assets))


def test_id_from_filename() -> None:
    assert cg_id_from_filename("T_cg_a.png") == "cg_a"
    assert cg_id_from_filename("t_lower.PNG") == "lower"
    assert cg_id_from_filename("20_I00.png") == "20_i00"
    assert cg_id_from_filename("T_.png") == ""


PRTS_VERSION = {"latestId": 368, "resVersion": "26-11-13-06-37-23-89286612"}
ONLINE_IDS = {"b", "cg_a", "cgitem_c", "cg_new"}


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

    cgs = catalog["cgs"]
    assert isinstance(cgs, dict)
    assert cgs["cg_a"]["availability"] == "local+online"
    assert (
        cgs["cg_a"]["online"]
        == "https://torappu.prts.wiki/assets/avg/images/cg_a.png"
    )
    assert cgs["cg_a"]["path"] == "4_visual_assets/images/cg_a/T_cg_a.png"
    assert cgs["cg_a"]["width"] == 16

    assert cgs["cg_new"] == {
        "online": "https://torappu.prts.wiki/assets/avg/images/cg_new.png",
        "availability": "online-only",
        "width": None,
        "height": None,
        "source": PRTS_SOURCE,
    }
    assert catalog["onlineRules"] == {
        "template": CG_ONLINE_TEMPLATE,
        "cutinTemplate": CG_CUTIN_TEMPLATE,
        "source": PRTS_SOURCE,
    }
    source_version = catalog["sourceVersion"]
    assert isinstance(source_version, dict)
    assert source_version["prts"] == PRTS_VERSION
    assert source_version["online"] == {
        "localWithOnline": 3,
        "localOnly": 0,
        "onlineOnly": 1,
    }
    assert list(cgs) == sorted(cgs)
    assert "cg_new" not in {item["id"] for item in catalog["missing"]}


def test_local_without_online_stays_local(tmp_path: Path) -> None:
    assets = _fixture(tmp_path)
    catalog = build_catalog(
        assets,
        online_ids={"cg_a"},
        prts_version=PRTS_VERSION,
    )
    validate_catalog(catalog, assets)
    cgs = catalog["cgs"]
    assert isinstance(cgs, dict)
    assert cgs["cg_a"]["availability"] == "local+online"
    assert cgs["b"]["availability"] == "local"
    assert "online" not in cgs["b"]
    assert cgs["cgitem_c"]["availability"] == "local"


def test_online_only_forbids_path_and_fake_size(tmp_path: Path) -> None:
    catalog, assets = _online_catalog(tmp_path)
    cgs = catalog["cgs"]
    assert isinstance(cgs, dict)
    entry = cgs["cg_new"]
    assert isinstance(entry, dict)
    entry["path"] = "4_visual_assets/images/x.png"
    with pytest.raises(ValueError, match="online-only"):
        validate_catalog(catalog, assets)

    catalog, assets = _online_catalog(tmp_path)
    cgs = catalog["cgs"]
    assert isinstance(cgs, dict)
    entry = cgs["cg_new"]
    assert isinstance(entry, dict)
    entry["width"] = 1024
    with pytest.raises(ValueError, match="宽高"):
        validate_catalog(catalog, assets)


def test_local_plus_online_requires_matching_url(tmp_path: Path) -> None:
    catalog, assets = _online_catalog(tmp_path)
    cgs = catalog["cgs"]
    assert isinstance(cgs, dict)
    entry = cgs["cg_a"]
    assert isinstance(entry, dict)
    entry["online"] = "https://example.com/x.png"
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


def test_fetch_online_ids_walks_all_pages(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        if "page=1" in url:
            return json.dumps(
                {"entries": [{"resource": {"id": "a"}}], "pageCount": 2}
            ).encode("utf-8")
        if "page=2" in url:
            return json.dumps(
                {"entries": [{"resource": {"id": "b"}}], "pageCount": 2}
            ).encode("utf-8")
        raise AssertionError(url)

    assert fetch_online_ids(cache_dir=tmp_path, fetch=fetch) == {"a", "b"}
    assert len(calls) == 2
    fetch_online_ids(cache_dir=tmp_path, fetch=fetch)
    assert len(calls) == 2


def test_fetch_version_uses_cache(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        return json.dumps([{"id": 1, "resVersion": "res-1"}]).encode("utf-8")

    first = fetch_prts_version(cache_dir=tmp_path, fetch=fetch)
    second = fetch_prts_version(cache_dir=tmp_path, fetch=fetch)
    assert first == second == {"latestId": 1, "resVersion": "res-1"}
    assert len(calls) == 1


def test_select_check_ids_is_deterministic() -> None:
    assert select_check_ids(["cg_c", "cg_a", "cg_b"], ["z2", "z1"]) == [
        "cg_a",
        "cg_b",
        "z1",
    ]


def test_online_check_records_evidence() -> None:
    entries = [
        {"id": "cg_a", "availability": "local+online", "url": "https://x/cg_a.png"},
        {"id": "cg_new", "availability": "online-only", "url": "https://x/cg_new.png"},
    ]
    payload = build_online_check(
        entries, probe=lambda url: (200, "image/png", 1234)
    )
    assert payload["schemaVersion"] == 1
    assert payload["checks"][0] == {
        "id": "cg_a",
        "availability": "local+online",
        "url": "https://x/cg_a.png",
        "status": 200,
        "type": "image/png",
        "bytes": 1234,
    }
    with pytest.raises(ValueError, match="在线 CG 实测失败"):
        build_online_check(
            entries[:1], probe=lambda url: (200, "image/jpeg", 10)
        )


def test_write_online_check_is_idempotent(tmp_path: Path) -> None:
    out = tmp_path / "checks" / "cg_online_check.json"
    entries = [
        {"id": "cg_a", "availability": "local+online", "url": "https://x/cg_a.png"}
    ]
    write_online_check(
        out=out, entries=entries, probe=lambda url: (200, "image/png", 42)
    )
    first = out.read_bytes()
    write_online_check(
        out=out, entries=entries, probe=lambda url: (200, "image/png", 42)
    )
    assert first == out.read_bytes()
    assert b"generatedAt" not in first
