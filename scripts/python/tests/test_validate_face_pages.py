"""按页校验与 B1 合并的合成用例（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import merge_b1_pages, validate_face_pages

FIXED = "2026-11-24T00:00:00Z"


def _valid_item(item_id: str, *, confidence: float = 0.90) -> dict:
    return {
        "id": item_id,
        "coreEmotion": "平静",
        "faceOccluded": False,
        "nuanceTags": ["克制无奈", "礼貌疏离"],
        "eyes": "open",
        "mouth": "closed",
        "usageContexts": ["面对沉重真相或棘手妥协时", "评估局势、审慎追问时"],
        "evidenceSource": "visual+ref+script",
        "confidence": confidence,
        "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。",
        "reviewStatus": "auto",
    }


def _write(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _page_manifest(
    *,
    batch_id: str,
    pack: str,
    group_index: int,
    page: int,
    diff_ids: list[str],
    all_ids: list[str],
    base_id: str,
    diff_offset: int = 0,
) -> dict:
    return {
        "schemaVersion": 1,
        "batchId": batch_id,
        "pageKey": f"{pack}|{group_index}|{page}",
        "pack": pack,
        "groupIndex": group_index,
        "page": page,
        "expectedIds": diff_ids,
        "base": {"id": base_id, "sprite": base_id, "role": "base"},
        "diffs": [
            {"id": item_id, "sprite": item_id, "diffIndex": diff_offset + index + 1}
            for index, item_id in enumerate(diff_ids)
        ],
        "fullGroupDiffCount": len(all_ids),
        "spectrum": {"allDiffIds": all_ids},
    }


def _env(
    root: Path,
    *,
    batch_id: str = "b1_test",
    pack: str = "pack_a",
    group_index: int = 0,
    base_id: str = "pack_a|0|base",
    all_ids: list[str] | None = None,
) -> tuple[Path, Path]:
    ids = all_ids or ["pack_a|0|d1", "pack_a|0|d2", "pack_a|0|d3"]
    batch = root / "batch"
    pages = batch / "pages"
    results = batch / "results"
    slices = [(1, ids[:2]), (2, ids[2:])]
    for page_no, diff_ids in slices:
        manifest = _page_manifest(
            batch_id=batch_id,
            pack=pack,
            group_index=group_index,
            page=page_no,
            diff_ids=diff_ids,
            all_ids=ids,
            base_id=base_id,
            diff_offset=0 if page_no == 1 else 2,
        )
        _write(
            pages / f"{pack}__g{group_index}__p{page_no}.manifest.json", manifest
        )
        _write(
            results / f"{pack}__g{group_index}__p{page_no}.json",
            {
                "schemaVersion": 1,
                "pageKey": f"{pack}|{group_index}|{page_no}",
                "pack": pack,
                "groupIndex": group_index,
                "page": page_no,
                "items": [_valid_item(item_id) for item_id in diff_ids],
            },
        )
    return batch, results


def test_validate_face_pages_passes_and_reports_all_pages(tmp_path: Path) -> None:
    batch, _results = _env(tmp_path)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is True
    assert summary["pageCount"] == 2
    assert summary["passCount"] == 2
    assert summary["failCount"] == 0
    assert [page["status"] for page in summary["pages"]] == ["PASS", "PASS"]
    assert validate_face_pages.main(["--batch", str(batch)]) == 0


def test_validate_face_pages_rejects_missing_extra_and_base(tmp_path: Path) -> None:
    batch, results = _env(tmp_path / "missing")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["items"] = payload["items"][:-1]
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    page = summary["pages"][0]
    assert any("缺少 id" in error for error in page["errors"])

    batch, results = _env(tmp_path / "extra")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["items"].append(_valid_item("pack_a|0|d9"))
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any(
        "多出 id" in error
        for failure in summary["failures"]
        for error in failure["errors"]
    )

    batch, results = _env(tmp_path / "base")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["items"][0] = _valid_item("pack_a|0|base")
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any(
        "base 不得出现在结果中" in error
        for failure in summary["failures"]
        for error in failure["errors"]
    )


def test_validate_face_pages_rejects_cells_and_extra_keys(tmp_path: Path) -> None:
    batch, results = _env(tmp_path / "cells")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["cells"] = payload.pop("items")
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any(
        "禁止 cells" in error
        for failure in summary["failures"]
        for error in failure["errors"]
    )

    batch, results = _env(tmp_path / "extra-key")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["poseState"] = "站立"
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any(
        "禁止多余顶层字段" in error
        for failure in summary["failures"]
        for error in failure["errors"]
    )


def test_validate_face_pages_rejects_bad_page_and_field(tmp_path: Path) -> None:
    batch, results = _env(tmp_path / "bad-page")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["page"] = 2
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any(
        "page 与 manifest 不一致" in error
        for failure in summary["failures"]
        for error in failure["errors"]
    )

    batch, results = _env(tmp_path / "bad-field")
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["items"][0]["evidenceSource"] = "visual+ref+script+bogus"
    _write(path, payload)
    summary = validate_face_pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any(
        "evidenceSource 非法" in error
        for failure in summary["failures"]
        for error in failure["errors"]
    )


def test_merge_b1_pages_writes_merged_reports_and_needs_review(
    tmp_path: Path,
) -> None:
    batch, _results = _env(tmp_path)
    check_out = tmp_path / "checks" / "needs_review.json"
    summary = merge_b1_pages.merge_b1_pages(
        batch_dir=batch,
        merged_dir=tmp_path / "merged",
        reports_dir=tmp_path / "reports",
        check_out=check_out,
        fixed_time=FIXED,
    )
    assert summary["ok"] is True
    merged = json.loads(
        (tmp_path / "merged" / "pack_a__g0.json").read_text(encoding="utf-8")
    )
    assert set(merged) == {"pack", "groupIndex", "items"}
    assert merged["pack"] == "pack_a"
    assert merged["groupIndex"] == 0
    assert [item["id"] for item in merged["items"]] == [
        "pack_a|0|d1",
        "pack_a|0|d2",
        "pack_a|0|d3",
    ]

    pages = json.loads((tmp_path / "reports" / "b1_pages.json").read_text(encoding="utf-8"))
    assert pages["passCount"] == 2 and pages["failCount"] == 0
    assert pages["generatedAt"] == FIXED

    report = json.loads(
        (tmp_path / "reports" / "b1_report.json").read_text(encoding="utf-8")
    )
    assert report["totals"]["items"] == 3
    assert report["totals"]["meanConfidence"] == 0.9
    assert report["needsReview"]["count"] == 0
    assert len(report["items"]) == 3

    needs = json.loads(check_out.read_text(encoding="utf-8"))
    assert needs["scannedItems"] == 3
    assert needs["count"] == 0


def test_merge_b1_pages_flags_needs_review_honestly(tmp_path: Path) -> None:
    batch, results = _env(tmp_path)
    path = results / "pack_a__g0__p1.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["items"][0].update({"evidenceSource": "visual", "confidence": 0.75})
    _write(path, payload)
    check_out = tmp_path / "checks" / "needs_review.json"
    summary = merge_b1_pages.merge_b1_pages(
        batch_dir=batch,
        merged_dir=tmp_path / "merged",
        reports_dir=tmp_path / "reports",
        check_out=check_out,
        fixed_time=FIXED,
    )
    assert summary["ok"] is True
    assert summary["needsReview"]["count"] == 1
    needs = json.loads(check_out.read_text(encoding="utf-8"))
    assert needs["count"] == 1
    assert needs["items"][0]["id"] == "pack_a|0|d1"
    assert "confidence<0.78" in needs["items"][0]["reasons"]
    assert "single-signal:visual" in needs["items"][0]["reasons"]


def test_merge_b1_pages_blocks_on_failed_page(tmp_path: Path) -> None:
    batch, results = _env(tmp_path)
    path = results / "pack_a__g0__p2.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["items"] = payload["items"][:-1]
    _write(path, payload)
    summary = merge_b1_pages.merge_b1_pages(
        batch_dir=batch,
        merged_dir=tmp_path / "merged",
        reports_dir=tmp_path / "reports",
        check_out=tmp_path / "checks" / "needs_review.json",
        fixed_time=FIXED,
    )
    assert summary["ok"] is False
    assert summary["pages"]["failCount"] == 1
    assert not (tmp_path / "merged" / "pack_a__g0.json").exists()
    assert merge_b1_pages.main(
        ["--batch", str(batch), "--merged", str(tmp_path / "m2"),
         "--reports", str(tmp_path / "r2"),
         "--check-out", str(tmp_path / "c2.json")]
    ) == 1
