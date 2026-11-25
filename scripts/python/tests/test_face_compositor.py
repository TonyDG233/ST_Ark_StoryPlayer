"""合成器回归：整身差分不缩脸、hub alphaTex 生效、贴片去背、整身改幅判定。"""

from __future__ import annotations

from pathlib import Path

import json

import pytest
from PIL import Image, ImageDraw

from tagging import build_b1_verify as b1
from tagging import face_batches as fb

PACK = "avg_p_whole_1"
BASE = f"{PACK}$1"
FACE = [200, 120, 280, 220]


def _sprite(
    name: str,
    *,
    body: bool = False,
    face: list[int] | None = None,
    whole: bool = False,
    alpha: str | None = None,
    raw: tuple[int, int] = (512, 512),
) -> dict:
    return {
        "name": name,
        "alias": "",
        "isBody": body,
        "isWholeBody": whole,
        "alpha": alpha,
        "face": face,
        "groupIndex": 0,
        "bbox": [60, 20, raw[0] - 60, raw[1] - 20],
        "rawWidth": raw[0],
        "rawHeight": raw[1],
    }


def _body_image(path: Path, size: tuple[int, int]) -> None:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle([60, 20, size[0] - 60, size[1] - 20], fill=(150, 160, 175, 255))
    draw.rectangle(FACE, fill=(205, 185, 165, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _whole_variant(path: Path, size: tuple[int, int], marker: tuple[int, int, int, int]) -> None:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle([60, 20, size[0] - 60, size[1] - 20], fill=(150, 160, 175, 255))
    draw.rectangle(FACE, fill=(205, 185, 165, 255))
    draw.rectangle(marker, fill=(220, 40, 40, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _plan(tmp_path: Path) -> tuple[fb.PackAssets, fb.GroupPlan]:
    assets_dir = tmp_path / "assets" / PACK
    _body_image(assets_dir / f"T_{PACK}_1.png", (1024, 1024))
    _whole_variant(assets_dir / "T_2_1.png", (1024, 1024), (60, 700, 100, 740))
    _whole_variant(assets_dir / "T_3_1.png", (1024, 1024), (100, 800, 200, 900))
    layout = {
        "portraits": {
            PACK: {
                "bodySprite": BASE,
                "sprites": [
                    _sprite(BASE, body=True, face=FACE, raw=(1024, 1024)),
                    _sprite("2$1", whole=True, raw=(1024, 1024)),
                    _sprite("3$1", raw=(1024, 1024)),
                ],
            }
        }
    }
    catalog = {"characters": {PACK: {"name": "整身测试", "frequency": 1}}}
    assets = fb.PackAssets(
        directory=assets_dir, index=fb.index_directory(assets_dir)
    )
    plans, _skipped = fb.plan_groups(PACK, layout["portraits"][PACK], catalog, assets)
    assert len(plans) == 1
    return assets, plans[0]


def test_whole_body_diff_is_not_resized_into_face_rect(tmp_path: Path) -> None:
    assets, group = _plan(tmp_path)
    assert group.face == tuple(float(value) for value in FACE)

    for name in ("2$1", "3$1"):
        sprite = next(item for item in group.diffs if item.name == name)
        image = fb._cell_image(group, assets, sprite)
        assert image.size == (1024, 1024)
        assert image.size != (80, 100)
    flagged = next(item for item in group.diffs if item.name == "2$1")
    heuristic = next(item for item in group.diffs if item.name == "3$1")
    assert fb.is_whole_body_diff(
        group.base, flagged, assets.load(flagged), assets.load(group.base)
    )
    assert fb.is_whole_body_diff(
        group.base, heuristic, assets.load(heuristic), assets.load(group.base)
    )
    assert fb._cell_image(group, assets, flagged).getpixel((80, 720)) == (
        220,
        40,
        40,
        255,
    )
    assert fb._cell_image(group, assets, heuristic).getpixel((150, 850)) == (
        220,
        40,
        40,
        255,
    )


def test_hub_alpha_tex_masks_face_patch_background(tmp_path: Path) -> None:
    assets_dir = tmp_path / "assets" / PACK
    _body_image(assets_dir / f"T_{PACK}_1.png", (512, 512))
    patch = Image.new("RGBA", (128, 128), (30, 20, 18, 255))
    ImageDraw.Draw(patch).ellipse([24, 24, 104, 104], fill=(235, 215, 205, 255))
    patch.save(assets_dir / "T_1_1.png")
    mask = Image.new("RGB", (128, 128), (0, 0, 0))
    ImageDraw.Draw(mask).ellipse([24, 24, 104, 104], fill=(255, 255, 255))
    mask.save(assets_dir / "T_1_[alpha].png")

    sprite = fb._sprite_info(
        PACK,
        0,
        _sprite("1$1", alpha="1$[alpha]", raw=(128, 128)),
    )
    assert sprite is not None
    assert sprite.alpha == "1$[alpha]"

    assets = fb.PackAssets(
        directory=assets_dir, index=fb.index_directory(assets_dir)
    )
    image = assets.load(sprite)
    assert image.size == (128, 128)
    assert image.getchannel("A").getpixel((0, 0)) == 0
    assert image.getchannel("A").getpixel((64, 64)) == 255


def test_missing_alpha_tex_file_raises(tmp_path: Path) -> None:
    assets_dir = tmp_path / "assets" / PACK
    assets_dir.mkdir(parents=True, exist_ok=True)
    patch = Image.new("RGBA", (128, 128), (235, 215, 205, 255))
    patch.save(assets_dir / "T_1_1.png")
    sprite = fb._sprite_info(PACK, 0, _sprite("1$1", alpha="1$[alpha]", raw=(128, 128)))
    assert sprite is not None
    assets = fb.PackAssets(directory=assets_dir, index=fb.index_directory(assets_dir))
    with pytest.raises(fb.FaceBatchError, match="缺少 alpha 遮罩"):
        assets.load(sprite)


def test_alpha_tex_size_mismatch_raises(tmp_path: Path) -> None:
    assets_dir = tmp_path / "assets" / PACK
    assets_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", (128, 128), (235, 215, 205, 255)).save(
        assets_dir / "T_1_1.png"
    )
    Image.new("RGB", (64, 64), (255, 255, 255)).save(
        assets_dir / "T_1_[alpha].png"
    )
    sprite = fb._sprite_info(PACK, 0, _sprite("1$1", alpha="1$[alpha]", raw=(128, 128)))
    assert sprite is not None
    assets = fb.PackAssets(directory=assets_dir, index=fb.index_directory(assets_dir))
    with pytest.raises(fb.FaceBatchError, match="alpha 遮罩尺寸不符"):
        assets.load(sprite)


def test_classify_whole_body_small_change_kept_and_large_change_excluded(
    tmp_path: Path,
) -> None:
    assets_dir = tmp_path / "assets" / PACK
    _body_image(assets_dir / f"T_{PACK}_1.png", (512, 512))

    small = Image.open(assets_dir / f"T_{PACK}_1.png").convert("RGBA")
    ImageDraw.Draw(small).rectangle([230, 150, 250, 160], fill=(20, 20, 20, 255))
    small.save(assets_dir / "T_2_1.png")

    large = Image.open(assets_dir / f"T_{PACK}_1.png").convert("RGBA")
    ImageDraw.Draw(large).rectangle([60, 20, 451, 491], fill=(20, 40, 200, 255))
    large.save(assets_dir / "T_3_1.png")

    layout = {
        "portraits": {
            PACK: {
                "bodySprite": BASE,
                "sprites": [
                    _sprite(BASE, body=True, face=FACE),
                    _sprite("2$1", whole=True),
                    _sprite("3$1", whole=True),
                ],
            }
        }
    }
    catalog = {"characters": {PACK: {"name": "整身测试", "frequency": 1}}}
    assets = fb.PackAssets(
        directory=assets_dir, index=fb.index_directory(assets_dir)
    )
    plans, _skipped = fb.plan_groups(PACK, layout["portraits"][PACK], catalog, assets)
    group = plans[0]
    base_image = assets.load(group.base)
    valid, excluded = b1.classify_diffs(group, assets, base_image)

    assert [sprite.name for sprite in valid] == ["2$1"]
    assert [item["sprite"] for item in excluded] == ["3$1"]
    assert excluded[0]["reason"] == "bodyOrShadowVariant"
    assert excluded[0]["diffAreaRatio"] > 0.35
