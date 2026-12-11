"""PRTS 异格校对：固定 JSON 夹具、纯函数映射与幂等输出（不联网）。"""

from __future__ import annotations

from pathlib import Path

import json
import pytest

from build_character_catalog import (
    build_alter_groups,
    build_catalog,
    write_alter_groups,
    write_catalog,
)
from fetch_prts_character_meta import (
    build_prts_index,
    map_pack,
    pack_stem,
    strip_form_suffix,
)

FIXTURES = (
    Path(__file__).resolve().parents[3]
    / "tests"
    / "fixtures"
    / "synthetic"
    / "prts"
)
VERSION = [
    {"id": 1, "clientVersion": "test-1", "resVersion": "test-res-1"},
    {"id": 2, "clientVersion": "test-2", "resVersion": "test-res-2"},
]


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def _index() -> dict:
    return build_prts_index(
        _fixture("character_table"),
        _fixture("char_meta_table"),
        _fixture("char_patch_table"),
        VERSION,
    )


def _assets(tmp_path: Path, packs: dict[str, str | None]) -> Path:
    root = tmp_path / "game_assets"
    (root / "1_stories").mkdir(parents=True)
    (root / "3_ui_and_specs").mkdir(parents=True)
    (root / "4_visual_assets" / "characters").mkdir(parents=True)
    hubs: dict[str, object] = {}
    for pack, speaker in packs.items():
        (root / "4_visual_assets" / "characters" / pack).mkdir()
        hubs[pack] = {
            "kind": "AVGCharacterSpriteHubGroup",
            "groups": [
                {"sprites": [{"sprite": "1$1", "alias": ""}]},
            ],
        }
        lines = [f'[Character(name="{pack}#1$1")]']
        if speaker is not None:
            lines.append(f'[name="{speaker}"]测试对白')
        (root / "1_stories" / f"{pack}.txt").write_text(
            "\n".join(lines) + "\n", encoding="utf-8"
        )
    (root / "3_ui_and_specs" / "char_sprite_hubs.json").write_text(
        json.dumps(hubs, ensure_ascii=False), encoding="utf-8"
    )
    return root


def _packs() -> dict[str, str | None]:
    return {
        "char_001_alpha_1": "阿尔法",
        "avg_101_alpha2_1": "阿尔法",
        "char_001_alpha_summer_1": "阿尔法",
        "avg_002_beta_1": "贝塔",
        "avg_102_beta2_1": "贝塔",
        "avg_104_gammax_1": "伽马",
        "avg_0901_patch2_1": "帕奇",
        "avg_999_lonely_1": "独行",
        "avg_777_nomatch_1": "无名",
        "avg_npc_001_1": None,
    }


def test_fixture_index_has_sp_groups_patch_group_and_version() -> None:
    index = _index()
    kinds = [group["kind"] for group in index["groups"]]

    assert len(index["characters"]) == 10
    assert "trap_001_trap" not in index["characters"]
    assert index["characters"]["char_0901_patch2"]["isPatch"] is True
    assert kinds.count("alter") == 3
    assert kinds.count("patch") == 1
    assert index["version"] == {
        "latestId": 2,
        "clientVersion": "test-2",
        "resVersion": "test-res-2",
    }


def test_exact_alter_base_affix_and_patch_mapping(tmp_path: Path) -> None:
    root = _assets(tmp_path, _packs())
    characters = build_catalog(root, prts_index=_index())["characters"]

    base = characters["char_001_alpha_1"]
    assert base["charId"] == "char_001_alpha"
    assert base["mappingReason"] == "prts:exact"
    assert base["isAlter"] is False
    assert base["baseCharId"] == "char_001_alpha"
    assert base["alterGroup"] == ["char_001_alpha", "char_101_alpha2"]
    assert [form["kind"] for form in base["forms"]] == ["base", "alter"]

    alter = characters["avg_101_alpha2_1"]
    assert alter["charId"] == "char_101_alpha2"
    assert alter["isAlter"] is True
    assert alter["baseCharId"] == "char_001_alpha"
    assert alter["alterGroupId"] == "char_001_alpha"

    summer = characters["char_001_alpha_summer_1"]
    assert summer["charId"] == "char_001_alpha"
    assert summer["mappingReason"] == "prts:base-affix"
    assert summer["isAlter"] is False

    patch = characters["avg_0901_patch2_1"]
    assert patch["charId"] == "char_0901_patch2"
    assert patch["mappingReason"] == "prts:patch"
    assert patch["isAlter"] is False
    assert patch["baseCharId"] == "char_090_patch"
    assert patch["alterGroupId"] == "char_090_patch"
    assert {form["kind"] for form in patch["forms"]} == {"base", "patch"}


