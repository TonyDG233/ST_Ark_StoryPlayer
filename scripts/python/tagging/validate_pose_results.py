"""校验 group_compare 的姿态结果：``{pack, groups:[{groupIndex,poseState,items?}]}``。"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping

import argparse
import json
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.validate_face_results import _check_item  # noqa: E402

DEFAULT_RESULTS = Path("reference/tagging_work/face/results/pose")


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _result_files(results_path: Path) -> list[Path]:
    if results_path.is_file():
        return [results_path]
    if not results_path.is_dir():
        return []
    return sorted(results_path.rglob("*.json"), key=lambda item: item.as_posix())


def _pose_state_errors(pose_state: object) -> list[str]:
    if not isinstance(pose_state, str) or not pose_state.strip():
        return ["poseState 必须是非空字符串"]
    return []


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
            errors = _pose_state_errors(group.get("poseState"))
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
    parser = argparse.ArgumentParser(description="校验 group_compare 姿态结果")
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
