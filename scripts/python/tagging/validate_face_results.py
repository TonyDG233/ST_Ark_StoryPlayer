"""校验最终打标规范的面部结果：只允许 ``items``、13 核心情绪与 10 项字段。

规则真源见 ``docs/DATA_SCHEMAS.md`` 的「最终打标规范」章节：
- ``coreEmotion`` 13 词锁定；``faceOccluded=true`` 时 ``coreEmotion=null``；
- ``nuanceTags`` 2–4 个，只写情绪/神态/语气微调，拒绝纯五官解剖；
- ``usageContexts`` 1–2 个，拒绝废话与单次事件，必须抽象为可复用 RP 情景；
- ``evidenceSource`` 十一枚举（含无 alias 的 ``visual+ref+script``）与置信度分段；``<0.70`` 视为缺证据；
- 证据下限按**当前 sprite 单条目**判定：仅该 sprite 有 alias 才要求 ``alias``，
  仅该 sprite ``scriptHitCount>0`` 才要求 ``script``，仅该 sprite 有 ``imageIssues``
  才允许 ``faceOccluded:true`` 豁免；``refband`` 仍是组/页级共享信号；
- 允许可选 ``inheritedFromGroup``（非负整数），供组继承结果使用；
- 允许可选 ``reviewStatus``（``auto``/``verified``，默认 ``auto``）；
- 结果文件只允许 ``pack/groupIndex/items``，禁止 ``cells``。
"""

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

from tagging.face_batches import (  # noqa: E402
    CONFIDENCE_BANDS,
    EMOTIONS,
    EVIDENCE_SOURCES,
    EYE_STATES,
    MOUTH_STATES,
    NUANCE_TAG_RANGE,
    USAGE_CONTEXT_RANGE,
    is_anatomy_only_nuance,
    is_generic_usage_context,
)
from tagging.review import REVIEW_STATUSES  # noqa: E402

DEFAULT_FACE_DIR = Path("reference/tagging_tasks/portrait_face/batches")
DEFAULT_RESULTS_DIR = Path("reference/tagging_tasks/portrait_face/batches/results")
ALLOWED_RESULT_KEYS = frozenset({"pack", "groupIndex", "items", "schemaVersion"})
LEGACY_ITEM_KEYS = ("emotion", "secondaryEmotion")
_MISSING = object()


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
            if "manifest" not in path.name
            and path.name != "alias_anchors.json"
            and "pose" not in path.relative_to(results_path).parts[:-1]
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
        item_meta: dict[str, dict[str, Any]] = {}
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
            script_hits = item.get("scriptHitCount")
            if script_hits is not None and (
                isinstance(script_hits, bool)
                or not isinstance(script_hits, int)
                or script_hits < 0
            ):
                errors.append(f"{file_name}: {item_id} scriptHitCount 必须是非负整数")
            image_issues = item.get("imageIssues")
            if image_issues is not None and not isinstance(image_issues, list):
                errors.append(f"{file_name}: {item_id} imageIssues 必须是数组")
            ids.append(item_id)
            item_meta[item_id] = {
                "sprite": item.get("sprite"),
                "alias": item.get("alias") if isinstance(item.get("alias"), str) else "",
                "scriptHitCount": (
                    script_hits
                    if isinstance(script_hits, int) and not isinstance(script_hits, bool)
                    else 0
                ),
                "imageIssues": image_issues if isinstance(image_issues, list) else [],
            }
        if len(ids) != len(set(ids)):
            errors.append(f"{file_name}: items id 重复")
        expected[key] = {
            "manifest": file_name,
            "ids": set(ids),
            "itemCount": len(ids),
            "hasRefband": manifest_has_refband(manifest),
            "items": item_meta,
        }
    return expected, errors


def _string_list_errors(
    value: object, *, label: str, minimum: int, maximum: int
) -> list[str]:
    errors: list[str] = []
    if not isinstance(value, list):
        return [f"{label} 必须是数组"]
    if len(value) < minimum or len(value) > maximum:
        errors.append(f"{label} 必须包含 {minimum}–{maximum} 项（当前 {len(value)}）")
    strings = [item for item in value if isinstance(item, str) and item.strip()]
    if len(strings) != len(value):
        errors.append(f"{label} 必须是非空字符串数组")
    if len(set(strings)) != len(strings):
        errors.append(f"{label} 不得重复")
    return errors


