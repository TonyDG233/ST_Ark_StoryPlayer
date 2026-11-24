"""夜间试跑准备：挑选新包、生成 B1 单行横条、manifest、剧本 prompt 与总 plan。

只读 ``reference/game_assets``、``data/generated``；产物全部落在
``reference/tagging_tasks/portrait_face/night``（gitignored）。本模块不调用 VLM，也不写 ``data/``。

继承规则与 ``apply_group_inheritance.py`` 完全一致：只比较 manifest 归一后的
sprite 结构签名（``base`` / ``N``）。结构对齐的非 0 group 只写 manifest，不生成
待标图，由继承脚本填结果；结构不对齐的 group 仍各自出图待标。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import sys

from PIL import Image, ImageDraw

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging import face_batches as fb  # noqa: E402
from tagging import script_context as sc  # noqa: E402
from tagging.apply_group_inheritance import (  # noqa: E402
    InheritanceError,
    structure_signature,
)

DEFAULT_NIGHT_DIR = Path("reference/tagging_tasks/portrait_face/night")
DEFAULT_STORIES = sc.DEFAULT_STORIES
DEFAULT_BGM_CATALOG = sc.DEFAULT_BGM_CATALOG
DEFAULT_EXCLUDE = ("char_003_kalts_1", "avg_4046_ebnhlz_1")
DEFAULT_COUNT = 30
REF_BAND_NOTE = "REFERENCE ONLY - DO NOT LABEL；01 BASE=该角色常态 0 点"


class NightPlanError(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class NightOptions:
    layout_path: Path = fb.DEFAULT_LAYOUT
    catalog_path: Path = fb.DEFAULT_CATALOG
    assets_dir: Path = fb.DEFAULT_ASSETS
    night_dir: Path = DEFAULT_NIGHT_DIR
    stories_root: Path = DEFAULT_STORIES
    bgm_catalog_path: Path = DEFAULT_BGM_CATALOG
    count: int = DEFAULT_COUNT
    exclude: tuple[str, ...] = DEFAULT_EXCLUDE
    max_diffs: int = fb.MAX_DIFFS
    fixed_time: str | None = None
    render: bool = True
    include_ref_band: bool = True
    include_compare: bool = True

    @property
    def face_dir(self) -> Path:
        return self.night_dir / "face"

    @property
    def prompts_dir(self) -> Path:
        return self.night_dir / "prompts"

    @property
    def compare_dir(self) -> Path:
        return self.night_dir / "compare"

    @property
    def refband_dir(self) -> Path:
        return self.night_dir / "refband"

    @property
    def results_dir(self) -> Path:
        return self.night_dir / "results"


@dataclass(frozen=True)
class Candidate:
    pack: str
    name: str
    frequency: int
    pack_role: str
    entity_id: str | None
    groups: tuple[int, ...]
    sprite_count: int
    usable_sprites: int

    @property
    def multi_group(self) -> bool:
        return len(self.groups) > 1


def _read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def _posix(path: Path) -> str:
    return path.as_posix()


def _sprite_count(entry: Mapping[str, Any]) -> int:
    sprites = entry.get("sprites")
    return len(sprites) if isinstance(sprites, list) else 0


def collect_candidates(
    *,
    layout: Mapping[str, Any],
    catalog: Mapping[str, Any],
    assets_dir: str | Path = fb.DEFAULT_ASSETS,
    max_diffs: int = fb.MAX_DIFFS,
) -> tuple[list[Candidate], dict[str, Mapping[str, Any]], dict[str, fb.PackAssets]]:
    """按 catalog 遍历有素材目录且至少 2 个可用 sprite 的包。"""
    portraits = fb._portrait_lookup(layout if isinstance(layout, Mapping) else {})
    characters = catalog.get("characters")
    if not isinstance(characters, Mapping):
        return [], portraits, {}
    assets_root = Path(assets_dir)
    candidates: list[Candidate] = []
    assets_by_pack: dict[str, fb.PackAssets] = {}
    for pack, meta in characters.items():
        if not isinstance(pack, str) or not isinstance(meta, Mapping):
            continue
        entry = portraits.get(pack.lower())
        if not isinstance(entry, Mapping):
            continue
        directory = assets_root / pack
        if not directory.is_dir():
            continue
        assets = fb.PackAssets(directory=directory, index=fb.index_directory(directory))
        groups, _skipped = fb.plan_groups(
            pack, entry, catalog, assets, max_diffs=max_diffs, portraits=portraits
        )
        usable = sum(len(group.sprites) for group in groups)
        if usable < 2:
            continue
        frequency = meta.get("frequency")
        entity = meta.get("entityId")
        candidates.append(
            Candidate(
                pack=pack,
                name=meta.get("name") if isinstance(meta.get("name"), str) else pack,
                frequency=int(frequency) if isinstance(frequency, (int, float)) else 0,
                pack_role=meta.get("packRole")
                if isinstance(meta.get("packRole"), str)
                else "unknown",
                entity_id=entity if isinstance(entity, str) and entity else None,
                groups=tuple(group.group_index for group in groups),
                sprite_count=_sprite_count(entry),
                usable_sprites=usable,
            )
        )
        assets_by_pack[pack] = assets
    return candidates, portraits, assets_by_pack


def select_candidates(
    candidates: Sequence[Candidate],
    *,
    count: int = DEFAULT_COUNT,
    exclude: Sequence[str] = DEFAULT_EXCLUDE,
) -> list[Candidate]:
    """frequency 降序；同频优先多 group；排除指定包；取前 ``count``。"""
    blocked = {pack.lower() for pack in exclude}
    eligible = [item for item in candidates if item.pack.lower() not in blocked]
    eligible.sort(
        key=lambda item: (
            -item.frequency,
            0 if item.multi_group else 1,
            item.pack,
        )
    )
    return eligible[: max(0, count)]


def _entity_index(catalog: Mapping[str, Any]) -> dict[str, list[str]]:
    index: dict[str, list[str]] = {}
    characters = catalog.get("characters")
    if not isinstance(characters, Mapping):
        return index
    for pack, meta in characters.items():
        if not isinstance(pack, str) or not isinstance(meta, Mapping):
            continue
        entity = meta.get("entityId")
        if isinstance(entity, str) and entity:
            index.setdefault(entity, []).append(pack)
    return index


def find_reference_pack(
    candidate: Candidate,
    *,
    entity_index: Mapping[str, Sequence[str]],
    portraits: Mapping[str, Mapping[str, Any]],
    assets_dir: str | Path = fb.DEFAULT_ASSETS,
) -> str | None:
    """同 entity 下 sprite 更全的 avg_* 包；没有则返回 None。"""
    if not candidate.entity_id:
        return None
    assets_root = Path(assets_dir)
    choices: list[tuple[int, str]] = []
    for other in entity_index.get(candidate.entity_id, ()):
        if other == candidate.pack or not other.startswith("avg_"):
            continue
        entry = portraits.get(other.lower())
        if not isinstance(entry, Mapping):
            continue
        if not (assets_root / other).is_dir():
            continue
        total = _sprite_count(entry)
        if total > candidate.sprite_count and total >= 2:
            choices.append((total, other))
    if not choices:
        return None
    choices.sort(key=lambda item: (-item[0], item[1]))
    return choices[0][1]


def render_group_compare_row(
    groups: Sequence[fb.GroupPlan],
    assets: fb.PackAssets,
    *,
    width: int = fb.BOARD_WIDTH,
) -> tuple[Image.Image, list[dict[str, Any]]]:
    """多 group 一排的 4D 状态待标位（outfit 在首位）。"""
    count = max(len(groups), 1)
    cell = min(fb.COMPARE_CELL_SIZE, width // count)
    canvas = Image.new(
        "RGB",
        (cell * count, fb.COMPARE_HEADER + cell + fb.COMPARE_4D_FOOTER),
        fb.BACKGROUND,
    )
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 12),
        f"{groups[0].pack} | group compare 4d | "
        "outfit / prop / pose / sceneUsage / shortLabel 待标",
        fill=(232, 238, 248),
        font=fb._font(14),
    )
    placements: list[dict[str, Any]] = []
    for position, group in enumerate(groups):
        image = assets.load(group.base)
        box = fb._half_body_box(image)
        cropped = image.convert("RGBA").crop(box)
        resized = cropped.resize((cell, cell), Image.LANCZOS)
        x = position * cell
        y = fb.COMPARE_HEADER
        canvas.paste(resized, (x, y), resized)
        draw.rectangle([x, y, x + cell - 1, y + cell], outline=(70, 90, 120))
        draw.text(
            (x + 10, y + 8),
            f"group {group.group_index} | {group.base.name}"[:40],
            fill=(255, 236, 140),
            font=fb._font(12),
        )
        row_top = y + cell + 8
        for offset, dimension in enumerate(fb.STATE_DIMENSIONS):
            draw.text(
                (x + 10, row_top + offset * fb.COMPARE_4D_ROW),
                f"{dimension}：?",
                fill=(220, 228, 240),
                font=fb._font(13),
            )
        placements.append(
            {
                "groupIndex": group.group_index,
                "x": x,
                "y": y,
                "width": cell,
                "height": cell,
                "crop": fb._crop_dict(box, "halfBody"),
                "dimensions": list(fb.STATE_DIMENSIONS),
            }
        )
    return canvas, placements


def render_reference_band(
    *,
    pack: str,
    group_index: int,
    sheet_path: Path,
    source_pack: str,
    source_entry: Mapping[str, Any],
    assets_dir: str | Path = fb.DEFAULT_ASSETS,
    out_dir: Path,
) -> dict[str, Any] | None:
    """上方同实体 avg 参考带，下方已生成的待标主图。"""
    directory = Path(assets_dir) / source_pack
    if not directory.is_dir() or not sheet_path.is_file():
        return None
    assets = fb.PackAssets(directory=directory, index=fb.index_directory(directory))
    sprites = source_entry.get("sprites")
    if not isinstance(sprites, list):
        return None
    usable = [
        info
        for sprite in sprites
        if isinstance(sprite, Mapping)
        for info in [fb._sprite_info(source_pack, 0, sprite)]
        if info is not None and assets.has(info)
    ]
    if len(usable) < 2:
        return None
    body_sprite = source_entry.get("bodySprite")
    base = fb._choose_base(usable, body_sprite if isinstance(body_sprite, str) else None)
    diffs = sorted(
        (item for item in usable if item.name != base.name),
        key=fb._reference_sprite_order,
    )
    selected = fb._evenly_spaced(diffs, fb.REF_BAND_COUNT)
    if not selected:
        return None

    base_image = assets.load(base)
    crop = (
        fb.face_square_crop_box(base.face, base_image.size)
        if base.face is not None
        else fb._half_body_box(base_image)
    )
    tile_width = fb.BOARD_WIDTH // len(selected)
    band_height = fb.REF_BAND_IMAGE_HEIGHT + fb.REF_BAND_CAPTION
    with Image.open(sheet_path) as bottom_source:
        bottom = bottom_source.convert("RGB")
    if bottom.width != fb.BOARD_WIDTH:
        bottom = bottom.resize(
            (fb.BOARD_WIDTH, int(bottom.height * fb.BOARD_WIDTH / bottom.width))
        )

    height = (
        fb.REF_BAND_HEADER + band_height + 8 + bottom.height + fb.REF_BAND_FOOTER
    )
    canvas = Image.new("RGB", (fb.BOARD_WIDTH, height), fb.BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 10),
        f"REFERENCE ONLY - DO NOT LABEL｜{source_pack} 代表差分（仅参考，不标注）",
        fill=(255, 120, 120),
        font=fb._font(14),
    )

    for position, sprite in enumerate(selected):
        image = assets.load(sprite)
        if base.face is not None and sprite.name != base.name:
            image = fb.composite_face(base_image, image, base.face)
        cropped = image.convert("RGBA").crop(crop)
        thumb = cropped.copy()
        thumb.thumbnail((tile_width, fb.REF_BAND_IMAGE_HEIGHT), Image.LANCZOS)
        fitted = Image.new(
            "RGBA",
            (tile_width, fb.REF_BAND_IMAGE_HEIGHT),
            (*fb.BACKGROUND, 255),
        )
        fitted.paste(
            thumb,
            (
                (tile_width - thumb.width) // 2,
                (fb.REF_BAND_IMAGE_HEIGHT - thumb.height) // 2,
            ),
            thumb,
        )
        x = position * tile_width
        y = fb.REF_BAND_HEADER
        canvas.paste(fitted, (x, y))
        draw.rectangle(
            [x, y, x + tile_width - 1, y + fb.REF_BAND_IMAGE_HEIGHT],
            outline=(90, 90, 100),
        )
        draw.text(
            (x + 6, y + fb.REF_BAND_IMAGE_HEIGHT + 6),
            f"REF {sprite.name}"[:30],
            fill=(230, 200, 200),
            font=fb._font(10),
        )

    bottom_top = fb.REF_BAND_HEADER + band_height + 8
    canvas.paste(bottom, (0, bottom_top))
    draw.rectangle(
        [0, bottom_top, fb.BOARD_WIDTH - 1, bottom_top + bottom.height - 1],
        outline=(70, 90, 120),
    )
    draw.text(
        (12, bottom_top + bottom.height + 8),
        f"01 BASE=该角色常态 0 点；其余待标（{pack} g{group_index}）",
        fill=(255, 236, 140),
        font=fb._font(13),
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    output_path = out_dir / f"{pack}_g{group_index}_refband.png"
    fb._atomic_write_bytes(output_path, fb._encode_png(canvas))
    return {
        "image": _posix(output_path),
        "width": canvas.width,
        "height": canvas.height,
        "sourcePack": source_pack,
        "count": len(selected),
        "sprites": [sprite.name for sprite in selected],
        "crop": fb._crop_dict(
            crop, "faceRect" if base.face is not None else "halfBody"
        ),
        "note": REF_BAND_NOTE,
    }


def _prompt_for(
    *,
    pack: str,
    group_index: int,
    manifest: Mapping[str, Any],
    extractor: sc.ScriptContext,
    prompts_dir: Path,
    face_dir: Path,
    ref_band_note: str | None,
) -> Path:
    contexts: list[tuple[Mapping[str, Any], Mapping[str, Any]]] = []
    for item in manifest.get("items") or []:
        if not isinstance(item, Mapping):
            continue
        sprite = item.get("sprite")
        if not isinstance(sprite, str):
            continue
        alias = item.get("alias") if isinstance(item.get("alias"), str) else None
        contexts.append(
            (item, extractor.sprite_context(pack, sprite, alias=alias))
        )
    path = prompts_dir / f"{pack}_g{group_index}.prompt.md"
    _write_text(
        path,
        sc._prompt_markdown(
            pack=pack,
            group_index=group_index,
            manifest=manifest,
            contexts=contexts,
            ref_band_note=ref_band_note,
            face_dir=face_dir,
        ),
    )
    return path


def _signature(
    pack: str, manifest: Mapping[str, Any], label: str
) -> tuple[str, ...] | None:
    items = manifest.get("items")
    if not isinstance(items, list):
        return None
    try:
        return structure_signature(pack, items, label=label)
    except InheritanceError:
        return None


def build_night_plan(options: NightOptions | None = None) -> dict[str, Any]:
    options = options or NightOptions()
    layout = fb.load_json(options.layout_path)
    catalog = fb.load_json(options.catalog_path)
    if not isinstance(layout, Mapping) or not isinstance(catalog, Mapping):
        raise NightPlanError("layout/catalog 顶层必须是对象")

    candidates, portraits, assets_by_pack = collect_candidates(
        layout=layout,
        catalog=catalog,
        assets_dir=options.assets_dir,
        max_diffs=options.max_diffs,
    )
    selected = select_candidates(
        candidates, count=options.count, exclude=options.exclude
    )
    if not selected:
        raise NightPlanError("没有满足条件的角色包")

    entity_index = _entity_index(catalog)
    extractor = sc.ScriptContext(
        stories_root=options.stories_root,
        layout_path=options.layout_path,
        bgm_catalog_path=options.bgm_catalog_path,
    )
    generated_at = fb._now(options.fixed_time)
    if options.render:
        for directory in (
            options.face_dir,
            options.prompts_dir,
            options.compare_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

    pack_entries: list[dict[str, Any]] = []
    total_groups = total_label = total_inherited = 0
    total_compare = total_ref = 0

    for candidate in selected:
        pack = candidate.pack
        entry = portraits[pack.lower()]
        assets = assets_by_pack[pack]
        groups, skipped = fb.plan_groups(
            pack,
            entry,
            catalog,
            assets,
            max_diffs=options.max_diffs,
            portraits=portraits,
        )
        planned: list[dict[str, Any]] = []
        for group in groups:
            cells, crop, crop_source = fb.plan_cells(
                group, assets, max_diffs=options.max_diffs
            )
            manifest = {
                "schemaVersion": fb.SCHEMA_VERSION,
                "pack": pack,
                "groupIndex": group.group_index,
                "groupId": f"{pack}:g{group.group_index}",
                "image": f"{pack}_g{group.group_index}.png",
                "crop": fb._crop_dict(crop, crop_source),
                "items": fb._manifest_items(group, cells),
                "singleSprite": False,
            }
            planned.append(
                {
                    "group": group,
                    "cells": cells,
                    "crop": crop,
                    "manifest": manifest,
                    "signature": _signature(
                        pack, manifest, f"{pack}:g{group.group_index}"
                    ),
                }
            )

        base_signature: tuple[str, ...] | None = None
        if planned and planned[0]["group"].group_index == 0:
            base_signature = planned[0]["signature"]

        for item in planned:
            group_index = item["group"].group_index
            signature = item["signature"]
            if (
                group_index == 0
                or base_signature is None
                or signature is None
                or signature != base_signature
            ):
                item["labelRequired"] = True
                item["inheritFrom"] = None
            else:
                item["labelRequired"] = False
                item["inheritFrom"] = 0

        sheets_dir = options.face_dir
        rendered: dict[int, Path] = {}
        for item in planned:
            group_index = item["group"].group_index
            manifest_path = sheets_dir / f"{pack}_g{group_index}.manifest.json"
            image_path = sheets_dir / f"{pack}_g{group_index}.png"
            manifest = item["manifest"]
            manifest["labelRequired"] = item["labelRequired"]
            manifest["inheritFrom"] = item["inheritFrom"]
            if options.render:
                if item["labelRequired"]:
                    fb._atomic_write_bytes(
                        image_path,
                        fb._encode_png(
                            fb.render_group(
                                item["group"], item["cells"], item["crop"]
                            )
                        ),
                    )
                    rendered[group_index] = image_path
                fb._write_json(manifest_path, manifest)
            item["manifestPath"] = manifest_path

        aligned = [
            item
            for item in planned
            if item["inheritFrom"] == 0 and item["group"].group_index != 0
        ]
        pose_compare: dict[str, Any] | None = None
        if options.include_compare and aligned and planned:
            compare_groups = [planned[0]["group"]] + [item["group"] for item in aligned]
            compare_image, placements = render_group_compare_row(compare_groups, assets)
            compare_path = (
                options.compare_dir / f"{pack}_group_compare_4d.png"
            )
            if options.render:
                fb._atomic_write_bytes(
                    compare_path, fb._encode_png(compare_image)
                )
            pose_compare = {
                "image": _posix(compare_path),
                "width": compare_image.width,
                "height": compare_image.height,
                "dimensions": list(fb.STATE_DIMENSIONS),
                "groups": placements,
            }
            total_compare += 1

        ref_band: dict[str, Any] | None = None
        first = planned[0] if planned else None
        if (
            options.include_ref_band
            and first is not None
            and first["group"].group_index == 0
            and first["labelRequired"]
        ):
            source_pack = find_reference_pack(
                candidate,
                entity_index=entity_index,
                portraits=portraits,
                assets_dir=options.assets_dir,
            )
            if source_pack is not None and options.render:
                ref_band = render_reference_band(
                    pack=pack,
                    group_index=0,
                    sheet_path=rendered.get(0, options.face_dir / f"{pack}_g0.png"),
                    source_pack=source_pack,
                    source_entry=portraits[source_pack.lower()],
                    assets_dir=options.assets_dir,
                    out_dir=options.refband_dir,
                )
            if ref_band is not None:
                first["manifest"]["refBandPath"] = ref_band["image"]
                first["manifest"]["refBandSource"] = ref_band["sourcePack"]
                first["manifest"]["refBandNote"] = REF_BAND_NOTE
                total_ref += 1

        group_entries: list[dict[str, Any]] = []
        for item in planned:
            group_index = item["group"].group_index
            manifest = item["manifest"]
            prompt_path: Path | None = None
            if options.render and item["labelRequired"]:
                prompt_path = _prompt_for(
                    pack=pack,
                    group_index=group_index,
                    manifest=manifest,
                    extractor=extractor,
                    prompts_dir=options.prompts_dir,
                    face_dir=options.face_dir,
                    ref_band_note=(
                        REF_BAND_NOTE
                        if group_index == 0 and manifest.get("refBandPath")
                        else None
                    ),
                )
                manifest["promptPath"] = _posix(prompt_path)
                fb._write_json(item["manifestPath"], manifest)
            group_entries.append(
                {
                    "groupIndex": group_index,
                    "sheet": _posix(rendered[group_index])
                    if group_index in rendered
                    else None,
                    "manifest": _posix(item["manifestPath"]),
                    "prompt": _posix(prompt_path)
                    if prompt_path is not None
                    else None,
                    "labelRequired": item["labelRequired"],
                    "inheritFrom": item["inheritFrom"],
                    "resultPath": _posix(
                        options.results_dir / f"{pack}_g{group_index}.json"
                    ),
                    "crop": manifest["crop"],
                    "cellCount": len(manifest["items"]),
                    "signature": list(item["signature"])
                    if item["signature"] is not None
                    else None,
                }
            )
            total_groups += 1
            if item["labelRequired"]:
                total_label += 1
            else:
                total_inherited += 1

        pack_entries.append(
            {
                "pack": pack,
                "name": candidate.name,
                "frequency": candidate.frequency,
                "packRole": candidate.pack_role,
                "entityId": candidate.entity_id,
                "spriteCount": candidate.sprite_count,
                "groups": group_entries,
                "skippedGroups": skipped,
                "poseCompare": pose_compare,
                "refBand": ref_band,
                "resultPaths": [
                    group["resultPath"] for group in group_entries
                ],
                "status": "pending",
            }
        )

    plan = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "paths": {
            "face": _posix(options.face_dir),
            "prompts": _posix(options.prompts_dir),
            "compare": _posix(options.compare_dir),
            "refband": _posix(options.refband_dir),
            "results": _posix(options.results_dir),
        },
        "selection": {
            "count": len(pack_entries),
            "rank": "frequency desc; multi-group first on ties",
            "exclude": list(options.exclude),
            "maxDiffs": options.max_diffs,
            "candidateCount": len(candidates),
            "refBand": options.include_ref_band,
            "groupCompare": options.include_compare,
        },
        "packs": pack_entries,
        "totals": {
            "packs": len(pack_entries),
            "groups": total_groups,
            "labelGroups": total_label,
            "inheritedGroups": total_inherited,
            "sheets": total_label,
            "prompts": total_label,
            "compareImages": total_compare,
            "refBands": total_ref,
            "multiGroupPacks": sum(
                1 for item in pack_entries if len(item["groups"]) > 1
            ),
        },
    }
    if options.render:
        fb._write_json(options.night_dir / "plan.json", plan)
    return plan


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="夜间 B1 试跑：选包、出横条/manifest/prompt 与 plan（不跑 VLM）"
    )
    parser.add_argument("--layout", default=str(fb.DEFAULT_LAYOUT))
    parser.add_argument("--catalog", default=str(fb.DEFAULT_CATALOG))
    parser.add_argument("--assets", default=str(fb.DEFAULT_ASSETS))
    parser.add_argument("--night", default=str(DEFAULT_NIGHT_DIR))
    parser.add_argument("--stories", default=str(DEFAULT_STORIES))
    parser.add_argument("--bgm-catalog", default=str(DEFAULT_BGM_CATALOG))
    parser.add_argument("--count", type=int, default=DEFAULT_COUNT)
    parser.add_argument("--exclude", nargs="*", default=list(DEFAULT_EXCLUDE))
    parser.add_argument("--max-diffs", type=int, default=fb.MAX_DIFFS)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--no-ref-band", action="store_true")
    parser.add_argument("--no-compare", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="只选包，不写任何文件")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(list(argv) if argv is not None else None)
    options = NightOptions(
        layout_path=Path(args.layout),
        catalog_path=Path(args.catalog),
        assets_dir=Path(args.assets),
        night_dir=Path(args.night),
        stories_root=Path(args.stories),
        bgm_catalog_path=Path(args.bgm_catalog),
        count=args.count,
        exclude=tuple(args.exclude),
        max_diffs=args.max_diffs,
        fixed_time=args.fixed_time,
        render=not args.dry_run,
        include_ref_band=not args.no_ref_band,
        include_compare=not args.no_compare,
    )
    try:
        plan = build_night_plan(options)
    except NightPlanError as error:
        raise SystemExit(str(error)) from error
    if args.json:
        print(json.dumps(plan["totals"], ensure_ascii=False, indent=2))
    else:
        totals = plan["totals"]
        print(
            f"night plan: packs={totals['packs']} groups={totals['groups']} "
            f"label={totals['labelGroups']} inherit={totals['inheritedGroups']} "
            f"compare={totals['compareImages']} refbands={totals['refBands']} "
            f"dryRun={args.dry_run}"
        )
        for item in plan["packs"]:
            groups = ",".join(
                f"g{group['groupIndex']}"
                + ("*" if group["labelRequired"] else f"<-g{group['inheritFrom']}")
                for group in item["groups"]
            )
            print(
                f"  {item['pack']:<26} freq={item['frequency']:<5} "
                f"{item['name']} [{item['packRole']}] {groups}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
