"""三层合并 → ``data/*.json`` 契约结构。

优先级：``自动基准 < AI 初标 < data/overrides``。对象深合并、数组在有元素时
整体替换；补丁缺省的键保留基准值，空数组不覆盖非空数组。

契约以 ``src/core/data/schema.ts`` 为准（Zod ``.strict()``），本模块用等价的
pydantic 模型复刻，任何多余字段都会被拒绝。``provenance`` 的落点：

- ``characters.json`` / ``backgrounds.json`` 用契约自带的 ``source`` 字段；
- ``audio.json`` / ``stories.json`` 契约无此字段，写入旁车 ``provenance.json``。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any, Iterator, Literal

import json

from pydantic import BaseModel, ConfigDict, Field

from . import SCHEMA_VERSION
from .normalize import normalize_id
from .paths import sha256_hex
from .story_scan import load_json, load_story_variables

NonEmpty = Annotated[str, Field(min_length=1)]
NonNegInt = Annotated[int, Field(ge=0)]
PositiveInt = Annotated[int, Field(gt=0)]

PROVENANCE_VALUES = ("auto", "ai", "human")
KINDS = ("characters", "backgrounds", "audio", "stories")
EMOTIONS = ("平静", "开心", "微笑", "沉思", "严肃", "惊讶", "生气", "担忧")
IDENTITY_KEY = {
    "characters": "id",
    "backgrounds": "id",
    "audio": "key",
    "stories": "id",
}
FILE_FOR_KIND = {kind: f"{kind}.json" for kind in KINDS}
DEFAULT_BASELINE_RES_VERSION = "26-09-13-15-28-10-30688348"
MAX_INDEX_BYTES = 5 * 1024 * 1024

FORBIDDEN_KEYS = frozenset(
    {
        "text",
        "content",
        "description",
        "dialogue",
        "narration",
        "script",
        "raw",
        "excerpt",
        "sentence",
        "utterance",
        "bodyText",
    }
)


class CharacterFace(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    b: NonNegInt | None = None
    e: NonNegInt | None = None


class CharacterPack(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    packId: NonEmpty
    items: list[NonEmpty]


class EmotionTag(BaseModel):
    """单个立绘格的情绪落点；``source`` 标 `ai` 或 `human`。"""

    model_config = ConfigDict(extra="forbid", strict=True)

    emotion: Literal[
        "平静", "开心", "微笑", "沉思", "严肃", "惊讶", "生气", "担忧"
    ]
    confidence: Annotated[float, Field(ge=0, le=1)] | None = None
    source: Literal["ai", "human"] | None = None


class CharacterEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmpty
    aliases: list[NonEmpty] | None = None
    packs: list[CharacterPack]
    faces: dict[str, CharacterFace] | None = None
    emotionTags: dict[NonEmpty, EmotionTag] | None = None
    source: NonEmpty | None = None


class CharactersFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schemaVersion: Literal[1]
    characters: list[CharacterEntry]


class BackgroundEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmpty
    path: NonEmpty
    width: PositiveInt | None = None
    height: PositiveInt | None = None
    source: NonEmpty | None = None


class BackgroundsFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schemaVersion: Literal[1]
    backgrounds: list[BackgroundEntry]


class AudioEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    key: NonEmpty
    container: NonEmpty | None = None
    pathId: NonEmpty | None = None
    intro: NonEmpty | None = None
    loop: NonEmpty | None = None
    durationMs: Annotated[float, Field(ge=0)] | None = None


class AudioFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schemaVersion: Literal[1]
    audio: list[AudioEntry]


class StoryEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmpty
    title: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    chapter: NonEmpty | None = None
    actors: list[NonEmpty]
    backgrounds: list[NonEmpty]
    bgms: list[NonEmpty]
    unmappedOps: list[NonEmpty] | None = None


class StoriesFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schemaVersion: Literal[1]
    stories: list[StoryEntry]


class PrtsVersion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    latestId: NonNegInt
    clientVersion: NonEmpty
    resVersion: NonEmpty


class LocalVersion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    baselineResVersion: NonEmpty
    assetsDigest: NonEmpty


class IndexCounts(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    characters: NonNegInt
    backgrounds: NonNegInt
    audio: NonNegInt
    stories: NonNegInt


class SourceVersionFile(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schemaVersion: Literal[1]
    indexBuiltAt: NonEmpty
    prts: PrtsVersion
    local: LocalVersion
    counts: IndexCounts


MODEL_FOR_KIND = {
    "characters": CharactersFile,
    "backgrounds": BackgroundsFile,
    "audio": AudioFile,
    "stories": StoriesFile,
}


@dataclass
class Layer:
    """一层（auto / ai / human）的条目集合。"""

    items: dict[str, dict[str, dict[str, Any]]] = field(
        default_factory=lambda: {kind: {} for kind in KINDS}
    )
    source_version: dict[str, Any] | None = None
    origin: str = "auto"


def deep_merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    """对象深合并、数组整体替换；不修改入参。

    补丁未出现的键保留基准值；空数组绝不覆盖非空数组（只有补丁数组
    确实含元素时才整体替换）。深合并只对 dict 生效。
    """
    merged = dict(base)
    for key, value in patch.items():
        current = merged.get(key)
        if isinstance(current, dict) and isinstance(value, dict):
            merged[key] = deep_merge(current, value)
        elif isinstance(value, list) and not value and isinstance(current, list) and current:
            continue
        else:
            merged[key] = value
    return merged


def canonical_json(obj: Any) -> bytes:
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode(
        "utf-8"
    )


def find_forbidden_key(obj: Any, path: str = "") -> list[str]:
    """递归查找契约禁止的正文字段名。"""
    found: list[str] = []
    if isinstance(obj, dict):
        for key, value in obj.items():
            where = f"{path}.{key}" if path else str(key)
            if str(key) in FORBIDDEN_KEYS:
                found.append(where)
            found.extend(find_forbidden_key(value, where))
    elif isinstance(obj, list):
        for index, value in enumerate(obj):
            found.extend(find_forbidden_key(value, f"{path}[{index}]"))
    return found


def _items_from_payload(payload: Any, kind: str) -> list[dict[str, Any]]:
    identity = IDENTITY_KEY[kind]
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for key in (kind, "items"):
            if key in payload:
                return _items_from_payload(payload[key], kind)
        if all(isinstance(value, dict) for value in payload.values()):
            out: list[dict[str, Any]] = []
            for key, value in payload.items():
                item = dict(value)
                item.setdefault(identity, str(key))
                out.append(item)
            return out
    return []


def load_layer_dir(path: str | Path | None, origin: str) -> Layer:
    """读取一层 JSON：``<kind>.json`` 或任意 ``*.json``（内含 kind/items 列表）。"""
    layer = Layer(origin=origin)
    if path is None:
        return layer
    base = Path(path)
    if not base.is_dir():
        return layer
    for file in sorted(base.glob("*.json"), key=lambda p: p.name.lower()):
        try:
            payload = load_json(file)
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(payload, (dict, list)):
            continue
        if isinstance(payload, dict) and (
            "prts" in payload or "local" in payload or "indexBuiltAt" in payload
        ):
            layer.source_version = deep_merge(layer.source_version or {}, payload)
            continue
        for kind in KINDS:
            for item in _items_from_payload(payload, kind):
                identity = item.get(IDENTITY_KEY[kind])
                if isinstance(identity, str) and identity:
                    layer.items[kind][identity] = item
    return layer


def _iter_tag_payloads(payload: Any) -> Iterator[tuple[str, list[Any]]]:
    """递归解析批标外壳：``{overrides:[...]}`` 与裸 ``{packId, cells}`` 都接受。"""
    if not isinstance(payload, dict):
        return
    overrides = payload.get("overrides")
    if isinstance(overrides, list):
        for entry in overrides:
            yield from _iter_tag_payloads(entry)
        return
    pack_id = payload.get("packId")
    cells = payload.get("cells")
    if isinstance(pack_id, str) and pack_id.strip() and isinstance(cells, list):
        yield pack_id.strip(), cells


def _safe_pack_segment(pack: str) -> bool:
    return bool(pack) and "/" not in pack and "\\" not in pack and ".." not in pack


def _manifest_sprite_map(
    batches_dir: Path, pack_id: str
) -> tuple[dict[int, str], int] | None:
    """``batch_manifest.json`` → ``{index: spriteKey}``（重复/空 sprite 用 ``#index``）。"""
    if not _safe_pack_segment(pack_id):
        return None
    path = batches_dir / pack_id / "batch_manifest.json"
    if not path.is_file():
        return None
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict) or not isinstance(payload.get("cells"), list):
        return None
    raw: list[tuple[int, str]] = []
    for cell in payload["cells"]:
        if not isinstance(cell, dict):
            continue
        index = cell.get("index")
        sprite = cell.get("sprite")
        if isinstance(index, bool) or not isinstance(index, int):
            continue
        raw.append((index, sprite if isinstance(sprite, str) else ""))
    occurrences: Counter[str] = Counter(sprite for _, sprite in raw if sprite)
    mapping: dict[int, str] = {}
    fallback = 0
    for index, sprite in raw:
        if not sprite or occurrences[sprite] > 1:
            mapping[index] = f"#{index}"
            fallback += 1
        else:
            mapping[index] = sprite
    return mapping, fallback