def test_ambiguous_group_and_unmatched_packs_are_null(tmp_path: Path) -> None:
    root = _assets(tmp_path, _packs())
    characters = build_catalog(root, prts_index=_index())["characters"]

    ambiguous = characters["avg_104_gammax_1"]
    assert ambiguous["charId"] is None
    assert ambiguous["isAlter"] is None
    assert ambiguous["mappingReason"] == "ambiguous-alter-group-numbering"
    assert ambiguous["forms"] == []

    missing = characters["avg_777_nomatch_1"]
    assert missing["charId"] is None
    assert missing["mappingReason"] == "no-unique-match"

    npc = characters["avg_npc_001_1"]
    assert npc["charId"] is None
    assert npc["mappingReason"] == "npc-pack"


def test_map_pack_is_pure_and_does_not_guess() -> None:
    index = _index()
    assert pack_stem("avg_101_alpha2_1#2$1") == "101_alpha2"
    assert strip_form_suffix("001_alpha_summer") == "001_alpha"
    assert strip_form_suffix("437_mizukisummer") == "437_mizuki"
    assert strip_form_suffix("226_weed") == "226_weed"
    assert map_pack("avg_101_alpha2_1", "阿尔法", "alter", index)["charId"] == (
        "char_101_alpha2"
    )
    assert map_pack("avg_104_gammax_1", "伽马", "alter", index)["charId"] is None
    assert map_pack("avg_npc_001_1", None, "npc", index)["mappingReason"] == "npc-pack"


def test_avg_doc_1_does_not_map_to_r6s_doc_or_bare_appellation() -> None:
    char_table = _fixture("character_table") | {
        "char_4125_rdoc": {
            "name": "医生",
            "appellation": "Doc",
            "profession": "WARRIOR",
            "subProfessionId": "instructor",
            "rarity": "TIER_5",
        }
    }
    index = build_prts_index(
        char_table,
        _fixture("char_meta_table"),
        _fixture("char_patch_table"),
        VERSION,
    )

    doc_result = map_pack("avg_doc_1", None, "base", index)
    assert doc_result["charId"] is None
    assert doc_result["mappingReason"] == "reserved-non-operator"

    bare_result = map_pack("avg_alpha_1", None, "base", index)
    assert bare_result["charId"] is None

    numbered_result = map_pack("avg_4125_doc_1", None, "base", index)
    assert numbered_result["charId"] == "char_4125_rdoc"
    assert numbered_result["mappingReason"] == "prts:appellation"


def test_second_build_is_byte_identical_and_groups_are_counted(
    tmp_path: Path,
) -> None:
    root = _assets(tmp_path, _packs())
    index = _index()
    first = tmp_path / "first.json"
    second = tmp_path / "second.json"
    first_groups = tmp_path / "first_groups.json"
    second_groups = tmp_path / "second_groups.json"

    catalog, _ = write_catalog(
        assets_root=root, out=first, prts_index=index
    )
    write_alter_groups(catalog=catalog, prts_index=index, out=first_groups)
    catalog_again, _ = write_catalog(
        assets_root=root, out=second, prts_index=index
    )
    write_alter_groups(
        catalog=catalog_again, prts_index=index, out=second_groups
    )

    catalog_bytes = first.read_bytes()
    groups_bytes = first_groups.read_bytes()
    assert catalog_bytes == second.read_bytes()
    assert groups_bytes == second_groups.read_bytes()
    assert str(tmp_path).encode("utf-8") not in catalog_bytes
    assert str(tmp_path).encode("utf-8") not in groups_bytes

    payload = json.loads(groups_bytes.decode("utf-8"))
    counts = payload["sourceVersion"]["counts"]
    assert counts["spCharGroups"] == 3
    assert counts["patchGroups"] == 1
    assert payload["unmatchedPacks"] == counts["unmatchedPacks"]
    assert payload["unmatchedPacks"] == len(payload["unmatchedPackIds"])
    assert "avg_104_gammax_1" in payload["unmatchedPackIds"]
    assert payload["unmatchedPackIds"] == sorted(payload["unmatchedPackIds"])


def test_build_alter_groups_without_index_is_empty_but_stable(
    tmp_path: Path,
) -> None:
    root = _assets(tmp_path, {"char_001_alpha_1": "阿尔法"})
    catalog = build_catalog(root)
    payload = build_alter_groups(catalog, None)

    assert payload["groups"] == []
    assert payload["unmatchedPacks"] == 1
    assert catalog["characters"]["char_001_alpha_1"]["mappingReason"] == (
        "prts-unavailable"
    )
