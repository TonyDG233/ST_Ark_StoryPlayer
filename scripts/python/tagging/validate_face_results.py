"""校验 R1 表情结果：只允许 ``items``、17 情绪枚举、眼/嘴状态与置信度。"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping

import argparse
import json
import math
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.face_batches import EMOTIONS, EYE_STATES, MOUTH_STATES  # noqa: E402

DEFAULT_FACE_DIR = Path("reference/tagging_work/face")
DEFAULT_RESULTS_DIR = Path("reference/tagging_work/face/results")


class FaceValidationError(ValueError):
    """无法继续校验的输入错误。"""


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _manifest_paths(face_dir: Path) -> list[Path]:
    paths = set(face_dir.glob("*.manifest.json"))
    paths.update(face_dir.glob("*/manifest.json"))
    root_manifest = face_dir / "manifest.json"
    return sorted(path for path in paths if path != root_manifest)


def discover_manifests(face_dir: str | Path) -> list[tuple[Path, dict[str, Any]]]:
    base = Path(face_dir)
    manifests: list[tuple[Path, dict[str, Any]]] = []
    if not base.is_dir():
        return manifests
    for path in _manifest_paths(base):
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        if isinstance(payload, dict):
            manifests.append((path, payload))
    return manifests


def _result_files(results_path: Path) -> list[Path]:
    if results_path.is_file():
        return [results_path]
    if not results_path.is_dir():
        return []
    return sorted(
        (
            path
            for path in results_path.rglob("*.json")
            if "manifest" not in path.name and path.name != "alias_anchors.json"
        ),
        key=lambda item: item.as_posix(),
    )


def _group_key(pack: object, group_index: object) -> tuple[str, int] | None:
    if not isinstance(pack, str) or not pack:
        return None
    if not isinstance(group_index, int) or isinstance(group_index, bool):
        return None
    return pack, group_index


def expected_targets(
    manifests: list[tuple[Path, Mapping[str, Any]]],
) -> tuple[dict[tuple[str, int], dict[str, Any]], list[str]]:
    expected: dict[tuple[str, int], dict[str, Any]] = {}
    errors: list[str] = []
    for path, manifest in manifests:
        file_name = path.as_posix()
        key = _group_key(manifest.get("pack"), manifest.get("groupIndex"))
        if key is None:
            errors.append(f"{file_name}: pack/groupIndex 非法")
            continue
        if key in expected:
            errors.append(f"{file_name}: group 重复 {key[0]}|g{key[1]}")
            continue
        items = manifest.get("items")
        if not isinstance(items, list) or not items:
            errors.append(f"{file_name}: items 必须是非空数组")
            continue
        if manifest.get("singleSprite") is not False:
            errors.append(f"{file_name}: singleSprite 必须为 false")
        image = manifest.get("image")
        if not isinstance(image, str) or not image:
            errors.append(f"{file_name}: image 必须是非空字符串")
        crop = manifest.get("crop")
        if not isinstance(crop, Mapping):
            errors.append(f"{file_name}: crop 必须是对象")
        ids: list[str] = []
        for item in items:
            if not isinstance(item, Mapping):
                errors.append(f"{file_name}: items 条目必须是对象")
                continue
            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id:
                errors.append(f"{file_name}: items 条目缺少 id")
                continue
            if item.get("role") not in {"base", "diff"}:
                errors.append(f"{file_name}: {item_id} role 非法")
            if not isinstance(item.get("sprite"), str) or not item.get("sprite"):
                errors.append(f"{file_name}: {item_id} sprite 非法")
            diff = item.get("diff")
            if diff is not None and not isinstance(diff, str):
                errors.append(f"{file_name}: {item_id} diff 必须是字符串或 null")
            if not isinstance(item.get("alias"), str):
                errors.append(f"{file_name}: {item_id} alias 必须是字符串")
            cell_index = item.get("cellIndex")
            if not isinstance(cell_index, int) or isinstance(cell_index, bool):
                errors.append(f"{file_name}: {item_id} cellIndex 必须是整数")
            prior = item.get("emotionPrior")
            if not isinstance(prior, list) or not all(
                isinstance(value, str) for value in prior
            ):
                errors.append(f"{file_name}: {item_id} emotionPrior 必须是字符串数组")
            ids.append(item_id)
        if len(ids) != len(set(ids)):
            errors.append(f"{file_name}: items id 重复")
        expected[key] = {
            "manifest": file_name,
            "ids": set(ids),
            "itemCount": len(ids),
        }
    return expected, errors


def _check_item(item: Mapping[str, Any]) -> list[str]:
    errors: list[str] = []
    emotion = item.get("emotion")
    if emotion not in EMOTIONS:
        errors.append(f"emotion 非法：{emotion!r}")
    eyes = item.get("eyes")
    if eyes not in EYE_STATES:
        errors.append(f"eyes 非法：{eyes!r}")
    mouth = item.get("mouth")
    if mouth not in MOUTH_STATES:
        errors.append(f"mouth 非法：{mouth!r}")
    secondary = item.get("secondaryEmotion")
    if secondary is not None and secondary not in EMOTIONS:
        errors.append(f"secondaryEmotion 非法：{secondary!r}")
    confidence = item.get("confidence")
    if (
        isinstance(confidence, bool)
        or not isinstance(confidence, (int, float))
        or not math.isfinite(float(confidence))
        or not 0 <= float(confidence) <= 1
    ):
        errors.append(f"confidence 必须是 [0,1] 数值：{confidence!r}")
    visual_cue = item.get("visualCue")
    if not isinstance(visual_cue, str) or not visual_cue.strip():
        errors.append("visualCue 不能为空")
    return errors


def validate_face_results(
    *,
    face_dir: str | Path = DEFAULT_FACE_DIR,
    results_dir: str | Path = DEFAULT_RESULTS_DIR,
) -> dict[str, Any]:
    manifests = discover_manifests(face_dir)
    results_base = Path(results_dir)
    summary: dict[str, Any] = {
        "ok": True,
        "manifestCount": len(manifests),
        "groupCount": 0,
        "expectedCount": 0,
        "checkedCount": 0,
        "resultFiles": 0,
        "failures": [],
    }
    if not manifests:
        summary["ok"] = False
        summary["failures"].append(
            {"file": str(face_dir), "groupId": None, "errors": ["未找到 manifest"]}
        )
        return summary

    expected, errors = expected_targets(manifests)
    summary["groupCount"] = len(expected)
    summary["expectedCount"] = sum(item["itemCount"] for item in expected.values())
    for message in errors:
        summary["failures"].append({"file": "", "groupId": None, "errors": [message]})

    files = _result_files(results_base)
    if not files:
        summary["ok"] = False
        summary["failures"].append(
            {
                "file": str(results_base),
                "groupId": None,
                "errors": ["results 目录/文件不存在或没有结果 JSON"],
            }
        )
        return summary

    seen: dict[str, str] = {}
    seen_groups: dict[tuple[str, int], str] = {}
    for path in files:
        summary["resultFiles"] += 1
        try:
            payload = read_json(path)
        except (OSError, ValueError) as error:
            summary["failures"].append(
                {"file": path.as_posix(), "groupId": None, "errors": [f"无法读取 JSON：{error}"]}
            )
            continue
        if not isinstance(payload, Mapping):
            summary["failures"].append(
                {"file": path.as_posix(), "groupId": None, "errors": ["顶层必须是对象"]}
            )
            continue
        if "cells" in payload:
            summary["failures"].append(
                {
                    "file": path.as_posix(),
                    "groupId": None,
                    "errors": ["禁止 cells，R1 结果只允许 items"],
                }
            )
            continue
        key = _group_key(payload.get("pack"), payload.get("groupIndex"))
        if key is None:
            summary["failures"].append(
                {"file": path.as_posix(), "groupId": None, "errors": ["pack/groupIndex 非法"]}
            )
            continue
        group_id = f"{key[0]}|g{key[1]}"
        if key not in expected:
            summary["failures"].append(
                {"file": path.as_posix(), "groupId": group_id, "errors": ["group 不在 manifest 中"]}
            )
            continue
        if key in seen_groups:
            summary["failures"].append(
                {
                    "file": path.as_posix(),
                    "groupId": group_id,
                    "errors": [f"group 结果重复（已在 {seen_groups[key]}）"],
                }
            )
            continue
        seen_groups[key] = path.as_posix()
        pose_state = payload.get("poseState")
        if pose_state is not None and not isinstance(pose_state, str):
            summary["failures"].append(
                {"file": path.as_posix(), "groupId": group_id, "errors": ["poseState 必须是字符串或 null"]}
            )
        items = payload.get("items")
        if not isinstance(items, list):
            summary["failures"].append(
                {"file": path.as_posix(), "groupId": group_id, "errors": ["items 必须是数组"]}
            )
            continue
        expected_ids = expected[key]["ids"]
        for item in items:
            summary["checkedCount"] += 1
            if not isinstance(item, Mapping):
                summary["failures"].append(
                    {"file": path.as_posix(), "groupId": group_id, "errors": ["item 必须是对象"]}
                )
                continue
            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id:
                summary["failures"].append(
                    {"file": path.as_posix(), "groupId": group_id, "errors": ["item 缺少 id"]}
                )
                continue
            if item_id not in expected_ids:
                summary["failures"].append(
                    {
                        "file": path.as_posix(),
                        "groupId": group_id,
                        "errors": [f"多出 id：{item_id}"],
                    }
                )
            if item_id in seen:
                summary["failures"].append(
                    {
                        "file": path.as_posix(),
                        "groupId": group_id,
                        "errors": [f"id 重复：{item_id}（已在 {seen[item_id]}）"],
                    }
                )
                continue
            seen[item_id] = path.as_posix()
            item_errors = _check_item(item)
            if item_errors:
                summary["failures"].append(
                    {"file": path.as_posix(), "groupId": group_id, "errors": [f"{item_id}: {message}" for message in item_errors]}
                )
        missing = sorted(expected_ids - set(seen))
        for item_id in missing:
            summary["failures"].append(
                {
                    "file": "",
                    "groupId": group_id,
                    "errors": [f"缺少 id：{item_id}"],
                }
            )

    for key, meta in expected.items():
        if key not in seen_groups:
            summary["failures"].append(
                {
                    "file": "",
                    "groupId": f"{key[0]}|g{key[1]}",
                    "errors": [f"缺少 group 结果：{meta['manifest']}"],
                }
            )

    if summary["failures"]:
        summary["ok"] = False
    return summary


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="校验 R1 表情批次结果")
    parser.add_argument("--face", default=str(DEFAULT_FACE_DIR))
    parser.add_argument("--results", default=str(DEFAULT_RESULTS_DIR))
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    summary = validate_face_results(face_dir=args.face, results_dir=args.results)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"validate face: manifests={summary['manifestCount']} "
            f"groups={summary['groupCount']} expected={summary['expectedCount']} "
            f"checked={summary['checkedCount']} files={summary['resultFiles']} "
            f"failed={len(summary['failures'])}"
        )
        for failure in summary["failures"]:
            print(f"  FAIL {failure['file'] or '-'} [{failure['groupId'] or '-'}]")
            for message in failure["errors"]:
                print(f"       - {message}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
