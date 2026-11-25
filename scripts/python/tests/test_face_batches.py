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
        ImageDraw.Draw(image).rectangle([150, 70, 153, 73], fill=(240, 80, 70, 255))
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
            "coreEmotion": "平静",
            "faceOccluded": False,
            "nuanceTags": ["克制无奈", "礼貌疏离"],
            "eyes": "open",
            "mouth": "closed",
            "usageContexts": ["面对沉重真相或棘手妥协时", "评估局势、审慎追问时"],
            "evidenceSource": (
                "visual+script+alias" if item.get("alias") else "visual+script"
            ),
            "confidence": 0.86,
            "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。",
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
    assert compare["image"] == "avg_4046_ebnhlz_1_group_compare_4d.png"
    assert (options.out_dir / compare["image"]).is_file()
    assert compare["width"] == 1280
    assert compare["height"] == 816
    assert compare["dimensions"] == list(face_batches.STATE_DIMENSIONS)
    assert compare["dimensions"][0] == "outfit"
    assert [item["groupIndex"] for item in compare["groups"]] == [0, 1]
    assert [item["crop"]["source"] for item in compare["groups"]] == [
        "halfBody",
        "halfBody",
    ]
    assert all(item["dimensions"] == list(face_batches.STATE_DIMENSIONS) for item in compare["groups"])

    for group in summary["groups"]:
        assert group["promptPath"].endswith(
            f"{group['pack']}_g{group['groupIndex']}.prompt.md"
        )
        assert group["refBandPath"] is None
        assert group["refBandNote"] is None
    assert summary["referenceBand"] is None
    head_manifest = _read_manifest(options, groups[("p_head", 0)])
    assert head_manifest["promptPath"] == (
        "reference/tagging_tasks/portrait_face/prompts/p_head_g0.prompt.md"
    )
    assert head_manifest["refBandPath"] is None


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
    manifest = _read_manifest(options, group)
    crop = manifest["crop"]
    decision = manifest["cropDecision"]
    assert crop["source"] == "companionFaceRect"
    assert decision["source"] == "companionFaceRect"
    assert decision["cc"] == 0
    limit = decision["limit"]
    assert crop["width"] == crop["height"] <= limit
    assert crop["width"] >= min(face_batches.MIN_FACE_CROP_SIDE, limit)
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


def test_reference_band_uses_avg_diff_and_keeps_three_cell_bottom(tmp_path: Path) -> None:
    assets = tmp_path / "assets"
    kalts_dir = assets / "char_003_kalts_1"
    for index in range(1, 4):
        _image(kalts_dir / f"T_char_003_kalts_{index}.png", (300, 400), (20, 10, 279, 389))

    source_dir = assets / "avg_003_kalts_1"
    _image(source_dir / "T_avg_003_kalts_1_1.png", (512, 512), (20, 20, 491, 491))
    for index in range(1, 7):
        _patch(source_dir / f"T_{index}_1.png", (128, 128), (4, 4, 124, 124))

    layout = {
        "portraits": {
            "char_003_kalts_1": {
                "bodySprite": "char_003_kalts_1",
                "sprites": [
                    _sprite("char_003_kalts_1", alias="normal", body=True),
                    _sprite("char_003_kalts_2"),
                    _sprite("char_003_kalts_3"),
                ],
            },
            "avg_003_kalts_1": {
                "bodySprite": "avg_003_kalts_1$1",
                "sprites": [
                    *[_sprite(f"{index}$1", raw=(128, 128)) for index in range(1, 7)],
                    _sprite(
                        "avg_003_kalts_1$1",
                        body=True,
                        face=[100, 100, 300, 300],
                        bbox=[20, 20, 491, 491],
                        raw=(512, 512),
                    ),
                ],
            },
        }
    }
    catalog = {
        "characters": {
            "char_003_kalts_1": {
                "name": "凯尔希",
                "frequency": 10,
                "observedSpeakers": [{"name": "凯尔希", "count": 2}],
            }
        }
    }
    layout_path = tmp_path / "layout.json"
    catalog_path = tmp_path / "catalog.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    options = face_batches.BuildOptions(
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=assets,
        out_dir=tmp_path / "face",
        packs=("char_003_kalts_1",),
        max_diffs=3,
        fixed_time=FIXED,
    )
    summary = face_batches.build_batches(options)

    assert summary["referenceBand"] is not None
    band = summary["referenceBand"]
    assert band["image"] == "char_003_kalts_1_g0_refband.png"
    assert band["width"] == 1280
    assert band["height"] > 320
    assert band["sourcePack"] == "avg_003_kalts_1"
    assert 4 <= band["count"] <= 6
    band_path = options.out_dir / band["image"]
    assert band_path.is_file()
    with Image.open(band_path) as image:
        assert image.size == (band["width"], band["height"])

    manifest = _read_manifest(options, summary["groups"][0])
    assert manifest["refBandPath"] == (
        "reference/tagging_tasks/portrait_face/batches/char_003_kalts_1_g0_refband.png"
    )
    assert manifest["refBandNote"] == "REFERENCE ONLY - DO NOT LABEL；01 BASE=该角色常态 0 点"
    assert manifest["promptPath"].endswith("char_003_kalts_1_g0.prompt.md")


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


