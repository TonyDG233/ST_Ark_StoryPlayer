"""扫描表情结果，生成人工复核清单 ``data/checks/needs_review.json``。

命中条件（任一即入列）：

- ``confidence < 0.78``；
- ``evidenceSource`` 为单信号（``visual`` / ``script`` / ``alias`` / ``ref``）。

``reviewStatus=verified`` 或 ``evidenceSource=human`` 的人工条目不再入列；
本脚本只读结果、只写 checks 报告，不调用 VLM。
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

import argparse
import json
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.review import (  # noqa: E402
    SINGLE_SIGNAL_SOURCES,
    is_human_protected,
    review_status,
)

DEFAULT_RESULTS_DIR = Path("reference/tagging_tasks/portrait_face/batches/results")
DEFAULT_OUT = Path("data/checks/needs_review.json")
DEFAULT_THRESHOLD = 0.78


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def _result_files(results_path: Path) -> list[Path]:
    if results_path.is_file():
        return [results_path]
    if not results_path.is_dir():
        return []
    files: list[Path] = []
    for path in results_path.rglob("*.json"):
        if "manifest" in path.name or path.name == "alias_anchors.json":
            continue
        parts = path.relative_to(results_path).parts[:-1]
        if "pose" in parts or any(part.startswith("_") for part in parts):
            continue
        files.append(path)
    return sorted(files, key=lambda item: item.as_posix())


def _item_reasons(
    item: Mapping[str, Any], *, threshold: float
) -> list[str]:
    reasons: list[str] = []
    confidence = item.get("confidence")
    if (
        isinstance(confidence, (int, float))
        and not isinstance(confidence, bool)
        and confidence < threshold
    ):
        reasons.append(f"confidence<{threshold:.2f}")
    source = item.get("evidenceSource")
    if source in SINGLE_SIGNAL_SOURCES:
        reasons.append(f"single-signal:{source}")
    return reasons


def build_needs_review(
    *,
    results_dir: str | Path = DEFAULT_RESULTS_DIR,
    out_path: str | Path = DEFAULT_OUT,
    threshold: float = DEFAULT_THRESHOLD,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    results = Path(results_dir)
    entries: list[dict[str, Any]] = []
    scanned = 0
    for path in _result_files(results):
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        if not isinstance(payload, Mapping):
            continue
        pack = payload.get("pack")
        group_index = payload.get("groupIndex")
        if (
            not isinstance(pack, str)
            or not pack
            or not isinstance(group_index, int)
            or isinstance(group_index, bool)
        ):
            continue
        items = payload.get("items")
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, Mapping):
                continue
            scanned += 1
            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id:
                continue
            if is_human_protected(item):
                continue
            reasons = _item_reasons(item, threshold=threshold)
            if not reasons:
                continue
            confidence = item.get("confidence")
            entries.append(
                {
                    "id": item_id,
                    "pack": pack,
                    "groupIndex": group_index,
                    "reasons": reasons,
                    "confidence": confidence
                    if isinstance(confidence, (int, float))
                    and not isinstance(confidence, bool)
                    else None,
                    "evidenceSource": item.get("evidenceSource"),
                    "reviewStatus": review_status(item),
                }
            )
    entries.sort(key=lambda item: (item["pack"], item["groupIndex"], item["id"]))
    deduped: dict[tuple[str, int, str], dict[str, Any]] = {}
    for entry in entries:
        key = (entry["pack"], entry["groupIndex"], entry["id"])
        existing = deduped.get(key)
        if existing is None:
            deduped[key] = entry
            continue
        for reason in entry["reasons"]:
            if reason not in existing["reasons"]:
                existing["reasons"].append(reason)
    entries = list(deduped.values())
    generated_at = fixed_time or datetime.now(timezone.utc).replace(
        microsecond=0
    ).isoformat().replace("+00:00", "Z")
    report = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "threshold": threshold,
        "singleSignalSources": sorted(SINGLE_SIGNAL_SOURCES),
        "scannedItems": scanned,
        "count": len(entries),
        "items": entries,
    }
    write_json(Path(out_path), report)
    return report


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成表情人工复核清单")
    parser.add_argument("--results", default=str(DEFAULT_RESULTS_DIR))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    report = build_needs_review(
        results_dir=args.results,
        out_path=args.out,
        threshold=args.threshold,
        fixed_time=args.fixed_time,
    )
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(
            f"needs review: scanned={report['scannedItems']} "
            f"flagged={report['count']} threshold={report['threshold']:.2f} "
            f"-> {Path(args.out).as_posix()}"
        )
        for item in report["items"]:
            print(
                f"  {item['pack']}:g{item['groupIndex']} {item['id']} "
                f"confidence={item['confidence']} "
                f"reasons={','.join(item['reasons'])}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