def _confidence_errors(source: str, confidence: object) -> list[str]:
    if (
        isinstance(confidence, bool)
        or not isinstance(confidence, (int, float))
        or not math.isfinite(float(confidence))
    ):
        return [f"confidence 必须是有限数值：{confidence!r}"]
    band = CONFIDENCE_BANDS.get(source)
    if band is None:
        return []
    low, high = band
    value = float(confidence)
    if value < low or value > high:
        return [
            f"confidence 与 evidenceSource={source} 不匹配：应在 {low:.2f}–{high:.2f}"
            f"（当前 {value:.2f}；<0.70 属缺证据，禁止提交）"
        ]
    return []


def _evidence_tokens(source: object) -> set[str]:
    if not isinstance(source, str) or not source:
        return set()
    return {token for token in source.split("+") if token}


def manifest_has_refband(manifest: Mapping[str, Any]) -> bool:
    """组/页级参考带是否存在（``refband`` 或旧 manifest 的 ``refBandPath``）。"""
    for key in ("refband", "refBandPath"):
        value = manifest.get(key)
        if isinstance(value, str) and value:
            return True
        if isinstance(value, Mapping) and (value.get("image") or value.get("provenance")):
            return True
    return False


def occlusion_errors(
    item: Mapping[str, Any], *, sprite_has_issue: bool
) -> list[str]:
    """半遮面规则：true 仅限双眼+嘴同时 occluded，或**当前 sprite**有 imageIssues。"""
    errors: list[str] = []
    occluded = item.get("faceOccluded")
    eyes = item.get("eyes")
    mouth = item.get("mouth")
    core = item.get("coreEmotion", _MISSING)
    if not isinstance(occluded, bool):
        return errors
    both_occluded = eyes == "occluded" and mouth == "occluded"
    if occluded:
        if not both_occluded and not sprite_has_issue:
            errors.append(
                "faceOccluded=true 仅当 eyes/mouth 同时为 occluded 或当前 sprite 有 imageIssues"
                "（仅遮眼/仅遮嘴应判 false 并给出 13 词之一）"
            )
        if core is not None:
            errors.append("faceOccluded=true 时 coreEmotion 必须为 null")
    else:
        if both_occluded:
            errors.append("faceOccluded=false 时禁止 eyes/mouth 同时为 occluded")
        if core not in EMOTIONS:
            errors.append(f"faceOccluded=false 时 coreEmotion 必须是 13 词之一：{core!r}")
    return errors


def evidence_lower_bound_errors(
    item: Mapping[str, Any],
    *,
    has_refband: bool,
    sprite_has_alias: bool,
    sprite_script_hits: int,
    sprite_has_issue: bool,
) -> list[str]:
    """无异常且未遮面时，当前 sprite 的 refband/script/alias 信号必须进入证据。"""
    if sprite_has_issue or item.get("faceOccluded") is not False:
        return []
    if item.get("evidenceSource") == "human":
        return []
    tokens = _evidence_tokens(item.get("evidenceSource"))
    if not tokens:
        return []
    required: list[str] = []
    if has_refband:
        required.append("ref")
    if sprite_script_hits > 0:
        required.append("script")
    if sprite_has_alias:
        required.append("alias")
    missing = [token for token in required if token not in tokens]
    if not missing:
        return []
    return [
        "evidenceSource 缺必需证据 "
        f"{'/'.join(missing)}（当前 sprite 的 refband/scriptHitCount/alias 已提供，"
        "禁止无故降级为 visual）"
    ]