def test_validate_face_results_accepts_inherited_and_new_evidence(tmp_path: Path) -> None:
    options = _options(tmp_path)
    face_batches.build_batches(options)
    results = tmp_path / "results-inherited"
    manifests = validate_face_results.discover_manifests(options.out_dir)
    for _path, manifest in manifests:
        items = _valid_items(manifest)
        if manifest["pack"] == "avg_4046_ebnhlz_1" and manifest["groupIndex"] == 1:
            items[0]["inheritedFromGroup"] = 0
            items[1].update({"evidenceSource": "visual+alias", "confidence": 0.90})
            items[2].update({"evidenceSource": "ref", "confidence": 0.75})
            items[3].update(
                {"evidenceSource": "visual+ref+script+alias", "confidence": 0.95}
            )
        _write_results(
            results / f"{manifest['pack']}_g{manifest['groupIndex']}.json",
            {
                "pack": manifest["pack"],
                "groupIndex": manifest["groupIndex"],
                "items": items,
            },
        )
    report = validate_face_results.validate_face_results(
        face_dir=options.out_dir, results_dir=results
    )
    assert report["ok"] is True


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
            "items": valid[:-1],
        },
        "missing",
    )
    assert missing["ok"] is False

    extra = _run(
        {
            "pack": group_key[0],
            "groupIndex": group_key[1],
            "items": valid + [dict(valid[0], id="extra|0|x")],
        },
        "extra",
    )
    assert extra["ok"] is False

    for position, (key, value) in enumerate(
        (
            ("coreEmotion", "狂喜"),
            ("faceOccluded", "false"),
            ("eyes", "sleepy"),
            ("mouth", "grin"),
            ("nuanceTags", ["只有一项"]),
            ("nuanceTags", ["一", "二", "三", "四", "五"]),
            ("nuanceTags", ["眉眼放松", "唇线平直"]),
            ("nuanceTags", ["上眼睑半垂", "下颌微收"]),
            ("usageContexts", []),
            ("usageContexts", ["一", "二", "三"]),
            ("usageContexts", ["面对"]),
            ("usageContexts", ["常规对话"]),
            ("usageContexts", ["审阅申请"]),
            ("evidenceSource", "guess"),
            ("confidence", 0.5),
            ("confidence", 0.99),
            ("confidence", True),
            ("visualCue", "   "),
            ("inheritedFromGroup", "0"),
            ("inheritedFromGroup", -1),
            ("reviewStatus", "pending"),
            ("emotion", "平静"),
            ("secondaryEmotion", "平静"),
        )
    ):
        items = [dict(item) for item in valid]
        items[0][key] = value
        report = _run(
            {
                "pack": group_key[0],
                "groupIndex": group_key[1],
                "items": items,
            },
            f"bad-{position}",
        )
        assert report["ok"] is False

    occluded_dir = tmp_path / "occluded"
    for _manifest_path, current in manifests:
        current_items = _valid_items(current)
        if (current["pack"], current["groupIndex"]) == group_key:
            current_items[0].update(
                {
                    "coreEmotion": None,
                    "faceOccluded": True,
                    "nuanceTags": ["面部被面具遮挡", "仅见眼部轮廓"],
                    "eyes": "occluded",
                    "mouth": "occluded",
                    "evidenceSource": "visual+script",
                    "confidence": 0.86,
                }
            )
        _write_results(
            occluded_dir / f"{current['pack']}_g{current['groupIndex']}.json",
            {
                "pack": current["pack"],
                "groupIndex": current["groupIndex"],
                "items": current_items,
            },
        )
    occluded = validate_face_results.validate_face_results(
        face_dir=options.out_dir, results_dir=occluded_dir
    )
    assert occluded["ok"] is True

    extra_field = _run(
        {
            "pack": group_key[0],
            "groupIndex": group_key[1],
            "poseState": "站立",
            "items": valid,
        },
        "extra-field",
    )
    assert extra_field["ok"] is False
    assert any(
        "多余顶层字段" in error
        for failure in extra_field["failures"]
        for error in failure["errors"]
    )


