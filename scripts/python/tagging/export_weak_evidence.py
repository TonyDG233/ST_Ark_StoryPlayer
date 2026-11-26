"""导出既有批次的 ``visual+ref`` 弱证据清单。

只读 ``<batch>/merged/*.json``，把 ``evidenceSource`` 恰为 ``visual+ref``
（无 script、无 alias）的条目单列成 Markdown，不修改任何既有批次报告。

- 跳过所有以 ``_`` 开头的目录段（``_discarded/``、``_stale_legacy/`` 等）；
- 继承判定用 ``inheritedFromGroup is not None``（``0`` 也算继承）；
- 输出总览表 + 每批完整明细，退出码固定 0，仅写 ``--out`` 一个文件。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json

BATCH_ROOT = Path("reference/tagging_tasks/portrait_face")
DEFAULT_BATCHES = ("b1_verify_3packs", "b2_top30", "b3_s1")
DEFAULT_OUT = BATCH_ROOT / "reports" / "weak_evidence_existing.md"
WEAK_SOURCE = "visual+ref"


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _confidence(item: Mapping[str, Any]) -> float | None:
    value = item.get("confidence")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _iter_merged(batch_dir: Path) -> list[Path]:
    merged = batch_dir / "merged"
    if not merged.is_dir():
        return []
    paths: list[Path] = []
    for path in sorted(merged.rglob("*.json")):
        if not path.is_file():
            continue
        relative = path.relative_to(merged)
        if any(part.startswith("_") for part in relative.parts[:-1]):
            continue
        paths.append(path)
    return paths


def _sprite_from_id(item_id: str) -> str:
    return item_id.split("|")[-1]


def collect_batch(batch_dir: Path) -> dict[str, Any]:
    """汇总单批：总条数、弱证据条数与明细。"""
    rows: list[dict[str, Any]] = []
    total = 0
    for path in _iter_merged(batch_dir):
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        if not isinstance(payload, Mapping):
            continue
        items = payload.get("items")
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, Mapping):
                continue
            total += 1
            if str(item.get("evidenceSource")) != WEAK_SOURCE:
                continue
            item_id = str(item.get("id"))
            inherited_from = item.get("inheritedFromGroup")
            rows.append(
                {
                    "pack": str(payload.get("pack")),
                    "groupIndex": int(payload.get("groupIndex") or 0),
                    "id": item_id,
                    "sprite": _sprite_from_id(item_id),
                    "coreEmotion": item.get("coreEmotion"),
                    "confidence": _confidence(item),
                    "inheritedFromGroup": (
                        inherited_from if inherited_from is not None else None
                    ),
                }
            )
    rows.sort(key=lambda row: (row["pack"], row["groupIndex"], row["id"]))
    values = [row["confidence"] for row in rows if row["confidence"] is not None]
    return {
        "batch": batch_dir.name,
        "total": total,
        "count": len(rows),
        "labelCount": sum(1 for row in rows if row["inheritedFromGroup"] is None),
        "inheritedCount": sum(
            1 for row in rows if row["inheritedFromGroup"] is not None
        ),
        "minConfidence": min(values) if values else None,
        "maxConfidence": max(values) if values else None,
        "items": rows,
    }


def _fmt(value: float | None) -> str:
    return "-" if value is None else f"{value:.4f}"


def render_markdown(batches: Sequence[Mapping[str, Any]], batch_root: str) -> str:
    lines = [
        "# 既有批次 visual+ref 弱证据清单",
        "",
        "- 口径：`evidenceSource` 恰为 `visual+ref`（无 script、无 alias），"
        "与 `needs_review` 语义无关。",
        f"- 批次根：`{batch_root}`",
        "",
        "## 总览",
        "",
        "| 批次 | 总条数 | visual+ref 总数 | 待标 | 继承 | 均值 min/max |",
        "| --- | ---: | ---: | ---: | ---: | --- |",
    ]
    for batch in batches:
        lines.append(
            f"| {batch['batch']} | {batch['total']} | {batch['count']} | "
            f"{batch['labelCount']} | {batch['inheritedCount']} | "
            f"{_fmt(batch['minConfidence'])} / {_fmt(batch['maxConfidence'])} |"
        )
    totals = {
        "total": sum(batch["total"] for batch in batches),
        "count": sum(batch["count"] for batch in batches),
        "labelCount": sum(batch["labelCount"] for batch in batches),
        "inheritedCount": sum(batch["inheritedCount"] for batch in batches),
    }
    lines.append(
        f"| **合计** | {totals['total']} | {totals['count']} | "
        f"{totals['labelCount']} | {totals['inheritedCount']} | - |"
    )
    for batch in batches:
        lines.extend(["", f"## {batch['batch']}", ""])
        if not batch["items"]:
            lines.append("无（0 条）。")
            continue
        lines.extend(
            [
                "| 包 | 组 | sprite | 主情绪 | 置信度 | 来源 |",
                "| --- | ---: | --- | --- | ---: | --- |",
            ]
        )
        for row in batch["items"]:
            confidence = "-" if row["confidence"] is None else f"{row['confidence']:.4f}"
            emotion = row["coreEmotion"] if row["coreEmotion"] is not None else "null"
            source = (
                "待标"
                if row["inheritedFromGroup"] is None
                else f"继承(g{row['inheritedFromGroup']})"
            )
            lines.append(
                f"| {row['pack']} | {row['groupIndex']} | `{row['sprite']}` | "
                f"{emotion} | {confidence} | {source} |"
            )
    return "\n".join(lines) + "\n"


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="导出既有批次的 visual+ref 弱证据清单")
    parser.add_argument("--batch", action="append", default=None)
    parser.add_argument("--batch-root", default=str(BATCH_ROOT))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    batch_root = Path(args.batch_root)
    batch_names = args.batch if args.batch else list(DEFAULT_BATCHES)
    batches = [collect_batch(batch_root / name) for name in batch_names]
    output = Path(args.out)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        render_markdown(batches, batch_root.as_posix()),
        encoding="utf-8",
        newline="\n",
    )
    for batch in batches:
        print(
            f"{batch['batch']}: total={batch['total']} weak={batch['count']} "
            f"label={batch['labelCount']} inherited={batch['inheritedCount']}"
        )
    print(f"合计 weak={sum(batch['count'] for batch in batches)} -> {output.as_posix()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
