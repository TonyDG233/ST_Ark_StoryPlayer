"""B1 批标批次、清单与三个校验器的合成用例。"""

from __future__ import annotations

from pathlib import Path

import json

from PIL import Image

import build_tagging_batches_b1 as b1
from tagging.validate_background_results import validate_cell as validate_background_cell
from tagging.validate_bgm_results import validate_cell as validate_bgm_cell
from tagging.validate_cg_results import validate_cell as validate_cg_cell
from tagging.validate_common import validate_results


def _png(path: Path, size: tuple[int, int], color: tuple[int, int, int]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path)
    return path.as_posix()


def _catalog(root: Path) -> dict:
    assets = root / "reference" / "game_assets"
    data = root / "data" / "generated"
    data.mkdir(parents=True, exist_ok=True)

    bg_a = _png(assets / "bg" / "a.png", (96, 54), (90, 20, 20))
    bg_b = _png(assets / "bg" / "b.png", (96, 54), (20, 90, 20))
    bg_solid = _png(assets / "bg" / "solid.png", (8, 8), (0, 0, 0))
    cg_a = _png(assets / "cg" / "a.png", (120, 68), (20, 20, 90))
    cg_b = _png(assets / "cg" / "b.png", (120, 68), (90, 90, 20))

    rel = lambda path: path.split("reference/game_assets/", 1)[-1]
    backgrounds = {
        "bg_a": {
            "availability": "local+online",
            "chapters": ["obt/level_main_01-01_BEG.txt", "obt/level_main_01-02_END.txt"],
            "frequency": 10,
            "kind": "scene",
            "path": rel(bg_a),
            "width": 96,
            "height": 54,
            "online": "https://example.invalid/bg_a.png",
        },
        "bg_b": {
            "availability": "local+online",
            "chapters": ["activities/level_act25side_01_beg.txt"],
            "frequency": 3,
            "kind": "scene",
            "path": rel(bg_b),
            "width": 96,
            "height": 54,
            "online": "https://example.invalid/bg_b.png",
        },
        "bg_black": {
            "availability": "local+online",
            "chapters": ["obt/level_main_01-01_BEG.txt"],
            "frequency": 999,
            "kind": "solid",
            "path": rel(bg_solid),
            "width": 8,
            "height": 8,
            "online": "https://example.invalid/bg_solid.png",
        },
    }
    cgs = {
        "cg_a": {
            "availability": "local+online",
            "chapters": [{"chapter": "act25side", "count": 4}],
            "frequency": 9,
            "id": "cg_a",
            "nearbyCharacters": ["avg_1_test_1"],
            "path": rel(cg_a),
            "width": 120,
            "height": 68,
            "online": "https://example.invalid/cg_a.png",
        },
        "cg_b": {
            "availability": "local+online",
            "chapters": [{"chapter": "level_st", "count": 2}],
            "frequency": 5,
            "id": "cg_b",
            "nearbyCharacters": [],
            "path": rel(cg_b),
            "width": 120,
            "height": 68,
            "online": "https://example.invalid/cg_b.png",
        },
    }
    characters = {
        "characters": {
            "avg_1_test_1": {
                "baseCharId": "char_1_test",
                "charId": "char_1_test",
                "name": "测试角色",
                "frequency": 12,
            }
        }
    }
    bgm = {
        "bgm": {
            "loud": {
                "availability": "local+online",
                "chapters": ["level_main", "act25side"],
                "frequency": 20,
                "id": "loud",
                "key": "loud",
                "loop": "loud_loop",
                "online": {"loop": "https://example.invalid/loud.mp3"},
            },
            "soft": {
                "availability": "online-only",
                "chapters": [],
                "frequency": {"loop": 7},
                "id": "soft",
                "key": "soft",
                "displayName": "Soft",
                "online": {"loop": "https://example.invalid/soft.mp3"},
            },
            "middle": {
                "availability": "online-only",
                "chapters": ["level_st"],
                "frequency": 9,
                "id": "middle",
                "key": "middle",
                "online": {},
            },
        }
    }

    for name, payload in (
        ("background_catalog.json", {"backgrounds": backgrounds}),
        ("cg_catalog.json", {"cgs": cgs}),
        ("character_catalog.json", characters),
        ("bgm_catalog.json", bgm),
    ):
        (data / name).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return {"backgrounds": backgrounds, "cgs": cgs, "bgm": bgm}


