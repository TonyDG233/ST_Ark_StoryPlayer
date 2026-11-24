"""校验四维状态结果：``{pack, groups:[{groupIndex,outfit,prop,pose,sceneUsage,shortLabel,items?}]}``。

最终打标规范要求 4 维状态按 ``outfit → prop → pose → sceneUsage → shortLabel``
固定顺序输出，``outfit`` 必须位于首位；旧 ``poseState`` / ``packRole`` /
``stateLabel`` / ``visualDiff`` 与「道具|姿态」写法一律拒绝。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping

import argparse
import json
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.face_batches import STATE_DIMENSIONS  # noqa: E402
from tagging.validate_face_results import _check_item  # noqa: E402

DEFAULT_RESULTS = Path("reference/tagging_tasks/portrait_face/batches/results/pose")
ALLOWED_RESULT_KEYS = frozenset({"pack", "groups", "schemaVersion"})
ALLOWED_GROUP_KEYS = frozenset({"groupIndex", "items", *STATE_DIMENSIONS})
LEGACY_GROUP_KEYS = ("poseState", "packRole", "stateLabel", "visualDiff")


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _result_files(results_path: Path) -> list[Path]:
    if results_path.is_file():
        return [results_path]
    if not results_path.is_dir():
        return []
    return sorted(results_path.rglob("*.json"), key=lambda item: item.as_posix())


def _string_value_errors(group: Mapping[str, Any], key: str) -> list[str]:
    value = group.get(key)
    if not isinstance(value, str) or not value.strip():
        return [f"{key} 必须是非空字符串"]
    return []


def _dimension_errors(group: Mapping[str, Any], group_index: int) -> list[str]:
    errors: list[str] = []
    for legacy in LEGACY_GROUP_KEYS:
        if legacy in group:
            errors.append(f"旧字段 {legacy} 已废弃：四维状态只用 {list(STATE_DIMENSIONS)}")
    present = [key for key in group if key in STATE_DIMENSIONS]
    missing = [key for key in STATE_DIMENSIONS if key not in group]
    if missing:
        errors.append(f"缺少状态维度 {missing}")
    if present and present[0] != "outfit":
        errors.append(
            f"outfit 必须是状态维度首位（当前顺序 {present}）"
        )
    if present != sorted(present, key=STATE_DIMENSIONS.index):
        errors.append(
            f"状态维度顺序必须是 {list(STATE_DIMENSIONS)}（当前 {present}）"
        )
    for key in STATE_DIMENSIONS:
        if key in group:
            errors.extend(_string_value_errors(group, key))
    extra = sorted(set(group) - ALLOWED_GROUP_KEYS)
    if extra:
        errors.append(f"group {group_index} 存在未知字段 {extra}")
    return errors


def validate_pose_results(*, results_path: str | Path = DEFAULT_RESULTS) -> dict[str, Any]:
    base = Path(results_path)
    summary: dict[str, Any] = {
        "ok": True,
        "resultFiles": 0,
        "checkedGroups": 0,
        "checkedItems": 0,
        "failures": [],
    }
    files = _result_files(base)
    if not files:
        summary["ok"] = False
        summary["failures"].append(
            {"file": str(base), "errors": ["results 目录/文件不存在或没有结果 JSON"]}
        )
        return summary

    for path in files:
        summary["resultFiles"] += 1
        file_name = path.as_posix()
        try:
            payload = read_json(path)
        except (OSError, ValueError) as error:
            summary["failures"].append({"file": file_name, "errors": [f"无法读取 JSON：{error}"]})
            continue
        if not isinstance(payload, Mapping):
            summary["failures"].append({"file": file_name, "errors": ["顶层必须是对象"]})
            continue
        if "cells" in payload:
            summary["failures"].append({"file": file_name, "errors": ["禁止 cells"]})
            continue
        extra = sorted(set(payload) - ALLOWED_RESULT_KEYS)
        if extra:
            summary["failures"].append(
                {"file": file_name, "errors": [f"禁止多余顶层字段：{extra}"]}
            )
            continue
        pack = payload.get("pack")
        if not isinstance(pack, str) or not pack:
            summary["failures"].append({"file": file_name, "errors": ["pack 必须是非空字符串"]})
        groups = payload.get("groups")
        if not isinstance(groups, list) or not groups:
            summary["failures"].append({"file": file_name, "errors": ["groups 必须是非空数组"]})
            continue
        seen: set[int] = set()
        for group in groups:
            if not isinstance(group, Mapping):
                summary["failures"].append({"file": file_name, "errors": ["group 必须是对象"]})
                continue
            group_index = group.get("groupIndex")
            if (
                not isinstance(group_index, int)
                or isinstance(group_index, bool)
                or group_index < 0
            ):
                summary["failures"].append(
                    {"file": file_name, "errors": ["groupIndex 必须是非负整数"]}
                )
                continue
            if group_index in seen:
                summary["failures"].append(
                    {"file": file_name, "errors": [f"groupIndex 重复：{group_index}"]}
                )
                continue
            seen.add(group_index)
            summary["checkedGroups"] += 1
            errors = _dimension_errors(group, group_index)
            if errors:
                summary["failures"].append(
                    {"file": file_name, "errors": [f"group {group_index}: {message}" for message in errors]}
                )
            items = group.get("items")
            if items is None:
                continue
            if not isinstance(items, list):
                summary["failures"].append(
                    {"file": file_name, "errors": [f"group {group_index}: items 必须是数组"]}
                )
                continue
            for item in items:
                summary["checkedItems"] += 1
                if not isinstance(item, Mapping):
                    summary["failures"].append(
                        {"file": file_name, "errors": [f"group {group_index}: item 必须是对象"]}
                    )
                    continue
                item_errors = _check_item(item)
                if item_errors:
                    summary["failures"].append(
                        {"file": file_name, "errors": [f"group {group_index}: {message}" for message in item_errors]}
                    )

    if summary["failures"]:
        summary["ok"] = False
    return summary


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="校验四维状态结果")
    parser.add_argument("--results", default=str(DEFAULT_RESULTS))
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    summary = validate_pose_results(results_path=args.results)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"validate pose: files={summary['resultFiles']} "
            f"groups={summary['checkedGroups']} items={summary['checkedItems']} "
            f"failed={len(summary['failures'])}"
        )
        for failure in summary["failures"]:
            print(f"  FAIL {failure['file']}")
            for message in failure["errors"]:
                print(f"       - {message}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
