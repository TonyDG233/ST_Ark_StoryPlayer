"""表情批次 R1：按 ``(pack, groupIndex)`` 生成单行横条、共用裁切框与清单。

只读 ``reference/game_assets``、``data/generated/portrait_layouts.json`` 与
``data/generated/character_catalog.json``；产物全部落在
``reference/tagging_work/face``。本模块不调用 VLM。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

import argparse
import json
import os
import sys

from PIL import Image, ImageDraw

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from build_portrait_layouts import (  # noqa: E402
    _clamp_square_box,
    _font,
    _portrait_lookup,
    _union_box,
    alpha_bbox,
    composite_face,
    compose_rgba,
    diff_square_crop_box,
    head_fallback_box,
    index_directory,
    mask_candidates,
    resolve,
    texture_candidates,
    visible_diff_bbox,
)

SCHEMA_VERSION = 2
EMOTIONS = (
    "平静",
    "微笑",
    "开心",
    "得意",
    "惊讶",
    "疑惑",
    "严肃",
    "生气",
    "冷酷",
    "担忧",
    "悲伤",
    "痛苦",
    "慌张",
    "害羞",
    "沉思",
    "无奈",
    "遮面不可辨",
)
EYE_STATES = ("open", "closed", "narrowed", "wide", "occluded")
MOUTH_STATES = ("closed", "talking", "smile", "frown", "open_wide", "occluded")

DEFAULT_LAYOUT = Path("data/generated/portrait_layouts.json")
DEFAULT_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_ASSETS = Path("reference/game_assets/4_visual_assets/characters")
DEFAULT_OUT = Path("reference/tagging_work/face")
DEFAULT_PACKS = ("char_003_kalts_1", "avg_4046_ebnhlz_1")
COMPARE_PACK = "avg_4046_ebnhlz_1"

BOARD_WIDTH = 1280
CELL_WIDTH = 320
CELL_IMAGE_HEIGHT = 280
CELL_CAPTION = 40
CELL_HEIGHT = CELL_IMAGE_HEIGHT + CELL_CAPTION
BOARD_HEIGHT = CELL_HEIGHT
MAX_DIFFS = 3
MAX_CELLS = 1 + MAX_DIFFS
COMPARE_CELL_SIZE = 640
COMPARE_HEADER = 40
COMPARE_CAPTION = 80
BACKGROUND = (18, 24, 34)
GREY = (128, 128, 128)
FACE_CROP_FACTOR = 1.5
MIN_FACE_CROP_SIDE = 200.0
HEAD_LOWER_RATIO = 0.2


class FaceBatchError(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class BuildOptions:
    layout_path: Path = DEFAULT_LAYOUT
    catalog_path: Path = DEFAULT_CATALOG
    assets_dir: Path = DEFAULT_ASSETS
    out_dir: Path = DEFAULT_OUT
    packs: tuple[str, ...] = DEFAULT_PACKS
    max_diffs: int = MAX_DIFFS
    fixed_time: str | None = None
    force: bool = False
    render: bool = True


@dataclass(frozen=True)
class SpriteInfo:
    pack: str
    group_index: int
    name: str
    alias: str
    is_body: bool
    face: tuple[float, float, float, float] | None
    bbox: tuple[int, int, int, int] | None
    raw_width: int | None
    raw_height: int | None

    @property
    def id(self) -> str:
        return f"{self.pack}|{self.group_index}|{self.name}"


@dataclass(frozen=True)
class CropFace:
    center_x: float
    center_y: float
    side: float


@dataclass
class GroupPlan:
    pack: str
    display_name: str
    group_index: int
    base: SpriteInfo
    diffs: list[SpriteInfo]
    sprites: list[SpriteInfo]
    face: tuple[float, float, float, float] | None
    prior_words: list[str]
    crop_face: CropFace | None = None


@dataclass
class CellPlan:
    sprite: SpriteInfo
    role: str
    image: Image.Image


@dataclass
class PackAssets:
    directory: Path
    index: dict[str, str]
    cache: dict[str, Image.Image] = field(default_factory=dict)

    def texture_name(self, sprite: SpriteInfo) -> str | None:
        return resolve(texture_candidates(sprite.name), self.index)

    def has(self, sprite: SpriteInfo) -> bool:
        return self.texture_name(sprite) is not None

    def load(self, sprite: SpriteInfo) -> Image.Image:
        cached = self.cache.get(sprite.name)
        if cached is not None:
            return cached
        texture = self.texture_name(sprite)
        if texture is None:
            raise FaceBatchError(f"缺少贴图：{self.directory.name}/{sprite.name}")
        mask_name = resolve(mask_candidates(sprite.name, None), self.index)
        mask = self.directory / mask_name if mask_name else None
        image, _scaled = compose_rgba(self.directory / texture, mask)
        self.cache[sprite.name] = image
        return image


def _now(fixed_time: str | None = None) -> str:
    if fixed_time:
        return fixed_time
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace(
        "+00:00", "Z"
    )


def load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def _write_json(path: Path, payload: Mapping[str, Any]) -> None:
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    _atomic_write_bytes(path, text.encode("utf-8"))


def _encode_png(image: Image.Image) -> bytes:
    from io import BytesIO

    buffer = BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def catalog_name(catalog: Mapping[str, Any], pack: str) -> str:
    characters = catalog.get("characters")
    entry = characters.get(pack) if isinstance(characters, Mapping) else None
    name = entry.get("name") if isinstance(entry, Mapping) else None
    return name if isinstance(name, str) and name else pack


def build_prior(
    pack: str, catalog: Mapping[str, Any], limit: int = 6
) -> list[str]:
    """仅用 ``observedSpeakers`` 构造先验词，不读剧情原文。"""
    characters = catalog.get("characters")
    entry = characters.get(pack) if isinstance(characters, Mapping) else None
    observed = entry.get("observedSpeakers") if isinstance(entry, Mapping) else None
    words: list[str] = []
    if isinstance(observed, list):
        for item in observed:
            if not isinstance(item, Mapping):
                continue
            name = item.get("name")
            if not isinstance(name, str) or not name or name in words:
                continue
            words.append(name)
            if len(words) >= limit:
                break
    return words


def _sprite_info(
    pack: str, group_index: int, sprite: Mapping[str, Any]
) -> SpriteInfo | None:
    name = sprite.get("name")
    if not isinstance(name, str) or not name or "[alpha]" in name.lower():
        return None
    alias = sprite.get("alias")
    face_raw = sprite.get("face")
    face: tuple[float, float, float, float] | None = None
    if isinstance(face_raw, (list, tuple)) and len(face_raw) == 4:
        face = tuple(float(value) for value in face_raw)  # type: ignore[assignment]
    bbox_raw = sprite.get("bbox")
    bbox: tuple[int, int, int, int] | None = None
    if isinstance(bbox_raw, (list, tuple)) and len(bbox_raw) == 4:
        bbox = tuple(int(value) for value in bbox_raw)  # type: ignore[assignment]
    raw_width = sprite.get("rawWidth")
    raw_height = sprite.get("rawHeight")
    return SpriteInfo(
        pack=pack,
        group_index=group_index,
        name=name,
        alias=alias if isinstance(alias, str) else "",
        is_body=bool(sprite.get("isBody")),
        face=face,
        bbox=bbox,
        raw_width=int(raw_width) if isinstance(raw_width, (int, float)) else None,
        raw_height=int(raw_height) if isinstance(raw_height, (int, float)) else None,
    )


def _choose_base(
    members: Sequence[SpriteInfo], body_sprite: str | None
) -> SpriteInfo:
    if body_sprite:
        for member in members:
            if member.name == body_sprite:
                return member
    for member in members:
        if member.is_body:
            return member
    return members[0]


def face_square_crop_box(
    face: Sequence[float],
    size: tuple[int, int],
    *,
    factor: float = FACE_CROP_FACTOR,
    minimum: float = MIN_FACE_CROP_SIDE,
) -> tuple[int, int, int, int]:
    """faceRect 居中扩成正方形，边长 ≥ max(w,h)*1.5 且不小于最小边长。"""
    x0, y0, x1, y1 = [float(value) for value in face]
    side = max((x1 - x0) * factor, (y1 - y0) * factor, minimum)
    return _clamp_square_box((x0 + x1) / 2, (y0 + y1) / 2, side, size)


def _crop_face_from_face(face: Sequence[float]) -> CropFace:
    x0, y0, x1, y1 = [float(value) for value in face]
    side = max(
        (x1 - x0) * FACE_CROP_FACTOR,
        (y1 - y0) * FACE_CROP_FACTOR,
        MIN_FACE_CROP_SIDE,
    )
    return CropFace((x0 + x1) / 2, (y0 + y1) / 2, side)


def _companion_face_entry(
    pack: str, portraits: Mapping[str, Mapping[str, Any]] | None
) -> tuple[SpriteInfo, float] | None:
    """干员包缺少 faceRect 时，取同名 AVG 包基体的 faceRect 与其原始边长。"""
    if not portraits or not pack.startswith("char_"):
        return None
    entry = portraits.get("avg_" + pack[len("char_") :])
    if entry is None:
        return None
    sprites = entry.get("sprites")
    if not isinstance(sprites, list):
        return None
    body_name = entry.get("bodySprite")
    candidates = [sprite for sprite in sprites if isinstance(sprite, Mapping)]
    ordered = sorted(
        candidates,
        key=lambda sprite: 0 if sprite.get("name") == body_name else 1,
    )
    for sprite in ordered:
        info = _sprite_info(pack, 0, sprite)
        if info is not None and info.face is not None:
            return info, float(info.raw_width or 0)
    return None


def _companion_crop_face(
    pack: str,
    portraits: Mapping[str, Mapping[str, Any]] | None,
    base: SpriteInfo,
) -> CropFace | None:
    companion = _companion_face_entry(pack, portraits)
    if companion is None:
        return None
    info, source_raw = companion
    face = info.face
    if face is None:
        return None
    x0, y0, x1, y1 = [float(value) for value in face]
    target_raw = float(base.raw_width or 0)
    scale = target_raw / source_raw if source_raw and target_raw else 1.0
    side = max(
        (x1 - x0) * FACE_CROP_FACTOR,
        (y1 - y0) * FACE_CROP_FACTOR,
        MIN_FACE_CROP_SIDE,
    )
    return CropFace((x0 + x1) / 2 * scale, (y0 + y1) / 2 * scale, side)


def plan_groups(
    pack: str,
    entry: Mapping[str, Any],
    catalog: Mapping[str, Any],
    assets: PackAssets,
    *,
    max_diffs: int = MAX_DIFFS,
    portraits: Mapping[str, Mapping[str, Any]] | None = None,
) -> tuple[list[GroupPlan], list[dict[str, Any]]]:
    sprites = entry.get("sprites")
    if not isinstance(sprites, list):
        return [], []
    grouped: dict[int, list[SpriteInfo]] = {}
    for sprite in sprites:
        if not isinstance(sprite, Mapping):
            continue
        group_index = sprite.get("groupIndex")
        group = group_index if isinstance(group_index, int) else 0
        info = _sprite_info(pack, group, sprite)
        if info is not None:
            grouped.setdefault(group, []).append(info)

    display_name = catalog_name(catalog, pack)
    prior_words = build_prior(pack, catalog)
    body_sprite = entry.get("bodySprite")
    body_sprite = body_sprite if isinstance(body_sprite, str) else None
    plans: list[GroupPlan] = []
    skipped: list[dict[str, Any]] = []
    for group_index in sorted(grouped):
        usable = [item for item in grouped[group_index] if assets.has(item)]
        if len(usable) <= 1:
            skipped.append(
                {
                    "pack": pack,
                    "groupIndex": group_index,
                    "reason": "usable<=1",
                    "sprites": [item.name for item in usable],
                }
            )
            continue
        base = _choose_base(usable, body_sprite)
        diffs = [item for item in usable if item.name != base.name]
        if not diffs:
            skipped.append(
                {
                    "pack": pack,
                    "groupIndex": group_index,
                    "reason": "no-diff",
                    "sprites": [item.name for item in usable],
                }
            )
            continue
        crop_face = (
            _crop_face_from_face(base.face)
            if base.face is not None
            else _companion_crop_face(pack, portraits, base)
        )
        plans.append(
            GroupPlan(
                pack=pack,
                display_name=display_name,
                group_index=group_index,
                base=base,
                diffs=diffs,
                sprites=usable,
                face=base.face,
                prior_words=prior_words,
                crop_face=crop_face,
            )
        )
    return plans, skipped


def _crop_dict(
    box: tuple[int, int, int, int], source: str
) -> dict[str, Any]:
    return {
        "x": int(box[0]),
        "y": int(box[1]),
        "width": int(box[2] - box[0]),
        "height": int(box[3] - box[1]),
        "source": source,
    }


def _cover_head_lower_edge(
    box: tuple[int, int, int, int],
    bbox: Sequence[int] | None,
    size: tuple[int, int],
) -> tuple[int, int, int, int]:
    """无 faceRect 的差分框仍需向下覆盖到头部下缘（嘴/下巴）。"""
    if not bbox:
        return box
    x0, y0, x1, y1 = [int(value) for value in bbox]
    lower = y0 + round((y1 - y0) * HEAD_LOWER_RATIO)
    center_y = (box[1] + box[3]) / 2
    if box[3] >= lower or center_y >= lower:
        return box
    side = max(box[2] - box[0], (lower - center_y) * 2)
    return _clamp_square_box((box[0] + box[2]) / 2, center_y, side, size)


def shared_crop(
    group: GroupPlan,
    base_image: Image.Image,
    diff_images: Sequence[Image.Image],
) -> tuple[tuple[int, int, int, int], str]:
    """同组共用裁切框：faceRect 居中成正方形，否则差分并集外扩 50%。"""
    if group.crop_face is not None:
        face = group.crop_face
        return (
            _clamp_square_box(face.center_x, face.center_y, face.side, base_image.size),
            "faceRect",
        )
    boxes: list[tuple[int, int, int, int] | None] = []
    for image in diff_images:
        if image.size != base_image.size:
            boxes.append(None)
            continue
        boxes.append(visible_diff_bbox(base_image, image))
    union = _union_box(boxes)
    bbox = alpha_bbox(base_image)
    if union is not None:
        box = diff_square_crop_box(union, base_image.size, pad_ratio=0.25)
        return _cover_head_lower_edge(box, bbox, base_image.size), "diffUnion"
    fallback = head_fallback_box(bbox) if bbox else (0, 0, base_image.width, base_image.height)
    return diff_square_crop_box(fallback, base_image.size, pad_ratio=0.25), "fallback"


def _cell_image(
    group: GroupPlan, assets: PackAssets, sprite: SpriteInfo
) -> Image.Image:
    image = assets.load(sprite)
    if group.face is None or group.base.name == sprite.name:
        return image
    base_image = assets.load(group.base)
    return composite_face(base_image, image, group.face)


def _diff_area_ratio(
    base_image: Image.Image,
    image: Image.Image,
    subject_box: tuple[int, int, int, int] | None,
) -> float:
    if image.size != base_image.size or subject_box is None:
        return 1.0
    box = visible_diff_bbox(base_image, image)
    if box is None:
        return 0.0
    area = max(0, box[2] - box[0]) * max(0, box[3] - box[1])
    subject = max(1, (subject_box[2] - subject_box[0]) * (subject_box[3] - subject_box[1]))
    return area / subject


def select_diffs(
    group: GroupPlan,
    base_image: Image.Image,
    candidates: Sequence[tuple[SpriteInfo, Image.Image]],
    *,
    max_diffs: int,
    fallback_area_ratio: float = 0.35,
) -> list[tuple[SpriteInfo, Image.Image]]:
    """优先保留局部差分；全身换装类大差分不参与面部裁切。"""
    bbox = alpha_bbox(base_image)
    subject_box = tuple(bbox) if bbox else None  # type: ignore[assignment]
    scored = [
        (sprite, image, _diff_area_ratio(base_image, image, subject_box))
        for sprite, image in candidates
    ]
    local = [item for item in scored if item[2] <= fallback_area_ratio]
    selected = local[:max_diffs] if local else scored[:max_diffs]
    if len(selected) < 2 and len(scored) > len(selected):
        selected = scored[:max_diffs]
    return [(sprite, image) for sprite, image, _ratio in selected]


def plan_cells(
    group: GroupPlan, assets: PackAssets, *, max_diffs: int = MAX_DIFFS
) -> tuple[list[CellPlan], tuple[int, int, int, int], str]:
    base_image = assets.load(group.base)
    candidates = [
        (sprite, _cell_image(group, assets, sprite)) for sprite in group.diffs
    ]
    selected = select_diffs(
        group, base_image, candidates, max_diffs=max_diffs
    )
    group.diffs = [sprite for sprite, _image in selected]
    diff_images = [image for _sprite, image in selected]
    box, source = shared_crop(group, base_image, diff_images)
    cells = [CellPlan(sprite=group.base, role="base", image=base_image)]
    for sprite, image in selected:
        cells.append(CellPlan(sprite=sprite, role="diff", image=image))
    return cells, box, source


def _render_cell(cell: CellPlan, cell_index: int, crop: tuple[int, int, int, int]) -> Image.Image:
    cropped = cell.image.convert("RGBA").crop(crop)
    resized = cropped.resize((CELL_WIDTH, CELL_WIDTH), Image.LANCZOS)
    top = (CELL_WIDTH - CELL_IMAGE_HEIGHT) // 2
    image_area = resized.crop((0, top, CELL_WIDTH, top + CELL_IMAGE_HEIGHT))
    canvas = Image.new("RGB", (CELL_WIDTH, CELL_HEIGHT), BACKGROUND)
    canvas.paste(image_area, (0, 0), image_area)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle([0, CELL_IMAGE_HEIGHT, CELL_WIDTH, CELL_HEIGHT], fill=(10, 14, 22))
    draw.text(
        (8, CELL_IMAGE_HEIGHT + 2),
        f"{cell_index:02d} {cell.role.upper()} {cell.sprite.name}"[:42],
        fill=(255, 236, 140) if cell.role == "base" else (190, 230, 255),
        font=_font(11),
    )
    alias = cell.sprite.alias or "-"
    draw.text(
        (8, CELL_IMAGE_HEIGHT + 19),
        f"alias={alias}"[:44],
        fill=(220, 228, 240),
        font=_font(10),
    )
    return canvas


def render_group(
    group: GroupPlan,
    cells: Sequence[CellPlan],
    crop: tuple[int, int, int, int],
) -> Image.Image:
    canvas = Image.new("RGB", (BOARD_WIDTH, BOARD_HEIGHT), BACKGROUND)
    row_width = len(cells) * CELL_WIDTH
    start_x = (BOARD_WIDTH - row_width) // 2
    for position, cell in enumerate(cells):
        canvas.paste(
            _render_cell(cell, position + 1, crop),
            (start_x + position * CELL_WIDTH, 0),
        )
    return canvas


def _manifest_items(
    group: GroupPlan, cells: Sequence[CellPlan]
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for position, cell in enumerate(cells):
        items.append(
            {
                "id": cell.sprite.id,
                "role": cell.role,
                "sprite": cell.sprite.name,
                "diff": None if cell.role == "base" else cell.sprite.name,
                "alias": cell.sprite.alias,
                "cellIndex": position + 1,
                "emotionPrior": list(group.prior_words),
            }
        )
    return items


def _group_paths(out_dir: Path, pack: str, group_index: int) -> tuple[Path, Path]:
    image_path = out_dir / f"{pack}_g{group_index}.png"
    manifest_path = out_dir / f"{pack}_g{group_index}.manifest.json"
    return image_path, manifest_path


def _group_complete(
    out_dir: Path, pack: str, group_index: int
) -> Mapping[str, Any] | None:
    image_path, manifest_path = _group_paths(out_dir, pack, group_index)
    if not image_path.is_file() or not manifest_path.is_file():
        return None
    try:
        manifest = load_json(manifest_path)
    except (OSError, ValueError):
        return None
    if not isinstance(manifest, Mapping):
        return None
    if manifest.get("pack") != pack or manifest.get("groupIndex") != group_index:
        return None
    if manifest.get("singleSprite") is not False:
        return None
    return manifest


def _half_body_box(image: Image.Image) -> tuple[int, int, int, int]:
    bbox = alpha_bbox(image)
    if not bbox:
        return (0, 0, image.width, image.height)
    x0, y0, x1, y1 = bbox
    side = max(x1 - x0, int((y1 - y0) * 0.6), 1)
    side = min(side, image.width, image.height)
    center_x = (x0 + x1) / 2
    center_y = y0 + side / 2
    return _clamp_square_box(center_x, center_y, side, image.size)


def render_group_compare(
    groups: Sequence[GroupPlan], assets: PackAssets
) -> tuple[Image.Image, list[dict[str, Any]]]:
    selected = {group.group_index: group for group in groups}
    width = COMPARE_CELL_SIZE * 2
    height = COMPARE_HEADER + COMPARE_CELL_SIZE + COMPARE_CAPTION
    canvas = Image.new("RGB", (width, height), BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 12),
        f"{selected[next(iter(selected))].pack} | group compare | poseState 待标",
        fill=(232, 238, 248),
        font=_font(14),
    )
    placements: list[dict[str, Any]] = []
    for position, group_index in enumerate((0, 1)):
        group = selected.get(group_index)
        if group is None:
            continue
        image = assets.load(group.base)
        box = _half_body_box(image)
        cropped = image.convert("RGBA").crop(box)
        resized = cropped.resize(
            (COMPARE_CELL_SIZE, COMPARE_CELL_SIZE), Image.LANCZOS
        )
        x = position * COMPARE_CELL_SIZE
        y = COMPARE_HEADER
        canvas.paste(resized, (x, y), resized)
        draw.rectangle([x, y, x + COMPARE_CELL_SIZE - 1, y + COMPARE_CELL_SIZE], outline=(70, 90, 120))
        draw.text(
            (x + 10, y + COMPARE_CELL_SIZE + 8),
            f"group {group_index} | 道具：? | 姿态：?",
            fill=(220, 228, 240),
            font=_font(14),
        )
        placements.append(
            {
                "groupIndex": group_index,
                "x": x,
                "y": y,
                "width": COMPARE_CELL_SIZE,
                "height": COMPARE_CELL_SIZE,
                "crop": _crop_dict(box, "halfBody"),
            }
        )
    return canvas, placements


def build_batches(options: BuildOptions) -> dict[str, Any]:
    if options.max_diffs < 1 or options.max_diffs > MAX_DIFFS:
        raise FaceBatchError(f"max_diffs 必须在 1..{MAX_DIFFS}")
    layout = load_json(options.layout_path)
    catalog = load_json(options.catalog_path)
    portraits = _portrait_lookup(layout if isinstance(layout, Mapping) else {})
    generated_at = _now(options.fixed_time)
    if options.render:
        options.out_dir.mkdir(parents=True, exist_ok=True)

    groups_meta: list[dict[str, Any]] = []
    single_sprite_groups: list[dict[str, Any]] = []
    written: list[str] = []
    resumed: list[str] = []
    compare_groups: list[GroupPlan] = []
    compare_assets: PackAssets | None = None

    for pack in options.packs:
        entry = portraits.get(pack.lower())
        if entry is None:
            raise FaceBatchError(f"layout 缺少角色包：{pack}")
        directory = options.assets_dir / pack
        if not directory.is_dir():
            raise FaceBatchError(f"素材目录不存在：{directory}")
        assets = PackAssets(directory=directory, index=index_directory(directory))
        groups, skipped = plan_groups(
            pack,
            entry,
            catalog,
            assets,
            max_diffs=options.max_diffs,
            portraits=portraits,
        )
        single_sprite_groups.extend(skipped)
        if pack == COMPARE_PACK:
            compare_groups = groups
            compare_assets = assets
        for group in groups:
            image_path, manifest_path = _group_paths(
                options.out_dir, group.pack, group.group_index
            )
            existing = None if options.force else _group_complete(
                options.out_dir, group.pack, group.group_index
            )
            if existing is not None:
                existing_items = existing.get("items")
                item_count = len(existing_items) if isinstance(existing_items, list) else 0
                resumed.append(str(existing.get("groupId")))
                groups_meta.append(
                    {
                        "pack": group.pack,
                        "groupIndex": group.group_index,
                        "groupId": existing.get("groupId"),
                        "image": existing.get("image"),
                        "manifest": manifest_path.name,
                        "crop": existing.get("crop"),
                        "cellCount": item_count,
                        "resumed": True,
                    }
                )
                continue
            cells, crop, crop_source = plan_cells(
                group, assets, max_diffs=options.max_diffs
            )
            group_id = f"{group.pack}:g{group.group_index}"
            image_name = image_path.name
            manifest = {
                "schemaVersion": SCHEMA_VERSION,
                "pack": group.pack,
                "groupIndex": group.group_index,
                "groupId": group_id,
                "image": image_name,
                "crop": _crop_dict(crop, crop_source),
                "items": _manifest_items(group, cells),
                "singleSprite": False,
            }
            if options.render:
                _atomic_write_bytes(image_path, _encode_png(render_group(group, cells, crop)))
                _write_json(manifest_path, manifest)
            written.append(group_id)
            groups_meta.append(
                {
                    "pack": group.pack,
                    "groupIndex": group.group_index,
                    "groupId": group_id,
                    "image": image_name,
                    "manifest": manifest_path.name,
                    "crop": manifest["crop"],
                    "cellCount": len(cells),
                    "resumed": False,
                }
            )

    compare_meta: dict[str, Any] | None = None
    if compare_groups and compare_assets is not None and options.render:
        compare_image, placements = render_group_compare(
            compare_groups, compare_assets
        )
        compare_path = options.out_dir / f"{COMPARE_PACK}_group_compare.png"
        _atomic_write_bytes(compare_path, _encode_png(compare_image))
        compare_meta = {
            "image": compare_path.name,
            "width": compare_image.width,
            "height": compare_image.height,
            "groups": placements,
        }

    summary = {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": generated_at,
        "packs": list(options.packs),
        "maxDiffs": options.max_diffs,
        "groupCount": len(groups_meta),
        "cellCount": sum(int(item["cellCount"]) for item in groups_meta),
        "writtenGroups": written,
        "resumedGroups": resumed,
        "singleSpriteGroups": single_sprite_groups,
        "groups": groups_meta,
        "groupCompare": compare_meta,
    }
    if options.render:
        _write_json(options.out_dir / "manifest.json", summary)
    return summary


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="生成 R1 表情单行横条与清单（不跑 VLM）"
    )
    parser.add_argument("--layout", default=str(DEFAULT_LAYOUT))
    parser.add_argument("--catalog", default=str(DEFAULT_CATALOG))
    parser.add_argument("--assets", default=str(DEFAULT_ASSETS))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--packs", nargs="+", default=list(DEFAULT_PACKS))
    parser.add_argument("--max-diffs", type=int, default=MAX_DIFFS)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--dry-run", action="store_true", help="只算分组，不落图片")
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: Iterable[str] | None = None) -> int:
    args = _build_parser().parse_args(list(argv) if argv is not None else None)
    options = BuildOptions(
        layout_path=Path(args.layout),
        catalog_path=Path(args.catalog),
        assets_dir=Path(args.assets),
        out_dir=Path(args.out),
        packs=tuple(args.packs),
        max_diffs=args.max_diffs,
        fixed_time=args.fixed_time,
        force=args.force,
        render=not args.dry_run,
    )
    try:
        summary = build_batches(options)
    except FaceBatchError as error:
        raise SystemExit(str(error)) from error
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"face batches: packs={len(summary['packs'])} "
            f"groups={summary['groupCount']} cells={summary['cellCount']} "
            f"written={len(summary['writtenGroups'])} resumed={len(summary['resumedGroups'])} "
            f"single={len(summary['singleSpriteGroups'])}"
        )
        for group in summary["groups"]:
            crop = group["crop"]
            print(
                f"  {group['groupId']} cells={group['cellCount']} "
                f"crop=({crop['x']},{crop['y']},{crop['width']},{crop['height']}) "
                f"{group['image']}"
            )
        if summary["groupCompare"]:
            print(f"  compare: {summary['groupCompare']['image']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

