"""生成 b3 表情抽检拼图：按目标 sprite 的 groupIndex 取本组 BASE 与格位。

生成组优先按页 manifest 的格坐标从同页 PNG 截取；继承组用本组 base + faceRect
合成后裁切；``--tight-crop`` 统一改用源图按 faceRect 收紧。只读任务包与
``data/generated`` / ``reference/game_assets``，只写 ``--out-prefix`` 指定的 PNG
与同名 manifest。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

import argparse
import json
import math
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

try:
    from tagging import audit_batch_quality as audit  # noqa: E402
    from tagging import face_batches as fb  # noqa: E402
except ImportError as error:  # pragma: no cover - 环境装配失败时给出明确提示
    raise ImportError(
        "无法导入 tagging.audit_batch_quality / tagging.face_batches；"
        f"请从仓库 scripts/python 路径运行：{error}"
    ) from error

SCHEMA_VERSION = 1
GENERATOR = "scripts/python/tagging/build_spotcheck_sheet.py"

PAGE_WIDTH = 1280
PAGE_HEIGHT = 384
PAGE_CELL = 320

SHEET_BACKGROUND = (14, 18, 26)
HEADER_BACKGROUND = (22, 27, 37)
CELL_BACKGROUND = (24, 29, 39)
CELL_BORDER = (48, 57, 74)
IMAGE_BACKGROUND = (12, 16, 24)
TEXT_PRIMARY = (232, 238, 248)
TEXT_SECONDARY = (176, 190, 210)
TEXT_MUTED = (140, 154, 174)
CHECKER_DARK = (44, 48, 56)
CHECKER_LIGHT = (70, 76, 88)
CHECKER_SIZE = 16

CELL_WIDTH = 340
IMAGE_SIZE = 320
CELL_PAD = 10
CELL_TEXT_TOP = CELL_PAD + IMAGE_SIZE + 6
CELL_HEIGHT = 460
HEADER_HEIGHT = 46
THUMB_SIZE = 92

BADGE_COLORS = {
    "WEAK": ((82, 58, 18), (246, 184, 76)),
    "LOW": ((88, 30, 36), (242, 118, 122)),
    "R1": ((84, 34, 74), (238, 132, 214)),
    "R2": ((64, 36, 88), (198, 142, 240)),
    "R3": ((30, 52, 100), (136, 176, 255)),
    "INHERIT": ((52, 58, 72), (178, 190, 210)),
}

FONT_CANDIDATES = (
    Path(r"C:\Windows\Fonts\msyh.ttc"),
    Path(r"C:\Windows\Fonts\msyhbd.ttc"),
    Path(r"C:\Windows\Fonts\simhei.ttf"),
)

_FONT_CACHE: dict[int, ImageFont.FreeTypeFont | ImageFont.ImageFont] = {}


class SpotcheckError(ValueError):
    """输入不完整或批次结构异常。"""


@dataclass
class BatchContext:
    batch_dir: Path
    items: list[dict[str, Any]]
    pages: list[dict[str, Any]]
    layouts: Mapping[str, Any]
    hub: Mapping[str, Any]
    catalog: Mapping[str, Any]
    assets_root: Path
    page_images: dict[str, Image.Image] = field(default_factory=dict)


def _now_iso(fixed_time: str | None = None) -> str:
    if fixed_time:
        return fixed_time
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def _resolve(path: str | Path | None, default: Path) -> Path:
    if path is None or str(path) == "":
        return default
    candidate = Path(path)
    return candidate if candidate.is_absolute() else _repo_root() / candidate


def _font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    cached = _FONT_CACHE.get(size)
    if cached is not None:
        return cached
    for path in FONT_CANDIDATES:
        if path.is_file():
            try:
                font = ImageFont.truetype(str(path), size)
                _FONT_CACHE[size] = font
                return font
            except OSError:
                continue
    try:
        font = ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        font = ImageFont.load_default()
    _FONT_CACHE[size] = font
    return font


def _ellipsis(draw: ImageDraw.ImageDraw, text: str, font: Any, width: int) -> str:
    if draw.textlength(text, font=font) <= width:
        return text
    suffix = "…"
    trimmed = text
    while trimmed and draw.textlength(trimmed + suffix, font=font) > width:
        trimmed = trimmed[:-1]
    return (trimmed + suffix) if trimmed else suffix


def _confidence(item: Mapping[str, Any]) -> float | None:
    value = item.get("confidence")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _sprite_of(item: Mapping[str, Any]) -> str:
    return str(item.get("id") or "").rsplit("|", 1)[-1]


def _inherited_group(item: Mapping[str, Any]) -> int | None:
    value = item.get("inheritedFromGroup")
    return int(value) if isinstance(value, int) and not isinstance(value, bool) else None


def load_batch(
    *,
    batch_root: Path,
    batch_name: str,
    assets_root: Path,
    layouts_path: Path,
    hub_path: Path,
    catalog_path: Path,
) -> BatchContext:
    batch_dir = Path(batch_root) / batch_name
    if not batch_dir.is_dir():
        raise SpotcheckError(f"批次目录不存在：{batch_dir}")
    for required in ("merged", "pages"):
        if not (batch_dir / required).is_dir():
            raise SpotcheckError(f"批次缺少 {required}/：{batch_dir}")
    if not layouts_path.is_file():
        raise SpotcheckError(f"缺少 layout：{layouts_path}")
    if not hub_path.is_file():
        raise SpotcheckError(f"缺少 hub：{hub_path}")
    layouts = _load_json(layouts_path)
    hub = _load_json(hub_path)
    catalog = _load_json(catalog_path) if Path(catalog_path).is_file() else {}
    if not isinstance(layouts, Mapping) or not isinstance(hub, Mapping):
        raise SpotcheckError("layout / hub 结构异常")
    items = audit.collect_merged_items(batch_dir)
    pages = audit.discover_page_manifests(batch_dir)
    return BatchContext(
        batch_dir=batch_dir,
        items=items,
        pages=pages,
        layouts=layouts,
        hub=hub,
        catalog=catalog if isinstance(catalog, Mapping) else {},
        assets_root=Path(assets_root),
    )


def risk_rows(items: Sequence[Mapping[str, Any]]) -> dict[str, set[str]]:
    rows: dict[str, set[str]] = {"R1": set(), "R2": set(), "R3": set()}
    for item in items:
        item_id = str(item.get("id"))
        if audit.classify_r1(item) is not None:
            rows["R1"].add(item_id)
        if audit.classify_r2(item) is not None:
            rows["R2"].add(item_id)
        if audit.classify_r3(item) is not None:
            rows["R3"].add(item_id)
    return rows


def risk_tags_for(item: Mapping[str, Any], max_conf: float) -> list[str]:
    tags: list[str] = []
    if item.get("evidenceSource") == "visual+ref":
        tags.append("WEAK")
    confidence = _confidence(item)
    if confidence is not None and confidence <= max_conf:
        tags.append("LOW")
    for name, classifier in (
        ("R1", audit.classify_r1),
        ("R2", audit.classify_r2),
        ("R3", audit.classify_r3),
    ):
        if classifier(item) is not None:
            tags.append(name)
    inherited = _inherited_group(item)
    if inherited is not None:
        tags.append(f"继承(g{inherited})")
    return tags


def select_items(
    context: BatchContext,
    *,
    mode: str,
    packs: Sequence[str],
    max_conf: float,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pack_set = {pack for pack in packs if pack}
    known = {str(item["_pack"]) for item in context.items}
    unknown = sorted(pack_set - known)
    if unknown:
        raise SpotcheckError(f"未知包：{', '.join(unknown)}")
    if mode == "packs" and not pack_set:
        raise SpotcheckError("--mode packs 必须同时提供 --packs")

    rows = risk_rows(context.items)
    risk_ids = rows["R1"] | rows["R2"] | rows["R3"]
    weak_ids = {
        str(item["id"])
        for item in context.items
        if _inherited_group(item) is None and item.get("evidenceSource") == "visual+ref"
    }
    low_ids = {
        str(item["id"])
        for item in context.items
        if _inherited_group(item) is None
        and _confidence(item) is not None
        and _confidence(item) <= max_conf
    }
    pack_ids = {str(item["id"]) for item in context.items if str(item["_pack"]) in pack_set}

    if mode == "weak_low":
        wanted = weak_ids | low_ids
    elif mode == "risk_rules":
        wanted = risk_ids | pack_ids
    elif mode == "packs":
        wanted = pack_ids
    else:
        wanted = {str(item["id"]) for item in context.items}

    selected: dict[str, dict[str, Any]] = {}
    for item in context.items:
        item_id = str(item.get("id"))
        if item_id in wanted and item_id not in selected:
            selected[item_id] = item

    ordered = sorted(
        selected.values(),
        key=lambda item: (
            _confidence(item) if _confidence(item) is not None else -1.0,
            str(item["_pack"]),
            int(item["_groupIndex"]),
            str(item["id"]),
        ),
    )
    counts = {
        "mode": mode,
        "maxConf": max_conf,
        "packs": sorted(pack_set),
        "selected": len(ordered),
        "weakHits": len(weak_ids),
        "lowHits": len(low_ids),
        "riskHits": len(risk_ids),
        "riskRuleHits": {name: len(ids) for name, ids in rows.items()},
        "packItems": len(pack_ids),
        "availableItems": len(context.items),
    }
    return ordered, counts


def _pack_entry(context: BatchContext, pack: str) -> Mapping[str, Any]:
    portraits = context.layouts.get("portraits")
    if not isinstance(portraits, Mapping):
        raise SpotcheckError("layout 缺少 portraits")
    entry = portraits.get(pack) or portraits.get(pack.lower())
    if not isinstance(entry, Mapping):
        raise SpotcheckError(f"layout 缺少 {pack} 的立绘条目")
    return entry


def plan_for_group(
    context: BatchContext,
    pack: str,
    group_index: int,
) -> tuple[fb.GroupPlan, fb.PackAssets]:
    directory = context.assets_root / pack
    if not directory.is_dir():
        raise SpotcheckError(f"缺少贴图目录：{directory}")
    assets = fb.PackAssets(directory=directory, index=fb.index_directory(directory))
    portraits = context.layouts.get("portraits")
    plans, _skipped = fb.plan_groups(
        pack,
        _pack_entry(context, pack),
        context.catalog,
        assets,
        portraits=portraits if isinstance(portraits, Mapping) else None,
    )
    for plan in plans:
        if plan.group_index == group_index:
            return plan, assets
    raise SpotcheckError(f"{pack} 的 group {group_index} 不可合成（缺少可用 sprite）")


def page_index(
    context: BatchContext,
) -> dict[tuple[str, int], dict[str, tuple[Mapping[str, Any], int]]]:
    index: dict[tuple[str, int], dict[str, tuple[Mapping[str, Any], int]]] = {}
    for manifest in context.pages:
        pack = manifest.get("pack")
        group_index = manifest.get("groupIndex")
        if not isinstance(pack, str) or not isinstance(group_index, int):
            continue
        entries: dict[str, tuple[Mapping[str, Any], int]] = {}
        base = manifest.get("base")
        if isinstance(base, Mapping):
            for key in ("id", "sprite"):
                value = base.get(key)
                if isinstance(value, str) and value:
                    entries.setdefault(value, (manifest, 0))
        diffs = manifest.get("diffs")
        if isinstance(diffs, list):
            for position, diff in enumerate(diffs, start=1):
                if not isinstance(diff, Mapping):
                    continue
                for key in ("id", "sprite"):
                    value = diff.get(key)
                    if isinstance(value, str) and value:
                        entries.setdefault(value, (manifest, position))
        index.setdefault((pack, group_index), {}).update(entries)
    return index


def _open_page(context: BatchContext, manifest: Mapping[str, Any]) -> Image.Image:
    relative = str(manifest.get("image") or "")
    if not relative:
        raise SpotcheckError(f"页 manifest 缺少 image：{manifest.get('pageKey')}")
    cached = context.page_images.get(relative)
    if cached is not None:
        return cached
    path = context.batch_dir / relative
    if not path.is_file():
        raise SpotcheckError(f"页面 PNG 不存在：{path}")
    with Image.open(path) as image:
        if image.size != (PAGE_WIDTH, PAGE_HEIGHT):
            raise SpotcheckError(
                f"页面尺寸异常 {relative}：{image.size} != {(PAGE_WIDTH, PAGE_HEIGHT)}"
            )
        converted = image.convert("RGB")
    context.page_images[relative] = converted
    return converted


def page_cell_box(manifest: Mapping[str, Any], cell_index: int) -> tuple[int, int, int, int]:
    diffs = manifest.get("diffs")
    count = 1 + (len(diffs) if isinstance(diffs, list) else 0)
    start_x = (PAGE_WIDTH - PAGE_CELL * count) // 2
    left = start_x + cell_index * PAGE_CELL
    return left, 0, left + PAGE_CELL, PAGE_CELL


def _clamp_box(
    center_x: float, center_y: float, side: float, size: tuple[int, int]
) -> tuple[int, int, int, int]:
    return fb._clamp_square_box(center_x, center_y, side, size)


def tight_box(face: Sequence[float], size: tuple[int, int]) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = [float(value) for value in face]
    short = min(x1 - x0, y1 - y0)
    side = max(160.0, 2.0 * short)
    return _clamp_box((x0 + x1) / 2, (y0 + y1) / 2, side, size)


def face_crop_box(crop_face: fb.CropFace, size: tuple[int, int]) -> tuple[int, int, int, int]:
    return _clamp_box(crop_face.center_x, crop_face.center_y, crop_face.side, size)


def checkerboard(size: int) -> Image.Image:
    board = Image.new("RGB", (size, size), CHECKER_DARK)
    draw = ImageDraw.Draw(board)
    for y in range(0, size, CHECKER_SIZE):
        for x in range(0, size, CHECKER_SIZE):
            if ((x // CHECKER_SIZE) + (y // CHECKER_SIZE)) % 2 == 0:
                draw.rectangle(
                    [x, y, x + CHECKER_SIZE - 1, y + CHECKER_SIZE - 1],
                    fill=CHECKER_LIGHT,
                )
    return board


def compose_cell_image(image: Image.Image, box: Sequence[int]) -> Image.Image:
    cropped = image.convert("RGBA").crop(tuple(int(value) for value in box))
    resized = cropped.resize((IMAGE_SIZE, IMAGE_SIZE), Image.LANCZOS)
    alpha = resized.getchannel("A").getextrema()
    if alpha[0] < 255:
        canvas = checkerboard(IMAGE_SIZE)
    else:
        canvas = Image.new("RGB", (IMAGE_SIZE, IMAGE_SIZE), IMAGE_BACKGROUND)
    canvas.paste(resized, (0, 0), resized)
    return canvas.convert("RGB")


def _thumb(image: Image.Image) -> Image.Image:
    rgba = image.convert("RGBA").copy()
    rgba.thumbnail((THUMB_SIZE, THUMB_SIZE), Image.LANCZOS)
    canvas = Image.new("RGB", (THUMB_SIZE, THUMB_SIZE), IMAGE_BACKGROUND)
    canvas.paste(
        rgba,
        ((THUMB_SIZE - rgba.width) // 2, (THUMB_SIZE - rgba.height) // 2),
        rgba,
    )
    return canvas


def _fallback_tight_box(
    manifest: Mapping[str, Any] | None, size: tuple[int, int]
) -> tuple[int, int, int, int]:
    decision = manifest.get("cropDecision") if isinstance(manifest, Mapping) else None
    box = decision.get("box") if isinstance(decision, Mapping) else None
    if isinstance(box, Sequence) and len(box) == 4:
        x0, y0, x1, y1 = [int(value) for value in box]
        side = max(160.0, min(x1 - x0, y1 - y0) * 1.1)
        return _clamp_box((x0 + x1) / 2, (y0 + y1) / 2, side, size)
    return _clamp_box(size[0] / 2, size[1] / 2, min(size) * 0.8, size)


def render_entry(
    context: BatchContext,
    item: Mapping[str, Any],
    *,
    tight_crop: bool,
    page_lookup: Mapping[tuple[str, int], Mapping[str, tuple[Mapping[str, Any], int]]],
) -> dict[str, Any]:
    pack = str(item["_pack"])
    group_index = int(item["_groupIndex"])
    sprite_name = _sprite_of(item)
    plan, assets = plan_for_group(context, pack, group_index)
    entry = page_lookup.get((pack, group_index), {}).get(sprite_name)
    if entry is None:
        entry = page_lookup.get((pack, group_index), {}).get(str(item.get("id")))

    if entry is not None and not tight_crop:
        manifest, cell_index = entry
        page = _open_page(context, manifest)
        box = page_cell_box(manifest, cell_index)
        image = page.crop(box)
        base_box = page_cell_box(manifest, 0)
        base_image = page.crop(base_box)
        source = {
            "sourcePage": str(manifest.get("image")),
            "sourceBox": list(box),
            "synthesized": False,
        }
    else:
        face = plan.face
        if tight_crop and face is not None:
            box = tight_box(face, assets.load(plan.base).size)
        elif plan.crop_face is not None:
            box = face_crop_box(plan.crop_face, assets.load(plan.base).size)
        elif tight_crop:
            manifest = entry[0] if entry is not None else None
            box = _fallback_tight_box(manifest, assets.load(plan.base).size)
        else:
            raise SpotcheckError(f"{pack} g{group_index} 缺少 faceRect，无法合成")
        sprite = next(
            (candidate for candidate in plan.sprites if candidate.name == sprite_name),
            None,
        )
        if sprite is None:
            raise SpotcheckError(f"{pack} g{group_index} 找不到 sprite {sprite_name}")
        composed, _mode = fb.cell_render(plan, assets, sprite)
        image = compose_cell_image(composed, box)
        base_image = _thumb(assets.load(plan.base).crop(box))
        source = {
            "sourcePage": None,
            "sourceBox": list(box),
            "synthesized": True,
        }

    if not source["synthesized"]:
        base_image = _thumb(base_image)
    return {
        "image": image,
        "baseThumb": base_image,
        "sprite": sprite_name,
        "baseSprite": plan.base.name,
        "source": source,
    }


def _draw_badges(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    tags: Sequence[str],
    max_width: int,
) -> list[str]:
    cursor = x
    shown: list[str] = []
    font = _font(15)
    for tag in tags:
        key = "INHERIT" if tag.startswith("继承") else tag
        background, foreground = BADGE_COLORS.get(key, ((50, 56, 70), (200, 210, 226)))
        width = int(draw.textlength(tag, font=font)) + 10
        if cursor + width > x + max_width:
            draw.text((cursor, y + 2), "…", fill=TEXT_MUTED, font=font)
            break
        draw.rounded_rectangle(
            [cursor, y, cursor + width, y + 21], radius=5, fill=background
        )
        draw.text((cursor + 5, y + 1), tag, fill=foreground, font=font)
        cursor += width + 5
        shown.append(tag)
    return shown


def _render_cell(
    image: Image.Image,
    base_thumb: Image.Image,
    *,
    item: Mapping[str, Any],
    group_index: int,
    tags: Sequence[str],
) -> Image.Image:
    cell = Image.new("RGB", (CELL_WIDTH, CELL_HEIGHT), CELL_BACKGROUND)
    draw = ImageDraw.Draw(cell)
    draw.rectangle([0, 0, CELL_WIDTH - 1, CELL_HEIGHT - 1], outline=CELL_BORDER)

    cell.paste(image.resize((IMAGE_SIZE, IMAGE_SIZE), Image.LANCZOS), (CELL_PAD, CELL_PAD))

    thumb_x = CELL_PAD + IMAGE_SIZE - THUMB_SIZE - 4
    thumb_y = CELL_PAD + 4
    cell.paste(base_thumb, (thumb_x, thumb_y))
    draw.rectangle(
        [thumb_x, thumb_y, thumb_x + THUMB_SIZE - 1, thumb_y + THUMB_SIZE - 1],
        outline=(96, 108, 130),
    )
    label = f"g{group_index} BASE"
    draw.rectangle(
        [thumb_x, thumb_y + THUMB_SIZE - 19, thumb_x + THUMB_SIZE - 1, thumb_y + THUMB_SIZE - 1],
        fill=(8, 11, 17),
    )
    draw.text((thumb_x + 4, thumb_y + THUMB_SIZE - 19), label, fill=(255, 236, 140), font=_font(15))

    text_x = CELL_PAD
    text_width = CELL_WIDTH - 2 * CELL_PAD
    pack = str(item["_pack"])
    sprite = _sprite_of(item)
    core = str(item.get("coreEmotion") or "-")

    title_font = _font(17)
    body_font = _font(15)
    draw.text(
        (text_x, CELL_TEXT_TOP),
        _ellipsis(draw, f"{pack} | {sprite}", title_font, text_width),
        fill=TEXT_PRIMARY,
        font=title_font,
    )
    draw.text(
        (text_x, CELL_TEXT_TOP + 22),
        _ellipsis(draw, f"情绪：{core}", title_font, text_width),
        fill=(255, 236, 140),
        font=title_font,
    )
    nuance = " / ".join(str(tag) for tag in (item.get("nuanceTags") or []) if str(tag))
    draw.text(
        (text_x, CELL_TEXT_TOP + 44),
        _ellipsis(draw, f"nuance: {nuance or '-'}", body_font, text_width),
        fill=TEXT_SECONDARY,
        font=body_font,
    )
    confidence = _confidence(item)
    evidence = str(item.get("evidenceSource") or "-")
    conf_text = f"{confidence:.2f}" if confidence is not None else "-"
    draw.text(
        (text_x, CELL_TEXT_TOP + 64),
        _ellipsis(draw, f"{evidence} | {conf_text}", body_font, text_width),
        fill=TEXT_MUTED,
        font=body_font,
    )
    _draw_badges(draw, text_x, CELL_TEXT_TOP + 86, tags, text_width)
    return cell


def _sheet_name(prefix: str, index: int) -> str:
    return f"{prefix}.png" if index == 0 else f"{prefix}_{index + 1}.png"


def generate(
    *,
    batch_name: str = "b3_s2",
    mode: str = "weak_low",
    batch_root: str | Path | None = None,
    out_prefix: str | Path | None = None,
    max_conf: float = 0.85,
    packs: Sequence[str] = (),
    max_per_sheet: int = 60,
    tight_crop: bool = False,
    assets_root: str | Path | None = None,
    layouts_path: str | Path | None = None,
    hub_path: str | Path | None = None,
    catalog_path: str | Path | None = None,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    if max_per_sheet < 1:
        raise SpotcheckError("--max-per-sheet 必须 ≥ 1")
    repo = _repo_root()
    resolved_root = _resolve(
        batch_root, repo / "reference" / "tagging_tasks" / "portrait_face"
    )
    resolved_assets = _resolve(
        assets_root, repo / "reference" / "game_assets" / "4_visual_assets" / "characters"
    )
    resolved_layouts = _resolve(layouts_path, repo / "data" / "generated" / "portrait_layouts.json")
    resolved_hub = _resolve(
        hub_path, repo / "reference" / "game_assets" / "3_ui_and_specs" / "char_sprite_hubs.json"
    )
    resolved_catalog = _resolve(
        catalog_path, repo / "data" / "generated" / "character_catalog.json"
    )

    context = load_batch(
        batch_root=resolved_root,
        batch_name=batch_name,
        assets_root=resolved_assets,
        layouts_path=resolved_layouts,
        hub_path=resolved_hub,
        catalog_path=resolved_catalog,
    )
    selected, counts = select_items(
        context, mode=mode, packs=list(packs), max_conf=max_conf
    )
    if not selected:
        print(f"[spotcheck] {batch_name} mode={mode} 无匹配条目，未生成图片")
        return {"batch": batch_name, "mode": mode, "selected": 0, "sheets": []}

    if out_prefix is None or str(out_prefix) == "":
        prefix_path = context.batch_dir / "reports" / f"{batch_name}_spotcheck"
    else:
        prefix_path = _resolve(out_prefix, repo)
    if prefix_path.suffix.lower() == ".png":
        prefix_path = prefix_path.with_suffix("")
    prefix_path.parent.mkdir(parents=True, exist_ok=True)
    prefix = str(prefix_path)

    lookup = page_index(context)
    generated_at = _now_iso(fixed_time)
    total = len(selected)
    chunks = [selected[i : i + max_per_sheet] for i in range(0, total, max_per_sheet)]
    sheets: list[dict[str, Any]] = []
    for sheet_index, chunk in enumerate(chunks):
        columns = min(8, len(chunk))
        rows = math.ceil(len(chunk) / columns)
        width = columns * CELL_WIDTH
        height = HEADER_HEIGHT + rows * CELL_HEIGHT
        sheet = Image.new("RGB", (width, height), SHEET_BACKGROUND)
        draw = ImageDraw.Draw(sheet)
        draw.rectangle([0, 0, width - 1, HEADER_HEIGHT - 1], fill=HEADER_BACKGROUND)
        draw.text(
            (12, 12),
            f"{batch_name} | mode={mode} | {total} 条 | sheet {sheet_index + 1}/{len(chunks)}"
            f" | tight={'on' if tight_crop else 'off'}",
            fill=TEXT_PRIMARY,
            font=_font(18),
        )

        cells: list[dict[str, Any]] = []
        for position, item in enumerate(chunk):
            column = position % columns
            row = position // columns
            x = column * CELL_WIDTH
            y = HEADER_HEIGHT + row * CELL_HEIGHT
            group_index = int(item["_groupIndex"])
            tags = risk_tags_for(item, max_conf)
            rendered = render_entry(
                context, item, tight_crop=tight_crop, page_lookup=lookup
            )
            cell = _render_cell(
                rendered["image"],
                rendered["baseThumb"],
                item=item,
                group_index=group_index,
                tags=tags,
            )
            sheet.paste(cell, (x, y))
            global_index = sheet_index * max_per_sheet + position + 1
            cells.append(
                {
                    "index": global_index,
                    "sheetIndex": sheet_index + 1,
                    "pack": str(item["_pack"]),
                    "groupIndex": group_index,
                    "id": str(item.get("id")),
                    "sprite": rendered["sprite"],
                    "coreEmotion": item.get("coreEmotion"),
                    "confidence": _confidence(item),
                    "evidenceSource": item.get("evidenceSource"),
                    "inherited": _inherited_group(item) is not None,
                    "inheritedFromGroup": _inherited_group(item),
                    "sourcePage": rendered["source"]["sourcePage"],
                    "synthesized": rendered["source"]["synthesized"],
                    "sourceBox": rendered["source"]["sourceBox"],
                    "cellBox": [x, y, x + CELL_WIDTH, y + CELL_HEIGHT],
                    "baseSprite": rendered["baseSprite"],
                    "riskTags": tags,
                }
            )

        png_path = Path(_sheet_name(prefix, sheet_index))
        sheet.save(png_path, format="PNG")
        manifest_path = Path(f"{png_path}.manifest.json")
        manifest_payload = {
            "schemaVersion": SCHEMA_VERSION,
            "generator": GENERATOR,
            "batch": batch_name,
            "batchDir": context.batch_dir.as_posix(),
            "mode": mode,
            "generatedAt": generated_at,
            "selection": {
                **counts,
                "maxPerSheet": max_per_sheet,
                "tightCrop": tight_crop,
                "selectedCount": total,
                "sheetCount": len(chunks),
            },
            "sheet": {
                "index": sheet_index + 1,
                "total": len(chunks),
                "width": width,
                "height": height,
                "columns": columns,
                "rows": rows,
                "count": len(chunk),
            },
            "cells": cells,
        }
        manifest_path.write_text(
            json.dumps(manifest_payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        sheets.append(
            {
                "path": str(png_path.resolve()),
                "manifest": str(manifest_path.resolve()),
                "width": width,
                "height": height,
                "count": len(chunk),
                "bytes": png_path.stat().st_size,
            }
        )
        print(f"[spotcheck] {png_path} ({width}x{height}, {len(chunk)} 格)")

    return {
        "batch": batch_name,
        "mode": mode,
        "selected": total,
        "counts": counts,
        "sheets": sheets,
    }


def mae_rgb(left: Image.Image, right: Image.Image) -> float:
    a = left.convert("RGB")
    b = right.convert("RGB")
    if a.size != b.size:
        raise SpotcheckError("MAE 比较的两图尺寸不一致")
    diff = ImageStat.Stat(ImageChops.difference(a, b))
    return sum(diff.mean) / 3.0


def ncc_rgb(left: Image.Image, right: Image.Image) -> float:
    a = list(left.convert("RGB").getdata())
    b = list(right.convert("RGB").getdata())
    if len(a) != len(b):
        raise SpotcheckError("NCC 比较的两图尺寸不一致")
    count = len(a) * 3
    sum_a = sum_b = sum_ab = sum_aa = sum_bb = 0.0
    for pixel_a, pixel_b in zip(a, b):
        for value_a, value_b in zip(pixel_a, pixel_b):
            sum_a += value_a
            sum_b += value_b
            sum_ab += value_a * value_b
            sum_aa += value_a * value_a
            sum_bb += value_b * value_b
    covariance = sum_ab / count - (sum_a / count) * (sum_b / count)
    variance_a = sum_aa / count - (sum_a / count) ** 2
    variance_b = sum_bb / count - (sum_b / count) ** 2
    denominator = math.sqrt(max(variance_a, 0.0) * max(variance_b, 0.0))
    if denominator == 0:
        identical = all(
            tuple(pixel_a) == tuple(pixel_b) for pixel_a, pixel_b in zip(a, b)
        )
        return 1.0 if identical else 0.0
    return covariance / denominator


def _parse_packs(value: str | None) -> list[str]:
    if not value:
        return []
    return [part.strip() for part in value.split(",") if part.strip()]


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成表情打标抽检拼图")
    parser.add_argument("--batch-name", default="b3_s2")
    parser.add_argument(
        "--mode", default="weak_low", choices=("weak_low", "risk_rules", "packs", "all")
    )
    parser.add_argument("--max-conf", type=float, default=0.85)
    parser.add_argument("--packs", default="")
    parser.add_argument("--out-prefix", default="")
    parser.add_argument("--max-per-sheet", type=int, default=60)
    parser.add_argument("--tight-crop", action="store_true")
    parser.add_argument("--batch-root", default="")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        generate(
            batch_name=args.batch_name,
            mode=args.mode,
            batch_root=args.batch_root or None,
            out_prefix=args.out_prefix or None,
            max_conf=args.max_conf,
            packs=_parse_packs(args.packs),
            max_per_sheet=args.max_per_sheet,
            tight_crop=args.tight_crop,
        )
    except SpotcheckError as error:
        print(f"[spotcheck] 错误：{error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
