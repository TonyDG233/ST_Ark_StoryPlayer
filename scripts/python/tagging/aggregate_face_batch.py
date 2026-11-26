"""通用立绘表情批次聚合器：页校验 → 整组合并 → 继承 → 报告 → 复核清单。

与 ``aggregate_b2_top30`` 共享同一聚合语义，但批次目录、报告前缀与复核产物
全部参数化：

1. 先跑 ``validate_face_pages``，任何一页 FAIL 都不进入合并；
2. 待标组按 ``merged/{pack}__g{group}.json`` 合并，条目按 ``diffIndex`` 排序；
3. 结构对齐继承组用 ``apply_group_inheritance`` 从 group 0 复制表情字段；
4. 整组校验：条数 == ``fullGroupDiffCount``、id 集合 == ``allDiffIds``、
   BASE 不出现、无重复；
5. 产物：``reports/<batch>_review.md``（固定四段）、
   ``reports/<batch>_anomalies.json``（imageIssues + failed_packs）、
   ``data/checks/needs_review_<prefix>.json`` 与机器报告 JSON。

只读任务包与结果，不调用 VLM，不把台词写入任何报告。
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
from tagging.face_batches import EMOTIONS, IMAGE_ISSUE_TYPES  # noqa: E402
from tagging.validate_face_pages import (  # noqa: E402
    build_pages_report,
    discover_page_manifests,
    result_file_name,
    validate_face_pages,
    write_json,
)

BATCH_ROOT = Path("reference/tagging_tasks/portrait_face")
DEFAULT_BATCH_NAME = "b3_face_batch"
DEFAULT_BATCH_DIR = BATCH_ROOT / DEFAULT_BATCH_NAME
DEFAULT_CHECK_DIR = Path("data/checks")
DEFAULT_OVERRIDES_DIR = Path("data/overrides")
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
LOW_SCORE_LIMIT = 10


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
    with tempfile.TemporaryDirectory(prefix="face-inherit-") as tmp:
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


def _sprite_map(
    group_manifests: Mapping[tuple[str, int], Mapping[str, Any]],
    manifests: Sequence[tuple[Path, Mapping[str, Any]]],
) -> dict[str, str]:
    mapping: dict[str, str] = {}
    for group_manifest in group_manifests.values():
        for diff in group_manifest.get("allDiffs") or []:
            if isinstance(diff, Mapping) and isinstance(diff.get("id"), str):
                sprite = diff.get("sprite")
                if isinstance(sprite, str):
                    mapping[diff["id"]] = sprite
    for _path, manifest in manifests:
        entries = [manifest.get("base"), *(manifest.get("diffs") or [])]
        for entry in entries:
            if (
                isinstance(entry, Mapping)
                and isinstance(entry.get("id"), str)
                and isinstance(entry.get("sprite"), str)
            ):
                mapping.setdefault(entry["id"], entry["sprite"])
    return mapping


def collect_image_issues(
    *,
    manifests: Sequence[tuple[Path, Mapping[str, Any]]],
    results_dir: Path,
    generated_at: str,
    batch_name: str,
) -> dict[str, Any]:
    """汇总各页可选 ``imageIssues``，无异常也显式给出 0。"""
    items: list[dict[str, Any]] = []
    for _path, manifest in manifests:
        result_path = results_dir / result_file_name(manifest)
        if not result_path.is_file():
            continue
        try:
            payload = read_json(result_path)
        except (OSError, ValueError):
            continue
        if not isinstance(payload, Mapping):
            continue
        issues = payload.get("imageIssues")
        if not isinstance(issues, list):
            continue
        for issue in issues:
            if not isinstance(issue, Mapping):
                continue
            items.append(
                {
                    "pack": manifest.get("pack"),
                    "groupIndex": manifest.get("groupIndex"),
                    "page": manifest.get("page"),
                    "pageKey": manifest.get("pageKey"),
                    "result": result_path.as_posix(),
                    "sprite": issue.get("sprite"),
                    "cell": issue.get("cell"),
                    "issueType": issue.get("issueType"),
                    "detail": issue.get("detail"),
                }
            )
    items.sort(
        key=lambda item: (
            str(item["pack"]),
            int(item["groupIndex"] or 0),
            int(item["page"] or 0),
            int(item["cell"] or 0),
            str(item["sprite"]),
        )
    )
    by_type = {issue_type: 0 for issue_type in IMAGE_ISSUE_TYPES}
    by_pack: dict[str, int] = {}
    for item in items:
        issue_type = item.get("issueType")
        if isinstance(issue_type, str):
            by_type[issue_type] = by_type.get(issue_type, 0) + 1
        pack = item.get("pack")
        if isinstance(pack, str):
            by_pack[pack] = by_pack.get(pack, 0) + 1
    return {
        "schemaVersion": 1,
        "batchId": batch_name,
        "generatedAt": generated_at,
        "count": len(items),
        "byIssueType": {key: value for key, value in by_type.items() if value},
        "byPack": dict(sorted(by_pack.items())),
        "items": items,
    }


def _failed_packs(
    *,
    page_summary: Mapping[str, Any],
    reports_dir: Path,
    batch_name: str,
) -> dict[str, Any]:
    packs = sorted(
        {
            str(page["pack"])
            for page in page_summary.get("pages", [])
            if page.get("status") != "PASS"
        }
    )
    sources: list[str] = []
    for name in ("failed_packs.json", f"{batch_name}_failed_packs.json"):
        path = reports_dir / name
        if not path.is_file():
            continue
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        found: list[str] = []
        if isinstance(payload, list):
            for item in payload:
                if isinstance(item, str):
                    found.append(item)
                elif isinstance(item, Mapping) and isinstance(item.get("pack"), str):
                    found.append(item["pack"])
        elif isinstance(payload, Mapping):
            for item in payload.get("packs") or []:
                if isinstance(item, str):
                    found.append(item)
                elif isinstance(item, Mapping) and isinstance(item.get("pack"), str):
                    found.append(item["pack"])
        if found:
            sources.append(name)
            packs = sorted(set(packs) | set(found))
    return {
        "count": len(packs),
        "packs": packs,
        "sources": sources,
    }


def aggregate(
    *,
    batch_name: str = DEFAULT_BATCH_NAME,
    batch_dir: str | Path | None = None,
    merged_dir: str | Path | None = None,
    reports_dir: str | Path | None = None,
    check_out: str | Path | None = None,
    overrides_dir: str | Path = DEFAULT_OVERRIDES_DIR,
    threshold: float = DEFAULT_THRESHOLD,
    fixed_time: str | None = None,
    report_prefix: str | None = None,
    artifact_prefix: str | None = None,
) -> dict[str, Any]:
    base = Path(batch_dir) if batch_dir is not None else BATCH_ROOT / batch_name
    prefix = report_prefix or batch_name
    artifact = artifact_prefix or batch_name
    merged_out = Path(merged_dir) if merged_dir is not None else base / "merged"
    reports_out = Path(reports_dir) if reports_dir is not None else base / "reports"
    check_path = (
        Path(check_out)
        if check_out is not None
        else DEFAULT_CHECK_DIR / f"needs_review_{prefix}.json"
    )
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
    write_json(reports_out / f"{prefix}_validation.json", page_report)
    image_issues = collect_image_issues(
        manifests=manifests,
        results_dir=results_dir,
        generated_at=generated_at,
        batch_name=batch_name,
    )
    if not page_summary["ok"]:
        failed_packs = _failed_packs(
            page_summary=page_summary,
            reports_dir=reports_out,
            batch_name=batch_name,
        )
        anomalies = {
            "schemaVersion": 1,
            "batchId": page_summary.get("batchId") or batch_name,
            "generatedAt": generated_at,
            "ok": False,
            "imageIssues": image_issues,
            "failedPacks": failed_packs,
        }
        write_json(reports_out / f"{artifact}_anomalies.json", anomalies)
        empty_report = {
            "ok": False,
            "pages": {
                "pageCount": page_summary["pageCount"],
                "passCount": page_summary["passCount"],
                "failCount": page_summary["failCount"],
            },
            "packs": {"count": 0, "meanRange": [], "means": {}},
            "groups": {"total": 0, "label": 0, "inherited": 0},
            "diffs": {"total": 0, "label": 0, "inherited": 0},
            "evidence": {},
            "totals": {
                "labelGroups": 0,
                "inheritedGroups": 0,
                "labelItems": 0,
                "inheritedItems": 0,
                "meanConfidence": None,
                "minConfidence": None,
                "maxConfidence": None,
            },
            "needsReview": {"threshold": threshold, "count": 0, "items": []},
            "weakEvidence": {
                "count": 0,
                "labelCount": 0,
                "inheritedCount": 0,
                "items": [],
            },
        }
        write_review(
            reports_out / f"{artifact}_review.md",
            batch_name=batch_name,
            generated_at=generated_at,
            report=empty_report,
            group_reports=[],
            page_summary=page_summary,
            all_items=[],
            sprite_by_id=_sprite_map(group_manifests, manifests),
            anomalies=anomalies,
        )
        failure = {
            "schemaVersion": 1,
            "batchId": page_summary.get("batchId") or batch_name,
            "generatedAt": generated_at,
            "ok": False,
            "pages": page_report,
            "groups": [],
            "failures": page_summary["failures"],
            "imageIssues": image_issues,
            "anomalies": anomalies,
            "review": (reports_out / f"{artifact}_review.md").as_posix(),
        }
        write_json(reports_out / f"{prefix}_merged_validation.json", failure)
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
        "batchId": page_summary.get("batchId") or batch_name,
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
    write_json(reports_out / f"{prefix}_merged_validation.json", merged_report)

    needs = build_needs_review(
        results_dir=merged_out,
        out_path=check_path,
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
    failed_packs = _failed_packs(
        page_summary=page_summary,
        reports_dir=reports_out,
        batch_name=batch_name,
    )
    anomalies = {
        "schemaVersion": 1,
        "batchId": page_summary.get("batchId") or batch_name,
        "generatedAt": generated_at,
        "ok": image_issues["count"] == 0 and failed_packs["count"] == 0,
        "imageIssues": image_issues,
        "failedPacks": failed_packs,
    }
    weak_rows = _weak_evidence_rows(all_items)
    weak_evidence = {
        "count": len(weak_rows),
        "labelCount": sum(
            1 for row in weak_rows if row["inheritedFromGroup"] is None
        ),
        "inheritedCount": sum(
            1 for row in weak_rows if row["inheritedFromGroup"] is not None
        ),
        "items": weak_rows,
    }
    report = {
        "schemaVersion": 1,
        "batchId": page_summary.get("batchId") or batch_name,
        "generatedAt": generated_at,
        "source": base.as_posix(),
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
        "weakEvidence": weak_evidence,
        "anomalies": anomalies,
        "failures": failures,
        "groupsDetail": group_reports,
    }
    write_json(reports_out / f"{prefix}_report.json", report)
    write_json(reports_out / f"{artifact}_anomalies.json", anomalies)
    write_review(
        reports_out / f"{artifact}_review.md",
        batch_name=batch_name,
        generated_at=generated_at,
        report=report,
        group_reports=group_reports,
        page_summary=page_summary,
        all_items=all_items,
        sprite_by_id=_sprite_map(group_manifests, manifests),
        anomalies=anomalies,
    )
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
        "anomalies": anomalies,
        "failures": failures,
        "report": report,
    }


def _fmt(value: float | None) -> str:
    return "-" if value is None else f"{value:.4f}"


def _weak_evidence_rows(
    all_items: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """单列 evidenceSource 恰为 ``visual+ref`` 的弱证据条目（无 script/alias）。"""
    rows: list[dict[str, Any]] = []
    for item in all_items:
        if str(item.get("evidenceSource")) != "visual+ref":
            continue
        item_id = str(item.get("id"))
        inherited_from = item.get("inheritedFromGroup")
        rows.append(
            {
                "pack": str(item.get("pack")),
                "groupIndex": int(item.get("groupIndex") or 0),
                "id": item_id,
                "sprite": item_id.split("|")[-1],
                "coreEmotion": item.get("coreEmotion"),
                "confidence": _confidence(item),
                "inheritedFromGroup": (
                    inherited_from if inherited_from is not None else None
                ),
            }
        )
    rows.sort(key=lambda row: (row["pack"], row["groupIndex"], row["id"]))
    return rows


def _review_rows(
    *,
    report: Mapping[str, Any],
    group_reports: Sequence[Mapping[str, Any]],
    page_summary: Mapping[str, Any],
    all_items: Sequence[Mapping[str, Any]],
    sprite_by_id: Mapping[str, str],
) -> dict[str, Any]:
    packs = sorted(report["packs"]["means"])
    metrics: list[dict[str, Any]] = []
    for pack in packs:
        items = [item for item in all_items if item["pack"] == pack]
        values = [value for value in (_confidence(item) for item in items) if value is not None]
        groups = [group for group in group_reports if group["pack"] == pack]
        pages = [page for page in page_summary["pages"] if page["pack"] == pack]
        label_items = sum(1 for item in items if item.get("inheritedFromGroup") is None)
        metrics.append(
            {
                "pack": pack,
                "labelGroups": sum(1 for group in groups if group["inheritedFrom"] is None),
                "inheritedGroups": sum(
                    1 for group in groups if group["inheritedFrom"] is not None
                ),
                "pages": len(pages),
                "passPages": sum(1 for page in pages if page["status"] == "PASS"),
                "failPages": sum(1 for page in pages if page["status"] != "PASS"),
                "labelItems": label_items,
                "inheritedItems": len(items) - label_items,
                "passGroups": sum(1 for group in groups if group["status"] == "PASS"),
                "failGroups": sum(1 for group in groups if group["status"] != "PASS"),
                "mean": _mean(values),
                "min": min(values) if values else None,
                "max": max(values) if values else None,
            }
        )
    needs_rows: list[dict[str, Any]] = []
    merged_rows: dict[tuple[str, int, str], dict[str, Any]] = {}
    item_by_id = {str(item.get("id")): item for item in all_items}

    def _sprite_key(
        pack: Any, group_index: Any, sprite: str, item_id: str
    ) -> tuple[str, int, str]:
        # 未知 sprite 回退到 id，避免不同条目被错误合并成 "-"
        marker = sprite if sprite != "-" else f"id:{item_id}"
        return (str(pack), int(group_index or 0), marker)

    def _merge(
        *,
        pack: Any,
        group_index: Any,
        item_id: str,
        item: Mapping[str, Any],
        reasons: Sequence[Any],
    ) -> dict[str, Any]:
        sprite = sprite_by_id.get(item_id, "-")
        key = _sprite_key(pack, group_index, sprite, item_id)
        row = merged_rows.get(key)
        if row is None:
            row = {
                "pack": pack,
                "groupIndex": group_index,
                "id": item_id,
                "sprite": sprite,
                "coreEmotion": item.get("coreEmotion"),
                "confidence": _confidence(item),
                "evidenceSource": item.get("evidenceSource"),
                "reasons": [],
            }
            merged_rows[key] = row
            needs_rows.append(row)
        else:
            if row["coreEmotion"] is None and item.get("coreEmotion") is not None:
                row["coreEmotion"] = item.get("coreEmotion")
            if row["confidence"] is None:
                row["confidence"] = _confidence(item)
            if row["evidenceSource"] is None:
                row["evidenceSource"] = item.get("evidenceSource")
        for reason in reasons:
            if isinstance(reason, str) and reason and reason not in row["reasons"]:
                row["reasons"].append(reason)
        return row

    for entry in report["needsReview"]["items"]:
        item_id = str(entry.get("id"))
        item = item_by_id.get(item_id, {})
        row = _merge(
            pack=entry.get("pack"),
            group_index=entry.get("groupIndex"),
            item_id=item_id,
            item=item,
            reasons=entry.get("reasons") or [],
        )
        if row["confidence"] is None and entry.get("confidence") is not None:
            row["confidence"] = entry.get("confidence")
        if row["evidenceSource"] is None:
            row["evidenceSource"] = entry.get("evidenceSource")
    for item in all_items:
        if item.get("coreEmotion") is not None:
            continue
        _merge(
            pack=item["pack"],
            group_index=item["groupIndex"],
            item_id=str(item.get("id")),
            item=item,
            reasons=["coreEmotion=null"],
        )
    for row in needs_rows:
        row["reason"] = "; ".join(row["reasons"])
        del row["reasons"]
    needs_rows.sort(
        key=lambda row: (str(row["pack"]), int(row["groupIndex"]), str(row["sprite"]))
    )
    scored = [item for item in all_items if _confidence(item) is not None]
    low: list[Mapping[str, Any]] = []
    seen_sprites: set[tuple[str, str]] = set()
    for item in sorted(
        scored,
        key=lambda entry: (
            _confidence(entry),
            str(entry.get("pack")),
            str(entry.get("id")),
        ),
    ):
        sprite = sprite_by_id.get(str(item.get("id")), "-")
        marker = (str(item["pack"]), sprite)
        if marker in seen_sprites:
            continue
        seen_sprites.add(marker)
        low.append(item)
        if len(low) >= LOW_SCORE_LIMIT:
            break
    low_rows = [
        {
            "pack": item["pack"],
            "sprite": sprite_by_id.get(str(item.get("id")), "-"),
            "coreEmotion": item.get("coreEmotion"),
            "nuance": "/".join(item.get("nuanceTags") or []),
            "evidenceSource": item.get("evidenceSource"),
            "confidence": _confidence(item),
        }
        for item in low
    ]
    weak_rows = _weak_evidence_rows(all_items)
    return {
        "metrics": metrics,
        "needs": needs_rows,
        "low": low_rows,
        "weak": weak_rows,
        "weakLabelCount": sum(
            1 for row in weak_rows if row["inheritedFromGroup"] is None
        ),
        "weakInheritedCount": sum(
            1 for row in weak_rows if row["inheritedFromGroup"] is not None
        ),
    }


def write_review(
    path: Path,
    *,
    batch_name: str,
    generated_at: str,
    report: Mapping[str, Any],
    group_reports: Sequence[Mapping[str, Any]],
    page_summary: Mapping[str, Any],
    all_items: Sequence[Mapping[str, Any]],
    sprite_by_id: Mapping[str, str],
    anomalies: Mapping[str, Any],
) -> None:
    """写 ``reports/<batch>_review.md``；固定四段，只读标注字段，不含台词。"""
    rows = _review_rows(
        report=report,
        group_reports=group_reports,
        page_summary=page_summary,
        all_items=all_items,
        sprite_by_id=sprite_by_id,
    )
    issues = anomalies["imageIssues"]
    failed = anomalies["failedPacks"]
    lines = [
        f"# 表情打标复核｜{batch_name}",
        "",
        f"- 生成时间：`{generated_at}`",
        f"- 批次总状态：{'PASS' if report.get('ok') else 'FAIL'}",
        f"- 页：{report['pages']['pageCount']}（PASS {report['pages']['passCount']} / "
        f"FAIL {report['pages']['failCount']}）",
        "",
        "## 0. 异常上报（置顶）",
        "",
        f"### imageIssues：{issues['count']} 条",
        "",
    ]
    if issues["items"]:
        lines.extend(
            [
                "| 包 | 组 | 页 | sprite | cell | issueType | detail |",
                "| --- | ---: | ---: | --- | ---: | --- | --- |",
            ]
        )
        for item in issues["items"]:
            lines.append(
                f"| {item['pack']} | {item['groupIndex']} | {item['page']} | "
                f"`{item['sprite']}` | {item['cell']} | {item['issueType']} | "
                f"{item['detail']} |"
            )
    else:
        lines.append("无（0 条）。")
    lines.extend(
        [
            "",
            f"### failed_packs：{failed['count']} 个",
            "",
        ]
    )
    if failed["packs"]:
        for pack in failed["packs"]:
            lines.append(f"- `{pack}`")
    else:
        lines.append("无（0 个）。")
    lines.extend(
        [
            "",
            "## 1. 核心指标",
            "",
            "| 包 | 组(标+继) | 页(P/F) | 差分(待标+继承) | 组 PASS/FAIL | mean | min | max |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for row in rows["metrics"]:
        lines.append(
            f"| {row['pack']} | {row['labelGroups']}+{row['inheritedGroups']} | "
            f"{row['pages']}({row['passPages']}/{row['failPages']}) | "
            f"{row['labelItems']}+{row['inheritedItems']} | "
            f"{row['passGroups']}/{row['failGroups']} | {_fmt(row['mean'])} | "
            f"{_fmt(row['min'])} | {_fmt(row['max'])} |"
        )
    totals = report["totals"]
    lines.append(
        f"| **合计** | {totals['labelGroups']}+{totals['inheritedGroups']} | "
        f"{report['pages']['pageCount']}({report['pages']['passCount']}/"
        f"{report['pages']['failCount']}) | {totals['labelItems']}+"
        f"{totals['inheritedItems']} | {len(group_reports)} | "
        f"{_fmt(totals['meanConfidence'])} | {_fmt(totals['minConfidence'])} | "
        f"{_fmt(totals['maxConfidence'])} |"
    )
    lines.extend(
        [
            "",
            "### 按 evidenceSource 分组",
            "",
            "| evidenceSource | 条数 | mean | min | max |",
            "| --- | ---: | ---: | ---: | ---: |",
        ]
    )
    for source, bucket in report["evidence"].items():
        lines.append(
            f"| {source} | {bucket['count']} | {_fmt(bucket['meanConfidence'])} | "
            f"{_fmt(bucket['minConfidence'])} | {_fmt(bucket['maxConfidence'])} |"
        )
    lines.extend(
        [
            "",
            f"### 仅 visual+ref 弱证据（待标 {rows['weakLabelCount']} / "
            f"继承 {rows['weakInheritedCount']}）",
            "",
            "口径：evidenceSource 恰为 visual+ref，无 script 无 alias；"
            "不含 needs_review 语义。",
            "",
        ]
    )
    if rows["weak"]:
        lines.extend(
            [
                "| 包 | 组 | sprite | 主情绪 | 置信度 | 来源 |",
                "| --- | ---: | --- | --- | ---: | --- |",
            ]
        )
        for row in rows["weak"]:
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
    else:
        lines.append("无（0 条）。")
    lines.extend(
        [
            "",
            "## 2. 需复核清单",
            "",
            f"- needs_review 条数：{report['needsReview']['count']}",
            f"- `coreEmotion == null` 条数："
            f"{sum(1 for item in all_items if item.get('coreEmotion') is None)}",
            f"- 合并清单条数：{len(rows['needs'])}",
            "",
        ]
    )
    if rows["needs"]:
        lines.extend(
            [
                "| 包 | 组 | sprite | 主情绪 | 证据 | 置信度 | 原因 |",
                "| --- | ---: | --- | --- | --- | ---: | --- |",
            ]
        )
        for row in rows["needs"]:
            confidence = "-" if row["confidence"] is None else f"{row['confidence']:.4f}"
            emotion = row["coreEmotion"] if row["coreEmotion"] is not None else "null"
            lines.append(
                f"| {row['pack']} | {row['groupIndex']} | `{row['sprite']}` | "
                f"{emotion} | {row['evidenceSource']} | {confidence} | {row['reason']} |"
            )
    else:
        lines.append("无。")
    lines.extend(
        [
            "",
            f"## 3. 低分抽检（最低 {LOW_SCORE_LIMIT} 条）",
            "",
            "| 包 | sprite | 主情绪 | 关键 nuance | 证据 | 置信度 |",
            "| --- | --- | --- | --- | --- | ---: |",
        ]
    )
    if rows["low"]:
        for row in rows["low"]:
            emotion = row["coreEmotion"] if row["coreEmotion"] is not None else "null"
            lines.append(
                f"| {row['pack']} | `{row['sprite']}` | {emotion} | {row['nuance']} | "
                f"{row['evidenceSource']} | {row['confidence']:.4f} |"
            )
    else:
        lines.append("| - | - | - | - | - | - |")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="聚合立绘表情分页结果并生成报告")
    parser.add_argument("--batch-name", required=True)
    parser.add_argument("--batch", default=None)
    parser.add_argument("--merged", default=None)
    parser.add_argument("--reports", default=None)
    parser.add_argument("--check-out", default=None)
    parser.add_argument("--overrides", default=str(DEFAULT_OVERRIDES_DIR))
    parser.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--report-prefix", default=None)
    parser.add_argument("--artifact-prefix", default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    base = Path(args.batch) if args.batch else BATCH_ROOT / args.batch_name
    summary = aggregate(
        batch_name=args.batch_name,
        batch_dir=base,
        merged_dir=Path(args.merged) if args.merged else base / "merged",
        reports_dir=Path(args.reports) if args.reports else base / "reports",
        check_out=args.check_out,
        overrides_dir=args.overrides,
        threshold=args.threshold,
        fixed_time=args.fixed_time,
        report_prefix=args.report_prefix,
        artifact_prefix=args.artifact_prefix,
    )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        pages = summary.get("pages", {})
        totals = summary.get("totals", {})
        print(
            f"aggregate {args.batch_name}: pages={pages.get('pageCount')} "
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
        anomalies = summary.get("anomalies", {})
        print(
            f"  imageIssues={anomalies.get('imageIssues', {}).get('count')} "
            f"failed_packs={anomalies.get('failedPacks', {}).get('count')} "
            f"needs_review={summary.get('needsReview', {}).get('count')}"
        )
    return 0 if summary.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
