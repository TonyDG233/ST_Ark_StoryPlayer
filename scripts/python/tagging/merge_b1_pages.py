"""合并 B1 分页结果为整组文件，并生成 B1 报告。

- 先按页校验（``validate_face_pages``），必须全部 PASS 才合并；
- 每包每组写 ``merged/{pack}__g{group}.json``：``{pack, groupIndex, items}``；
- 条目按 ``diffIndex``（缺失时按 id 自然序）排序；
- 整组校验：条数 == ``fullGroupDiffCount``，无缺失/重复，``base`` 不出现；
- 产出 ``reports/b1_pages.json``、``reports/b1_report.json`` 与
  ``data/checks/needs_review.json``（``confidence < 0.78`` 或单信号，如实统计）。

只读任务包与结果，不调用 VLM。
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import re
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.build_needs_review import (  # noqa: E402
    DEFAULT_THRESHOLD,
    build_needs_review,
)
from tagging.validate_face_pages import (  # noqa: E402
    DEFAULT_BATCH_DIR,
    build_pages_report,
    discover_page_manifests,
    read_json,
    result_file_name,
    validate_face_pages,
    write_json,
)

DEFAULT_MERGED_DIR = Path("reference/tagging_tasks/portrait_face/b1_verify_3packs/merged")
DEFAULT_REPORTS_DIR = Path("reference/tagging_tasks/portrait_face/b1_verify_3packs/reports")
DEFAULT_CHECK_OUT = Path("data/checks/needs_review.json")


class MergeError(ValueError):
    """无法继续合并的输入错误。"""


def _natural_key(value: str) -> tuple[Any, ...]:
    return tuple(
        int(part) if part.isdigit() else part for part in re.split(r"(\d+)", value)
    )


def _group_pages(
    manifests: Sequence[tuple[Path, dict[str, Any]]],
) -> dict[tuple[str, int], list[dict[str, Any]]]:
    groups: dict[tuple[str, int], list[dict[str, Any]]] = {}
    for _path, manifest in manifests:
        pack = manifest.get("pack")
        group_index = manifest.get("groupIndex")
        if not isinstance(pack, str) or not isinstance(group_index, int):
            raise MergeError("page manifest 缺少合法 pack/groupIndex")
        groups.setdefault((pack, group_index), []).append(manifest)
    for pages in groups.values():
        pages.sort(key=lambda item: int(item["page"]))
    return groups


def _diff_index_map(pages: Sequence[Mapping[str, Any]]) -> dict[str, int]:
    mapping: dict[str, int] = {}
    for page in pages:
        for diff in page.get("diffs", []):
            if isinstance(diff, Mapping) and isinstance(diff.get("id"), str):
                index = diff.get("diffIndex")
                if isinstance(index, int) and not isinstance(index, bool):
                    mapping[diff["id"]] = index
    return mapping


def _collect_items(
    *,
    pages: Sequence[Mapping[str, Any]],
    results_dir: Path,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for page in pages:
        payload = read_json(results_dir / result_file_name(page))
        page_items = payload.get("items")
        if not isinstance(page_items, list):
            raise MergeError(f"{result_file_name(page)}: items 必须是数组")
        for item in page_items:
            if not isinstance(item, Mapping):
                raise MergeError(f"{result_file_name(page)}: item 必须是对象")
            items.append(dict(item))
    return items


def _validate_group(
    *,
    pack: str,
    group_index: int,
    pages: Sequence[Mapping[str, Any]],
    items: Sequence[Mapping[str, Any]],
) -> list[str]:
    errors: list[str] = []
    full_count = pages[0].get("fullGroupDiffCount")
    spectrum = pages[0].get("spectrum") if isinstance(pages[0].get("spectrum"), Mapping) else {}
    all_ids = spectrum.get("allDiffIds") if isinstance(spectrum, Mapping) else None
    base = pages[0].get("base") if isinstance(pages[0].get("base"), Mapping) else {}
    base_id = base.get("id")
    if not isinstance(full_count, int) or isinstance(full_count, bool):
        errors.append("fullGroupDiffCount 非法")
        full_count = 0
    if not isinstance(all_ids, list):
        errors.append("spectrum.allDiffIds 缺失")
        all_ids = []

    ids = [item.get("id") for item in items]
    for item_id in ids:
        if not isinstance(item_id, str) or not item_id:
            errors.append("item 缺少 id")
    if len(ids) != len(set(ids)):
        errors.append("items id 重复")
    if isinstance(base_id, str) and base_id in ids:
        errors.append(f"base 不得出现在结果中：{base_id}")
    if not isinstance(base_id, str) or not base_id:
        errors.append("manifest base 缺少 id")

    expected = set(all_ids)
    actual = {item_id for item_id in ids if isinstance(item_id, str)}
    for item_id in sorted(expected - actual):
        errors.append(f"缺少 id：{item_id}")
    for item_id in sorted(actual - expected):
        errors.append(f"多出 id：{item_id}")
    if len(items) != full_count:
        errors.append(f"条数不符：{len(items)} != fullGroupDiffCount {full_count}")
    if len(items) != len(expected):
        errors.append(f"去重后条数不符：{len(items)} != allDiffIds {len(expected)}")
    return errors


def _mean(values: Sequence[float]) -> float:
    return round(sum(values) / len(values), 4) if values else 0.0


def _distribution(values: Sequence[Any]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for value in values:
        key = value if isinstance(value, str) else "null"
        counts[key] = counts.get(key, 0) + 1
    return dict(sorted(counts.items()))


def merge_b1_pages(
    *,
    batch_dir: str | Path = DEFAULT_BATCH_DIR,
    merged_dir: str | Path = DEFAULT_MERGED_DIR,
    reports_dir: str | Path = DEFAULT_REPORTS_DIR,
    check_out: str | Path = DEFAULT_CHECK_OUT,
    results_dir: str | Path | None = None,
    threshold: float = DEFAULT_THRESHOLD,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    base = Path(batch_dir)
    results = Path(results_dir) if results_dir is not None else base / "results"
    merged_out = Path(merged_dir)
    reports_out = Path(reports_dir)
    generated_at = fixed_time or datetime.now(timezone.utc).replace(
        microsecond=0
    ).isoformat().replace("+00:00", "Z")

    page_summary = validate_face_pages(batch_dir=base, results_dir=results)
    write_json(
        reports_out / "b1_pages.json",
        build_pages_report(page_summary, fixed_time=generated_at),
    )
    if not page_summary["ok"]:
        return {
            "ok": False,
            "generatedAt": generated_at,
            "pages": page_summary,
            "groups": [],
            "failures": page_summary["failures"],
        }

    manifests = discover_page_manifests(base)
    groups = _group_pages(manifests)
    merged_out.mkdir(parents=True, exist_ok=True)

    failures: list[dict[str, Any]] = []
    group_reports: list[dict[str, Any]] = []
    merged_items: list[dict[str, Any]] = []
    for (pack, group_index), pages in sorted(groups.items()):
        items = _collect_items(pages=pages, results_dir=results)
        diff_index = _diff_index_map(pages)
        items.sort(
            key=lambda item: (
                diff_index.get(item.get("id", ""), 1 << 30),
                _natural_key(str(item.get("id", ""))),
            )
        )
        errors = _validate_group(
            pack=pack, group_index=group_index, pages=pages, items=items
        )
        group_id = f"{pack}|g{group_index}"
        payload = {"pack": pack, "groupIndex": group_index, "items": items}
        write_json(merged_out / f"{pack}__g{group_index}.json", payload)
        if errors:
            failures.append({"group": group_id, "errors": errors})

        confidences = [
            float(item["confidence"])
            for item in items
            if isinstance(item.get("confidence"), (int, float))
            and not isinstance(item.get("confidence"), bool)
        ]
        group_reports.append(
            {
                "pack": pack,
                "groupIndex": group_index,
                "mergedFile": f"merged/{pack}__g{group_index}.json",
                "count": len(items),
                "fullGroupDiffCount": pages[0].get("fullGroupDiffCount"),
                "meanConfidence": _mean(confidences),
                "minConfidence": min(confidences) if confidences else None,
                "maxConfidence": max(confidences) if confidences else None,
                "emotionDistribution": _distribution(
                    [item.get("coreEmotion") for item in items]
                ),
                "evidenceDistribution": _distribution(
                    [item.get("evidenceSource") for item in items]
                ),
                "status": "PASS" if not errors else "FAIL",
            }
        )
        for item in items:
            merged_items.append(
                {
                    "id": item.get("id"),
                    "pack": pack,
                    "groupIndex": group_index,
                    "coreEmotion": item.get("coreEmotion"),
                    "nuanceTags": item.get("nuanceTags"),
                    "evidenceSource": item.get("evidenceSource"),
                    "confidence": item.get("confidence"),
                }
            )

    needs = build_needs_review(
        results_dir=merged_out,
        out_path=check_out,
        threshold=threshold,
        fixed_time=generated_at,
    )

    all_confidences = [
        float(item["confidence"])
        for item in merged_items
        if isinstance(item.get("confidence"), (int, float))
        and not isinstance(item.get("confidence"), bool)
    ]
    report = {
        "schemaVersion": 1,
        "batchId": page_summary.get("batchId"),
        "generatedAt": generated_at,
        "source": "reference/tagging_tasks/portrait_face/b1_verify_3packs/merged",
        "pages": {
            "pageCount": page_summary["pageCount"],
            "passCount": page_summary["passCount"],
            "failCount": page_summary["failCount"],
        },
        "groups": group_reports,
        "totals": {
            "items": len(merged_items),
            "meanConfidence": _mean(all_confidences),
            "minConfidence": min(all_confidences) if all_confidences else None,
            "maxConfidence": max(all_confidences) if all_confidences else None,
            "emotionDistribution": _distribution(
                [item.get("coreEmotion") for item in merged_items]
            ),
            "evidenceDistribution": _distribution(
                [item.get("evidenceSource") for item in merged_items]
            ),
        },
        "needsReview": {
            "threshold": threshold,
            "count": needs["count"],
            "items": needs["items"],
        },
        "items": merged_items,
    }

    ok = not failures and needs["scannedItems"] == len(merged_items)
    if not ok and not failures:
        failures.append(
            {
                "group": None,
                "errors": [
                    f"needs_review 扫描条数不符：{needs['scannedItems']} != {len(merged_items)}"
                ],
            }
        )
    report["ok"] = ok
    report["failures"] = failures
    write_json(reports_out / "b1_report.json", report)
    return {
        "ok": ok,
        "generatedAt": generated_at,
        "pages": page_summary,
        "groups": group_reports,
        "totals": report["totals"],
        "needsReview": report["needsReview"],
        "failures": failures,
        "report": report,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="合并 B1 分页结果并生成报告")
    parser.add_argument("--batch", default=str(DEFAULT_BATCH_DIR))
    parser.add_argument("--merged", default=str(DEFAULT_MERGED_DIR))
    parser.add_argument("--reports", default=str(DEFAULT_REPORTS_DIR))
    parser.add_argument("--check-out", default=str(DEFAULT_CHECK_OUT))
    parser.add_argument("--results", default=None)
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    summary = merge_b1_pages(
        batch_dir=args.batch,
        merged_dir=args.merged,
        reports_dir=args.reports,
        check_out=args.check_out,
        results_dir=args.results,
        threshold=args.threshold,
        fixed_time=args.fixed_time,
    )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        pages = summary["pages"]
        print(
            f"B1 merge: pages={pages['pageCount']} pass={pages['passCount']} "
            f"fail={pages['failCount']} ok={summary['ok']}"
        )
        for group in summary["groups"]:
            print(
                f"  {group['status']} {group['pack']}|g{group['groupIndex']} "
                f"items={group['count']} mean={group['meanConfidence']}"
            )
        for failure in summary["failures"]:
            label = (
                failure.get("group")
                or failure.get("pageKey")
                or failure.get("file")
                or "-"
            )
            print(f"  FAIL {label}")
            for message in failure["errors"]:
                print(f"       - {message}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
