"""拼图批标：裁切、网格、角标、幂等与输出边界（全部自造素材）。"""

from __future__ import annotations

from pathlib import Path

import hashlib
import json

import pytest
from PIL import Image

from arkpipe.tagging import (
    EMOTIONS,
    TaggingError,
    crop_for,
    ensure_safe_out,
    head_crop,
    prepare_backgrounds,
    prepare_batches,
)


def _png(path: Path, size: tuple[int, int], color=(120, 140, 160, 255)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", size, color).save(path)
    return path


def _assets(tmp_path: Path, packs: dict[str, list[str]], *, face_size=(0, 0)) -> Path:
    assets = tmp_path / "game_assets"
    (assets / "3_ui_and_specs").mkdir(parents=True)
    (assets / "2_mappings").mkdir(parents=True)
    hubs = {
        pack: {
            "kind": "AVGCharacterSpriteHubGroup",
            "groups": [
                {
                    "facePos": {"x": 10.0, "y": 20.0, "z": 0.0},
                    "faceSize": {"x": float(face_size[0]), "y": float(face_size[1])},
                    "sprites": [{"sprite": sprite, "alias": ""} for sprite in sprites],
                }
            ],
        }
        for pack, sprites in packs.items()
    }
    (assets / "3_ui_and_specs" / "char_sprite_hubs.json").write_text(
        json.dumps(hubs, ensure_ascii=False), encoding="utf-8"
    )
    containers = {}
    for pack, sprites in packs.items():
        containers[f"dyn/avg/characters/{pack}.prefab"] = {
            "bundle": f"avg/characters/{pack}.ab",
            "path_id": 1,
        }
        for sprite in sprites:
            name = f"T_{sprite.replace('$', '_')}.png"
            _png(assets / "4_visual_assets" / "characters" / pack / name, (64, 64))
    (assets / "2_mappings" / "avg_container_index.json").write_text(
        json.dumps(containers, ensure_ascii=False), encoding="utf-8"
    )
    return assets


def _stats(packs: dict[str, int]) -> dict:
    return {
        "schemaVersion": 1,
        "spriteCombos": [
            {"pack": pack, "count": count, "diff": "#1", "sub": "$1", "hasSprite": True}
            for pack, count in packs.items()
        ],
        "emotionHints": {},
        "emotionHintsContext": {},
    }


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_sheet_grid_dimensions(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["1$1", "2$1", "3$1", "4$1", "5$1"]})
    summary = prepare_batches(
        assets_root=assets,
        stats=_stats({"pack_a": 10}),
        out=tmp_path / "out",
        top=1,
        cell=64,
        cols=3,
        fixed_time="2026-11-23T00:00:00Z",
    )
    sheet = Image.open(tmp_path / "out" / "pack_a" / "sheet.png")
    assert sheet.size == (192, 128)
    manifest = json.loads(
        (tmp_path / "out" / "pack_a" / "batch_manifest.json").read_text(encoding="utf-8")
    )
    assert manifest["schemaVersion"] == 1
    assert manifest["rows"] == 2
    assert manifest["image"] == {"width": 192, "height": 128}
    assert [cell["index"] for cell in manifest["cells"]] == [1, 2, 3, 4, 5]
    assert manifest["emotionEnum"] == list(EMOTIONS)
    assert summary["packs"][0]["cells"] == 5


def test_red_index_badge_pixels(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["1$1"]})
    prepare_batches(
        assets_root=assets,
        stats=_stats({"pack_a": 1}),
        out=tmp_path / "out",
        top=1,
        cell=64,
        cols=1,
        fixed_time="2026-11-23T00:00:00Z",
    )
    image = Image.open(tmp_path / "out" / "pack_a" / "sheet.png").convert("RGB")
    region = image.crop((0, 0, 32, 32))
    get_pixels = getattr(region, "get_flattened_data", None) or region.getdata
    red = sum(1 for r, g, b in get_pixels() if r > 150 and g < 80 and b < 80)
    assert red > 0


