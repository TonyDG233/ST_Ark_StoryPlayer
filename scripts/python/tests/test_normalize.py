from __future__ import annotations

from arkpipe.normalize import (
    fold_width,
    is_probable_pack,
    normalize_id,
    normalize_name,
    split_sprite,
    strip_dollar,
)


def test_normalize_id_folds_case_and_strips_dollar():
    assert normalize_id("$AVG_003_KALTS_1") == "avg_003_kalts_1"
    assert normalize_id("  AvG_X  ") == "avg_x"
    assert normalize_id(normalize_id("$ABC")) == "abc"


def test_fold_width_maps_fullwidth_ascii_and_ideographic_space():
    assert fold_width("ＡＢＣ１２３") == "abc123".upper()
    assert fold_width("a\u3000b") == "a b"
    assert fold_width("中文１２") == "中文12"


def test_normalize_name_collapses_whitespace_and_is_idempotent():
    assert normalize_name("  阿  米  娅 ") == "阿 米 娅"
    once = normalize_name("ＫＥＬＳＩ")
    assert once == normalize_name(once)
    assert normalize_name("ABC") == "abc"


def test_split_sprite_parses_levels_and_rejects_non_ids():
    ref = split_sprite("AVG_4081_WARMY_1#3$2")
    assert ref is not None
    assert (ref.pack, ref.diff, ref.sub) == ("avg_4081_warmy_1", 3, 2)
    assert ref.combo == "avg_4081_warmy_1#3$2"
    assert ref.diff_key == "avg_4081_warmy_1#3"
    plain = split_sprite("char_002_amiya")
    assert plain is not None and plain.combo == ""
    assert split_sprite("left") is None
    assert split_sprite("greenscreen_bg") is None
    assert split_sprite("") is None


def test_pack_filter_and_dollar_strip_are_stable():
    assert strip_dollar("$key") == "key"
    assert strip_dollar("key") == "key"
    assert is_probable_pack("avg_npc_1") is True
    assert is_probable_pack("") is False
    assert is_probable_pack("RIGHT") is False