def load_tag_cells(
    results_dir: str | Path | None,
    batches_dir: str | Path | None,
    source: Literal["ai", "human"],
    *,
    report: dict[str, int] | None = None,
) -> dict[str, dict[str, dict[str, Any]]]:
    """读取批标结果并映射为 ``{packId: {spriteKey: tag}}``。

    - ``cells[].index`` 经 ``batches/<packId>/batch_manifest.json`` 换算成 spriteKey；
    - manifest 缺失或 index 不命中 → 跳过并计入 ``skippedUnmapped``；
    - spriteKey 为空或重复 → 用 ``#<index>`` 兜底并计入 ``fallbackKeys``；
    - 非法 emotion / confidence 越界 → 计入 ``skippedInvalid``（契约另有硬校验）。
    """
    stats = report if report is not None else {}
    for key in ("files", "cells", "skippedUnmapped", "skippedInvalid", "fallbackKeys"):
        stats.setdefault(key, 0)
    out: dict[str, dict[str, dict[str, Any]]] = {}
    if results_dir is None:
        return out
    base = Path(results_dir)
    if not base.is_dir():
        return out
    batches = Path(batches_dir) if batches_dir is not None else None
    manifests: dict[str, dict[int, str] | None] = {}
    for file in sorted(base.glob("*.json"), key=lambda p: p.name.lower()):
        try:
            payload = load_json(file)
        except (OSError, json.JSONDecodeError):
            continue
        for pack_id, cells in _iter_tag_payloads(payload):
            if pack_id not in manifests:
                resolved = (
                    _manifest_sprite_map(batches, pack_id)
                    if batches is not None and batches.is_dir()
                    else None
                )
                manifests[pack_id] = resolved[0] if resolved else None
                if resolved:
                    stats["fallbackKeys"] += resolved[1]
            sprite_map = manifests[pack_id]
            stats["files"] += 1
            bucket = out.setdefault(pack_id, {})
            for cell in cells:
                stats["cells"] += 1
                if not isinstance(cell, dict):
                    stats["skippedInvalid"] += 1
                    continue
                index = cell.get("index")
                if isinstance(index, bool) or not isinstance(index, int):
                    stats["skippedInvalid"] += 1
                    continue
                if sprite_map is None or index not in sprite_map:
                    stats["skippedUnmapped"] += 1
                    continue
                tag = _clean_tag(cell, source)
                if tag is None:
                    stats["skippedInvalid"] += 1
                    continue
                bucket[sprite_map[index]] = tag
    return out


