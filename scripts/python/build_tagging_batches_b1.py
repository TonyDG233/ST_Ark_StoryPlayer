"""B1 批标素材准备：背景 50 / CG 30 / BGM 30。

只读 ``data/generated`` 与 ``reference/game_assets``，产物全部写入
``reference/tagging_tasks/legacy_all_assets``。不调用任何视觉/音频模型，也不改写正式表。

批次结构：
* 背景：50 张 → 13 块 2×2 拼板（6–8 板/批，共 2 批）
* CG  ：30 张 →  8 块 2×2 拼板（1 批）
* BGM ：30 首 → 3 批 × 10 首（仅 manifest）

每格 640×640，图内按比例缩放，格底留两行标签（序号/id、文件名/章节提示）。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence
from urllib.request import Request, urlopen

import argparse
import json
import math
import os
import re
import threading
import time

from PIL import Image, ImageDraw, ImageFont

from arkpipe.paths import iso_timestamp, repo_root

SCHEMA_VERSION = 1
CELL = 640
LABEL_H = 58
GAP = 14
MARGIN = 14
HEADER = 46
BOARD_COLS = 2
BOARD_ROWS = 2
ITEMS_PER_BOARD = BOARD_COLS * BOARD_ROWS
BACKGROUND_LIMIT = 50
CG_LIMIT = 30
BGM_LIMIT = 30
ONLINE_RATE_LIMIT = 2.0
ONLINE_CONCURRENCY = 4

BG = (15, 19, 24)
CELL_BG = (28, 33, 40)
LABEL_BG = (10, 13, 17)
TEXT = (236, 240, 245)
MUTED = (160, 172, 186)
ACCENT = (198, 40, 40)

FONT_CANDIDATES = (
    Path("C:/Windows/Fonts/msyh.ttc"),
    Path("C:/Windows/Fonts/msyhbd.ttc"),
    Path("C:/Windows/Fonts/simhei.ttf"),
    Path("C:/Windows/Fonts/arial.ttf"),
)

STORIES_PREFIX = "1_stories/"
CHAPTER_FAMILY_PATTERNS: tuple[tuple[re.Pattern[str], Callable[[re.Match[str]], str]], ...] = (
    (re.compile(r"level_main[_-](\d+)", re.I), lambda m: f"main_{int(m.group(1)):02d}"),
    (re.compile(r"level_act(\d+[a-z]*\d*)", re.I), lambda m: f"act{m.group(1).lower()}"),
    (re.compile(r"level_(spst|st|a001|rogue\d+|sandbox\d*)", re.I), lambda m: m.group(1).lower()),
    (re.compile(r"story_([a-z0-9]+)", re.I), lambda m: f"story_{m.group(1).lower()}"),
    (re.compile(r"sandbox[_-]?(\d+)", re.I), lambda m: f"sandbox_{m.group(1)}"),
)


class TaggingBatchError(RuntimeError):
    """可预期的输入/输出错误。"""


@dataclass
class RateLimiter:
    """简单令牌间隔限速：默认 2 req/s（0.5 s/次）。"""

    rate_per_second: float = ONLINE_RATE_LIMIT
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    _last: float = 0.0

    def wait(self) -> None:
        interval = 1.0 / max(self.rate_per_second, 0.1)
        with self._lock:
            now = time.monotonic()
            delay = max(0.0, self._last + interval - now)
            if delay:
                time.sleep(delay)
            self._last = time.monotonic()


def load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def atomic_write_json(path: str | Path, payload: Any) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    temporary = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    temporary.write_text(text, encoding="utf-8")
    os.replace(temporary, target)


def font(size: int, *, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    ordered = sorted(FONT_CANDIDATES, key=lambda p: (("bd" in p.name) != bold, str(p)))
    for candidate in ordered:
        if candidate.is_file():
            try:
                return ImageFont.truetype(str(candidate), size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def text_width(draw: ImageDraw.ImageDraw, value: str, face: Any) -> int:
    box = draw.textbbox((0, 0), value, font=face)
    return box[2] - box[0]


def fit_text(draw: ImageDraw.ImageDraw, value: str, face: Any, max_width: int) -> str:
    if text_width(draw, value, face) <= max_width:
        return value
    ellipsis = "…"
    trimmed = value
    while trimmed and text_width(draw, trimmed + ellipsis, face) > max_width:
        trimmed = trimmed[:-1]
    return (trimmed + ellipsis) if trimmed else ellipsis


def chapter_family(chapter: str) -> str:
    """将剧本路径/前缀归一为可读章节族；失败时保留首段。"""
    value = chapter.replace("\\", "/")
    if value.endswith(".txt"):
        value = value[:-4]
    if value.startswith(STORIES_PREFIX):
        value = value[len(STORIES_PREFIX) :]
    if "/" in value:
        value = value.rsplit("/", 1)[-1]
    for pattern, builder in CHAPTER_FAMILY_PATTERNS:
        match = pattern.search(value)
        if match:
            return builder(match)
    return value[:32] or "unknown"


def chapter_coarse(chapter: str) -> str:
    """粗章节键：与 BGM catalog 的 chapters 前缀（level_main/act25side/...）对齐。"""
    value = chapter.replace("\\", "/")
    if value.endswith(".txt"):
        value = value[:-4]
    if value.startswith(STORIES_PREFIX):
        value = value[len(STORIES_PREFIX) :]
    if "/" in value:
        value = value.rsplit("/", 1)[-1]

    match = re.search(r"level_main", value, re.I)
    if match:
        return "level_main"
    match = re.search(r"level_(st|spst|a001|rogue\d+|sandbox\d*)", value, re.I)
    if match:
        return f"level_{match.group(1).lower()}"
    match = re.search(r"level_act(\d+[a-z]*\d*)", value, re.I)
    if match:
        return f"act{match.group(1).lower()}"
    match = re.search(r"story_([a-z0-9]+)", value, re.I)
    if match:
        return f"story_{match.group(1).lower()}"
    match = re.search(r"sandbox[_-]?(\d+)", value, re.I)
    if match:
        return f"sandbox_{match.group(1)}"
    return value[:48] or "unknown"


def chapter_families(chapters: Iterable[str], *, limit: int = 5) -> list[dict[str, Any]]:
    counts = Counter(chapter_family(chapter) for chapter in chapters)
    ordered = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [{"family": family, "count": count} for family, count in ordered[:limit]]


def chapter_hints(chapters: Sequence[str], *, limit: int = 3) -> list[str]:
    families = chapter_families(chapters, limit=limit)
    return [f"{item['family']}×{item['count']}" for item in families]


def source_name(path: str | None) -> str:
    if not path:
        return ""
    return path.replace("\\", "/").rsplit("/", 1)[-1]


def local_asset(assets_root: Path, relative: str | None) -> Path | None:
    if not relative:
        return None
    candidate = assets_root / relative
    return candidate if candidate.is_file() else None


def select_backgrounds(entries: dict[str, dict[str, Any]], assets_root: Path) -> list[str]:
    """前 30 按频次取核心，余下 20 用「频次 + 新章节族」贪心补足。"""
    eligible: list[tuple[str, dict[str, Any]]] = []
    for bg_id, entry in entries.items():
        if entry.get("kind") == "solid":
            continue
        if local_asset(assets_root, entry.get("path")) is None:
            continue
        eligible.append((bg_id, entry))
    eligible.sort(key=lambda item: (-int(item[1].get("frequency") or 0), item[0]))

    core_count = 30
    chosen = [bg_id for bg_id, _ in eligible[:core_count]]
    selected = set(chosen)
    family_counts: Counter[str] = Counter()
    chapter_counts: Counter[str] = Counter()
    for bg_id in chosen:
        entry = entries[bg_id]
        for chapter in entry.get("chapters") or []:
            family_counts[chapter_family(chapter)] += 1
            chapter_counts[chapter] += 1

    remaining = [(bg_id, entry) for bg_id, entry in eligible if bg_id not in selected]
    while len(chosen) < BACKGROUND_LIMIT and remaining:
        best_index = 0
        best_score = -math.inf
        for index, (bg_id, entry) in enumerate(remaining):
            chapters = entry.get("chapters") or []
            families = {chapter_family(chapter) for chapter in chapters}
            new_families = sum(1 for family in families if family_counts[family] == 0)
            new_chapters = sum(1 for chapter in set(chapters) if chapter_counts[chapter] == 0)
            score = float(entry.get("frequency") or 0) + 45.0 * new_families + 4.0 * new_chapters
            if score > best_score:
                best_score = score
                best_index = index
        bg_id, entry = remaining.pop(best_index)
        chosen.append(bg_id)
        selected.add(bg_id)
        for chapter in entry.get("chapters") or []:
            family_counts[chapter_family(chapter)] += 1
            chapter_counts[chapter] += 1
    return chosen


def select_cgs(entries: dict[str, dict[str, Any]], assets_root: Path) -> list[str]:
    eligible = [
        (cg_id, entry)
        for cg_id, entry in entries.items()
        if local_asset(assets_root, entry.get("path")) is not None
    ]
    eligible.sort(
        key=lambda item: (
            -int(item[1].get("frequency") or 0),
            -len(item[1].get("chapters") or []),
            item[0],
        )
    )
    return [cg_id for cg_id, _ in eligible[:CG_LIMIT]]


def bgm_frequency(entry: dict[str, Any]) -> int:
    frequency = entry.get("frequency")
    if isinstance(frequency, int) and not isinstance(frequency, bool):
        return frequency
    if isinstance(frequency, dict):
        value = frequency.get("loop", frequency.get("intro", 0))
        if isinstance(value, int) and not isinstance(value, bool):
            return value
    return 0


def select_bgm(entries: dict[str, dict[str, Any]]) -> list[str]:
    ranked = sorted(entries.items(), key=lambda item: (-bgm_frequency(item[1]), item[0]))
    return [key for key, _ in ranked[:BGM_LIMIT]]


def background_prefix_counter(
    backgrounds: dict[str, dict[str, Any]],
) -> dict[str, Counter[str]]:
    counter: dict[str, Counter[str]] = defaultdict(Counter)
    for bg_id, entry in backgrounds.items():
        if entry.get("kind") == "solid":
            continue
        frequency = int(entry.get("frequency") or 0)
        for chapter in entry.get("chapters") or []:
            counter[chapter_coarse(chapter)][bg_id] += max(1, frequency)
    return counter


def same_period_backgrounds(
    chapters: Iterable[str], prefix_counter: dict[str, Counter[str]], *, limit: int = 5
) -> list[dict[str, Any]]:
    total: Counter[str] = Counter()
    for chapter in chapters:
        total.update(prefix_counter.get(chapter_coarse(chapter), Counter()))
    ordered = sorted(total.items(), key=lambda item: (-item[1], item[0]))
    return [{"id": bg_id, "weight": weight} for bg_id, weight in ordered[:limit]]


def global_backgrounds(backgrounds: dict[str, dict[str, Any]], *, limit: int = 5) -> list[dict[str, Any]]:
    ranked = sorted(
        (
            (bg_id, int(entry.get("frequency") or 0))
            for bg_id, entry in backgrounds.items()
            if entry.get("kind") != "solid"
        ),
        key=lambda item: (-item[1], item[0]),
    )
    return [{"id": bg_id, "weight": weight} for bg_id, weight in ranked[:limit]]


def _fit_image(image: Image.Image, width: int, height: int) -> tuple[Image.Image, int, int]:
    scale = min(width / image.width, height / image.height)
    target = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
    return image.resize(target, Image.Resampling.LANCZOS), target[0], target[1]


def _draw_cell(
    canvas: Image.Image,
    draw: ImageDraw.ImageDraw,
    *,
    index: int,
    row: int,
    col: int,
    image: Image.Image,
    title: str,
    subtitle: str,
) -> dict[str, int]:
    x = MARGIN + col * (CELL + GAP)
    y = HEADER + MARGIN + row * (CELL + GAP)
    draw.rectangle((x, y, x + CELL - 1, y + CELL - 1), fill=CELL_BG)

    image_area_h = CELL - LABEL_H
    fitted, fitted_w, fitted_h = _fit_image(image.convert("RGB"), CELL, image_area_h)
    image_x = x + (CELL - fitted_w) // 2
    image_y = y + (image_area_h - fitted_h) // 2
    canvas.paste(fitted, (image_x, image_y))

    draw.rectangle((x, y + image_area_h, x + CELL, y + CELL), fill=LABEL_BG)
    title_face = font(21, bold=True)
    subtitle_face = font(15)
    title_text = fit_text(draw, f"#{index:02d}  {title}", title_face, CELL - 20)
    subtitle_text = fit_text(draw, subtitle, subtitle_face, CELL - 20)
    draw.text((x + 10, y + image_area_h + 5), title_text, fill=TEXT, font=title_face)
    draw.text((x + 10, y + image_area_h + 31), subtitle_text, fill=MUTED, font=subtitle_face)

    badge_w = 46
    badge_h = 30
    draw.rectangle(
        (x + 10, y + 10, x + 10 + badge_w, y + 10 + badge_h),
        fill=ACCENT,
    )
    draw.text((x + 22, y + 15), f"{index:02d}", fill=TEXT, font=font(16, bold=True))
    return {
        "cellBox": {
            "x": x,
            "y": y,
            "width": CELL,
            "height": CELL,
        },
        "imageBox": {
            "x": image_x,
            "y": image_y,
            "width": fitted_w,
            "height": fitted_h,
        },
    }


def render_board(
    items: Sequence[dict[str, Any]],
    images: Sequence[Image.Image],
    out_path: Path,
    *,
    board_label: str,
) -> dict[str, Any]:
    width = MARGIN * 2 + BOARD_COLS * CELL + (BOARD_COLS - 1) * GAP
    height = HEADER + MARGIN * 2 + BOARD_ROWS * CELL + (BOARD_ROWS - 1) * GAP
    canvas = Image.new("RGB", (width, height), BG)
    draw = ImageDraw.Draw(canvas)
    draw.text((MARGIN, 12), board_label, fill=TEXT, font=font(24, bold=True))

    cells: list[dict[str, Any]] = []
    for offset, (item, image) in enumerate(zip(items, images, strict=True)):
        row, col = divmod(offset, BOARD_COLS)
        boxes = _draw_cell(
            canvas,
            draw,
            index=int(item["index"]),
            row=row,
            col=col,
            image=image,
            title=str(item["id"]),
            subtitle=str(item["subtitle"]),
        )
        cell = dict(item["cell"])
        cell["index"] = int(item["index"])
        cell["id"] = str(item["id"])
        cell["cellBox"] = boxes["cellBox"]
        cell["imageBox"] = boxes["imageBox"]
        cells.append(cell)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, format="PNG", optimize=True)
    return {
        "boardId": out_path.stem,
        "file": out_path.name,
        "width": width,
        "height": height,
        "cellSize": CELL,
        "cells": cells,
    }


def group_batches(board_count: int, *, min_boards: int = 6, max_boards: int = 8) -> list[list[int]]:
    """把拼板按 6–8 板/批切分（尽量均衡）。"""
    if board_count <= 0:
        return []
    batch_count = max(1, math.ceil(board_count / max_boards))
    while batch_count > 1 and math.ceil(board_count / batch_count) < min_boards:
        batch_count -= 1
    base, remainder = divmod(board_count, batch_count)
    batches: list[list[int]] = []
    cursor = 0
    for index in range(batch_count):
        size = base + (1 if index < remainder else 0)
        batches.append(list(range(cursor, cursor + size)))
        cursor += size
    return batches


@dataclass
class OnlineProbe:
    work_root: Path
    rate_limiter: RateLimiter = field(default_factory=RateLimiter)
    results: list[dict[str, Any]] = field(default_factory=list)

    def _download(self, item: dict[str, Any]) -> dict[str, Any]:
        url = item.get("online")
        if not isinstance(url, str) or not url:
            return {"id": item.get("id"), "ok": False, "error": "无 online URL"}
        target_dir = self.work_root / "online_tmp" / "background"
        target = target_dir / f"{item.get('id')}.png"
        target_dir.mkdir(parents=True, exist_ok=True)
        self.rate_limiter.wait()
        try:
            request = Request(url, headers={"User-Agent": "Mozilla/5.0 (ark-storyplayer tagging b1)"})
            with urlopen(request, timeout=30) as response:
                payload = response.read()
            target.write_bytes(payload)
            with Image.open(target) as image:
                image.verify()
            with Image.open(target) as image:
                size = image.size
            return {
                "id": item.get("id"),
                "ok": True,
                "url": url,
                "file": target.relative_to(self.work_root).as_posix(),
                "bytes": len(payload),
                "width": size[0],
                "height": size[1],
            }
        except Exception as error:  # noqa: BLE001 - 探测结果需原样记录
            return {"id": item.get("id"), "ok": False, "url": url, "error": str(error)}

    def run(self, items: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
        if not items:
            return []
        with ThreadPoolExecutor(max_workers=min(ONLINE_CONCURRENCY, len(items))) as pool:
            self.results = list(pool.map(self._download, items))
        return self.results


def _bg_cell(bg_id: str, entry: dict[str, Any], index: int) -> dict[str, Any]:
    chapters = entry.get("chapters") or []
    return {
        "index": index,
        "id": bg_id,
        "subtitle": " · ".join(
            part
            for part in (
                source_name(entry.get("path")),
                "; ".join(chapter_hints(chapters)),
            )
            if part
        ),
        "cell": {
            "file": source_name(entry.get("path")),
            "sourcePath": entry.get("path"),
            "availability": entry.get("availability"),
            "frequency": int(entry.get("frequency") or 0),
            "chapterCount": len(chapters),
            "chapterHints": chapter_hints(chapters),
            "chapterFamilies": chapter_families(chapters),
            "width": entry.get("width"),
            "height": entry.get("height"),
        },
        "fittedWidth": 0,
        "fittedHeight": 0,
    }


def _cg_cell(
    cg_id: str,
    entry: dict[str, Any],
    index: int,
    characters: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    chapter_pairs = entry.get("chapters") or []
    ordered = sorted(
        (
            (str(pair.get("chapter")), int(pair.get("count") or 0))
            for pair in chapter_pairs
            if isinstance(pair, dict)
        ),
        key=lambda item: (-item[1], item[0]),
    )
    hints = [f"{family}×{count}" for family, count in ordered[:3]]
    nearby = []
    for pack_id in entry.get("nearbyCharacters") or []:
        record = characters.get(pack_id) or {}
        nearby.append(
            {
                "pack": pack_id,
                "charId": record.get("baseCharId") or record.get("charId"),
                "name": record.get("name") or pack_id,
                "frequency": record.get("frequency"),
            }
        )
    return {
        "index": index,
        "id": cg_id,
        "subtitle": " · ".join(
            part
            for part in (
                source_name(entry.get("path")),
                "; ".join(hints),
                ("chars: " + ", ".join(item["name"] for item in nearby[:3])) if nearby else "",
            )
            if part
        ),
        "cell": {
            "file": source_name(entry.get("path")),
            "sourcePath": entry.get("path"),
            "availability": entry.get("availability"),
            "frequency": int(entry.get("frequency") or 0),
            "chapters": [{"family": family, "count": count} for family, count in ordered],
            "chapterHints": hints,
            "characters": nearby,
            "width": entry.get("width"),
            "height": entry.get("height"),
        },
        "fittedWidth": 0,
        "fittedHeight": 0,
    }


def _load_image(path: Path) -> Image.Image:
    with Image.open(path) as image:
        return image.convert("RGB")


def _render_collection(
    *,
    kind: str,
    out_dir: Path,
    board_prefix: str,
    items: Sequence[dict[str, Any]],
    images: Sequence[Image.Image],
    batch_label: str,
    generated_at: str,
    selection: dict[str, Any],
) -> dict[str, Any]:
    board_count = math.ceil(len(items) / ITEMS_PER_BOARD)
    boards: list[dict[str, Any]] = []
    for board_index in range(board_count):
        start = board_index * ITEMS_PER_BOARD
        chunk = items[start : start + ITEMS_PER_BOARD]
        chunk_images = images[start : start + ITEMS_PER_BOARD]
        board_id = f"{board_prefix}-{board_index + 1:02d}"
        payload = render_board(
            chunk,
            chunk_images,
            out_dir / f"{board_id}.png",
            board_label=f"{batch_label} · board {board_index + 1:02d}/{board_count:02d}",
        )
        boards.append(payload)

    batches = []
    for batch_index, board_indices in enumerate(group_batches(len(boards)), start=1):
        batch_id = f"{board_prefix.split('-')[0]}-{batch_index:02d}"
        batches.append(
            {
                "batchId": batch_id,
                "boardIds": [boards[index]["boardId"] for index in board_indices],
                "boardCount": len(board_indices),
            }
        )

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "kind": kind,
        "generatedAt": generated_at,
        "selection": {
            **selection,
            "boardCount": len(boards),
            "batchCount": len(batches),
        },
        "cellSize": CELL,
        "itemsPerBoard": ITEMS_PER_BOARD,
        "batches": batches,
        "boards": boards,
    }
    atomic_write_json(out_dir / "manifest.json", manifest)
    return manifest


def build_background_batches(
    *,
    catalog_path: Path,
    assets_root: Path,
    out_dir: Path,
    work_root: Path,
    generated_at: str,
    online_probe: int = 2,
) -> dict[str, Any]:
    catalog = load_json(catalog_path)
    backgrounds = catalog.get("backgrounds")
    if not isinstance(backgrounds, dict):
        raise TaggingBatchError(f"background catalog 缺少 backgrounds：{catalog_path}")
    selected_ids = select_backgrounds(backgrounds, assets_root)

    probe_results: list[dict[str, Any]] = []
    if online_probe > 0:
        online_only = [
            {"id": bg_id, "online": entry.get("online")}
            for bg_id, entry in sorted(backgrounds.items())
            if entry.get("availability") == "online-only" and local_asset(assets_root, entry.get("path")) is None
        ]
        probe_results = OnlineProbe(work_root).run(online_only[:online_probe])

    items: list[dict[str, Any]] = []
    images: list[Image.Image] = []
    for index, bg_id in enumerate(selected_ids, start=1):
        entry = backgrounds[bg_id]
        item = _bg_cell(bg_id, entry, index)
        source = local_asset(assets_root, entry.get("path"))
        if source is None:
            raise TaggingBatchError(f"背景缺失本地文件：{bg_id}")
        image = _load_image(source)
        fitted, fitted_w, fitted_h = _fit_image(image, CELL, CELL - LABEL_H)
        item["fittedWidth"] = fitted_w
        item["fittedHeight"] = fitted_h
        items.append(item)
        images.append(image)

    selection = {
        "strategy": "core30_by_frequency + greedy20_with_new_chapter_families",
        "requested": BACKGROUND_LIMIT,
        "selected": len(items),
        "sampleIds": selected_ids,
        "chapterFamilyCoverage": sorted(
            {
                chapter_family(chapter)
                for bg_id in selected_ids
                for chapter in (backgrounds[bg_id].get("chapters") or [])
            }
        ),
        "onlineProbe": probe_results,
    }
    manifest = _render_collection(
        kind="backgrounds",
        out_dir=out_dir,
        board_prefix="bg-b01",
        items=items,
        images=images,
        batch_label="B1 backgrounds",
        generated_at=generated_at,
        selection=selection,
    )
    return manifest


def build_cg_batches(
    *,
    catalog_path: Path,
    character_path: Path,
    assets_root: Path,
    out_dir: Path,
    generated_at: str,
) -> dict[str, Any]:
    catalog = load_json(catalog_path)
    cgs = catalog.get("cgs")
    if not isinstance(cgs, dict):
        raise TaggingBatchError(f"cg catalog 缺少 cgs：{catalog_path}")
    characters_payload = load_json(character_path)
    characters = characters_payload.get("characters") if isinstance(characters_payload, dict) else None
    if not isinstance(characters, dict):
        characters = {}

    selected_ids = select_cgs(cgs, assets_root)
    items: list[dict[str, Any]] = []
    images: list[Image.Image] = []
    for index, cg_id in enumerate(selected_ids, start=1):
        entry = cgs[cg_id]
        item = _cg_cell(cg_id, entry, index, characters)
        source = local_asset(assets_root, entry.get("path"))
        if source is None:
            raise TaggingBatchError(f"CG 缺失本地文件：{cg_id}")
        image = _load_image(source)
        fitted, fitted_w, fitted_h = _fit_image(image, CELL, CELL - LABEL_H)
        item["fittedWidth"] = fitted_w
        item["fittedHeight"] = fitted_h
        items.append(item)
        images.append(image)

    selection = {
        "strategy": "top30_by_frequency_then_chapter_count",
        "requested": CG_LIMIT,
        "selected": len(items),
        "sampleIds": selected_ids,
    }
    manifest = _render_collection(
        kind="cgs",
        out_dir=out_dir,
        board_prefix="cg-b01",
        items=items,
        images=images,
        batch_label="B1 CG",
        generated_at=generated_at,
        selection=selection,
    )
    return manifest


def build_bgm_manifest(
    *,
    catalog_path: Path,
    background_catalog_path: Path,
    out_dir: Path,
    generated_at: str,
) -> dict[str, Any]:
    catalog = load_json(catalog_path)
    bgm = catalog.get("bgm")
    if not isinstance(bgm, dict):
        raise TaggingBatchError(f"bgm catalog 缺少 bgm：{catalog_path}")
    backgrounds_payload = load_json(background_catalog_path)
    backgrounds = backgrounds_payload.get("backgrounds")
    if not isinstance(backgrounds, dict):
        backgrounds = {}
    prefix_counter = background_prefix_counter(backgrounds)
    global_fallback = global_backgrounds(backgrounds)

    selected_ids = select_bgm(bgm)
    items: list[dict[str, Any]] = []
    for index, key in enumerate(selected_ids, start=1):
        entry = bgm[key]
        chapters = [str(item) for item in entry.get("chapters") or []]
        online = entry.get("online") if isinstance(entry.get("online"), dict) else {}
        same_period = same_period_backgrounds(chapters, prefix_counter)
        same_period_basis = "chapter"
        if not same_period:
            same_period = global_fallback
            same_period_basis = "globalFallback"
        items.append(
            {
                "index": index,
                "key": key,
                "displayName": entry.get("displayName") or key,
                "id": entry.get("id") or key,
                "frequency": bgm_frequency(entry),
                "availability": entry.get("availability"),
                "intro": entry.get("intro"),
                "loop": entry.get("loop"),
                "online": {"intro": online.get("intro"), "loop": online.get("loop")},
                "chapters": chapters,
                "chapterFamilyCount": len({chapter_coarse(chapter) for chapter in chapters}),
                "chapterCooccurrence": [
                    {
                        "chapter": chapter,
                        "backgrounds": len(prefix_counter.get(chapter_coarse(chapter), {})),
                    }
                    for chapter in chapters
                ],
                "samePeriodBackgrounds": same_period,
                "samePeriodBasis": same_period_basis,
                "container": entry.get("container"),
                "durationMs": entry.get("durationMs"),
            }
        )

    batches = []
    for batch_index in range(0, len(items), 10):
        chunk = items[batch_index : batch_index + 10]
        batches.append(
            {
                "batchId": f"bgm-{batch_index // 10 + 1:02d}",
                "itemCount": len(chunk),
                "keys": [item["key"] for item in chunk],
                "items": chunk,
            }
        )

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "bgm",
        "generatedAt": generated_at,
        "selection": {
            "strategy": "top30_by_loop_frequency",
            "requested": BGM_LIMIT,
            "selected": len(items),
            "sampleKeys": [item["key"] for item in items],
            "itemsPerBatch": 10,
            "batchCount": len(batches),
        },
        "batches": batches,
    }
    atomic_write_json(out_dir / "manifest.json", manifest)
    return manifest


def build_all(
    *,
    root: Path | None = None,
    out_root: Path | None = None,
    assets_root: Path | None = None,
    generated_at: str | None = None,
    online_probe: int = 2,
) -> dict[str, Any]:
    root = root or repo_root()
    out_root = out_root or root / "reference" / "tagging_tasks" / "legacy_all_assets"
    assets_root = assets_root or root / "reference" / "game_assets"
    generated_at = generated_at or iso_timestamp()
    data_dir = root / "data" / "generated"

    background = build_background_batches(
        catalog_path=data_dir / "background_catalog.json",
        assets_root=assets_root,
        out_dir=out_root / "background",
        work_root=out_root,
        generated_at=generated_at,
        online_probe=online_probe,
    )
    cg = build_cg_batches(
        catalog_path=data_dir / "cg_catalog.json",
        character_path=data_dir / "character_catalog.json",
        assets_root=assets_root,
        out_dir=out_root / "cg",
        generated_at=generated_at,
    )
    bgm = build_bgm_manifest(
        catalog_path=data_dir / "bgm_catalog.json",
        background_catalog_path=data_dir / "background_catalog.json",
        out_dir=out_root / "bgm",
        generated_at=generated_at,
    )
    return {
        "generatedAt": generated_at,
        "background": {
            "selected": len(background["selection"]["sampleIds"]),
            "boards": len(background["boards"]),
            "batches": len(background["batches"]),
            "sampleIds": background["selection"]["sampleIds"],
            "onlineProbe": background["selection"]["onlineProbe"],
        },
        "cg": {
            "selected": len(cg["selection"]["sampleIds"]),
            "boards": len(cg["boards"]),
            "batches": len(cg["batches"]),
            "sampleIds": cg["selection"]["sampleIds"],
        },
        "bgm": {
            "selected": len(bgm["selection"]["sampleKeys"]),
            "batches": len(bgm["batches"]),
            "sampleKeys": bgm["selection"]["sampleKeys"],
        },
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成 B1 背景/CG/BGM 批标素材与清单")
    parser.add_argument("--root", default=None, help="仓库根（默认自动探测）")
    parser.add_argument(
        "--out", default=None, help="输出根（默认 reference/tagging_tasks/legacy_all_assets）"
    )
    parser.add_argument("--assets", default=None, help="素材根（默认 reference/game_assets）")
    parser.add_argument("--fixed-time", default=None, help="固定 generatedAt（ISO-8601）")
    parser.add_argument(
        "--online-probe",
        type=int,
        default=2,
        help="在线下载验证的张数（0 表示跳过；默认先下 2 张）",
    )
    parser.add_argument("--json", action="store_true", help="只输出机器可读 JSON")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    root = Path(args.root) if args.root else repo_root()
    summary = build_all(
        root=root,
        out_root=Path(args.out) if args.out else None,
        assets_root=Path(args.assets) if args.assets else None,
        generated_at=args.fixed_time,
        online_probe=args.online_probe,
    )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"background: {summary['background']['selected']} 张 / "
            f"{summary['background']['boards']} 板 / {summary['background']['batches']} 批"
        )
        print(
            f"cg        : {summary['cg']['selected']} 张 / "
            f"{summary['cg']['boards']} 板 / {summary['cg']['batches']} 批"
        )
        print(
            f"bgm       : {summary['bgm']['selected']} 首 / "
            f"{summary['bgm']['batches']} 批"
        )
        for probe in summary["background"]["onlineProbe"]:
            status = "OK" if probe.get("ok") else "FAIL"
            print(f"online    : {probe.get('id')} {status} {probe.get('file') or probe.get('error')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