def test_head_crop_and_expanded_face_crop() -> None:
    assert head_crop((100, 100)).as_dict() == {"x": 15, "y": 0, "width": 70, "height": 55}
    box = crop_for(
        (1000, 1000),
        {"x": 100.0, "y": 200.0},
        {"x": 100.0, "y": 200.0},
    )
    assert box.as_dict() == {"x": 90, "y": 180, "width": 120, "height": 240}
    patch = crop_for(
        (128, 128),
        {"x": 470.0, "y": 70.0},
        {"x": 83.0, "y": 90.0},
    )
    assert patch.as_dict() == {"x": 0, "y": 0, "width": 128, "height": 128}


def test_head_crop_used_without_face_size(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["char_a_1"]}, face_size=(0, 0))
    _png(
        assets / "4_visual_assets" / "characters" / "pack_a" / "T_char_a_1.png",
        (100, 100),
    )
    prepare_batches(
        assets_root=assets,
        stats=_stats({"pack_a": 3}),
        out=tmp_path / "out",
        top=1,
        cell=64,
        cols=1,
        fixed_time="2026-11-23T00:00:00Z",
    )
    manifest = json.loads(
        (tmp_path / "out" / "pack_a" / "batch_manifest.json").read_text(encoding="utf-8")
    )
    assert manifest["cells"][0]["crop"] == {"x": 15, "y": 0, "width": 70, "height": 55}


def test_idempotent_with_fixed_time(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["1$1", "2$1"]})
    kwargs = {
        "assets_root": assets,
        "stats": _stats({"pack_a": 5}),
        "out": tmp_path / "out",
        "top": 1,
        "cell": 48,
        "cols": 2,
        "fixed_time": "2026-11-23T00:00:00Z",
    }
    prepare_batches(**kwargs)
    first = (
        _sha(tmp_path / "out" / "pack_a" / "sheet.png"),
        _sha(tmp_path / "out" / "pack_a" / "batch_manifest.json"),
    )
    prepare_batches(**kwargs)
    second = (
        _sha(tmp_path / "out" / "pack_a" / "sheet.png"),
        _sha(tmp_path / "out" / "pack_a" / "batch_manifest.json"),
    )
    assert first == second


def test_rejects_protected_output(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["1$1"]})
    with pytest.raises(TaggingError):
        ensure_safe_out("data/batches", assets)
    with pytest.raises(TaggingError):
        ensure_safe_out(assets / "batches", assets)


def test_missing_png_is_counted(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["1$1", "9$1"]})
    (assets / "4_visual_assets" / "characters" / "pack_a" / "T_9_1.png").unlink()
    summary = prepare_batches(
        assets_root=assets,
        stats=_stats({"pack_a": 1}),
        out=tmp_path / "out",
        top=1,
        cell=32,
        cols=1,
        fixed_time="2026-11-23T00:00:00Z",
    )
    assert summary["packs"][0]["sprites"] == 1
    assert summary["packs"][0]["skipped"] == 1


def test_background_board(tmp_path: Path) -> None:
    assets = _assets(tmp_path, {"pack_a": ["1$1"]})
    _png(assets / "4_visual_assets" / "bg" / "b1" / "S_bg_a.png", (80, 60))
    _png(assets / "4_visual_assets" / "bg" / "b1" / "S_bg_b.png", (80, 60))
    stats = {
        "schemaVersion": 1,
        "spriteCombos": [],
        "backgroundIds": [
            {"id": "bg_a", "count": 9},
            {"id": "bg_b", "count": 3},
            {"id": "bg_missing", "count": 1},
        ],
    }
    summary = prepare_backgrounds(
        assets_root=assets,
        stats=stats,
        out=tmp_path / "boards",
        top=3,
        cell=32,
        cols=4,
        fixed_time="2026-11-23T00:00:00Z",
    )
    assert len(summary["boards"]) == 1
    assert summary["cells"] == 2
    assert summary["missing"] == 1
    sheet = Image.open(tmp_path / "boards" / "board-001.png")
    assert sheet.size == (128, 32)
    manifest = json.loads(
        (tmp_path / "boards" / "batch_manifest.json").read_text(encoding="utf-8")
    )
    assert manifest["kind"] == "backgrounds"
    assert [cell["background"] for cell in manifest["boards"][0]["cells"]] == [
        "bg_a",
        "bg_b",
    ]
