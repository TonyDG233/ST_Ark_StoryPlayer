"""按差分序号结构继承同包 group 0 的面部结果。

同一 ``pack`` 下把各 group 的 sprite 归一成 ``base`` / ``N``（``base$1`` 与
``base$2`` 都→ ``base``；``1$1`` / ``1$2`` 都→ ``1``）。集合完全一致即结构对齐，
由 ``group 0`` 继承全部表情字段，写 ``inheritedFromGroup: 0``，保留目标
``groupIndex`` 与四维状态；序号不对齐则跳过，回退独立打标。

- 不再使用像素 ``MAE`` 门槛；结构对齐是唯一继承条件。
- 目标文件里 ``reviewStatus=verified`` 或 ``evidenceSource=human`` 的人工条目不会被覆盖。
- ``data/overrides/`` 的人工补丁在继承后最后覆盖，并默认标记 ``reviewStatus=verified``。
- 只读 manifest / 已有结果，不调用 VLM；输出默认覆盖 ``{pack}_g{group}.json``。
"""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.review import is_human_protected  # noqa: E402

DEFAULT_FACE_DIR = Path("reference/tagging_tasks/portrait_face/batches")
DEFAULT_RESULTS_DIR = Path("reference/tagging_tasks/portrait_face/batches/results")
DEFAULT_OVERRIDES_DIR = Path("data/overrides")
BASE_TOKEN = "base"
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
_OVERRIDE_CONTAINER_KEYS = ("items", "overrides", "faceItems", "faceOverrides")


class InheritanceError(ValueError):
    """无法继续的 manifest/结果错误。"""


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def normalize_sprite_key(pack: str, sprite: str) -> str:
    """把 ``pack$1`` / ``pack$2`` 归为 ``base``，``N$1`` / ``N$2`` 归为 ``N``。"""
    token = sprite.strip().lower()
    pack_key = pack.strip().lower()
    if token.startswith(pack_key):
        token = token[len(pack_key) :]
    token = token.lstrip("#")
    head = token.split("$", 1)[0].lstrip("#")
    if not head or head == pack_key:
        return BASE_TOKEN
    return head


def _manifest_paths(face_dir: Path) -> list[Path]:
    paths = set(face_dir.glob("*.manifest.json"))
    paths.update(face_dir.glob("*/manifest.json"))
    root_manifest = face_dir / "manifest.json"
    return sorted(path for path in paths if path != root_manifest)


def discover_manifests(face_dir: str | Path) -> list[tuple[Path, Mapping[str, Any]]]:
    base = Path(face_dir)
    manifests: list[tuple[Path, Mapping[str, Any]]] = []
    if not base.is_dir():
        return manifests
    for path in _manifest_paths(base):
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        if isinstance(payload, Mapping):
            manifests.append((path, payload))
    return manifests


def _group_manifests(
    manifests: Sequence[tuple[Path, Mapping[str, Any]]],
) -> dict[str, dict[int, tuple[Path, Mapping[str, Any]]]]:
    grouped: dict[str, dict[int, tuple[Path, Mapping[str, Any]]]] = defaultdict(dict)
    for path, manifest in manifests:
        pack = manifest.get("pack")
        group_index = manifest.get("groupIndex")
        if not isinstance(pack, str) or not pack:
            continue
        if not isinstance(group_index, int) or isinstance(group_index, bool):
            continue
        grouped[pack][group_index] = (path, manifest)
    return dict(grouped)


def _manifest_items(manifest: Mapping[str, Any], *, label: str) -> list[Mapping[str, Any]]:
    items = manifest.get("items")
    if not isinstance(items, list) or not items:
        raise InheritanceError(f"manifest 缺少 items：{label}")
    only_mappings = [item for item in items if isinstance(item, Mapping)]
    if len(only_mappings) != len(items):
        raise InheritanceError(f"manifest 条目必须是对象：{label}")
    return only_mappings


def _index_by_signature(
    pack: str, items: Sequence[Mapping[str, Any]], *, label: str
) -> tuple[dict[str, Mapping[str, Any]], list[str]]:
    """按归一 sprite 建索引；返回 ``(index, 重复 token)``。"""
    index: dict[str, Mapping[str, Any]] = {}
    duplicates: list[str] = []
    for position, item in enumerate(items):
        sprite = item.get("sprite")
        if not isinstance(sprite, str) or not sprite.strip():
            raise InheritanceError(f"{label} 第 {position} 条缺少 sprite")
        token = normalize_sprite_key(pack, sprite)
        if token in index:
            duplicates.append(token)
            continue
        index[token] = item
    return index, sorted(set(duplicates))