def _clean_tag(cell: dict[str, Any], source: Literal["ai", "human"]) -> dict[str, Any] | None:
    emotion = cell.get("emotion")
    if emotion not in EMOTIONS:
        return None
    tag: dict[str, Any] = {"emotion": emotion, "source": source}
    confidence = cell.get("confidence")
    if (
        isinstance(confidence, (int, float))
        and not isinstance(confidence, bool)
        and 0 <= float(confidence) <= 1
    ):
        tag["confidence"] = float(confidence)
    elif confidence is not None and confidence != 0:
        return None
    return tag


def emotion_tags_layer(
    tags: dict[str, dict[str, dict[str, Any]]],
    origin: Literal["ai", "human"],
) -> Layer:
    """把批标结果折叠成 characters 层（``emotionTags`` 逐键合并）。

    补丁只带 ``id`` 与 ``emotionTags``：其它键（``packs``/``faces`` 等）
    一律不出现，交由 ``deep_merge`` 保留自动基准层的值。
    """
    layer = Layer(origin=origin)
    for pack_id in sorted(tags):
        identity = normalize_id(pack_id)
        if not identity or not tags[pack_id]:
            continue
        item = layer.items["characters"].setdefault(identity, {"id": identity})
        existing = item.get("emotionTags")
        merged = dict(existing) if isinstance(existing, dict) else {}
        merged.update(tags[pack_id])
        item["emotionTags"] = merged
    return layer