def _state(group_index: int, **overrides: object) -> dict:
    payload = {
        "groupIndex": group_index,
        "outfit": "常规制服",
        "prop": "法杖",
        "pose": "持杖侧身站立",
        "sceneUsage": "战斗施术",
        "shortLabel": "常规持杖",
    }
    payload.update(overrides)
    return payload


def test_validate_pose_results_four_dimension_schema(tmp_path: Path) -> None:
    results = tmp_path / "pose"
    _write_results(
        results / "compare.json",
        {
            "pack": "avg_4046_ebnhlz_1",
            "groups": [_state(0), _state(1, prop="长笛", pose="竖笛而立")],
        },
    )
    report = validate_pose_results.validate_pose_results(results_path=results)
    assert report["ok"] is True
    assert report["checkedGroups"] == 2

    def _bad(name: str, group: dict) -> dict:
        directory = tmp_path / name
        _write_results(
            directory / "compare.json",
            {"pack": "avg_4046_ebnhlz_1", "groups": [group]},
        )
        return validate_pose_results.validate_pose_results(results_path=directory)

    assert _bad("legacy", _state(0, poseState="持杖站立"))["ok"] is False
    assert _bad("missing", {key: value for key, value in _state(0).items() if key != "prop"})["ok"] is False
    assert _bad("empty", _state(0, pose="  "))["ok"] is False
    assert _bad("extra", _state(0, visualDiff="左手抬起"))["ok"] is False
    wrong_order = _state(0)
    wrong_order = {
        "groupIndex": 0,
        "prop": wrong_order["prop"],
        "outfit": wrong_order["outfit"],
        "pose": wrong_order["pose"],
        "sceneUsage": wrong_order["sceneUsage"],
        "shortLabel": wrong_order["shortLabel"],
    }
    assert _bad("order", wrong_order)["ok"] is False

    bad_item = _state(0)
    bad_item["items"] = [{"id": "x"}]
    assert _bad("items", bad_item)["ok"] is False

    cells = tmp_path / "pose-cells"
    _write_results(
        cells / "compare.json",
        {"pack": "avg_4046_ebnhlz_1", "groups": [], "cells": []},
    )
    assert validate_pose_results.validate_pose_results(results_path=cells)["ok"] is False


def test_evidence_sources_include_visual_ref_script_without_alias(tmp_path: Path) -> None:
    assert "visual+ref+script" in face_batches.EVIDENCE_SOURCES
    assert face_batches.CONFIDENCE_BANDS["visual+ref+script"] == (0.85, 0.95)

    options = _options(tmp_path)
    face_batches.build_batches(options)
    results = tmp_path / "results-evidence"
    for _path, manifest in validate_face_results.discover_manifests(options.out_dir):
        items = _valid_items(manifest)
        target = next(
            item
            for item, meta in zip(items, manifest["items"])
            if not meta.get("alias")
        )
        target.update({"evidenceSource": "visual+ref+script", "confidence": 0.90})
        _write_results(
            results / f"{manifest['pack']}_g{manifest['groupIndex']}.json",
            {
                "pack": manifest["pack"],
                "groupIndex": manifest["groupIndex"],
                "items": items,
            },
        )
    report = validate_face_results.validate_face_results(
        face_dir=options.out_dir, results_dir=results
    )
    assert report["ok"] is True


def test_evidence_source_visual_ref_script_enforces_multi_signal_band(
    tmp_path: Path,
) -> None:
    options = _options(tmp_path)
    face_batches.build_batches(options)
    results = tmp_path / "results-evidence-band"
    for _path, manifest in validate_face_results.discover_manifests(options.out_dir):
        items = _valid_items(manifest)
        items[0].update({"evidenceSource": "visual+ref+script", "confidence": 0.80})
        _write_results(
            results / f"{manifest['pack']}_g{manifest['groupIndex']}.json",
            {
                "pack": manifest["pack"],
                "groupIndex": manifest["groupIndex"],
                "items": items,
            },
        )
    report = validate_face_results.validate_face_results(
        face_dir=options.out_dir, results_dir=results
    )
    assert report["ok"] is False
    assert any(
        "visual+ref+script" in error
        for failure in report["failures"]
        for error in failure["errors"]
    )

