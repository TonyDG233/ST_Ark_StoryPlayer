"""索引验收：契约 / 正文字段 / 体积 / 绝对路径 / 幂等复算 / override 优先级。

默认读取 ``reference/tagging_tasks/index`` 与 ``data/overrides``，也可用 CLI
参数覆盖。任何一项失败 ``exit 1``；``--json`` 输出机器可读摘要。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import argparse
import json
import re

from pydantic import ValidationError

from arkpipe import SCHEMA_VERSION
from arkpipe.index_build import (
    EMOTIONS,
    IDENTITY_KEY,
    KINDS,
    MAX_INDEX_BYTES,
    MODEL_FOR_KIND,
    PROVENANCE_VALUES,
    SourceVersionFile,
    build_index,
    canonical_json,
    deep_merge,
    find_forbidden_key,
    load_layer_dir,
    load_mappings_paths,
    load_stats,
    load_tag_cells,
    merge_layers,
)
from arkpipe.normalize import normalize_id
from arkpipe.paths import (
    default_batches_dir,
    default_bg_manifest,
    default_index_dir,
    default_mappings_dir,
    default_overrides_dir,
    default_results_dir,
    default_sprite_hubs,
    default_stats_path,
    iso_timestamp,
    sha256_hex,
)

REQUIRED_FILES = (
    "characters.json",
    "backgrounds.json",
    "audio.json",
    "stories.json",
    "source-version.json",
    "provenance.json",
)
_ABSOLUTE_PATH_RE = re.compile(r"(^|[^A-Za-z0-9_])[A-Za-z]:[\\/]")


def _iter_strings(obj: Any, path: str = "") -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    if isinstance(obj, str):
        out.append((path or "<root>", obj))
    elif isinstance(obj, dict):
        for key, value in obj.items():
            out.extend(_iter_strings(value, f"{path}.{key}" if path else str(key)))
    elif isinstance(obj, list):
        for index, value in enumerate(obj):
            out.extend(_iter_strings(value, f"{path}[{index}]"))
    return out


def _has_absolute_path(value: str) -> bool:
    if _ABSOLUTE_PATH_RE.search(value):
        return True
    if value.startswith("\\\\") or value.startswith("/"):
        return True
    return value.lower().startswith("file:")


def _contains(actual: Any, expected: Any) -> bool:
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return False
        return all(
            key in actual and _contains(actual[key], value)
            for key, value in expected.items()
        )
    if isinstance(expected, list):
        if not isinstance(actual, list):
            return False
        return all(item in actual for item in expected)
    return actual == expected


def _override_priority_self_check() -> list[str]:
    """内置合成 override：验证 human 覆盖 ai、ai 覆盖 auto。"""
    from arkpipe.index_build import Layer

    def layer(origin: str, value: str) -> Layer:
        current = Layer(origin=origin)
        current.items["characters"]["x"] = {"id": "x", "packs": [], "source": value}
        return current

    auto = layer("auto", "auto")
    ai = layer("ai", "ai")
    human = layer("human", "human")
    merged, provenance = merge_layers(auto, [ai, human])
    errors: list[str] = []
    if merged.items["characters"]["x"].get("source") != "human":
        errors.append("合成 override 未覆盖：human 未获胜")
    if provenance["characters"]["x"] != "human":
        errors.append("合成 override provenance 错误")
    check = deep_merge({"a": {"b": 1, "c": 2}}, {"a": {"b": 9}})
    if check != {"a": {"b": 9, "c": 2}}:
        errors.append("深合并不符合预期")
    return errors


def _verify_emotion_tags(
    documents: dict[str, Any], errors: list[str]
) -> dict[str, int]:
    """逐条校验 ``characters[].emotionTags`` 并统计 ai/human 分布。"""
    summary = {"entries": 0, "total": 0, "ai": 0, "human": 0, "unspecified": 0}
    document = documents.get("characters.json")
    if not isinstance(document, dict):
        return summary
    entries = document.get("characters")
    if not isinstance(entries, list):
        return summary
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        identity = entry.get("id")
        tags = entry.get("emotionTags")
        if not isinstance(tags, dict):
            continue
        if tags:
            summary["entries"] += 1
        for key, tag in tags.items():
            where = f"characters.emotionTags.{identity}.{key}"
            if not isinstance(key, str) or not key.strip():
                errors.append(f"{where} 键为空")
                continue
            if not isinstance(tag, dict):
                errors.append(f"{where} 不是对象")
                continue
            summary["total"] += 1
            source = tag.get("source")
            if source in ("ai", "human"):
                summary[source] += 1
            else:
                summary["unspecified"] += 1
                if source is not None:
                    errors.append(f"{where}.source 非法值：{source}")
            emotion = tag.get("emotion")
            if emotion not in EMOTIONS:
                errors.append(f"{where}.emotion 非法值：{emotion}")
            confidence = tag.get("confidence")
            if confidence is not None and (
                isinstance(confidence, bool)
                or not isinstance(confidence, (int, float))
                or not 0 <= float(confidence) <= 1
            ):
                errors.append(f"{where}.confidence 不在 0..1：{confidence}")
    return summary


def verify(index_dir: str | Path, *, stats_path: str | Path, mappings_dir: str | Path,
           sprite_hubs: str | Path, bg_manifest: str | Path | None,
           results_dir: str | Path | None, overrides_dir: str | Path | None,
           batches_dir: str | Path | None = None,
           expect_tags: bool = False) -> dict[str, Any]:
    base = Path(index_dir)
    errors: list[str] = []
    file_summaries: dict[str, Any] = {}
    documents: dict[str, Any] = {}

    for name in REQUIRED_FILES:
        path = base / name
        if not path.is_file():
            errors.append(f"缺少文件：{name}")
            continue
        size = path.stat().st_size
        file_summaries[name] = {"bytes": size, "sha256": ""}
        if size > MAX_INDEX_BYTES:
            errors.append(f"{name} 超过 5 MiB：{size} 字节")
            continue
        raw = path.read_bytes()
        file_summaries[name]["sha256"] = sha256_hex(raw)
        try:
            documents[name] = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            errors.append(f"{name} 不是合法 UTF-8 JSON：{exc}")

    for name, document in documents.items():
        if not isinstance(document, dict):
            errors.append(f"{name} 顶层不是对象")
            continue
        if document.get("schemaVersion") != SCHEMA_VERSION:
            errors.append(f"{name} schemaVersion != {SCHEMA_VERSION}")
        forbidden = find_forbidden_key(document)
        if forbidden:
            errors.append(f"{name} 含正文字段：{forbidden[:5]}")
        for where, value in _iter_strings(document):
            if _has_absolute_path(value):
                errors.append(f"{name}:{where} 含绝对路径：{value[:80]}")
                break

    for kind in KINDS:
        name = f"{kind}.json"
        document = documents.get(name)
        if document is None:
            continue
        try:
            MODEL_FOR_KIND[kind].model_validate(document)
        except ValidationError as exc:
            errors.append(f"{name} 契约校验失败：{exc.errors()[:3]}")

    emotion_summary = _verify_emotion_tags(documents, errors)
    if expect_tags and emotion_summary["total"] <= 0:
        errors.append("emotionTags 为空，但 --expect-tags 要求 > 0 条")

    version_document = documents.get("source-version.json")
    if version_document is not None:
        try:
            SourceVersionFile.model_validate(version_document)
        except ValidationError as exc:
            errors.append(f"source-version.json 契约校验失败：{exc.errors()[:3]}")

    provenance_document = documents.get("provenance.json")
    if provenance_document is not None:
        files = provenance_document.get("files")
        if not isinstance(files, dict):
            errors.append("provenance.json 缺少 files")
        else:
            for kind in KINDS:
                mapping = files.get(kind)
                if not isinstance(mapping, dict):
                    errors.append(f"provenance.json 缺少 {kind}")
                    continue
                for key, value in mapping.items():
                    if value not in PROVENANCE_VALUES:
                        errors.append(f"provenance.{kind}.{key} 非法值：{value}")
                document = documents.get(f"{kind}.json")
                if isinstance(document, dict):
                    entries = document.get(kind, [])
                    for entry in entries:
                        identity = entry.get(IDENTITY_KEY[kind])
                        if identity not in mapping:
                            errors.append(f"provenance.{kind} 缺少条目 {identity}")

    errors.extend(_override_priority_self_check())

    variables_path, containers_path = load_mappings_paths(mappings_dir)
    stats = load_stats(stats_path)
    built_at = None
    baseline = None
    if isinstance(version_document, dict):
        built_at = version_document.get("indexBuiltAt")
        local = version_document.get("local")
        if isinstance(local, dict):
            baseline = local.get("baselineResVersion")
    baseline_arg = str(baseline) if isinstance(baseline, str) and baseline else None
    rebuilt = build_index(
        stats=stats,
        sprite_hubs_path=sprite_hubs,
        variables_path=variables_path,
        container_index_path=containers_path,
        bg_manifest_path=bg_manifest,
        results_dir=results_dir,
        overrides_dir=overrides_dir,
        batches_dir=batches_dir,
        index_built_at=str(built_at) if isinstance(built_at, str) else iso_timestamp("epoch"),
        baseline_res_version=baseline_arg or "26-09-13-15-28-10-30688348",
    )
    differing: list[str] = []
    for name, payload in rebuilt.items():
        existing = base / name
        if not existing.is_file():
            differing.append(name)
            continue
        if existing.read_bytes() != payload:
            differing.append(name)
    if differing:
        errors.append(f"复算 SHA 不一致：{sorted(differing)}")

    human = load_layer_dir(overrides_dir, "human")
    for kind in KINDS:
        document = documents.get(f"{kind}.json")
        if not isinstance(document, dict):
            continue
        by_id = {
            entry.get(IDENTITY_KEY[kind]): entry
            for entry in document.get(kind, [])
            if isinstance(entry, dict)
        }
        for identity, patch in human.items[kind].items():
            target = by_id.get(identity)
            expected = (
                {key: value for key, value in patch.items() if key != "source"}
                if kind in {"characters", "backgrounds"}
                else patch
            )
            if target is None or not _contains(target, expected):
                errors.append(f"override 未生效：{kind}/{identity}")

    human_tags = load_tag_cells(overrides_dir, batches_dir, "human")
    if human_tags:
        characters_document = documents.get("characters.json")
        characters = (
            characters_document.get("characters", [])
            if isinstance(characters_document, dict)
            else []
        )
        by_character_id = {
            entry.get("id"): entry for entry in characters if isinstance(entry, dict)
        }
        for pack_id, sprite_tags in human_tags.items():
            identity = normalize_id(pack_id)
            entry = by_character_id.get(identity)
            emitted = entry.get("emotionTags") if isinstance(entry, dict) else None
            for sprite_key, tag in sprite_tags.items():
                actual = (
                    emitted.get(sprite_key) if isinstance(emitted, dict) else None
                )
                if (
                    not isinstance(actual, dict)
                    or actual.get("emotion") != tag.get("emotion")
                    or actual.get("source") != "human"
                ):
                    errors.append(
                        f"override 未生效：characters/{identity}"
                        f".emotionTags.{sprite_key}"
                    )

    return {
        "schemaVersion": SCHEMA_VERSION,
        "ok": not errors,
        "errors": errors,
        "files": file_summaries,
        "emotionTags": emotion_summary,
        "recomputed": {
            "files": sorted(rebuilt),
            "differing": sorted(set(differing)),
        },
        "overrideChecks": {
            "humanItems": {kind: len(human.items[kind]) for kind in KINDS},
            "humanEmotionTags": sum(len(tags) for tags in human_tags.values()),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验离线索引产物")
    parser.add_argument("--index", default=str(default_index_dir()))
    parser.add_argument("--stats", default=str(default_stats_path()))
    parser.add_argument("--mappings", default=str(default_mappings_dir()))
    parser.add_argument("--sprite-hubs", default=str(default_sprite_hubs()))
    parser.add_argument("--bg-manifest", default=str(default_bg_manifest()))
    parser.add_argument("--results", default=str(default_results_dir()), help="AI 批标结果目录")
    parser.add_argument(
        "--tag-results",
        default=None,
        help="AI 批标结果目录（同 --results，优先于 --results）",
    )
    parser.add_argument("--batches", default=str(default_batches_dir()), help="批标拼图批次目录")
    parser.add_argument("--overrides", default=str(default_overrides_dir()))
    parser.add_argument("--json", action="store_true", help="输出机器可读摘要")
    parser.add_argument(
        "--expect-tags",
        action="store_true",
        help="要求 characters[].emotionTags 至少 1 条",
    )
    args = parser.parse_args(argv)

    results_dir = Path(args.tag_results or args.results)
    batches_dir = Path(args.batches)
    summary = verify(
        args.index,
        stats_path=args.stats,
        mappings_dir=args.mappings,
        sprite_hubs=args.sprite_hubs,
        bg_manifest=Path(args.bg_manifest) if Path(args.bg_manifest).is_file() else None,
        results_dir=results_dir if results_dir.is_dir() else None,
        overrides_dir=args.overrides,
        batches_dir=batches_dir if batches_dir.is_dir() else None,
        expect_tags=args.expect_tags,
    )
    if args.json:
        print(canonical_json(summary).decode("utf-8"), end="")
    else:
        print(f"verify_index: {'OK' if summary['ok'] else 'FAIL'}")
        for name, info in summary["files"].items():
            print(f"  {name:<22} {info['bytes']:>9} B  {info['sha256'][:16]}")
        tags = summary["emotionTags"]
        print(
            "  emotionTags"
            f" total={tags['total']} ai={tags['ai']} human={tags['human']}"
            f" entries={tags['entries']}"
        )
        for error in summary["errors"]:
            print(f"  ! {error}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
