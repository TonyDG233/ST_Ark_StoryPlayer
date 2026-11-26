"""通用打包器用例：选包/limit/start-after/自动跳过、分页、crop、refband、dry-run。"""

from __future__ import annotations

from pathlib import Path

import json

import pytest
from PIL import Image, ImageDraw

from tagging import build_b1_verify as b1
from tagging import build_face_batch as generic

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


def _body_image(
    path: Path, size: tuple[int, int], face: tuple[int, int, int, int]
) -> Image.Image:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle([40, 20, size[0] - 40, size[1] - 20], fill=(150, 160, 175, 255))
    draw.rectangle(face, fill=(205, 185, 165, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return image


def _char_like(pack: str, root: Path) -> dict:
    directory = root / pack
    base = _body_image(directory / f"T_{pack}.png", (400, 400), (120, 60, 280, 200))
    for index in range(2, 9):
        image = base.copy()
        ImageDraw.Draw(image).rectangle(
            [150 + index * 4, 90, 176 + index * 4, 116], fill=(20, 20, 20, 255)
        )
        image.save(directory / f"T_{pack}_{index}.png")
    body_variant = base.copy()
    ImageDraw.Draw(body_variant).rectangle(
        [40, 20, 360, 380], fill=(20, 40, 200, 255)
    )
    body_variant.save(directory / f"T_{pack}_9.png")
    return {
        "bodySprite": pack,
        "sprites": [
            _sprite(pack, body=True, bbox=[60, 30, 340, 370]),
            *[
                _sprite(f"{pack}_{index}", bbox=[60, 30, 340, 370])
                for index in range(2, 10)
            ],
        ],
    }


PACKS = (
    "char_a_test_1",
    "char_b_test_1",
    "char_c_test_1",
    "char_d_test_1",
    "char_e_test_1",
)


def _environment(tmp_path: Path) -> tuple[Path, Path, Path, Path, Path]:
    assets = tmp_path / "assets"
    layout = {
        "portraits": {pack: _char_like(pack, assets) for pack in PACKS}
    }
    catalog = {
        "characters": {
            pack: {
                "name": f"测试{index}",
                "frequency": 100 - index * 10,
                "packRole": "operator",
            }
            for index, pack in enumerate(PACKS)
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


def _options(
    tmp_path: Path,
    *,
    limit: int = 2,
    start_after: str | None = None,
    auto_skip: bool = False,
    dry_run: bool = False,
) -> generic.FaceBatchOptions:
    layout_path, catalog_path, assets, stories, bgm = _environment(tmp_path)
    return generic.FaceBatchOptions(
        batch_name="b3_test",
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=assets,
        out_dir=tmp_path / "batch",
        stories_root=stories,
        bgm_catalog_path=bgm,
        limit=limit,
        start_after=start_after,
        auto_skip_completed=auto_skip,
        batch_root=tmp_path,
        fixed_time=FIXED,
        dry_run=dry_run,
    )


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_limit_and_start_after(tmp_path: Path) -> None:
    options = _options(tmp_path, limit=2, start_after=PACKS[1])
    manifest = generic.build_batch(options)
    assert [entry["pack"] for entry in manifest["packs"]] == [PACKS[2], PACKS[3]]
    assert manifest["selection"]["startAfter"] == PACKS[1]
    assert manifest["selection"]["targetPacks"] == 2


def test_auto_skip_completed_prior_batch(tmp_path: Path) -> None:
    prior = tmp_path / "b1_prior"
    (prior / "merged").mkdir(parents=True)
    (prior / "merged" / f"{PACKS[0]}__g0.json").write_text(
        json.dumps({"pack": PACKS[0], "groupIndex": 0, "items": []}),
        encoding="utf-8",
    )
    (prior / "batch_manifest.json").write_text(
        json.dumps(
            {
                "batchId": "b1_prior",
                "packs": [{"pack": PACKS[0], "groups": [{"groupIndex": 0}]}],
            }
        ),
        encoding="utf-8",
    )
    options = _options(tmp_path, limit=3, auto_skip=True)
    manifest = generic.build_batch(options)
    assert [entry["pack"] for entry in manifest["packs"]] == list(PACKS[1:4])
    skipped = {
        item["pack"]: item
        for item in _load(options.out_dir / "reports/b3_test_skipped.json")["skipped"]
    }
    assert skipped[PACKS[0]]["reason"] == "b1_done"
    assert skipped[PACKS[0]]["detail"] == "b1_prior"


def test_dry_run_only_reports_selection(tmp_path: Path) -> None:
    options = _options(tmp_path, limit=2, dry_run=True)
    summary = generic.build_batch(options)
    assert summary["dryRun"] is True
    assert [entry["pack"] for entry in summary["packs"]] == list(PACKS[:2])
    assert summary["totals"]["packs"] == 2
    assert summary["totals"]["pages"] == 6
    assert not options.out_dir.exists()


def test_pagination_crop_refband_and_prompt(tmp_path: Path) -> None:
    options = _options(tmp_path, limit=1)
    manifest = generic.build_batch(options)
    root = options.out_dir
    entry = manifest["packs"][0]
    assert entry["fullGroupDiffCount"] == 7
    assert entry["pageCount"] == 3
    group = entry["groups"][0]
    assert group["crop"]["source"] == "diffUnion"
    box = group["crop"]["box"]
    assert box[2] - box[0] >= generic.MIN_CROP_SIDE
    assert box[3] - box[1] >= generic.MIN_CROP_SIDE
    assert all(page["crop"]["box"] == box for page in group["pages"])
    for page in group["pages"]:
        assert 1 <= len(page["diffs"]) <= generic.PER_PAGE_DIFFS
        assert page["base"]["role"] == "base"
        assert page["base"]["labelRequired"] is False
        assert page["base"]["id"] not in page["expectedIds"]
        page_manifest = _load(root / page["manifest"])
        assert page_manifest["imageIssues"] == []
        assert all(
            isinstance(record["alias"], str)
            and isinstance(record["scriptHitCount"], int)
            and record["scriptHitCount"] >= 0
            for record in page_manifest["diffs"]
        )
        prompt = (root / page["prompt"]).read_text(encoding="utf-8")
        assert "imageIssues" in prompt
        assert "必须" in prompt
        assert "refband_misaligned" in prompt
    provenance = _load(root / group["refband"]["provenance"])
    assert provenance["sourcePack"] == PACKS[0]
    assert provenance["sourceGroupIndex"] == 0
    assert provenance["faceValidated"] is True
    assert all(name == PACKS[0] or name.startswith(f"{PACKS[0]}_") for name in provenance["sprites"])
    assert (root / "reports/b3_test_coverage.json").is_file()
    assert (root / "reports/b3_test_selfcheck.json").is_file()
    coverage = _load(root / "reports/b3_test_coverage.json")
    assert coverage["totals"]["expectedTotal"] == coverage["totals"]["fullGroupDiffCount"] == 7
    assert coverage["assertions"]["allPacksOk"] is True


def test_require_full_rejects_short_selection(tmp_path: Path) -> None:
    options = _options(tmp_path, limit=99)
    options = generic.FaceBatchOptions(
        **{**options.__dict__, "require_full": True}
    )
    try:
        generic.build_batch(options)
    except generic.FaceBatchError as exc:
        assert "可用包不足" in str(exc)
    else:
        raise AssertionError("应拒绝不足 limit 的选包")


def test_rebuild_packs_merges_only_target_pack(tmp_path: Path) -> None:
    options = _options(tmp_path, limit=3)
    generic.build_batch(options)
    root = options.out_dir
    manifest = _load(root / "batch_manifest.json")
    target = manifest["packs"][1]["pack"]
    other = manifest["packs"][0]["pack"]
    orders = [(entry["pack"], entry["order"]) for entry in manifest["packs"]]

    def page_bytes(pack: str, payload: dict | None = None) -> list[bytes]:
        source = payload or manifest
        return [
            (root / page["image"]).read_bytes()
            for entry in source["packs"]
            if entry["pack"] == pack
            for group in entry["groups"]
            for page in group["pages"]
        ]

    texture = options.assets_dir / target / f"T_{target}.png"
    image = Image.open(texture).convert("RGBA")
    ImageDraw.Draw(image).rectangle([150, 100, 170, 120], fill=(0, 0, 0, 255))
    image.save(texture)
    before_target = page_bytes(target)
    before_other = page_bytes(other)

    rebuilt = generic.rebuild_packs(options, [target])
    after = _load(root / "batch_manifest.json")

    assert [(entry["pack"], entry["order"]) for entry in after["packs"]] == orders
    assert after["rebuiltPacks"] == [target]
    assert after["totals"] == rebuilt["totals"]
    assert page_bytes(other) == before_other
    assert page_bytes(target) != before_target
    assert (root / "reports/b3_test_rebuild_preview.png").is_file()
    assert (root / "reports/b3_test_rebuild_skipped.json").is_file()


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
    assert generic._refband_sprite_allowed(name, base, pack) is allowed


@pytest.mark.parametrize("name,base,pack,allowed", REFBAND_ALLOW_CASES)
def test_refband_sprite_rule_matches_b1_verify(
    name: str, base: str, pack: str, allowed: bool
) -> None:
    assert generic._refband_sprite_allowed(name, base, pack) == b1._refband_sprite_allowed(
        name, base, pack
    )


def test_validate_refband_sprites_accepts_hash_naming() -> None:
    generic.validate_refband_sprites(
        ["char_145_prove_1", "char_145_prove_1#2", "char_145_prove_1#3"],
        "char_145_prove_1",
        "char_145_prove_1",
    )
    for bad in ("char_145_prove_1$2", "char_999_other_1#2", "char_145_prove_1#x"):
        with pytest.raises(generic.FaceBatchError):
            generic.validate_refband_sprites(
                ["char_145_prove_1", bad], "char_145_prove_1", "char_145_prove_1"
            )