def emotion_tag_provenance(merged: Layer) -> dict[str, int]:
    """按每条 tag 自带的 ``source`` 统计 AI / human 落点条目数。"""
    counts = {"ai": 0, "human": 0, "auto": 0, "unspecified": 0}
    entries = 0
    total = 0
    for item in merged.items["characters"].values():
        tags = item.get("emotionTags")
        if not isinstance(tags, dict) or not tags:
            continue
        entries += 1
        for tag in tags.values():
            if not isinstance(tag, dict):
                continue
            total += 1
            source = tag.get("source")
            key = source if source in ("ai", "human", "auto") else "unspecified"
            counts[key] += 1
    return {"entries": entries, "total": total, **counts}


def merge_layers(auto: Layer, layers: list[Layer]) -> tuple[Layer, dict[str, dict[str, str]]]:
    """按顺序叠加，返回合并层与 ``{kind: {id: provenance}}``。"""
    merged = Layer(origin="merged")
    provenance: dict[str, dict[str, str]] = {kind: {} for kind in KINDS}
    for kind in KINDS:
        for identity, item in auto.items[kind].items():
            merged.items[kind][identity] = dict(item)
            provenance[kind][identity] = "auto"
        for layer in layers:
            for identity, patch in layer.items[kind].items():
                current = merged.items[kind].get(identity)
                merged.items[kind][identity] = (
                    deep_merge(current, patch) if current is not None else dict(patch)
                )
                provenance[kind][identity] = layer.origin
    if auto.source_version is not None:
        merged.source_version = dict(auto.source_version)
    for layer in layers:
        if layer.source_version is not None:
            merged.source_version = deep_merge(
                merged.source_version or {}, layer.source_version
            )
    return merged, provenance


def _sorted_unique(values: Any) -> list[str]:
    if not isinstance(values, (list, tuple, set)):
        return []
    return sorted({str(value) for value in values if isinstance(value, str) and value})


