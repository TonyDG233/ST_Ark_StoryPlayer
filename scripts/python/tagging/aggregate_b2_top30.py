"""B2 聚合兼容薄包装：实现已迁移到通用 ``aggregate_face_batch``。

保留原有 ``aggregate`` 参数、``reports/b2_*.json`` 文件名与
``data/checks/needs_review_b2.json``；同时按通用规范额外产出
``reports/b2_top30_anomalies.json`` 与 ``reports/b2_top30_review.md``。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Sequence

import argparse
import json
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging import aggregate_face_batch as generic  # noqa: E402
from tagging.build_needs_review import DEFAULT_THRESHOLD  # noqa: E402

BATCH_NAME = "b2_top30"
DEFAULT_BATCH_DIR = Path("reference/tagging_tasks/portrait_face/b2_top30")
DEFAULT_MERGED_DIR = DEFAULT_BATCH_DIR / "merged"
DEFAULT_REPORTS_DIR = DEFAULT_BATCH_DIR / "reports"
DEFAULT_OVERRIDES_DIR = Path("data/overrides")
DEFAULT_CHECK_OUT = Path("data/checks/needs_review_b2.json")
REPORT_PREFIX = "b2"
ARTIFACT_PREFIX = BATCH_NAME
ANNOTATION_FIELDS = generic.ANNOTATION_FIELDS

AggregateError = generic.AggregateError
read_json = generic.read_json
collect_image_issues = generic.collect_image_issues


def aggregate(
    *,
    batch_dir: str | Path = DEFAULT_BATCH_DIR,
    merged_dir: str | Path = DEFAULT_MERGED_DIR,
    reports_dir: str | Path = DEFAULT_REPORTS_DIR,
    check_out: str | Path = DEFAULT_CHECK_OUT,
    overrides_dir: str | Path = DEFAULT_OVERRIDES_DIR,
    threshold: float = DEFAULT_THRESHOLD,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    return generic.aggregate(
        batch_name=BATCH_NAME,
        batch_dir=batch_dir,
        merged_dir=merged_dir,
        reports_dir=reports_dir,
        check_out=check_out,
        overrides_dir=overrides_dir,
        threshold=threshold,
        fixed_time=fixed_time,
        report_prefix=REPORT_PREFIX,
        artifact_prefix=ARTIFACT_PREFIX,
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="聚合 B2 分页结果并生成报告（兼容入口）")
    parser.add_argument("--batch", default=str(DEFAULT_BATCH_DIR))
    parser.add_argument("--merged", default=None)
    parser.add_argument("--reports", default=None)
    parser.add_argument("--check-out", default=str(DEFAULT_CHECK_OUT))
    parser.add_argument("--overrides", default=str(DEFAULT_OVERRIDES_DIR))
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    batch = Path(args.batch)
    summary = aggregate(
        batch_dir=batch,
        merged_dir=Path(args.merged) if args.merged else batch / "merged",
        reports_dir=Path(args.reports) if args.reports else batch / "reports",
        check_out=args.check_out,
        overrides_dir=args.overrides,
        threshold=args.threshold,
        fixed_time=args.fixed_time,
    )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        pages = summary.get("pages", {})
        totals = summary.get("totals", {})
        print(
            f"B2 aggregate: pages={pages.get('pageCount')} "
            f"pass={pages.get('passCount')} fail={pages.get('failCount')} "
            f"groups={len(summary.get('groups', []))} "
            f"items={totals.get('items')} mean={totals.get('meanConfidence')} "
            f"ok={summary.get('ok')}"
        )
        for group in summary.get("groups", []):
            if group["status"] != "PASS":
                print(f"  FAIL {group['pack']}|g{group['groupIndex']}")
                for message in group["errors"]:
                    print(f"       - {message}")
        for message in summary.get("failures", []):
            print(f"  FAIL {message}")
        print(
            f"  needs_review={summary.get('needsReview', {}).get('count')} "
            f"-> {Path(args.check_out).as_posix()}"
        )
    return 0 if summary.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
