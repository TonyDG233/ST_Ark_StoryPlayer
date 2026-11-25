"""按 `pack|group|page` 校验 B1 分页表情结果。

每个 ``pages/*.manifest.json`` 对应一份 ``results/{pack}__g{group}__p{page}.json``：

- ``expectedIds`` 必须 100% 覆盖，不得缺失、重复或多出；
- ``base`` 只作锚点，不得出现在结果中；
- 条目字段复用 ``validate_face_results.item_errors``（13 词 / faceOccluded /
  nuance 2–4 / usage 1–2 / evidenceSource / confidence / reviewStatus）；
- 结果外壳禁止 ``cells`` 与多余顶层字段。

只读任务包、只写报告，不调用 VLM。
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

from tagging.face_batches import IMAGE_ISSUE_TYPES  # noqa: E402
from tagging.validate_face_results import (  # noqa: E402
    evidence_lower_bound_errors,
    item_errors,
    manifest_has_refband,
    occlusion_errors,
)

DEFAULT_BATCH_DIR = Path("reference/tagging_tasks/portrait_face/b1_verify_3packs")
ALLOWED_RESULT_KEYS = frozenset(
    {"schemaVersion", "pageKey", "pack", "groupIndex", "page", "items", "imageIssues"}
)


class PageValidationError(ValueError):
    """无法继续校验的输入错误。"""


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def discover_page_manifests(
    batch_dir: str | Path,
) -> list[tuple[Path, dict[str, Any]]]:
    base = Path(batch_dir) / "pages"
    if not base.is_dir():
        return []
    manifests: list[tuple[Path, dict[str, Any]]] = []
    for path in sorted(base.glob("*.manifest.json"), key=lambda item: item.name):
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        if isinstance(payload, dict):
            manifests.append((path, payload))
    return manifests


def result_file_name(manifest: Mapping[str, Any]) -> str:
    return f"{manifest['pack']}__g{manifest['groupIndex']}__p{manifest['page']}.json"


def _check_manifest(manifest: Mapping[str, Any]) -> list[str]:
    errors: list[str] = []
    for key in ("pack", "groupIndex", "page", "pageKey"):
        if key not in manifest:
            errors.append(f"manifest 缺少 {key}")
    expected = manifest.get("expectedIds")
    if not isinstance(expected, list) or not expected:
        errors.append("manifest expectedIds 必须是非空数组")
        return errors
    if not all(isinstance(item_id, str) and item_id for item_id in expected):
        errors.append("manifest expectedIds 必须是非空字符串数组")
    if len(set(expected)) != len(expected):
        errors.append("manifest expectedIds 重复")
    base = manifest.get("base")
    if not isinstance(base, Mapping) or not isinstance(base.get("id"), str):
        errors.append("manifest base 必须含字符串 id")
    elif base["id"] in expected:
        errors.append(f"manifest base 混入 expectedIds：{base['id']}")
    diffs = manifest.get("diffs")
    if not isinstance(diffs, list) or not diffs:
        errors.append("manifest diffs 必须是非空数组")
    else:
        diff_ids = [
            diff.get("id") for diff in diffs if isinstance(diff, Mapping)
        ]
        if diff_ids != expected:
            errors.append("manifest diffs 与 expectedIds 不一致")
        for diff in diffs:
            if not isinstance(diff, Mapping):
                continue
            alias = diff.get("alias")
            if alias is not None and not isinstance(alias, str):
                errors.append(f"manifest diff alias 必须是字符串：{alias!r}")
            hits = diff.get("scriptHitCount")
            if hits is not None and (
                isinstance(hits, bool) or not isinstance(hits, int) or hits < 0
            ):
                errors.append(
                    f"manifest diff scriptHitCount 必须是非负整数：{hits!r}"
                )
    return errors


def _sprite_signals(
    manifest: Mapping[str, Any], item_id: str
) -> tuple[str | None, bool, int]:
    """返回当前 sprite 的 (sprite, 是否有 alias, scriptHitCount)。"""
    diffs = manifest.get("diffs")
    if isinstance(diffs, list):
        for diff in diffs:
            if not isinstance(diff, Mapping) or diff.get("id") != item_id:
                continue
            sprite = diff.get("sprite")
            alias = diff.get("alias")
            hits = diff.get("scriptHitCount")
            return (
                sprite if isinstance(sprite, str) and sprite else None,
                isinstance(alias, str) and bool(alias),
                hits if isinstance(hits, int) and not isinstance(hits, bool) else 0,
            )
    return None, False, 0


def _page_issue_sprites(issues: object) -> set[str]:
    if not isinstance(issues, list):
        return set()
    return {
        issue["sprite"]
        for issue in issues
        if isinstance(issue, Mapping)
        and isinstance(issue.get("sprite"), str)
        and issue["sprite"]
    }


def _image_issue_errors(
    manifest: Mapping[str, Any], issues: object
) -> list[str]:
    """校验单页可选 ``imageIssues``：结构、枚举与 sprite/cell 是否落在本页。"""
    if not isinstance(issues, list):
        return ["imageIssues 必须是数组"]
    base = manifest.get("base")
    base_sprite = base.get("sprite") if isinstance(base, Mapping) else None
    diffs = manifest.get("diffs") if isinstance(manifest.get("diffs"), list) else []
    sprites = {base_sprite} if isinstance(base_sprite, str) else set()
    for diff in diffs:
        if isinstance(diff, Mapping) and isinstance(diff.get("sprite"), str):
            sprites.add(diff["sprite"])
    max_cell = len(diffs) + 1
    errors: list[str] = []
    seen: set[tuple[str, int, str]] = set()
    for index, issue in enumerate(issues):
        if not isinstance(issue, Mapping):
            errors.append(f"imageIssues[{index}] 必须是对象")
            continue
        sprite = issue.get("sprite")
        if not isinstance(sprite, str) or not sprite:
            errors.append(f"imageIssues[{index}].sprite 必须是非空字符串")
        elif sprites and sprite not in sprites:
            errors.append(f"imageIssues[{index}].sprite 不在本页：{sprite}")
        cell = issue.get("cell")
        if (
            isinstance(cell, bool)
            or not isinstance(cell, int)
            or cell < 1
            or cell > max_cell
        ):
            errors.append(
                f"imageIssues[{index}].cell 必须是 1–{max_cell} 的整数：{cell!r}"
            )
        issue_type = issue.get("issueType")
        if issue_type not in IMAGE_ISSUE_TYPES:
            errors.append(
                f"imageIssues[{index}].issueType 非法：{issue_type!r}"
                f"（允许 {'/'.join(IMAGE_ISSUE_TYPES)}）"
            )
        detail = issue.get("detail")
        if not isinstance(detail, str) or not detail.strip():
            errors.append(f"imageIssues[{index}].detail 必须是非空字符串")
        key = (str(sprite), cell if isinstance(cell, int) else -1, str(issue_type))
        if key in seen:
            errors.append(
                f"imageIssues 重复项：sprite={sprite} cell={cell} issueType={issue_type}"
            )
        seen.add(key)
    return errors


def _check_result(
    manifest: Mapping[str, Any],
    *,
    result_path: Path,
) -> tuple[list[str], int]:
    errors: list[str] = []
    if not result_path.is_file():
        return [f"缺少结果文件：{result_path.as_posix()}"], 0
    try:
        payload = read_json(result_path)
    except (OSError, ValueError) as error:
        return [f"无法读取 JSON：{error}"], 0
    if not isinstance(payload, Mapping):
        return ["顶层必须是对象"], 0
    if "cells" in payload:
        return ["禁止 cells：按页结果只允许 items"], 0
    extra = sorted(set(payload) - ALLOWED_RESULT_KEYS)
    if extra:
        errors.append(f"禁止多余顶层字段：{extra}")

    for key in ("pack", "groupIndex", "page"):
        if key in payload and payload[key] != manifest[key]:
            errors.append(f"{key} 与 manifest 不一致：{payload[key]!r} != {manifest[key]!r}")
    if "pageKey" in payload and payload["pageKey"] != manifest.get("pageKey"):
        errors.append(
            f"pageKey 与 manifest 不一致：{payload['pageKey']!r} != {manifest.get('pageKey')!r}"
        )

    items = payload.get("items")
    if not isinstance(items, list):
        errors.append("items 必须是数组")
        return errors, 0

    expected_ids = list(manifest["expectedIds"])
    expected_set = set(expected_ids)
    base_id = manifest.get("base", {}).get("id") if isinstance(
        manifest.get("base"), Mapping
    ) else None
    page_issues_raw = payload.get("imageIssues")
    issue_sprites = _page_issue_sprites(page_issues_raw)
    has_refband = manifest_has_refband(manifest)
    seen: dict[str, int] = {}
    for index, item in enumerate(items):
        if not isinstance(item, Mapping):
            errors.append(f"items[{index}] 必须是对象")
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id:
            errors.append(f"items[{index}] 缺少 id")
            continue
        if item_id == base_id:
            errors.append(f"base 不得出现在结果中：{item_id}")
            continue
        if item_id not in expected_set:
            errors.append(f"多出 id：{item_id}")
        if item_id in seen:
            errors.append(f"id 重复：{item_id}")
            continue
        seen[item_id] = index
        sprite, sprite_has_alias, script_hits = _sprite_signals(manifest, item_id)
        sprite_has_issue = isinstance(sprite, str) and sprite in issue_sprites
        errors.extend(f"{item_id}: {message}" for message in item_errors(item))
        errors.extend(
            f"{item_id}: {message}"
            for message in occlusion_errors(item, sprite_has_issue=sprite_has_issue)
        )
        errors.extend(
            f"{item_id}: {message}"
            for message in evidence_lower_bound_errors(
                item,
                has_refband=has_refband,
                sprite_has_alias=sprite_has_alias,
                sprite_script_hits=script_hits,
                sprite_has_issue=sprite_has_issue,
            )
        )

    missing = [item_id for item_id in expected_ids if item_id not in seen]
    for item_id in missing:
        errors.append(f"缺少 id：{item_id}")
    if "imageIssues" in payload:
        errors.extend(_image_issue_errors(manifest, payload["imageIssues"]))
    return errors, len(items)


def validate_face_pages(
    *,
    batch_dir: str | Path = DEFAULT_BATCH_DIR,
    results_dir: str | Path | None = None,
) -> dict[str, Any]:
    base = Path(batch_dir)
    results = Path(results_dir) if results_dir is not None else base / "results"
    manifests = discover_page_manifests(base)
    summary: dict[str, Any] = {
        "ok": True,
        "batchId": None,
        "pageCount": 0,
        "passCount": 0,
        "failCount": 0,
        "pages": [],
        "failures": [],
    }
    if not manifests:
        summary["ok"] = False
        summary["failures"].append(
            {"file": str(base), "pageKey": None, "errors": ["未找到 pages/*.manifest.json"]}
        )
        return summary

    def sort_key(entry: tuple[Path, dict[str, Any]]) -> tuple[str, int, int]:
        manifest = entry[1]
        return (
            str(manifest.get("pack")),
            int(manifest.get("groupIndex", 0)),
            int(manifest.get("page", 0)),
        )

    for path, manifest in sorted(manifests, key=sort_key):
        page_errors = _check_manifest(manifest)
        if page_errors:
            summary["pages"].append(
                {
                    "pageKey": manifest.get("pageKey"),
                    "pack": manifest.get("pack"),
                    "groupIndex": manifest.get("groupIndex"),
                    "page": manifest.get("page"),
                    "result": None,
                    "status": "FAIL",
                    "itemCount": 0,
                    "errors": page_errors,
                }
            )
            continue
        if summary["batchId"] is None:
            summary["batchId"] = manifest.get("batchId")
        result_path = results / result_file_name(manifest)
        errors, item_count = _check_result(manifest, result_path=result_path)
        try:
            result_rel = result_path.relative_to(base).as_posix()
        except ValueError:
            result_rel = result_path.as_posix()
        summary["pages"].append(
            {
                "pageKey": manifest["pageKey"],
                "pack": manifest["pack"],
                "groupIndex": manifest["groupIndex"],
                "page": manifest["page"],
                "result": result_rel,
                "status": "PASS" if not errors else "FAIL",
                "itemCount": item_count,
                "errors": errors,
            }
        )

    summary["pageCount"] = len(summary["pages"])
    summary["passCount"] = sum(
        1 for page in summary["pages"] if page["status"] == "PASS"
    )
    summary["failCount"] = summary["pageCount"] - summary["passCount"]
    for page in summary["pages"]:
        if page["status"] == "FAIL":
            summary["failures"].append(
                {
                    "file": page["result"] or "",
                    "pageKey": page["pageKey"],
                    "errors": page["errors"],
                }
            )
    summary["ok"] = summary["failCount"] == 0
    return summary


def build_pages_report(
    summary: Mapping[str, Any],
    *,
    batch_id: str | None = None,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    generated_at = fixed_time or datetime.now(timezone.utc).replace(
        microsecond=0
    ).isoformat().replace("+00:00", "Z")
    return {
        "schemaVersion": 1,
        "batchId": batch_id or summary.get("batchId"),
        "generatedAt": generated_at,
        "ok": bool(summary.get("ok")),
        "pageCount": summary.get("pageCount", 0),
        "passCount": summary.get("passCount", 0),
        "failCount": summary.get("failCount", 0),
        "pages": list(summary.get("pages", [])),
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="按页校验 B1 表情结果")
    parser.add_argument("--batch", default=str(DEFAULT_BATCH_DIR))
    parser.add_argument("--results", default=None)
    parser.add_argument("--out", default=None)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    summary = validate_face_pages(batch_dir=args.batch, results_dir=args.results)
    if args.out:
        write_json(
            Path(args.out),
            build_pages_report(summary, fixed_time=args.fixed_time),
        )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"validate pages: pages={summary['pageCount']} "
            f"pass={summary['passCount']} fail={summary['failCount']}"
        )
        for page in summary["pages"]:
            print(
                f"  {page['status']} {page['pageKey']} "
                f"({page['itemCount']} items) -> {page['result']}"
            )
            for message in page["errors"]:
                print(f"       - {message}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
