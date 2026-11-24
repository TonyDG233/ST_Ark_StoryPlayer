"""组继承脚本的合成测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import apply_group_inheritance, validate_face_results

PACK = "avg_test_1"
G0_SPRITES = ("avg_test_1$1", "1$1", "2$1")
G1_SPRITES = ("avg_test_1$2", "1$2", "2$2")
MISMATCH_SPRITES = ("avg_test_1$2", "1$2", "9$2")


def _manifest(
    group_index: int,
    *,
    sprites: tuple[str, ...] = G0_SPRITES,
    inherit: int | None = None,
) -> dict:
    payload = {
        "schemaVersion": 3,
        "pack": PACK,
        "groupIndex": group_index,
        "groupId": f"{PACK}:g{group_index}",
        "image": f"{PACK}_g{group_index}.png",
        "crop": {"x": 10, "y": 20, "width": 100, "height": 100, "source": "faceRect"},
        "items": [
            {
                "id": f"{PACK}|{group_index}|{sprite}",
                "role": "base" if index == 0 else "diff",
                "sprite": sprite,
                "diff": None if index == 0 else sprite,
                "alias": "",
                "cellIndex": index + 1,
                "emotionPrior": [],
            }
            for index, sprite in enumerate(sprites)
        ],
        "singleSprite": False,
    }
    if inherit is not None:
        payload["inheritFaceFromGroup"] = inherit
    return payload


def _write_manifest(face_dir: Path, payload: dict) -> None:
    face_dir.mkdir(parents=True, exist_ok=True)
    path = face_dir / f"{payload['pack']}_g{payload['groupIndex']}.manifest.json"
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _item(item_id: str, cue: str) -> dict:
    return {
        "id": item_id,
        "coreEmotion": "平静",
        "faceOccluded": False,
        "nuanceTags": ["克制无奈", "礼貌疏离"],
        "eyes": "open",
        "mouth": "closed",
        "usageContexts": ["面对沉重真相或棘手妥协时"],
        "evidenceSource": "visual+script",
        "confidence": 0.86,
        "visualCue": cue,
    }


def _write_result(path: Path, group_index: int, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {"pack": PACK, "groupIndex": group_index, "items": items},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )


def _environment(
    tmp_path: Path,
    *,
    g1_sprites: tuple[str, ...] = G1_SPRITES,
    inherit: int | None = None,
) -> tuple[Path, Path]:
    face = tmp_path / "face"
    results = tmp_path / "results"
    _write_manifest(face, _manifest(0))
    _write_manifest(face, _manifest(1, sprites=g1_sprites, inherit=inherit))
    _write_result(
        results / f"{PACK}_g0.json",
        0,
        [_item(f"{PACK}|0|{sprite}", f"视觉差异 {sprite}") for sprite in G0_SPRITES],
    )
    return face, results


def test_structural_inheritance_copies_annotations_and_rewrites_ids(
    tmp_path: Path,
) -> None:
    face, results = _environment(tmp_path)
    summary = apply_group_inheritance.apply_inheritance(
        face_dir=face, results_dir=results, overrides_dir=None
    )
    assert summary["ok"] is True
    assert summary["manifestCount"] == 1
    assert len(summary["applied"]) == 1
    applied = summary["applied"][0]
    assert applied["signature"] == "1|2|base"
    assert summary["mismatched"] == []

    inherited = json.loads((results / f"{PACK}_g1.json").read_text(encoding="utf-8"))
    assert inherited["pack"] == PACK
    assert inherited["groupIndex"] == 1
    assert [item["id"] for item in inherited["items"]] == [
        f"{PACK}|1|{sprite}" for sprite in G1_SPRITES
    ]
    assert all(item["inheritedFromGroup"] == 0 for item in inherited["items"])
    assert [item["visualCue"] for item in inherited["items"]] == [
        f"视觉差异 {sprite}" for sprite in G0_SPRITES
    ]
    assert all("reviewStatus" not in item for item in inherited["items"])

    report = validate_face_results.validate_face_results(
        face_dir=face, results_dir=results
    )
    assert report["ok"] is True
    assert report["groupCount"] == 2


def test_structure_mismatch_keeps_independent_result(tmp_path: Path) -> None:
    face, results = _environment(tmp_path, g1_sprites=MISMATCH_SPRITES)
    independent = [
        _item(f"{PACK}|1|{sprite}", f"独立打标 {sprite}") for sprite in MISMATCH_SPRITES
    ]
    _write_result(results / f"{PACK}_g1.json", 1, independent)

    summary = apply_group_inheritance.apply_inheritance(
        face_dir=face, results_dir=results, overrides_dir=None
    )
    assert summary["ok"] is True
    assert summary["applied"] == []
    assert len(summary["mismatched"]) == 1
    assert summary["mismatched"][0]["reason"] == "structure-mismatch"
    assert summary["mismatched"][0]["sourceSignature"] == ["1", "2", "base"]

    current = json.loads((results / f"{PACK}_g1.json").read_text(encoding="utf-8"))
    assert [item["visualCue"] for item in current["items"]] == [
        f"独立打标 {sprite}" for sprite in MISMATCH_SPRITES
    ]


def test_apply_group_inheritance_reports_missing_source(tmp_path: Path) -> None:
    face, results = _environment(tmp_path)
    (results / f"{PACK}_g0.json").unlink()
    summary = apply_group_inheritance.apply_inheritance(
        face_dir=face, results_dir=results, overrides_dir=None
    )
    assert summary["ok"] is False
    assert summary["applied"] == []
    assert summary["skipped"]
    assert "主组结果不存在" in summary["skipped"][0]["reason"]


def test_verified_items_are_preserved(tmp_path: Path) -> None:
    face, results = _environment(tmp_path)
    existing = [
        _item(f"{PACK}|1|{sprite}", f"旧值 {sprite}") for sprite in G1_SPRITES
    ]
    existing[0]["reviewStatus"] = "verified"
    existing[0]["visualCue"] = "人工复核保留"
    _write_result(results / f"{PACK}_g1.json", 1, existing)

    summary = apply_group_inheritance.apply_inheritance(
        face_dir=face, results_dir=results, overrides_dir=None
    )
    assert summary["ok"] is True
    assert summary["applied"][0]["preservedCount"] == 1
    assert summary["preserved"][0]["reason"] == "verified-or-human"

    inherited = json.loads((results / f"{PACK}_g1.json").read_text(encoding="utf-8"))
    assert inherited["items"][0]["visualCue"] == "人工复核保留"
    assert inherited["items"][0]["reviewStatus"] == "verified"
    assert inherited["items"][1]["visualCue"] == f"视觉差异 {G0_SPRITES[1]}"


def test_overrides_apply_last_and_default_to_verified(tmp_path: Path) -> None:
    face, results = _environment(tmp_path)
    overrides = tmp_path / "overrides"
    overrides.mkdir()
    (overrides / "face_emotions.json").write_text(
        json.dumps(
            {
                "items": [
                    {
                        "pack": PACK,
                        "groupIndex": 1,
                        "id": f"{PACK}|1|{G1_SPRITES[1]}",
                        "coreEmotion": "微笑",
                        "evidenceSource": "human",
                        "confidence": 0.90,
                        "visualCue": "人工补丁",
                    }
                ]
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    summary = apply_group_inheritance.apply_inheritance(
        face_dir=face, results_dir=results, overrides_dir=overrides
    )
    assert summary["ok"] is True
    inherited = json.loads((results / f"{PACK}_g1.json").read_text(encoding="utf-8"))
    patched = inherited["items"][1]
    assert patched["coreEmotion"] == "微笑"
    assert patched["visualCue"] == "人工补丁"
    assert patched["reviewStatus"] == "verified"
    assert patched["inheritedFromGroup"] == 0