def _check_item(item: Mapping[str, Any]) -> list[str]:
    errors: list[str] = []
    for legacy in LEGACY_ITEM_KEYS:
        if legacy in item:
            errors.append(f"旧字段 {legacy} 已废弃：改用 coreEmotion/faceOccluded/nuanceTags")

    occluded = item.get("faceOccluded", _MISSING)
    if not isinstance(occluded, bool):
        errors.append(f"faceOccluded 必须是布尔值：{occluded!r}")
        occluded = None

    core = item.get("coreEmotion", _MISSING)
    if core is _MISSING:
        errors.append("缺少字段 coreEmotion")
    elif occluded is True:
        if core is not None:
            errors.append("faceOccluded=true 时 coreEmotion 必须为 null")
    elif occluded is False:
        if core not in EMOTIONS:
            errors.append(f"coreEmotion 非法：{core!r}（必须是 13 词之一）")
    elif core is not None and core not in EMOTIONS:
        errors.append(f"coreEmotion 非法：{core!r}（必须是 13 词之一或 null）")

    errors.extend(
        _string_list_errors(
            item.get("nuanceTags"),
            label="nuanceTags",
            minimum=NUANCE_TAG_RANGE[0],
            maximum=NUANCE_TAG_RANGE[1],
        )
    )
    nuance = item.get("nuanceTags")
    if isinstance(nuance, list):
        if core is not _MISSING and core in nuance:
            errors.append("nuanceTags 不得重复 coreEmotion")
        for tag in nuance:
            if isinstance(tag, str) and is_anatomy_only_nuance(tag):
                errors.append(
                    f"nuanceTags 不得写纯五官解剖：{tag!r}"
                    "（眉/眼/睑/唇/嘴角/下颌/瞳孔/睫毛/鼻/脸等移入 visualCue）"
                )

    eyes = item.get("eyes")
    if not isinstance(eyes, str) or eyes not in EYE_STATES:
        errors.append(
            f"eyes 非法：{eyes!r}（必须是 {'/'.join(EYE_STATES)}，不得为 null）"
        )

    mouth = item.get("mouth")
    if not isinstance(mouth, str) or mouth not in MOUTH_STATES:
        errors.append(
            f"mouth 非法：{mouth!r}（必须是 {'/'.join(MOUTH_STATES)}，不得为 null）"
        )

    if occluded is False and eyes == "occluded" and mouth == "occluded":
        errors.append(
            "faceOccluded=false 时禁止 eyes/mouth 同时为 occluded"
            "（仅遮眼或仅遮嘴应如实记录被遮部位）"
        )

    usage_errors = _string_list_errors(
        item.get("usageContexts"),
        label="usageContexts",
        minimum=USAGE_CONTEXT_RANGE[0],
        maximum=USAGE_CONTEXT_RANGE[1],
    )
    errors.extend(usage_errors)
    usage = item.get("usageContexts")
    if isinstance(usage, list):
        for context in usage:
            if isinstance(context, str) and is_generic_usage_context(context):
                errors.append(
                    f"usageContexts 必须是可复用 RP 触发情景，禁止废话或单次事件：{context!r}"
                )

    inherited = item.get("inheritedFromGroup", _MISSING)
    if inherited is not _MISSING:
        if isinstance(inherited, bool) or not isinstance(inherited, int) or inherited < 0:
            errors.append(f"inheritedFromGroup 必须是非负整数：{inherited!r}")

    review = item.get("reviewStatus", _MISSING)
    if review is not _MISSING and review not in REVIEW_STATUSES:
        errors.append(
            f"reviewStatus 非法：{review!r}（允许 {'/'.join(REVIEW_STATUSES)}）"
        )

    source = item.get("evidenceSource")
    if source not in EVIDENCE_SOURCES:
        errors.append(
            f"evidenceSource 非法：{source!r}（允许 {'/'.join(EVIDENCE_SOURCES)}）"
        )
    else:
        errors.extend(_confidence_errors(source, item.get("confidence")))

    visual_cue = item.get("visualCue")
    if not isinstance(visual_cue, str) or not visual_cue.strip():
        errors.append("visualCue 不能为空")
    return errors


def item_errors(item: Mapping[str, Any]) -> list[str]:
    """单条表情标注的字段错误；供按页校验复用同一口径。"""
    return _check_item(item)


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
                    "errors": ["禁止 cells：最终结果只允许 items"],
                }
            )
            continue
        extra = sorted(set(payload) - ALLOWED_RESULT_KEYS)
        if extra:
            summary["failures"].append(
                {
                    "file": path.as_posix(),
                    "groupId": None,
                    "errors": [f"禁止多余顶层字段：{extra}（只允许 pack/groupIndex/items）"],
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
            meta = expected[key]["items"].get(item_id)
            sprite_has_issue = bool(
                meta and isinstance(meta.get("imageIssues"), list) and meta["imageIssues"]
            )
            item_errors = _check_item(item)
            item_errors.extend(
                occlusion_errors(item, sprite_has_issue=sprite_has_issue)
            )
            item_errors.extend(
                evidence_lower_bound_errors(
                    item,
                    has_refband=bool(expected[key]["hasRefband"]),
                    sprite_has_alias=bool(meta and meta.get("alias")),
                    sprite_script_hits=int(meta.get("scriptHitCount") or 0)
                    if meta
                    else 0,
                    sprite_has_issue=sprite_has_issue,
                )
            )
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
    parser = argparse.ArgumentParser(description="校验最终打标规范的面部结果")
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
