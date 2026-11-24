"""汇总夜间 B1 试跑结果：扫描 plan、逐包校验，输出 ``data/checks`` 报告。

- 计划内的 group 结果文件齐全且通过 ``validate_face_results`` → 包标记 ``done``；
- 结果齐全但校验失败 → ``failed``；
- 仍有结果缺失 → ``pending``。
- ``--dry-run`` 只列出待跑（缺少结果的）包与 group，不写报告。

只读 plan / manifest / 结果文件；唯一写入是 ``--out`` 指定的 checks 报告。
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import math
import shutil
import sys
import tempfile

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.review import SINGLE_SIGNAL_SOURCES, is_human_protected  # noqa: E402
from tagging.validate_face_results import validate_face_results  # noqa: E402

# 历史夜间试跑计划仍留在 deprecated 目录（只读）；新计划请显式传 --plan。
DEFAULT_PLAN = Path("reference/_deprecated_tagging_work_202611/night/plan.json")
DEFAULT_OUT = Path("data/checks/night_b1_report.json")
DEFAULT_THRESHOLD = 0.78
CONFIDENCE_STEP = 0.05
CONFIDENCE_FLOOR = 0.60


class CollectError(ValueError):
    """plan 或目录结构不可用。"""


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def _now(fixed_time: str | None = None) -> str:
    if fixed_time:
        return fixed_time
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace(
        "+00:00", "Z"
    )


def _confidence_bucket(value: float) -> str:
    if value < CONFIDENCE_FLOOR:
        return f"<{CONFIDENCE_FLOOR:.2f}"
    index = int(math.floor((value - CONFIDENCE_FLOOR) / CONFIDENCE_STEP))
    low = CONFIDENCE_FLOOR + index * CONFIDENCE_STEP
    high = low + CONFIDENCE_STEP
    if high > 1.0 + 1e-9:
        return f"{low:.2f}–1.00"
    return f"{low:.2f}–{high:.2f}"


def _pack_group_indices(pack_entry: Mapping[str, Any]) -> list[int]:
    groups = pack_entry.get("groups")
    if not isinstance(groups, list):
        return []
    indices: list[int] = []
    for group in groups:
        if not isinstance(group, Mapping):
            continue
        index = group.get("groupIndex")
        if isinstance(index, int) and not isinstance(index, bool):
            indices.append(index)
    return sorted(indices)


def _result_path(
    pack_entry: Mapping[str, Any],
    group_index: int,
    group_entry: Mapping[str, Any],
    results_dir: Path,
) -> Path:
    planned = group_entry.get("resultPath")
    if isinstance(planned, str) and planned:
        return Path(planned)
    return results_dir / f"{pack_entry.get('pack')}_g{group_index}.json"


def _missing_groups(
    pack_entry: Mapping[str, Any],
    results_dir: Path,
) -> list[int]:
    missing: list[int] = []
    groups = pack_entry.get("groups")
    if not isinstance(groups, list):
        return missing
    for group in groups:
        if not isinstance(group, Mapping):
            continue
        index = group.get("groupIndex")
        if not isinstance(index, int) or isinstance(index, bool):
            continue
        if not _result_path(pack_entry, index, group, results_dir).is_file():
            missing.append(index)
    return sorted(missing)


def _validate_pack(
    pack_entry: Mapping[str, Any],
    *,
    face_dir: Path,
    results_dir: Path,
) -> tuple[str, dict[str, Any]]:
    """复制单包 manifest/结果到临时目录，走正式 validator。"""
    pack = pack_entry.get("pack")
    if not isinstance(pack, str) or not pack:
        return "failed", {"errors": ["plan 包缺少 pack"]}
    missing = _missing_groups(pack_entry, results_dir)
    if missing:
        return "pending", {"missingGroups": missing}

    manifests = sorted(face_dir.glob(f"{pack}_g*.manifest.json"))
    if not manifests:
        return "failed", {"errors": [f"face 目录缺少 manifest：{face_dir}"]}

    with tempfile.TemporaryDirectory(prefix="night-b1-") as temporary:
        base = Path(temporary)
        face_tmp = base / "face"
        results_tmp = base / "results"
        face_tmp.mkdir()
        results_tmp.mkdir()
        for path in manifests:
            shutil.copy2(path, face_tmp / path.name)
        groups = pack_entry.get("groups")
        if isinstance(groups, list):
            for group in groups:
                if not isinstance(group, Mapping):
                    continue
                index = group.get("groupIndex")
                if not isinstance(index, int) or isinstance(index, bool):
                    continue
                result = _result_path(pack_entry, index, group, results_dir)
                if result.is_file():
                    shutil.copy2(result, results_tmp / result.name)
        summary = validate_face_results(face_dir=face_tmp, results_dir=results_tmp)
    return ("done" if summary.get("ok") else "failed"), summary


def _review_reasons(item: Mapping[str, Any], *, threshold: float) -> list[str]:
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


def _collect_items(
    packs: Sequence[Mapping[str, Any]],
    *,
    results_dir: Path,
    threshold: float,
) -> tuple[dict[str, Any], list[dict[str, Any]], int]:
    bins: dict[str, int] = {}
    values: list[float] = []
    needs_review: list[dict[str, Any]] = []
    scanned = 0
    for pack_entry in packs:
        pack = pack_entry.get("pack")
        groups = pack_entry.get("groups")
        if not isinstance(pack, str) or not isinstance(groups, list):
            continue
        for group in groups:
            if not isinstance(group, Mapping):
                continue
            index = group.get("groupIndex")
            if not isinstance(index, int) or isinstance(index, bool):
                continue
            path = _result_path(pack_entry, index, group, results_dir)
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
                scanned += 1
                confidence = item.get("confidence")
                if (
                    isinstance(confidence, (int, float))
                    and not isinstance(confidence, bool)
                    and math.isfinite(float(confidence))
                ):
                    value = float(confidence)
                    values.append(value)
                    bucket = _confidence_bucket(value)
                    bins[bucket] = bins.get(bucket, 0) + 1
                if is_human_protected(item):
                    continue
                reasons = _review_reasons(item, threshold=threshold)
                if not reasons:
                    continue
                needs_review.append(
                    {
                        "pack": pack,
                        "groupIndex": index,
                        "id": item.get("id"),
                        "reasons": reasons,
                        "confidence": confidence
                        if isinstance(confidence, (int, float))
                        and not isinstance(confidence, bool)
                        else None,
                        "evidenceSource": item.get("evidenceSource"),
                    }
                )
    distribution = {
        "bins": dict(sorted(bins.items())),
        "count": len(values),
        "mean": round(sum(values) / len(values), 4) if values else None,
        "min": min(values) if values else None,
        "max": max(values) if values else None,
    }
    return distribution, needs_review, scanned


def collect_night(
    *,
    plan_path: str | Path = DEFAULT_PLAN,
    out_path: str | Path = DEFAULT_OUT,
    face_dir: str | Path | None = None,
    results_dir: str | Path | None = None,
    threshold: float = DEFAULT_THRESHOLD,
    dry_run: bool = False,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    plan_file = Path(plan_path)
    if not plan_file.is_file():
        raise CollectError(f"plan 不存在：{plan_file}")
    plan = read_json(plan_file)
    if not isinstance(plan, Mapping):
        raise CollectError(f"plan 顶层不是对象：{plan_file}")
    packs = plan.get("packs")
    if not isinstance(packs, list):
        raise CollectError(f"plan 缺少 packs：{plan_file}")

    paths = plan.get("paths") if isinstance(plan.get("paths"), Mapping) else {}
    face = Path(face_dir) if face_dir is not None else Path(
        paths.get("face") or (plan_file.parent / "face")
    )
    results = Path(results_dir) if results_dir is not None else Path(
        paths.get("results") or (plan_file.parent / "results")
    )

    statuses: list[dict[str, Any]] = []
    packs_with_status: list[Mapping[str, Any]] = []
    pending: list[dict[str, Any]] = []
    counts = {"done": 0, "pending": 0, "failed": 0}
    for pack_entry in packs:
        if not isinstance(pack_entry, Mapping):
            continue
        pack = pack_entry.get("pack")
        groups = pack_entry.get("groups")
        group_count = len(groups) if isinstance(groups, list) else 0
        label_groups = sum(
            1
            for group in groups or []
            if isinstance(group, Mapping) and group.get("labelRequired") is True
        )
        inherited_groups = sum(
            1
            for group in groups or []
            if isinstance(group, Mapping) and group.get("inheritFrom") is not None
        )
        if dry_run:
            missing = _missing_groups(pack_entry, results)
            status = "pending" if missing else "done"
            detail: dict[str, Any] = {"missingGroups": missing}
        else:
            status, detail = _validate_pack(
                pack_entry, face_dir=face, results_dir=results
            )
        counts[status] = counts.get(status, 0) + 1
        entry = {
            "pack": pack,
            "status": status,
            "groups": group_count,
            "labelGroups": label_groups,
            "inheritedGroups": inherited_groups,
            "detail": detail,
        }
        statuses.append(entry)
        packs_with_status.append(pack_entry)
        if status != "done":
            pending.append(entry)

    distribution, needs_review, scanned = _collect_items(
        [
            pack
            for pack, status in zip(packs_with_status, statuses)
            if status["status"] == "done"
        ],
        results_dir=results,
        threshold=threshold,
    )

    plan_totals = plan.get("totals") if isinstance(plan.get("totals"), Mapping) else {}
    inherited_planned = int(plan_totals.get("inheritedGroups") or 0)
    report = {
        "schemaVersion": 1,
        "generatedAt": _now(fixed_time),
        "dryRun": dry_run,
        "plan": Path(plan_path).as_posix(),
        "threshold": threshold,
        "packs": statuses,
        "totals": {
            "packs": len(statuses),
            "done": counts.get("done", 0),
            "pending": counts.get("pending", 0),
            "failed": counts.get("failed", 0),
            "labelGroups": sum(item["labelGroups"] for item in statuses),
            "inheritedGroupsPlanned": inherited_planned,
            "inheritedSavedBatches": inherited_planned,
            "inheritedGroupsDone": sum(
                item["inheritedGroups"]
                for item in statuses
                if item["status"] == "done"
            ),
            "scannedItems": scanned,
        },
        "confidence": distribution,
        "needsReview": {
            "count": len(needs_review),
            "items": needs_review,
        },
        "pendingPacks": [
            {
                "pack": item["pack"],
                "missingGroups": item["detail"].get("missingGroups", []),
            }
            for item in pending
            if item["status"] == "pending"
        ],
        "failedPacks": [
            {
                "pack": item["pack"],
                "errors": item["detail"].get("failures")
                or item["detail"].get("errors", []),
            }
            for item in pending
            if item["status"] == "failed"
        ],
    }
    if not dry_run:
        write_json(Path(out_path), report)
    return report


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="汇总夜间 B1 试跑结果并逐包校验"
    )
    parser.add_argument("--plan", default=str(DEFAULT_PLAN))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--face", default=None)
    parser.add_argument("--results", default=None)
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--dry-run", action="store_true", help="只列待跑，不写报告")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(list(argv) if argv is not None else None)
    try:
        report = collect_night(
            plan_path=args.plan,
            out_path=args.out,
            face_dir=args.face,
            results_dir=args.results,
            threshold=args.threshold,
            dry_run=args.dry_run,
            fixed_time=args.fixed_time,
        )
    except CollectError as error:
        raise SystemExit(str(error)) from error
    totals = report["totals"]
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(
            f"night collect: packs={totals['packs']} done={totals['done']} "
            f"pending={totals['pending']} failed={totals['failed']} "
            f"inheritSaved={totals['inheritedSavedBatches']} "
            f"needsReview={report['needsReview']['count']} dryRun={report['dryRun']}"
        )
        if report["dryRun"]:
            for item in report["pendingPacks"]:
                print(
                    f"  PENDING {item['pack']} missing="
                    f"{','.join(f'g{index}' for index in item['missingGroups'])}"
                )
        else:
            for item in report["failedPacks"]:
                print(f"  FAILED {item['pack']} errors={item['errors']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
