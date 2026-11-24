"""立绘情绪批标：裁切、拼图、清单。

只读 ``reference/game_assets``，产物默认写入 ``reference/tagging_tasks``。
所有坐标与路径都经过归一化，清单不含绝对路径。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

import json
import math
import re

from PIL import Image, ImageDraw, ImageFont

from .paths import iso_timestamp, repo_root

SCHEMA_VERSION = 1
EMOTIONS = ("平静", "开心", "微笑", "沉思", "严肃", "惊讶", "生气", "担忧")
EMOTION_KEYWORDS: dict[str, tuple[str, ...]] = {
    "开心": ("笑", "高兴", "开心", "喜", "哈", "愉快"),
    "微笑": ("微笑", "轻声", "温柔", "莞尔"),
    "沉思": ("沉", "默", "思考", "低头", "凝视", "安静"),
    "严肃": ("严肃", "正色", "命令", "警告", "沉声", "认真"),
    "惊讶": ("惊", "意外", "愣", "瞪", "竟然", "居然"),
    "生气": ("怒", "生气", "愤", "斥", "吼", "咬牙"),
    "担忧": ("担忧", "担心", "忧虑", "不安", "犹豫", "叹"),
}
PROTECTED_OUTPUT_DIRS = ("data", "docs", "tests", "src")
SPRITE_NAME_RE = r"^[A-Za-z0-9_$\[\]-]+$"


class TaggingError(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class CropBox:
    x: int
    y: int
    width: int
    height: int

    def as_dict(self) -> dict[str, int]:
        return {"x": self.x, "y": self.y, "width": self.width, "height": self.height}


@dataclass(frozen=True)
class SpriteCell:
    index: int
    sprite: str
    source: Path
    crop: CropBox
    emotion_prior: tuple[str, ...]


@dataclass(frozen=True)
class BatchResult:
    pack_id: str
    display_name: str
    sprite_count: int
    skipped: int
    width: int
    height: int
    sheet_bytes: int
    cells: int


@dataclass(frozen=True)
class BackgroundBoard:
    board: int
    file_name: str
    cells: int
    width: int
    height: int
    sheet_bytes: int


def load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def load_hubs(path: str | Path) -> dict[str, Any]:
    payload = load_json(path)
    if not isinstance(payload, dict):
        raise TaggingError(f"hub 文件不是对象：{path}")
    return payload


def load_container_bundles(path: str | Path) -> set[str]:
    payload = load_json(path)
    bundles: set[str] = set()
    if not isinstance(payload, dict):
        return bundles
    for value in payload.values():
        if isinstance(value, dict):
            bundle = value.get("bundle")
            if isinstance(bundle, str) and bundle:
                bundles.add(bundle)
    return bundles


def pack_heat(stats: dict[str, Any]) -> dict[str, int]:
    heat: Counter[str] = Counter()
    combos = stats.get("spriteCombos")
    if isinstance(combos, list):
        for combo in combos:
            if not isinstance(combo, dict):
                continue
            pack = combo.get("pack")
            count = combo.get("count")
            if isinstance(pack, str) and isinstance(count, int):
                heat[pack] += count
    return dict(heat)


def background_heat(stats: dict[str, Any]) -> list[tuple[str, int]]:
    out: list[tuple[str, int]] = []
    entries = stats.get("backgroundIds")
    if isinstance(entries, list):
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            bg_id = entry.get("id")
            count = entry.get("count")
            if isinstance(bg_id, str) and isinstance(count, int):
                out.append((bg_id, count))
    return sorted(out, key=lambda item: (-item[1], item[0]))


def select_packs(
    hubs: dict[str, Any], heat: dict[str, int], top: int
) -> list[str]:
    ordered = sorted(hubs, key=lambda pack: (-heat.get(pack, 0), pack.lower()))
    if top <= 0:
        return ordered
    return ordered[:top]


def _safe_pack(pack: str) -> bool:
    return bool(pack) and "/" not in pack and "\\" not in pack and ".." not in pack


def _safe_sprite(sprite: str) -> bool:
    if not sprite or "/" in sprite or "\\" in sprite or ".." in sprite:
        return False
    return bool(re.match(SPRITE_NAME_RE, sprite))


def derive_png(
    assets_root: str | Path,
    pack: str,
    sprite: str,
    bundles: set[str],
) -> Path | None:
    """用 container index 的 bundle 记录确认包，再推导解包后的 PNG 路径。"""
    if not _safe_pack(pack) or not _safe_sprite(sprite):
        return None
    if f"avg/characters/{pack}.ab" not in bundles:
        return None
    name = f"T_{sprite.replace('$', '_')}.png"
    candidate = Path(assets_root) / "4_visual_assets" / "characters" / pack / name
    return candidate if candidate.is_file() else None


def _face_values(group: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    face_pos = group.get("facePos")
    face_size = group.get("faceSize")
    return (
        face_pos if isinstance(face_pos, dict) else {},
        face_size if isinstance(face_size, dict) else {},
    )


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def expand_face_crop(
    image_size: tuple[int, int],
    face_pos: dict[str, Any],
    face_size: dict[str, Any],
    *,
    pad_ratio: float = 0.1,
    min_area_ratio: float = 0.02,
) -> CropBox | None:
    """按 facePos/faceSize 外扩 10% 并 clamp；完全落在图外或过小时返回 None。"""
    width, height = image_size
    sx = _number(face_size.get("x"))
    sy = _number(face_size.get("y"))
    px = _number(face_pos.get("x"))
    py = _number(face_pos.get("y"))
    if sx is None or sy is None or px is None or py is None:
        return None
    if sx <= 0 or sy <= 0:
        return None
    pad_x = sx * pad_ratio
    pad_y = sy * pad_ratio
    left = max(0.0, px - pad_x)
    top = max(0.0, py - pad_y)
    right = min(float(width), px + sx + pad_x)
    bottom = min(float(height), py + sy + pad_y)
    if right <= left or bottom <= top:
        return None
    box = CropBox(
        x=int(round(left)),
        y=int(round(top)),
        width=max(1, int(round(right - left))),
        height=max(1, int(round(bottom - top))),
    )
    if box.width * box.height < width * height * min_area_ratio:
        return None
    return box


def head_crop(image_size: tuple[int, int]) -> CropBox:
    """无有效 faceSize 时的兜底：上部 55% 高、水平居中 70% 宽。"""
    width, height = image_size
    crop_w = max(1, int(round(width * 0.7)))
    crop_h = max(1, int(round(height * 0.55)))
    return CropBox(
        x=max(0, (width - crop_w) // 2),
        y=0,
        width=min(width, crop_w),
        height=min(height, crop_h),
    )


def crop_for(
    image_size: tuple[int, int], face_pos: dict[str, Any], face_size: dict[str, Any]
) -> CropBox:
    if _number(face_size.get("x")) and _number(face_size.get("y")):
        box = expand_face_crop(image_size, face_pos, face_size)
        if box is not None:
            return box
        # faceSize 有效但框不在本图内：说明这张图本身已是面部贴片，保留整图。
        return CropBox(x=0, y=0, width=image_size[0], height=image_size[1])
    return head_crop(image_size)


def _emotion_keys(pack: str, sprite: str) -> list[str]:
    keys = [f"{pack}#{sprite}"]
    if "$" in sprite:
        keys.append(f"{pack}#{sprite.split('$', 1)[0]}")
    trailing = re.search(r"_(\d+)$", sprite)
    if trailing:
        keys.append(f"{pack}#{trailing.group(1)}")
    return keys


def emotion_prior_for(stats: dict[str, Any], pack: str, sprite: str) -> tuple[str, ...]:
    contexts = (
        stats.get("emotionHintsContext"),
        stats.get("emotionHints"),
    )
    tokens: list[str] = []
    for source in contexts:
        if not isinstance(source, dict):
            continue
        for key in _emotion_keys(pack, sprite):
            entry = source.get(key)
            if not isinstance(entry, dict):
                continue
            raw = entry.get("topTokens")
            if not isinstance(raw, list):
                continue
            for item in raw:
                if isinstance(item, dict) and isinstance(item.get("token"), str):
                    tokens.append(item["token"])
            if tokens:
                break
        if tokens:
            break

    scores: Counter[str] = Counter()
    for token in tokens:
        for emotion, keywords in EMOTION_KEYWORDS.items():
            if any(word in token for word in keywords):
                scores[emotion] += 1
    return tuple(
        emotion for emotion, _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    )[:3]


def sprite_groups(hub: dict[str, Any]) -> Iterable[tuple[dict[str, Any], dict[str, Any]]]:
    groups = hub.get("groups")
    if not isinstance(groups, list):
        return
    for group in groups:
        if not isinstance(group, dict):
            continue
        sprites = group.get("sprites")
        if not isinstance(sprites, list):
            continue
        for sprite in sprites:
            if isinstance(sprite, dict):
                yield group, sprite


def build_cells(
    *,
    assets_root: Path,
    pack: str,
    hub: dict[str, Any],
    bundles: set[str],
    stats: dict[str, Any],
) -> tuple[list[SpriteCell], int]:
    cells: list[SpriteCell] = []
    skipped = 0
    seen: set[str] = set()
    for group, sprite_entry in sprite_groups(hub):
        sprite = sprite_entry.get("sprite")
        if not isinstance(sprite, str) or not sprite:
            skipped += 1
            continue
        if sprite in seen:
            continue
        seen.add(sprite)
        source = derive_png(assets_root, pack, sprite, bundles)
        if source is None:
            skipped += 1
            continue
        try:
            with Image.open(source) as opened:
                size = opened.size
        except OSError:
            skipped += 1
            continue
        face_pos, face_size = _face_values(group)
        cells.append(
            SpriteCell(
                index=len(cells) + 1,
                sprite=sprite,
                source=source,
                crop=crop_for(size, face_pos, face_size),
                emotion_prior=emotion_prior_for(stats, pack, sprite),
            )
        )
    return cells, skipped


def _font(size: int) -> ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def render_sheet(
    cells: list[SpriteCell], *, cell: int, cols: int, padding: int = 4
) -> Image.Image:
    if not cells:
        raise TaggingError("没有可拼图的格子")
    rows = math.ceil(len(cells) / cols)
    sheet = Image.new("RGBA", (cols * cell, rows * cell), (255, 255, 255, 255))
    draw = ImageDraw.Draw(sheet)
    font = _font(max(10, cell // 5))
    inner = max(1, cell - padding * 2)
    for slot, item in enumerate(cells):
        row, col = divmod(slot, cols)
        origin_x = col * cell
        origin_y = row * cell
        with Image.open(item.source) as opened:
            source = opened.convert("RGBA")
        crop = item.crop
        patch = source.crop((crop.x, crop.y, crop.x + crop.width, crop.y + crop.height))
        scale = min(inner / patch.width, inner / patch.height)
        target = (
            max(1, int(round(patch.width * scale))),
            max(1, int(round(patch.height * scale))),
        )
        patch = patch.resize(target, Image.Resampling.LANCZOS)
        paste_x = origin_x + (cell - target[0]) // 2
        paste_y = origin_y + (cell - target[1]) // 2
        sheet.alpha_composite(patch, (paste_x, paste_y))

        label = str(item.index)
        box = draw.textbbox((0, 0), label, font=font)
        label_w = box[2] - box[0]
        label_h = box[3] - box[1]
        badge = (
            origin_x + padding,
            origin_y + padding,
            origin_x + padding + label_w + 8,
            origin_y + padding + label_h + 6,
        )
        draw.rectangle(badge, fill=(255, 255, 255, 255))
        draw.text(
            (origin_x + padding + 4, origin_y + padding + 2 - box[1]),
            label,
            fill=(200, 0, 0, 255),
            font=font,
        )
    return sheet


def _display_path(source: Path, start: Path) -> str:
    try:
        return source.resolve().relative_to(start.resolve()).as_posix()
    except ValueError:
        return source.name


def manifest_for(
    *,
    pack_id: str,
    display_name: str,
    cells: list[SpriteCell],
    generated_at: str,
    cell: int,
    cols: int,
    root: Path,
) -> dict[str, Any]:
    rows = math.ceil(len(cells) / cols) if cells else 0
    return {
        "schemaVersion": SCHEMA_VERSION,
        "packId": pack_id,
        "displayName": display_name,
        "generatedAt": generated_at,
        "cellSize": cell,
        "cols": cols,
        "rows": rows,
        "image": {"width": cols * cell, "height": rows * cell},
        "emotionEnum": list(EMOTIONS),
        "cells": [
            {
                "index": item.index,
                "sprite": item.sprite,
                "sourcePath": _display_path(item.source, root),
                "crop": item.crop.as_dict(),
                "emotionPrior": list(item.emotion_prior),
            }
            for item in cells
        ],
    }


def ensure_safe_out(out: str | Path, assets_root: str | Path) -> Path:
    root = repo_root().resolve()
    target = Path(out)
    target = (target if target.is_absolute() else root / target).resolve()
    for name in PROTECTED_OUTPUT_DIRS:
        protected = (root / name).resolve()
        if target == protected or target.is_relative_to(protected):
            raise TaggingError(f"拒绝写入受保护目录：{name}/")
    assets = Path(assets_root)
    assets = (assets if assets.is_absolute() else root / assets).resolve()
    if target == assets or target.is_relative_to(assets):
        raise TaggingError("拒绝写入 reference/game_assets")
    return target


def write_json(path: Path, payload: dict[str, Any]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    path.write_text(data, encoding="utf-8")
    return len(data.encode("utf-8"))


def prepare_batches(
    *,
    assets_root: str | Path,
    stats: dict[str, Any],
    out: str | Path,
    top: int = 5,
    cell: int = 256,
    cols: int = 4,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    assets = Path(assets_root).resolve()
    hubs_path = assets / "3_ui_and_specs" / "char_sprite_hubs.json"
    containers_path = assets / "2_mappings" / "avg_container_index.json"
    if not hubs_path.is_file():
        raise TaggingError(f"缺少 hub 文件：{hubs_path}")
    if not containers_path.is_file():
        raise TaggingError(f"缺少容器索引：{containers_path}")
    if cell < 32 or cols < 1:
        raise TaggingError("cell 至少 32，cols 至少 1")

    out_dir = ensure_safe_out(out, assets)
    hubs = load_hubs(hubs_path)
    bundles = load_container_bundles(containers_path)
    heat = pack_heat(stats)
    selected = select_packs(hubs, heat, top)
    generated_at = iso_timestamp(fixed_time)
    root = repo_root()

    results: list[BatchResult] = []
    total_skipped = 0
    for pack in selected:
        hub = hubs.get(pack)
        if not isinstance(hub, dict):
            continue
        cells, skipped = build_cells(
            assets_root=assets,
            pack=pack,
            hub=hub,
            bundles=bundles,
            stats=stats,
        )
        total_skipped += skipped
        if not cells:
            results.append(
                BatchResult(
                    pack_id=pack,
                    display_name=pack,
                    sprite_count=0,
                    skipped=skipped,
                    width=0,
                    height=0,
                    sheet_bytes=0,
                    cells=0,
                )
            )
            continue
        sheet = render_sheet(cells, cell=cell, cols=cols)
        pack_dir = out_dir / pack
        pack_dir.mkdir(parents=True, exist_ok=True)
        sheet_path = pack_dir / "sheet.png"
        sheet.save(sheet_path, format="PNG", compress_level=6)
        manifest = manifest_for(
            pack_id=pack,
            display_name=pack,
            cells=cells,
            generated_at=generated_at,
            cell=cell,
            cols=cols,
            root=root,
        )
        write_json(pack_dir / "batch_manifest.json", manifest)
        results.append(
            BatchResult(
                pack_id=pack,
                display_name=pack,
                sprite_count=len(cells),
                skipped=skipped,
                width=sheet.width,
                height=sheet.height,
                sheet_bytes=sheet_path.stat().st_size,
                cells=len(cells),
            )
        )

    return {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "characters",
        "generatedAt": generated_at,
        "top": top,
        "cellSize": cell,
        "cols": cols,
        "out": out_dir.as_posix(),
        "selected": len(selected),
        "skipped": total_skipped,
        "packs": [
            {
                "packId": item.pack_id,
                "displayName": item.display_name,
                "sprites": item.sprite_count,
                "skipped": item.skipped,
                "cells": item.cells,
                "sheet": {"width": item.width, "height": item.height, "bytes": item.sheet_bytes},
            }
            for item in results
        ],
    }


def background_files(assets_root: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    for folder in ("bg", "backgrounds"):
        base = assets_root / "4_visual_assets" / folder
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*.png"), key=lambda item: item.as_posix()):
            if path.name.lower().startswith("s_"):
                out.setdefault(path.stem.lower(), path)
    return out


def prepare_backgrounds(
    *,
    assets_root: str | Path,
    stats: dict[str, Any],
    out: str | Path,
    top: int = 8,
    cell: int = 192,
    cols: int = 4,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    assets = Path(assets_root).resolve()
    out_dir = ensure_safe_out(out, assets)
    if cell < 32 or cols < 1:
        raise TaggingError("cell 至少 32，cols 至少 1")
    files = background_files(assets)
    ranked = background_heat(stats)
    if top <= 0:
        chosen = ranked
    else:
        chosen = ranked[:top]

    generated_at = iso_timestamp(fixed_time)
    root = repo_root()
    entries: list[dict[str, Any]] = []
    missing = 0
    for bg_id, count in chosen:
        path = files.get(bg_id.lower()) or files.get(f"s_{bg_id}".lower())
        if path is None:
            missing += 1
            continue
        entries.append({"id": bg_id, "count": count, "source": path})

    boards: list[BackgroundBoard] = []
    board_payloads: list[dict[str, Any]] = []
    per_board = 16
    for board_index in range(0, len(entries), per_board):
        chunk = entries[board_index : board_index + per_board]
        board_no = len(boards) + 1
        rows = math.ceil(len(chunk) / cols)
        sheet = Image.new("RGBA", (cols * cell, rows * cell), (255, 255, 255, 255))
        draw = ImageDraw.Draw(sheet)
        font_size = max(10, cell // 8)
        font = _font(font_size)
        inner = max(1, cell - 8)
        board_cells: list[dict[str, Any]] = []
        for slot, entry in enumerate(chunk):
            row, col = divmod(slot, cols)
            origin_x = col * cell
            origin_y = row * cell
            with Image.open(entry["source"]) as opened:
                source = opened.convert("RGBA")
            scale = min(inner / source.width, inner / source.height)
            target = (
                max(1, int(round(source.width * scale))),
                max(1, int(round(source.height * scale))),
            )
            thumb = source.resize(target, Image.Resampling.LANCZOS)
            sheet.alpha_composite(
                thumb,
                (origin_x + (cell - target[0]) // 2, origin_y + (cell - target[1]) // 2),
            )
            label = str(slot + 1)
            draw.rectangle(
                (
                    origin_x + 4,
                    origin_y + 4,
                    origin_x + 4 + font_size * 2,
                    origin_y + 4 + font_size + 6,
                ),
                fill=(255, 255, 255, 255),
            )
            draw.text(
                (origin_x + 8, origin_y + 6),
                label,
                fill=(200, 0, 0, 255),
                font=font,
            )
            board_cells.append(
                {
                    "index": slot + 1,
                    "background": entry["id"],
                    "count": entry["count"],
                    "sourcePath": _display_path(entry["source"], root),
                }
            )
        file_name = f"board-{board_no:03d}.png"
        out_dir.mkdir(parents=True, exist_ok=True)
        sheet_path = out_dir / file_name
        sheet.save(sheet_path, format="PNG", compress_level=6)
        boards.append(
            BackgroundBoard(
                board=board_no,
                file_name=file_name,
                cells=len(chunk),
                width=sheet.width,
                height=sheet.height,
                sheet_bytes=sheet_path.stat().st_size,
            )
        )
        board_payloads.append(
            {
                "board": board_no,
                "file": file_name,
                "width": sheet.width,
                "height": sheet.height,
                "cells": board_cells,
            }
        )

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "backgrounds",
        "generatedAt": generated_at,
        "cellSize": cell,
        "cols": cols,
        "emotionEnum": list(EMOTIONS),
        "top": top,
        "missing": missing,
        "boards": board_payloads,
    }
    write_json(out_dir / "batch_manifest.json", manifest)
    return {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "backgrounds",
        "generatedAt": generated_at,
        "out": out_dir.as_posix(),
        "top": top,
        "boards": [item.board for item in boards],
        "missing": missing,
        "cells": sum(item.cells for item in boards),
        "detail": [
            {
                "board": item.board,
                "file": item.file_name,
                "cells": item.cells,
                "width": item.width,
                "height": item.height,
                "bytes": item.sheet_bytes,
            }
            for item in boards
        ],
    }