def build_auto_layer(
    *,
    stats: dict[str, Any],
    sprite_hubs_path: str | Path | None,
    variables_path: str | Path | None,
    container_index_path: str | Path | None,
    bg_manifest_path: str | Path | None,
) -> Layer:
    """自动基准层：统计 + 立绘 hub + 映射表。"""
    layer = Layer(origin="auto")

    raw_hubs: dict[str, Any] = {}
    if sprite_hubs_path is not None and Path(sprite_hubs_path).is_file():
        loaded = load_json(sprite_hubs_path)
        if isinstance(loaded, dict):
            raw_hubs = loaded

    for raw_pack, value in sorted(raw_hubs.items(), key=lambda kv: str(kv[0]).lower()):
        pack = normalize_id(str(raw_pack))
        if not pack:
            continue
        sprites: set[str] = set()
        alias: set[str] = set()
        if isinstance(value, dict) and isinstance(value.get("groups"), list):
            for group in value["groups"]:
                if not isinstance(group, dict):
                    continue
                for entry in group.get("sprites", []):
                    if isinstance(entry, dict):
                        sprite = entry.get("sprite")
                        if isinstance(sprite, str) and sprite:
                            sprites.add(sprite.lower())
        if str(raw_pack) != pack:
            alias.add(str(raw_pack))
        item: dict[str, Any] = {
            "id": pack,
            "packs": [{"packId": f"characters/{pack}", "items": sorted(sprites)}],
            "source": "auto",
        }
        if alias:
            item["aliases"] = sorted(alias)
        layer.items["characters"][pack] = item

    bg_manifest = _load_bg_manifest(bg_manifest_path)
    for entry in stats.get("backgroundIds", []):  # type: ignore[union-attr]
        bg_id = normalize_id(str(entry["id"]))
        if not bg_id:
            continue
        located = bg_manifest.get(bg_id)
        item = {
            "id": bg_id,
            "path": located if located else f"4_visual_assets/bg/S_{bg_id}.png",
            "source": "auto",
        }
        layer.items["backgrounds"][bg_id] = item

    variables = load_story_variables(variables_path)
    containers = _load_container_index(container_index_path)
    for entry in stats.get("bgmKeys", []):  # type: ignore[union-attr]
        key = normalize_id(str(entry["key"]))
        if not key:
            continue
        value = variables.get(key)
        item: dict[str, Any] = {"key": key}
        if value:
            item["loop"] = value
            intro = variables.get(f"{key[:-5]}_intro") if key.endswith("_loop") else None
            if intro:
                item["intro"] = intro
            located = containers.get(str(value).lower())
            if located is not None:
                item["container"] = located["bundle"]
                item["pathId"] = str(located["path_id"])
        layer.items["audio"][key] = item

    for entry in stats.get("files", []):  # type: ignore[union-attr]
        rel = str(entry["path"]).lower()
        story_id = rel[:-4] if rel.endswith(".txt") else rel
        if not story_id:
            continue
        item: dict[str, Any] = {
            "id": story_id,
            "chapter": str(entry["chapter"]),
            "actors": _sorted_unique(entry.get("actors")),
            "backgrounds": _sorted_unique(entry.get("backgrounds")),
            "bgms": _sorted_unique(entry.get("bgms")),
        }
        unmapped = _sorted_unique(entry.get("unmappedOps"))
        if unmapped:
            item["unmappedOps"] = unmapped
        layer.items["stories"][story_id] = item

    layer.source_version = {
        "prts": {
            "latestId": 0,
            "clientVersion": "unknown",
            "resVersion": DEFAULT_BASELINE_RES_VERSION,
        },
        "local": {
            "baselineResVersion": DEFAULT_BASELINE_RES_VERSION,
            "assetsDigest": "sha256:pending",
        },
    }
    return layer


def _load_bg_manifest(path: str | Path | None) -> dict[str, str]:
    """``bg/_manifest.json`` → ``{background_id: 相对 game_assets 的路径}``。"""
    if path is None or not Path(path).is_file():
        return {}
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(payload, dict):
        return {}
    out: dict[str, str] = {}
    entries = payload.get("entries")
    if not isinstance(entries, list):
        return out
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        bundle = entry.get("bundle")
        files = entry.get("files")
        if not isinstance(bundle, str) or not isinstance(files, list):
            continue
        bundle_dir = bundle[:-3] if bundle.endswith(".ab") else bundle
        for file_entry in files:
            if not isinstance(file_entry, dict):
                continue
            name = file_entry.get("name")
            if not isinstance(name, str) or not name.lower().endswith(".png"):
                continue
            stem = Path(name).stem
            bg_id = normalize_id(stem[2:] if stem.startswith("S_") else stem)
            if bg_id and bg_id not in out:
                out[bg_id] = f"4_visual_assets/bg/{bundle_dir}/{name}"
    return out