def structure_signature(
    pack: str, items: Sequence[Mapping[str, Any]], *, label: str = "-"
) -> tuple[str, ...]:
    index, duplicates = _index_by_signature(pack, items, label=label)
    if duplicates:
        raise InheritanceError(f"{label} sprite 结构重复：{duplicates}")
    return tuple(sorted(index))


def signature_label(signature: Sequence[str]) -> str:
    return "|".join(signature) if signature else "-"


def _result_path(results_dir: Path, pack: str, group_index: int) -> Path:
    return results_dir / f"{pack}_g{group_index}.json"


def _source_items(
    results_dir: Path, pack: str, group_index: int
) -> list[Mapping[str, Any]]:
    path = _result_path(results_dir, pack, group_index)
    if not path.is_file():
        raise InheritanceError(f"主组结果不存在：{path}")
    payload = read_json(path)
    if not isinstance(payload, Mapping):
        raise InheritanceError(f"主组结果顶层不是对象：{path}")
    items = payload.get("items")
    if not isinstance(items, list):
        raise InheritanceError(f"主组结果缺少 items：{path}")
    return [item for item in items if isinstance(item, Mapping)]


def _existing_items(
    results_dir: Path, pack: str, group_index: int
) -> list[Mapping[str, Any]]:
    path = _result_path(results_dir, pack, group_index)
    if not path.is_file():
        return []
    try:
        payload = read_json(path)
    except (OSError, ValueError):
        return []
    if not isinstance(payload, Mapping):
        return []
    items = payload.get("items")
    if not isinstance(items, list):
        return []
    return [item for item in items if isinstance(item, Mapping)]


def _override_entries(
    payload: Any,
    pack: str | None = None,
    group_index: int | None = None,
) -> list[tuple[str, int, Mapping[str, Any]]]:
    """递归读取人工补丁条目；支持 ``items`` 与 ``overrides`` 两种外壳。"""
    found: list[tuple[str, int, Mapping[str, Any]]] = []
    if isinstance(payload, Mapping):
        container_pack = payload.get("pack")
        container_pack = container_pack if isinstance(container_pack, str) else pack
        container_group = payload.get("groupIndex")
        if not isinstance(container_group, int) or isinstance(container_group, bool):
            container_group = group_index
        for key in _OVERRIDE_CONTAINER_KEYS:
            entries = payload.get(key)
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, Mapping):
                    continue
                if key == "items" and isinstance(entry.get("id"), str):
                    entry_pack = entry.get("pack", container_pack)
                    entry_group = entry.get("groupIndex", container_group)
                    if (
                        isinstance(entry_pack, str)
                        and entry_pack
                        and isinstance(entry_group, int)
                        and not isinstance(entry_group, bool)
                    ):
                        found.append((entry_pack, entry_group, entry))
                    continue
                found.extend(
                    _override_entries(entry, container_pack, container_group)
                )
    elif isinstance(payload, list):
        for entry in payload:
            found.extend(_override_entries(entry, pack, group_index))
    return found


def load_face_overrides(
    overrides_dir: str | Path | None,
) -> dict[tuple[str, int, str], Mapping[str, Any]]:
    """读取 ``data/overrides/*.json`` 中带 ``pack/groupIndex/id`` 的面部补丁。"""
    index: dict[tuple[str, int, str], Mapping[str, Any]] = {}
    if overrides_dir is None:
        return index
    base = Path(overrides_dir)
    if not base.is_dir():
        return index
    for path in sorted(base.glob("*.json"), key=lambda item: item.name.lower()):
        try:
            payload = read_json(path)
        except (OSError, ValueError):
            continue
        for pack, group_index, item in _override_entries(payload):
            index[(pack, group_index, item["id"])] = item
    return index


