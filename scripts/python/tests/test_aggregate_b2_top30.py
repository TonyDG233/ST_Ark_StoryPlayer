"""B2 聚合的合成用例：整组合并、结构继承、整组校验与报告。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import aggregate_b2_top30 as b2

PACK = "demo_pack"
FIXED = "2026-11-24T00:00:00Z"
BASE_ID = f"{PACK}|0|{PACK}"
G0_DIFFS = (
    (f"{PACK}|0|1$1", "1$1", 1),
    (f"{PACK}|0|2$1", "2$1", 2),
)
G1_DIFFS = (
    (f"{PACK}|1|1$2", "1$2", 1),
    (f"{PACK}|1|2$2", "2$2", 2),
)


def _annotation(item_id: str, *, confidence: float = 0.86) -> dict:
    return {
        "id": item_id,
        "coreEmotion": "平静",
        "faceOccluded": False,
        "nuanceTags": ["克制无奈", "礼貌疏离"],
        "eyes": "open",
        "mouth": "closed",
        "usageContexts": ["面对沉重真相或棘手妥协时"],
        "evidenceSource": "visual+script",
        "confidence": confidence,
        "visualCue": "眉峰微蹙、嘴角轻抿。",
        "reviewStatus": "auto",
    }


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _group(
    group_index: int,
    diffs: tuple[tuple[str, str, int], ...],
    *,
    inherit: int | None = None,
) -> dict:
    base = {
        "id": f"{PACK}|{group_index}|{PACK}",
        "sprite": PACK,
        "role": "base",
        "labelRequired": False,
    }
    all_diffs = [
        {"id": item_id, "sprite": sprite, "diffIndex": index, "alias": ""}
        for item_id, sprite, index in diffs
    ]
    return {
        "groupIndex": group_index,
        "base": base,
        "fullGroupDiffCount": len(diffs),
        "allDiffIds": [diff["id"] for diff in all_diffs],
        "allDiffs": all_diffs,
        "inheritFrom": inherit,
    }


def _build_batch(root: Path, *, g1_diffs=G1_DIFFS) -> Path:
    batch = root / "batch"
    groups = [_group(0, G0_DIFFS), _group(1, g1_diffs, inherit=0)]
    _write_json(
        batch / "batch_manifest.json",
        {
            "schemaVersion": 1,
            "batchId": "demo_batch",
            "packs": [{"pack": PACK, "groups": groups}],
        },
    )
    pages = [
        {
            "id": item_id,
            "sprite": sprite,
            "diffIndex": index,
            "alias": "",
        }
        for item_id, sprite, index in G0_DIFFS
    ]
    page = {
        "schemaVersion": 1,
        "batchId": "demo_batch",
        "pageKey": f"{PACK}|0|1",
        "pack": PACK,
        "groupIndex": 0,
        "page": 1,
        "totalPages": 1,
        "base": groups[0]["base"],
        "diffs": pages,
        "expectedIds": [diff["id"] for diff in pages],
        "fullGroupDiffCount": len(pages),
        "spectrum": {"allDiffIds": [diff["id"] for diff in pages]},
    }
    _write_json(batch / "pages" / f"{PACK}__g0__p1.manifest.json", page)
    _write_json(
        batch / "results" / f"{PACK}__g0__p1.json",
        {
            "schemaVersion": 1,
            "pageKey": page["pageKey"],
            "pack": PACK,
            "groupIndex": 0,
            "page": 1,
            "items": [_annotation(item_id) for item_id, _sprite, _index in G0_DIFFS],
        },
    )
    return batch


def _run(batch: Path, root: Path, **kwargs) -> dict:
    return b2.aggregate(
        batch_dir=batch,
        merged_dir=root / "merged",
        reports_dir=root / "reports",
        check_out=root / "checks" / "needs_review.json",
        overrides_dir=root / "overrides",
        fixed_time=FIXED,
        **kwargs,
    )


def test_aggregate_merges_labeled_and_inherited_groups(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path)
    summary = _run(batch, tmp_path)

    assert summary["ok"] is True
    assert summary["pages"]["passCount"] == 1
    assert summary["pages"]["failCount"] == 0
    assert summary["totals"]["items"] == 4
    assert summary["totals"]["labelItems"] == 2
    assert summary["totals"]["inheritedItems"] == 2
    assert summary["inheritance"]["savedDiffs"] == 2

    merged = tmp_path / "merged"
    g0 = json.loads((merged / f"{PACK}__g0.json").read_text(encoding="utf-8"))
    g1 = json.loads((merged / f"{PACK}__g1.json").read_text(encoding="utf-8"))
    assert [item["id"] for item in g0["items"]] == [G0_DIFFS[0][0], G0_DIFFS[1][0]]
    assert [item["id"] for item in g1["items"]] == [G1_DIFFS[0][0], G1_DIFFS[1][0]]
    assert all(item["inheritedFromGroup"] == 0 for item in g1["items"])
    assert all(
        a == b
        for a, b in zip(
            [item["coreEmotion"] for item in g0["items"]],
            [item["coreEmotion"] for item in g1["items"]],
        )
    )
    assert not any(item["id"] == BASE_ID for item in g0["items"] + g1["items"])

    report = json.loads(
        (tmp_path / "reports" / "b2_report.json").read_text(encoding="utf-8")
    )
    assert report["diffs"] == {"total": 4, "label": 2, "inherited": 2}
    assert report["needsReview"]["count"] == 0
    assert report["evidence"]["visual+script"]["count"] == 4
    assert report["packs"]["meanRange"] == [0.86, 0.86]


def test_aggregate_is_deterministic(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path)
    _run(batch, tmp_path)
    first = (tmp_path / "reports" / "b2_report.json").read_bytes()
    _run(batch, tmp_path)
    second = (tmp_path / "reports" / "b2_report.json").read_bytes()
    assert first == second


def test_aggregate_blocks_on_failed_page(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path)
    (batch / "results" / f"{PACK}__g0__p1.json").unlink()
    summary = _run(batch, tmp_path)

    assert summary["ok"] is False
    validation = json.loads(
        (tmp_path / "reports" / "b2_merged_validation.json").read_text(encoding="utf-8")
    )
    assert validation["ok"] is False
    assert validation["pages"]["failCount"] == 1
    assert not (tmp_path / "merged" / f"{PACK}__g0.json").exists()


def test_aggregate_reports_structural_mismatch(tmp_path: Path) -> None:
    mismatch = (
        (G1_DIFFS[0][0], G1_DIFFS[0][1], 1),
        (f"{PACK}|1|9$2", "9$2", 2),
    )
    batch = _build_batch(tmp_path, g1_diffs=mismatch)
    summary = _run(batch, tmp_path)

    assert summary["ok"] is False
    assert summary["failures"]
    assert (tmp_path / "merged" / f"{PACK}__g0.json").exists()
    assert not (tmp_path / "merged" / f"{PACK}__g1.json").exists()