def _load_container_index(path: str | Path | None) -> dict[str, dict[str, Any]]:
    if path is None or not Path(path).is_file():
        return {}
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(payload, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for key, value in payload.items():
        if isinstance(value, dict) and "bundle" in value and "path_id" in value:
            out[str(key).lower()] = value
    return out


def finalize_files(
    *,
    merged: Layer,
    provenance: dict[str, dict[str, str]],
    index_built_at: str,
    baseline_res_version: str = DEFAULT_BASELINE_RES_VERSION,
    tag_report: dict[str, dict[str, int]] | None = None,
) -> dict[str, bytes]:
    """生成 5 个契约文件 + provenance 旁车，返回 ``{文件名: 字节}``。"""
    files: dict[str, bytes] = {}
    counts: dict[str, int] = {}

    for kind in KINDS:
        identity = IDENTITY_KEY[kind]
        items: list[dict[str, Any]] = []
        for key in sorted(merged.items[kind]):
            item = dict(merged.items[kind][key])
            item[identity] = key
            if kind == "characters" and "packs" not in item:
                # 批标补丁只带 id/emotionTags；没有自动基准的角色补空数组以满足契约。
                item["packs"] = []
            if kind in {"characters", "backgrounds"}:
                item["source"] = provenance[kind].get(key, "auto")
            items.append(item)
        model = MODEL_FOR_KIND[kind]
        validated = model.model_validate(
            {"schemaVersion": SCHEMA_VERSION, kind: items}
        ).model_dump(exclude_none=True)
        payload = canonical_json(validated)
        if len(payload) > MAX_INDEX_BYTES:
            raise ValueError(f"{FILE_FOR_KIND[kind]} 超过 5 MiB 上限：{len(payload)} 字节")
        forbidden = find_forbidden_key(validated)
        if forbidden:
            raise ValueError(f"{FILE_FOR_KIND[kind]} 含正文字段：{forbidden[:5]}")
        files[FILE_FOR_KIND[kind]] = payload
        counts[kind] = len(items)

    version_payload = dict(merged.source_version or {})
    prts = dict(version_payload.get("prts") or {})
    local = dict(version_payload.get("local") or {})
    prts.setdefault("latestId", 0)
    prts.setdefault("clientVersion", "unknown")
    prts.setdefault("resVersion", baseline_res_version)
    local.setdefault("baselineResVersion", baseline_res_version)
    local.setdefault("assetsDigest", "sha256:pending")
    source_version = SourceVersionFile.model_validate(
        {
            "schemaVersion": SCHEMA_VERSION,
            "indexBuiltAt": index_built_at,
            "prts": prts,
            "local": local,
            "counts": counts,
        }
    ).model_dump(exclude_none=True)
    files["source-version.json"] = canonical_json(source_version)

    provenance_payload = {
        "schemaVersion": SCHEMA_VERSION,
        "files": {
            kind: {key: provenance[kind][key] for key in sorted(provenance[kind])}
            for kind in KINDS
        },
        "fields": {
            "characters": {
                "emotionTags": emotion_tag_provenance(merged),
            },
        },
    }
    if tag_report is not None:
        provenance_payload["tagMerge"] = {
            source: dict(sorted(report.items()))
            for source, report in sorted(tag_report.items())
        }
    files["provenance.json"] = canonical_json(provenance_payload)
    return files


def assets_digest(auto: Layer, stats: dict[str, Any]) -> str:
    """自动层的确定性摘要（排除 ``generatedAt`` 等时间字段）。"""
    payload = {
        "counts": stats.get("counts"),
        "auto": {
            kind: {key: auto.items[kind][key] for key in sorted(auto.items[kind])}
            for kind in KINDS
        },
    }
    return "sha256:" + sha256_hex(canonical_json(payload))


def build_index(
    *,
    stats: dict[str, Any],
    sprite_hubs_path: str | Path | None,
    variables_path: str | Path | None,
    container_index_path: str | Path | None,
    bg_manifest_path: str | Path | None,
    results_dir: str | Path | None,
    overrides_dir: str | Path | None,
    index_built_at: str,
    baseline_res_version: str = DEFAULT_BASELINE_RES_VERSION,
    batches_dir: str | Path | None = None,
) -> dict[str, bytes]:
    """完整构建：auto → ai → human → 序列化。

    AI / human 两层各由两部分组成：旧式 ``{kind: [...]}`` 层文件，以及
    ``{packId, cells}`` 批标结果（经 manifest 映射为 ``emotionTags``）。
    同一 ``packId + spriteKey`` 上 human 覆盖 ai，且逐键合并、不清空其它立绘。
    """
    auto = build_auto_layer(
        stats=stats,
        sprite_hubs_path=sprite_hubs_path,
        variables_path=variables_path,
        container_index_path=container_index_path,
        bg_manifest_path=bg_manifest_path,
    )
    auto.source_version = deep_merge(
        auto.source_version or {},
        {"local": {"assetsDigest": assets_digest(auto, stats)}},
    )
    ai = load_layer_dir(results_dir, "ai")
    human = load_layer_dir(overrides_dir, "human")
    tag_report: dict[str, dict[str, int]] = {"ai": {}, "human": {}}
    ai_tags = load_tag_cells(results_dir, batches_dir, "ai", report=tag_report["ai"])
    human_tags = load_tag_cells(
        overrides_dir, batches_dir, "human", report=tag_report["human"]
    )
    merged, provenance = merge_layers(
        auto,
        [
            ai,
            emotion_tags_layer(ai_tags, "ai"),
            human,
            emotion_tags_layer(human_tags, "human"),
        ],
    )
    return finalize_files(
        merged=merged,
        provenance=provenance,
        index_built_at=index_built_at,
        baseline_res_version=baseline_res_version,
        tag_report=tag_report,
    )


def write_files(out_dir: str | Path, files: dict[str, bytes]) -> list[Path]:
    base = Path(out_dir)
    base.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for name in sorted(files):
        path = base / name
        path.write_bytes(files[name])
        written.append(path)
    return written


def load_mappings_paths(mappings_dir: str | Path) -> tuple[Path | None, Path | None]:
    base = Path(mappings_dir)
    variables = base / "story_variables.json"
    containers = base / "audio_container_index.json"
    return (
        variables if variables.is_file() else None,
        containers if containers.is_file() else None,
    )


def load_stats(path: str | Path) -> dict[str, Any]:
    payload = load_json(path)
    if not isinstance(payload, dict):
        raise ValueError(f"stats 不是对象：{path}")
    return payload


__all__ = [
    "AudioFile",
    "BackgroundsFile",
    "CharacterEntry",
    "CharactersFile",
    "EMOTIONS",
    "EmotionTag",
    "FORBIDDEN_KEYS",
    "IDENTITY_KEY",
    "KINDS",
    "Layer",
    "MODEL_FOR_KIND",
    "MAX_INDEX_BYTES",
    "SourceVersionFile",
    "StoriesFile",
    "assets_digest",
    "build_auto_layer",
    "build_index",
    "canonical_json",
    "deep_merge",
    "emotion_tag_provenance",
    "emotion_tags_layer",
    "finalize_files",
    "find_forbidden_key",
    "load_layer_dir",
    "load_mappings_paths",
    "load_stats",
    "load_tag_cells",
    "merge_layers",
    "write_files",
]
