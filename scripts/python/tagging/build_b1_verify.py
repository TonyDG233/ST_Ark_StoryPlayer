"""b1_verify_3packs 打包器：零截断分页、同组同裁切、同组 $1 参考带与页级 prompt。

产物只落 ``reference/tagging_tasks/portrait_face/b1_verify_3packs``（gitignored）。
本模块只读 ``reference/game_assets``、``data/generated``，不调用 VLM，也不写
``data/``；官方台词只写进任务包的 ``prompts/`` 隔离区。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import math
import re
import sys

from PIL import Image, ImageDraw

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging import face_batches as fb  # noqa: E402
from tagging import script_context as sc  # noqa: E402

SCHEMA_VERSION = 1
BATCH_ID = "b1_verify_3packs"
DEFAULT_OUT = Path("reference/tagging_tasks/portrait_face/b1_verify_3packs")
DEFAULT_PACKS = ("char_010_chen_1", "avg_003_kalts_1", "char_002_amiya_1")

PER_PAGE_DIFFS = 3
MIN_CROP_SIDE = 160
# 超过主体 bbox 35% 的差分视为整身/镜像/剪影等非表情变体，不进入 face 队列。
BODY_DIFF_AREA_RATIO = 0.35
FACE_PAD_RATIO = 0.25
DIFF_PAD_RATIO = 0.25
PAGE_WIDTH = 1280
CELL_SIZE = 320
CELL_CAPTION = 64
PAGE_HEIGHT = CELL_SIZE + CELL_CAPTION
REF_BAND_NOTE = "REFERENCE ONLY - DO NOT LABEL"
REF_BAND_MAX_TILES = 6
PAGE_THUMB_WIDTH = 1200
STATE_FIELDS = {
    "compareImage": None,
    "outfit": None,
    "prop": None,
    "pose": None,
    "sceneUsage": None,
    "shortLabel": None,
}


class B1Error(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class B1Options:
    layout_path: Path = fb.DEFAULT_LAYOUT
    catalog_path: Path = fb.DEFAULT_CATALOG
    assets_dir: Path = fb.DEFAULT_ASSETS
    out_dir: Path = DEFAULT_OUT
    stories_root: Path = sc.DEFAULT_STORIES
    bgm_catalog_path: Path = sc.DEFAULT_BGM_CATALOG
    packs: tuple[str, ...] = DEFAULT_PACKS
    fixed_time: str | None = None
    render: bool = True
    write_prompts: bool = True


def _posix(path: Path) -> str:
    return path.as_posix()


def _load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _natural_key(sprite: fb.SpriteInfo) -> tuple[int, str]:
    stem = sprite.name.split("$", 1)[0]
    numbers = re.findall(r"\d+", stem)
    return (int(numbers[-1]) if numbers else 10**9, sprite.name)


def paginate(diffs: Sequence[fb.SpriteInfo], per_page: int = PER_PAGE_DIFFS) -> list[list[fb.SpriteInfo]]:
    """把整组差分按固定格数切开；只决定页数，绝不丢弃任何差分。"""
    if per_page < 1:
        raise B1Error("per_page 必须 ≥1")
    return [list(diffs[index : index + per_page]) for index in range(0, len(diffs), per_page)]


def diff_id(pack: str, group_index: int, sprite: fb.SpriteInfo) -> str:
    return f"{pack}|{group_index}|{sprite.name}"


def _base_record(base: fb.SpriteInfo) -> dict[str, Any]:
    return {
        "id": base.id,
        "sprite": base.name,
        "role": "base",
        "labelRequired": False,
    }


def _diff_record(
    pack: str,
    group_index: int,
    sprite: fb.SpriteInfo,
    diff_index: int,
    *,
    cell_mode: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    record: dict[str, Any] = {
        "id": diff_id(pack, group_index, sprite),
        "sprite": sprite.name,
        "diffIndex": diff_index,
        "alias": sprite.alias,
        "scriptHitCount": 0,
    }
    if cell_mode is not None:
        record["cellMode"] = dict(cell_mode)
    return record


def _compositor_summary(modes: Mapping[str, Mapping[str, Any]]) -> dict[str, int]:
    """合成器静态断言计数，供 selfcheck 复核。"""
    return {
        "cells": len(modes),
        "wholeBodyDiffs": sum(1 for mode in modes.values() if mode.get("wholeBody")),
        "wholeBodyResizedIntoFaceRect": sum(
            1
            for mode in modes.values()
            if mode.get("wholeBody") and mode.get("composited")
        ),
        "alphaTexRequired": sum(1 for mode in modes.values() if mode.get("alphaTex")),
        "alphaTexVerified": sum(
            1
            for mode in modes.values()
            if mode.get("alphaTex") and mode.get("alphaVerified")
        ),
    }


def _crop_payload(box: Sequence[int], source: str) -> dict[str, Any]:
    return {
        "source": source,
        "box": [int(value) for value in box],
        "minSide": MIN_CROP_SIDE,
    }


def _face_valid(image: Image.Image, crop: Sequence[int]) -> bool:
    cropped = image.convert("RGBA").crop(tuple(int(value) for value in crop))
    alpha = cropped.getchannel("A").point(lambda value: 255 if value > 8 else 0)
    return alpha.getbbox() is not None


def shared_crop_box(
    group: fb.GroupPlan,
    base_image: Image.Image,
    diff_images: Sequence[Image.Image],
) -> tuple[tuple[int, int, int, int], str]:
    """同组唯一裁切：经 diffUnion 防炸框守卫后固定，决策记入 ``group.crop_decision``。"""
    decision = fb.plan_head_crop(group, base_image, diff_images)
    group.crop_decision = decision
    return decision.box, decision.source


def classify_diffs(
    group: fb.GroupPlan,
    assets: fb.PackAssets,
    base_image: Image.Image,
) -> tuple[list[fb.SpriteInfo], list[dict[str, Any]]]:
    """把贴图分成表情差分与非表情变体（整身镜像/剪影），后者不进 face 队列。

    差异面积一律用**原始差分图**计算，不能用贴脸合成后的图：
    - 整身差分（``isWholeBody`` 或与 BASE 原始同尺寸且 >512）按整图比较，
      姿态/换装级大改（>35%）排除，只变脸的小改保留；
    - 128×128 脸贴片原始尺寸 ≠ BASE，只能贴到 faceRect，天然是局部表情，保留；
    - 其它与 BASE 同尺寸的非整身图仍按原始可见差异面积判定。
    """
    bbox = fb.alpha_bbox(base_image)
    subject = tuple(bbox) if bbox else None  # type: ignore[assignment]
    valid: list[fb.SpriteInfo] = []
    excluded: list[dict[str, Any]] = []
    for sprite in group.diffs:
        image = assets.load(sprite)
        if image.size != base_image.size:
            whole_body = fb.is_whole_body_diff(group.base, sprite, image, base_image)
            ratio = 1.0 if whole_body else 0.0
        else:
            ratio = fb._diff_area_ratio(base_image, image, subject)
        record = {
            "sprite": sprite.name,
            "alias": sprite.alias,
            "diffAreaRatio": round(float(ratio), 4),
        }
        if ratio > BODY_DIFF_AREA_RATIO:
            record["reason"] = "bodyOrShadowVariant"
            excluded.append(record)
        else:
            valid.append(sprite)
    return sorted(valid, key=_natural_key), excluded


def _refband_sprite_allowed(name: str, base_name: str, pack: str) -> bool:
    """参考带 sprite 是否属于同包 group 0 的允许集合。

    两套命名二选一：
    - ``$N`` 组（avg 差分）只允许基体与 ``$1``，``$2+`` 是换装/战损身体基图；
    - 无 ``$N`` 的 ``char_*`` 组（``char_*_1..N``）允许同组全部 ``char_*_N``，
      不得因为「没有 ``$1``」退化成只剩 BASE；
    - ``<base>#N`` 命名（``char_*`` 无 ``$`` 差分）精确等于基体名加 ``#`` 纯数字。
    """
    if name == base_name:
        return True
    if "$" in name:
        return name.endswith("$1")
    if re.fullmatch(rf"{re.escape(base_name)}#[0-9]+", name):
        return True
    if pack.startswith("char_"):
        stem = base_name.rstrip("0123456789")
        if name.startswith(stem) and name[len(stem) :].isdigit() and len(name) > len(stem):
            return True
        prefix = f"{pack}_"
        return name.startswith(prefix) and name[len(prefix) :].isdigit()
    return False


def refband_source_sprites(
    group: fb.GroupPlan, excluded: Sequence[str] = ()
) -> list[fb.SpriteInfo]:
    """参考带只取同包 group 0：``$N`` 组限基体/``$1``；``char_*`` 组取全部有效差分。

    ``excluded`` 是已判定的非表情差分（整身/剪影变体），不进入参考带。
    """
    excluded_names = set(excluded)
    candidates = [sprite for sprite in group.sprites if sprite.name not in excluded_names]
    uses_dollar = any("$" in sprite.name for sprite in group.sprites)
    if uses_dollar:
        allowed = [
            sprite
            for sprite in candidates
            if sprite.name == group.base.name or sprite.name.endswith("$1")
        ]
        diffs = sorted(
            (sprite for sprite in allowed if sprite.name != group.base.name), key=_natural_key
        )
        sampled = fb._evenly_spaced(diffs, REF_BAND_MAX_TILES - 1) if diffs else []
        return [group.base, *sampled]
    diffs = sorted(
        (sprite for sprite in candidates if sprite.name != group.base.name), key=_natural_key
    )
    return [group.base, *diffs]


def validate_refband_sprites(sprites: Sequence[str], base_name: str, pack: str) -> None:
    if not sprites:
        raise B1Error(f"{pack} 参考带为空")
    for name in sprites:
        if any(token in name for token in ("$2", "$3", "$4")):
            raise B1Error(f"参考带混入换装/战损基图：{name}")
        if not _refband_sprite_allowed(name, base_name, pack):
            raise B1Error(f"参考带 sprite 不在同包 group 0 允许范围：{name}")


def _ensure_dirs(root: Path) -> None:
    for name in ("pages", "refbands", "prompts", "results", "merged", "reports"):
        (root / name).mkdir(parents=True, exist_ok=True)


def _render_cell(
    *,
    image: Image.Image,
    crop: Sequence[int],
    role: str,
    sprite: fb.SpriteInfo,
    diff_index: int | None,
    cell_index: int,
    page_no: int,
    total_pages: int,
    crop_source: str,
) -> Image.Image:
    cropped = image.convert("RGBA").crop(tuple(int(value) for value in crop))
    resized = cropped.resize((CELL_SIZE, CELL_SIZE), Image.LANCZOS)
    canvas = Image.new("RGB", (CELL_SIZE, PAGE_HEIGHT), fb.BACKGROUND)
    canvas.paste(resized, (0, 0), resized)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([0, CELL_SIZE, CELL_SIZE, PAGE_HEIGHT], fill=(10, 14, 22))
    draw.text(
        (8, CELL_SIZE + 2),
        f"P{page_no}/{total_pages} C{cell_index} {role.upper()} {sprite.name}"[:44],
        fill=(255, 236, 140) if role == "base" else (190, 230, 255),
        font=fb._font(11),
    )
    draw.text(
        (8, CELL_SIZE + 19),
        f"diffIndex={diff_index if diff_index is not None else '-'} crop={crop_source}"[:44],
        fill=(210, 222, 238),
        font=fb._font(10),
    )
    draw.text(
        (8, CELL_SIZE + 35),
        f"alias={sprite.alias or '-'}"[:46],
        fill=(196, 206, 222),
        font=fb._font(10),
    )
    return canvas


def render_page(
    *,
    group: fb.GroupPlan,
    assets: fb.PackAssets,
    crop: Sequence[int],
    crop_source: str,
    diffs: Sequence[tuple[fb.SpriteInfo, int]],
    page_no: int,
    total_pages: int,
) -> Image.Image:
    canvas = Image.new("RGB", (PAGE_WIDTH, PAGE_HEIGHT), fb.BACKGROUND)
    cells: list[Image.Image] = [
        _render_cell(
            image=assets.load(group.base),
            crop=crop,
            role="base",
            sprite=group.base,
            diff_index=None,
            cell_index=1,
            page_no=page_no,
            total_pages=total_pages,
            crop_source=crop_source,
        )
    ]
    for position, (sprite, diff_index) in enumerate(diffs, start=2):
        cells.append(
            _render_cell(
                image=fb._cell_image(group, assets, sprite),
                crop=crop,
                role="diff",
                sprite=sprite,
                diff_index=diff_index,
                cell_index=position,
                page_no=page_no,
                total_pages=total_pages,
                crop_source=crop_source,
            )
        )
    row_width = len(cells) * CELL_SIZE
    start_x = (PAGE_WIDTH - row_width) // 2
    for position, cell in enumerate(cells):
        canvas.paste(cell, (start_x + position * CELL_SIZE, 0))
    return canvas


def render_refband(
    *,
    group: fb.GroupPlan,
    assets: fb.PackAssets,
    crop: Sequence[int],
    excluded: Sequence[str] = (),
) -> tuple[Image.Image, list[str], bool]:
    sprites = refband_source_sprites(group, excluded)
    validate_refband_sprites([sprite.name for sprite in sprites], group.base.name, group.pack)
    base_image = assets.load(group.base)
    tile_width = min(CELL_SIZE, PAGE_WIDTH // len(sprites))
    image_height = 220
    caption = 40
    header = 36
    footer = 32
    height = header + image_height + caption + footer
    canvas = Image.new("RGB", (PAGE_WIDTH, height), fb.BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 9),
        f"{REF_BAND_NOTE}｜{group.pack} g{group.group_index} 同组参考（仅校准，不标注）",
        fill=(255, 120, 120),
        font=fb._font(14),
    )
    total_width = tile_width * len(sprites)
    start_x = (PAGE_WIDTH - total_width) // 2
    face_validated = True
    for position, sprite in enumerate(sprites):
        image = base_image if sprite.name == group.base.name else fb._cell_image(group, assets, sprite)
        if not _face_valid(image, crop):
            face_validated = False
        cropped = image.convert("RGBA").crop(tuple(int(value) for value in crop))
        thumb = cropped.copy()
        thumb.thumbnail((tile_width, image_height), Image.LANCZOS)
        fitted = Image.new("RGBA", (tile_width, image_height), (*fb.BACKGROUND, 255))
        fitted.paste(
            thumb,
            ((tile_width - thumb.width) // 2, (image_height - thumb.height) // 2),
            thumb,
        )
        x = start_x + position * tile_width
        y = header
        canvas.paste(fitted, (x, y))
        draw.rectangle([x, y, x + tile_width - 1, y + image_height], outline=(90, 90, 100))
        draw.text(
            (x + 6, y + image_height + 4),
            f"REF {sprite.name}"[: max(8, tile_width // 6)],
            fill=(232, 202, 202),
            font=fb._font(10 if tile_width >= 160 else 8),
        )
    draw.text(
        (12, header + image_height + caption + 6),
        f"sourcePack={group.pack} sourceGroup={group.group_index}｜{REF_BAND_NOTE}",
        fill=(255, 236, 140),
        font=fb._font(12),
    )
    if not face_validated:
        raise B1Error(f"{group.pack} 参考带存在人脸裁切为空")
    return canvas, [sprite.name for sprite in sprites], face_validated


def _fit(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    copy = image.convert("RGBA").copy()
    copy.thumbnail(size, Image.LANCZOS)
    return copy


def render_pack_preview(
    *,
    entry: Mapping[str, Any],
    base_image: Image.Image,
    crop: Sequence[int],
    crop_source: str,
    page_images: Sequence[Image.Image],
) -> Image.Image:
    header_height = 240
    page_scale = PAGE_THUMB_WIDTH / PAGE_WIDTH
    page_height = int(round(PAGE_HEIGHT * page_scale))
    label_height = 26
    height = header_height + len(page_images) * (page_height + label_height) + 16
    canvas = Image.new("RGB", (PAGE_WIDTH, height), fb.BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (16, 10),
        f"{entry['pack']}｜{entry.get('displayName') or ''}｜g{entry['groupIndex']}",
        fill=(236, 242, 252),
        font=fb._font(18),
    )
    tile = 140
    base_thumb = _fit(base_image, (tile, tile))
    base_x, base_y = 16, 48
    canvas.paste(base_thumb, (base_x, base_y), base_thumb)
    scale = base_thumb.width / base_image.width
    x0, y0, x1, y1 = (int(value) for value in crop)
    draw.rectangle(
        [
            base_x + int(x0 * scale),
            base_y + int(y0 * scale),
            base_x + int(x1 * scale),
            base_y + int(y1 * scale),
        ],
        outline=(255, 120, 120),
        width=2,
    )
    draw.text((base_x, base_y + tile + 2), "BASE + crop", fill=(255, 236, 140), font=fb._font(10))
    cropped = base_image.convert("RGBA").crop(tuple(int(value) for value in crop))
    crop_thumb = _fit(cropped, (tile, tile))
    crop_x = base_x + tile + 16
    canvas.paste(crop_thumb, (crop_x, base_y), crop_thumb)
    draw.text((crop_x, base_y + tile + 2), "crop result", fill=(190, 230, 255), font=fb._font(10))
    lines = [
        f"fullGroupDiffCount={entry['fullGroupDiffCount']}  pages={entry['pageCount']}",
        f"crop.source={crop_source}  box={list(int(value) for value in crop)}  minSide={MIN_CROP_SIDE}",
        f"refband.sprites={', '.join(entry['refband']['sprites']) or '-'}",
        f"excluded={', '.join(item['sprite'] for item in entry.get('excludedDiffs') or []) or '-'}",
        f"expectedTotal={entry['expectedTotal']}  duplicate={entry['duplicate']}  missing={entry['missing']}",
        "页内文字：页号 / 格号 / 角色 / 差分序号 / 裁切来源；左侧 BASE 红框为同组裁切框。",
    ]
    text_x = crop_x + tile + 20
    for offset, line in enumerate(lines):
        draw.text((text_x, 56 + offset * 26), line[:96], fill=(214, 224, 240), font=fb._font(12))
    top = header_height
    for position, page_image in enumerate(page_images):
        draw.text(
            (16, top + 2),
            f"page {position + 1}/{len(page_images)} · diffs #{entry['pageSlices'][position][0]}-"
            f"{entry['pageSlices'][position][1]} · crop={crop_source}",
            fill=(255, 236, 140),
            font=fb._font(12),
        )
        scaled = page_image.resize((PAGE_THUMB_WIDTH, page_height), Image.LANCZOS)
        canvas.paste(scaled, ((PAGE_WIDTH - PAGE_THUMB_WIDTH) // 2, top + label_height))
        top += page_height + label_height
    return canvas


def render_b1_preview(entries: Sequence[Mapping[str, Any]], images: Sequence[Image.Image]) -> Image.Image:
    page_scale = PAGE_THUMB_WIDTH / PAGE_WIDTH
    page_height = int(round(PAGE_HEIGHT * page_scale))
    label_height = 30
    height = 20 + len(images) * (page_height + label_height) + 20
    canvas = Image.new("RGB", (PAGE_WIDTH, height), fb.BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    top = 12
    for entry, page_image in zip(entries, images):
        draw.text(
            (16, top),
            f"{entry['pack']}｜{entry.get('displayName') or ''}｜D={entry['fullGroupDiffCount']} "
            f"P={entry['pageCount']}｜page 1/{entry['pageCount']}",
            fill=(255, 236, 140),
            font=fb._font(13),
        )
        scaled = page_image.resize((PAGE_THUMB_WIDTH, page_height), Image.LANCZOS)
        canvas.paste(scaled, ((PAGE_WIDTH - PAGE_THUMB_WIDTH) // 2, top + label_height))
        top += page_height + label_height
    return canvas


def _quote(lines: Sequence[str | None]) -> str:
    return sc._quote_block(lines)


def _page_prompt_markdown(
    *,
    batch_root: Path,
    pack: str,
    display_name: str,
    group: fb.GroupPlan,
    page: Mapping[str, Any],
    all_diffs: Sequence[Mapping[str, Any]],
    excluded_diffs: Sequence[Mapping[str, Any]],
    crop: Sequence[int],
    crop_source: str,
    refband: Mapping[str, Any],
    contexts: Mapping[str, Mapping[str, Any]],
) -> str:
    total = int(page["totalPages"])
    page_no = int(page["page"])
    diff_records = list(page["diffs"])
    spectrum = page["spectrum"]
    lines = [
        f"# 表情打标 Prompt｜{pack}:g0:p{page_no}/{total}",
        "",
        f"- 角色：{display_name or pack}",
        f"- pageKey：`{page['pageKey']}`",
        f"- image：`{batch_root.as_posix()}/{page['image']}`",
        f"- manifest：`{batch_root.as_posix()}/{page['manifest']}`",
        f"- refband：`{batch_root.as_posix()}/{refband['image']}`",
        f"- refband provenance：`{batch_root.as_posix()}/{refband['provenance']}`",
        f"- crop：`{json.dumps(page['crop'], ensure_ascii=False)}`",
        "",
        f"> {REF_BAND_NOTE}：参考带仅用于校准常态与幅度，**不是待标对象**。",
        "> 官方台词只存在于本 `prompts/` 隔离区，禁止写入 results / merged / reports / data。",
        "",
        "## 零截断分页",
        "",
        f"- 该组有效差分总数 `fullGroupDiffCount = {page['fullGroupDiffCount']}`；"
        f"共 `{total}` 页，每页 1 BASE + ≤3 差分。",
        f"- 当前页为第 `{page_no}/{total}` 页，覆盖差分序号 "
        f"`{spectrum['pageSlice']}`；谱系位置 `{spectrum['position']}`。",
        "- 所有页的 `expectedIds` 并集必须恰好等于整组差分全集；不得抽样、Top N 或截断。",
        "",
        "## 完整差分索引（whole group）",
        "",
        "| diffIndex | sprite | alias | 所在页 |",
        "| ---: | --- | --- | ---: |",
    ]
    per_page = PER_PAGE_DIFFS
    for record in all_diffs:
        diff_index = int(record["diffIndex"])
        location = math.ceil(diff_index / per_page)
        lines.append(
            f"| {diff_index} | `{record['sprite']}` | {record['alias'] or '-'} | {location} |"
        )
    if excluded_diffs:
        lines.extend(
            [
                "",
                "### 已判定为非表情差分（不进入 face 队列，非抽样截断）",
                "",
                "| sprite | alias | diffAreaRatio | 原因 |",
                "| --- | --- | ---: | --- |",
            ]
        )
        for record in excluded_diffs:
            lines.append(
                f"| `{record['sprite']}` | {record.get('alias') or '-'} | "
                f"{record.get('diffAreaRatio')} | {record.get('reason')} |"
            )
    lines.extend(
        [
            "",
            "## BASE 锚点",
            "",
            f"- `id = {page['base']['id']}`，`sprite = {page['base']['sprite']}`，"
            "`role = base`，`labelRequired = false`。",
            "- BASE 是该角色/该组常态 0 点；冷脸角色默认 `平静`，其余差分按其相对 BASE 的五官变化判定。",
            "- BASE 不计入 `expectedIds`，不得在结果里重复标注。",
            "",
            "## 本页待标单元格",
            "",
            "| cell | role | id | sprite | diffIndex | alias |",
            "| ---: | --- | --- | --- | ---: | --- |",
            f"| 1 | base | `{page['base']['id']}` | `{page['base']['sprite']}` | - | - |",
        ]
    )
    for cell_index, record in enumerate(diff_records, start=2):
        lines.append(
            f"| {cell_index} | diff | `{record['id']}` | `{record['sprite']}` | "
            f"{record['diffIndex']} | {record['alias'] or '-'} |"
        )
    lines.extend(
        [
            "",
            "## 锁定规范",
            "",
            f"- `coreEmotion` 13 词：{'/'.join(fb.EMOTIONS)}；不得增删。",
            "- `faceOccluded: true` 仅当 `eyes` 与 `mouth` 同时为 `occluded`，或当前 sprite 有 `imageIssues`；此时 `coreEmotion=null`。",
            "- 仅遮眼或仅遮嘴（眼罩/墨镜/刘海/口罩/围巾）：`faceOccluded=false`，必须结合可见半脸给出 13 词之一。",
            "- `eyes` / `mouth` 不得为 null；`faceOccluded=false` 时禁止两者同时为 `occluded`。",
            "- `nuanceTags` 2–4 个：只写情绪/神态/语气微调；禁止眉/眼/睑/唇/嘴角/下颌/瞳孔/睫毛/鼻/脸等纯五官解剖。",
            "- `visualCue` 只写五官物理变化，不得抄台词。",
            "- `usageContexts` 1–2 个：抽象为可复用 RP 情景，禁止「剧情对话/常规对话/战斗指挥」等废话与单次事件。",
            f"- `evidenceSource`：{'/'.join(fb.EVIDENCE_SOURCES)}。",
            "- 证据下限（`faceOccluded=false` 且当前 sprite 无 `imageIssues` 时硬校验，按当前 sprite 单条目判定）：页级有有效 refband 必须含 `ref`；当前 sprite `scriptHitCount>0` 必须含 `script`；当前 sprite 有有效 alias 必须含 `alias`；禁止无故降级为 `visual`，禁止整页连坐。",
            "- `confidence`：双/多信号 0.85–0.95；单信号 0.70–0.84；<0.70 缺证据禁止提交。",
            f"- `eyes`：{'/'.join(fb.EYE_STATES)}；`mouth`：{'/'.join(fb.MOUTH_STATES)}。",
            "- 结果文件只写 `items`，禁止 `cells`；`items[].id` 必须恰好覆盖本页 `expectedIds`。",
            "- `imageIssues` 可选数组（页级容器）：五官裁切不全/黑图/花屏/空白/参考带错位/非人脸/差分不对应时必须上报，无异常写 `[]`；豁免只作用于上报的 sprite，不豁免同页其它条目。",
            "",
            "## 通用 usage / nuance 反例（校验器会拒绝）",
            "",
            "- `nuanceTags: [\"眉眼放松\", \"唇线平直\"]`：纯五官解剖 → 移入 `visualCue`。",
            "- `usageContexts: [\"常规对话\"]`：废话标签。",
            "- `usageContexts: [\"审阅申请\"]`：照抄单次事件，未抽象为可复用情景。",
            "",
            "## 剧本溯源证据（本地剧本文本，仅用于推理）",
            "",
            "- `bg/bgm/sfx/effects` 取自切换行邻近窗口，只作情绪与气氛线索；台词不得写入结果 JSON。",
            "",
        ]
    )
    for record, label in [(page["base"], "BASE"), *[(item, "DIFF") for item in diff_records]]:
        context = contexts.get(record["sprite"], {})
        lines.append(
            f"### {label} {record['sprite']}（hit={context.get('scriptHitCount', 0)}）"
        )
        lines.append("")
        entries = context.get("entries")
        if not isinstance(entries, list) or not entries:
            lines.append("> （未找到该立绘的切换行）")
            lines.append("")
            continue
        for item in entries:
            sfx = ",".join(item.get("sfx") or []) or "-"
            effects = ",".join(item.get("effects") or []) or "-"
            lines.append(
                f"- `{item.get('story')}` L{item.get('line')}｜chapter={item.get('chapter')}"
                f"｜bg={item.get('background')}｜bgm={item.get('bgm')}｜alias={item.get('alias') or '-'}"
                f"｜sfx={sfx}｜effects={effects}"
            )
            lines.append(_quote([item.get("stimulus"), *list(item.get("replies") or [])]))
            lines.append("")
    lines.extend(
        [
            "## 输出 JSON 模板（只允许 items，且只含本页差分）",
            "",
            "```json",
            "{",
            f'  "pageKey": "{page["pageKey"]}",',
            f'  "pack": "{pack}",',
            '  "groupIndex": 0,',
            f'  "page": {page_no},',
            '  "items": [',
            "    {",
            '      "id": "<本页 expectedIds 之一>",',
            '      "coreEmotion": "平静",',
            '      "faceOccluded": false,',
            '      "nuanceTags": ["克制无奈", "礼貌疏离"],',
            '      "eyes": "open",',
            '      "mouth": "closed",',
            '      "usageContexts": ["面对沉重真相或棘手妥协时", "评估局势、审慎追问时"],',
            '      "evidenceSource": "visual+script",',
            '      "confidence": 0.86,',
            '      "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。",',
            '      "reviewStatus": "auto"',
            "    }",
            "  ],",
            '  "imageIssues": []',
            "}",
            "```",
            "",
        ]
    )
    return "\n".join(line for line in lines if line is not None) + "\n"


def _contexts_for(
    extractor: sc.ScriptContext,
    pack: str,
    sprites: Sequence[fb.SpriteInfo],
) -> dict[str, Mapping[str, Any]]:
    contexts: dict[str, Mapping[str, Any]] = {}
    for sprite in sprites:
        contexts[sprite.name] = extractor.sprite_context(
            pack, sprite.name, alias=sprite.alias or None
        )
    return contexts


def _pack_entry(
    *,
    options: B1Options,
    root: Path,
    pack: str,
    group: fb.GroupPlan,
    assets: fb.PackAssets,
    display_name: str,
    extractor: sc.ScriptContext | None,
) -> dict[str, Any]:
    group_index = group.group_index
    base_image = assets.load(group.base)
    diffs, excluded = classify_diffs(group, assets, base_image)
    cell_modes: dict[str, dict[str, Any]] = {}
    diff_images: list[Image.Image] = []
    for sprite in diffs:
        image, mode = fb.cell_render(group, assets, sprite)
        diff_images.append(image)
        cell_modes[sprite.name] = mode
    diff_records = [
        _diff_record(
            pack, group_index, sprite, index, cell_mode=cell_modes.get(sprite.name)
        )
        for index, sprite in enumerate(diffs, start=1)
    ]
    pages = paginate(diffs)
    if not pages:
        raise B1Error(f"{pack} 无有效表情差分，单 sprite/纯变体组不应进入 b1")
    crop, crop_source = shared_crop_box(group, base_image, diff_images)
    decision = group.crop_decision
    crop_decision = decision.as_dict() if decision is not None else None
    candidate_ids = [
        diff_id(pack, group_index, sprite)
        for sprite in sorted(group.diffs, key=_natural_key)
    ]
    if decision is not None and decision.blocked:
        return {
            "pack": pack,
            "displayName": display_name,
            "entityId": None,
            "groupIndex": group_index,
            "base": _base_record(group.base),
            "sourceSpriteCount": len(group.sprites),
            "candidateDiffCount": len(candidate_ids),
            "candidateDiffIds": candidate_ids,
            "excludedDiffs": excluded,
            "excludedDiffIds": [
                f"{pack}|{group_index}|{item['sprite']}" for item in excluded
            ],
            "fullGroupDiffCount": len(diffs),
            "pageCount": 0,
            "expectedTotal": 0,
            "duplicate": 0,
            "missing": len(diffs),
            "allDiffIds": [record["id"] for record in diff_records],
            "allDiffs": diff_records,
            "pageSlices": [],
            "refband": None,
            "pages": [],
            "pageImages": [],
            "baseImage": base_image,
            "crop": _crop_payload(crop, crop_source),
            "cropDecision": crop_decision,
            "cropIssues": list(decision.issues),
            "blocked": True,
            "status": "blocked",
            "compositor": _compositor_summary(cell_modes),
        }
    total_pages = len(pages)
    refband_rel = f"refbands/{pack}__g{group_index}__refband.png"
    provenance_rel = f"refbands/{pack}__g{group_index}__refband.ref.json"
    page_images: list[Image.Image] = []
    page_entries: list[dict[str, Any]] = []
    page_slices: list[list[int]] = []
    contexts: dict[str, Mapping[str, Any]] = {}
    if extractor is not None:
        contexts = _contexts_for(extractor, pack, [group.base, *diffs])
    for record in diff_records:
        context = contexts.get(record["sprite"], {}) if contexts else {}
        hits = context.get("scriptHitCount", 0)
        record["scriptHitCount"] = (
            hits if isinstance(hits, int) and not isinstance(hits, bool) else 0
        )
    for page_no, slice_sprites in enumerate(pages, start=1):
        records = [diff_records[sprite_index] for sprite_index in range(
            (page_no - 1) * PER_PAGE_DIFFS, (page_no - 1) * PER_PAGE_DIFFS + len(slice_sprites)
        )]
        diff_indexes = [int(record["diffIndex"]) for record in records]
        page_slices.append([min(diff_indexes), max(diff_indexes)])
        page_key = f"{pack}|{group_index}|{page_no}"
        hits = contexts.get(group.base.name, {}).get("scriptHitCount", 0) if contexts else 0
        for record in records:
            hits += contexts.get(record["sprite"], {}).get("scriptHitCount", 0) if contexts else 0
        page_entry: dict[str, Any] = {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": BATCH_ID,
            "pageKey": page_key,
            "pack": pack,
            "groupIndex": group_index,
            "page": page_no,
            "totalPages": total_pages,
            "image": f"pages/{pack}__g{group_index}__p{page_no}.png",
            "manifest": f"pages/{pack}__g{group_index}__p{page_no}.manifest.json",
            "prompt": f"prompts/{pack}__g{group_index}__p{page_no}.prompt.md",
            "refband": refband_rel,
            "crop": _crop_payload(crop, crop_source),
            "cropDecision": crop_decision,
            "base": _base_record(group.base),
            "diffs": records,
            "expectedIds": [record["id"] for record in records],
            "fullGroupDiffCount": len(diffs),
            "spectrum": {
                "allDiffIds": [record["id"] for record in diff_records],
                "pageSlice": diff_indexes,
                "position": (
                    f"{diff_indexes[0]}-{diff_indexes[-1]}/{len(diffs)}"
                    if len(diff_indexes) > 1
                    else f"{diff_indexes[0]}/{len(diffs)}"
                ),
                "page": page_no,
                "totalPages": total_pages,
            },
            "scriptContext": {
                "scriptHitCount": hits,
                "promptPath": f"prompts/{pack}__g{group_index}__p{page_no}.prompt.md",
            },
            "groupState": dict(STATE_FIELDS),
            "imageIssues": [],
            "status": "pending",
        }
        page_entries.append(page_entry)
        if options.render:
            page_image = render_page(
                group=group,
                assets=assets,
                crop=crop,
                crop_source=crop_source,
                diffs=list(zip(slice_sprites, diff_indexes)),
                page_no=page_no,
                total_pages=total_pages,
            )
            page_images.append(page_image)
            fb._atomic_write_bytes(root / page_entry["image"], fb._encode_png(page_image))
        fb._write_json(root / page_entry["manifest"], page_entry)
        if options.write_prompts:
            prompt_text = _page_prompt_markdown(
                batch_root=root,
                pack=pack,
                display_name=display_name,
                group=group,
                page=page_entry,
                all_diffs=diff_records,
                excluded_diffs=excluded,
                crop=crop,
                crop_source=crop_source,
                refband={"image": refband_rel, "provenance": provenance_rel},
                contexts=contexts,
            )
            path = root / page_entry["prompt"]
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(prompt_text, encoding="utf-8", newline="\n")

    refband_excluded = [item["sprite"] for item in excluded]
    refband_sprites = refband_source_sprites(group, refband_excluded)
    validate_refband_sprites([sprite.name for sprite in refband_sprites], group.base.name, pack)
    if options.render:
        refband_image, refband_sprites_names, face_validated = render_refband(
            group=group, assets=assets, crop=crop, excluded=refband_excluded
        )
        fb._atomic_write_bytes(root / refband_rel, fb._encode_png(refband_image))
    else:
        refband_sprites_names = [sprite.name for sprite in refband_sprites]
        face_validated = True
    provenance = {
        "pack": pack,
        "groupIndex": group_index,
        "sourcePack": pack,
        "sourceGroupIndex": group_index,
        "sprites": refband_sprites_names,
        "faceValidated": face_validated,
        "note": REF_BAND_NOTE,
    }
    fb._write_json(root / provenance_rel, provenance)

    expected_total = sum(len(page["expectedIds"]) for page in page_entries)
    unique_expected = {item for page in page_entries for item in page["expectedIds"]}
    full_ids = {record["id"] for record in diff_records}
    duplicate = expected_total - len(unique_expected)
    missing = len(full_ids - unique_expected)
    candidate_ids = [
        diff_id(pack, group_index, sprite)
        for sprite in sorted(group.diffs, key=_natural_key)
    ]
    excluded_ids = [f"{pack}|{group_index}|{item['sprite']}" for item in excluded]
    entry: dict[str, Any] = {
        "pack": pack,
        "displayName": display_name,
        "entityId": None,
        "groupIndex": group_index,
        "base": _base_record(group.base),
        "sourceSpriteCount": len(group.sprites),
        "candidateDiffCount": len(candidate_ids),
        "candidateDiffIds": candidate_ids,
        "excludedDiffs": excluded,
        "excludedDiffIds": excluded_ids,
        "fullGroupDiffCount": len(diffs),
        "pageCount": total_pages,
        "expectedTotal": expected_total,
        "duplicate": duplicate,
        "missing": missing,
        "allDiffIds": [record["id"] for record in diff_records],
        "allDiffs": diff_records,
        "pageSlices": page_slices,
        "refband": {
            "image": refband_rel,
            "provenance": provenance_rel,
            "sprites": refband_sprites_names,
            "faceValidated": face_validated,
            "note": REF_BAND_NOTE,
        },
        "pages": page_entries,
        "pageImages": page_images,
        "baseImage": base_image,
        "crop": _crop_payload(crop, crop_source),
        "cropDecision": crop_decision,
        "cropIssues": [],
        "blocked": False,
        "compositor": _compositor_summary(cell_modes),
    }
    return entry


def _public_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in entry.items() if key not in {"pageImages", "baseImage"}}


def build_coverage(manifest: Mapping[str, Any]) -> dict[str, Any]:
    packs: dict[str, Any] = {}
    for entry in manifest.get("packs", []):
        pages = entry["pages"]
        expected_total = sum(len(page["expectedIds"]) for page in pages)
        expected = [item for page in pages for item in page["expectedIds"]]
        full_ids = set(entry["allDiffIds"])
        expected_set = set(expected)
        missing = full_ids - expected_set
        extra = expected_set - full_ids
        packs[entry["pack"]] = {
            "groupIndex": entry["groupIndex"],
            "sourceSpriteCount": entry.get("sourceSpriteCount"),
            "candidateDiffCount": entry.get("candidateDiffCount"),
            "excludedCount": len(entry.get("excludedDiffs") or []),
            "excludedDiffs": entry.get("excludedDiffs") or [],
            "fullGroupDiffCount": entry["fullGroupDiffCount"],
            "pages": entry["pageCount"],
            "expectedTotal": expected_total,
            "actualPages": len(pages),
            "duplicate": expected_total - len(expected_set),
            "missing": len(missing),
            "missingIds": sorted(missing),
            "extraIds": sorted(extra),
            "ok": not missing and not extra and expected_total == len(full_ids),
        }
    sum_expected = sum(item["expectedTotal"] for item in packs.values())
    sum_full = sum(item["fullGroupDiffCount"] for item in packs.values())
    duplicate_total = sum(item["duplicate"] for item in packs.values())
    missing_total = sum(item["missing"] for item in packs.values())
    return {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": BATCH_ID,
        "packs": packs,
        "totals": {
            "packs": len(packs),
            "pages": sum(item["actualPages"] for item in packs.values()),
            "fullGroupDiffCount": sum_full,
            "expectedTotal": sum_expected,
            "duplicate": duplicate_total,
            "missing": missing_total,
            "excluded": sum(item["excludedCount"] for item in packs.values()),
        },
        "assertions": {
            "sumExpectedEqualsSumFullDiff": sum_expected == sum_full,
            "zeroTruncation": missing_total == 0,
            "zeroDuplicate": duplicate_total == 0,
        },
    }


def selfcheck_batch(batch_dir: str | Path) -> dict[str, Any]:
    root = Path(batch_dir)
    manifest = _load_json(root / "batch_manifest.json")
    errors: list[str] = []
    for entry in manifest.get("packs", []):
        pack = entry["pack"]
        full_ids = set(entry.get("allDiffIds") or [])
        union: set[str] = set()
        total = 0
        base_id = entry["base"]["id"]
        if entry.get("blocked"):
            errors.append(
                f"{pack}: 裁切硬阻断："
                + "; ".join(
                    f"{item.get('type')}: {item.get('detail')}"
                    for item in entry.get("cropIssues") or []
                )
            )
            continue
        compositor = entry.get("compositor") or {}
        if compositor.get("wholeBodyResizedIntoFaceRect"):
            errors.append(
                f"{pack}: 整身差分被 resize 贴进 faceRect"
                f"（{compositor['wholeBodyResizedIntoFaceRect']} 格）"
            )
        if compositor.get("alphaTexRequired") != compositor.get("alphaTexVerified"):
            errors.append(f"{pack}: hub alphaTex 未全部通过遮罩校验")
        if len(full_ids) != entry["fullGroupDiffCount"]:
            errors.append(f"{pack}: allDiffIds 与 fullGroupDiffCount 不一致")
        if entry.get("sourceSpriteCount") is not None:
            expected_candidates = entry["fullGroupDiffCount"] + len(entry.get("excludedDiffs") or [])
            if entry["sourceSpriteCount"] != 1 + expected_candidates:
                errors.append(f"{pack}: sprites 未完整归类（base+valid+excluded）")
        candidate_ids = set(entry.get("candidateDiffIds") or [])
        if candidate_ids and candidate_ids != full_ids | set(entry.get("excludedDiffIds") or []):
            errors.append(f"{pack}: candidate 差分未被 valid/excluded 完整覆盖")
        for page in entry.get("pages", []):
            expected = page.get("expectedIds") or []
            total += len(expected)
            if base_id in expected:
                errors.append(f"{pack}: BASE 出现在 expectedIds")
            if page["base"].get("role") != "base" or page["base"].get("labelRequired") is not False:
                errors.append(f"{pack}: BASE 锚点标记错误")
            if not 1 <= len(page.get("diffs") or []) <= PER_PAGE_DIFFS:
                errors.append(f"{pack}: 页 {page['page']} 差分格数越界")
            if page["pageKey"] != f"{pack}|{entry['groupIndex']}|{page['page']}":
                errors.append(f"{pack}: pageKey 不一致")
            if page["fullGroupDiffCount"] != entry["fullGroupDiffCount"]:
                errors.append(f"{pack}: fullGroupDiffCount 不一致")
            if page["totalPages"] != entry["pageCount"]:
                errors.append(f"{pack}: totalPages 不一致")
            crop = page.get("crop") or {}
            decision = page.get("cropDecision") or {}
            box = crop.get("box") or [0, 0, 0, 0]
            guard_issues, _in_cell = fb.crop_guard_issues(
                box,
                subject_box=decision.get("subjectBox"),
                face_short=decision.get("faceShort"),
            )
            if page.get("blocked") or decision.get("blocked"):
                errors.append(f"{pack}: 页 {page['page']} 裁切硬阻断")
            for issue in guard_issues:
                errors.append(
                    f"{pack}: 页 {page['page']} {issue['type']}：{issue['detail']}"
                )
            if crop.get("source") == "diffUnion":
                min_side = min(MIN_CROP_SIDE, int(decision.get("limit") or MIN_CROP_SIDE))
                if box[2] - box[0] < min_side or box[3] - box[1] < min_side:
                    errors.append(
                        f"{pack}: diffUnion 裁切小于 {min_side}px（有效上限 {decision.get('limit')}）"
                    )
            for record in page.get("diffs") or []:
                if record["id"] not in expected:
                    errors.append(f"{pack}: diffs 与 expectedIds 不一致")
                mode = record.get("cellMode") or {}
                if mode.get("wholeBody") and mode.get("composited"):
                    errors.append(
                        f"{pack}: 整身差分 {record['sprite']} 被合成进 faceRect"
                    )
            union |= set(expected)
        if union != full_ids:
            errors.append(f"{pack}: 分页并集 != 差分全集")
        if total != len(union):
            errors.append(f"{pack}: 分页出现重复差分")
        provenance_path = root / entry["refband"]["provenance"]
        try:
            provenance = _load_json(provenance_path)
        except (OSError, ValueError) as exc:
            errors.append(f"{pack}: 参考带 provenance 读取失败（{exc}）")
            continue
        if provenance.get("sourcePack") != pack or provenance.get("sourceGroupIndex") != 0:
            errors.append(f"{pack}: 参考带来源不是同包 group 0")
        base_sprite = entry["base"]["sprite"]
        ref_sprites = provenance.get("sprites") or []
        excluded_sprites = {item["sprite"] for item in entry.get("excludedDiffs") or []}
        valid_sprites = {record["sprite"] for record in entry.get("allDiffs") or []}
        for name in ref_sprites:
            if any(token in name for token in ("$2", "$3", "$4")):
                errors.append(f"{pack}: 参考带混入 $2+：{name}")
                continue
            if not _refband_sprite_allowed(name, base_sprite, pack):
                errors.append(f"{pack}: 参考带 sprite 越界：{name}")
            if name in excluded_sprites:
                errors.append(f"{pack}: 参考带混入非表情差分：{name}")
        if pack.startswith("char_") and "$" not in base_sprite:
            expected_ref = valid_sprites | {base_sprite}
            missing_ref = expected_ref - set(ref_sprites)
            extra_ref = set(ref_sprites) - expected_ref
            if missing_ref:
                errors.append(f"{pack}: char 包参考带缺有效差分：{sorted(missing_ref)}")
            if extra_ref:
                errors.append(f"{pack}: char 包参考带含未知 sprite：{sorted(extra_ref)}")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": manifest.get("batchId", BATCH_ID),
        "ok": not errors,
        "errors": errors,
        "checkedPacks": len(manifest.get("packs", [])),
    }


def build_b1(options: B1Options | None = None) -> dict[str, Any]:
    options = options or B1Options()
    layout = _load_json(options.layout_path)
    catalog = _load_json(options.catalog_path)
    portraits = layout.get("portraits") if isinstance(layout, Mapping) else None
    if not isinstance(portraits, Mapping):
        portraits = layout if isinstance(layout, Mapping) else {}
    generated_at = fb._now(options.fixed_time)
    root = Path(options.out_dir)
    _ensure_dirs(root)
    extractor = (
        sc.ScriptContext(
            stories_root=options.stories_root,
            layout_path=options.layout_path,
            bgm_catalog_path=options.bgm_catalog_path,
        )
        if options.write_prompts
        else None
    )
    entries: list[dict[str, Any]] = []
    for pack in options.packs:
        raw = portraits.get(pack) or portraits.get(pack.lower())
        if not isinstance(raw, Mapping):
            raise B1Error(f"portrait_layouts 缺少 pack：{pack}")
        directory = Path(options.assets_dir) / pack
        if not directory.is_dir():
            raise B1Error(f"素材目录不存在：{directory}")
        assets = fb.PackAssets(directory=directory, index=fb.index_directory(directory))
        plans, _skipped = fb.plan_groups(
            pack, raw, catalog, assets, portraits=portraits
        )
        group = next((plan for plan in plans if plan.group_index == 0), None)
        if group is None:
            raise B1Error(f"{pack} 无可用 group 0")
        display_name = fb.catalog_name(catalog, pack)
        entry = _pack_entry(
            options=options,
            root=root,
            pack=pack,
            group=group,
            assets=assets,
            display_name=display_name,
            extractor=extractor,
        )
        entries.append(entry)

    coverage = build_coverage(
        {"packs": [entry for entry in entries]}
    )
    reports = root / "reports"
    fb._write_json(reports / "b1_coverage.json", coverage)
    manifest_payload: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": BATCH_ID,
        "generatedAt": generated_at,
        "generator": "scripts/python/tagging/build_b1_verify.py",
        "spec": "docs/specs/portrait_face_tagging_spec.md",
        "status": "pending",
        "packs": [_public_entry(entry) for entry in entries],
        "totals": {
            "packs": len(entries),
            "pages": sum(entry["pageCount"] for entry in entries),
            "fullGroupDiffCount": sum(entry["fullGroupDiffCount"] for entry in entries),
            "expectedTotal": sum(entry["expectedTotal"] for entry in entries),
        },
    }
    fb._write_json(root / "batch_manifest.json", manifest_payload)

    if options.render:
        all_page_previews: list[Image.Image] = []
        all_entries: list[Mapping[str, Any]] = []
        for entry in entries:
            if entry.get("blocked"):
                continue
            preview = render_pack_preview(
                entry=entry,
                base_image=entry["baseImage"],
                crop=entry["crop"]["box"],
                crop_source=entry["crop"]["source"],
                page_images=entry["pageImages"],
            )
            fb._atomic_write_bytes(
                reports / f"{entry['pack']}_preview.png", fb._encode_png(preview)
            )
            if entry["pageImages"]:
                all_page_previews.append(entry["pageImages"][0])
                all_entries.append(entry)
        if all_page_previews:
            overview = render_b1_preview(all_entries, all_page_previews)
            fb._atomic_write_bytes(reports / "b1_preview.png", fb._encode_png(overview))

    check = selfcheck_batch(root)
    fb._write_json(reports / "b1_selfcheck.json", check)
    if not check["ok"]:
        raise B1Error("; ".join(check["errors"]))
    if not all(coverage["assertions"].values()):
        raise B1Error(f"覆盖率断言失败：{coverage['assertions']}")
    return manifest_payload


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成 b1_verify_3packs 任务包（不调用 VLM）")
    parser.add_argument("--layout", type=Path, default=fb.DEFAULT_LAYOUT)
    parser.add_argument("--catalog", type=Path, default=fb.DEFAULT_CATALOG)
    parser.add_argument("--assets", type=Path, default=fb.DEFAULT_ASSETS)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--stories", type=Path, default=sc.DEFAULT_STORIES)
    parser.add_argument("--bgm-catalog", type=Path, default=sc.DEFAULT_BGM_CATALOG)
    parser.add_argument("--packs", nargs="+", default=list(DEFAULT_PACKS))
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--no-render", action="store_true")
    parser.add_argument("--no-prompts", action="store_true")
    parser.add_argument("--selfcheck-only", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    if args.selfcheck_only:
        report = selfcheck_batch(args.out_dir)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1
    options = B1Options(
        layout_path=args.layout,
        catalog_path=args.catalog,
        assets_dir=args.assets,
        out_dir=args.out_dir,
        stories_root=args.stories,
        bgm_catalog_path=args.bgm_catalog,
        packs=tuple(args.packs),
        fixed_time=args.fixed_time,
        render=not args.no_render,
        write_prompts=not args.no_prompts,
    )
    try:
        manifest = build_b1(options)
    except B1Error as exc:
        print(f"b1 failed: {exc}", file=sys.stderr)
        return 1
    print(
        json.dumps(
            {
                "batchId": manifest["batchId"],
                "packs": manifest["totals"]["packs"],
                "pages": manifest["totals"]["pages"],
                "fullGroupDiffCount": manifest["totals"]["fullGroupDiffCount"],
                "expectedTotal": manifest["totals"]["expectedTotal"],
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
