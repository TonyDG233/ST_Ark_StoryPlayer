"""夜间 B1 选包、plan、继承判定与 collect 汇总的合成用例（不读 reference/）。"""

from __future__ import annotations

from pathlib import Path

import json

from PIL import Image, ImageDraw

from tagging import build_night_plan as night
from tagging import collect_night_results as collect

FIXED = "2026-11-24T00:00:00Z"


def _image(path: Path, size: tuple[int, int], rect: tuple[int, int, int, int] | None = None) -> None:
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    if rect is not None:
        ImageDraw.Draw(image).rectangle(rect, fill=(120, 140, 160, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)


def _sprite(
    name: str,
    *,
    group_index: int = 0,
    body: bool = False,
    face: list[int] | None = None,
    raw: tuple[int, int] = (128, 128),
) -> dict:
    return {
        "name": name,
        "alias": "",
        "isBody": body,
        "face": face,
        "groupIndex": group_index,
        "bbox": [4, 4, raw[0] - 4, raw[1] - 4],
        "rawWidth": raw[0],
        "rawHeight": raw[1],
    }


def _environment(tmp_path: Path) -> tuple[Path, Path, Path, Path, Path]:
    assets = tmp_path / "assets"

    alpha = assets / "avg_p_alpha_1"
    for group in (1, 2):
        _image(
            alpha / f"T_avg_p_alpha_1_{group}.png",
            (512, 512),
            (20, 20, 491, 491),
        )
        for index in range(1, 5):
            _image(alpha / f"T_{index}_{group}.png", (128, 128), (4, 4, 124, 124))

    ref = assets / "avg_p_alpha_ref"
    _image(ref / "T_avg_p_alpha_ref_1.png", (512, 512), (20, 20, 491, 491))
    for index in range(1, 12):
        _image(ref / f"T_{index}_1.png", (128, 128), (4, 4, 124, 124))

    beta = assets / "avg_p_beta_1"
    for group in (1, 2):
        _image(
            beta / f"T_avg_p_beta_1_{group}.png",
            (512, 512),
            (20, 20, 491, 491),
        )
    for index in range(1, 3):
        _image(beta / f"T_{index}_1.png", (128, 128), (4, 4, 124, 124))
    for index in range(1, 4):
        _image(beta / f"T_{index}_2.png", (128, 128), (4, 4, 124, 124))

    gamma = assets / "char_p_gamma_1"
    for name in ("char_p_gamma_1", "char_p_gamma_2", "char_p_gamma_3"):
        _image(gamma / f"T_{name}.png", (300, 400), (20, 10, 279, 389))

    solo = assets / "char_p_solo_1"
    _image(solo / "T_char_p_solo_1.png", (300, 400), (20, 10, 279, 389))

    layout = {
        "portraits": {
            "avg_p_alpha_1": {
                "bodySprite": "avg_p_alpha_1$1",
                "sprites": [
                    *[
                        _sprite(f"{index}$1", group_index=0)
                        for index in range(1, 5)
                    ],
                    _sprite(
                        "avg_p_alpha_1$1",
                        group_index=0,
                        body=True,
                        face=[200, 120, 280, 220],
                        raw=(512, 512),
                    ),
                    *[
                        _sprite(f"{index}$2", group_index=1)
                        for index in range(1, 5)
                    ],
                    _sprite(
                        "avg_p_alpha_1$2",
                        group_index=1,
                        body=True,
                        face=[200, 120, 280, 220],
                        raw=(512, 512),
                    ),
                ],
            },
            "avg_p_alpha_ref": {
                "bodySprite": "avg_p_alpha_ref$1",
                "sprites": [
                    *[
                        _sprite(f"{index}$1", group_index=0)
                        for index in range(1, 12)
                    ],
                    _sprite(
                        "avg_p_alpha_ref$1",
                        group_index=0,
                        body=True,
                        face=[200, 120, 280, 220],
                        raw=(512, 512),
                    ),
                ],
            },
            "avg_p_beta_1": {
                "bodySprite": "avg_p_beta_1$1",
                "sprites": [
                    _sprite("1$1", group_index=0),
                    _sprite("2$1", group_index=0),
                    _sprite(
                        "avg_p_beta_1$1",
                        group_index=0,
                        body=True,
                        face=[200, 120, 280, 220],
                        raw=(512, 512),
                    ),
                    _sprite("1$2", group_index=1),
                    _sprite("2$2", group_index=1),
                    _sprite("3$2", group_index=1),
                    _sprite(
                        "avg_p_beta_1$2",
                        group_index=1,
                        body=True,
                        face=[200, 120, 280, 220],
                        raw=(512, 512),
                    ),
                ],
            },
            "char_p_gamma_1": {
                "bodySprite": "char_p_gamma_1",
                "sprites": [
                    _sprite("char_p_gamma_1", body=True, raw=(300, 400)),
                    _sprite("char_p_gamma_2", raw=(300, 400)),
                    _sprite("char_p_gamma_3", raw=(300, 400)),
                ],
            },
            "char_p_solo_1": {
                "bodySprite": "char_p_solo_1",
                "sprites": [_sprite("char_p_solo_1", body=True, raw=(300, 400))],
            },
        }
    }
    catalog = {
        "characters": {
            "avg_p_alpha_1": {
                "name": "阿尔法",
                "frequency": 500,
                "packRole": "story_default",
                "entityId": "e_alpha",
            },
            "avg_p_beta_1": {
                "name": "贝塔",
                "frequency": 400,
                "packRole": "story_default",
                "entityId": "e_beta",
            },
            "char_p_gamma_1": {
                "name": "伽马",
                "frequency": 300,
                "packRole": "operator",
                "entityId": "e_gamma",
            },
            "avg_p_alpha_ref": {
                "name": "阿尔法",
                "frequency": 50,
                "packRole": "story_default",
                "entityId": "e_alpha",
            },
            "char_p_solo_1": {
                "name": "单包",
                "frequency": 900,
                "packRole": "operator",
                "entityId": "e_solo",
            },
        }
    }
    layout_path = tmp_path / "layout.json"
    catalog_path = tmp_path / "catalog.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")

    stories = tmp_path / "stories"
    story_path = stories / "activities" / "level_night_test.txt"
    story_path.parent.mkdir(parents=True, exist_ok=True)
    story_path.write_text(
        "\n".join(
            (
                '[playMusic(intro="$bgm_night_intro", key="$bgm_night_loop")]',
                '[Character(name="avg_p_alpha_1$1")]',
                '[PlaySound(key="$b_char_test", volume=0.6)]',
                '[name="阿尔法"]  今晚先到这里。',
            )
        )
        + "\n",
        encoding="utf-8",
    )
    bgm_catalog = tmp_path / "bgm_catalog.json"
    bgm_catalog.write_text(
        json.dumps(
            {"bgm": {"bgm_night": {"id": "bgm_night", "displayName": "夜曲"}}},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return layout_path, catalog_path, assets, stories, bgm_catalog


def _options(tmp_path: Path, **overrides: object) -> night.NightOptions:
    layout_path, catalog_path, assets, stories, bgm_catalog = _environment(tmp_path)
    options = night.NightOptions(
        layout_path=layout_path,
        catalog_path=catalog_path,
        assets_dir=assets,
        night_dir=tmp_path / "night",
        stories_root=stories,
        bgm_catalog_path=bgm_catalog,
        count=3,
        exclude=(),
        fixed_time=FIXED,
    )
    for key, value in overrides.items():
        setattr(options, key, value)
    return options


def _valid_items(manifest: dict, **overrides: object) -> list[dict]:
    has_refband = bool(manifest.get("refBandPath") or manifest.get("refband"))
    items = []
    for position, item in enumerate(manifest["items"]):
        if item.get("alias"):
            source = (
                "visual+ref+script+alias" if has_refband else "visual+script+alias"
            )
        elif has_refband:
            source = "visual+ref+script"
        else:
            source = "visual+script"
        payload = {
            "id": item["id"],
            "coreEmotion": "平静",
            "faceOccluded": False,
            "nuanceTags": ["克制无奈", "礼貌疏离"],
            "eyes": "open",
            "mouth": "closed",
            "usageContexts": ["面对沉重真相或棘手妥协时", "评估局势、审慎追问时"],
            "evidenceSource": source,
            "confidence": 0.86,
            "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。",
        }
        if position == 0:
            payload.update(overrides)
        items.append(payload)
    return items


def _write_result(path: Path, pack: str, group_index: int, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {"pack": pack, "groupIndex": group_index, "items": items},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )


def _read_manifest(plan: dict, pack: str, group_index: int) -> dict:
    for entry in plan["packs"]:
        if entry["pack"] != pack:
            continue
        for group in entry["groups"]:
            if group["groupIndex"] == group_index:
                return json.loads(Path(group["manifest"]).read_text(encoding="utf-8"))
    raise AssertionError(f"missing group {pack}:g{group_index}")


def test_select_candidates_excludes_single_sprite_and_orders_by_frequency(tmp_path: Path) -> None:
    layout_path, catalog_path, assets, _stories, _bgm = _environment(tmp_path)
    layout = json.loads(layout_path.read_text(encoding="utf-8"))
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    candidates, _portraits, _assets = night.collect_candidates(
        layout=layout, catalog=catalog, assets_dir=assets
    )
    packs = {item.pack for item in candidates}
    assert "char_p_solo_1" not in packs
    selected = night.select_candidates(candidates, count=3, exclude=())
    assert [item.pack for item in selected] == [
        "avg_p_alpha_1",
        "avg_p_beta_1",
        "char_p_gamma_1",
    ]
    excluded = night.select_candidates(
        candidates, count=3, exclude=("avg_p_alpha_1",)
    )
    assert "avg_p_alpha_1" not in {item.pack for item in excluded}


def test_build_plan_writes_sheets_prompts_plan_and_inheritance(tmp_path: Path) -> None:
    options = _options(tmp_path)
    plan = night.build_night_plan(options)
    plan_path = options.night_dir / "plan.json"
    assert plan_path.is_file()
    on_disk = json.loads(plan_path.read_text(encoding="utf-8"))

    assert on_disk["totals"] == plan["totals"]
    assert on_disk["totals"]["packs"] == 3
    assert on_disk["totals"]["groups"] == 5
    assert on_disk["totals"]["labelGroups"] == 4
    assert on_disk["totals"]["inheritedGroups"] == 1
    assert on_disk["totals"]["compareImages"] == 1
    assert on_disk["totals"]["refBands"] == 1

    alpha = next(item for item in on_disk["packs"] if item["pack"] == "avg_p_alpha_1")
    assert alpha["poseCompare"] is not None
    assert Path(alpha["poseCompare"]["image"]).is_file()
    assert [group["groupIndex"] for group in alpha["poseCompare"]["groups"]] == [0, 1]
    alpha_g0, alpha_g1 = alpha["groups"]
    assert alpha_g0["labelRequired"] is True
    assert Path(alpha_g0["sheet"]).is_file()
    assert Path(alpha_g0["prompt"]).is_file()
    assert alpha_g1["labelRequired"] is False
    assert alpha_g1["inheritFrom"] == 0
    assert alpha_g1["sheet"] is None
    assert alpha_g1["prompt"] is None
    assert Path(alpha_g1["manifest"]).is_file()

    beta = next(item for item in on_disk["packs"] if item["pack"] == "avg_p_beta_1")
    assert [group["labelRequired"] for group in beta["groups"]] == [True, True]
    assert beta["poseCompare"] is None
    gamma = next(item for item in on_disk["packs"] if item["pack"] == "char_p_gamma_1")
    assert gamma["poseCompare"] is None

    prompt = Path(alpha_g0["prompt"]).read_text(encoding="utf-8")
    assert "REFERENCE ONLY - DO NOT LABEL" in prompt
    assert "avg_p_alpha_ref" in prompt
    assert "b_char_test" in prompt
    assert "bgm_night" in prompt
    assert "面对沉重真相或棘手妥协时" in prompt


def test_collect_marks_pending_done_failed_and_aggregates(tmp_path: Path) -> None:
    options = _options(tmp_path)
    plan = night.build_night_plan(options)
    results_dir = options.results_dir

    dry = collect.collect_night(
        plan_path=options.night_dir / "plan.json",
        out_path=tmp_path / "report.json",
        dry_run=True,
        fixed_time=FIXED,
    )
    assert dry["dryRun"] is True
    assert dry["totals"]["pending"] == 3
    assert not (tmp_path / "report.json").exists()
    assert {item["pack"] for item in dry["pendingPacks"]} == {
        "avg_p_alpha_1",
        "avg_p_beta_1",
        "char_p_gamma_1",
    }

    for entry in plan["packs"]:
        for group in entry["groups"]:
            manifest = _read_manifest(plan, entry["pack"], group["groupIndex"])
            overrides: dict[str, object] = {}
            if entry["pack"] == "avg_p_alpha_1" and group["groupIndex"] == 0:
                overrides = {"evidenceSource": "ref", "confidence": 0.75}

            items = _valid_items(manifest, **overrides)
            if group["inheritFrom"] is not None:
                for item in items:
                    item["inheritedFromGroup"] = group["inheritFrom"]
            _write_result(
                results_dir / f"{entry['pack']}_g{group['groupIndex']}.json",
                entry["pack"],
                group["groupIndex"],
                items,
            )

    report = collect.collect_night(
        plan_path=options.night_dir / "plan.json",
        out_path=tmp_path / "report.json",
        fixed_time=FIXED,
    )
    assert report["totals"]["done"] == 3
    assert report["totals"]["pending"] == 0
    assert report["totals"]["failed"] == 0
    assert report["totals"]["inheritedSavedBatches"] == 1
    assert report["totals"]["inheritedGroupsDone"] == 1
    assert report["totals"]["scannedItems"] == 18
    assert report["needsReview"]["count"] == 1
    assert report["needsReview"]["items"][0]["pack"] == "avg_p_alpha_1"
    assert report["confidence"]["bins"]["0.75–0.80"] == 1
    assert report["confidence"]["count"] == 18
    assert (tmp_path / "report.json").is_file()
    on_disk = json.loads((tmp_path / "report.json").read_text(encoding="utf-8"))
    assert on_disk["totals"]["done"] == 3

    beta_g1 = results_dir / "avg_p_beta_1_g1.json"
    payload = json.loads(beta_g1.read_text(encoding="utf-8"))
    payload["items"][0]["confidence"] = 0.99
    beta_g1.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    failed = collect.collect_night(
        plan_path=options.night_dir / "plan.json",
        out_path=tmp_path / "report.json",
        fixed_time=FIXED,
    )
    assert failed["totals"]["done"] == 2
    assert failed["totals"]["failed"] == 1
    assert failed["failedPacks"][0]["pack"] == "avg_p_beta_1"
