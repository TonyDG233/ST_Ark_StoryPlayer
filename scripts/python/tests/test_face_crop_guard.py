"""diffUnion 防炸框与 selfcheck 硬阻断的纯函数用例（不读取 reference/）。"""

from __future__ import annotations

from pathlib import Path

import json

import pytest
from PIL import Image, ImageDraw

from tagging import build_b1_verify as b1
from tagging import face_batches as fb

PACK = "guard_pack"
BODY = (40, 20, 984, 1020)


def _base(size: tuple[int, int] = (1024, 1024), body: tuple[int, int, int, int] = BODY) -> Image.Image:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(image).rectangle(body, fill=(150, 160, 175, 255))
    return image


def _variant(
    base: Image.Image,
    rect: tuple[int, int, int, int],
    color: tuple[int, int, int, int] = (20, 20, 20, 255),
) -> Image.Image:
    image = base.copy()
    ImageDraw.Draw(image).rectangle(rect, fill=color)
    return image


def _group(
    *,
    crop_face: fb.CropFace | None = None,
    face: tuple[float, float, float, float] | None = None,
    size: tuple[int, int] = (1024, 1024),
    body: tuple[int, int, int, int] = BODY,
) -> fb.GroupPlan:
    sprite = fb.SpriteInfo(
        pack=PACK,
        group_index=0,
        name=f"{PACK}$1",
        alias="",
        is_body=True,
        face=face,
        bbox=body,
        raw_width=size[0],
        raw_height=size[1],
    )
    return fb.GroupPlan(
        pack=PACK,
        display_name="守卫",
        group_index=0,
        base=sprite,
        diffs=[],
        sprites=[sprite],
        face=face,
        prior_words=[],
        crop_face=crop_face,
    )


def test_opening_and_min_component_reject_noise() -> None:
    base = _base()
    group = _group()
    small = fb.plan_head_crop(group, base, [_variant(base, (400, 100, 403, 103))])
    assert small.source == "headRoi"
    assert small.cc == 0
    assert small.threshold == {"coarse": 28, "fine": 11}

    medium = fb.plan_head_crop(group, base, [_variant(base, (400, 100, 404, 104))])
    assert medium.cc == 0

    signal = fb.plan_head_crop(group, base, [_variant(base, (400, 100, 459, 159))])
    assert signal.source == "diffUnion"
    assert signal.cc == 1


def test_threshold_layering_only_relaxes_inside_head_roi() -> None:
    base = _base()
    group = _group()
    subtle = (165, 175, 190, 255)
    inside = fb.plan_head_crop(
        group, base, [_variant(base, (400, 100, 459, 159), subtle)]
    )
    assert inside.source == "diffUnion"

    outside = fb.plan_head_crop(
        group, base, [_variant(base, (400, 700, 459, 759), subtle)]
    )
    assert outside.source == "headRoi"
    assert outside.cc == 0


def test_over_limit_falls_back_to_face_rect_and_caps_subject_ratio() -> None:
    base = _base()
    face = fb.CropFace(512, 300, 300, source="faceRect", face_short=80)
    group = _group(crop_face=face, face=(460, 240, 560, 360))
    decision = fb.plan_head_crop(
        group, base, [_variant(base, (40, 20, 500, 120))]
    )
    assert decision.source == "faceRect"
    assert decision.fallback_from == "diffUnion"
    assert decision.box[2] - decision.box[0] <= decision.limit <= 360
    assert decision.blocked is False

    short_base = _base(body=(40, 20, 500, 320))
    short_face = fb.CropFace(270, 170, 200, source="faceRect", face_short=80)
    short_group = _group(
        crop_face=short_face,
        face=(230, 140, 310, 200),
        body=(40, 20, 500, 320),
    )
    short = fb.plan_head_crop(short_group, short_base, [])
    side = short.box[2] - short.box[0]
    assert side == short.limit == round(300 * 0.45)
    assert side <= short.limit


def test_face_too_small_in_cell_blocks() -> None:
    base = _base()
    face = fb.CropFace(512, 300, 200, source="faceRect", face_short=20)
    group = _group(crop_face=face, face=(500, 290, 524, 314))
    decision = fb.plan_head_crop(group, base, [])
    assert decision.blocked is True
    assert any(issue["type"] == "face_too_small_in_cell" for issue in decision.issues)
    assert decision.face_short_in_cell is not None
    assert decision.face_short_in_cell < fb.MIN_CELL_FACE_SIDE


