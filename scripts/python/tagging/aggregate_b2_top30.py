"""聚合 B2 分页结果：整组合并、结构继承、整组校验与报告。

流程（全部只读任务包、不调用 VLM）：

1. 先跑 ``validate_face_pages``，任何一页 FAIL 都不进入合并；
2. 30 个待标组按 ``merged/{pack}__g{group}.json`` 合并，条目按 ``diffIndex`` 排序；
3. 8 个结构对齐继承组用 ``apply_group_inheritance`` 从 group 0 复制表情字段，
   写 ``inheritedFromGroup: 0``，保留目标 ``groupIndex``；四维状态不继承；
4. 整组校验：条数 == ``fullGroupDiffCount``、id 集合 == ``allDiffIds``、
   base 不出现、无重复；30 包 / 38 组全部 PASS、总 398 条；
5. 产出 ``reports/b2_merged_validation.json``、``reports/b2_report.json`` 与
   ``data/checks/needs_review_b2.json``（不覆盖 B1 清单）。
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import sys
import tempfile

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.apply_group_inheritance import apply_inheritance  # noqa: E402
from tagging.build_needs_review import (  # noqa: E402
    DEFAULT_THRESHOLD,
    build_needs_review,
)
from tagging.face_batches import EMOTIONS  # noqa: E402
from tagging.validate_face_pages import (  # noqa: E402
    build_pages_report,
    discover_page_manifests,
    result_file_name,
    validate_face_pages,
    write_json,
)

DEFAULT_BATCH_DIR = Path("reference/tagging_tasks/portrait_face/b2_top30")
DEFAULT_MERGED_DIR = DEFAULT_BATCH_DIR / "merged"
DEFAULT_REPORTS_DIR = DEFAULT_BATCH_DIR / "reports"
DEFAULT_OVERRIDES_DIR = Path("data/overrides")
DEFAULT_CHECK_OUT = Path("data/checks/needs_review_b2.json")
ANNOTATION_FIELDS = (
    "coreEmotion",
    "faceOccluded",
    "nuanceTags",
    "eyes",
    "mouth",
    "usageContexts",
    "evidenceSource",
    "confidence",
    "visualCue",
)


class AggregateError(ValueError):
    """无法继续的批次/结果错误。"""


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _mean(values: Sequence[float]) -> float:
    return round(sum(values) / len(values), 4) if values else 0.0


def _confidence(item: Mapping[str, Any]) -> float | None:
    value = item.get("confidence")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _page_inventory(
    base: Path,
    manifests: Sequence[tuple[Path, Mapping[str, Any]]],
    results_dir: Path,
) -> dict[str, Any]:
    page_keys = [str(manifest.get("pageKey")) for _path, manifest in manifests]
    expected = {result_file_name(manifest) for _path, manifest in manifests}
    actual = (
        {path.name for path in results_dir.glob("*.json")}
        if results_dir.is_dir()
        else set()
    )
    duplicates = sorted(key for key, count in Counter(page_keys).items() if count > 1)
    return {
        "pageManifests": len(manifests),
        "resultFiles": len(actual),
        "duplicatePageKeys": duplicates,
        "duplicateResultFiles": [],
        "missingResultFiles": sorted(expected - actual),
        "extraResultFiles": sorted(actual - expected),
    }


def _group_pages(
    manifests: Sequence[tuple[Path, Mapping[str, Any]]],
) -> dict[tuple[str, int], list[Mapping[str, Any]]]:
    groups: dict[tuple[str, int], list[Mapping[str, Any]]] = {}
    for _path, manifest in manifests:
        pack = manifest.get("pack")
        group_index = manifest.get("groupIndex")
        if not isinstance(pack, str) or not isinstance(group_index, int):
            raise AggregateError("page manifest 缺少合法 pack/groupIndex")
        groups.setdefault((pack, group_index), []).append(manifest)
    for pages in groups.values():
        pages.sort(key=lambda item: int(item["page"]))
    return groups


def _diff_index_map(
    pages: Sequence[Mapping[str, Any]],
    group_manifest: Mapping[str, Any] | None,
) -> dict[str, int]:
    mapping: dict[str, int] = {}
    diffs = group_manifest.get("allDiffs") if group_manifest else None
    if isinstance(diffs, list):
        for diff in diffs:
            if (
                isinstance(diff, Mapping)
                and isinstance(diff.get("id"), str)
                and isinstance(diff.get("diffIndex"), int)
                and not isinstance(diff.get("diffIndex"), bool)
            ):
                mapping[diff["id"]] = diff["diffIndex"]
    for page in pages:
        for diff in page.get("diffs", []):
            if isinstance(diff, Mapping) and isinstance(diff.get("id"), str):
                index = diff.get("diffIndex")
                if (
                    isinstance(index, int)
                    and not isinstance(index, bool)
                    and diff["id"] not in mapping
                ):
                    mapping[diff["id"]] = index
    return mapping


def _sort_items(
    items: Sequence[Mapping[str, Any]], diff_index: Mapping[str, int]
) -> list[dict[str, Any]]:
    return sorted(
        (dict(item) for item in items),
        key=lambda item: (
            diff_index.get(str(item.get("id")), 1 << 30),
            str(item.get("id")),
        ),
    )


def _group_expected(
    *,
    pack: str,
    group_index: int,
    group_manifest: Mapping[str, Any] | None,
    pages: Sequence[Mapping[str, Any]],
) -> tuple[int | None, list[str], str | None]:
    if group_manifest is not None:
        full_count = group_manifest.get("fullGroupDiffCount")
        all_ids = group_manifest.get("allDiffIds")
        base = group_manifest.get("base")
    else:
        full_count = pages[0].get("fullGroupDiffCount") if pages else None
        spectrum = pages[0].get("spectrum") if pages else None
        all_ids = (
            spectrum.get("allDiffIds") if isinstance(spectrum, Mapping) else None
        )
        base = pages[0].get("base") if pages else None
    base_id = base.get("id") if isinstance(base, Mapping) else None
    ids = [item_id for item_id in all_ids or [] if isinstance(item_id, str)]
    full = (
        full_count
        if isinstance(full_count, int) and not isinstance(full_count, bool)
        else None
    )
    return full, ids, base_id if isinstance(base_id, str) else None


def _validate_merged(
    *,
    pack: str,
    group_index: int,
    items: Sequence[Mapping[str, Any]],
    full_count: int | None,
    expected_ids: Sequence[str],
    base_id: str | None,
    inherited_from: int | None,
) -> list[str]:
    errors: list[str] = []
    ids = [item.get("id") for item in items]
    for item_id in ids:
        if not isinstance(item_id, str) or not item_id:
            errors.append("item 缺少 id")
    if len(ids) != len(set(ids)):
        errors.append("items id 重复")
    if base_id is not None and base_id in ids:
        errors.append(f"base 不得出现在结果中：{base_id}")
    expected = set(expected_ids)
    actual = {item_id for item_id in ids if isinstance(item_id, str)}
    for item_id in sorted(expected - actual):
        errors.append(f"缺少 id：{item_id}")
    for item_id in sorted(actual - expected):
        errors.append(f"多出 id：{item_id}")
    if full_count is None:
        errors.append("fullGroupDiffCount 非法")
    elif len(items) != full_count:
        errors.append(f"条数不符：{len(items)} != fullGroupDiffCount {full_count}")
    if len(items) != len(expected):
        errors.append(f"条数不符：{len(items)} != allDiffIds {len(expected)}")
    for item in items:
        if inherited_from is not None:
            if item.get("inheritedFromGroup") != inherited_from:
                errors.append(
                    f"{item.get('id')}: inheritedFromGroup 应为 {inherited_from}"
                )
        elif "inheritedFromGroup" in item:
            errors.append(f"{item.get('id')}: 待标组不得含 inheritedFromGroup")
        for field in ANNOTATION_FIELDS:
            if field not in item:
                errors.append(f"{item.get('id')}: 缺少字段 {field}")
    return errors


def _inherit_groups(
    *,
    merged_dir: Path,
    merged_groups: Mapping[tuple[str, int], Mapping[str, Any]],
    group_manifests: Mapping[tuple[str, int], Mapping[str, Any]],
    inherited: Mapping[tuple[str, int], int],
    overrides_dir: Path,
) -> tuple[dict[tuple[str, int], dict[str, Any]], list[str]]:
    if not inherited:
        return {}, []
    errors: list[str] = []
    packs = {pack for pack, _group in inherited}
    with tempfile.TemporaryDirectory(prefix="b2-inherit-") as tmp:
        tmp_root = Path(tmp)
        face_dir = tmp_root / "face"
        results_dir = tmp_root / "results"
        out_dir = tmp_root / "out"
        face_dir.mkdir()
        results_dir.mkdir()
        for pack in sorted(packs):
            g0 = merged_groups.get((pack, 0))
            if g0 is None:
                raise AggregateError(f"缺少 group 0 合并结果：{pack}")
            write_json(results_dir / f"{pack}_g0.json", g0)
            for (group_pack, group_index), group_manifest in group_manifests.items():
                if group_pack != pack:
                    continue
                if group_index != 0 and (group_pack, group_index) not in inherited:
                    continue
                diffs = group_manifest.get("allDiffs")
                items = [
                    {"id": diff.get("id"), "sprite": diff.get("sprite")}
                    for diff in diffs or []
                    if isinstance(diff, Mapping)
                ]
                write_json(
                    face_dir / f"{pack}_g{group_index}.manifest.json",
                    {"pack": pack, "groupIndex": group_index, "items": items},
                )
        summary = apply_inheritance(
            face_dir=face_dir,
            results_dir=results_dir,
            out_dir=out_dir,
            overrides_dir=overrides_dir,
        )
        applied = {(item["pack"], item["groupIndex"]) for item in summary["applied"]}
        expected = set(inherited)
        for key in sorted(expected - applied):
            errors.append(f"继承未应用：{key[0]} g{key[1]}")
        for key in sorted(applied - expected):
            errors.append(f"意外继承：{key[0]} g{key[1]}")
        for item in summary["mismatched"]:
            errors.append(f"结构不对齐：{item['pack']} g{item['groupIndex']}")
        for item in summary["skipped"]:
            errors.append(f"继承跳过：{item['pack']} g{item['groupIndex']} {item['reason']}")
        errors.extend(summary["errors"])
        payloads: dict[tuple[str, int], dict[str, Any]] = {}
        for pack, group_index in sorted(applied & expected):
            source = out_dir / f"{pack}_g{group_index}.json"
            if not source.is_file():
                errors.append(f"继承输出缺失：{source.as_posix()}")
                continue
            payload = read_json(source)
            if not isinstance(payload, Mapping):
                errors.append(f"继承输出不是对象：{source.as_posix()}")
                continue
            payloads[(pack, group_index)] = dict(payload)
    return payloads, errors


def _distribution(values: Sequence[Any]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for value in values:
        key = value if isinstance(value, str) else "null"
        counts[key] = counts.get(key, 0) + 1
    return dict(sorted(counts.items()))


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
    base = Path(batch_dir)
    merged_out = Path(merged_dir)
    reports_out = Path(reports_dir)
    generated_at = fixed_time or datetime.now(timezone.utc).replace(
        microsecond=0
    ).isoformat().replace("+00:00", "Z")

    batch_manifest = read_json(base / "batch_manifest.json")
    if not isinstance(batch_manifest, Mapping):
        raise AggregateError("batch_manifest.json 顶层不是对象")
    group_manifests: dict[tuple[str, int], Mapping[str, Any]] = {}
    inherited: dict[tuple[str, int], int] = {}
    for pack_payload in batch_manifest.get("packs", []):
        if not isinstance(pack_payload, Mapping):
            continue
        pack = pack_payload.get("pack")
        if not isinstance(pack, str):
            continue
        for group in pack_payload.get("groups", []):
            if not isinstance(group, Mapping):
                continue
            group_index = group.get("groupIndex")
            if not isinstance(group_index, int):
                continue
            group_manifests[(pack, group_index)] = group
            inherit_from = group.get("inheritFrom")
            if isinstance(inherit_from, int) and not isinstance(inherit_from, bool):
                inherited[(pack, group_index)] = inherit_from

    manifests = discover_page_manifests(base)
    results_dir = base / "results"
    page_summary = validate_face_pages(batch_dir=base, results_dir=results_dir)
    page_report = build_pages_report(page_summary, fixed_time=generated_at)
    page_report["inventory"] = _page_inventory(base, manifests, results_dir)
    write_json(reports_out / "b2_validation.json", page_report)
    if not page_summary["ok"]:
        failure = {
            "schemaVersion": 1,
            "batchId": page_summary.get("batchId"),
            "generatedAt": generated_at,
            "ok": False,
            "pages": page_report,
            "groups": [],
            "failures": page_summary["failures"],
        }
        write_json(reports_out / "b2_merged_validation.json", failure)
        return failure

    grouped_pages = _group_pages(manifests)
    merged_out.mkdir(parents=True, exist_ok=True)
    failures: list[dict[str, Any]] = []
    group_reports: list[dict[str, Any]] = []
    merged_groups: dict[tuple[str, int], dict[str, Any]] = {}
    for key in sorted(grouped_pages):
        pack, group_index = key
        pages = grouped_pages[key]
        group_manifest = group_manifests.get(key)
        items: list[dict[str, Any]] = []
        for page in pages:
            payload = read_json(results_dir / result_file_name(page))
            page_items = payload.get("items") if isinstance(payload, Mapping) else None
            if not isinstance(page_items, list):
                raise AggregateError(f"{result_file_name(page)}: items 必须是数组")
            items.extend(item for item in page_items if isinstance(item, Mapping))
        diff_index = _diff_index_map(pages, group_manifest)
        items = _sort_items(items, diff_index)
        full_count, expected_ids, base_id = _group_expected(
            pack=pack,
            group_index=group_index,
            group_manifest=group_manifest,
            pages=pages,
        )
        errors = _validate_merged(
            pack=pack,
            group_index=group_index,
            items=items,
            full_count=full_count,
            expected_ids=expected_ids,
            base_id=base_id,
            inherited_from=None,
        )
        payload = {"pack": pack, "groupIndex": group_index, "items": items}
        write_json(merged_out / f"{pack}__g{group_index}.json", payload)
        merged_groups[key] = payload
        if errors:
            failures.append({"group": f"{pack}|g{group_index}", "errors": errors})
        group_reports.append(
            {
                "pack": pack,
                "groupIndex": group_index,
                "file": f"merged/{pack}__g{group_index}.json",
                "status": "PASS" if not errors else "FAIL",
                "itemCount": len(items),
                "fullGroupDiffCount": full_count,
                "expectedItemCount": len(expected_ids),
                "inheritedFrom": None,
                "errors": errors,
            }
        )

    inherited_payloads, inherit_errors = _inherit_groups(
        merged_dir=merged_out,
        merged_groups=merged_groups,
        group_manifests=group_manifests,
        inherited=inherited,
        overrides_dir=Path(overrides_dir),
    )
    for message in inherit_errors:
        failures.append({"group": "inheritance", "errors": [message]})
    for key in sorted(inherited):
        pack, group_index = key
        source_group = inherited[key]
        payload = inherited_payloads.get(key)
        group_manifest = group_manifests.get(key)
        full_count, expected_ids, base_id = _group_expected(
            pack=pack,
            group_index=group_index,
            group_manifest=group_manifest,
            pages=(),
        )
        diff_index = _diff_index_map((), group_manifest)
        if payload is None:
            errors = ["继承结果缺失"]
            items: list[dict[str, Any]] = []
        else:
            items = _sort_items(payload.get("items", []), diff_index)
            payload = {"pack": pack, "groupIndex": group_index, "items": items}
            write_json(merged_out / f"{pack}__g{group_index}.json", payload)
            merged_groups[key] = payload
            errors = _validate_merged(
                pack=pack,
                group_index=group_index,
                items=items,
                full_count=full_count,
                expected_ids=expected_ids,
                base_id=base_id,
                inherited_from=source_group,
            )
        if errors:
            failures.append({"group": f"{pack}|g{group_index}", "errors": errors})
        group_reports.append(
            {
                "pack": pack,
                "groupIndex": group_index,
                "file": f"merged/{pack}__g{group_index}.json",
                "status": "PASS" if not errors else "FAIL",
                "itemCount": len(items),
                "fullGroupDiffCount": full_count,
                "expectedItemCount": len(expected_ids),
                "inheritedFrom": source_group,
                "errors": errors,
            }
        )

    group_reports.sort(key=lambda item: (item["pack"], item["groupIndex"]))
    all_items: list[dict[str, Any]] = []
    for key in sorted(merged_groups):
        pack, group_index = key
        for item in merged_groups[key]["items"]:
            entry = dict(item)
            entry["pack"] = pack
            entry["groupIndex"] = group_index
            all_items.append(entry)

    merged_report = {
        "schemaVersion": 1,
        "batchId": page_summary.get("batchId"),
        "generatedAt": generated_at,
        "source": base.as_posix(),
        "ok": not failures,
        "inventory": page_report["inventory"],
        "pages": {
            "pageCount": page_summary["pageCount"],
            "passCount": page_summary["passCount"],
            "failCount": page_summary["failCount"],
        },
        "totals": {
            "packs": len({pack for pack, _group in merged_groups}),
            "groups": len(group_reports),
            "labelGroups": len(group_reports) - len(inherited),
            "inheritedGroups": len(inherited),
            "items": len(all_items),
            "labelItems": sum(
                len(merged_groups[key]["items"])
                for key in grouped_pages
                if key in merged_groups
            ),
            "inheritedItems": sum(
                len(merged_groups[key]["items"]) for key in inherited if key in merged_groups
            ),
        },
        "groups": group_reports,
        "failures": failures,
    }
    write_json(reports_out / "b2_merged_validation.json", merged_report)

    needs = build_needs_review(
        results_dir=merged_out,
        out_path=check_out,
        threshold=threshold,
        fixed_time=generated_at,
    )

    confidences = [
        value for value in (_confidence(item) for item in all_items) if value is not None
    ]
    pack_means: dict[str, float] = {}
    for pack in sorted({item["pack"] for item in all_items}):
        values = [
            value
            for value in (_confidence(item) for item in all_items if item["pack"] == pack)
            if value is not None
        ]
        pack_means[pack] = _mean(values)
    evidence: dict[str, dict[str, Any]] = {}
    for item in all_items:
        source = item.get("evidenceSource")
        key = source if isinstance(source, str) else "null"
        bucket = evidence.setdefault(key, {"count": 0, "values": []})
        bucket["count"] += 1
        value = _confidence(item)
        if value is not None:
            bucket["values"].append(value)
    evidence_summary = {
        key: {
            "count": bucket["count"],
            "meanConfidence": _mean(bucket["values"]),
            "minConfidence": min(bucket["values"]) if bucket["values"] else None,
            "maxConfidence": max(bucket["values"]) if bucket["values"] else None,
        }
        for key, bucket in sorted(evidence.items())
    }
    mean_values = list(pack_means.values())
    page_keys = [str(page["pageKey"]) for page in page_summary["pages"]]
    failed_page_keys = [
        str(page["pageKey"])
        for page in page_summary["pages"]
        if page["status"] != "PASS"
    ]
    emotion_distribution = {emotion: 0 for emotion in EMOTIONS}
    for item in all_items:
        emotion = item.get("coreEmotion")
        key = emotion if isinstance(emotion, str) else "null"
        emotion_distribution[key] = emotion_distribution.get(key, 0) + 1
    report = {
        "schemaVersion": 1,
        "batchId": page_summary.get("batchId"),
        "generatedAt": generated_at,
        "source": "reference/tagging_tasks/portrait_face/b2_top30/merged",
        "ok": merged_report["ok"],
        "pages": {
            "pageCount": page_summary["pageCount"],
            "passCount": page_summary["passCount"],
            "failCount": page_summary["failCount"],
            "successPages": [key for key in page_keys if key not in failed_page_keys],
            "failedPages": failed_page_keys,
        },
        "packs": {
            "count": len(pack_means),
            "meanRange": [min(mean_values), max(mean_values)] if mean_values else [],
            "means": pack_means,
        },
        "groups": {
            "total": merged_report["totals"]["groups"],
            "label": merged_report["totals"]["labelGroups"],
            "inherited": merged_report["totals"]["inheritedGroups"],
        },
        "diffs": {
            "total": len(all_items),
            "label": merged_report["totals"]["labelItems"],
            "inherited": merged_report["totals"]["inheritedItems"],
        },
        "inheritance": {
            "groups": sorted(
                f"{pack}|g{group}" for pack, group in inherited
            ),
            "groupCount": len(inherited),
            "savedDiffs": merged_report["totals"]["inheritedItems"],
            "packs": sorted({pack for pack, _group in inherited}),
            "posesIndependent": True,
        },
        "evidence": evidence_summary,
        "totals": {
            "packs": len(pack_means),
            "groups": merged_report["totals"]["groups"],
            "labelGroups": merged_report["totals"]["labelGroups"],
            "inheritedGroups": merged_report["totals"]["inheritedGroups"],
            "items": len(all_items),
            "labelItems": merged_report["totals"]["labelItems"],
            "inheritedItems": merged_report["totals"]["inheritedItems"],
            "meanConfidence": _mean(confidences),
            "minConfidence": min(confidences) if confidences else None,
            "maxConfidence": max(confidences) if confidences else None,
            "emotionDistribution": emotion_distribution,
            "eyesDistribution": _distribution(
                [item.get("eyes") for item in all_items]
            ),
            "mouthDistribution": _distribution(
                [item.get("mouth") for item in all_items]
            ),
        },
        "needsReview": {
            "threshold": threshold,
            "count": needs["count"],
            "items": needs["items"],
        },
        "failures": failures,
        "groupsDetail": group_reports,
    }
    write_json(reports_out / "b2_report.json", report)
    return {
        "ok": report["ok"],
        "generatedAt": generated_at,
        "pages": report["pages"],
        "groups": group_reports,
        "totals": report["totals"],
        "packs": report["packs"],
        "evidence": evidence_summary,
        "inheritance": report["inheritance"],
        "needsReview": report["needsReview"],
        "failures": failures,
        "report": report,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="聚合 B2 分页结果并生成报告")
    parser.add_argument("--batch", default=str(DEFAULT_BATCH_DIR))
    parser.add_argument("--merged", default=None)
    parser.add_argument("--reports", default=None)
    parser.add_argument("--check-out", default=str(DEFAULT_CHECK_OUT))
    parser.add_argument("--overrides", default=str(DEFAULT_OVERRIDES_DIR))
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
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