def test_build_all_writes_boards_and_manifests(tmp_path: Path) -> None:
    _catalog(tmp_path)
    summary = b1.build_all(
        root=tmp_path,
        generated_at="2026-11-24T00:00:00Z",
        online_probe=0,
    )
    work = tmp_path / "reference" / "tagging_tasks" / "legacy_all_assets"
    assert summary["background"]["selected"] == 2
    assert summary["cg"]["selected"] == 2
    assert summary["bgm"]["selected"] == 3

    background_manifest = json.loads(
        (work / "background" / "manifest.json").read_text(encoding="utf-8")
    )
    assert background_manifest["selection"]["sampleIds"] == ["bg_a", "bg_b"]
    assert len(background_manifest["boards"]) == 1
    board = background_manifest["boards"][0]
    assert len(board["cells"]) == 2
    assert board["cells"][0]["imageBox"]["width"] <= 640
    assert (work / "background" / f"{board['boardId']}.png").is_file()
    with Image.open(work / "background" / f"{board['boardId']}.png") as image:
        assert image.size == (board["width"], board["height"])

    cg_manifest = json.loads((work / "cg" / "manifest.json").read_text(encoding="utf-8"))
    assert cg_manifest["selection"]["sampleIds"] == ["cg_a", "cg_b"]
    assert cg_manifest["boards"][0]["cells"][0]["characters"][0]["name"] == "测试角色"

    bgm_manifest = json.loads((work / "bgm" / "manifest.json").read_text(encoding="utf-8"))
    assert [item["key"] for item in bgm_manifest["batches"][0]["items"]] == [
        "loud",
        "middle",
        "soft",
    ]
    assert bgm_manifest["batches"][0]["items"][0]["samePeriodBackgrounds"]
    assert bgm_manifest["batches"][0]["items"][2]["samePeriodBasis"] == "globalFallback"


def test_group_batches_keeps_six_to_eight() -> None:
    assert b1.group_batches(8) == [list(range(8))]
    assert b1.group_batches(13) == [list(range(7)), list(range(7, 13))]
    assert all(6 <= len(batch) <= 8 for batch in b1.group_batches(13))


def test_chapter_family_and_coarse() -> None:
    assert b1.chapter_family("obt/level_main_08-01_BEG.txt") == "main_08"
    assert b1.chapter_family("activities/level_act25side_09_end.txt") == "act25side"
    assert b1.chapter_coarse("obt/level_main_08-01_BEG.txt") == "level_main"
    assert b1.chapter_coarse("activities/level_act25side_09_end.txt") == "act25side"
    assert b1.chapter_coarse("level_st") == "level_st"


def _write_result(path: Path, cells: list[dict]) -> Path:
    path.write_text(
        json.dumps({"schemaVersion": 1, "cells": cells}, ensure_ascii=False),
        encoding="utf-8",
    )
    return path


def test_background_validator_accepts_complete_and_rejects_missing(tmp_path: Path) -> None:
    manifest = {
        "boards": [
            {"cells": [{"id": "bg_a"}, {"id": "bg_b"}]},
        ]
    }
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    cells = [
        {
            "id": "bg_a",
            "region": "维多利亚",
            "setting": "室内",
            "timeOfDay": "夜",
            "locationAliases": ["走廊"],
            "keywords": ["石墙"],
            "mood": ["压抑"],
            "confidence": 0.9,
        },
        {
            "id": "bg_b",
            "region": "炎国",
            "setting": "街道",
            "timeOfDay": "昼",
            "locationAliases": [],
            "keywords": [],
            "mood": [],
            "confidence": 1,
        },
    ]
    report = validate_results(
        kind="background",
        manifest_path=manifest_path,
        results_path=_write_result(tmp_path / "ok.json", cells),
        validate_cell=validate_background_cell,
    )
    assert report.ok

    bad_cells = [dict(cells[0], confidence=1.5), dict(cells[1], mood="x")]
    report = validate_results(
        kind="background",
        manifest_path=manifest_path,
        results_path=_write_result(tmp_path / "bad.json", bad_cells),
        validate_cell=validate_background_cell,
    )
    assert not report.ok
    messages = " ".join(
        message for failure in report.failures for message in failure["errors"]
    )
    assert "confidence" in messages and "mood" in messages


def test_cg_and_bgm_validators(tmp_path: Path) -> None:
    cg_manifest = {"boards": [{"cells": [{"id": "cg_a"}]}]}
    cg_path = tmp_path / "cg_manifest.json"
    cg_path.write_text(json.dumps(cg_manifest), encoding="utf-8")
    cg_cell = {
        "id": "cg_a",
        "characters": ["阿米娅"],
        "keywords": ["对峙"],
        "visualTags": ["夜景"],
    }
    report = validate_results(
        kind="cg",
        manifest_path=cg_path,
        results_path=_write_result(tmp_path / "cg.json", [cg_cell]),
        validate_cell=validate_cg_cell,
    )
    assert report.ok
    assert validate_cg_cell({"id": "cg_a", "characters": "阿米娅"}) == [
        "characters 必须是字符串数组",
        "缺少字段 keywords",
        "缺少字段 visualTags",
    ]

    bgm_manifest = {
        "batches": [{"items": [{"key": "loud"}, {"key": "soft"}]}],
    }
    bgm_path = tmp_path / "bgm_manifest.json"
    bgm_path.write_text(json.dumps(bgm_manifest), encoding="utf-8")
    bgm_cells = [
        {"key": "loud", "mood": ["紧张"], "region": ["维多利亚"], "aliases": ["战场"], "intensity": 5},
        {"key": "soft", "mood": [], "region": [], "aliases": [], "intensity": 1},
    ]
    report = validate_results(
        kind="bgm",
        manifest_path=bgm_path,
        results_path=_write_result(tmp_path / "bgm.json", bgm_cells),
        validate_cell=validate_bgm_cell,
        required_id_label="key",
    )
    assert report.ok
    assert "intensity 必须是 1–5 的整数" in validate_bgm_cell(dict(bgm_cells[0], intensity=6))