def test_crop_guard_issue_matrix() -> None:
    subject = (0, 0, 400, 300)
    over_360, _ = fb.crop_guard_issues(
        (0, 0, 400, 400), subject_box=subject, face_short=None
    )
    assert any(issue["type"] == "crop_side_over_360" for issue in over_360)
    assert any(
        issue["type"] == "crop_side_over_subject_ratio" for issue in over_360
    )

    ratio_only, _ = fb.crop_guard_issues(
        (0, 0, 200, 200), subject_box=subject, face_short=None
    )
    assert [issue["type"] for issue in ratio_only] == [
        "crop_side_over_subject_ratio"
    ]

    small_face, in_cell = fb.crop_guard_issues(
        (0, 0, 200, 200), subject_box=(0, 0, 400, 900), face_short=20
    )
    assert [issue["type"] for issue in small_face] == ["face_too_small_in_cell"]
    assert in_cell == 32.0

    clean, _ = fb.crop_guard_issues(
        (0, 0, 200, 200), subject_box=(0, 0, 400, 900), face_short=200
    )
    assert clean == []


def test_crop_decision_payload_records_required_fields() -> None:
    base = _base()
    decision = fb.plan_head_crop(
        _group(), base, [_variant(base, (400, 100, 459, 159))]
    )
    payload = decision.as_dict()
    for key in ("source", "box", "threshold", "cc", "blocked"):
        assert key in payload
    assert payload["box"] == list(decision.box)
    assert payload["threshold"] == {"coarse": 28, "fine": 11}
    assert payload["cc"] == 1
    assert payload["blocked"] is False
    assert "subjectBox" in payload


def _sprite(
    name: str, *, body: bool, face: list[float] | None, size: tuple[int, int]
) -> dict:
    return {
        "name": name,
        "alias": "",
        "isBody": body,
        "face": face,
        "groupIndex": 0,
        "bbox": [40, 20, size[0] - 40, size[1] - 20],
        "rawWidth": size[0],
        "rawHeight": size[1],
    }


def test_blocked_pack_writes_no_pages_and_batch_fails(tmp_path: Path) -> None:
    pack = "tiny_face_pack"
    assets_dir = tmp_path / "assets" / pack
    assets_dir.mkdir(parents=True)
    base = Image.new("RGBA", (400, 400), (0, 0, 0, 0))
    draw = ImageDraw.Draw(base)
    draw.rectangle([40, 20, 360, 380], fill=(150, 160, 175, 255))
    draw.rectangle([190, 90, 210, 110], fill=(205, 185, 165, 255))
    base.save(assets_dir / f"T_{pack}.png")
    for index in (2, 3):
        image = base.copy()
        ImageDraw.Draw(image).rectangle([200, 100, 202, 102], fill=(20, 20, 20, 255))
        image.save(assets_dir / f"T_{pack}_{index}.png")

    face = [190.0, 90.0, 210.0, 110.0]
    layout = {
        "portraits": {
            pack: {
                "bodySprite": pack,
                "sprites": [
                    _sprite(pack, body=True, face=face, size=(400, 400)),
                    _sprite(f"{pack}_2", body=False, face=None, size=(400, 400)),
                    _sprite(f"{pack}_3", body=False, face=None, size=(400, 400)),
                ],
            }
        }
    }
    catalog = {"characters": {pack: {"name": "小脸", "frequency": 1}}}
    layout_path = tmp_path / "layout.json"
    catalog_path = tmp_path / "catalog.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")

    out_dir = tmp_path / "batch"
    options = b1.B1Options(
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=tmp_path / "assets",
        out_dir=out_dir,
        packs=(pack,),
        fixed_time="2026-11-25T00:00:00Z",
    )
    with pytest.raises(b1.B1Error):
        b1.build_b1(options)
    assert list((out_dir / "pages").glob("*")) == []
    manifest = json.loads(
        (out_dir / "batch_manifest.json").read_text(encoding="utf-8")
    )
    entry = manifest["packs"][0]
    assert entry["blocked"] is True
    assert entry["pages"] == []
    assert any(
        issue["type"] == "face_too_small_in_cell" for issue in entry["cropIssues"]
    )
