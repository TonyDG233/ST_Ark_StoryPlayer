"""R1 表情批次与结果校验的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

from PIL import Image, ImageDraw

from tagging import face_batches, validate_face_results, validate_pose_results

FIXED = "2026-11-24T00:00:00Z"
FIXED_2 = "2026-11-24T01:00:00Z"


def _image(path: Path, size: tuple[int, int], rect: tuple[int, int, int, int]) -> None:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(image).rectangle(rect, fill=(120, 140, 160, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _patch(path: Path, size: tuple[int, int], rect: tuple[int, int, int, int]) -> None:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(image).rectangle(rect, fill=(120, 140, 160, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _sprite(
    name: str,
    *,
    group_index: int = 0,
    alias: str = "",
    body: bool = False,
    face: list[int] | None = None,
    bbox: list[int] | None = None,
    raw: tuple[int, int] = (300, 400),
) -> dict:
    return {
        "name": name,
        "alias": alias,
        "isBody": body,
        "face": face,
        "groupIndex": group_index,
        "bbox": bbox or [0, 0, raw[0], raw[1]],
        "rawWidth": raw[0],
        "rawHeight": raw[1],
    }


def _environment(tmp_path: Path) -> tuple[Path, Path, Path]:
    assets = tmp_path / "assets"

    head_dir = assets / "p_head"
    for index in range(1, 5):
        _image(head_dir / f"T_p_head_{index}.png", (300, 400), (20, 10, 279, 389))
    for index in (2, 3, 4):
        image = Image.open(head_dir / f"T_p_head_{index}.png").convert("RGBA")
        ImageDraw.Draw(image).rectangle([130, 60, 170, 100], fill=(240, 80, 70, 255))
        image.save(head_dir / f"T_p_head_{index}.png")
    _image(head_dir / "T_p_head_solo.png", (300, 400), (20, 10, 279, 389))

    face_dir = assets / "p_face"
    _image(face_dir / "T_p_face_body.png", (512, 512), (20, 20, 491, 491))
    for index in range(1, 5):
        _patch(face_dir / f"T_{index}_1.png", (128, 128), (4, 4, 124, 124))

    single_dir = assets / "p_single"
    _image(single_dir / "T_p_single.png", (300, 400), (20, 10, 279, 389))

    kalts_dir = assets / "char_p_kalts"
    for index in range(1, 4):
        _image(
            kalts_dir / f"T_char_p_kalts_{index}.png",
            (300, 400),
            (20, 10, 279, 389),
        )
    for index in (2, 3):
        image = Image.open(kalts_dir / f"T_char_p_kalts_{index}.png").convert("RGBA")
        ImageDraw.Draw(image).rectangle([130, 60, 170, 100], fill=(240, 80, 70, 255))
        image.save(kalts_dir / f"T_char_p_kalts_{index}.png")

    ebn_dir = assets / "avg_4046_ebnhlz_1"
    _image(ebn_dir / "T_avg_4046_ebnhlz_1_1.png", (512, 512), (20, 20, 491, 491))
    _image(ebn_dir / "T_avg_4046_ebnhlz_1_2.png", (512, 512), (20, 20, 491, 491))
    for index in range(1, 5):
        _patch(ebn_dir / f"T_{index}_1.png", (128, 128), (4, 4, 124, 124))
        _patch(ebn_dir / f"T_{index}_2.png", (128, 128), (4, 4, 124, 124))

    layout = {
        "portraits": {
            "p_head": {
                "bodySprite": "p_head_1",
                "sprites": [
                    _sprite("p_head_1", alias="normal", body=True),
                    _sprite("p_head_2"),
                    _sprite("p_head_3"),
                    _sprite("p_head_4"),
                    _sprite("p_head_solo", group_index=1, body=True),
                ],
            },
            "p_face": {
                "bodySprite": "p_face_body",
                "sprites": [
                    _sprite(
                        "p_face_body",
                        body=True,
                        face=[100, 100, 300, 300],
                        bbox=[20, 20, 491, 491],
                        raw=(512, 512),
                    ),
                    *[
                        _sprite(
                            f"{index}$1",
                            alias="normal" if index == 1 else "",
                            raw=(128, 128),
                        )
                        for index in range(1, 5)
                    ],
                ],
            },
            "p_single": {
                "bodySprite": "p_single",
                "sprites": [_sprite("p_single", body=True)],
            },
            "char_p_kalts": {
                "bodySprite": "char_p_kalts_1",
                "sprites": [
                    _sprite("char_p_kalts_1", alias="normal", body=True),
                    _sprite("char_p_kalts_2"),
                    _sprite("char_p_kalts_3"),
                ],
            },
            "avg_p_kalts": {
                "bodySprite": "avg_p_kalts$1",
                "sprites": [
                    _sprite(
                        "avg_p_kalts$1",
                        body=True,
                        face=[330, 120, 390, 240],
                        bbox=[60, 20, 559, 789],
                        raw=(600, 800),
                    )
                ],
            },
            "avg_4046_ebnhlz_1": {
                "bodySprite": "avg_4046_ebnhlz_1$1",
                "sprites": [
                    *[
                        _sprite(
                            f"{index}$1",
                            group_index=0,
                            raw=(128, 128),
                        )
                        for index in range(1, 5)
                    ],
                    _sprite(
                        "avg_4046_ebnhlz_1$1",
                        group_index=0,
                        body=True,
                        face=[200, 120, 280, 220],
                        bbox=[20, 20, 491, 491],
                        raw=(512, 512),
                    ),
                    *[
                        _sprite(
                            f"{index}$2",
                            group_index=1,
                            raw=(128, 128),
                        )
                        for index in range(1, 5)
                    ],
                    _sprite(
                        "avg_4046_ebnhlz_1$2",
                        group_index=1,
                        body=True,
                        face=[200, 120, 280, 220],
                        bbox=[20, 20, 491, 491],
                        raw=(512, 512),
                    ),
                ],
            },
        }
    }
    catalog = {
        "characters": {
            "p_head": {
                "name": "头包",
                "frequency": 300,
                "observedSpeakers": [{"name": "甲", "count": 2}],
            },
            "p_face": {
                "name": "脸包",
                "frequency": 200,
                "observedSpeakers": [{"name": "乙", "count": 2}],
            },
            "p_single": {"name": "单包", "frequency": 100, "observedSpeakers": []},
            "avg_4046_ebnhlz_1": {
                "name": "黑键",
                "frequency": 400,
                "observedSpeakers": [{"name": "黑键", "count": 3}],
            },
        }
    }
    layout_path = tmp_path / "layout.json"
    catalog_path = tmp_path / "catalog.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    return layout_path, catalog_path, assets


def _options(tmp_path: Path, **overrides: object) -> face_batches.BuildOptions:
    layout_path, catalog_path, assets = _environment(tmp_path)
    options = face_batches.BuildOptions(
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=assets,
        out_dir=tmp_path / "face",
        packs=("p_head", "p_face", "p_single", "avg_4046_ebnhlz_1"),
        max_diffs=3,
        fixed_time=FIXED,
    )
    for key, value in overrides.items():
        setattr(options, key, value)
    return options


def _groups(summary: dict) -> dict[tuple[str, int], dict]:
    return {(item["pack"], item["groupIndex"]): item for item in summary["groups"]}


def _read_manifest(options: face_batches.BuildOptions, group: dict) -> dict:
    return json.loads(
        (options.out_dir / group["manifest"]).read_text(encoding="utf-8")
    )


def _write_results(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _valid_items(manifest: dict) -> list[dict]:
    return [
        {
            "id": item["id"],
            "emotion": "平静",
            "eyes": "open",
            "mouth": "closed",
            "secondaryEmotion": None,
            "confidence": 0.8,
            "visualCue": "眼睛放松，嘴角平直",
        }
        for item in manifest["items"]
    ]


def test_build_writes_single_row_groups_and_skips_single_sprite(tmp_path: Path) -> None:
    options = _options(tmp_path)
    summary = face_batches.build_batches(options)

    groups = _groups(summary)
    assert set(groups) == {
        ("p_head", 0),
        ("p_face", 0),
        ("avg_4046_ebnhlz_1", 0),
        ("avg_4046_ebnhlz_1", 1),
    }
    assert summary["groupCount"] == 4
    assert summary["cellCount"] == 16

    skipped = {(item["pack"], item["groupIndex"]) for item in summary["singleSpriteGroups"]}
    assert skipped == {("p_head", 1), ("p_single", 0)}

    for group in summary["groups"]:
        manifest_path = options.out_dir / group["manifest"]
        assert manifest_path.is_file()
        image_path = options.out_dir / manifest_path.name.replace(
            ".manifest.json", ".png"
        )
        assert image_path.is_file()
        with Image.open(image_path) as image:
            assert image.size == (1280, 320)
        manifest = _read_manifest(options, group)
        assert manifest["singleSprite"] is False
        assert 3 <= len(manifest["items"]) <= 4
        assert manifest["items"][0]["role"] == "base"
        assert all(item["role"] == "diff" for item in manifest["items"][1:])
        assert all(item["emotionPrior"] == ["甲"] if group["pack"] == "p_head" else True for item in manifest["items"])
        crop = manifest["crop"]
        assert crop["width"] == crop["height"]
        for item in manifest["items"]:
            assert item["cellIndex"] >= 1
            assert "id" in item and item["id"]
            assert item["diff"] is None if item["role"] == "base" else item["diff"]

    head = _read_manifest(options, groups[("p_head", 0)])
    assert head["crop"]["source"] == "diffUnion"
    face = _read_manifest(options, groups[("p_face", 0)])
    assert face["crop"]["source"] == "faceRect"

    compare = summary["groupCompare"]
    assert compare["image"] == "avg_4046_ebnhlz_1_group_compare.png"
    assert (options.out_dir / compare["image"]).is_file()
    assert compare["width"] == 1280
    assert compare["height"] == 760
    assert [item["groupIndex"] for item in compare["groups"]] == [0, 1]
    assert [item["crop"]["source"] for item in compare["groups"]] == [
        "halfBody",
        "halfBody",
    ]


def test_group_manifest_crop_and_resume(tmp_path: Path) -> None:
    options = _options(tmp_path)
    first = face_batches.build_batches(options)
    group = _groups(first)[("avg_4046_ebnhlz_1", 0)]
    manifest_path = options.out_dir / group["manifest"]
    before = manifest_path.read_bytes()
    manifest = json.loads(before.decode("utf-8"))
    expected = face_batches.face_square_crop_box([200, 120, 280, 220], (512, 512))
    assert manifest["crop"] == {
        "x": expected[0],
        "y": expected[1],
        "width": expected[2] - expected[0],
        "height": expected[3] - expected[1],
        "source": "faceRect",
    }

    resumed = face_batches.build_batches(
        face_batches.BuildOptions(
            layout_path=options.layout_path,
            catalog_path=options.catalog_path,
            assets_dir=options.assets_dir,
            out_dir=options.out_dir,
            packs=options.packs,
            max_diffs=options.max_diffs,
            fixed_time=FIXED_2,
        )
    )
    assert resumed["writtenGroups"] == []
    assert len(resumed["resumedGroups"]) == 4
    assert manifest_path.read_bytes() == before

    forced = face_batches.build_batches(
        face_batches.BuildOptions(
            layout_path=options.layout_path,
            catalog_path=options.catalog_path,
            assets_dir=options.assets_dir,
            out_dir=options.out_dir,
            packs=options.packs,
            max_diffs=options.max_diffs,
            fixed_time=FIXED_2,
            force=True,
        )
    )
    assert len(forced["writtenGroups"]) == 4


def test_face_square_crop_box_contains_mouth_and_has_minimum_side() -> None:
    box = face_batches.face_square_crop_box([160, 120, 240, 180], (512, 512))
    x0, y0, x1, y1 = box
    assert x1 - x0 == y1 - y0
    assert x1 - x0 >= face_batches.MIN_FACE_CROP_SIDE
    assert x0 <= 160 and y0 <= 120 and x1 >= 240 and y1 >= 180
    assert y1 >= 180 + (y1 - y0) * 0.15

    clamped = face_batches.face_square_crop_box([10, 10, 90, 70], (512, 512))
    assert clamped[0] == 0 and clamped[1] == 0
    assert clamped[2] - clamped[0] == clamped[3] - clamped[1]


def test_companion_face_rect_crop_is_shared_and_covers_mouth(
    tmp_path: Path, monkeypatch
) -> None:
    _layout, _catalog, assets = _environment(tmp_path)
    options = face_batches.BuildOptions(
        layout_path=tmp_path / "layout.json",
        catalog_path=tmp_path / "catalog.json",
        assets_dir=assets,
        out_dir=tmp_path / "face",
        packs=("char_p_kalts",),
        max_diffs=3,
        fixed_time=FIXED,
    )
    rendered: list[tuple[int, int, int, int]] = []
    original = face_batches._render_cell

    def _spy(cell, index, crop):
        rendered.append(crop)
        return original(cell, index, crop)

    monkeypatch.setattr(face_batches, "_render_cell", _spy)
    summary = face_batches.build_batches(options)

    group = _groups(summary)[("char_p_kalts", 0)]
    crop = _read_manifest(options, group)["crop"]
    assert crop["source"] == "faceRect"
    assert crop["width"] == crop["height"] >= face_batches.MIN_FACE_CROP_SIDE
    assert (crop["x"], crop["y"]) == (80, 0)
    assert crop["y"] + crop["height"] > 140
    assert len(rendered) == 3
    assert len(set(rendered)) == 1
    assert rendered[0] == (
        crop["x"],
        crop["y"],
        crop["x"] + crop["width"],
        crop["y"] + crop["height"],
    )


def test_diff_union_crop_reaches_head_lower_edge(tmp_path: Path) -> None:
    options = _options(tmp_path)
    summary = face_batches.build_batches(options)
    head = _read_manifest(options, _groups(summary)[("p_head", 0)])
    crop = head["crop"]
    assert crop["source"] == "diffUnion"
    assert crop["width"] == crop["height"]
    assert crop["y"] + crop["height"] >= int(400 * face_batches.HEAD_LOWER_RATIO)


def test_validate_face_results_accepts_new_items_schema(tmp_path: Path) -> None:
    options = _options(tmp_path)
    summary = face_batches.build_batches(options)
    results = tmp_path / "results"
    manifests = validate_face_results.discover_manifests(options.out_dir)
    for _path, manifest in manifests:
        _write_results(
            results / f"{manifest['pack']}_g{manifest['groupIndex']}.json",
            {
                "pack": manifest["pack"],
                "groupIndex": manifest["groupIndex"],
                "poseState": "站立",
                "items": _valid_items(manifest),
            },
        )
    report = validate_face_results.validate_face_results(
        face_dir=options.out_dir, results_dir=results
    )
    assert report["ok"] is True
    assert report["groupCount"] == 4
    assert report["expectedCount"] == summary["cellCount"]
    assert validate_face_results.main(
        ["--face", str(options.out_dir), "--results", str(results)]
    ) == 0


def test_validate_face_results_rejects_cells_and_bad_values(tmp_path: Path) -> None:
    options = _options(tmp_path)
    face_batches.build_batches(options)
    manifests = validate_face_results.discover_manifests(options.out_dir)
    _path, manifest = manifests[0]
    group_key = (manifest["pack"], manifest["groupIndex"])
    valid = _valid_items(manifest)

    def _run(payload: dict, name: str) -> dict:
        results = tmp_path / name
        _write_results(
            results / f"{group_key[0]}_g{group_key[1]}.json",
            payload,
        )
        return validate_face_results.validate_face_results(
            face_dir=options.out_dir, results_dir=results
        )

    cells = _run(
        {
            "pack": group_key[0],
            "groupIndex": group_key[1],
            "poseState": "站立",
            "cells": valid,
        },
        "cells",
    )
    assert cells["ok"] is False
    assert any("禁止 cells" in error for failure in cells["failures"] for error in failure["errors"])

    missing = _run(
        {
            "pack": group_key[0],
            "groupIndex": group_key[1],
            "poseState": "站立",
            "items": valid[:-1],
        },
        "missing",
    )
    assert missing["ok"] is False

    extra = _run(
        {
            "pack": group_key[0],
            "groupIndex": group_key[1],
            "poseState": "站立",
            "items": valid + [dict(valid[0], id="extra|0|x")],
        },
        "extra",
    )
    assert extra["ok"] is False

    for position, (key, value) in enumerate(
        (
            ("emotion", "狂喜"),
            ("eyes", "sleepy"),
            ("mouth", "grin"),
            ("secondaryEmotion", "狂喜"),
            ("confidence", 1.5),
            ("confidence", True),
            ("visualCue", "   "),
        )
    ):
        items = [dict(item) for item in valid]
        items[0][key] = value
        report = _run(
            {
                "pack": group_key[0],
                "groupIndex": group_key[1],
                "poseState": "站立",
                "items": items,
            },
            f"bad-{position}",
        )
        assert report["ok"] is False


def test_validate_pose_results_schema(tmp_path: Path) -> None:
    results = tmp_path / "pose"
    _write_results(
        results / "compare.json",
        {
            "pack": "avg_4046_ebnhlz_1",
            "groups": [
                {"groupIndex": 0, "poseState": "持杖站立"},
                {"groupIndex": 1, "poseState": "侧身"},
            ],
        },
    )
    report = validate_pose_results.validate_pose_results(results_path=results)
    assert report["ok"] is True
    assert report["checkedGroups"] == 2

    bad = tmp_path / "pose-bad"
    _write_results(
        bad / "compare.json",
        {
            "pack": "avg_4046_ebnhlz_1",
            "groups": [
                {"groupIndex": 0, "poseState": ""},
                {"groupIndex": 1, "poseState": "侧身", "items": [{"id": "x"}]},
            ],
        },
    )
    bad_report = validate_pose_results.validate_pose_results(results_path=bad)
    assert bad_report["ok"] is False

    cells = tmp_path / "pose-cells"
    _write_results(
        cells / "compare.json",
        {"pack": "avg_4046_ebnhlz_1", "groups": [], "cells": []},
    )
    assert validate_pose_results.validate_pose_results(results_path=cells)["ok"] is False