def inherit_group(
    *,
    pack: str,
    group_index: int,
    source_group: int,
    manifest: Mapping[str, Any],
    source_manifest: Mapping[str, Any],
    results_dir: Path,
    existing_items: Sequence[Mapping[str, Any]] | None = None,
    overrides: Mapping[tuple[str, int, str], Mapping[str, Any]] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    source_items = _source_items(results_dir, pack, source_group)
    source_manifest_items = _manifest_items(
        source_manifest, label=f"{pack}:g{source_group}"
    )
    source_manifest_index, source_duplicates = _index_by_signature(
        pack, source_manifest_items, label=f"{pack}:g{source_group}"
    )
    if source_duplicates:
        raise InheritanceError(
            f"{pack}:g{source_group} sprite 结构重复：{source_duplicates}"
        )
    source_results_by_id = {
        item.get("id"): item
        for item in source_items
        if isinstance(item.get("id"), str)
    }
    source_index: dict[str, Mapping[str, Any]] = {}
    for token, manifest_item in source_manifest_index.items():
        result = source_results_by_id.get(manifest_item.get("id"))
        if result is None:
            raise InheritanceError(
                f"主组结果缺少 id={manifest_item.get('id')!r}：{pack} g{source_group}"
            )
        source_index[token] = result
    target_items = _manifest_items(
        manifest, label=f"{pack}:g{group_index}"
    )
    target_index, target_duplicates = _index_by_signature(
        pack, target_items, label=f"{pack}:g{group_index}"
    )
    if target_duplicates:
        raise InheritanceError(
            f"{pack}:g{group_index} sprite 结构重复：{target_duplicates}"
        )
    if set(target_index) != set(source_index):
        raise InheritanceError(
            "结构不对齐："
            f"target={signature_label(sorted(target_index))} "
            f"source={signature_label(sorted(source_index))}"
        )

    existing_by_id = {
        item.get("id"): item
        for item in existing_items or ()
        if isinstance(item.get("id"), str)
    }
    override_index = overrides or {}
    items: list[dict[str, Any]] = []
    preserved_ids: list[str] = []
    for position, target in enumerate(target_items):
        target_id = target.get("id")
        if not isinstance(target_id, str) or not target_id:
            raise InheritanceError(
                f"目标条目缺少 id：{pack} g{group_index} #{position}"
            )
        sprite = target.get("sprite")
        token = normalize_sprite_key(pack, sprite) if isinstance(sprite, str) else ""
        source = source_index.get(token)
        if source is None:
            raise InheritanceError(
                f"主组缺少 sprite={sprite!r} 的结果：{pack} g{source_group}"
            )
        missing = [field for field in ANNOTATION_FIELDS if field not in source]
        if missing:
            raise InheritanceError(
                f"主组 {source.get('id')!r} 缺少字段 {missing}：{pack} g{source_group}"
            )
        item: dict[str, Any] = {"id": target_id}
        for field in ANNOTATION_FIELDS:
            item[field] = source[field]
        item["inheritedFromGroup"] = source_group

        existing = existing_by_id.get(target_id)
        if existing is not None and is_human_protected(existing):
            item = dict(existing)
            preserved_ids.append(target_id)

        patch = override_index.get((pack, group_index, target_id))
        if patch is not None:
            for key, value in patch.items():
                if key not in {"id", "pack", "groupIndex"}:
                    item[key] = value
            item.setdefault("reviewStatus", "verified")
        items.append(item)
    return {"pack": pack, "groupIndex": group_index, "items": items}, preserved_ids


def apply_inheritance(
    *,
    face_dir: str | Path = DEFAULT_FACE_DIR,
    results_dir: str | Path = DEFAULT_RESULTS_DIR,
    out_dir: str | Path | None = None,
    overrides_dir: str | Path | None = DEFAULT_OVERRIDES_DIR,
) -> dict[str, Any]:
    face = Path(face_dir)
    results = Path(results_dir)
    output_base = Path(out_dir) if out_dir is not None else results
    manifests = discover_manifests(face)
    grouped = _group_manifests(manifests)
    overrides = load_face_overrides(overrides_dir)
    applied: list[dict[str, Any]] = []
    mismatched: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    preserved: list[dict[str, Any]] = []
    errors: list[str] = []
    candidate_count = 0
    if not face.is_dir():
        errors.append(f"face 目录不存在：{face}")
    for pack in sorted(grouped):
        groups = grouped[pack]
        if 0 not in groups or len(groups) < 2:
            continue
        candidate_count += len(groups) - 1
        _source_path, source_manifest = groups[0]
        try:
            _source_items(results, pack, 0)
            source_signature = structure_signature(
                pack,
                _manifest_items(source_manifest, label=f"{pack}:g0"),
                label=f"{pack}:g0",
            )
        except InheritanceError as error:
            skipped.append(
                {
                    "pack": pack,
                    "groupIndex": 0,
                    "reason": str(error),
                }
            )
            errors.append(f"{pack}:g0 {error}")
            continue
        for group_index in sorted(groups):
            if group_index == 0:
                continue
            _path, manifest = groups[group_index]
            try:
                target_items = _manifest_items(
                    manifest, label=f"{pack}:g{group_index}"
                )
                target_signature = structure_signature(
                    pack, target_items, label=f"{pack}:g{group_index}"
                )
            except InheritanceError as error:
                skipped.append(
                    {
                        "pack": pack,
                        "groupIndex": group_index,
                        "reason": str(error),
                    }
                )
                continue
            if target_signature != source_signature:
                mismatched.append(
                    {
                        "pack": pack,
                        "groupIndex": group_index,
                        "reason": "structure-mismatch",
                        "targetSignature": list(target_signature),
                        "sourceSignature": list(source_signature),
                    }
                )
                continue
            try:
                payload, preserved_ids = inherit_group(
                    pack=pack,
                    group_index=group_index,
                    source_group=0,
                    manifest=manifest,
                    source_manifest=source_manifest,
                    results_dir=results,
                    existing_items=_existing_items(results, pack, group_index),
                    overrides=overrides,
                )
            except InheritanceError as error:
                skipped.append(
                    {
                        "pack": pack,
                        "groupIndex": group_index,
                        "reason": str(error),
                    }
                )
                continue
            output = output_base / f"{pack}_g{group_index}.json"
            write_json(output, payload)
            applied.append(
                {
                    "pack": pack,
                    "groupIndex": group_index,
                    "inheritFaceFromGroup": 0,
                    "signature": signature_label(target_signature),
                    "output": output.as_posix(),
                    "itemCount": len(payload["items"]),
                    "preservedCount": len(preserved_ids),
                }
            )
            for item_id in preserved_ids:
                preserved.append(
                    {
                        "pack": pack,
                        "groupIndex": group_index,
                        "id": item_id,
                        "reason": "verified-or-human",
                    }
                )
    return {
        "ok": not errors,
        "manifestCount": candidate_count,
        "groupCount": sum(len(groups) for groups in grouped.values()),
        "applied": applied,
        "mismatched": mismatched,
        "preserved": preserved,
        "skipped": skipped,
        "errors": errors,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="按差分序号结构把 group 0 的面部结果继承到同包其它 group"
    )
    parser.add_argument("--face", default=str(DEFAULT_FACE_DIR))
    parser.add_argument("--results", default=str(DEFAULT_RESULTS_DIR))
    parser.add_argument("--out", default=None, help="输出目录，默认与 results 相同")
    parser.add_argument(
        "--overrides",
        default=str(DEFAULT_OVERRIDES_DIR),
        help="人工补丁目录，默认 data/overrides",
    )
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    summary = apply_inheritance(
        face_dir=args.face,
        results_dir=args.results,
        out_dir=args.out,
        overrides_dir=args.overrides,
    )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"group inheritance: candidates={summary['manifestCount']} "
            f"groups={summary['groupCount']} applied={len(summary['applied'])} "
            f"mismatched={len(summary['mismatched'])} "
            f"skipped={len(summary['skipped'])} errors={len(summary['errors'])}"
        )
        for item in summary["applied"]:
            print(
                f"  {item['pack']}:g{item['groupIndex']} <- g"
                f"{item['inheritFaceFromGroup']} signature={item['signature']} "
                f"items={item['itemCount']} preserved={item['preservedCount']} "
                f"-> {item['output']}"
            )
        for item in summary["mismatched"]:
            print(
                f"  MISMATCH {item['pack']}:g{item['groupIndex']} "
                f"target={signature_label(item['targetSignature'])} "
                f"source={signature_label(item['sourceSignature'])}"
            )
        for item in summary["skipped"]:
            print(f"  SKIP {item['pack']}:g{item['groupIndex']} {item['reason']}")
        for error in summary["errors"]:
            print(f"  ERROR {error}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
