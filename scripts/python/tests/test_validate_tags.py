"""情绪批标结果校验：契约、index 集合、断点续传与 packId。"""

from __future__ import annotations

from pathlib import Path

import json

from validate_tag_results import main, validate_tag_results

FIXED = "2026-11-23T00:00:00Z"


def _manifest(root: Path, pack: str, indices: list[int]) -> None:
    batch = root / "batches" / pack
    batch.mkdir(parents=True)
    payload = {
        "schemaVersion": 1,
        "packId": pack,
        "displayName": pack,
        "generatedAt": FIXED,
        "cellSize": 64,
        "cols": 2,
        "rows": 1,
        "image": {"width": 128, "height": 64},
        "emotionEnum": ["平静", "开心", "微笑", "沉思", "严肃", "惊讶", "生气", "担忧"],
        "cells": [
            {"index": index, "sprite": f"s{index}", "sourcePath": "x.png", "crop": {}, "emotionPrior": []}
            for index in indices
        ],
    }
    (batch / "batch_manifest.json").write_text(
        json.dumps(payload, ensure_ascii=False), encoding="utf-8"
    )


def _result(
    root: Path,
    pack: str,
    indices: list[int],
    *,
    emotion: str = "平静",
    extra: dict | None = None,
    file_name: str | None = None,
) -> Path:
    results = root / "results"
    results.mkdir(parents=True, exist_ok=True)
    cells = [
        {
            "index": index,
            "emotion": emotion,
            "appearance": "蓝色外套",
            "confidence": 0.8,
            "notes": "",
        }
        for index in indices
    ]
    payload = {"schemaVersion": 1, "packId": pack, "cells": cells}
    if extra:
        payload.update(extra)
    path = results / (file_name or f"{pack}.json")
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


def _run(root: Path, **kwargs: object) -> dict:
    options = {
        "results_dir": root / "results",
        "batches_dir": root / "batches",
        "out_dir": root / "validated",
        "fixed_time": FIXED,
    }
    options.update(kwargs)
    return validate_tag_results(**options)


def test_valid_result_writes_validated(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1, 2])
    _result(tmp_path, "pack_a", [1, 2])
    summary = _run(tmp_path)
    assert summary["ok"] is True
    assert summary["written"] == 1
    output = json.loads(
        (tmp_path / "validated" / "pack_a.json").read_text(encoding="utf-8")
    )
    assert output["validatedAt"] == FIXED
    assert [cell["index"] for cell in output["cells"]] == [1, 2]


def test_missing_index_fails(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1, 2])
    _result(tmp_path, "pack_a", [1])
    summary = _run(tmp_path)
    assert summary["ok"] is False
    assert "缺少 index" in summary["failures"][0]["errors"][0]


def test_extra_index_fails(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1])
    _result(tmp_path, "pack_a", [1, 2])
    summary = _run(tmp_path)
    assert summary["ok"] is False
    assert "多出 index" in summary["failures"][0]["errors"][0]


def test_invalid_emotion_fails(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1])
    _result(tmp_path, "pack_a", [1], emotion="狂喜")
    summary = _run(tmp_path)
    assert summary["ok"] is False
    assert any("emotion" in error for error in summary["failures"][0]["errors"])


def test_extra_field_fails(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1])
    path = _result(tmp_path, "pack_a", [1])
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["cells"][0]["unexpected"] = True
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    summary = _run(tmp_path)
    assert summary["ok"] is False
    assert any("unexpected" in error for error in summary["failures"][0]["errors"])


def test_resume_skips_and_force_rewrites(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1])
    _result(tmp_path, "pack_a", [1])
    first = _run(tmp_path)
    assert first["written"] == 1
    second = _run(tmp_path)
    assert second["written"] == 0
    assert second["skipped"] == 1
    forced = _run(tmp_path, force=True)
    assert forced["written"] == 1
    assert forced["skipped"] == 0


def test_unknown_pack_fails(tmp_path: Path) -> None:
    _manifest(tmp_path, "pack_a", [1])
    _result(tmp_path, "pack_ghost", [1])
    summary = _run(tmp_path)
    assert summary["ok"] is False
    assert "packId 不在 batches 中" in summary["failures"][0]["errors"][0]


def test_cli_json_and_exit_code(tmp_path: Path, capsys) -> None:
    _manifest(tmp_path, "pack_a", [1])
    _result(tmp_path, "pack_a", [2])
    code = main(
        [
            "--results",
            str(tmp_path / "results"),
            "--batches",
            str(tmp_path / "batches"),
            "--out",
            str(tmp_path / "validated"),
            "--fixed-time",
            FIXED,
            "--json",
        ]
    )
    captured = capsys.readouterr()
    assert code == 1
    payload = json.loads(captured.out)
    assert payload["ok"] is False
    assert payload["failures"][0]["packId"] == "pack_a"
