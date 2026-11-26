"""b1_verify 打包器的合成用例：零截断分页、BASE 锚点、同组参照与覆盖率。"""

from __future__ import annotations

from pathlib import Path

import json

import pytest
from PIL import Image, ImageDraw

from tagging import build_b1_verify as b1

FIXED = "2026-11-24T00:00:00Z"


def _sprite(
    name: str,
    *,
    group_index: int = 0,
    body: bool = False,
    face: list[float] | None = None,
    bbox: list[int] | None = None,
    raw: tuple[int, int] = (400, 400),
) -> dict:
    return {
        "name": name,
        "alias": "",
        "isBody": body,
        "face": face,
        "groupIndex": group_index,
        "bbox": bbox or [60, 30, 340, 370],
        "rawWidth": raw[0],
        "rawHeight": raw[1],
    }


def _base_image(path: Path, size: tuple[int, int], body: tuple[int, int, int, int]) -> Image.Image:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle(body, fill=(150, 160, 175, 255))
    x0, y0, x1, y1 = body
    draw.rectangle(
        [
            x0 + (x1 - x0) // 3,
            y0 + (y1 - y0) // 12,
            x0 + 2 * (x1 - x0) // 3,
            y0 + (y1 - y0) // 3,
        ],
        fill=(205, 185, 165, 255),
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return image


def _expression_variant(base: Image.Image, path: Path, offset: int) -> None:
    image = base.copy()
    draw = ImageDraw.Draw(image)
    draw.rectangle(
        [150 + offset * 4, 90, 174 + offset * 4, 114], fill=(20, 20, 20, 255)
    )

    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _environment(tmp_path: Path) -> tuple[Path, Path, Path, Path, Path]:
    assets = tmp_path / "assets"
    char_dir = assets / "char_q_test_1"
    char_base = _base_image(char_dir / "T_char_q_test_1.png", (400, 400), (60, 30, 340, 370))
    for index in range(2, 9):
        _expression_variant(char_base, char_dir / f"T_char_q_test_{index}.png", index)
    body_variant = char_base.copy()
    ImageDraw.Draw(body_variant).rectangle([60, 30, 340, 370], fill=(20, 40, 200, 255))
    body_variant.save(char_dir / "T_char_q_test_9.png")

    avg_dir = assets / "avg_p_test_1"
    avg_base = _base_image(avg_dir / "T_avg_p_test_1_1.png", (512, 512), (100, 60, 420, 480))
    avg_base.save(avg_dir / "T_avg_p_test_1_1.png")
    face_rect = [200.0, 100.0, 300.0, 220.0]
    for head, group in ((1, 1), (2, 1), (3, 1), (4, 1), (1, 2), (2, 2)):
        patch = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
        draw = ImageDraw.Draw(patch)
        draw.rectangle([70, 70, 186, 186], fill=(205, 185, 165, 255))
        draw.rectangle([100 + head * 2, 100, 102 + head * 2, 102], fill=(10, 10, 10, 255))
        patch.save(avg_dir / f"T_{head}_{group}.png")

    layout = {
        "portraits": {
            "char_q_test_1": {
                "bodySprite": "char_q_test_1",
                "sprites": [
                    _sprite("char_q_test_1", body=True),
                    *[_sprite(f"char_q_test_{index}") for index in range(2, 10)],
                ],
            },
            "avg_p_test_1": {
                "bodySprite": "avg_p_test_1$1",
                "sprites": [
                    *[_sprite(f"{index}$1") for index in range(1, 5)],
                    _sprite("1$2"),
                    _sprite("2$2"),
                    _sprite(
                        "avg_p_test_1$1",
                        body=True,
                        face=face_rect,
                        bbox=[100, 60, 420, 480],
                        raw=(512, 512),
                    ),
                ],
            },
        }
    }
    catalog = {
        "characters": {
            "char_q_test_1": {"name": "测试甲", "frequency": 10, "packRole": "operator"},
            "avg_p_test_1": {"name": "测试乙", "frequency": 9, "packRole": "story_default"},
        }
    }
    layout_path = tmp_path / "layout.json"
    catalog_path = tmp_path / "catalog.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    stories = tmp_path / "stories"
    stories.mkdir(parents=True, exist_ok=True)
    bgm = tmp_path / "bgm.json"
    bgm.write_text(json.dumps({"bgm": {}}), encoding="utf-8")
    return layout_path, catalog_path, assets, stories, bgm


def _options(tmp_path: Path, packs: tuple[str, ...]) -> b1.B1Options:
    layout_path, catalog_path, assets, stories, bgm = _environment(tmp_path)
    return b1.B1Options(
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=assets,
        out_dir=tmp_path / "batch",
        stories_root=stories,
        bgm_catalog_path=bgm,
        packs=packs,
        fixed_time=FIXED,
    )


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_paginate_keeps_everything() -> None:
    assert b1.paginate([]) == []
    assert b1.paginate([1, 2, 3]) == [[1, 2, 3]]
    assert b1.paginate([1, 2, 3, 4]) == [[1, 2, 3], [4]]
    pages = b1.paginate(list(range(1, 8)))
    assert [len(page) for page in pages] == [3, 3, 1]
    assert [item for page in pages for item in page] == list(range(1, 8))


def test_build_pagination_base_anchor_and_coverage(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    manifest = b1.build_b1(options)
    root = options.out_dir
    on_disk = _load(root / "batch_manifest.json")
    assert on_disk["status"] == "pending"
    assert on_disk["totals"] == manifest["totals"]
    entry = on_disk["packs"][0]
    assert entry["sourceSpriteCount"] == 9
    assert entry["fullGroupDiffCount"] == 7
    assert entry["pageCount"] == 3
    assert [item["sprite"] for item in entry["excludedDiffs"]] == ["char_q_test_9"]
    assert [len(page["diffs"]) for page in entry["pages"]] == [3, 3, 1]

    base_id = entry["base"]["id"]
    union: list[str] = []
    for page in entry["pages"]:
        assert page["status"] == "pending"
        for key in (
            "pageKey",
            "pack",
            "groupIndex",
            "page",
            "totalPages",
            "base",
            "diffs",
            "expectedIds",
            "fullGroupDiffCount",
            "spectrum",
            "crop",
            "refband",
            "prompt",
        ):
            assert key in page
        assert page["pageKey"] == f"char_q_test_1|0|{page['page']}"
        assert page["base"]["role"] == "base"
        assert page["base"]["labelRequired"] is False
        assert page["base"]["id"] == base_id
        assert base_id not in page["expectedIds"]
        assert page["fullGroupDiffCount"] == 7
        assert page["spectrum"]["allDiffIds"] == entry["allDiffIds"]
        assert 1 <= len(page["diffs"]) <= 3
        union.extend(page["expectedIds"])
        assert (root / page["image"]).is_file()
        assert (root / page["manifest"]).is_file()
        assert (root / page["prompt"]).is_file()
        page_manifest = _load(root / page["manifest"])
        assert page_manifest["imageIssues"] == []
        assert all(
            isinstance(record["alias"], str)
            and isinstance(record["scriptHitCount"], int)
            and record["scriptHitCount"] >= 0
            for record in page_manifest["diffs"]
        )

    assert len(union) == len(set(union)) == 7
    assert set(union) == set(entry["allDiffIds"])

    coverage = _load(root / "reports/b1_coverage.json")
    assert coverage["assertions"] == {
        "sumExpectedEqualsSumFullDiff": True,
        "zeroTruncation": True,
        "zeroDuplicate": True,
    }
    assert coverage["totals"]["duplicate"] == 0
    assert coverage["totals"]["missing"] == 0
    assert coverage["packs"]["char_q_test_1"]["excludedCount"] == 1
    selfcheck = b1.selfcheck_batch(root)
    assert selfcheck["ok"], selfcheck["errors"]


def test_shared_crop_min_side_and_diffunion(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    entry = _load(options.out_dir / "batch_manifest.json")["packs"][0]
    crop = entry["crop"]
    assert crop["source"] == "diffUnion"
    box = crop["box"]
    assert box[2] - box[0] == box[3] - box[1]
    decision = entry["cropDecision"]
    limit = min(360, round((decision["subjectBox"][3] - decision["subjectBox"][1]) * 0.45))
    side = box[2] - box[0]
    assert side <= limit
    assert side >= min(b1.MIN_CROP_SIDE, limit)
    assert decision["cc"] >= 1
    assert decision["threshold"] == {"coarse": 28, "fine": 11}
    assert decision["blocked"] is False
    assert all(page["crop"]["box"] == box for page in entry["pages"])
    assert all(page["cropDecision"]["source"] == "diffUnion" for page in entry["pages"])
    report = b1.selfcheck_batch(options.out_dir)
    assert report["ok"]



def test_refband_is_same_pack_group0_dollar1(tmp_path: Path) -> None:
    options = _options(tmp_path, ("avg_p_test_1",))
    b1.build_b1(options)
    root = options.out_dir
    entry = _load(root / "batch_manifest.json")["packs"][0]
    assert entry["crop"]["source"] == "faceRect"
    provenance = _load(root / entry["refband"]["provenance"])
    assert provenance["sourcePack"] == "avg_p_test_1"
    assert provenance["sourceGroupIndex"] == 0
    assert provenance["faceValidated"] is True
    assert provenance["note"] == b1.REF_BAND_NOTE
    assert "avg_p_test_1$1" in provenance["sprites"]
    for name in provenance["sprites"]:
        assert name == "avg_p_test_1$1" or name.endswith("$1")
        assert "$2" not in name
    assert (root / entry["refband"]["image"]).is_file()


def test_selfcheck_detects_missing_and_bad_refband(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    root = options.out_dir
    manifest = _load(root / "batch_manifest.json")
    page = manifest["packs"][0]["pages"][0]
    page["expectedIds"] = page["expectedIds"][:-1]
    (root / "batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("并集" in message for message in report["errors"])

    manifest = _load(root / "batch_manifest.json")
    entry = manifest["packs"][0]
    provenance_path = root / entry["refband"]["provenance"]
    provenance = _load(provenance_path)
    provenance["sprites"] = [*provenance["sprites"], "1$2"]
    provenance_path.write_text(json.dumps(provenance, ensure_ascii=False), encoding="utf-8")
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("$2" in message for message in report["errors"])


def test_refband_char_pack_uses_all_valid_diffs(tmp_path: Path) -> None:
    """char_* 包无 $1 时必须纳入同组全部有效差分，不得只剩 BASE。"""
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    root = options.out_dir
    entry = _load(root / "batch_manifest.json")["packs"][0]
    provenance = _load(root / entry["refband"]["provenance"])
    expected = {"char_q_test_1", *[f"char_q_test_{index}" for index in range(2, 9)]}
    assert set(provenance["sprites"]) == expected
    assert "char_q_test_9" not in provenance["sprites"]
    assert provenance["sourcePack"] == "char_q_test_1"
    assert provenance["sourceGroupIndex"] == 0
    assert provenance["faceValidated"] is True


def test_selfcheck_rejects_char_refband_without_valid_diffs(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    root = options.out_dir
    manifest = _load(root / "batch_manifest.json")
    entry = manifest["packs"][0]
    provenance_path = root / entry["refband"]["provenance"]
    provenance = _load(provenance_path)
    provenance["sprites"] = ["char_q_test_1"]
    provenance_path.write_text(json.dumps(provenance, ensure_ascii=False), encoding="utf-8")
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("缺有效差分" in message for message in report["errors"])


def test_validate_refband_sprites_rejects_non_group_sprites() -> None:
    b1.validate_refband_sprites(["avg_p_test_1$1", "3$1"], "avg_p_test_1$1", "avg_p_test_1")
    b1.validate_refband_sprites(
        ["char_q_test_1", "char_q_test_2", "char_q_test_10"], "char_q_test_1", "char_q_test_1"
    )
    for bad in (["3$2"], ["char_other_1"], ["3$3"], ["char_r_test_2"], ["char_q_test_1$2"]):
        try:
            b1.validate_refband_sprites(["avg_p_test_1$1", *bad], "avg_p_test_1$1", "avg_p_test_1")
        except b1.B1Error:
            continue
        raise AssertionError(f"应拒绝参考带 sprite：{bad}")


REFBAND_ALLOW_CASES = (
    ("char_145_prove_1#2", "char_145_prove_1", "char_145_prove_1", True),
    ("char_145_prove_1#5", "char_145_prove_1", "char_145_prove_1", True),
    ("char_145_prove_1#", "char_145_prove_1", "char_145_prove_1", False),
    ("char_145_prove_1#x2", "char_145_prove_1", "char_145_prove_1", False),
    ("char_145_prove_1$1", "char_145_prove_1", "char_145_prove_1", True),
    ("char_145_prove_1$2", "char_145_prove_1", "char_145_prove_1", False),
    ("char_145_prove_1_2", "char_145_prove_1", "char_145_prove_1", True),
    ("char_999_other_1#2", "char_145_prove_1", "char_145_prove_1", False),
    ("char_145_prove_1", "char_145_prove_1", "char_145_prove_1", True),
)


@pytest.mark.parametrize("name,base,pack,allowed", REFBAND_ALLOW_CASES)
def test_refband_sprite_allowed_hash_naming(
    name: str, base: str, pack: str, allowed: bool
) -> None:
    assert b1._refband_sprite_allowed(name, base, pack) is allowed


def test_validate_refband_sprites_accepts_hash_naming() -> None:
    b1.validate_refband_sprites(
        ["char_145_prove_1", "char_145_prove_1#2", "char_145_prove_1#3"],
        "char_145_prove_1",
        "char_145_prove_1",
    )
    for bad in ("char_145_prove_1$2", "char_999_other_1#2", "char_145_prove_1#x"):
        with pytest.raises(b1.B1Error):
            b1.validate_refband_sprites(
                ["char_145_prove_1", bad], "char_145_prove_1", "char_145_prove_1"
            )


def _tamper_page(root: Path, mutate) -> dict:
    manifest = _load(root / "batch_manifest.json")
    page = manifest["packs"][0]["pages"][0]
    mutate(page)
    (root / "batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    return manifest


def test_selfcheck_blocks_oversized_crop_and_subject_ratio(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    root = options.out_dir

    def over_360(page):
        page["crop"]["box"] = [0, 0, 400, 400]

    _tamper_page(root, over_360)
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("crop_side_over_360" in message for message in report["errors"])

    def over_ratio(page):
        page["crop"]["box"] = [0, 0, 200, 200]
        page["cropDecision"]["subjectBox"] = [0, 0, 280, 300]

    _tamper_page(root, over_ratio)
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("crop_side_over_subject_ratio" in message for message in report["errors"])


def test_selfcheck_blocks_when_page_or_group_flagged(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    root = options.out_dir

    def block_page(page):
        page["blocked"] = True
        page["cropDecision"]["blocked"] = True

    _tamper_page(root, block_page)
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("裁切硬阻断" in message for message in report["errors"])

    manifest = _load(root / "batch_manifest.json")
    entry = manifest["packs"][0]
    entry["blocked"] = True
    entry["cropIssues"] = [
        {"type": "face_too_small_in_cell", "detail": "格内脸短边 32px"}
    ]
    (root / "batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("face_too_small_in_cell" in message for message in report["errors"])


def test_selfcheck_blocks_whole_body_resize_and_missing_alpha(tmp_path: Path) -> None:
    options = _options(tmp_path, ("char_q_test_1",))
    b1.build_b1(options)
    root = options.out_dir

    def bad_compositor(page):
        page["diffs"][0]["cellMode"] = {
            "mode": "faceRectComposite",
            "wholeBody": True,
            "composited": True,
        }

    _tamper_page(root, bad_compositor)
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("合成进 faceRect" in message for message in report["errors"])

    manifest = _load(root / "batch_manifest.json")
    manifest["packs"][0]["compositor"] = {
        "cells": 1,
        "wholeBodyDiffs": 0,
        "wholeBodyResizedIntoFaceRect": 0,
        "alphaTexRequired": 2,
        "alphaTexVerified": 1,
    }
    (root / "batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    report = b1.selfcheck_batch(root)
    assert not report["ok"]
    assert any("alphaTex" in message for message in report["errors"])


