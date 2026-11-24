"""背景 / CG / BGM 批标结果的共享校验骨架。"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable

import json

ResultValidator = Callable[[dict[str, Any]], list[str]]


@dataclass
class ValidationReport:
    ok: bool = True
    checked_files: int = 0
    checked_ids: int = 0
    expected_ids: int = 0
    failures: list[dict[str, Any]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    def add_failure(self, file: str, errors: list[str]) -> None:
        self.ok = False
        self.failures.append({"file": file, "errors": errors})

    def as_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "checkedFiles": self.checked_files,
            "checkedIds": self.checked_ids,
            "expectedIds": self.expected_ids,
            "failures": self.failures,
            "notes": self.notes,
        }


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def is_string_array(value: Any) -> bool:
    return isinstance(value, list) and all(
        isinstance(item, str) and item.strip() for item in value
    )


def is_non_empty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def is_unit_interval(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and 0.0 <= float(value) <= 1.0
    )


def is_int_in_range(value: Any, minimum: int, maximum: int) -> bool:
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and minimum <= value <= maximum
    )


def extract_items(payload: Any, file: str) -> tuple[list[dict[str, Any]], list[str]]:
    """兼容顶层数组与 ``cells`` / ``items`` / ``results`` 三种外壳。"""
    if isinstance(payload, list):
        raw = payload
    elif isinstance(payload, dict):
        raw = None
        for key in ("cells", "items", "results"):
            if isinstance(payload.get(key), list):
                raw = payload[key]
                break
        if raw is None:
            return [], [f"{file}: 缺少 cells/items/results 数组"]
    else:
        return [], [f"{file}: 顶层必须是对象或数组"]

    items: list[dict[str, Any]] = []
    errors: list[str] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            errors.append(f"{file}: 第 {index + 1} 项不是对象")
            continue
        items.append(item)
    return items, errors


def manifest_ids(manifest: Any, *, kind: str) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    ids: list[str] = []
    if not isinstance(manifest, dict):
        return [], ["manifest 顶层必须是对象"]

    if kind == "bgm":
        batches = manifest.get("batches")
        if not isinstance(batches, list):
            return [], ["manifest 缺少 batches 数组"]
        for batch in batches:
            if not isinstance(batch, dict):
                continue
            for item in batch.get("items") or []:
                if isinstance(item, dict):
                    key = item.get("key") or item.get("id")
                    if is_non_empty_string(key):
                        ids.append(str(key))
        if not ids:
            errors.append("manifest 未包含任何 BGM key")
        return ids, errors

    boards = manifest.get("boards")
    if not isinstance(boards, list):
        return [], ["manifest 缺少 boards 数组"]
    for board in boards:
        if not isinstance(board, dict):
            continue
        for cell in board.get("cells") or []:
            if isinstance(cell, dict):
                item_id = cell.get("id")
                if is_non_empty_string(item_id):
                    ids.append(str(item_id))
    if not ids:
        errors.append("manifest 未包含任何条目 id")
    return ids, errors


def _result_files(results_path: Path) -> list[Path]:
    if results_path.is_file():
        return [results_path]
    if not results_path.is_dir():
        return []
    return sorted(results_path.rglob("*.json"), key=lambda item: item.as_posix())


def _cell_id(item: dict[str, Any], *, kind: str) -> str | None:
    if kind == "bgm":
        value = item.get("key") or item.get("id")
    else:
        value = item.get("id")
    return str(value) if is_non_empty_string(value) else None


def validate_results(
    *,
    kind: str,
    manifest_path: str | Path,
    results_path: str | Path,
    validate_cell: ResultValidator,
    required_id_label: str = "id",
) -> ValidationReport:
    report = ValidationReport()
    try:
        manifest = read_json(manifest_path)
    except (OSError, json.JSONDecodeError) as error:
        report.add_failure(str(manifest_path), [f"无法读取 manifest：{error}"])
        return report

    expected_list, manifest_errors = manifest_ids(manifest, kind=kind)
    report.expected_ids = len(set(expected_list))
    for message in manifest_errors:
        report.add_failure(str(manifest_path), [message])
    if len(set(expected_list)) != len(expected_list):
        duplicates = sorted(
            item for item, count in Counter(expected_list).items() if count > 1
        )
        report.add_failure(str(manifest_path), [f"manifest {required_id_label} 重复：{duplicates}"])

    files = _result_files(Path(results_path))
    if not files:
        report.add_failure(str(results_path), ["没有找到任何结果 JSON"])
        report.ok = False
        return report

    expected = set(expected_list)
    seen: list[str] = []
    for path in files:
        report.checked_files += 1
        relative = path.as_posix()
        try:
            payload = read_json(path)
        except (OSError, json.JSONDecodeError) as error:
            report.add_failure(relative, [f"无法读取 JSON：{error}"])
            continue
        items, errors = extract_items(payload, relative)
        if errors:
            report.add_failure(relative, errors)
        for item in items:
            item_id = _cell_id(item, kind=kind)
            if item_id is None:
                report.add_failure(relative, [f"缺少 {required_id_label}"])
                continue
            seen.append(item_id)
            cell_errors = validate_cell(item)
            if cell_errors:
                report.add_failure(relative, [f"{item_id}: {message}" for message in cell_errors])

    report.checked_ids = len(seen)
    duplicates = sorted(item for item, count in Counter(seen).items() if count > 1)
    if duplicates:
        report.add_failure("<results>", [f"{required_id_label} 重复：{duplicates}"])

    seen_set = set(seen)
    missing = sorted(expected - seen_set)
    extra = sorted(seen_set - expected)
    if missing:
        report.add_failure("<results>", [f"缺少 {required_id_label}（{len(missing)}）：{missing}"])
    if extra:
        report.add_failure("<results>", [f"多出 {required_id_label}（{len(extra)}）：{extra}"])

    if report.failures:
        report.ok = False
    return report


def run_cli(
    *,
    description: str,
    kind: str,
    manifest_path: str | Path,
    results_path: str | Path,
    validate_cell: ResultValidator,
    required_id_label: str = "id",
    json_output: bool = False,
) -> int:
    report = validate_results(
        kind=kind,
        manifest_path=manifest_path,
        results_path=results_path,
        validate_cell=validate_cell,
        required_id_label=required_id_label,
    )
    if json_output:
        print(json.dumps(report.as_dict(), ensure_ascii=False, indent=2))
    else:
        print(
            f"{description}: ok={report.ok} files={report.checked_files} "
            f"ids={report.checked_ids}/{report.expected_ids} "
            f"failures={len(report.failures)}"
        )
        for failure in report.failures:
            print(f"  FAIL {failure['file']}")
            for message in failure["errors"]:
                print(f"       - {message}")
        for note in report.notes:
            print(f"  note: {note}")
    return 0 if report.ok else 1


def missing_required(
    item: dict[str, Any], required: Iterable[tuple[str, Callable[[Any], bool], str]]
) -> list[str]:
    errors: list[str] = []
    for key, predicate, expectation in required:
        if key not in item:
            errors.append(f"缺少字段 {key}")
        elif not predicate(item[key]):
            errors.append(f"{key} 必须是{expectation}")
    return errors
