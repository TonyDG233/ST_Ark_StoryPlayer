"""通用聚合器与 imageIssues：校验、聚合、review.md 四段与向后兼容。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import aggregate_face_batch as generic
from tagging import aggregate_b2_top30 as b2
from tagging import validate_face_pages as pages

PACK = "demo_pack"
FIXED = "2026-11-24T00:00:00Z"
G0_DIFFS = (
    (f"{PACK}|0|1$1", "1$1", 1),
    (f"{PACK}|0|2$1", "2$1", 2),
)
G1_DIFFS = (
    (f"{PACK}|1|1$2", "1$2", 1),
    (f"{PACK}|1|2$2", "2$2", 2),
)


def _annotation(item_id: str, *, confidence: float = 0.9, evidence_source: str = "visual+script") -> dict:
    return {
        "id": item_id,
        "coreEmotion": "平静",
        "faceOccluded": False,
        "nuanceTags": ["克制无奈", "礼貌疏离"],
        "eyes": "open",
        "mouth": "closed",
        "usageContexts": ["面对沉重真相或棘手妥协时"],
        "evidenceSource": evidence_source,
        "confidence": confidence,
        "visualCue": "眉峰微蹙、嘴角轻抿。",
        "reviewStatus": "auto",
    }


def _occluded(item_id: str) -> dict:
    return {
        "id": item_id,
        "coreEmotion": None,
        "faceOccluded": True,
        "nuanceTags": ["难以辨认", "被遮挡"],
        "eyes": "occluded",
        "mouth": "occluded",
        "usageContexts": ["光线不足或背身场景"],
        "evidenceSource": "visual",
        "confidence": 0.74,
        "visualCue": "面部被前景遮挡。",
        "reviewStatus": "auto",
    }


def _write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _group(group_index: int, diffs, *, inherit: int | None = None) -> dict:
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


def _build_batch(
    root: Path,
    *,
    image_issues: list[dict] | None = None,
    batch_name: str = "b3_demo",
    label_evidence_source: str = "visual+script",
) -> Path:
    batch = root / batch_name
    groups = [_group(0, G0_DIFFS), _group(1, G1_DIFFS, inherit=0)]
    _write_json(
        batch / "batch_manifest.json",
        {
            "schemaVersion": 1,
            "batchId": batch_name,
            "packs": [{"pack": PACK, "groups": groups}],
        },
    )
    page_diffs = [
        {"id": item_id, "sprite": sprite, "diffIndex": index, "alias": ""}
        for item_id, sprite, index in G0_DIFFS
    ]
    page = {
        "schemaVersion": 1,
        "batchId": batch_name,
        "pageKey": f"{PACK}|0|1",
        "pack": PACK,
        "groupIndex": 0,
        "page": 1,
        "totalPages": 1,
        "base": groups[0]["base"],
        "diffs": page_diffs,
        "expectedIds": [diff["id"] for diff in page_diffs],
        "fullGroupDiffCount": len(page_diffs),
        "spectrum": {"allDiffIds": [diff["id"] for diff in page_diffs]},
    }
    _write_json(batch / "pages" / f"{PACK}__g0__p1.manifest.json", page)
    result = {
        "schemaVersion": 1,
        "pageKey": page["pageKey"],
        "pack": PACK,
        "groupIndex": 0,
        "page": 1,
        "items": [
            _annotation(G0_DIFFS[0][0], evidence_source=label_evidence_source),
            _occluded(G0_DIFFS[1][0]),
        ],
        "imageIssues": image_issues if image_issues is not None else [],
    }
    _write_json(batch / "results" / f"{PACK}__g0__p1.json", result)
    return batch


def _run(batch: Path, root: Path, *, batch_name="b3_demo", **kwargs) -> dict:
    return generic.aggregate(
        batch_name=batch_name,
        batch_dir=batch,
        merged_dir=root / "merged",
        reports_dir=root / "reports",
        check_out=root / "checks" / "needs_review.json",
        overrides_dir=root / "overrides",
        fixed_time=FIXED,
        **kwargs,
    )


def test_image_issues_valid_page_passes(tmp_path: Path) -> None:
    batch = _build_batch(
        tmp_path,
        image_issues=[
            {
                "sprite": "1$1",
                "cell": 2,
                "issueType": "crop_truncated",
                "detail": "头顶裁切",
            }
        ],
    )
    summary = pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is True
    assert summary["passCount"] == 1


def test_image_issues_invalid_values_fail(tmp_path: Path) -> None:
    bad = [
        {"sprite": "1$1", "cell": 2, "issueType": "not_a_type", "detail": "x"},
        {"sprite": "other", "cell": 2, "issueType": "non_face", "detail": "x"},
        {"sprite": "1$1", "cell": 99, "issueType": "non_face", "detail": "x"},
        {"sprite": "1$1", "cell": 2, "issueType": "non_face", "detail": "  "},
    ]
    for issue in bad:
        batch = _build_batch(tmp_path / "case", image_issues=[issue])
        summary = pages.validate_face_pages(batch_dir=batch)
        assert summary["ok"] is False
        errors = " ".join(
            message for failure in summary["failures"] for message in failure["errors"]
        )
        assert "imageIssues" in errors


def test_image_issues_must_be_array(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path)
    result_path = batch / "results" / f"{PACK}__g0__p1.json"
    payload = json.loads(result_path.read_text(encoding="utf-8"))
    payload["imageIssues"] = {"sprite": "1$1"}
    result_path.write_text(json.dumps(payload), encoding="utf-8")
    summary = pages.validate_face_pages(batch_dir=batch)
    assert summary["ok"] is False
    assert any("imageIssues 必须是数组" in message for page in summary["pages"] for message in page["errors"])


def test_aggregate_anomalies_and_review(tmp_path: Path) -> None:
    batch = _build_batch(
        tmp_path,
        image_issues=[
            {
                "sprite": "1$1",
                "cell": 2,
                "issueType": "refband_misaligned",
                "detail": "参考带偏移一格",
            },
            {
                "sprite": "2$1",
                "cell": 3,
                "issueType": "diff_mismatch",
                "detail": "差分与 BASE 对不上",
            },
        ],
    )
    summary = _run(batch, tmp_path)
    assert summary["ok"] is True
    assert summary["totals"]["items"] == 4
    assert summary["totals"]["labelItems"] == 2
    assert summary["totals"]["inheritedItems"] == 2
    assert summary["anomalies"]["imageIssues"]["count"] == 2
    assert summary["anomalies"]["failedPacks"]["count"] == 0
    assert summary["anomalies"]["ok"] is False

    anomalies = json.loads(
        (tmp_path / "reports" / "b3_demo_anomalies.json").read_text(encoding="utf-8")
    )
    assert anomalies["imageIssues"]["byIssueType"] == {
        "refband_misaligned": 1,
        "diff_mismatch": 1,
    }
    assert anomalies["failedPacks"] == {"count": 0, "packs": [], "sources": []}

    review = (tmp_path / "reports" / "b3_demo_review.md").read_text(encoding="utf-8")
    for heading in (
        "## 0. 异常上报（置顶）",
        "## 1. 核心指标",
        "### 按 evidenceSource 分组",
        "## 2. 需复核清单",
        "## 3. 低分抽检",
    ):
        assert heading in review
    assert "imageIssues：2 条" in review
    assert "failed_packs：0 个" in review
    assert "参考带偏移一格" in review
    assert "`coreEmotion == null` 条数：2" in review
    assert PACK in review
    assert "### 仅 visual+ref 弱证据（待标 0 / 继承 0）" in review
    assert "无（0 条）。" in review


def test_review_marks_failed_packs_explicitly(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path)
    (batch / "results" / f"{PACK}__g0__p1.json").unlink()
    summary = _run(batch, tmp_path)
    assert summary["ok"] is False
    anomalies = json.loads(
        (tmp_path / "reports" / "b3_demo_anomalies.json").read_text(encoding="utf-8")
    )
    assert anomalies["failedPacks"]["count"] == 1
    assert anomalies["failedPacks"]["packs"] == [PACK]
    review = (tmp_path / "reports" / "b3_demo_review.md").read_text(encoding="utf-8")
    assert "failed_packs：1 个" in review
    assert f"`{PACK}`" in review
    assert "imageIssues：0 条" in review
    assert "### 仅 visual+ref 弱证据（待标 0 / 继承 0）" in review
    assert "无（0 条）。" in review


def test_review_separates_visual_ref_weak_evidence(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path, label_evidence_source="visual+ref")
    summary = _run(batch, tmp_path)
    assert summary["ok"] is True

    review = (tmp_path / "reports" / "b3_demo_review.md").read_text(encoding="utf-8")
    assert "### 仅 visual+ref 弱证据（待标 1 / 继承 1）" in review
    assert "口径：evidenceSource 恰为 visual+ref，无 script 无 alias；不含 needs_review 语义。" in review
    assert "| 包 | 组 | sprite | 主情绪 | 置信度 | 来源 |" in review
    assert f"| {PACK} | 0 | `1$1` | 平静 | 0.9000 | 待标 |" in review
    assert f"| {PACK} | 1 | `1$2` | 平静 | 0.9000 | 继承(g0) |" in review
    weak_section = review.split("### 仅 visual+ref 弱证据", 1)[1].split("## 2.", 1)[0]
    assert "`2$2`" not in weak_section

    report = json.loads(
        (tmp_path / "reports" / "b3_demo_report.json").read_text(encoding="utf-8")
    )
    weak = report["weakEvidence"]
    assert weak["count"] == 2
    assert weak["labelCount"] == 1
    assert weak["inheritedCount"] == 1
    assert len(weak["items"]) == 2
    assert weak["items"][0]["pack"] == PACK
    assert weak["items"][0]["inheritedFromGroup"] is None
    assert weak["items"][1]["inheritedFromGroup"] == 0


def test_weak_evidence_zero_rows_report(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path)
    _run(batch, tmp_path)
    report = json.loads(
        (tmp_path / "reports" / "b3_demo_report.json").read_text(encoding="utf-8")
    )
    assert report["weakEvidence"] == {
        "count": 0,
        "labelCount": 0,
        "inheritedCount": 0,
        "items": [],
    }


def _review_item(item_id: str, *, sprite: str, **overrides) -> dict:
    item = {
        "id": item_id,
        "pack": "p",
        "groupIndex": 0,
        "coreEmotion": "平静",
        "confidence": 0.9,
        "evidenceSource": "visual",
        "nuanceTags": [],
    }
    item.update(overrides)
    return item


def _review_rows(all_items: list[dict], needs: list[dict], sprite_by_id: dict) -> dict:
    report = {
        "packs": {"means": {"p": 0.9}},
        "needsReview": {"count": len(needs), "items": needs},
        "totals": {},
    }
    return generic._review_rows(
        report=report,
        group_reports=[],
        page_summary={"pages": []},
        all_items=all_items,
        sprite_by_id=sprite_by_id,
    )


def test_needs_review_merges_reasons_per_sprite() -> None:
    item = _review_item("p|0|1$1", sprite="1$1", coreEmotion=None, confidence=0.7)
    rows = _review_rows(
        [item],
        [
            {
                "id": "p|0|1$1",
                "pack": "p",
                "groupIndex": 0,
                "reasons": ["confidence<0.78", "single-signal:visual"],
                "confidence": 0.7,
                "evidenceSource": "visual",
            }
        ],
        {"p|0|1$1": "1$1"},
    )
    assert len(rows["needs"]) == 1
    row = rows["needs"][0]
    assert row["sprite"] == "1$1"
    assert row["reason"] == "confidence<0.78; single-signal:visual; coreEmotion=null"


def test_needs_review_does_not_merge_across_groups() -> None:
    items = [
        _review_item("p|0|1$1", sprite="1$1", coreEmotion=None, confidence=0.7),
        _review_item(
            "p|1|1$1",
            sprite="1$1",
            groupIndex=1,
            coreEmotion=None,
            confidence=0.7,
        ),
    ]
    rows = _review_rows(
        items,
        [
            {
                "id": item["id"],
                "pack": "p",
                "groupIndex": item["groupIndex"],
                "reasons": ["single-signal:visual"],
                "confidence": 0.7,
                "evidenceSource": "visual",
            }
            for item in items
        ],
        {item["id"]: "1$1" for item in items},
    )
    assert len(rows["needs"]) == 2
    assert {row["groupIndex"] for row in rows["needs"]} == {0, 1}


def test_low_score_table_dedupes_sprite() -> None:
    all_items = [
        _review_item("p|0|1$1", sprite="1$1", confidence=0.10),
        _review_item("p|0|1$1b", sprite="1$1", confidence=0.20),
    ]
    all_items.extend(
        _review_item(f"p|0|{index}$1", sprite=f"{index}$1", confidence=0.30 + index / 100)
        for index in range(2, 14)
    )
    sprite_by_id = {item["id"]: item["id"].split("|")[-1] for item in all_items}
    sprite_by_id["p|0|1$1b"] = "1$1"
    rows = _review_rows(all_items, [], sprite_by_id)
    assert len(rows["low"]) == generic.LOW_SCORE_LIMIT
    sprites = [row["sprite"] for row in rows["low"]]
    assert len(sprites) == len(set(sprites))
    assert sprites.count("1$1") == 1
    assert rows["low"][0]["confidence"] == 0.10


def test_b2_wrapper_keeps_legacy_reports(tmp_path: Path) -> None:
    batch = _build_batch(tmp_path, batch_name="b2_top30")
    summary = b2.aggregate(
        batch_dir=batch,
        merged_dir=tmp_path / "merged",
        reports_dir=tmp_path / "reports",
        check_out=tmp_path / "checks" / "needs_review_b2.json",
        overrides_dir=tmp_path / "overrides",
        fixed_time=FIXED,
    )
    assert summary["ok"] is True
    for name in ("b2_validation.json", "b2_merged_validation.json", "b2_report.json"):
        assert (tmp_path / "reports" / name).is_file()
    assert (tmp_path / "reports" / "b2_top30_anomalies.json").is_file()
    assert (tmp_path / "reports" / "b2_top30_review.md").is_file()
