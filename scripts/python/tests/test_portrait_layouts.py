"""``build_portrait_layouts`` 的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json
import urllib.error
from io import BytesIO

from PIL import Image, ImageDraw

from build_portrait_layouts import (
    ALPHA_CHECK_SPRITES,
    CHECK_LOCAL_PACKS,
    CHECK_ONLINE_PACKS,
    GEOMETRY_BBOX_K,
    GEOMETRY_POS_SIZE,
    ONLINE_BBOX_SOURCE,
    ONLINE_MISSING_SCHEMA_VERSION,
    ONLINE_PORTRAIT_TEMPLATE,
    PRTS_SOURCE,
    QA_PACKS,
    SCHEMA_VERSION,
    build_online_check,
    build_table,
    cleanup_online_tmp,
    composite_face,
    diff_square_crop_box,
    encode_online_name,
    face_composite_diff,
    face_padded_crop_box,
    face_stage_box,
    head_diff_crop_boxes,
    head_fallback_box,
    generate,
    head_closeup_box,
    is_base_sprite_name,
    is_body_sprite,
    load_catalog_names,
    mask_candidates,
    online_base,
    online_portrait_url,
    pack_stem,
    pos_size_geometry,
    render_face_composite,
    render_face_crops,
    render_qa,
    select_check_packs,
    serialize,
    texture_candidates,
    visible_diff_bbox,
    write_online_check,
)


def _sprite(
    name: str,
    alpha: str | None = None,
    alias: str = "",
    whole: bool = False,
) -> dict:
    return {"sprite": name, "alphaTex": alpha, "alias": alias, "isWholeBody": whole}


def _hub(
    sprites: list[dict],
    *,
    face_pos: tuple[float, float] = (0.0, 0.0),
    face_size: tuple[float, float] = (0.0, 0.0),
) -> dict:
    return {
        "kind": "AVGCharacterSpriteHubGroup",
        "groups": [
            {
                "facePos": {"x": face_pos[0], "y": face_pos[1], "z": 0.0},
                "faceSize": {"x": face_size[0], "y": face_size[1]},
                "sprites": sprites,
            }
        ],
    }


def _rgba(path: Path, size: tuple[int, int], rect: tuple[int, int, int, int] | None) -> None:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    if rect is not None:
        ImageDraw.Draw(image).rectangle(rect, fill=(200, 180, 160, 255))
    image.save(path)


def _mask(path: Path, size: tuple[int, int], rect: tuple[int, int, int, int] | None) -> None:
    image = Image.new("L", size, 0)
    if rect is not None:
        ImageDraw.Draw(image).rectangle(rect, fill=255)
    image.save(path)


def _pack(root: Path, name: str) -> Path:
    directory = root / name
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _write_hubs(path: Path, payload: dict) -> Path:
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


def test_texture_and_mask_candidate_names() -> None:
    assert texture_candidates("1$1") == ["T_1_1.png"]
    assert texture_candidates("2$2.png") == ["T_2_2.png.png"]
    assert mask_candidates("1$1", "1$[alpha]") == [
        "T_1_[alpha].png",
        "T_1_1[alpha].png",
        "T_1[alpha].png",
    ]
    assert mask_candidates("1", "alpha") == ["T_alpha.png", "T_1[alpha].png"]
    assert mask_candidates("7$3", None) == [
        "T_7_3[alpha].png",
        "T_7_[alpha].png",
        "T_7[alpha].png",
    ]


def test_body_sprite_predicate() -> None:
    assert pack_stem("avg_x_1") == "avg_x"
    assert is_body_sprite("avg_x_1", "T_avg_x_1_1.png", False) is True
    assert is_body_sprite("avg_x_1", "T_1_1.png", False) is False
    assert is_body_sprite("avg_x_1", "T_1_1.png", True) is True
    assert is_body_sprite("p200", "T_p200.png", False) is True


def test_bbox_from_own_alpha_and_geometry(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p200")
    _rgba(directory / "T_p200.png", (200, 200), (10, 20, 60, 150))

    hubs = {"p200": _hub([_sprite("p200")])}
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    sprite = table["layout"]["portraits"]["p200"]["sprites"][0]

    assert sprite["bbox"] == [10, 20, 61, 151]
    assert sprite["rawWidth"] == 200 and sprite["rawHeight"] == 200
    assert sprite["bboxNorm"] == [0.05, 0.1, 0.305, 0.755]

    scale = table["scale"]
    assert scale == round(680 / 131, 6)
    assert sprite["width"] == round(200 * scale, 2)
    assert sprite["height"] == round(200 * scale, 2)
    assert sprite["left"] == round(-((10 + 61) / 2) * scale, 2)
    assert sprite["top"] == round(720 - 151 * scale, 2)


def test_alpha_mask_overrides_base_alpha(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p100")
    _rgba(directory / "T_p100.png", (100, 100), (0, 0, 99, 99))
    _mask(directory / "T_p100[alpha].png", (100, 100), (30, 40, 69, 79))

    hubs = {"p100": _hub([_sprite("p100", alpha="p100[alpha]")])}
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    sprite = table["layout"]["portraits"]["p100"]["sprites"][0]

    assert sprite["bbox"] == [30, 40, 70, 80]
    assert sprite["isBody"] is True


def test_alpha_mask_fallback_by_same_name(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "avg_y_1")
    _rgba(directory / "T_y_2.png", (64, 64), (0, 0, 63, 63))
    _mask(directory / "T_y_2[alpha].png", (64, 64), (4, 8, 11, 31))

    hubs = {"avg_y_1": _hub([_sprite("y_2"), _sprite("avg_y_1")])}
    _rgba(directory / "T_avg_y_1.png", (128, 128), (0, 0, 127, 127))

    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    sprites = {s["name"]: s for s in table["layout"]["portraits"]["avg_y_1"]["sprites"]}
    assert sprites["y_2"]["bbox"] == [4, 8, 12, 32]
    assert sprites["y_2"]["isBody"] is False


def test_scale_uses_body_sprites_only(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    for name, size in (("p100", 100), ("p200", 200), ("p300", 300)):
        directory = _pack(chars, name)
        _rgba(directory / f"T_{name}.png", (size, size), (0, 0, size - 1, size - 1))
    piece_dir = _pack(chars, "p400")
    _rgba(piece_dir / "T_p400.png", (400, 400), (0, 0, 399, 399))
    _rgba(piece_dir / "T_1_1.png", (40, 40), (0, 0, 39, 39))

    hubs = {
        "p100": _hub([_sprite("p100")]),
        "p200": _hub([_sprite("p200")]),
        "p300": _hub([_sprite("p300")]),
        "p400": _hub([_sprite("p400"), _sprite("1$1")]),
    }
    table = build_table(hubs, chars, hubs_sha256="sha256:test")

    # 主体高度中位数 = median([100, 200, 300, 400]) = 250 → K = 680 / 250 = 2.72
    assert table["scale"] == 2.72
    assert table["layout"]["portraits"]["p200"]["sprites"][0]["height"] == round(200 * 2.72, 2)

    # 去掉 400 的主体后中位数仍为 200 → 3.4；碎片 40 不参与
    hubs.pop("p400")
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    assert table["scale"] == 3.4
    assert table["layout"]["portraits"]["p200"]["sprites"][0]["height"] == 680.0


def test_face_is_one_to_one_base_texture(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p512")
    _rgba(directory / "T_p512.png", (512, 512), (0, 0, 99, 99))

    hubs = {
        "p512": _hub(
            [_sprite("p512")],
            face_pos=(100.0, 50.0),
            face_size=(200.0, 400.0),
        )
    }
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    sprite = table["layout"]["portraits"]["p512"]["sprites"][0]

    # facePos/faceSize 是基体贴图自身像素坐标，1:1，不再做 rawWidth/1024 缩放。
    assert sprite["face"] == [100.0, 50.0, 300.0, 450.0]


def test_face_is_null_when_size_not_positive(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p10")
    _rgba(directory / "T_p10.png", (10, 10), (0, 0, 9, 9))

    hubs = {"p10": _hub([_sprite("p10")], face_pos=(-1.0, -1.0), face_size=(0.0, 0.0))}
    table = build_table(hubs, chars, hubs_sha256="sha256:test")

    assert table["layout"]["portraits"]["p10"]["sprites"][0]["face"] is None


def test_face_only_on_group_base_sprite(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "avg_face_1")
    _rgba(directory / "T_avg_face_1_1.png", (100, 100), (0, 0, 99, 99))
    _rgba(directory / "T_1_1.png", (20, 20), (0, 0, 19, 19))
    _rgba(directory / "T_2_1.png", (20, 20), (0, 0, 19, 19))

    hubs = {
        "avg_face_1": _hub(
            [_sprite("1$1"), _sprite("2$1"), _sprite("avg_face_1$1")],
            face_pos=(10.0, 20.0),
            face_size=(30.0, 40.0),
        )
    }
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    sprites = {sprite["name"]: sprite for sprite in table["layout"]["portraits"]["avg_face_1"]["sprites"]}

    assert is_base_sprite_name("avg_face_1", "avg_face_1$1") is True
    assert is_base_sprite_name("avg_face_1", "1$1") is False
    assert sprites["avg_face_1$1"]["face"] == [10.0, 20.0, 40.0, 60.0]
    assert sprites["1$1"]["face"] is None
    assert sprites["2$1"]["face"] is None


def test_pos_size_formula_and_qa_face_box() -> None:
    geometry = pos_size_geometry({"x": 0.0, "y": 180.0}, {"x": 890.0, "y": 890.0})
    assert geometry == {"width": 890.0, "height": 890.0, "left": -445.0, "top": 95.0}

    # avg_003_kalts_1：基体 1280²，faceRect=（551,62,136,181）
    kalts = {
        **geometry,
        "rawWidth": 1280,
        "rawHeight": 1280,
        "face": [551, 62, 687, 243],
    }
    box = face_stage_box(kalts)
    assert box is not None
    assert abs(box[0] - (-61.8828125)) < 1e-6
    assert abs(box[1] - 138.109375) < 1e-6
    assert abs(box[2] - 32.6796875) < 1e-6
    assert abs(box[3] - 263.9609375) < 1e-6
    qa = [box[0] + 640, box[1], box[2] + 640, box[3]]
    assert round(qa[0]) == 578 and round(qa[2]) == 673
    assert round(qa[1]) == 138 and round(qa[3]) == 264

    # avg_007_closre_1：pos=(-20,165)、size=860²、基体 1024²、faceRect=（505,22,142,143）
    closre = {
        **pos_size_geometry({"x": -20.0, "y": 165.0}, {"x": 860.0, "y": 860.0}),
        "rawWidth": 1024,
        "rawHeight": 1024,
        "face": [505, 22, 647, 165],
    }
    cbox = face_stage_box(closre)
    assert cbox is not None
    assert round(cbox[0] + 640) == 614 and round(cbox[2] + 640) == 733
    assert round(cbox[1]) == 143 and round(cbox[3]) == 264

    # avg_1014_nearl2_1：pos=(-50,170)、size=1200²、基体 1024²、faceRect=（579,152,63,49）
    nearl = {
        **pos_size_geometry({"x": -50.0, "y": 170.0}, {"x": 1200.0, "y": 1200.0}),
        "rawWidth": 1024,
        "rawHeight": 1024,
        "face": [579, 152, 642, 201],
    }
    nbox = face_stage_box(nearl)
    assert nbox is not None
    assert round(nbox[0] + 640) == 669 and round(nbox[2] + 640) == 742
    assert round(nbox[1]) == 128 and round(nbox[3]) == 186


def test_missing_directory_texture_and_empty_pixels(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p10")
    _rgba(directory / "T_p10.png", (10, 10), (0, 0, 9, 9))
    _rgba(directory / "T_blank.png", (10, 10), None)

    hubs = {
        "gone_1": _hub([_sprite("gone_1")]),
        "p10": _hub([_sprite("p10"), _sprite("absent"), _sprite("blank")]),
    }
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    missing = {
        (entry["id"], entry["sprite"]): entry for entry in table["missing"]["missing"]
    }

    assert missing[("gone_1", "gone_1")]["reason"] == "missing_directory"
    assert missing[("p10", "absent")]["reason"] == "missing_texture"
    assert missing[("p10", "absent")]["tried"] == ["T_absent.png"]
    assert missing[("p10", "blank")]["reason"] == "no_visible_pixels"
    assert "gone_1" not in table["layout"]["portraits"]
    assert table["missing"]["counts"]["missingSprites"] == 3
    assert table["missing"]["counts"]["missingPacks"] == 1


def test_placeholder_sprite_zero_is_reported(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    _pack(chars, "npc_1")
    body_dir = _pack(chars, "npc_2")
    _rgba(body_dir / "T_npc_2.png", (32, 32), (0, 0, 31, 31))

    hubs = {
        "npc_1": _hub([{"sprite": 0, "alphaTex": None, "alias": "", "isWholeBody": True}]),
        "npc_2": _hub([_sprite("npc_2")]),
    }
    table = build_table(hubs, chars, hubs_sha256="sha256:test")

    reasons = {(entry["id"], entry["reason"]) for entry in table["missing"]["missing"]}
    assert ("npc_1", "placeholder_sprite") in reasons
    assert "npc_1" not in table["layout"]["portraits"]
    assert "npc_2" in table["layout"]["portraits"]


def _sample_tree(tmp_path: Path) -> tuple[Path, Path]:
    chars = tmp_path / "characters"
    directory = _pack(chars, "avg_z_1")
    _rgba(directory / "T_avg_z_1_1.png", (64, 64), (8, 8, 55, 55))
    _rgba(directory / "T_2_1.png", (32, 32), (0, 0, 31, 31))
    hubs = _write_hubs(
        tmp_path / "hubs.json",
        {
            "avg_z_1": _hub(
                [_sprite("avg_z_1$1", alias="normal"), _sprite("2$1")],
                face_pos=(8.0, 12.0),
                face_size=(16.0, 18.0),
            )
        },
    )
    return hubs, chars


def test_generate_is_idempotent_and_laid_out_schema(tmp_path: Path) -> None:
    hubs, chars = _sample_tree(tmp_path)
    first_layout, first_missing, _records = generate(
        hubs, chars, tmp_path / "a.json", tmp_path / "a-missing.json"
    )
    second_layout, second_missing, _ = generate(
        hubs, chars, tmp_path / "b.json", tmp_path / "b-missing.json"
    )

    assert (tmp_path / "a.json").read_bytes() == (tmp_path / "b.json").read_bytes()
    assert (tmp_path / "a-missing.json").read_bytes() == (tmp_path / "b-missing.json").read_bytes()
    assert first_layout == second_layout and first_missing == second_missing

    payload = json.loads((tmp_path / "a.json").read_text(encoding="utf-8"))
    assert payload["schemaVersion"] == SCHEMA_VERSION
    assert payload["sourceVersion"]["hubsSha256"].startswith("sha256:")
    assert payload["sourceVersion"]["charactersDirCount"] == 1
    assert round(payload["layoutScaleK"], 6) == payload["layoutScaleK"]

    record = payload["portraits"]["avg_z_1"]["sprites"][0]
    assert record["name"] == "avg_z_1$1" and record["alias"] == "normal"
    assert record["isWholeBody"] is False and record["isBody"] is True
    assert record["face"] == [8.0, 12.0, 24.0, 30.0]
    patch = payload["portraits"]["avg_z_1"]["sprites"][1]
    assert patch["name"] == "2$1" and patch["face"] is None


def test_output_has_no_absolute_paths_or_backslashes(tmp_path: Path) -> None:
    hubs, chars = _sample_tree(tmp_path)
    generate(hubs, chars, tmp_path / "out.json", tmp_path / "missing.json")
    text = (tmp_path / "out.json").read_text(encoding="utf-8")

    assert "\\" not in text
    assert "C:/" not in text
    assert "/home/" not in text
    assert "file://" not in text
    assert "../" not in text


def test_serialize_is_multiline_and_ends_with_newline() -> None:
    data = serialize({"b": 1, "a": [1, 2]})
    assert data.startswith(b"{\n") and data.endswith(b"\n")
    assert data.count(b"\n") > 1
    assert json.loads(data.decode("utf-8")) == {"a": [1, 2], "b": 1}


def test_serialize_uses_two_space_indent() -> None:
    data = serialize({"bbox": [1, 2, 3, 4]})
    assert b'\n  "bbox": [\n    1,\n    2,\n    3,\n    4\n  ]' in data


def test_duplicate_entries_collapse_only_when_identical(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p50")
    _rgba(directory / "T_p50.png", (50, 50), (0, 0, 49, 49))

    hubs = {
        "p50": _hub(
            [
                _sprite("p50", alias="normal"),
                _sprite("p50", alias="normal"),
                _sprite("p50", alias="angry"),
            ]
        )
    }
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    sprites = table["layout"]["portraits"]["p50"]["sprites"]

    assert [sprite["alias"] for sprite in sprites] == ["normal", "angry"]


def test_layout_has_no_size_cap(tmp_path: Path) -> None:
    hubs, chars = _sample_tree(tmp_path)
    layout, missing, _records = generate(
        hubs, chars, tmp_path / "out.json", tmp_path / "missing.json"
    )
    assert (tmp_path / "out.json").stat().st_size > 0
    assert layout and missing


def test_render_qa_smoke(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p60")
    _rgba(directory / "T_p60.png", (60, 60), (5, 5, 54, 54))

    hubs = {"p60": _hub([_sprite("p60")], face_pos=(0.0, 0.0), face_size=(32.0, 32.0))}
    table = build_table(hubs, chars, hubs_sha256="sha256:test")

    records = []
    for record in table["records"]:
        item = dict(record)
        item["base_path"] = str(directory / record["texture"])
        item["mask_path"] = None
        records.append(item)

    out = render_qa(
        table["layout"],
        records,
        tmp_path / "qa.png",
        packs=(("p60", "smoke"),),
        names={"p60": "测试角色"},
    )
    assert out.is_file() and out.stat().st_size > 0


def _prepared_records(
    table: dict, characters_dir: Path, pack: str
) -> list[dict]:
    records = []
    for record in table["records"]:
        item = dict(record)
        item["base_path"] = str(characters_dir / pack / record["texture"])
        item["mask_path"] = (
            str(characters_dir / pack / record["mask"]) if record["mask"] else None
        )
        records.append(item)
    return records


def test_zero_face_whole_body_variants_use_pos_size(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "avg_amiya_1")
    for name in ("avg_amiya_1", "avg_amiya_2", "avg_amiya_3"):
        _rgba(directory / f"T_{name}.png", (100, 100), (0, 0, 99, 99))

    hubs = {
        "avg_amiya_1": _hub(
            [_sprite("avg_amiya_1"), _sprite("avg_amiya_2"), _sprite("avg_amiya_3")],
            face_pos=(-1.0, -1.0),
            face_size=(0.0, 0.0),
        )
    }
    character = {
        "avg_amiya_1": {
            "pos": {"x": 10.0, "y": 100.0},
            "size": {"x": 600.0, "y": 700.0},
            "groups": [],
            "array": [
                {"name": "avg_amiya_1", "alias": "", "group": -1},
                {"name": "avg_amiya_2", "alias": "", "group": -1},
                {"name": "avg_amiya_3", "alias": "", "group": -1},
            ],
        }
    }
    table = build_table(
        hubs, chars, hubs_sha256="sha256:test", online_character=character
    )
    entry = table["layout"]["portraits"]["avg_amiya_1"]

    assert entry["geometrySource"] == GEOMETRY_POS_SIZE
    assert entry["bodySprite"] == "avg_amiya_1"
    for sprite in entry["sprites"]:
        assert sprite["face"] is None
        assert sprite["geometrySource"] == GEOMETRY_POS_SIZE
        assert sprite["width"] == 600.0 and sprite["height"] == 700.0
        assert sprite["left"] == -290.0 and sprite["top"] == 270.0


def test_fallback_bbox_k_when_no_pos_size(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p70")
    _rgba(directory / "T_p70.png", (70, 70), (5, 5, 64, 64))

    hubs = {"p70": _hub([_sprite("p70")], face_pos=(2.0, 3.0), face_size=(10.0, 12.0))}
    table = build_table(hubs, chars, hubs_sha256="sha256:test")
    entry = table["layout"]["portraits"]["p70"]

    assert entry["geometrySource"] == GEOMETRY_BBOX_K
    assert entry["sprites"][0]["geometrySource"] == GEOMETRY_BBOX_K
    assert entry["sprites"][0]["face"] == [2.0, 3.0, 12.0, 15.0]


def test_qa_packs_have_no_hardcoded_swire() -> None:
    import build_portrait_layouts

    source = Path(build_portrait_layouts.__file__).read_text(encoding="utf-8")
    assert "Swire" not in source
    assert all("swire" not in tag.lower() for _pack, tag in QA_PACKS)


def test_load_catalog_names(tmp_path: Path) -> None:
    catalog = tmp_path / "character_catalog.json"
    catalog.write_text(
        json.dumps(
            {"characters": {"avg_1013_SpChen_1": {"name": "假日威龙陈"}}},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    names = load_catalog_names(catalog)
    assert names["avg_1013_SpChen_1"] == "假日威龙陈"
    assert names["avg_1013_spchen_1"] == "假日威龙陈"
    assert load_catalog_names(tmp_path / "missing.json") == {}


def test_render_face_composite_and_crops_smoke(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "avg_prev_1")
    _rgba(directory / "T_avg_prev_1_1.png", (200, 200), (0, 0, 199, 199))
    _rgba(directory / "T_1_1.png", (40, 40), (5, 5, 34, 34))

    hubs = {
        "avg_prev_1": _hub(
            [_sprite("1$1"), _sprite("avg_prev_1$1")],
            face_pos=(50.0, 40.0),
            face_size=(40.0, 50.0),
        )
    }
    character = {
        "avg_prev_1": {
            "pos": {"x": 0.0, "y": 100.0},
            "size": {"x": 600.0, "y": 600.0},
            "groups": [],
            "array": [{"name": "1$1", "alias": "normal", "group": 0}],
        }
    }
    table = build_table(
        hubs, chars, hubs_sha256="sha256:test", online_character=character
    )
    records = _prepared_records(table, chars, "avg_prev_1")

    composite = render_face_composite(
        table["layout"],
        records,
        tmp_path / "composite.png",
        targets=(("avg_prev_1", "预览角色"),),
    )
    crops = render_face_crops(
        table["layout"],
        records,
        tmp_path / "crops.png",
        names={"avg_prev_1": "预览角色"},
        targets=(("avg_prev_1", "预览角色", "face"),),
    )
    assert composite.is_file() and composite.stat().st_size > 0
    assert crops.is_file() and crops.stat().st_size > 0


def test_face_composite_diff_only_inside_face_rect() -> None:
    base = Image.new("RGBA", (120, 120), (20, 30, 40, 255))
    patch = Image.new("RGBA", (30, 30), (220, 120, 80, 255))
    face = [40.0, 50.0, 70.0, 80.0]

    composite = composite_face(base, patch, face)
    stats = face_composite_diff(base, composite, face)

    assert composite.size == base.size
    assert stats["outsideChanged"] == 0
    assert stats["insideChanged"] > 0
    bbox = stats["diffBBox"]
    assert bbox is not None
    assert bbox[0] >= 40 and bbox[1] >= 50 and bbox[2] <= 70 and bbox[3] <= 80


def test_face_padded_crop_box_min_200_and_below_face() -> None:
    for face in ([536, 172, 602, 225], [579, 152, 642, 201]):
        box = face_padded_crop_box(face, (1024, 1024))
        width = box[2] - box[0]
        height = box[3] - box[1]
        assert width >= 200 and height >= 200
        assert box[0] <= face[0] and box[1] <= face[1]
        assert box[2] >= face[2] and box[3] >= face[3]
        # 至少按 25% face 高度向下扩，覆盖嘴/下巴
        assert box[3] - face[3] >= 0.25 * (face[3] - face[1])
        assert abs(((box[0] + box[2]) / 2) - ((face[0] + face[2]) / 2)) <= 2
        assert abs(((box[1] + box[3]) / 2) - ((face[1] + face[3]) / 2)) <= 2


def test_visible_diff_bbox_ignores_transparent_noise() -> None:
    base = Image.new("RGBA", (120, 120), (10, 20, 30, 0))
    variant = Image.new("RGBA", (120, 120), (200, 30, 40, 0))
    draw_base = ImageDraw.Draw(base)
    draw_variant = ImageDraw.Draw(variant)
    draw_base.rectangle([10, 10, 90, 90], fill=(100, 120, 140, 255))
    draw_variant.rectangle([10, 10, 90, 90], fill=(100, 120, 140, 255))
    draw_variant.rectangle([40, 45, 55, 60], fill=(240, 80, 70, 255))

    box = visible_diff_bbox(base, variant)
    assert box is not None
    assert 40 <= box[0] <= 41 and 45 <= box[1] <= 46
    assert 54 <= box[2] <= 56 and 59 <= box[3] <= 61


def test_diff_square_crop_box_expands_50_percent_total() -> None:
    box = diff_square_crop_box((100, 100, 140, 120), (400, 400))
    assert box == (90, 80, 150, 140)
    assert box[2] - box[0] == box[3] - box[1] == 60


def test_head_diff_crop_boxes_uses_diff_and_falls_back_above_35_percent() -> None:
    bbox = [40, 20, 360, 820]
    base = Image.new("RGBA", (400, 840), (0, 0, 0, 0))
    ImageDraw.Draw(base).rectangle([100, 60, 300, 800], fill=(90, 90, 90, 255))
    small = base.copy()
    ImageDraw.Draw(small).rectangle([195, 180, 215, 205], fill=(240, 80, 70, 255))
    huge = base.copy()
    ImageDraw.Draw(huge).rectangle([100, 60, 300, 800], fill=(20, 30, 200, 255))

    boxes, info = head_diff_crop_boxes(base, [small, huge], subject_bbox=bbox)
    assert info["validUnion"] is not None
    assert info["fallbackBox"] == list(head_fallback_box(bbox))
    small_box = boxes[0]
    assert small_box[2] - small_box[0] == small_box[3] - small_box[1]
    assert small_box[0] <= 195 and small_box[1] <= 180
    assert small_box[2] >= 215 and small_box[3] >= 205
    assert boxes[1] == tuple(info["fallbackBox"])
    assert info["floorSide"] == 1.5 * max(
        info["validUnion"][2] - info["validUnion"][0],
        info["validUnion"][3] - info["validUnion"][1],
    )


def test_head_diff_crop_keeps_face_ratio_close_to_face_rect_pack() -> None:
    bbox = [317, 60, 754, 942]
    base = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    ImageDraw.Draw(base).rectangle([317, 60, 754, 942], fill=(90, 90, 90, 255))
    variant = base.copy()
    ImageDraw.Draw(variant).rectangle([478, 224, 548, 290], fill=(240, 80, 70, 255))

    boxes, info = head_diff_crop_boxes(base, [variant], subject_bbox=bbox)
    side = boxes[0][2] - boxes[0][0]
    diff_height = info["validUnion"][3] - info["validUnion"][1]
    assert 0.55 <= diff_height / side <= 0.75


def test_head_closeup_box_has_minimum_180() -> None:
    box = head_closeup_box([579, 152, 642, 201], (1024, 1024))
    assert box[2] - box[0] >= 180
    assert box[3] - box[1] >= 180
    assert box[0] <= 579 and box[1] <= 152 and box[2] >= 642 and box[3] >= 201

def test_online_name_encoding_and_urls() -> None:
    assert encode_online_name("1$1") == "1%241"
    assert encode_online_name("char_002_amiya_1") == "char_002_amiya_1"
    assert online_portrait_url("avg_x_1", "1$1") == (
        "https://torappu.prts.wiki/assets/avg/characters/avg_x_1/1%241.png"
    )
    assert online_base("avg_x_1") == (
        "https://torappu.prts.wiki/assets/avg/characters/avg_x_1/"
    )
    assert ONLINE_PORTRAIT_TEMPLATE.startswith("https://torappu.prts.wiki/")


def _online_character() -> dict:
    return {
        "P100": {
            "pos": {"x": 0.0, "y": 100.0},
            "size": {"x": 500.0, "y": 500.0},
            "groups": [],
            "array": [
                {
                    "name": "p100",
                    "alias": "",
                    "group": -1,
                    "image": "P100/p100",
                }
            ],
        },
        "GONE_1": {
            "pos": {"x": 0.0, "y": 0.0},
            "size": {"x": 100.0, "y": 100.0},
            "groups": [],
            "array": [
                {"name": "gone_1", "alias": "", "group": -1, "image": "GONE_1/gone_1"}
            ],
        },
        "avg_new_1": {
            "pos": {"x": 35.0, "y": 160.0},
            "size": {"x": 900.0, "y": 900.0},
            "groups": [
                {
                    "mode": "face_overlay",
                    "base": "avg_new_1/avg_new_1$1",
                    "faceRect": {"x": 11, "y": 22, "w": 33, "h": 44},
                }
            ],
            "array": [
                {"name": "1$1", "alias": "normal", "group": 0, "face": "avg_new_1/1$1"},
                {"name": "2$1", "alias": "smile", "group": 0, "face": "avg_new_1/2$1"},
                {
                    "name": "avg_new_1$1",
                    "alias": "body",
                    "group": -1,
                    "image": "avg_new_1/avg_new_1$1",
                },
            ],
            "bodies": [1],
        },
    }


def test_build_table_applies_online_rules_and_online_only(tmp_path: Path) -> None:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p100")
    _rgba(directory / "T_p100.png", (100, 100), (0, 0, 99, 99))

    hubs = {"p100": _hub([_sprite("p100")]), "gone_1": _hub([_sprite("gone_1")])}
    table = build_table(
        hubs,
        chars,
        hubs_sha256="sha256:test",
        online_character=_online_character(),
        prts_version={"latestId": 368, "resVersion": "26-11-13-06-37-23-89286612"},
    )
    layout = table["layout"]
    portraits = layout["portraits"]

    assert layout["onlineRules"] == {
        "portraitTemplate": ONLINE_PORTRAIT_TEMPLATE,
        "alphaTemplate": None,
        "source": "https://torappu.prts.wiki/assets/avg/character.json",
    }
    assert layout["schemaVersion"] == SCHEMA_VERSION == 2
    assert layout["sourceVersion"]["online"] == {
        "characterJsonKeys": 3,
        "latestId": 368,
        "resVersion": "26-11-13-06-37-23-89286612",
        "onlineOnlyPacks": 1,
    }
    # 大小写不同的本地键、以及本地 hub 里缺图的 gone_1 都不重复追加
    assert set(portraits) == {"p100", "avg_new_1"}

    local = portraits["p100"]
    assert local["onlineBase"].endswith("/p100/")
    assert local["sprites"][0]["onlineName"] == "p100"
    assert local["sprites"][0]["availability"] == "local+online"
    # 本地包也套用 PRTS pos/size（P100: pos=(0,100), size=500²）
    assert local["geometrySource"] == GEOMETRY_POS_SIZE
    assert local["width"] == 500.0 and local["height"] == 500.0
    assert local["left"] == -250.0 and local["top"] == 370.0

    online = portraits["avg_new_1"]
    assert online["id"] == "avg_new_1"
    assert online["source"] == PRTS_SOURCE
    assert online["availability"] == "online-only"
    assert online["bboxSource"] == "online-unscanned"
    # 仅线上包不下载图片，几何直接取 pos/size（pos=(35,160), size=900²）
    assert online["geometrySource"] == GEOMETRY_POS_SIZE
    assert online["width"] == 900.0 and online["height"] == 900.0
    assert online["left"] == -415.0 and online["top"] == 110.0
    assert online["pos"] == {"x": 35.0, "y": 160.0}
    assert online["size"] == {"x": 900.0, "y": 900.0}
    assert online["bbox"] is None
    # groups 里的 sprites 只有 name/alias；组 -1 的整图单列成组，不丢 sprite
    assert online["groups"][0]["sprites"] == [
        {"name": "1$1", "alias": "normal"},
        {"name": "2$1", "alias": "smile"},
    ]
    assert online["groups"][1] == {
        "base": "avg_new_1/avg_new_1$1",
        "sprites": [{"name": "avg_new_1$1", "alias": "body"}],
    }
    assert online["sprites"] == [
        {
            "name": "1$1",
            "alias": "normal",
            "onlineName": "1%241",
            "availability": "online-only",
        },
        {
            "name": "2$1",
            "alias": "smile",
            "onlineName": "2%241",
            "availability": "online-only",
        },
        {
            "name": "avg_new_1$1",
            "alias": "body",
            "onlineName": "avg_new_1%241",
            "availability": "online-only",
        },
    ]


def test_online_union_is_idempotent(tmp_path: Path) -> None:
    hubs, chars = _sample_tree(tmp_path)
    character = _online_character()
    first, _missing, _ = generate(
        hubs,
        chars,
        tmp_path / "a.json",
        tmp_path / "a-missing.json",
        online_character=character,
    )
    second, _missing2, _ = generate(
        hubs,
        chars,
        tmp_path / "b.json",
        tmp_path / "b-missing.json",
        online_character=character,
    )
    assert first == second
    assert (tmp_path / "a.json").read_bytes() == (tmp_path / "b.json").read_bytes()
    assert (tmp_path / "a.json").read_bytes().endswith(b"\n")


def _check_portraits() -> dict[str, dict]:
    portraits: dict[str, dict] = {}
    for pack in CHECK_LOCAL_PACKS:
        portraits[pack] = {
            "sprites": [{"name": "1$1", "isBody": False}, {"name": f"{pack}$1", "isBody": True}]
        }
    for pack in CHECK_ONLINE_PACKS:
        portraits[pack] = {"sprites": [{"name": "1$1", "isBody": False}]}
    return portraits


def test_select_check_packs_prefers_known_and_pads() -> None:
    portraits = {"c": {}, "b": {}, "a": {}, "z": {}}
    assert select_check_packs(portraits, ("z", "a"), 3) == ["z", "a", "b"]
    assert select_check_packs(portraits, ("nope",), 2) == ["a", "b"]


def test_build_online_check_records_alpha_absent() -> None:
    probes: list[str] = []

    def probe(url: str) -> tuple[int, str, int]:
        probes.append(url)
        if "[alpha]" in url or "%5B" in url:
            return 404, "", 0
        return 200, "image/png", 1234

    payload = build_online_check(
        _check_portraits(),
        probe=probe,
        list_dir=lambda pack: ["1$1.png", f"{pack}$1.png"],
    )

    assert len(payload["checks"]) == len(CHECK_LOCAL_PACKS) + len(CHECK_ONLINE_PACKS) == 8
    kinds = [record["kind"] for record in payload["checks"]]
    assert kinds.count("local") == 5 and kinds.count("online-only") == 3
    assert all(record["status"] == 200 for record in payload["checks"])
    assert all(record["type"] == "image/png" for record in payload["checks"])
    assert payload["alphaOnline"] is None and payload["alphaTemplate"] is None
    assert len(payload["alpha"]["probes"]) == len(ALPHA_CHECK_SPRITES) >= 2
    assert len(payload["alpha"]["listings"]) == 2
    for record in payload["alpha"]["probes"]:
        assert record["found"] is False
        assert all(item["status"] == 404 for item in record["urls"])
    assert payload["alpha"]["listings"][0]["alphaFiles"] == []
    # 本地包优先取 isBody 的 sprite，body 名带 $ 时 URL 必须转义
    assert any("%24" in url for url in probes)
    assert any(
        url.endswith("/char_002_amiya_1/char_002_amiya_1%241.png") for url in probes
    )


def test_build_online_check_fails_on_broken_portrait() -> None:
    def probe(url: str) -> tuple[int, str, int]:
        if "[alpha]" in url or "%5B" in url:
            return 404, "", 0
        return 404, "", 0

    import pytest

    with pytest.raises(ValueError):
        build_online_check(_check_portraits(), probe=probe, list_dir=lambda pack: [])


def test_write_online_check_is_multiline_and_stable(tmp_path: Path) -> None:
    def probe(url: str) -> tuple[int, str, int]:
        return (404, "", 0) if "[alpha]" in url or "%5B" in url else (200, "image/png", 9)

    out = tmp_path / "check.json"
    first, size = write_online_check(
        portraits=_check_portraits(), out=out, probe=probe, list_dir=lambda pack: []
    )
    data = out.read_bytes()
    assert data.endswith(b"\n") and len(data) == size
    assert data.count(b"\n") > 1
    assert b"\\" not in data
    assert first["schemaVersion"] == 1


def _png_bytes(
    size: tuple[int, int],
    rect: tuple[int, int, int, int] | None,
    *,
    mode: str = "RGBA",
) -> bytes:
    background = (0, 0, 0, 0) if mode == "RGBA" else (255, 255, 255)
    fill = (200, 180, 160, 255) if mode == "RGBA" else (10, 20, 30)
    image = Image.new(mode, size, background)
    if rect is not None:
        ImageDraw.Draw(image).rectangle(rect, fill=fill)
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _scan_character() -> dict:
    return {
        "ONLY_A": {
            "pos": {"x": 0.0, "y": 100.0},
            "size": {"x": 800.0, "y": 800.0},
            "groups": [
                {
                    "mode": "face_overlay",
                    "base": "ONLY_A/ONLY_A$1",
                    "faceRect": {"x": 1, "y": 2, "w": 3, "h": 4},
                }
            ],
            "array": [
                {"name": "1$1", "alias": "normal", "group": 0},
                {"name": "2$1", "alias": "smile", "group": 0},
            ],
        },
        "ONLY_B": {
            "pos": {"x": 0.0, "y": 0.0},
            "size": {"x": 500.0, "y": 500.0},
            "groups": [{"base": "ONLY_B/7$1"}],
            "array": [{"name": "7$1", "alias": "", "group": 0}],
        },
    }


def _scan_payloads() -> dict[str, bytes]:
    return {
        online_portrait_url("ONLY_A", "1$1"): _png_bytes((128, 128), (10, 20, 59, 79)),
        online_portrait_url("ONLY_A", "2$1"): _png_bytes((64, 64), (0, 0, 63, 63)),
        online_portrait_url("ONLY_A", "ONLY_A$1"): _png_bytes(
            (200, 300), (20, 30, 119, 229)
        ),
        online_portrait_url("ONLY_B", "7$1"): _png_bytes((100, 100), (5, 5, 84, 94)),
    }


def _scan_fetch(payloads: dict[str, bytes]):
    def fetch(url: str) -> bytes:
        data = payloads.get(url)
        if data is None:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        return data

    return fetch


def _local_body_tree(tmp_path: Path) -> tuple[Path, Path]:
    chars = tmp_path / "characters"
    directory = _pack(chars, "p100")
    _rgba(directory / "T_p100.png", (100, 100), (0, 0, 99, 99))
    hubs = _write_hubs(tmp_path / "hubs.json", {"p100": _hub([_sprite("p100")])})
    return hubs, chars


def test_online_scan_fills_pack_and_sprite_geometry(tmp_path: Path) -> None:
    hubs, chars = _local_body_tree(tmp_path)
    tmp_dir = tmp_path / "online_tmp"
    table = build_table(
        json.loads(hubs.read_text(encoding="utf-8")),
        chars,
        hubs_sha256="sha256:test",
        online_character=_scan_character(),
        online_scan=True,
        online_fetch=_scan_fetch(_scan_payloads()),
        online_tmp_dir=tmp_dir,
    )
    portraits = table["layout"]["portraits"]

    assert table["scale"] == 6.8  # 680 / 100
    only_a = portraits["ONLY_A"]
    assert only_a["bboxSource"] == ONLINE_BBOX_SOURCE
    assert only_a["rawWidth"] == 200 and only_a["rawHeight"] == 300
    assert only_a["bbox"] == [20, 30, 120, 230]
    assert only_a["bboxNorm"] == [0.1, 0.1, 0.6, 0.766667]
    # 包级几何始终取 pos/size；扫描只补诊断 bbox
    assert only_a["geometrySource"] == GEOMETRY_POS_SIZE
    assert only_a["width"] == 800.0 and only_a["height"] == 800.0
    assert only_a["left"] == -400.0 and only_a["top"] == 220.0

    sprite = only_a["sprites"][0]
    assert sprite["name"] == "1$1" and sprite["onlineName"] == "1%241"
    assert sprite["rawWidth"] == 128 and sprite["bbox"] == [10, 20, 60, 80]
    assert sprite["bboxNorm"] == [0.078125, 0.15625, 0.46875, 0.625]
    assert sprite["width"] == 870.4 and sprite["height"] == 870.4
    assert sprite["left"] == -238.0 and sprite["top"] == 176.0

    only_b = portraits["ONLY_B"]
    assert only_b["bboxSource"] == ONLINE_BBOX_SOURCE
    assert only_b["bbox"] == [5, 5, 85, 95]
    assert only_b["width"] == 500.0 and only_b["height"] == 500.0
    assert only_b["left"] == -250.0 and only_b["top"] == 470.0
    assert only_b["sprites"][0]["bbox"] == [5, 5, 85, 95]

    counts = table["onlineMissing"]["counts"]
    assert counts == {
        "onlinePacks": 2,
        "packsScanned": 2,
        "packsNoAlpha": 0,
        "spriteTotal": 3,
        "spritesScanned": 3,
        "spritesNoAlpha": 0,
        "imagesRequested": 4,
        "imagesOk": 4,
        "notFound404": 0,
        "corrupted": 0,
        "noAlpha": 0,
        "fetchErrors": 0,
    }
    assert table["onlineMissing"]["missing"] == []
    assert table["layout"]["sourceVersion"]["online"]["onlineScannedPacks"] == 2
    assert table["layout"]["sourceVersion"]["online"]["onlineScannedSprites"] == 3
    # 临时图片确实落盘，供调用方统一清理
    assert (tmp_dir / "ONLY_A" / "ONLY_A%241.png").is_file()


def test_online_scan_records_404_and_no_alpha(tmp_path: Path) -> None:
    hubs, chars = _local_body_tree(tmp_path)
    character = {
        "ONLY_C": {
            "pos": {"x": 0.0, "y": 0.0},
            "size": {"x": 400.0, "y": 400.0},
            "groups": [{"mode": "face_overlay", "base": "ONLY_C/ONLY_C$1"}],
            "array": [{"name": "1$1", "alias": "", "group": 0}],
        }
    }
    payloads = {
        online_portrait_url("ONLY_C", "ONLY_C$1"): _png_bytes(
            (100, 100), (0, 0, 99, 99), mode="RGB"
        )
    }
    table = build_table(
        json.loads(hubs.read_text(encoding="utf-8")),
        chars,
        hubs_sha256="sha256:test",
        online_character=character,
        online_scan=True,
        online_fetch=_scan_fetch(payloads),
    )
    entry = table["layout"]["portraits"]["ONLY_C"]

    assert entry["bboxSource"] == "online-unscanned"
    # 未抓到大图时 bbox/raw 保持缺失，但 pos/size 几何仍然可用（size=400²）
    for key in ("bbox", "bboxNorm", "rawWidth", "rawHeight"):
        assert key not in entry or entry[key] is None
    assert entry["geometrySource"] == GEOMETRY_POS_SIZE
    assert entry["width"] == 400.0 and entry["height"] == 400.0
    assert entry["left"] == -200.0 and entry["top"] == 520.0
    assert "bbox" not in entry["sprites"][0]

    counts = table["onlineMissing"]["counts"]
    assert counts["packsScanned"] == 0 and counts["packsNoAlpha"] == 1
    assert counts["notFound404"] == 1 and counts["noAlpha"] == 1
    assert counts["spritesScanned"] == 0
    reasons = {
        (item["kind"], item["reason"], item["status"])
        for item in table["onlineMissing"]["missing"]
    }
    assert ("sprite", "not_found", 404) in reasons
    assert ("body", "no-alpha", 200) in reasons


def test_generate_online_scan_is_idempotent_and_writes_checks(tmp_path: Path) -> None:
    hubs, chars = _local_body_tree(tmp_path)
    character = _scan_character()
    payloads = _scan_payloads()
    outputs = []
    for index in ("a", "b"):
        generate(
            hubs,
            chars,
            tmp_path / f"{index}.json",
            tmp_path / f"{index}-missing.json",
            online_character=character,
            online_scan=True,
            online_fetch=_scan_fetch(payloads),
            online_tmp_dir=tmp_path / f"{index}-tmp",
            online_missing_path=tmp_path / f"{index}-check.json",
        )
        outputs.append(
            (
                (tmp_path / f"{index}.json").read_bytes(),
                (tmp_path / f"{index}-missing.json").read_bytes(),
                (tmp_path / f"{index}-check.json").read_bytes(),
            )
        )

    assert outputs[0] == outputs[1]
    check = json.loads(outputs[0][2].decode("utf-8"))
    assert check["schemaVersion"] == ONLINE_MISSING_SCHEMA_VERSION
    assert check["counts"]["packsScanned"] == 2
    assert outputs[0][2].startswith(b"{\n") and outputs[0][2].endswith(b"\n")
    assert b"\\" not in outputs[0][2]
    assert b"C:/" not in outputs[0][2]

    cleanup_online_tmp(tmp_path / "a-tmp")
    assert not (tmp_path / "a-tmp").exists()


def test_apply_online_syncs_drifted_prts_face_rect(tmp_path: Path) -> None:
    """PRTS 更新过脸部裁切框/分辨率时，apply_online 以 PRTS faceRect 为准并清过期 rawWidth/Height。"""
    chars = tmp_path / "characters"
    directory = _pack(chars, "avg_npc_2156_1")
    _rgba(directory / "T_avg_npc_2156_1_1.png", (1168, 1168), (200, 0, 900, 1167))
    _rgba(directory / "T_1_1.png", (128, 128), (0, 0, 127, 127))

    hubs = {
        "avg_npc_2156_1": _hub(
            [_sprite("1$1"), _sprite("avg_npc_2156_1$1")],
            face_pos=(519.0, 110.0),
            face_size=(82.0, 61.0),
        )
    }
    online_character = {
        "avg_npc_2156_1": {
            "pos": {"x": 0.0, "y": 110.0},
            "size": {"x": 980.0, "y": 980.0},
            "groups": [
                {
                    "mode": "face_overlay",
                    "base": "avg_npc_2156_1/avg_npc_2156_1$1",
                    "faceRect": {"x": 503, "y": 79, "w": 99, "h": 130},
                }
            ],
            "array": [{"name": "1$1", "alias": "", "group": 0, "face": "avg_npc_2156_1/1$1"}],
        }
    }
    table = build_table(
        hubs,
        chars,
        hubs_sha256="sha256:test",
        online_character=online_character,
        prts_version={"latestId": 368, "resVersion": "26-11-13-06-37-23-89286612"},
    )
    sprites = {
        s["name"]: s for s in table["layout"]["portraits"]["avg_npc_2156_1"]["sprites"]
    }
    body = sprites["avg_npc_2156_1$1"]
    assert body["face"] == [503, 79, 602, 209]
    assert "rawWidth" not in body
    assert "rawHeight" not in body


def test_composite_face_replaces_transparent_pixels_in_face_rect() -> None:
    """对齐 AVG_Char_AlphaSplit：贴片透明像素必须覆盖清空基体对应像素，不透出旧耳/发丝。"""
    base = Image.new("RGBA", (100, 100), (200, 100, 50, 255))
    patch = Image.new("RGBA", (20, 20), (0, 0, 0, 0))
    composite = composite_face(base, patch, [30.0, 10.0, 50.0, 30.0])
    assert composite.getpixel((40, 20)) == (0, 0, 0, 0)
    assert composite.getpixel((10, 10)) == (200, 100, 50, 255)
