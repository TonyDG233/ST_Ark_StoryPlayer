"""人工复核清单生成的合成测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import build_needs_review


def _item(
    item_id: str,
    *,
    confidence: float,
    evidence: str,
    review: str | None = None,
) -> dict:
    payload = {
        "id": item_id,
        "coreEmotion": "平静",
        "faceOccluded": False,
        "nuanceTags": ["克制无奈", "礼貌疏离"],
        "eyes": "open",
        "mouth": "closed",
        "usageContexts": ["面对沉重真相或棘手妥协时"],
        "evidenceSource": evidence,
        "confidence": confidence,
        "visualCue": "眉峰微蹙、嘴角轻抿",
    }
    if review is not None:
        payload["reviewStatus"] = review
    return payload


def _results(tmp_path: Path) -> Path:
    results = tmp_path / "results"
    results.mkdir()
    items = [
        _item("p|0|low-visual", confidence=0.74, evidence="visual"),
        _item("p|0|multi-ok", confidence=0.86, evidence="visual+script"),
        _item("p|0|single-script", confidence=0.84, evidence="script"),
        _item(
            "p|0|verified-low",
            confidence=0.74,
            evidence="visual",
            review="verified",
        ),
        _item("p|0|human", confidence=0.90, evidence="human"),
    ]
    (results / "pack_g0.json").write_text(
        json.dumps({"pack": "pack", "groupIndex": 0, "items": items}, ensure_ascii=False),
        encoding="utf-8",
    )
    return results


def test_needs_review_flags_low_confidence_and_single_signal(tmp_path: Path) -> None:
    results = _results(tmp_path)
    out = tmp_path / "checks" / "needs_review.json"
    report = build_needs_review.build_needs_review(
        results_dir=results,
        out_path=out,
        fixed_time="2026-11-24T00:00:00Z",
    )

    assert report["scannedItems"] == 5
    assert report["count"] == 2
    assert [item["id"] for item in report["items"]] == [
        "p|0|low-visual",
        "p|0|single-script",
    ]
    assert report["items"][0]["reasons"] == [
        "confidence<0.78",
        "single-signal:visual",
    ]
    assert report["items"][1]["reasons"] == ["single-signal:script"]
    assert report["generatedAt"] == "2026-11-24T00:00:00Z"
    assert json.loads(out.read_text(encoding="utf-8")) == report


def test_needs_review_cli_writes_report(tmp_path: Path) -> None:
    results = _results(tmp_path)
    out = tmp_path / "needs_review.json"
    assert (
        build_needs_review.main(
            [
                "--results",
                str(results),
                "--out",
                str(out),
                "--fixed-time",
                "2026-11-24T00:00:00Z",
            ]
        )
        == 0
    )
    report = json.loads(out.read_text(encoding="utf-8"))
    assert report["count"] == 2


def test_needs_review_skips_discarded_and_dedupes(tmp_path: Path) -> None:
    results = _results(tmp_path)
    discarded = results / "_discarded"
    discarded.mkdir()
    (discarded / "pack_g0.json").write_text(
        json.dumps(
            {
                "pack": "pack",
                "groupIndex": 0,
                "items": [_item("p|0|low-visual", confidence=0.74, evidence="visual")],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    out = tmp_path / "checks" / "needs_review.json"
    report = build_needs_review.build_needs_review(
        results_dir=results,
        out_path=out,
        fixed_time="2026-11-24T00:00:00Z",
    )

    assert report["scannedItems"] == 5
    assert report["count"] == 2
    assert [item["id"] for item in report["items"]] == [
        "p|0|low-visual",
        "p|0|single-script",
    ]

