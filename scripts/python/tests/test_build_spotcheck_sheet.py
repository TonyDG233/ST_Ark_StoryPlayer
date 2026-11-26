"""build_spotcheck_sheet 的合成与小样回归。"""

from __future__ import annotations

from pathlib import Path

import json

from PIL import Image, ImageDraw, ImageStat

from tagging import build_spotcheck_sheet as sheet

PACK = "p1"
BATCH = "p1batch"
RED = (255, 0, 0, 255)
BLUE = (0, 0, 255, 255)
GREEN = (0, 200, 0, 255)


def _rgba(size: int, color: tuple[int, int, int, int]) -> Image.Image:
    return Image.new("RGBA", (size, size), color)


def _asset(
    directory: Path, name: str, image: Image.Image
) -> None:
    image.save(directory / name)


def _build_fixture(tmp_path: Path) -> dict[str, Path]:
    root = tmp_path / "batchroot"
    batch = root / BATCH
    (batch / "merged").mkdir(parents=True)
    (batch / "pages").mkdir()
    assets = tmp_path / "assets"
    pack_dir = assets / PACK
    pack_dir.mkdir(parents=True)
    out = tmp_path / "out"
    out.mkdir()

    base0 = _rgba(64, BLUE)
    base2 = _rgba(64, RED)
    base1 = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    ImageDraw.Draw(base1).rectangle([0, 0, 19, 63], fill=GREEN)

    patch0 = _rgba(16, BLUE)
    patch2 = _rgba(16, RED)
    patch1 = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    ImageDraw.Draw(patch1).rectangle([0, 0, 7, 15], fill=RED)

    for name, image in (
        ("T_p1_1.png", base0),
        ("T_p1_2.png", base1),
        ("T_p1_3.png", base2),
        ("T_1_1.png", patch0),
        ("T_1_2.png", patch1),
        ("T_1_3.png", patch2),
    ):
        _asset(pack_dir, name, image)

    face = [20.0, 20.0, 44.0, 44.0]
    layout = {
        "portraits": {
            PACK: {
                "bodySprite": "p1$1",
                "sprites": [
                    {
                        "name": "1$1",
                        "groupIndex": 0,
                        "face": None,
                        "alpha": None,
                        "isBody": False,
                        "isWholeBody": False,
                        "rawWidth": 16,
                        "rawHeight": 16,
                        "bbox": [0, 0, 16, 16],
                    },
                    {
                        "name": "p1$1",
                        "groupIndex": 0,
                        "face": face,
                        "alpha": None,
                        "isBody": True,
                        "isWholeBody": False,
                        "rawWidth": 64,
                        "rawHeight": 64,
                        "bbox": [0, 0, 64, 64],
                    },
                    {
                        "name": "1$2",
                        "groupIndex": 1,
                        "face": None,
                        "alpha": None,
                        "isBody": False,
                        "isWholeBody": False,
                        "rawWidth": 16,
                        "rawHeight": 16,
                        "bbox": [0, 0, 16, 16],
                    },
                    {
                        "name": "p1$2",
                        "groupIndex": 1,
                        "face": face,
                        "alpha": None,
                        "isBody": True,
                        "isWholeBody": False,
                        "rawWidth": 64,
                        "rawHeight": 64,
                        "bbox": [0, 0, 64, 64],
                    },
                    {
                        "name": "1$3",
                        "groupIndex": 2,
                        "face": None,
                        "alpha": None,
                        "isBody": False,
                        "isWholeBody": False,
                        "rawWidth": 16,
                        "rawHeight": 16,
                        "bbox": [0, 0, 16, 16],
                    },
                    {
                        "name": "p1$3",
                        "groupIndex": 2,
                        "face": face,
                        "alpha": None,
                        "isBody": True,
                        "isWholeBody": False,
                        "rawWidth": 64,
                        "rawHeight": 64,
                        "bbox": [0, 0, 64, 64],
                    },
                ],
            }
        }
    }
    layouts = tmp_path / "layouts.json"
    layouts.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    hub = tmp_path / "hub.json"
    hub.write_text("{}", encoding="utf-8")
    catalog = tmp_path / "catalog.json"
    catalog.write_text('{"characters": {}}', encoding="utf-8")

    def page(color: tuple[int, int, int], group: int) -> str:
        canvas = Image.new("RGB", (sheet.PAGE_WIDTH, sheet.PAGE_HEIGHT), (8, 10, 14))
        draw = ImageDraw.Draw(canvas)
        start = (sheet.PAGE_WIDTH - sheet.PAGE_CELL * 2) // 2
        for index in range(2):
            left = start + index * sheet.PAGE_CELL
            draw.rectangle(
                [left, 0, left + sheet.PAGE_CELL - 1, sheet.PAGE_CELL - 1], fill=color
            )
        relative = f"pages/{PACK}__g{group}__p1.png"
        canvas.save(batch / relative)
        manifest = {
            "pageKey": f"{PACK}|{group}|1",
            "pack": PACK,
            "groupIndex": group,
            "page": 1,
            "image": relative,
            "base": {
                "id": f"{PACK}|{group}|{PACK}${group + 1}",
                "sprite": f"{PACK}${group + 1}",
            },
            "diffs": [
                {
                    "id": f"{PACK}|{group}|1${group + 1}",
                    "sprite": f"1${group + 1}",
                }
            ],
            "cropDecision": {"box": [0, 0, 64, 64], "faceShortInCell": 80.0},
        }
        (batch / "pages" / f"{PACK}__g{group}__p1.manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
        )
        return relative

    page((0, 0, 255), 0)
    page((255, 0, 0), 2)

    def item(group: int, *, inherited: int | None = None) -> dict:
        payload = {
            "id": f"{PACK}|{group}|1${group + 1}",
            "coreEmotion": "平静",
            "eyes": "open",
            "mouth": "closed",
            "nuanceTags": ["测试"],
            "usageContexts": ["测试"],
            "evidenceSource": "visual+ref",
            "confidence": 0.80,
            "visualCue": "",
            "reviewStatus": "auto",
        }
        if inherited is not None:
            payload["inheritedFromGroup"] = inherited
        return payload

    (batch / "merged" / f"{PACK}__g0.json").write_text(
        json.dumps({"pack": PACK, "groupIndex": 0, "items": [item(0)]}, ensure_ascii=False),
        encoding="utf-8",
    )
    (batch / "merged" / f"{PACK}__g1.json").write_text(
        json.dumps(
            {"pack": PACK, "groupIndex": 1, "items": [item(1, inherited=0)]},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (batch / "merged" / f"{PACK}__g2.json").write_text(
        json.dumps({"pack": PACK, "groupIndex": 2, "items": [item(2)]}, ensure_ascii=False),
        encoding="utf-8",
    )

    return {
        "batch_root": root,
        "layouts": layouts,
        "hub": hub,
        "catalog": catalog,
        "assets": assets,
        "out": out,
    }


def _generate(fixture: dict[str, Path], **kwargs) -> dict:
    return sheet.generate(
        batch_name=BATCH,
        batch_root=fixture["batch_root"],
        assets_root=fixture["assets"],
        layouts_path=fixture["layouts"],
        hub_path=fixture["hub"],
        catalog_path=fixture["catalog"],
        fixed_time="2026-11-26T00:00:00Z",
        **kwargs,
    )


def _manifest(path: str) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def test_multi_group_uses_own_base_page(tmp_path: Path) -> None:
    fixture = _build_fixture(tmp_path)
    result = _generate(fixture, mode="all", out_prefix=fixture["out"] / "all")
    assert result["selected"] == 3
    sheet_path = Path(result["sheets"][0]["path"])
    manifest = _manifest(result["sheets"][0]["manifest"])
    cells = {cell["groupIndex"]: cell for cell in manifest["cells"]}

    image = Image.open(sheet_path).convert("RGB")
    g0 = cells[0]["cellBox"]
    g2 = cells[2]["cellBox"]
    assert cells[2]["sourcePage"] == "pages/p1__g2__p1.png"
    assert image.getpixel((g0[0] + 20, g0[1] + 300)) == (0, 0, 255)
    assert image.getpixel((g2[0] + 20, g2[1] + 300)) == (255, 0, 0)


def test_inherited_group_synthesis_alpha_and_color(tmp_path: Path) -> None:
    fixture = _build_fixture(tmp_path)
    result = _generate(fixture, mode="all", out_prefix=fixture["out"] / "inherit")
    sheet_path = Path(result["sheets"][0]["path"])
    manifest = _manifest(result["sheets"][0]["manifest"])
    cell = next(row for row in manifest["cells"] if row["groupIndex"] == 1)
    assert cell["synthesized"] is True
    assert cell["sourcePage"] is None

    image = Image.open(sheet_path).convert("RGB")
    x0, y0, _x1, _y1 = cell["cellBox"]
    checker = {
        sheet.CHECKER_DARK,
        sheet.CHECKER_LIGHT,
    }
    sampled = {
        image.getpixel((x0 + x, y0 + y))
        for x in range(240, 321, 10)
        for y in range(140, 321, 10)
    }
    assert sampled == checker
    face = image.getpixel((x0 + 130, y0 + 160))
    assert face[0] > 200 and face[1] < 40 and face[2] < 40


def test_output_has_variance(tmp_path: Path) -> None:
    fixture = _build_fixture(tmp_path)
    result = _generate(fixture, mode="all", out_prefix=fixture["out"] / "variance")
    for row in result["sheets"]:
        image = Image.open(row["path"]).convert("RGB")
        assert sum(ImageStat.Stat(image).var) > 0


def test_pagination_and_dedup(tmp_path: Path) -> None:
    fixture = _build_fixture(tmp_path)
    result = _generate(
        fixture,
        mode="all",
        out_prefix=fixture["out"] / "paged",
        max_per_sheet=2,
    )
    assert len(result["sheets"]) == 2
    ids: list[str] = []
    for row in result["sheets"]:
        assert Path(row["path"]).is_file()
        assert Path(row["manifest"]).is_file()
        ids.extend(cell["id"] for cell in _manifest(row["manifest"])["cells"])
    assert len(ids) == 3
    assert len(set(ids)) == 3


def test_manifest_structure(tmp_path: Path) -> None:
    fixture = _build_fixture(tmp_path)
    result = _generate(fixture, mode="all", out_prefix=fixture["out"] / "manifest")
    manifest = _manifest(result["sheets"][0]["manifest"])
    for key in (
        "schemaVersion",
        "batch",
        "mode",
        "generatedAt",
        "selection",
        "sheet",
        "cells",
    ):
        assert key in manifest
    assert manifest["sheet"]["width"] > 0
    assert manifest["sheet"]["height"] > 0
    assert manifest["selection"]["selectedCount"] == 3
    for cell in manifest["cells"]:
        for key in (
            "index",
            "pack",
            "groupIndex",
            "id",
            "sprite",
            "coreEmotion",
            "confidence",
            "evidenceSource",
            "inherited",
            "sourcePage",
            "synthesized",
            "cellBox",
            "baseSprite",
            "riskTags",
        ):
            assert key in cell
