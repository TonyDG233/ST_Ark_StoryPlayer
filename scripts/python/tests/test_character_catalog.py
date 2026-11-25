"""``build_character_catalog`` 的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json
import pytest

from build_character_catalog import (
    AMIYA_CANONICAL_NAME,
    AMIYA_ENTITY_ID,
    ENTITY_ID_NPC_PREFIX,
    ENTITY_ID_PACK_PREFIX,
    NAME_SOURCE_LEGACY,
    NAME_SOURCE_NONE,
    NAME_SOURCE_OVERRIDE,
    NAME_SOURCE_PRTS,
    NAME_SOURCE_SCRIPT,
    NAME_SOURCE_STORY_INDEX,
    NAME_STATUS_GENERIC,
    NAME_STATUS_MAPPED,
    NAME_STATUS_NON_CHARACTER,
    NAME_STATUS_UNMAPPED,
    PACK_ROLE_ALTER,
    PACK_ROLE_BATTLE_DAMAGED,
    PACK_ROLE_DISGUISE,
    PACK_ROLE_EARLY_NPC,
    PACK_ROLE_OPERATOR,
    PACK_ROLE_OUTFIT_OR_STATE,
    PACK_ROLE_STORY_DEFAULT,
    PACK_ROLE_YOUNG_OR_PAST,
    SCHEMA_VERSION,
    STATE_LABEL_EARLY_NPC,
    STATE_LABEL_REGULAR,
    STATE_LABEL_YOUNG,
    CatalogAccumulator,
    _merge_script_named_npcs,
    _ordered_characters,
    _load_name_overrides,
    build_amiya_compare,
    build_catalog,
    build_name_candidates,
    build_unmapped_report,
    classify_pack,
    ensure_entity_overrides_template,
    entity_stats,
    form_of,
    group_root,
    is_generic_npc_name,
    name_status_of,
    pack_id_from_ref,
    pack_role_of,
    serialize_catalog,
    state_label_of,
    validate_catalog,
    write_catalog,
)
from fetch_prts_character_meta import build_prts_index


def _assets(tmp_path: Path) -> Path:
    root = tmp_path / "game_assets"
    (root / "1_stories").mkdir(parents=True)
    (root / "3_ui_and_specs").mkdir(parents=True)
    (root / "4_visual_assets" / "characters").mkdir(parents=True)
    return root


def _sprite(name: str, *, alias: str = "", alpha: str | None = None, whole: bool = False):
    return {
        "sprite": name,
        "alias": alias,
        "alphaTex": alpha,
        "isWholeBody": whole,
    }


def _write_hubs(root: Path, packs: dict[str, list[dict]]) -> None:
    payload: dict[str, object] = {}
    for pack, sprites in packs.items():
        payload[pack] = {
            "kind": "AVGCharacterSpriteHubGroup",
            "groups": [
                {
                    "facePos": {"x": 1.0, "y": 2.0},
                    "faceSize": {"x": 10.0, "y": 20.0},
                    "sprites": sprites,
                }
            ],
        }
    (root / "3_ui_and_specs" / "char_sprite_hubs.json").write_text(
        json.dumps(payload, ensure_ascii=False), encoding="utf-8"
    )


def _make_packs(root: Path, packs: list[str]) -> None:
    for pack in packs:
        (root / "4_visual_assets" / "characters" / pack).mkdir(parents=True, exist_ok=True)


def _story(root: Path, rel: str, text: str) -> None:
    path = root / "1_stories" / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def _prts_index() -> dict[str, object]:
    character_table = {
        "char_002_amiya": {
            "name": "阿米娅",
            "appellation": "Amiya",
            "profession": "CASTER",
            "subProfessionId": "corecaster",
            "sortIndex": 17,
        },
        "char_003_kalts": {
            "name": "凯尔希",
            "appellation": "Kal'tsit",
            "profession": "MEDIC",
            "subProfessionId": "physician",
            "sortIndex": 571,
        },
        "char_1052_kalts2": {
            "name": "凯尔希·思衡托",
            "appellation": "Kal'tsit the Second",
            "profession": "MEDIC",
            "subProfessionId": "physician",
            "sortIndex": 600,
        },
        "char_148_nearl": {
            "name": "临光",
            "appellation": "Nearl",
            "profession": "TANK",
            "subProfessionId": "guardian",
            "sortIndex": 653,
        },
        "char_4046_ebnhlz": {
            "name": "黑键",
            "appellation": "Ebenholz",
            "profession": "CASTER",
            "subProfessionId": "splashcaster",
            "sortIndex": 389,
        },
        "char_1014_nearl2": {
            "name": "耀骑士临光",
            "appellation": "Nearl the Radiant Knight",
            "profession": "WARRIOR",
            "subProfessionId": "fearless",
            "sortIndex": 1205,
        },
    }
    char_meta_table = {
        "spCharGroups": {
            "char_003_kalts": ["char_003_kalts", "char_1052_kalts2"],
            "char_148_nearl": ["char_148_nearl", "char_1014_nearl2"],
        }
    }
    char_patch_table = {
        "infos": {
            "char_002_amiya": {
                "tmplIds": ["char_002_amiya", "char_1001_amiya2"],
                "default": "char_002_amiya",
            }
        },
        "patchChars": {
            "char_1001_amiya2": {
                "name": "阿米娅",
                "appellation": "Amiya",
                "profession": "WARRIOR",
                "subProfessionId": "artsfghter",
                "sortIndex": 0,
            }
        },
    }
    return build_prts_index(character_table, char_meta_table, char_patch_table)


def _solo_block(pack: str, speaker: str) -> list[str]:
    return [f'[Character(name="{pack}")]', f'[name="{speaker}"]台词']


def test_observed_speakers_use_tight_window_and_script_solo_name(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "avg_002_amiya_1"
    _write_hubs(root, {pack: [_sprite("1$1", alpha="1$[alpha]", alias="normal")]})
    _make_packs(root, [pack])
    lines: list[str] = []
    for _ in range(3):
        lines.extend(_solo_block(pack, "阿米娅"))
    lines.extend(_solo_block(pack, "兔兔"))
    lines.extend(
        [
            f'[Character(name="{pack}")]',
            '[name="阿米娅"]近',
            '[name="远端"]不该计数',
        ]
    )
    _story(root, "activities/a.txt", "\n".join(lines) + "\n")

    catalog = build_catalog(root)
    entry = catalog["characters"][pack]

    assert entry["name"] == "阿米娅"
    assert entry["nameSource"] == NAME_SOURCE_SCRIPT
    assert entry["nameStatus"] == NAME_STATUS_MAPPED
    assert entry["isGenericNpc"] is False
    assert entry["aliases"] == []
    assert entry["observedSpeakers"] == [
        {"name": "阿米娅", "count": 4},
        {"name": "兔兔", "count": 1},
        {"name": "远端", "count": 1},
    ]
    assert entry["frequency"] == 5
    assert entry["chapters"] == ["activities/a"]


def test_script_name_requires_mode_ratio_and_two_occurrences(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    packs = ["avg_010_once_1", "avg_011_split_1", "avg_012_clear_1", "avg_013_ratio_1"]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    lines: list[str] = []
    lines.extend(_solo_block(packs[0], "只一次"))
    for speaker in ("甲", "乙"):
        lines.extend(_solo_block(packs[1], speaker))
    for _ in range(2):
        lines.extend(_solo_block(packs[2], "丙"))
    for speaker in ("丁", "戊", "戊"):
        lines.extend(_solo_block(packs[3], speaker))
    _story(root, "obt/threshold.txt", "\n".join(lines) + "\n")

    characters = build_catalog(root)["characters"]

    assert characters[packs[0]]["name"] is None
    assert characters[packs[0]]["nameSource"] == NAME_SOURCE_NONE
    assert characters[packs[1]]["name"] is None
    assert characters[packs[1]]["nameSource"] == NAME_SOURCE_NONE
    assert characters[packs[2]]["name"] == "丙"
    assert characters[packs[2]]["nameSource"] == NAME_SOURCE_SCRIPT
    assert characters[packs[3]]["name"] is None


def test_focus_names_only_count_for_target_slot(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    first = "avg_020_alpha_1"
    second = "avg_021_beta_1"
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in (first, second)})
    _make_packs(root, [first, second])
    lines = [
        f'[charslot(slot="l",name="{first}")]',
        f'[charslot(slot="r",name="{second}")]',
        '[name="两人同屏"]旁白',
    ]
    for _ in range(2):
        lines.extend(
            [
                f'[charslot(slot="l",name="{first}",focus="l")]',
                '[name="甲"]台词',
            ]
        )
    for _ in range(2):
        lines.extend(
            [
                f'[charslot(slot="r",name="{second}",focus="r")]',
                '[name="乙"]台词',
            ]
        )
    lines.extend(
        [
            f'[charslot(slot="l",name="{first}",focus="all")]',
            '[name="不该计数"]台词',
        ]
    )
    _story(root, "activities/focus.txt", "\n".join(lines) + "\n")

    characters = build_catalog(root)["characters"]

    assert characters[first]["name"] == "甲"
    assert characters[first]["nameSource"] == NAME_SOURCE_SCRIPT
    assert characters[second]["name"] == "乙"
    assert characters[second]["nameSource"] == NAME_SOURCE_SCRIPT


def test_empty_charslot_clears_and_character_overlay_replaces(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    first = "avg_030_alpha_1"
    second = "avg_031_beta_1"
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in (first, second)})
    _make_packs(root, [first, second])
    lines = [
        f'[charslot(slot="m",name="{first}")]',
        "[charslot]",
        '[name="清场后"]旁白',
        f'[Character(name="{first}",name2="{second}")]',
        '[name="双人浮层"]旁白',
        f'[Character(name="{first}")]',
        '[name="独白"]台词',
        f'[Character(name="{first}")]',
        '[name="独白"]台词',
    ]
    _story(root, "activities/cast.txt", "\n".join(lines) + "\n")

    characters = build_catalog(root)["characters"]

    assert characters[first]["name"] == "独白"
    assert characters[first]["nameSource"] == NAME_SOURCE_SCRIPT
    assert characters[second]["name"] is None


def test_character_overlay_only_clears_on_empty_command() -> None:
    accumulator = CatalogAccumulator()
    pack = "avg_040_alpha_1"
    text = "\n".join(
        [
            f'[Character(name="{pack}")]',
            '[name="甲"]台词',
            "[Character(fadetime=1)]",
            '[name="乙"]台词',
            "[Character]",
            '[name="丙"]台词',
        ]
    )
    accumulator.absorb(text + "\n", "activities/a")

    assert accumulator.script_names[pack] == {"甲": 1, "乙": 1}


def test_nameless_charslot_animation_keeps_slot() -> None:
    accumulator = CatalogAccumulator()
    pack = "avg_041_alpha_1"
    text = "\n".join(
        [
            f'[charslot(slot="m",name="{pack}")]',
            '[charslot(slot="m",duration=1)]',
            '[name="甲"]台词',
            "[charslot]",
            '[name="乙"]台词',
        ]
    )
    accumulator.absorb(text + "\n", "activities/a")

    assert accumulator.script_names[pack] == {"甲": 1}


def test_observed_speakers_cap_at_eight() -> None:
    accumulator = CatalogAccumulator()
    pack = "avg_002_amiya_1"
    lines = [
        f'[Character(name="{pack}")]\n[name="n{index}"]x' for index in range(10)
    ]
    accumulator.absorb("\n".join(lines) + "\n", "activities/a")

    observed = accumulator.observed_speakers(pack)

    assert [item["name"] for item in observed] == [f"n{index}" for index in range(8)]
    assert all(item["count"] == 1 for item in observed)
    assert accumulator.script_name(pack) is None


def test_no_cooccurrence_keeps_name_null(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "avg_003_lonely_1"
    _write_hubs(root, {pack: [_sprite("1$1")]})
    _make_packs(root, [pack])
    _story(root, "obt/lonely.txt", f'[Character(name="{pack}")]\n旁白文本\n')

    catalog = build_catalog(root)
    entry = catalog["characters"][pack]

    assert entry["name"] is None
    assert entry["nameSource"] == NAME_SOURCE_NONE
    assert entry["nameStatus"] == NAME_STATUS_UNMAPPED
    assert entry["isGenericNpc"] is False
    assert entry["aliases"] == []
    assert entry["observedSpeakers"] == []
    assert entry["frequency"] == 1


def test_placeholder_speaker_is_not_a_name(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "avg_004_unknown_1"
    _write_hubs(root, {pack: [_sprite("1$1")]})
    _make_packs(root, [pack])
    _story(root, "obt/unknown.txt", f'[Character(name="{pack}")]\n[name="？？？"]……\n')

    entry = build_catalog(root)["characters"][pack]

    assert entry["name"] is None
    assert entry["nameSource"] == NAME_SOURCE_NONE
    assert entry["aliases"] == []
    assert entry["observedSpeakers"] == []


def test_cutin_counts_but_char_empty_does_not(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "avg_492_quercu_1"
    _write_hubs(
        root,
        {pack: [_sprite("1$1")], "char_empty": [_sprite("1$1")]},
    )
    _make_packs(root, [pack, "char_empty"])
    _story(
        root,
        "activities/cutin.txt",
        "\n".join(
            [
                f'[CharacterCutin(widgetID="1", name="{pack}")]',
                f'[Character(name="char_empty",name2="{pack}#4$1")]',
                '[name="夏栎"]苦根队长！',
            ]
        ),
    )

    catalog = build_catalog(root)
    assert catalog["characters"][pack]["frequency"] == 2
    assert catalog["characters"][pack]["name"] is None
    assert catalog["characters"][pack]["observedSpeakers"] == [
        {"name": "夏栎", "count": 2}
    ]
    assert catalog["characters"]["char_empty"]["frequency"] == 0
    assert catalog["characters"]["char_empty"]["name"] is None


def test_mapped_pack_uses_prts_name_aliases_and_sort_index(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    packs = ["char_002_amiya_1", "avg_003_kalts_1", "avg_1014_nearl2_1"]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    lines = []
    for pack, speaker in (
        ("char_002_amiya_1", "阿米娅"),
        ("avg_003_kalts_1", "凯尔希"),
        ("avg_1014_nearl2_1", "玛嘉烈"),
    ):
        for _ in range(3):
            lines.extend(_solo_block(pack, speaker))
    _story(root, "activities/mapped.txt", "\n".join(lines) + "\n")

    characters = build_catalog(root, prts_index=_prts_index())["characters"]

    amiya = characters["char_002_amiya_1"]
    assert amiya["name"] == "阿米娅"
    assert amiya["nameSource"] == NAME_SOURCE_PRTS
    assert amiya["aliases"] == []
    assert amiya["sortIndex"] == 17
    assert amiya["charId"] == "char_002_amiya"

    kalts = characters["avg_003_kalts_1"]
    assert kalts["name"] == "凯尔希"
    assert kalts["nameSource"] == NAME_SOURCE_PRTS
    assert kalts["aliases"] == ["凯尔希·思衡托"]
    assert kalts["sortIndex"] == 571

    nearl = characters["avg_1014_nearl2_1"]
    assert nearl["name"] == "耀骑士临光"
    assert nearl["nameSource"] == NAME_SOURCE_PRTS
    assert nearl["aliases"] == ["临光"]
    assert nearl["sortIndex"] == 1205
    assert nearl["observedSpeakers"] == [{"name": "玛嘉烈", "count": 3}]


def test_order_operators_then_npcs_and_serialize_keeps_order() -> None:
    entries = {
        "avg_900_b_1": {"charId": "char_900_b", "sortIndex": 20, "name": "贝塔"},
        "avg_800_a_1": {"charId": "char_800_a", "sortIndex": 10, "name": "阿尔法"},
        "avg_700_a_1": {"charId": "char_700_a", "sortIndex": 10, "name": "阿尔法"},
        "avg_npc_002": {"charId": None, "sortIndex": None, "name": "乙"},
        "avg_npc_001": {"charId": None, "sortIndex": None, "name": "甲"},
        "avg_npc_000": {"charId": None, "sortIndex": None, "name": None},
    }

    ordered = _ordered_characters(entries)

    assert list(ordered) == [
        "avg_700_a_1",
        "avg_800_a_1",
        "avg_900_b_1",
        "avg_npc_002",
        "avg_npc_001",
        "avg_npc_000",
    ]
    data = json.loads(
        serialize_catalog(
            {"schemaVersion": SCHEMA_VERSION, "characters": ordered}
        ).decode("utf-8")
    )
    assert list(data["characters"]) == list(ordered)


def test_unmapped_report_sections() -> None:
    characters = {
        "avg_1014_nearl2_1": {
            "charId": "char_1014_nearl2",
            "name": "玛嘉烈",
            "nameSource": NAME_SOURCE_PRTS,
            "form": "alter",
            "mappingReason": "prts:exact",
        },
        "avg_900_npc_1": {
            "charId": None,
            "name": "凯尔希",
            "nameSource": NAME_SOURCE_LEGACY,
            "form": "base",
            "mappingReason": "no-unique-match",
            "frequency": 4,
        },
        "avg_888_npc_1": {
            "charId": None,
            "name": "阿米娅",
            "nameSource": NAME_SOURCE_SCRIPT,
            "form": "npc",
            "mappingReason": "npc-pack",
            "frequency": 6,
        },
        "avg_npc_001": {
            "charId": None,
            "name": None,
            "nameSource": NAME_SOURCE_NONE,
            "form": "npc",
            "mappingReason": "npc-pack",
        },
        "avg_999_mapped_1": {
            "charId": "char_003_kalts",
            "name": None,
            "nameSource": NAME_SOURCE_NONE,
            "form": "base",
            "mappingReason": "prts:exact",
        },
    }

    report = build_unmapped_report(
        {"schemaVersion": SCHEMA_VERSION, "characters": characters},
        _prts_index(),
    )

    assert report["schemaVersion"] == 2
    assert report["namePolicy"] == {
        "mapped": NAME_SOURCE_PRTS,
        "unmapped": NAME_SOURCE_SCRIPT,
        "prtsStoryIndex": "no-npc-name-table",
    }
    assert report["counts"] == {
        "characters": 5,
        "mapped": 2,
        "unmapped": 3,
        "nonCharacter": 0,
        "unmappedNonNpc": 1,
        "nameNull": 2,
        "suspectedWrongNames": 2,
        "scriptNamesMatchingPrts": 1,
    }
    assert report["nameSourceCounts"] == {
        NAME_SOURCE_PRTS: 1,
        NAME_SOURCE_STORY_INDEX: 0,
        NAME_SOURCE_SCRIPT: 1,
        NAME_SOURCE_LEGACY: 1,
        NAME_SOURCE_OVERRIDE: 0,
        NAME_SOURCE_NONE: 2,
    }
    assert [item["id"] for item in report["unmappedNonNpc"]] == ["avg_900_npc_1"]
    assert [item["id"] for item in report["nameNull"]] == [
        "avg_999_mapped_1",
        "avg_npc_001",
    ]
    reasons = {item["id"]: item["reason"] for item in report["suspectedWrongNames"]}
    assert reasons == {
        "avg_1014_nearl2_1": "mapped-name-differs-from-prts",
        "avg_900_npc_1": "unmapped-uses-prts-character-name",
    }
    assert [item["id"] for item in report["scriptNamesMatchingPrts"]] == [
        "avg_888_npc_1"
    ]


def test_legacy_character_slot_and_numeric_focus() -> None:
    accumulator = CatalogAccumulator()
    first = "avg_050_slot_1"
    second = "avg_051_left_1"
    third = "avg_052_right_1"
    lines: list[str] = []
    for _ in range(2):
        lines.extend(
            [
                f'[Character(slot="m",name="{first}#1$1")]',
                '[name="甲"]台词',
            ]
        )
    for _ in range(2):
        lines.extend(
            [
                f'[Character(name="{second}",name2="{third}",focus=2)]',
                '[name="乙"]台词',
            ]
        )
    lines.append("[charslot]")
    for _ in range(2):
        lines.extend(
            [
                f'[Character(name="{second}",name2="{third}",focus=1)]',
                '[name="丙"]台词',
            ]
        )
    accumulator.absorb("\n".join(lines) + "\n", "activities/legacy")

    assert accumulator.script_names[first] == {"甲": 2}
    assert accumulator.script_names[second] == {"丙": 2}
    assert accumulator.script_names[third] == {"乙": 2}
    assert accumulator.script_name(first) == "甲"
    assert accumulator.script_name(second) == "丙"
    assert accumulator.script_name(third) == "乙"


def test_name_status_splits_unmapped_from_generic() -> None:
    assert name_status_of({"name": "阿米娅", "isGenericNpc": False}) == NAME_STATUS_MAPPED
    assert name_status_of({"name": None, "isGenericNpc": False}) == NAME_STATUS_UNMAPPED
    assert (
        name_status_of({"name": "罗德岛干员", "isGenericNpc": True})
        == NAME_STATUS_GENERIC
    )


def test_name_candidates_report_does_not_write_names(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    non_npc = "avg_486_espumo_1"
    npc = "avg_npc_034"
    generic = "avg_npc_777"
    packs = [non_npc, npc, generic]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    lines: list[str] = []
    for speaker in ("埃内斯托", "埃内斯托", "龙舌兰", "龙舌兰"):
        lines.extend(_solo_block(non_npc, speaker))
    for speaker in ("鼠王", "鼠王", "林", "林"):
        lines.extend(_solo_block(npc, speaker))
    for speaker in ("罗德岛干员", "罗德岛干员", "罗德岛干员", "苦根"):
        lines.extend(_solo_block(generic, speaker))
    _story(root, "activities/candidates.txt", "\n".join(lines) + "\n")

    accumulator = CatalogAccumulator()
    accumulator.absorb("\n".join(lines) + "\n", "activities/candidates")
    catalog = build_catalog(
        root,
        prts_index=_prts_index(),
        stories=(
            accumulator,
            {"fileCount": 1, "totalBytes": 0, "sha256": "sha256:test"},
        ),
    )
    characters = catalog["characters"]

    assert characters[non_npc]["name"] is None
    assert characters[non_npc]["nameStatus"] == NAME_STATUS_UNMAPPED
    assert characters[npc]["name"] is None
    assert characters[npc]["nameStatus"] == NAME_STATUS_UNMAPPED
    assert characters[generic]["name"] == "罗德岛干员"
    assert characters[generic]["nameStatus"] == NAME_STATUS_GENERIC

    report = build_name_candidates(catalog, _prts_index(), accumulator)

    assert report["counts"]["nonNpcUnmapped"] == 1
    assert report["counts"]["highFrequencyNpcs"] == 1
    non_npc_row = report["nonNpcUnmapped"][0]
    assert non_npc_row["packId"] == non_npc
    assert non_npc_row["currentName"] is None
    assert non_npc_row["nameStatus"] == NAME_STATUS_UNMAPPED
    assert [item["name"] for item in non_npc_row["candidates"]] == [
        "埃内斯托",
        "龙舌兰",
    ]
    npc_rows = {item["packId"]: item for item in report["highFrequencyNpcs"]}
    assert list(npc_rows) == [npc]
    assert {item["name"] for item in npc_rows[npc]["candidates"]} == {"鼠王", "林"}
    assert all(
        not is_generic_npc_name(str(item["name"]))
        for item in npc_rows[npc]["candidates"]
    )


@pytest.mark.parametrize(
    ("pack", "expected"),
    [
        ("avg_npc_001", "npc"),
        ("char_empty", "npc"),
        ("char_500_child_1", "child"),
        ("char_002_amiya_summer_2", "outfit"),
        ("avg_437_mizukisummer_1", "outfit"),
        ("avg_1014_nearl2_1", "alter"),
        ("avg_1013_spchen_1", "alter"),
        ("avg_1012_skadisp_1", "alter"),
        ("char_130_doberm_ex", "alter"),
        ("char_002_amiya_1", "base"),
        ("avgnew_112_siege_1", "base"),
        ("avg_6d5_1", "base"),
        ("char_4015_spuria_1", "base"),
        ("avg_284_spot_1", "base"),
        ("mystery", "unknown"),
    ],
)
def test_form_rules(pack: str, expected: str) -> None:
    assert form_of(pack) == expected


@pytest.mark.parametrize(
    ("pack", "entry", "expected_role", "expected_label"),
    [
        (
            "char_003_kalts_1",
            {"charId": "char_003_kalts", "baseCharId": "char_003_kalts", "isAlter": False, "form": "base"},
            PACK_ROLE_OPERATOR,
            STATE_LABEL_REGULAR,
        ),
        (
            "avg_003_kalts_1",
            {"charId": "char_003_kalts", "baseCharId": "char_003_kalts", "isAlter": False, "form": "base"},
            PACK_ROLE_STORY_DEFAULT,
            STATE_LABEL_REGULAR,
        ),
        (
            "avg_003_kalts_n07_1",
            {"charId": "char_003_kalts", "baseCharId": "char_003_kalts", "isAlter": False, "form": "alter"},
            PACK_ROLE_OUTFIT_OR_STATE,
            None,
        ),
        (
            "avg_4046_ebnhlz_1",
            {"charId": "char_4046_ebnhlz", "baseCharId": "char_4046_ebnhlz", "isAlter": False, "form": "base"},
            PACK_ROLE_STORY_DEFAULT,
            STATE_LABEL_REGULAR,
        ),
        (
            "avg_npc_1800",
            {"charId": None, "baseCharId": None, "isAlter": None, "form": "npc"},
            PACK_ROLE_EARLY_NPC,
            STATE_LABEL_EARLY_NPC,
        ),
        (
            "avg_1052_kalts2_1",
            {"charId": "char_1052_kalts2", "baseCharId": "char_003_kalts", "isAlter": True, "form": "alter"},
            PACK_ROLE_ALTER,
            None,
        ),
        (
            "char_002_amiya_summer_2",
            {"charId": "char_002_amiya", "baseCharId": "char_002_amiya", "isAlter": False, "form": "outfit"},
            PACK_ROLE_OUTFIT_OR_STATE,
            "夏装",
        ),
        (
            "char_340_shwaz_2",
            {"charId": "char_340_shwaz", "baseCharId": "char_340_shwaz", "isAlter": False, "form": "base"},
            PACK_ROLE_OUTFIT_OR_STATE,
            "换装",
        ),
        (
            "char_500_child_1",
            {"charId": "char_500_child", "baseCharId": "char_500_child", "isAlter": False, "form": "child"},
            PACK_ROLE_YOUNG_OR_PAST,
            STATE_LABEL_YOUNG,
        ),
        (
            "avg_1037_amiya3_1",
            {
                "charId": "char_1037_amiya3",
                "baseCharId": "char_002_amiya",
                "isAlter": False,
                "form": "alter",
                "forms": [
                    {"charId": "char_1037_amiya3", "profession": "MEDIC"},
                ],
            },
            PACK_ROLE_OUTFIT_OR_STATE,
            "升变（医疗）",
        ),
    ],
)
def test_pack_role_rules(
    pack: str,
    entry: dict,
    expected_role: str,
    expected_label: str | None,
) -> None:
    assert pack_role_of(pack, entry) == expected_role
    assert state_label_of(pack, entry) == expected_label
    assert classify_pack(pack, entry) == (expected_role, expected_label)


def test_catalog_entries_carry_pack_role_and_state_label(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    packs = [
        "char_003_kalts_1",
        "avg_003_kalts_1",
        "avg_4046_ebnhlz_1",
        "avg_npc_001",
    ]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    _story(
        root,
        "activities/roles.txt",
        "\n".join(
            [
                '[Character(name="char_003_kalts_1")]',
                '[name="凯尔希"]台词',
                '[Character(name="avg_003_kalts_1")]',
                '[name="凯尔希"]台词',
                '[Character(name="avg_4046_ebnhlz_1")]',
                '[name="黑键"]台词',
                '[Character(name="avg_npc_001")]',
                '[name="路人"]台词',
            ]
        )
        + "\n",
    )

    catalog = build_catalog(root, prts_index=_prts_index())
    characters = catalog["characters"]

    assert characters["char_003_kalts_1"]["packRole"] == PACK_ROLE_OPERATOR
    assert characters["char_003_kalts_1"]["stateLabel"] == STATE_LABEL_REGULAR
    assert characters["avg_003_kalts_1"]["packRole"] == PACK_ROLE_STORY_DEFAULT
    assert characters["avg_003_kalts_1"]["stateLabel"] == STATE_LABEL_REGULAR
    assert characters["avg_4046_ebnhlz_1"]["packRole"] == PACK_ROLE_STORY_DEFAULT
    assert characters["avg_npc_001"]["packRole"] == PACK_ROLE_EARLY_NPC
    assert characters["avg_npc_001"]["stateLabel"] == STATE_LABEL_EARLY_NPC
    assert characters["char_003_kalts_1"]["form"] == "base"
    assert catalog["sourceVersion"]["counts"]["packRoles"] == {
        PACK_ROLE_OPERATOR: 1,
        PACK_ROLE_STORY_DEFAULT: 2,
        PACK_ROLE_OUTFIT_OR_STATE: 0,
        PACK_ROLE_YOUNG_OR_PAST: 0,
        PACK_ROLE_BATTLE_DAMAGED: 0,
        PACK_ROLE_DISGUISE: 0,
        PACK_ROLE_ALTER: 0,
        PACK_ROLE_EARLY_NPC: 1,
    }
    validate_catalog(catalog, root)


def test_group_root_strips_only_short_variant_suffix() -> None:
    assert group_root("avg_1014_nearl2_1") == "avg_1014_nearl2"
    assert group_root("avg_npc_017_3") == "avg_npc_017"
    assert group_root("avg_npc_001") == "avg_npc_001"
    assert group_root("char_002_amiya_summer_2") == "char_002_amiya_summer"


def test_default_pack_is_group_winner_with_lexical_tiebreak(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    packs = ["char_010_chen_1", "char_010_chen_2", "char_020_tie_1", "char_020_tie_2"]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    for index in range(3):
        _story(root, f"activities/chen{index}.txt", '[Character(name="char_010_chen_1")]')
    _story(root, "activities/chen_x.txt", '[Character(name="char_010_chen_2")]')

    characters = build_catalog(root)["characters"]

    assert characters["char_010_chen_1"]["defaultPack"] == "char_010_chen_1"
    assert characters["char_010_chen_2"]["defaultPack"] == "char_010_chen_1"
    assert characters["char_020_tie_1"]["defaultPack"] == "char_020_tie_1"
    assert characters["char_020_tie_2"]["defaultPack"] == "char_020_tie_1"


def test_missing_pack_is_isolated_without_dead_links(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    present = "avg_present_1"
    absent = "avg_npc_1750_1"
    _write_hubs(root, {present: [_sprite("1$1")], absent: [_sprite("1$1")]})
    _make_packs(root, [present])
    _story(root, "activities/present.txt", f'[Character(name="{present}")]')

    catalog = build_catalog(root)

    assert absent not in catalog["characters"]
    assert [item["id"] for item in catalog["missing"]] == [absent]
    assert all(
        (root / entry["packPath"]).is_dir()
        for entry in catalog["characters"].values()
    )
    assert catalog["characters"][present]["packPath"] == f"4_visual_assets/characters/{present}"


def test_sprites_come_from_hub_with_metadata(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "avg_1014_nearl2_1"
    _write_hubs(
        root,
        {
            pack: [
                _sprite("1$1", alias="normal", alpha="1$[alpha]"),
                _sprite("2$1", alias="smile"),
            ]
        },
    )
    _make_packs(root, [pack])

    entry = build_catalog(root)["characters"][pack]

    assert entry["sprites"] == [
        {"name": "1$1", "alias": "normal", "isWholeBody": False, "alpha": "1$[alpha]"},
        {"name": "2$1", "alias": "smile", "isWholeBody": False, "alpha": None},
    ]


def test_pack_reference_parsing() -> None:
    assert pack_id_from_ref("avg_003_kalts_1#2$1") == "avg_003_kalts_1"
    assert pack_id_from_ref("avg_003_kalts_1") == "avg_003_kalts_1"
    assert pack_id_from_ref("$avatar_amiya") is None
    assert pack_id_from_ref("left") is None
    assert pack_id_from_ref("char_empty") is None


def test_source_version_counts_and_hub_hash(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "char_002_amiya_1"
    _write_hubs(root, {pack: [_sprite("1$1")]})
    _make_packs(root, [pack])
    first = (
        '[Character(name="char_002_amiya_1")]\n[name="阿米娅"]你好\n' * 3
    )
    second = ""
    _story(root, "activities/one.txt", first)
    _story(root, "obt/two.txt", second)

    catalog = build_catalog(root)
    source = catalog["sourceVersion"]

    assert catalog["schemaVersion"] == SCHEMA_VERSION
    assert source["stories"]["fileCount"] == 2
    assert source["stories"]["totalBytes"] == len(first.encode("utf-8"))
    assert source["stories"]["sha256"].startswith("sha256:")
    assert source["hubs"].startswith("sha256:")
    assert source["counts"]["packs"] == 1
    assert source["counts"]["characters"] == 1
    assert source["counts"]["named"] == 1
    assert source["counts"]["idOnly"] == 0
    assert source["counts"]["nameSources"] == {
        NAME_SOURCE_PRTS: 0,
        NAME_SOURCE_SCRIPT: 1,
        NAME_SOURCE_OVERRIDE: 0,
        NAME_SOURCE_NONE: 0,
    }


def test_two_runs_are_byte_identical_and_under_limit(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    packs = ["char_002_amiya_1", "char_empty"]
    _write_hubs(root, {pack: [_sprite("1$1", alpha="1$[alpha]")] for pack in packs})
    _make_packs(root, packs)
    _story(root, "activities/one.txt", '[Character(name="char_002_amiya_1")]\n[name="阿米娅"]')

    first = tmp_path / "a.json"
    second = tmp_path / "b.json"
    write_catalog(assets_root=root, out=first)
    write_catalog(assets_root=root, out=second)

    data = first.read_bytes()
    assert data == second.read_bytes()
    assert data.startswith(b"{\n") and data.endswith(b"\n")
    assert data.count(b"\n") > 1
    assert json.loads(data.decode("utf-8"))["schemaVersion"] == SCHEMA_VERSION


def test_validate_rejects_dead_link(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    pack = "avg_present_1"
    _write_hubs(root, {pack: [_sprite("1$1")]})
    _make_packs(root, [pack])
    catalog = build_catalog(root)
    (root / "4_visual_assets" / "characters" / pack).rmdir()

    with pytest.raises(ValueError):
        validate_catalog(catalog, root)


def test_serialize_rejects_oversize(monkeypatch: pytest.MonkeyPatch) -> None:
    import build_character_catalog as module

    monkeypatch.setattr(module, "MAX_BYTES", 8)
    with pytest.raises(ValueError):
        serialize_catalog({"schemaVersion": 1, "characters": {}})

def _entity_assets(tmp_path: Path) -> tuple[Path, list[str]]:
    root = _assets(tmp_path)
    packs = [
        "char_002_amiya_1",
        "avg_002_amiya_1",
        "avg_888_npc_1",
        "avg_777_npc_1",
        "avg_666_npc_1",
    ]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    lines: list[str] = []
    for pack in ("char_002_amiya_1", "avg_002_amiya_1"):
        for _ in range(3):
            lines.extend(_solo_block(pack, "阿米娅"))
    for _ in range(3):
        lines.extend(_solo_block("avg_888_npc_1", "阿米娅"))
    for _ in range(3):
        lines.extend(_solo_block("avg_777_npc_1", "路人"))
    lines.extend(['[Character(name="avg_666_npc_1")]', "旁白文本"])
    _story(root, "activities/entities.txt", "\n".join(lines) + "\n")
    return root, packs


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("罗德岛干员", True),
        ("整合运动成员", True),
        ("市民", True),
        ("士兵", True),
        ("近卫干员", True),
        ("医疗干员", True),
        ("外勤干员", True),
        ("乌萨斯村民", True),
        ("感染者", True),
        ("神秘人", True),
        ("沉稳的士兵", True),
        ("W小队成员", True),
        ("“海嗣”", True),
        ("阿米娅", False),
        ("凯尔希", False),
        ("陈", False),
        ("侍女艾尔希", False),
        ("管家艾尔希", False),
        ("塔露拉", False),
    ],
)
def test_generic_npc_name_detection(name: str, expected: bool) -> None:
    assert is_generic_npc_name(name) is expected


def test_entities_group_mapped_and_npc_names(tmp_path: Path) -> None:
    root, _packs = _entity_assets(tmp_path)

    catalog = build_catalog(root, prts_index=_prts_index())
    characters = catalog["characters"]
    entities = catalog["entities"]

    assert characters["char_002_amiya_1"]["entityId"] == AMIYA_ENTITY_ID
    assert characters["avg_002_amiya_1"]["entityId"] == AMIYA_ENTITY_ID
    assert characters["char_002_amiya_1"]["canonicalName"] == AMIYA_CANONICAL_NAME
    assert characters["char_002_amiya_1"]["isGenericNpc"] is False

    amiya = entities[AMIYA_ENTITY_ID]
    assert amiya["canonicalName"] == AMIYA_CANONICAL_NAME
    assert amiya["packs"] == [
        "avg_002_amiya_1",
        "avg_888_npc_1",
        "char_002_amiya_1",
    ]
    assert amiya["packRoles"] == {
        "avg_002_amiya_1": PACK_ROLE_STORY_DEFAULT,
        "avg_888_npc_1": PACK_ROLE_EARLY_NPC,
        "char_002_amiya_1": PACK_ROLE_OPERATOR,
    }
    assert "isGenericNpc" not in amiya

    assert characters["avg_888_npc_1"]["entityId"] == AMIYA_ENTITY_ID
    assert characters["avg_888_npc_1"]["canonicalName"] == AMIYA_CANONICAL_NAME
    assert characters["avg_888_npc_1"]["isGenericNpc"] is False
    assert f"{ENTITY_ID_NPC_PREFIX}阿米娅" not in entities

    assert characters["avg_777_npc_1"]["entityId"] == f"{ENTITY_ID_PACK_PREFIX}avg_777_npc_1"
    assert characters["avg_777_npc_1"]["canonicalName"] == "avg_777_npc_1"
    assert characters["avg_777_npc_1"]["isGenericNpc"] is True
    assert characters["avg_777_npc_1"]["nameStatus"] == NAME_STATUS_GENERIC
    assert entities[f"{ENTITY_ID_PACK_PREFIX}avg_777_npc_1"]["isGenericNpc"] is True

    assert characters["avg_666_npc_1"]["entityId"] == f"{ENTITY_ID_PACK_PREFIX}avg_666_npc_1"
    assert characters["avg_666_npc_1"]["isGenericNpc"] is False
    assert characters["avg_666_npc_1"]["nameStatus"] == NAME_STATUS_UNMAPPED

    stats = catalog["sourceVersion"]["counts"]["entityStats"]
    assert stats == {
        "total": 3,
        "crossFamily": 1,
        "generic": 1,
        "maxPacks": 3,
        "maxEntityId": AMIYA_ENTITY_ID,
    }
    assert entity_stats(entities) == stats
    validate_catalog(catalog, root)


def test_generic_or_ambiguous_npc_name_is_not_merged() -> None:
    characters = {
        "char_002_amiya_1": {"charId": "char_002_amiya", "nameSource": NAME_SOURCE_PRTS},
        "avg_npc_001": {"charId": None, "nameSource": NAME_SOURCE_SCRIPT, "name": "感染者"},
        "avg_npc_002": {"charId": None, "nameSource": NAME_SOURCE_SCRIPT, "name": "阿米娅"},
    }
    assignments = {
        "char_002_amiya_1": ["char_002_amiya", "阿米娅", False],
        "avg_npc_001": [f"{ENTITY_ID_NPC_PREFIX}感染者", "感染者", False],
        "avg_npc_002": [f"{ENTITY_ID_NPC_PREFIX}阿米娅", "阿米娅", False],
    }
    _merge_script_named_npcs(characters, assignments)
    assert assignments["avg_npc_001"][0] == f"{ENTITY_ID_NPC_PREFIX}感染者"
    assert assignments["avg_npc_002"][0] == AMIYA_ENTITY_ID

    ambiguous = {
        "char_002_amiya_1": {"charId": "char_002_amiya", "nameSource": NAME_SOURCE_PRTS},
        "char_1001_amiya2_1": {"charId": "char_1001_amiya2", "nameSource": NAME_SOURCE_PRTS},
        "avg_npc_003": {"charId": None, "nameSource": NAME_SOURCE_SCRIPT, "name": "阿米娅"},
    }
    ambiguous_assignments = {
        "char_002_amiya_1": ["char_002_amiya", "阿米娅", False],
        "char_1001_amiya2_1": ["char_1001_amiya2", "阿米娅", False],
        "avg_npc_003": [f"{ENTITY_ID_NPC_PREFIX}阿米娅", "阿米娅", False],
    }
    _merge_script_named_npcs(ambiguous, ambiguous_assignments)
    assert ambiguous_assignments["avg_npc_003"][0] == f"{ENTITY_ID_NPC_PREFIX}阿米娅"


def test_named_npc_only_merges_when_name_entity_is_unique(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    packs = ["char_002_amiya_1", "avg_888_npc_1", "avg_889_npc_1"]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    lines: list[str] = []
    for _ in range(3):
        lines.extend(_solo_block("char_002_amiya_1", "阿米娅"))
    for _ in range(3):
        lines.extend(_solo_block("avg_888_npc_1", "阿米娅"))
    for _ in range(3):
        lines.extend(_solo_block("avg_889_npc_1", "路人"))
    _story(root, "activities/merge.txt", "\n".join(lines) + "\n")

    merged = build_catalog(
        root,
        prts_index=_prts_index(),
        entity_overrides={
            "schemaVersion": 1,
            "merges": [
                {"entityId": AMIYA_ENTITY_ID, "fromEntityId": f"{ENTITY_ID_NPC_PREFIX}阿米娅"}
            ],
            "splits": [],
            "packOverrides": {},
        },
    )
    assert merged["characters"]["avg_888_npc_1"]["entityId"] == AMIYA_ENTITY_ID
    assert merged["characters"]["avg_889_npc_1"]["entityId"] == (
        f"{ENTITY_ID_PACK_PREFIX}avg_889_npc_1"
    )

    with pytest.raises(ValueError):
        build_catalog(
            root,
            prts_index=_prts_index(),
            entity_overrides={
                "schemaVersion": 1,
                "merges": [
                    {"entityId": AMIYA_ENTITY_ID, "fromEntityId": "npc:不存在"}
                ],
                "splits": [],
                "packOverrides": {},
            },
        )


def test_entity_overrides_merges_splits_and_pack_overrides(tmp_path: Path) -> None:
    root, _packs = _entity_assets(tmp_path)
    base = build_catalog(root, prts_index=_prts_index())

    merged = build_catalog(
        root,
        prts_index=_prts_index(),
        entity_overrides={
            "schemaVersion": 1,
            "merges": [
                {"entityId": AMIYA_ENTITY_ID, "packs": ["avg_888_npc_1"]}
            ],
            "splits": [],
            "packOverrides": {},
        },
    )
    assert merged["characters"]["avg_888_npc_1"]["entityId"] == AMIYA_ENTITY_ID
    assert f"{ENTITY_ID_NPC_PREFIX}阿米娅" not in merged["entities"]
    assert merged["characters"]["avg_888_npc_1"]["isGenericNpc"] is False

    split = build_catalog(
        root,
        prts_index=_prts_index(),
        entity_overrides={
            "schemaVersion": 1,
            "merges": [],
            "splits": [
                {
                    "entityId": f"{ENTITY_ID_NPC_PREFIX}阿米娅(异格)",
                    "packs": ["avg_002_amiya_1"],
                }
            ],
            "packOverrides": {},
        },
    )
    assert split["characters"]["avg_002_amiya_1"]["entityId"].endswith("阿米娅(异格)")
    assert split["characters"]["char_002_amiya_1"]["entityId"] == AMIYA_ENTITY_ID
    assert split["characters"]["avg_002_amiya_1"]["isGenericNpc"] is False

    overridden = build_catalog(
        root,
        prts_index=_prts_index(),
        entity_overrides={
            "schemaVersion": 1,
            "merges": [],
            "splits": [],
            "packOverrides": {
                "avg_777_npc_1": {
                    "entityId": f"{ENTITY_ID_NPC_PREFIX}路人甲",
                    "canonicalName": "路人甲",
                    "isGenericNpc": False,
                }
            },
        },
    )
    assert overridden["characters"]["avg_777_npc_1"]["entityId"].endswith("路人甲")
    assert overridden["characters"]["avg_777_npc_1"]["canonicalName"] == "路人甲"
    assert overridden["characters"]["avg_777_npc_1"]["isGenericNpc"] is False

    assert base["characters"]["avg_777_npc_1"]["entityId"] == (
        f"{ENTITY_ID_PACK_PREFIX}avg_777_npc_1"
    )


def test_entity_overrides_template_is_kept_when_exists(tmp_path: Path) -> None:
    path = tmp_path / "overrides" / "character_entities.json"

    assert ensure_entity_overrides_template(path) is True
    template = json.loads(path.read_bytes().decode("utf-8"))
    assert template == {
        "schemaVersion": 1,
        "merges": [],
        "splits": [],
        "packOverrides": {},
    }

    custom = {"schemaVersion": 1, "merges": [{"entityId": "x", "packs": ["y"]}], "splits": [], "packOverrides": {}}
    path.write_text(json.dumps(custom, ensure_ascii=False), encoding="utf-8")
    before = path.read_bytes()

    assert ensure_entity_overrides_template(path) is False
    assert path.read_bytes() == before


def test_amiya_compare_writes_labeled_grid(tmp_path: Path) -> None:
    from PIL import Image

    root, _packs = _entity_assets(tmp_path)
    catalog = build_catalog(root, prts_index=_prts_index())

    layouts: dict[str, object] = {}
    for pack in ("char_002_amiya_1", "avg_002_amiya_1", "avg_888_npc_1"):
        pack_dir = root / "4_visual_assets" / "characters" / pack
        image = Image.new("RGBA", (64, 128), (120, 160, 210, 255))
        image.save(pack_dir / f"T_{pack}.png")
        layouts[pack] = {
            "sprites": [
                {
                    "name": pack,
                    "isBody": True,
                    "bbox": [0, 0, 64, 128],
                }
            ]
        }

    out = tmp_path / "entities" / "char_002_amiya_compare.png"
    result = build_amiya_compare(catalog, root, out, layouts=layouts)

    assert result["cells"] == 3
    assert result["totalPacks"] == 3
    assert result["omitted"] == 0
    assert out.is_file()
    with Image.open(out) as image:
        assert (result["width"], result["height"]) == image.size
    assert result["width"] > 0 and result["height"] > 0


def test_name_overrides_win_and_passthrough(tmp_path: Path) -> None:
    root = _assets(tmp_path)
    named = "avg_486_espumo_1"
    generic = "char_016_medic"
    packs = [named, generic]
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in packs})
    _make_packs(root, packs)
    _story(
        root,
        "activities/names.txt",
        f'[Character(name="{named}")]\n旁白\n'
        f'[Character(name="{generic}")]\n旁白\n',
    )
    override_path = tmp_path / "overrides" / "character_names.json"
    override_path.parent.mkdir(parents=True)
    override_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "names": {
                    named: {
                        "name": "龙舌兰",
                        "extraAliases": ["埃内斯托", "Tequila"],
                        "archetypeTags": [],
                        "source": "prts-wiki+script_solo_focus",
                        "confidence": "high",
                    },
                    generic: {
                        "extraAliases": [],
                        "archetypeTags": ["Medic", "医疗干员"],
                        "generic": True,
                        "source": "script-observed-archetype",
                        "confidence": "high",
                    },
                },
                "uncertain": [],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    name_overrides = _load_name_overrides(override_path)

    catalog = build_catalog(root, name_overrides=name_overrides)
    characters = catalog["characters"]

    named_entry = characters[named]
    assert named_entry["name"] == "龙舌兰"
    assert named_entry["nameSource"] == NAME_SOURCE_OVERRIDE
    assert named_entry["nameStatus"] == NAME_STATUS_MAPPED
    assert named_entry["extraAliases"] == ["Tequila", "埃内斯托"]
    assert named_entry["archetypeTags"] == []

    generic_entry = characters[generic]
    assert generic_entry["name"] is None
    assert generic_entry["nameSource"] == NAME_SOURCE_OVERRIDE
    assert generic_entry["isGenericNpc"] is True
    assert generic_entry["nameStatus"] == NAME_STATUS_GENERIC
    assert generic_entry["archetypeTags"] == ["Medic", "医疗干员"]
    assert catalog["sourceVersion"]["counts"]["nameOverrides"] == 2
    validate_catalog(catalog, root)


def test_non_character_override_is_excluded_from_entities_and_unmapped_pools(
    tmp_path: Path,
) -> None:
    root = _assets(tmp_path)
    non_character = "avg_6d5_1"
    normal = "avg_100_story_1"
    _write_hubs(root, {pack: [_sprite("1$1")] for pack in (non_character, normal)})
    _make_packs(root, [non_character, normal])
    _story(
        root,
        "activities/level_act6d5_st01.txt",
        f'[Character(name="{non_character}")]\n旁白\n',
    )
    _story(root, "activities/other.txt", f'[Character(name="{normal}")]\n旁白\n')
    override_path = tmp_path / "overrides" / "character_names.json"
    override_path.parent.mkdir(parents=True)
    override_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "names": {
                    non_character: {
                        "nonCharacter": True,
                        "assetKind": "cg_or_bg",
                        "extraAliases": [],
                        "archetypeTags": [],
                        "note": "误放进立绘目录的 CG/背景。",
                        "source": "manual-visual-audit",
                        "confidence": "high",
                    }
                },
                "uncertain": [],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    catalog = build_catalog(root, name_overrides=_load_name_overrides(override_path))
    entry = catalog["characters"][non_character]

    assert entry["name"] is None
    assert entry["nameStatus"] == NAME_STATUS_NON_CHARACTER
    assert entry["nonCharacter"] is True
    assert entry["assetKind"] == "cg_or_bg"
    assert entry["isGenericNpc"] is False
    assert "entityId" not in entry
    assert "canonicalName" not in entry
    entity_packs = {
        pack
        for entity in catalog["entities"].values()
        for pack in entity["packs"]
    }
    assert non_character not in entity_packs

    counts = catalog["sourceVersion"]["counts"]
    assert counts["nonCharacter"] == 1
    assert counts["unmapped"] == 1
    assert counts["nameStatus"] == {
        "mapped": 0,
        "unmapped": 1,
        "generic": 0,
        "non_character": 1,
    }

    report = build_unmapped_report(catalog, None)
    assert report["counts"]["nonCharacter"] == 1
    assert non_character not in {
        item["id"] for item in report["unmappedNonNpc"]
    }
    assert non_character not in {item["id"] for item in report["nameNull"]}
    assert report["nameStatusCounts"][NAME_STATUS_NON_CHARACTER] == 1

    candidates = build_name_candidates(catalog, None, CatalogAccumulator())
    candidate_ids = {
        item["packId"] for item in candidates["nonNpcUnmapped"]
    } | {item["packId"] for item in candidates["highFrequencyNpcs"]}
    assert non_character not in candidate_ids
    validate_catalog(catalog, root)


def test_non_character_override_requires_asset_kind(tmp_path: Path) -> None:
    override_path = tmp_path / "character_names.json"
    override_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "names": {
                    "avg_6d5_1": {
                        "nonCharacter": True,
                        "source": "manual",
                        "confidence": "high",
                    }
                },
                "uncertain": [],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    with pytest.raises(ValueError):
        _load_name_overrides(override_path)


def test_name_overrides_merge_named_pack_into_unique_entity(tmp_path: Path) -> None:
    root, _packs = _entity_assets(tmp_path)

    catalog = build_catalog(
        root,
        prts_index=_prts_index(),
        name_overrides={
            "avg_666_npc_1": {
                "name": "阿米娅",
                "extraAliases": [],
                "archetypeTags": [],
                "generic": False,
                "source": "manual",
                "confidence": "high",
                "url": None,
            }
        },
    )

    entry = catalog["characters"]["avg_666_npc_1"]
    assert entry["name"] == "阿米娅"
    assert entry["nameSource"] == NAME_SOURCE_OVERRIDE
    assert entry["entityId"] == AMIYA_ENTITY_ID
    validate_catalog(catalog, root)


def test_name_overrides_reject_unknown_pack_and_bad_schema(tmp_path: Path) -> None:
    override_path = tmp_path / "character_names.json"
    override_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "names": {
                    "avg_npc_999": {
                        "name": "甲",
                        "source": "manual",
                        "confidence": "high",
                    }
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    bad_path = tmp_path / "bad.json"
    bad_path.write_text(
        json.dumps({"schemaVersion": 2, "names": {}}), encoding="utf-8"
    )

    with pytest.raises(ValueError):
        _load_name_overrides(bad_path)
    with pytest.raises(ValueError):
        build_catalog(
            _assets(tmp_path),
            name_overrides={
                "avg_npc_missing": {
                    "name": "甲",
                    "extraAliases": [],
                    "archetypeTags": [],
                    "generic": False,
                    "source": "manual",
                    "confidence": "high",
                    "url": None,
                }
            },
        )


def test_serialize_keeps_entities_pretty_printed(tmp_path: Path) -> None:
    root, _packs = _entity_assets(tmp_path)
    out = tmp_path / "catalog.json"
    catalog, _size = write_catalog(
        assets_root=root,
        out=out,
        prts_index=_prts_index(),
    )

    raw = out.read_bytes()
    assert raw.startswith(b"{\n") and raw.endswith(b"\n")
    assert b'\n  "entities": {' in raw
    assert json.loads(raw.decode("utf-8"))["entities"] == catalog["entities"]
