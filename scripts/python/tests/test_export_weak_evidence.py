"""export_weak_evidence：只读 merged、跳过 ``_`` 目录、继承计入而非待标。"""

from __future__ import annotations

from pathlib import Path

import json

from tagging import export_weak_evidence as export


def _write(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def _item(
    item_id: str,
    *,
    evidence_source: str,
    confidence: float = 0.8,
    core_emotion: str = "平静",
    inherited: int | None = None,
) -> dict:
    item = {
        "id": item_id,
        "coreEmotion": core_emotion,
        "evidenceSource": evidence_source,
        "confidence": confidence,
    }
    if inherited is not None:
        item["inheritedFromGroup"] = inherited
    return item


def _batch(root: Path, name: str, groups: list[tuple[str, int, list[dict]]]) -> None:
    for pack, group_index, items in groups:
        _write(
            root / name / "merged" / f"{pack}__g{group_index}.json",
            {"pack": pack, "groupIndex": group_index, "items": items},
        )


def test_export_weak_evidence_stats_and_markdown(tmp_path: Path, capsys) -> None:
    root = tmp_path / "tasks"
    _batch(
        root,
        "batch_a",
        [
            (
                "pack_a",
                0,
                [
                    _item("pack_a|0|1$1", evidence_source="visual+ref", confidence=0.8),
                    _item("pack_a|0|2$1", evidence_source="visual+script"),
                ],
            ),
            (
                "pack_a",
                1,
                [
                    _item(
                        "pack_a|1|1$2",
                        evidence_source="visual+ref",
                        confidence=0.9,
                        inherited=0,
                    )
                ],
            ),
        ],
    )
    _write(
        root / "batch_a" / "merged" / "_discarded" / "ignored__g0.json",
        {
            "pack": "ignored_pack",
            "groupIndex": 0,
            "items": [_item("ignored_pack|0|1$1", evidence_source="visual+ref")],
        },
    )
    _write(
        root / "batch_a" / "merged" / "_stale_legacy" / "stale__g0.json",
        {
            "pack": "stale_pack",
            "groupIndex": 0,
            "items": [_item("stale_pack|0|1$1", evidence_source="visual+ref")],
        },
    )
    _batch(
        root,
        "batch_b",
        [
            (
                "pack_b",
                0,
                [_item("pack_b|0|3$1", evidence_source="visual+ref", confidence=0.7)],
            )
        ],
    )

    out = tmp_path / "weak.md"
    rc = export.main(
        [
            "--batch",
            "batch_a",
            "--batch",
            "batch_b",
            "--batch-root",
            str(root),
            "--out",
            str(out),
        ]
    )
    assert rc == 0

    text = out.read_text(encoding="utf-8")
    assert "| batch_a | 3 | 2 | 1 | 1 | 0.8000 / 0.9000 |" in text
    assert "| batch_b | 1 | 1 | 1 | 0 | 0.7000 / 0.7000 |" in text
    assert "| **合计** | 4 | 3 | 2 | 1 | - |" in text
    assert "## batch_a" in text
    assert "## batch_b" in text
    assert "`1$1`" in text
    assert "`1$2`" in text
    assert "待标" in text
    assert "继承(g0)" in text
    assert "ignored_pack" not in text
    assert "stale_pack" not in text
    assert "pack_a|0|2$1" not in text

    printed = capsys.readouterr().out
    assert "batch_a: total=3 weak=2 label=1 inherited=1" in printed
    assert "batch_b: total=1 weak=1 label=1 inherited=0" in printed
