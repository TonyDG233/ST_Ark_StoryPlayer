"""b2_top30 打包器的合成用例：Top30 选包、继承组、参考带与覆盖率断言。"""

from __future__ import annotations

from pathlib import Path

import json

from PIL import Image, ImageDraw

from tagging import build_b2_top30 as b2

FIXED = "2026-11-24T00:00:00Z"


def _sprite(
    name: str,
    *,
    group_index: int = 0,
    body: bool = False,
    face: list[float] | None = None,
    bbox: list[int] | None = None,
    raw: tuple[int, int] = (512, 512),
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


def _body_image(path: Path, size: tuple[int, int], face: tuple[int, int, int, int]) -> Image.Image:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle([40, 20, size[0] - 40, size[1] - 20], fill=(150, 160, 175, 255))
    draw.rectangle(face, fill=(205, 185, 165, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    return image


def _face_patch(path: Path, head: int, offset: int) -> None:
    image = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle([40, 40, 216, 216], fill=(205, 185, 165, 255))
    draw.rectangle([100 + offset * 2, 100, 102 + offset * 2, 102], fill=(10, 10, 10, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _char_like(pack: str, root: Path) -> dict:
    directory = root / pack
    base = _body_image(directory / f"T_{pack}.png", (400, 400), (120, 60, 280, 200))
    for index in range(2, 9):
        image = base.copy()
        draw = ImageDraw.Draw(image)
        draw.rectangle([160 + index * 3, 100, 162 + index * 3, 102], fill=(20, 20, 20, 255))
        image.save(directory / f"T_{pack}_{index}.png")
    body_variant = base.copy()
    ImageDraw.Draw(body_variant).rectangle([40, 20, 360, 380], fill=(20, 40, 200, 255))
    body_variant.save(directory / f"T_{pack}_9.png")
    return {
        "bodySprite": pack,
        "sprites": [
            _sprite(pack, body=True, bbox=[60, 30, 340, 370], raw=(400, 400)),
            *[
                _sprite(f"{pack}_{index}", bbox=[60, 30, 340, 370], raw=(400, 400))
                for index in range(2, 10)
            ],
        ],
    }


def _avg_grouped(
    pack: str,
    root: Path,
    groups: dict[int, int],
    *,
    face: tuple[int, int, int, int] = (200, 100, 300, 220),
) -> dict:
    directory = root / pack
    sprites: list[dict] = []
    face_rect = [float(value) for value in face]
    for group in sorted(groups):
        base_name = f"{pack}${group + 1}"
        _body_image(directory / f"T_{pack}_{group + 1}.png", (512, 512), face)
        sprites.append(
            _sprite(
                base_name,
                group_index=group,
                body=True,
                face=face_rect,
                bbox=[100, 60, 420, 460],
            )
        )
        for head in range(1, groups[group] + 1):
            _face_patch(directory / f"T_{head}_{group + 1}.png", head, head + group * 7)
            sprites.append(_sprite(f"{head}${group + 1}", group_index=group))
    return {"bodySprite": f"{pack}$1", "sprites": sprites}


def _numeric_pack(pack: str, root: Path) -> dict:
    directory = root / pack
    face = (180, 90, 330, 240)
    base = _body_image(directory / f"T_{pack}.png", (512, 512), face)
    sprites: list[dict] = []
    for head in range(1, 4):
        image = base.copy()
        ImageDraw.Draw(image).rectangle(
            [200 + head * 2, 150, 202 + head * 2, 152], fill=(10, 10, 10, 255)
        )
        image.save(directory / f"T_{head}.png")
        sprites.append(_sprite(str(head), bbox=[100, 60, 420, 460]))
    sprites.append(
        _sprite(
            pack,
            body=True,
            face=[float(value) for value in face],
            bbox=[100, 60, 420, 460],
        )
    )
    return {"bodySprite": pack, "sprites": sprites}


def _environment(tmp_path: Path) -> tuple[Path, Path, Path, Path, Path]:
    assets = tmp_path / "assets"
    _body_image(assets / "avg_d_test_1" / "T_avg_d_test_1.png", (512, 512), (200, 100, 300, 220))
    layout = {
        "portraits": {
            "char_a_test_1": _char_like("char_a_test_1", assets),
            "avg_b_test_1": _avg_grouped("avg_b_test_1", assets, {0: 4, 1: 4}),
            "avg_c_test_1": _avg_grouped("avg_c_test_1", assets, {0: 2, 1: 3}),
            "avg_npc_test_1": _numeric_pack("avg_npc_test_1", assets),
            "avg_d_test_1": {
                "bodySprite": "avg_d_test_1",
                "sprites": [_sprite("avg_d_test_1", body=True)],
            },
            "char_010_chen_1": _char_like("char_010_chen_1", assets),
        }
    }
    base_catalog = {
        "characters": {
            "char_010_chen_1": {"name": "已标甲", "frequency": 999, "packRole": "operator"},
            "char_a_test_1": {"name": "测试甲", "frequency": 100, "packRole": "operator"},
            "avg_b_test_1": {"name": "测试乙", "frequency": 90, "packRole": "story_default"},
            "avg_c_test_1": {"name": "测试丙", "frequency": 80, "packRole": "story_default"},
            "avg_d_test_1": {"name": "单图丁", "frequency": 70, "packRole": "early_npc"},
            "avg_npc_test_1": {"name": "数字戊", "frequency": 60, "packRole": "early_npc"},
        }
    }
    layout_path = tmp_path / "layout.json"
    catalog_path = tmp_path / "catalog.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    catalog_path.write_text(json.dumps(base_catalog, ensure_ascii=False), encoding="utf-8")
    stories = tmp_path / "stories"
    stories.mkdir(parents=True, exist_ok=True)
    bgm = tmp_path / "bgm.json"
    bgm.write_text(json.dumps({"bgm": {}}), encoding="utf-8")
    return layout_path, catalog_path, assets, stories, bgm


def _options(tmp_path: Path, target: int = 4) -> b2.B2Options:
    layout_path, catalog_path, assets, stories, bgm = _environment(tmp_path)
    return b2.B2Options(
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=assets,
        out_dir=tmp_path / "batch",
        stories_root=stories,
        bgm_catalog_path=bgm,
        target_packs=target,
        fixed_time=FIXED,
    )


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_selection_order_exclusion_and_skips(tmp_path: Path) -> None:
    options = _options(tmp_path)
    manifest = b2.build_b2(options)
    root = options.out_dir
    packs = [entry["pack"] for entry in manifest["packs"]]
    assert packs == ["char_a_test_1", "avg_b_test_1", "avg_c_test_1", "avg_npc_test_1"]
    skipped = {
        item["pack"]: item["reason"] for item in _load(root / "reports/b2_skipped.json")["skipped"]
    }
    assert skipped["char_010_chen_1"] == "b1_done"
    assert skipped["avg_d_test_1"] == "singleSprite"
    plan = _load(root / "plan.json")
    assert plan["status"] == "pending"
    assert [entry["pack"] for entry in plan["packs"]] == packs
    assert plan["selection"]["excludedPacks"] == list(b2.B1_PACKS)
    assert all(entry["status"] == "pending" for entry in plan["packs"])


def test_aligned_groups_inherit_and_independent_groups_generate(tmp_path: Path) -> None:
    options = _options(tmp_path)
    manifest = b2.build_b2(options)
    root = options.out_dir
    by_pack = {entry["pack"]: entry for entry in manifest["packs"]}

    aligned = by_pack["avg_b_test_1"]
    assert [group["groupIndex"] for group in aligned["groups"]] == [0, 1]
    assert aligned["groups"][0]["inheritFrom"] is None
    assert aligned["groups"][0]["pageCount"] == 2
    inherited = aligned["groups"][1]
    assert inherited["inheritFrom"] == 0
    assert inherited["inheritedFromGroup"] == 0
    assert inherited["pageCount"] == 0
    assert inherited["pages"] == []
    assert inherited["expectedTotal"] == 4
    assert inherited["status"] == "inherited"

    independent = by_pack["avg_c_test_1"]
    assert [group["inheritFrom"] for group in independent["groups"]] == [None, None]
    assert independent["groups"][1]["pageCount"] == 1

    plan = _load(root / "plan.json")
    plan_b = next(item for item in plan["packs"] if item["pack"] == "avg_b_test_1")
    assert [group["inheritFrom"] for group in plan_b["groups"]] == [None, 0]
    assert len(plan_b["pageKeys"]) == 2
    plan_c = next(item for item in plan["packs"] if item["pack"] == "avg_c_test_1")
    assert len(plan_c["pageKeys"]) == 2


def test_pages_base_anchor_and_coverage_assertions(tmp_path: Path) -> None:
    options = _options(tmp_path)
    manifest = b2.build_b2(options)
    root = options.out_dir
    assert manifest["totals"] == {
        "packs": 4,
        "groups": 6,
        "generatedGroups": 5,
        "inheritedGroups": 1,
        "pages": 8,
        "fullGroupDiffCount": 23,
        "expectedTotal": 23,
    }
    coverage = _load(root / "reports/b2_coverage.json")
    assert coverage["totals"]["expectedTotal"] == coverage["totals"]["fullGroupDiffCount"] == 23
    assert coverage["totals"]["missing"] == 0
    assert coverage["totals"]["duplicate"] == 0
    assert coverage["assertions"]["sumExpectedEqualsSumFullDiff"] is True
    assert coverage["assertions"]["zeroTruncation"] is True
    assert coverage["assertions"]["zeroDuplicate"] is True
    assert coverage["assertions"]["pagesMatchCeil"] is True
    assert coverage["assertions"]["inheritedGroupsAligned"] is True

    pack_a = coverage["packs"]["char_a_test_1"]
    assert pack_a["fullGroupDiffCount"] == 7
    assert pack_a["pages"] == 3
    assert pack_a["expectedTotal"] == 7
    assert pack_a["actualPages"] == 3
    assert pack_a["missing"] == 0
    assert pack_a["duplicate"] == 0
    assert pack_a["excludedCount"] == 1

    for entry in manifest["packs"]:
        for group in entry["groups"]:
            for page in group["pages"]:
                assert page["base"]["role"] == "base"
                assert page["base"]["labelRequired"] is False
                assert page["base"]["id"] not in page["expectedIds"]
                assert 1 <= len(page["diffs"]) <= 3
                assert page["pageKey"] == f"{entry['pack']}|{group['groupIndex']}|{page['page']}"
                assert (root / page["image"]).is_file()
                assert (root / page["manifest"]).is_file()
                assert (root / page["prompt"]).is_file()


def test_shared_crop_diffunion_min_side(tmp_path: Path) -> None:
    options = _options(tmp_path)
    b2.build_b2(options)
    manifest = _load(options.out_dir / "batch_manifest.json")
    entry = next(item for item in manifest["packs"] if item["pack"] == "char_a_test_1")
    group = entry["groups"][0]
    assert group["crop"]["source"] == "diffUnion"
    box = group["crop"]["box"]
    assert box[2] - box[0] >= b2.MIN_CROP_SIDE
    assert box[3] - box[1] >= b2.MIN_CROP_SIDE
    assert all(page["crop"]["box"] == box for page in group["pages"])


def test_refband_same_pack_group0_and_naming_variants(tmp_path: Path) -> None:
    options = _options(tmp_path)
    b2.build_b2(options)
    root = options.out_dir
    manifest = _load(root / "batch_manifest.json")
    by_pack = {entry["pack"]: entry for entry in manifest["packs"]}

    independent = by_pack["avg_c_test_1"]["groups"][1]
    provenance = _load(root / independent["refband"]["provenance"])
    assert provenance["sourcePack"] == "avg_c_test_1"
    assert provenance["sourceGroupIndex"] == 0
    assert provenance["faceValidated"] is True
    for name in provenance["sprites"]:
        assert name.endswith("$1") or name == "avg_c_test_1$1"
        assert "$2" not in name

    numeric = by_pack["avg_npc_test_1"]["groups"][0]
    numeric_prov = _load(root / numeric["refband"]["provenance"])
    assert set(numeric_prov["sprites"]) == {"avg_npc_test_1", "1", "2", "3"}
    assert numeric_prov["sourceGroupIndex"] == 0

    char_prov = _load(
        root / by_pack["char_a_test_1"]["groups"][0]["refband"]["provenance"]
    )
    assert "char_a_test_9" not in char_prov["sprites"]
    assert "char_a_test_1" in char_prov["sprites"]


def test_group_compare_and_preview_rendered(tmp_path: Path) -> None:
    options = _options(tmp_path)
    manifest = b2.build_b2(options)
    root = options.out_dir
    compares = [
        entry for entry in manifest["packs"] if entry["groupCompare"] is not None
    ]
    assert {entry["pack"] for entry in compares} == {"avg_b_test_1", "avg_c_test_1"}
    for entry in compares:
        meta = entry["groupCompare"]
        assert meta["dimensions"][0] == "outfit"
        assert (root / meta["image"]).is_file()
    assert (root / "reports/b2_preview.png").is_file()


def test_selfcheck_detects_truncated_page(tmp_path: Path) -> None:
    options = _options(tmp_path)
    b2.build_b2(options)
    root = options.out_dir
    manifest = _load(root / "batch_manifest.json")
    entry = next(item for item in manifest["packs"] if item["pack"] == "char_a_test_1")
    entry["groups"][0]["pages"][0]["expectedIds"] = entry["groups"][0]["pages"][0][
        "expectedIds"
    ][:-1]
    (root / "batch_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    report = b2.selfcheck_batch(root)
    assert not report["ok"]
    assert any("并集" in message for message in report["errors"])


def test_refband_allow_rules_reject_dollar2_and_foreign_pack() -> None:
    b2.validate_refband_sprites(
        ["avg_b_test_1$1", "1$1"], "avg_b_test_1$1", "avg_b_test_1"
    )
    b2.validate_refband_sprites(["1", "2", "avg_npc_test_1"], "avg_npc_test_1", "avg_npc_test_1")
    for bad in (["3$2"], ["1$3"], ["char_other_1"]):
        try:
            b2.validate_refband_sprites([*bad], "avg_b_test_1$1", "avg_b_test_1")
        except b2.B2Error:
            continue
        raise AssertionError(f"应拒绝参考带 sprite：{bad}")
