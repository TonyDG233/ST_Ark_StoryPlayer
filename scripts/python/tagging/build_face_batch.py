"""通用立绘表情任务包打包器（冻结 v2 规则，不调用 VLM）。

与 ``build_b2_top30`` 使用同一套冻结规则，但批次名、包数、起始包与前置批次
跳过全部参数化：

- 全差分零截断分页：每页 1 BASE + ≤3 差分；BASE 只作锚点，不进入 expectedIds；
- 同组唯一 crop：优先 faceRect 扩 25%，否则全差分并集扩 50% 且 ≥160px；
- 参考带固定同包 group 0，``$N`` 组只允许 BASE/$1，``char_*`` 与数字命名按冻结规则；
- 结构同号对齐的非 0 group 标记 ``inheritFrom: 0``，不生成页面，聚合时复制表情字段；
- 单页 prompt 带完整差分索引、剧本溯源（隔离区）与图像异常上报要求；
- 多 group 包生成四维状态对比图（outfit 首位）。

选包按 ``character_catalog.frequency`` 降序；``--start-after`` 从指定包之后继续，
``--limit`` 限定包数，默认自动跳过 ``reference/tagging_tasks/portrait_face/*`` 中
前置批次已合并完成的包。``--dry-run`` 只输出选包与页数，不写任何文件。

产物只落 ``reference/tagging_tasks/portrait_face/<batch-name>``（gitignored）；
本模块只读 ``reference/game_assets``、``data/generated``，不写 ``data/``。
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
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

from tagging import build_b1_verify as b1  # noqa: E402
from tagging import face_batches as fb  # noqa: E402
from tagging import script_context as sc  # noqa: E402

SCHEMA_VERSION = 1
DEFAULT_BATCH_ROOT = Path("reference/tagging_tasks/portrait_face")
DEFAULT_BATCH_NAME = "b3_face_batch"
GENERATOR = "scripts/python/tagging/build_face_batch.py"

PER_PAGE_DIFFS = b1.PER_PAGE_DIFFS
MIN_CROP_SIDE = b1.MIN_CROP_SIDE
REF_BAND_NOTE = b1.REF_BAND_NOTE
STATE_FIELDS = dict(b1.STATE_FIELDS)
PAGE_THUMB_WIDTH = b1.PAGE_THUMB_WIDTH
PAGE_WIDTH = b1.PAGE_WIDTH
PAGE_HEIGHT = b1.PAGE_HEIGHT
CELL_SIZE = b1.CELL_SIZE
COMPARE_ROW = 24
COMPARE_HEADER = 44
COMPARE_FOOTER = COMPARE_ROW * len(fb.STATE_DIMENSIONS) + 18


class FaceBatchError(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class FaceBatchOptions:
    batch_name: str = DEFAULT_BATCH_NAME
    layout_path: Path = fb.DEFAULT_LAYOUT
    catalog_path: Path = fb.DEFAULT_CATALOG
    assets_dir: Path = fb.DEFAULT_ASSETS
    out_dir: Path | None = None
    stories_root: Path = sc.DEFAULT_STORIES
    bgm_catalog_path: Path = sc.DEFAULT_BGM_CATALOG
    limit: int | None = None
    start_after: str | None = None
    exclude_packs: tuple[str, ...] = ()
    exclude_reasons: Mapping[str, str] = field(default_factory=dict)
    auto_skip_completed: bool = True
    batch_root: Path = DEFAULT_BATCH_ROOT
    report_prefix: str | None = None
    generator: str = GENERATOR
    require_full: bool = False
    fixed_time: str | None = None
    render: bool = True
    write_prompts: bool = True
    dry_run: bool = False
    only_packs: tuple[str, ...] = ()
    merge_existing: bool = False

    @property
    def root(self) -> Path:
        return Path(self.out_dir) if self.out_dir is not None else Path(self.batch_root) / self.batch_name

    @property
    def prefix(self) -> str:
        return self.report_prefix or self.batch_name


@dataclass
class GroupSelection:
    plan: fb.GroupPlan
    diffs: list[fb.SpriteInfo]
    excluded: list[dict[str, Any]]
    crop: tuple[int, int, int, int]
    crop_source: str
    crop_decision: fb.CropDecision | None = None
    inherit_from: int | None = None

    @property
    def group_index(self) -> int:
        return self.plan.group_index

    @property
    def blocked(self) -> bool:
        return bool(self.crop_decision and self.crop_decision.blocked)

    @property
    def crop_issues(self) -> list[dict[str, Any]]:
        if self.crop_decision is None:
            return []
        return [dict(issue) for issue in self.crop_decision.issues]


@dataclass
class PackSelection:
    pack: str
    name: str
    frequency: int
    pack_role: str | None
    entity_id: str | None
    order: int
    assets: fb.PackAssets
    groups: list[GroupSelection]
    skipped_groups: list[dict[str, Any]]
    display_name: str


def _load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _head_of(name: str) -> int:
    stem = name.split("$", 1)[0]
    numbers = re.findall(r"\d+", stem)
    return int(numbers[-1]) if numbers else -1


def _heads(sprites: Sequence[fb.SpriteInfo]) -> list[int]:
    return sorted(_head_of(sprite.name) for sprite in sprites)


def _refband_sprite_allowed(name: str, base_name: str, pack: str) -> bool:
    """同包 group 0 参考带允许集合（B1 冻结规则 + 无 ``$`` 命名扩展）。

    - ``$N`` 命名：只允许基体与 ``$1``；``$2+`` 是换装/战损身体基图。
    - ``<base>#N`` 命名：``char_*`` 无 ``$`` 的差分，必须精确等于基体名加 ``#`` 纯数字。
    - ``char_*`` / ``avg_*`` 前缀命名：允许基体主干 ``<stem>_N``。
    - 纯数字命名（``1``/``2``… 的 avg NPC 表情贴片）：允许同包全部有效差分。
    """
    if name == base_name:
        return True
    if "$" in name:
        return name.endswith("$1")
    if re.fullmatch(rf"{re.escape(base_name)}#[0-9]+", name):
        return True
    if name.isdigit():
        return True
    stem = base_name.rstrip("0123456789")
    if stem and name.startswith(stem) and name[len(stem) :].isdigit():
        return True
    prefix = f"{pack}_"
    return name.startswith(prefix) and name[len(prefix) :].isdigit()


def validate_refband_sprites(sprites: Sequence[str], base_name: str, pack: str) -> None:
    if not sprites:
        raise FaceBatchError(f"{pack} 参考带为空")
    for name in sprites:
        if any(token in name for token in ("$2", "$3", "$4")):
            raise FaceBatchError(f"参考带混入换装/战损基图：{name}")
        if not _refband_sprite_allowed(name, base_name, pack):
            raise FaceBatchError(f"参考带 sprite 不在同包 group 0 允许范围：{name}")


def _classify_group(plan: fb.GroupPlan, assets: fb.PackAssets) -> GroupSelection | None:
    base_image = assets.load(plan.base)
    diffs, excluded = b1.classify_diffs(plan, assets, base_image)
    if not diffs:
        return None
    diff_images = [fb._cell_image(plan, assets, sprite) for sprite in diffs]
    crop, crop_source = b1.shared_crop_box(plan, base_image, diff_images)
    return GroupSelection(
        plan=plan,
        diffs=diffs,
        excluded=excluded,
        crop=crop,
        crop_source=crop_source,
        crop_decision=plan.crop_decision,
    )


def _skip(
    *,
    pack: str,
    frequency: int,
    entry: Mapping[str, Any],
    reason: str,
    detail: Any = None,
) -> dict[str, Any]:
    return {
        "pack": pack,
        "frequency": frequency,
        "name": entry.get("name"),
        "packRole": entry.get("packRole"),
        "reason": reason,
        "detail": detail,
    }


def batch_short_id(batch_name: str) -> str:
    """``b1_verify_3packs`` → ``b1``；没有批次前缀时原样返回。"""
    match = re.match(r"^([a-z]+\d+)", batch_name)
    return match.group(1) if match else batch_name


def discover_completed_packs(
    batch_root: str | Path,
    *,
    current_batch: str,
) -> dict[str, str]:
    """扫描同级批次目录，返回已合并完成的包 → 来源批次名。

    优先信任 ``batch_manifest.json``：只有该包全部 group 的 ``merged/{pack}__g{n}.json``
    都存在才算完成；没有 manifest 的历史目录退化为按 ``merged/*.json`` 文件名识别。
    当前批次自身永远不计入。
    """
    root = Path(batch_root)
    completed: dict[str, str] = {}
    if not root.is_dir():
        return completed
    for directory in sorted(root.iterdir()):
        if not directory.is_dir() or directory.name == current_batch:
            continue
        merged_dir = directory / "merged"
        manifest_path = directory / "batch_manifest.json"
        from_manifest: set[str] = set()
        if manifest_path.is_file():
            try:
                manifest = _load_json(manifest_path)
            except (OSError, ValueError):
                manifest = None
            if isinstance(manifest, Mapping):
                for pack_payload in manifest.get("packs") or []:
                    if not isinstance(pack_payload, Mapping):
                        continue
                    pack = pack_payload.get("pack")
                    if not isinstance(pack, str) or not pack:
                        continue
                    groups = pack_payload.get("groups")
                    if isinstance(groups, list) and groups:
                        indexes: list[Any] = [
                            group.get("groupIndex")
                            if isinstance(group, Mapping)
                            else None
                            for group in groups
                        ]
                    else:
                        # B1 平坦 manifest：groupIndex 直接挂在 pack 条目上。
                        indexes = [pack_payload.get("groupIndex")]
                    complete = bool(indexes) and all(
                        isinstance(group_index, int)
                        and not isinstance(group_index, bool)
                        and (merged_dir / f"{pack}__g{group_index}.json").is_file()
                        for group_index in indexes
                    )
                    if complete:
                        completed[pack] = directory.name
                        from_manifest.add(pack)
        if merged_dir.is_dir() and not manifest_path.is_file():
            for path in sorted(merged_dir.glob("*__g*.json")):
                pack = path.name.split("__g", 1)[0]
                if pack and pack not in completed and pack not in from_manifest:
                    completed[pack] = directory.name
    return completed


def select_packs(
    *,
    options: FaceBatchOptions,
    catalog: Mapping[str, Any],
    portraits: Mapping[str, Any],
    completed: Mapping[str, str] | None = None,
) -> tuple[list[PackSelection], list[dict[str, Any]]]:
    """按 frequency 降序取包，跳过前置批次完成包、排除包与无差分/无素材包。"""
    characters = catalog.get("characters")
    if not isinstance(characters, Mapping):
        raise FaceBatchError("character_catalog 缺少 characters")
    candidates = sorted(
        (
            (int(entry.get("frequency") or 0), pack, entry)
            for pack, entry in characters.items()
            if isinstance(entry, Mapping)
        ),
        key=lambda item: (-item[0], item[1]),
    )
    exclude_reasons = {pack: "excluded" for pack in options.exclude_packs}
    exclude_reasons.update(dict(options.exclude_reasons))
    if completed is None:
        completed = (
            discover_completed_packs(
                options.batch_root, current_batch=options.batch_name
            )
            if options.auto_skip_completed
            else {}
        )
    selected: list[PackSelection] = []
    skipped: list[dict[str, Any]] = []
    only = set(options.only_packs)
    started = bool(only) or options.start_after is None
    start_found = bool(only) or options.start_after is None
    for frequency, pack, entry in candidates:
        if only and pack not in only:
            continue
        if not started:
            if pack == options.start_after:
                started = True
                start_found = True
            continue
        if not only and options.limit is not None and len(selected) >= options.limit:
            break
        if not only and pack in exclude_reasons:
            skipped.append(
                _skip(
                    pack=pack,
                    frequency=frequency,
                    entry=entry,
                    reason=exclude_reasons[pack],
                )
            )
            continue
        if not only and pack in completed:
            source = completed[pack]
            skipped.append(
                _skip(
                    pack=pack,
                    frequency=frequency,
                    entry=entry,
                    reason=f"{batch_short_id(source)}_done",
                    detail=source,
                )
            )
            continue
        raw = portraits.get(pack) or portraits.get(pack.lower())
        if not isinstance(raw, Mapping):
            skipped.append(
                _skip(pack=pack, frequency=frequency, entry=entry, reason="no_layout")
            )
            continue
        directory = Path(options.assets_dir) / pack
        if not directory.is_dir():
            skipped.append(
                _skip(pack=pack, frequency=frequency, entry=entry, reason="no_assets")
            )
            continue
        assets = fb.PackAssets(directory=directory, index=fb.index_directory(directory))
        plans, _plan_skipped = fb.plan_groups(pack, raw, catalog, assets, portraits=portraits)
        if not plans:
            skipped.append(
                _skip(
                    pack=pack,
                    frequency=frequency,
                    entry=entry,
                    reason="singleSprite",
                    detail="无可用 group（全部 group 可用 sprite ≤1）",
                )
            )
            continue
        groups: list[GroupSelection] = []
        skipped_groups: list[dict[str, Any]] = []
        for plan in plans:
            selection = _classify_group(plan, assets)
            if selection is None:
                skipped_groups.append(
                    {
                        "groupIndex": plan.group_index,
                        "reason": "singleSprite",
                        "sprites": [sprite.name for sprite in plan.sprites],
                    }
                )
                continue
            groups.append(selection)
        total_valid = sum(len(group.diffs) for group in groups)
        group_summary = [
            {
                "groupIndex": group.group_index,
                "validDiffCount": len(group.diffs),
                "excludedCount": len(group.excluded),
            }
            for group in groups
        ]
        if total_valid < 2:
            skipped.append(
                _skip(
                    pack=pack,
                    frequency=frequency,
                    entry=entry,
                    reason="valid<2",
                    detail={"groups": group_summary, "skippedGroups": skipped_groups},
                )
            )
            continue
        if not any(group.group_index == 0 for group in groups):
            skipped.append(
                _skip(
                    pack=pack,
                    frequency=frequency,
                    entry=entry,
                    reason="group0_no_diff",
                    detail={"groups": group_summary, "skippedGroups": skipped_groups},
                )
            )
            continue
        groups.sort(key=lambda group: group.group_index)
        main = next(group for group in groups if group.group_index == 0)
        main_heads = _heads(main.diffs)
        for group in groups:
            if group.group_index == 0:
                group.inherit_from = None
            elif _heads(group.diffs) == main_heads:
                group.inherit_from = 0
        selection = PackSelection(
            pack=pack,
            name=str(entry.get("name") or pack),
            frequency=frequency,
            pack_role=entry.get("packRole") if isinstance(entry.get("packRole"), str) else None,
            entity_id=entry.get("entityId") if isinstance(entry.get("entityId"), str) else None,
            order=len(selected) + 1,
            assets=assets,
            groups=groups,
            skipped_groups=skipped_groups,
            display_name=fb.catalog_name(catalog, pack),
        )
        selected.append(selection)
        if not options.dry_run:
            print(
                f"[{options.batch_name}] {selection.order:02d} {pack} freq={frequency} "
                f"groups={len(groups)} diffs={total_valid} "
                f"inherit={[g.group_index for g in groups if g.inherit_from is not None]}",
                flush=True,
            )
    if options.start_after is not None and not start_found:
        raise FaceBatchError(f"--start-after 未命中候选包：{options.start_after}")
    if only:
        missing = only - {selection.pack for selection in selected}
        if missing:
            raise FaceBatchError(f"定向重建包不可用：{sorted(missing)}")
    if options.limit is not None and options.require_full and len(selected) < options.limit:
        raise FaceBatchError(
            f"可用包不足：{len(selected)} < {options.limit}"
            "（frequency 靠前的包已全部检查）"
        )
    if not selected:
        raise FaceBatchError("没有选中任何可打标包")
    return selected, skipped


def _ensure_dirs(root: Path) -> None:
    for name in ("pages", "refbands", "prompts", "results", "merged", "reports"):
        (root / name).mkdir(parents=True, exist_ok=True)


def prewarm_context(
    extractor: sc.ScriptContext, packs: Sequence[str]
) -> dict[str, int]:
    """单次扫描剧本语料，预填 ``ScriptContext`` 的 per-pack 缓存。"""
    root = Path(extractor.stories_root)
    if not root.is_dir():
        return {}
    wanted = {pack.lower(): pack for pack in packs}
    found: dict[str, list[Path]] = {key: [] for key in wanted}
    for path in sc.iter_story_files(root, limit=extractor.limit):
        text = sc.read_text(path).lower()
        for key, paths in found.items():
            if key in text:
                paths.append(path)
    counts: dict[str, int] = {}
    for key, paths in found.items():
        docs = [sc.parse_story(path, root) for path in paths]
        extractor._cache[key] = docs  # noqa: SLF001 - 复用冻结提取器的缓存协议
        counts[wanted[key]] = len(docs)
    return counts


def render_refband(
    *,
    target_group_index: int,
    source_group: fb.GroupPlan,
    excluded: Sequence[str],
    assets: fb.PackAssets,
    crop: Sequence[int],
) -> tuple[Image.Image, list[str], bool]:
    """同包 group 0 参考带；``REFERENCE ONLY - DO NOT LABEL``，不计入 expected。"""
    sprites = b1.refband_source_sprites(source_group, excluded)
    names = [sprite.name for sprite in sprites]
    validate_refband_sprites(names, source_group.base.name, source_group.pack)
    base_image = assets.load(source_group.base)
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
        f"{REF_BAND_NOTE}｜{source_group.pack} g{target_group_index} "
        f"参考源=同包 g{source_group.group_index}（仅校准，不标注）",
        fill=(255, 120, 120),
        font=fb._font(13),
    )
    total_width = tile_width * len(sprites)
    start_x = (PAGE_WIDTH - total_width) // 2
    face_validated = True
    for position, sprite in enumerate(sprites):
        image = (
            base_image
            if sprite.name == source_group.base.name
            else fb._cell_image(source_group, assets, sprite)
        )
        if not b1._face_valid(image, crop):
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
        f"sourcePack={source_group.pack} sourceGroup={source_group.group_index}｜{REF_BAND_NOTE}",
        fill=(255, 236, 140),
        font=fb._font(12),
    )
    if not face_validated:
        raise FaceBatchError(f"{source_group.pack} 参考带存在人脸裁切为空")
    return canvas, names, face_validated


def render_group_compare_4d(
    *,
    pack: str,
    groups: Sequence[GroupSelection],
    assets: fb.PackAssets,
) -> tuple[Image.Image, dict[str, Any]]:
    """多 group 四维状态对比图：outfit 首位，其余维度留白待标。"""
    columns = len(groups)
    cell = max(280, min(640, PAGE_WIDTH // columns))
    width = PAGE_WIDTH
    height = COMPARE_HEADER + cell + COMPARE_FOOTER
    canvas = Image.new("RGB", (width, height), fb.BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 12),
        f"{pack} | group 四维对比 | outfit / prop / pose / sceneUsage / shortLabel 待标",
        fill=(232, 238, 248),
        font=fb._font(14),
    )
    start_x = (width - cell * columns) // 2
    placements: list[dict[str, Any]] = []
    for position, group in enumerate(groups):
        image = assets.load(group.plan.base)
        box = fb._half_body_box(image)
        cropped = image.convert("RGBA").crop(box)
        resized = cropped.resize((cell, cell), Image.LANCZOS)
        x = start_x + position * cell
        y = COMPARE_HEADER
        canvas.paste(resized, (x, y), resized)
        draw.rectangle([x, y, x + cell - 1, y + cell], outline=(70, 90, 120))
        inherited = (
            f" (inherit g{group.inherit_from})" if group.inherit_from is not None else ""
        )
        label = f"g{group.group_index} | {group.plan.base.name}{inherited}"
        label = label[: max(12, cell // 6)]
        label_font = fb._font(11 if cell < 480 else 12)
        label_box = draw.textbbox((0, 0), label, font=label_font)
        draw.rectangle(
            [x, y, x + label_box[2] + 12, y + label_box[3] + 8], fill=(10, 14, 22)
        )
        draw.text(
            (x + 8, y + 6),
            label,
            fill=(255, 236, 140),
            font=label_font,
        )
        row_top = y + cell + 8
        for offset, dimension in enumerate(fb.STATE_DIMENSIONS):
            draw.text(
                (x + 8, row_top + offset * COMPARE_ROW),
                f"{dimension}：?",
                fill=(220, 228, 240),
                font=fb._font(12 if cell < 480 else 13),
            )
        placements.append(
            {
                "groupIndex": group.group_index,
                "base": group.plan.base.name,
                "inheritFrom": group.inherit_from,
                "x": x,
                "y": y,
                "width": cell,
                "height": cell,
                "crop": fb._crop_dict(box, "halfBody"),
                "dimensions": list(fb.STATE_DIMENSIONS),
            }
        )
    meta = {
        "image": None,
        "width": width,
        "height": height,
        "dimensions": list(fb.STATE_DIMENSIONS),
        "groups": placements,
    }
    return canvas, meta


def _sprite_script_hits(
    record: Mapping[str, Any], contexts: Mapping[str, Mapping[str, Any]]
) -> int:
    hits = record.get("scriptHitCount")
    if isinstance(hits, int) and not isinstance(hits, bool):
        return hits
    context = contexts.get(record.get("sprite"), {}) if contexts else {}
    value = context.get("scriptHitCount", 0)
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _required_evidence(
    record: Mapping[str, Any], contexts: Mapping[str, Mapping[str, Any]]
) -> str:
    """按当前 sprite 生成证据下限示例：视觉 + refband + 命中剧本 + 官方 alias。"""
    tokens = ["visual", "ref"]
    if _sprite_script_hits(record, contexts) > 0:
        tokens.append("script")
    alias = record.get("alias")
    if isinstance(alias, str) and alias:
        tokens.append("alias")
    candidate = "+".join(tokens)
    return candidate if candidate in fb.EVIDENCE_SOURCES else "visual+ref"


def _page_prompt_markdown(
    *,
    batch_root: Path,
    batch_name: str,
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
    inherited_groups: Sequence[int],
    compare_image: str | None,
) -> str:
    total = int(page["totalPages"])
    page_no = int(page["page"])
    group_index = int(page["groupIndex"])
    diff_records = list(page["diffs"])
    spectrum = page["spectrum"]
    issue_types = "/".join(fb.IMAGE_ISSUE_TYPES)
    lines = [
        f"# 表情打标 Prompt｜{pack}:g{group_index}:p{page_no}/{total}",
        "",
        f"- 批次：`{batch_name}`",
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
        "## 多 group 上下文",
        "",
    ]
    if group_index == 0:
        lines.append("- 本组为 group 0，是同包其它 group 的参照主组。")
    else:
        lines.extend(
            [
                f"- 本组为 group {group_index}（非 0）：参考带固定取自**同包 group 0**，"
                "只校准表情幅度。",
                "- 严禁把 group 0 的服装/道具/姿态写进本组 `groupState` 或 `nuanceTags`；"
                "四维状态独立判定。",
            ]
        )
    if inherited_groups:
        lines.append(
            f"- 同包 group {sorted(inherited_groups)} 与本组结构同号对齐，打标完成后按 "
            "`inheritFrom: 0` 复制表情字段；四维状态独立保留。"
        )
    if compare_image:
        lines.append(
            f"- 四维对比图：`{batch_root.as_posix()}/{compare_image}`（outfit 首位）。"
        )
    lines.extend(
        [
            "",
            "## 完整差分索引（whole group）",
            "",
            "| diffIndex | sprite | alias | 所在页 |",
            "| ---: | --- | --- | ---: |",
        ]
    )
    for record in all_diffs:
        diff_index = int(record["diffIndex"])
        location = math.ceil(diff_index / PER_PAGE_DIFFS)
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
            "## 每格证据下限（按当前 sprite 生成，禁止互相连坐）",
            "",
            "| id | sprite | 有效 alias | scriptHitCount | 建议 evidenceSource |",
            "| --- | --- | --- | ---: | --- |",
        ]
    )
    for record in diff_records:
        lines.append(
            f"| `{record['id']}` | `{record['sprite']}` | {record['alias'] or '-'} | "
            f"{_sprite_script_hits(record, contexts)} | "
            f"`{_required_evidence(record, contexts)}` |"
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
            "- 结果文件只写 `items` 与可选 `imageIssues`，禁止 `cells`；`items[].id` 必须恰好覆盖本页 `expectedIds`。",
            "",
            "## 图像异常上报（必需，禁止硬猜）",
            "",
            "- 逐格核对本页 BASE 与差分图像本身，而不是只凭剧本推断。",
            "- 发现以下任一情况**必须**写入本页 result 的 `imageIssues` 数组，如实给出 "
            "`sprite` / `cell` / `issueType` / `detail`；禁止硬猜，严禁猜测、静默忽略或硬凑标签：",
            "  - 裁切不完整（`crop_truncated`）、黑图或纯色（`black_or_blank`）、花屏/损坏（`corrupted`）；",
            "  - 参考带错位（`refband_misaligned`）或混入其它组/包（`cross_group_ref`）；",
            "  - 画面不是人脸（`non_face`）、差分与 BASE 对不上（`diff_mismatch`）。",
            f"- `issueType` 枚举：{issue_types}；其它无法归类写 `other` 并在 `detail` 说明。",
            "- `imageIssues` 无异常时必须写空数组 `[]`；它是页级容器，但豁免只作用于上报的 sprite，不豁免同页其它条目。",
            "",
            "## 四维状态（与表情分离）",
            "",
            "- 依次填写 `outfit` / `prop` / `pose` / `sceneUsage` / `shortLabel`（outfit 首位）。",
            "- 四维状态不写入页面 `items`；不得把服装/道具混入 `nuanceTags`。",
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
            lines.append(b1._quote([item.get("stimulus"), *list(item.get("replies") or [])]))
            lines.append("")
    lines.extend(
        [
            "## 输出 JSON 模板（items + imageIssues）",
            "",
            "- 示例 `evidenceSource` 按本页首个差分 sprite 的实际 ref/script/alias 信号生成；"
            "其余条目按各自 sprite 的证据下限逐条判定，禁止整页连坐。",
            "",
            "```json",
            "{",
            f'  "pageKey": "{page["pageKey"]}",',
            f'  "pack": "{pack}",',
            f'  "groupIndex": {group_index},',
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
            f'      "evidenceSource": "{_required_evidence(diff_records[0], contexts)}",',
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


def _build_group_entry(
    *,
    options: FaceBatchOptions,
    root: Path,
    selection: PackSelection,
    group_selection: GroupSelection,
    refband_source: GroupSelection,
    inherited_groups: Sequence[int],
    compare_image: str | None,
    extractor: sc.ScriptContext | None,
) -> dict[str, Any]:
    pack = selection.pack
    group = group_selection.plan
    group_index = group.group_index
    diffs = group_selection.diffs
    excluded = group_selection.excluded
    cell_modes: dict[str, dict[str, Any]] = {}
    for sprite in diffs:
        _image, mode = fb.cell_render(group, selection.assets, sprite)
        cell_modes[sprite.name] = mode
    diff_records = [
        b1._diff_record(
            pack, group_index, sprite, index, cell_mode=cell_modes.get(sprite.name)
        )
        for index, sprite in enumerate(diffs, start=1)
    ]
    all_ids = [record["id"] for record in diff_records]
    crop_payload = b1._crop_payload(group_selection.crop, group_selection.crop_source)
    decision = group_selection.crop_decision
    crop_decision = decision.as_dict() if decision is not None else None
    compositor = b1._compositor_summary(cell_modes)
    candidate_ids = [
        b1.diff_id(pack, group_index, sprite) for sprite in sorted(group.diffs, key=b1._natural_key)
    ]
    entry: dict[str, Any] = {
        "pack": pack,
        "displayName": selection.display_name,
        "entityId": selection.entity_id,
        "frequency": selection.frequency,
        "packRole": selection.pack_role,
        "order": selection.order,
        "groupIndex": group_index,
        "base": b1._base_record(group.base),
        "sourceSpriteCount": len(group.sprites),
        "candidateDiffCount": len(candidate_ids),
        "candidateDiffIds": candidate_ids,
        "excludedDiffs": excluded,
        "excludedDiffIds": [f"{pack}|{group_index}|{item['sprite']}" for item in excluded],
        "fullGroupDiffCount": len(diffs),
        "allDiffIds": all_ids,
        "allDiffs": diff_records,
        "pageSlices": [],
        "crop": crop_payload,
        "cropDecision": crop_decision,
        "cropIssues": group_selection.crop_issues,
        "blocked": group_selection.blocked,
        "compositor": compositor,
        "inheritFrom": group_selection.inherit_from,
        "inheritedFromGroup": group_selection.inherit_from,
        "pageCount": 0,
        "expectedTotal": len(diffs),
        "duplicate": 0,
        "missing": 0,
        "refband": None,
        "pages": [],
        "pageImages": [],
        "status": "inherited" if group_selection.inherit_from is not None else "pending",
    }
    if group_selection.inherit_from is not None:
        entry["inheritedHeadList"] = _heads(diffs)
        return entry

    if group_selection.blocked:
        entry.update(
            {
                "pageCount": 0,
                "expectedTotal": 0,
                "missing": len(diffs),
                "status": "blocked",
            }
        )
        return entry

    pages = b1.paginate(diffs)
    total_pages = len(pages)
    refband_rel = f"refbands/{pack}__g{group_index}__refband.png"
    provenance_rel = f"refbands/{pack}__g{group_index}__refband.ref.json"
    contexts: dict[str, Mapping[str, Any]] = {}
    if extractor is not None:
        contexts = b1._contexts_for(extractor, pack, [group.base, *diffs])
    for record in diff_records:
        context = contexts.get(record["sprite"], {}) if contexts else {}
        hits = context.get("scriptHitCount", 0)
        record["scriptHitCount"] = (
            hits if isinstance(hits, int) and not isinstance(hits, bool) else 0
        )
    page_images: list[Image.Image] = []
    page_entries: list[dict[str, Any]] = []
    for page_no, slice_sprites in enumerate(pages, start=1):
        start = (page_no - 1) * PER_PAGE_DIFFS
        records = diff_records[start : start + len(slice_sprites)]
        diff_indexes = [int(record["diffIndex"]) for record in records]
        page_key = f"{pack}|{group_index}|{page_no}"
        hits = contexts.get(group.base.name, {}).get("scriptHitCount", 0) if contexts else 0
        for record in records:
            hits += contexts.get(record["sprite"], {}).get("scriptHitCount", 0) if contexts else 0
        page_entry: dict[str, Any] = {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": options.batch_name,
            "pageKey": page_key,
            "pack": pack,
            "groupIndex": group_index,
            "page": page_no,
            "totalPages": total_pages,
            "image": f"pages/{pack}__g{group_index}__p{page_no}.png",
            "manifest": f"pages/{pack}__g{group_index}__p{page_no}.manifest.json",
            "prompt": f"prompts/{pack}__g{group_index}__p{page_no}.prompt.md",
            "refband": refband_rel,
            "crop": crop_payload,
            "cropDecision": crop_decision,
            "base": b1._base_record(group.base),
            "diffs": records,
            "expectedIds": [record["id"] for record in records],
            "fullGroupDiffCount": len(diffs),
            "spectrum": {
                "allDiffIds": all_ids,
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
        if compare_image:
            page_entry["groupState"]["compareImage"] = compare_image
        page_entries.append(page_entry)
        if options.render:
            page_image = b1.render_page(
                group=group,
                assets=selection.assets,
                crop=group_selection.crop,
                crop_source=group_selection.crop_source,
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
                batch_name=options.batch_name,
                pack=pack,
                display_name=selection.display_name,
                group=group,
                page=page_entry,
                all_diffs=diff_records,
                excluded_diffs=excluded,
                crop=group_selection.crop,
                crop_source=group_selection.crop_source,
                refband={"image": refband_rel, "provenance": provenance_rel},
                contexts=contexts,
                inherited_groups=inherited_groups,
                compare_image=compare_image,
            )
            path = root / page_entry["prompt"]
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(prompt_text, encoding="utf-8", newline="\n")

    refband_excluded = [item["sprite"] for item in refband_source.excluded]
    refband_sprites = b1.refband_source_sprites(
        refband_source.plan, refband_excluded
    )
    refband_names = [sprite.name for sprite in refband_sprites]
    validate_refband_sprites(
        refband_names, refband_source.plan.base.name, refband_source.plan.pack
    )
    if options.render:
        refband_image, refband_names, face_validated = render_refband(
            target_group_index=group_index,
            source_group=refband_source.plan,
            excluded=refband_excluded,
            assets=selection.assets,
            crop=refband_source.crop,
        )
        fb._atomic_write_bytes(root / refband_rel, fb._encode_png(refband_image))
    else:
        face_validated = True
    provenance = {
        "pack": pack,
        "groupIndex": group_index,
        "sourcePack": pack,
        "sourceGroupIndex": refband_source.group_index,
        "sprites": refband_names,
        "faceValidated": face_validated,
        "note": REF_BAND_NOTE,
    }
    fb._write_json(root / provenance_rel, provenance)

    expected_total = sum(len(page["expectedIds"]) for page in page_entries)
    unique_expected = {item for page in page_entries for item in page["expectedIds"]}
    full_ids = set(all_ids)
    entry.update(
        {
            "pageCount": total_pages,
            "pageSlices": [
                [
                    int(page["diffs"][0]["diffIndex"]),
                    int(page["diffs"][-1]["diffIndex"]),
                ]
                for page in page_entries
            ],
            "expectedTotal": expected_total,
            "duplicate": expected_total - len(unique_expected),
            "missing": len(full_ids - unique_expected),
            "refband": {
                "image": refband_rel,
                "provenance": provenance_rel,
                "sourceGroupIndex": refband_source.group_index,
                "sprites": refband_names,
                "faceValidated": face_validated,
                "note": REF_BAND_NOTE,
            },
            "pages": page_entries,
            "pageImages": page_images,
        }
    )
    return entry


def _public_group(entry: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in entry.items() if key not in {"pageImages"}}


def _public_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in entry.items() if key not in {"pageImages", "groups"}}


def _build_pack_entry(
    *,
    options: FaceBatchOptions,
    root: Path,
    selection: PackSelection,
    extractor: sc.ScriptContext | None,
) -> dict[str, Any]:
    pack = selection.pack
    refband_source = next(group for group in selection.groups if group.group_index == 0)
    inherited_groups = [
        group.group_index for group in selection.groups if group.inherit_from is not None
    ]
    compare_image: str | None = None
    compare_image_obj: tuple[str, Image.Image, dict[str, Any]] | None = None
    if len(selection.groups) > 1:
        compare_rel = f"reports/{pack}_groups_4d.png"
        if options.render:
            image, meta = render_group_compare_4d(
                pack=pack, groups=selection.groups, assets=selection.assets
            )
            meta["image"] = compare_rel
            compare_image_obj = (compare_rel, image, meta)
        compose_meta: dict[str, Any] = {
            "image": compare_rel,
            "dimensions": list(fb.STATE_DIMENSIONS),
            "groups": [
                {
                    "groupIndex": group.group_index,
                    "inheritFrom": group.inherit_from,
                }
                for group in selection.groups
            ],
        }
        compare_image = compare_rel if options.render else None
    else:
        compose_meta = None

    groups = [
        _build_group_entry(
            options=options,
            root=root,
            selection=selection,
            group_selection=group_selection,
            refband_source=refband_source,
            inherited_groups=inherited_groups,
            compare_image=compare_image,
            extractor=extractor,
        )
        for group_selection in selection.groups
    ]
    entry: dict[str, Any] = {
        "pack": pack,
        "displayName": selection.display_name,
        "entityId": selection.entity_id,
        "frequency": selection.frequency,
        "packRole": selection.pack_role,
        "order": selection.order,
        "sourceGroupCount": len(selection.groups),
        "skippedGroups": selection.skipped_groups,
        "groups": groups,
        "groupCompare": compose_meta,
        "fullGroupDiffCount": sum(item["fullGroupDiffCount"] for item in groups),
        "pageCount": sum(item["pageCount"] for item in groups),
        "expectedTotal": sum(item["expectedTotal"] for item in groups),
        "generatedGroups": sum(1 for item in groups if item["inheritFrom"] is None),
        "inheritedGroups": len(inherited_groups),
        "status": "pending",
    }
    if compare_image_obj is not None:
        entry["_compareImage"] = compare_image_obj
    return entry


def build_coverage(
    entries: Sequence[Mapping[str, Any]], *, batch_id: str
) -> dict[str, Any]:
    packs: dict[str, Any] = {}
    generated_pages = 0
    for entry in entries:
        pack = entry["pack"]
        groups = entry["groups"]
        main = next((item for item in groups if item["groupIndex"] == 0), None)
        main_heads = (
            sorted(_head_of(record["sprite"]) for record in main["allDiffs"])
            if main is not None
            else []
        )
        group_reports: list[dict[str, Any]] = []
        pack_missing = 0
        pack_duplicate = 0
        pack_expected = 0
        pack_pages = 0
        for group in groups:
            group_index = group["groupIndex"]
            full_ids = set(group["allDiffIds"])
            if group["inheritFrom"] is not None:
                counts_main: dict[int, int] = {}
                for head in main_heads:
                    counts_main[head] = counts_main.get(head, 0) + 1
                counts_self: dict[int, int] = {}
                for record in group["allDiffs"]:
                    head = _head_of(record["sprite"])
                    counts_self[head] = counts_self.get(head, 0) + 1
                missing_heads = {
                    head: count - counts_main.get(head, 0)
                    for head, count in counts_self.items()
                    if count > counts_main.get(head, 0)
                }
                missing_ids = [
                    record["id"]
                    for record in group["allDiffs"]
                    if _head_of(record["sprite"]) in missing_heads
                ]
                missing = sum(missing_heads.values())
                expected_total = group["fullGroupDiffCount"]
                pages = 0
                actual_pages = len(group["pages"])
                duplicate = 0
                covered_by = f"inherit:g{group['inheritFrom']}"
                ok = missing == 0 and actual_pages == 0 and not missing_ids
            else:
                expected = [
                    item for page in group["pages"] for item in page["expectedIds"]
                ]
                expected_set = set(expected)
                missing_set = full_ids - expected_set
                extra_set = expected_set - full_ids
                expected_total = len(expected)
                pages = group["pageCount"]
                actual_pages = len(group["pages"])
                duplicate = len(expected) - len(expected_set)
                missing = len(missing_set)
                missing_ids = sorted(missing_set)
                covered_by = "pages"
                ok = (
                    not missing_set
                    and not extra_set
                    and duplicate == 0
                    and expected_total == len(full_ids)
                    and pages == math.ceil(len(full_ids) / PER_PAGE_DIFFS)
                    and actual_pages == pages
                )
            pack_missing += missing
            pack_duplicate += duplicate
            pack_expected += expected_total
            pack_pages += pages
            group_reports.append(
                {
                    "groupIndex": group_index,
                    "fullGroupDiffCount": group["fullGroupDiffCount"],
                    "pages": pages,
                    "expectedPages": (
                        math.ceil(group["fullGroupDiffCount"] / PER_PAGE_DIFFS)
                        if group["inheritFrom"] is None
                        else 0
                    ),
                    "expectedTotal": expected_total,
                    "actualPages": actual_pages,
                    "duplicate": duplicate,
                    "missing": missing,
                    "missingIds": missing_ids,
                    "inheritFrom": group["inheritFrom"],
                    "coveredBy": covered_by,
                    "excludedCount": len(group.get("excludedDiffs") or []),
                    "excludedDiffs": group.get("excludedDiffs") or [],
                    "ok": ok,
                }
            )
        packs[pack] = {
            "name": entry.get("displayName"),
            "frequency": entry.get("frequency"),
            "packRole": entry.get("packRole"),
            "entityId": entry.get("entityId"),
            "order": entry.get("order"),
            "groups": group_reports,
            "generatedGroups": entry["generatedGroups"],
            "inheritedGroups": entry["inheritedGroups"],
            "fullGroupDiffCount": entry["fullGroupDiffCount"],
            "pages": pack_pages,
            "expectedTotal": pack_expected,
            "actualPages": sum(item["actualPages"] for item in group_reports),
            "duplicate": pack_duplicate,
            "missing": pack_missing,
            "excludedCount": sum(item["excludedCount"] for item in group_reports),
            "ok": all(item["ok"] for item in group_reports),
        }
        generated_pages += sum(item["actualPages"] for item in group_reports)
    sum_expected = sum(item["expectedTotal"] for item in packs.values())
    sum_full = sum(item["fullGroupDiffCount"] for item in packs.values())
    duplicate_total = sum(item["duplicate"] for item in packs.values())
    missing_total = sum(item["missing"] for item in packs.values())
    generated_groups = sum(item["generatedGroups"] for item in packs.values())
    inherited_groups = sum(item["inheritedGroups"] for item in packs.values())
    return {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": batch_id,
        "packs": packs,
        "totals": {
            "packs": len(packs),
            "groups": generated_groups + inherited_groups,
            "generatedGroups": generated_groups,
            "inheritedGroups": inherited_groups,
            "pages": generated_pages,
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
            "pagesMatchCeil": all(
                item["pages"] == item["expectedPages"]
                for pack in packs.values()
                for item in pack["groups"]
                if item["inheritFrom"] is None
            ),
            "inheritedGroupsAligned": all(
                item["ok"]
                for pack in packs.values()
                for item in pack["groups"]
                if item["inheritFrom"] is not None
            ),
            "allPacksOk": all(item["ok"] for item in packs.values()),
        },
    }


def build_plan(
    *,
    entries: Sequence[Mapping[str, Any]],
    options: FaceBatchOptions,
    generated_at: str,
) -> dict[str, Any]:
    packs: list[dict[str, Any]] = []
    page_total = 0
    for entry in entries:
        groups = []
        page_keys: list[str] = []
        for group in entry["groups"]:
            group_pages = [
                {
                    "page": page["page"],
                    "pageKey": page["pageKey"],
                    "status": "pending",
                }
                for page in group["pages"]
            ]
            page_keys.extend(item["pageKey"] for item in group_pages)
            groups.append(
                {
                    "groupIndex": group["groupIndex"],
                    "base": group["base"]["sprite"],
                    "fullGroupDiffCount": group["fullGroupDiffCount"],
                    "pageCount": group["pageCount"],
                    "pages": group_pages,
                    "inheritFrom": group["inheritFrom"],
                    "status": group["status"],
                }
            )
        page_total += len(page_keys)
        packs.append(
            {
                "order": entry["order"],
                "pack": entry["pack"],
                "name": entry.get("displayName"),
                "frequency": entry.get("frequency"),
                "packRole": entry.get("packRole"),
                "entityId": entry.get("entityId"),
                "status": "pending",
                "packRoleNote": "按包派单：整包结果可独立校验与续跑",
                "fullGroupDiffCount": entry["fullGroupDiffCount"],
                "pageCount": len(page_keys),
                "pageKeys": page_keys,
                "groups": groups,
            }
        )
    return {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": options.batch_name,
        "generatedAt": generated_at,
        "status": "pending",
        "spec": "docs/specs/portrait_face_tagging_spec.md",
        "selection": {
            "orderedBy": "character_catalog.frequency desc",
            "excludedPacks": list(options.exclude_packs),
            "targetPacks": options.limit,
            "startAfter": options.start_after,
            "autoSkipCompleted": options.auto_skip_completed,
            "selectedPacks": len(entries),
        },
        "totals": {
            "packs": len(entries),
            "groups": sum(len(entry["groups"]) for entry in entries),
            "generatedGroups": sum(entry["generatedGroups"] for entry in entries),
            "inheritedGroups": sum(entry["inheritedGroups"] for entry in entries),
            "pages": page_total,
            "fullGroupDiffCount": sum(
                entry["fullGroupDiffCount"] for entry in entries
            ),
            "expectedTotal": sum(entry["expectedTotal"] for entry in entries),
        },
        "packs": packs,
    }


def selfcheck_batch(batch_dir: str | Path, *, require_files: bool = True) -> dict[str, Any]:
    root = Path(batch_dir)
    manifest = _load_json(root / "batch_manifest.json")
    errors: list[str] = []
    checked_groups = 0
    for entry in manifest.get("packs", []):
        pack = entry["pack"]
        groups = entry.get("groups") or []
        if not groups:
            errors.append(f"{pack}: 缺少 groups")
            continue
        by_index = {group["groupIndex"]: group for group in groups}
        main = by_index.get(0)
        if main is None:
            errors.append(f"{pack}: 缺少 group 0")
            continue
        main_heads = sorted(_head_of(record["sprite"]) for record in main["allDiffs"])
        for group in groups:
            checked_groups += 1
            group_index = group["groupIndex"]
            if group.get("blocked"):
                errors.append(
                    f"{pack} g{group_index}: 裁切硬阻断："
                    + "; ".join(
                        f"{item.get('type')}: {item.get('detail')}"
                        for item in group.get("cropIssues") or []
                    )
                )
                continue
            compositor = group.get("compositor") or {}
            if compositor.get("wholeBodyResizedIntoFaceRect"):
                errors.append(f"{pack} g{group_index}: 整身差分被 resize 贴进 faceRect")
            if compositor.get("alphaTexRequired") != compositor.get("alphaTexVerified"):
                errors.append(f"{pack} g{group_index}: hub alphaTex 未全部通过遮罩校验")
            full_ids = set(group.get("allDiffIds") or [])
            if len(full_ids) != group["fullGroupDiffCount"]:
                errors.append(f"{pack} g{group_index}: allDiffIds 与 fullGroupDiffCount 不一致")
            expected_candidates = group["fullGroupDiffCount"] + len(
                group.get("excludedDiffs") or []
            )
            if group.get("sourceSpriteCount") != 1 + expected_candidates:
                errors.append(f"{pack} g{group_index}: sprites 未完整归类")
            candidate_ids = set(group.get("candidateDiffIds") or [])
            if candidate_ids and candidate_ids != full_ids | set(
                group.get("excludedDiffIds") or []
            ):
                errors.append(f"{pack} g{group_index}: candidate 差分未被完整覆盖")
            if group["base"].get("role") != "base" or group["base"].get(
                "labelRequired"
            ) is not False:
                errors.append(f"{pack} g{group_index}: BASE 锚点标记错误")
            if group["inheritFrom"] is not None:
                heads = sorted(_head_of(record["sprite"]) for record in group["allDiffs"])
                if group["inheritFrom"] != 0 or group["inheritedFromGroup"] != 0:
                    errors.append(f"{pack} g{group_index}: 继承来源不是 group 0")
                if heads != main_heads:
                    errors.append(f"{pack} g{group_index}: 继承组结构未同号对齐")
                if group.get("pages"):
                    errors.append(f"{pack} g{group_index}: 继承组不应生成页面")
                if group["expectedTotal"] != group["fullGroupDiffCount"]:
                    errors.append(f"{pack} g{group_index}: 继承组 expectedTotal 不一致")
                continue
            expected_union: set[str] = set()
            total = 0
            for page in group.get("pages", []):
                expected = page.get("expectedIds") or []
                total += len(expected)
                if group["base"]["id"] in expected:
                    errors.append(f"{pack} g{group_index}: BASE 出现在 expectedIds")
                if not 1 <= len(page.get("diffs") or []) <= PER_PAGE_DIFFS:
                    errors.append(f"{pack} g{group_index}: 页 {page['page']} 差分格数越界")
                if page["pageKey"] != f"{pack}|{group_index}|{page['page']}":
                    errors.append(f"{pack} g{group_index}: pageKey 不一致")
                if page["fullGroupDiffCount"] != group["fullGroupDiffCount"]:
                    errors.append(f"{pack} g{group_index}: fullGroupDiffCount 不一致")
                if page["totalPages"] != group["pageCount"]:
                    errors.append(f"{pack} g{group_index}: totalPages 不一致")
                crop = page.get("crop") or {}
                decision = page.get("cropDecision") or {}
                box = crop.get("box") or [0, 0, 0, 0]
                guard_issues, _in_cell = fb.crop_guard_issues(
                    box,
                    subject_box=decision.get("subjectBox"),
                    face_short=decision.get("faceShort"),
                )
                if page.get("blocked") or decision.get("blocked"):
                    errors.append(f"{pack} g{group_index}: 页 {page['page']} 裁切硬阻断")
                for issue in guard_issues:
                    errors.append(
                        f"{pack} g{group_index}: 页 {page['page']} "
                        f"{issue['type']}：{issue['detail']}"
                    )
                if crop.get("source") == "diffUnion":
                    min_side = min(
                        MIN_CROP_SIDE, int(decision.get("limit") or MIN_CROP_SIDE)
                    )
                    if box[2] - box[0] < min_side or box[3] - box[1] < min_side:
                        errors.append(
                            f"{pack} g{group_index}: diffUnion 裁切小于 {min_side}px"
                            f"（有效上限 {decision.get('limit')}）"
                        )
                for record in page.get("diffs") or []:
                    if record["id"] not in expected:
                        errors.append(f"{pack} g{group_index}: diffs 与 expectedIds 不一致")
                    mode = record.get("cellMode") or {}
                    if mode.get("wholeBody") and mode.get("composited"):
                        errors.append(
                            f"{pack} g{group_index}: 整身差分 "
                            f"{record['sprite']} 被合成进 faceRect"
                        )
                expected_union |= set(expected)
            if expected_union != full_ids:
                errors.append(f"{pack} g{group_index}: 分页并集 != 差分全集")
            if total != len(expected_union):
                errors.append(f"{pack} g{group_index}: 分页出现重复差分")
            if len(group.get("pages") or []) != group["pageCount"]:
                errors.append(f"{pack} g{group_index}: 实际页数与 pageCount 不一致")
            if require_files:
                refband = group.get("refband") or {}
                artifacts = [
                    *(page["image"] for page in group.get("pages") or []),
                    *(page["manifest"] for page in group.get("pages") or []),
                    *(page["prompt"] for page in group.get("pages") or []),
                    refband.get("image"),
                    refband.get("provenance"),
                ]
                for rel in artifacts:
                    if rel and not (root / rel).is_file():
                        errors.append(f"{pack} g{group_index}: 缺少产物 {rel}")
            provenance_path = root / (group.get("refband") or {}).get(
                "provenance", ""
            )
            try:
                provenance = _load_json(provenance_path)
            except (OSError, ValueError) as exc:
                errors.append(f"{pack} g{group_index}: 参考带 provenance 读取失败（{exc}）")
                continue
            if (
                provenance.get("sourcePack") != pack
                or provenance.get("sourceGroupIndex") != 0
            ):
                errors.append(f"{pack} g{group_index}: 参考带来源不是同包 group 0")
            source = by_index.get(0)
            source_base = source["base"]["sprite"] if source else ""
            excluded_sprites = {item["sprite"] for item in source.get("excludedDiffs") or []} if source else set()
            valid_sprites = {record["sprite"] for record in source.get("allDiffs") or []} if source else set()
            names = provenance.get("sprites") or []
            for name in names:
                if any(token in name for token in ("$2", "$3", "$4")):
                    errors.append(f"{pack} g{group_index}: 参考带混入 $2+：{name}")
                    continue
                if not _refband_sprite_allowed(name, source_base, pack):
                    errors.append(f"{pack} g{group_index}: 参考带 sprite 越界：{name}")
                if name in excluded_sprites:
                    errors.append(f"{pack} g{group_index}: 参考带混入非表情差分：{name}")
            source_uses_dollar = any(
                "$" in name for name in [source_base, *valid_sprites]
            )
            if not source_uses_dollar and source is not None:
                expected_ref = valid_sprites | {source_base}
                missing_ref = expected_ref - set(names)
                extra_ref = set(names) - expected_ref
                if missing_ref:
                    errors.append(
                        f"{pack} g{group_index}: 参考带缺有效差分：{sorted(missing_ref)}"
                    )
                if extra_ref:
                    errors.append(
                        f"{pack} g{group_index}: 参考带含未知 sprite：{sorted(extra_ref)}"
                    )
    return {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": manifest.get("batchId", "unknown"),
        "ok": not errors,
        "errors": errors,
        "checkedPacks": len(manifest.get("packs", [])),
        "checkedGroups": checked_groups,
    }


def render_batch_preview(rows: Sequence[tuple[Mapping[str, Any], Image.Image]]) -> Image.Image:
    page_scale = PAGE_THUMB_WIDTH / PAGE_WIDTH
    page_height = int(round(PAGE_HEIGHT * page_scale))
    label_height = 30
    height = 20 + len(rows) * (page_height + label_height) + 20
    canvas = Image.new("RGB", (PAGE_WIDTH, height), fb.BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    top = 12
    for entry, page_image in rows:
        inherited = [
            item["groupIndex"]
            for item in entry.get("groups") or []
            if item.get("inheritFrom") is not None
        ]
        draw.text(
            (16, top),
            f"#{entry['order']:02d} {entry['pack']}｜{entry.get('displayName') or ''}｜"
            f"D={entry['fullGroupDiffCount']} P={entry['pageCount']}"
            f"｜inherit={inherited or '-'}｜page 1/{entry['groups'][0]['pageCount']}",
            fill=(255, 236, 140),
            font=fb._font(13),
        )
        scaled = page_image.resize((PAGE_THUMB_WIDTH, page_height), Image.LANCZOS)
        canvas.paste(scaled, ((PAGE_WIDTH - PAGE_THUMB_WIDTH) // 2, top + label_height))
        top += page_height + label_height
    return canvas


def _dry_run_summary(
    selections: Sequence[PackSelection],
    skipped: Sequence[Mapping[str, Any]],
    *,
    options: FaceBatchOptions,
) -> dict[str, Any]:
    packs: list[dict[str, Any]] = []
    pages = 0
    diffs = 0
    inherited = 0
    for selection in selections:
        generated = [group for group in selection.groups if group.inherit_from is None]
        pack_pages = sum(math.ceil(len(group.diffs) / PER_PAGE_DIFFS) for group in generated)
        pack_diffs = sum(len(group.diffs) for group in selection.groups)
        pack_inherited = sum(
            len(group.diffs) for group in selection.groups if group.inherit_from is not None
        )
        pages += pack_pages
        diffs += pack_diffs
        inherited += pack_inherited
        packs.append(
            {
                "order": selection.order,
                "pack": selection.pack,
                "name": selection.display_name,
                "frequency": selection.frequency,
                "groups": len(selection.groups),
                "generatedGroups": len(generated),
                "inheritedGroups": len(selection.groups) - len(generated),
                "pages": pack_pages,
                "diffs": pack_diffs,
                "inheritedDiffs": pack_inherited,
            }
        )
    return {
        "batchId": options.batch_name,
        "dryRun": True,
        "selection": {
            "limit": options.limit,
            "startAfter": options.start_after,
            "autoSkipCompleted": options.auto_skip_completed,
            "excludedPacks": list(options.exclude_packs),
        },
        "packs": packs,
        "totals": {
            "packs": len(packs),
            "pages": pages,
            "diffs": diffs,
            "inheritedDiffs": inherited,
        },
        "skipped": list(skipped),
    }


def _manifest_totals(entries: Sequence[Mapping[str, Any]]) -> dict[str, int]:
    return {
        "packs": len(entries),
        "groups": sum(len(entry.get("groups") or []) for entry in entries),
        "generatedGroups": sum(int(entry.get("generatedGroups") or 0) for entry in entries),
        "inheritedGroups": sum(int(entry.get("inheritedGroups") or 0) for entry in entries),
        "pages": sum(int(entry.get("pageCount") or 0) for entry in entries),
        "fullGroupDiffCount": sum(
            int(entry.get("fullGroupDiffCount") or 0) for entry in entries
        ),
        "expectedTotal": sum(int(entry.get("expectedTotal") or 0) for entry in entries),
    }


def _public_manifest_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    return _public_entry(entry) | {
        "groups": [_public_group(group) for group in entry["groups"]]
    }


def _merge_entries(
    existing: Sequence[Mapping[str, Any]], rebuilt: Sequence[Mapping[str, Any]]
) -> list[Mapping[str, Any]]:
    """按 pack 覆盖已有 manifest 条目，保留其它包条目与顺序。"""
    rebuilt_by_pack = {entry["pack"]: entry for entry in rebuilt}
    merged: list[Mapping[str, Any]] = [
        rebuilt_by_pack.get(entry.get("pack"), entry)
        for entry in existing
        if isinstance(entry, Mapping)
    ]
    known = {entry.get("pack") for entry in merged}
    merged.extend(entry for entry in rebuilt if entry["pack"] not in known)
    return merged


def _merge_plan(
    existing_plan: Mapping[str, Any],
    entries: Sequence[Mapping[str, Any]],
    *,
    options: FaceBatchOptions,
    generated_at: str,
) -> dict[str, Any]:
    """只替换目标包的 plan 条目，其余包与 selection 原样保留。"""
    generated = build_plan(entries=entries, options=options, generated_at=generated_at)
    generated_by_pack = {pack["pack"]: pack for pack in generated["packs"]}
    merged_packs: list[Mapping[str, Any]] = [
        generated_by_pack.get(pack.get("pack"), pack)
        for pack in existing_plan.get("packs") or []
        if isinstance(pack, Mapping)
    ]
    known = {pack.get("pack") for pack in merged_packs}
    merged_packs.extend(
        pack for pack in generated["packs"] if pack["pack"] not in known
    )
    generated_groups = sum(
        1
        for pack in merged_packs
        for group in pack.get("groups") or []
        if group.get("inheritFrom") is None
    )
    inherited_groups = sum(
        1
        for pack in merged_packs
        for group in pack.get("groups") or []
        if group.get("inheritFrom") is not None
    )
    full_total = sum(int(pack.get("fullGroupDiffCount") or 0) for pack in merged_packs)
    plan = dict(existing_plan)
    plan["packs"] = merged_packs
    plan["generatedAt"] = generated_at
    plan["totals"] = {
        "packs": len(merged_packs),
        "groups": generated_groups + inherited_groups,
        "generatedGroups": generated_groups,
        "inheritedGroups": inherited_groups,
        "pages": sum(int(pack.get("pageCount") or 0) for pack in merged_packs),
        "fullGroupDiffCount": full_total,
        "expectedTotal": full_total,
    }
    return plan


def rebuild_packs(
    options: FaceBatchOptions, packs: Sequence[str]
) -> dict[str, Any]:
    """定向重建指定包：只覆盖这些包的页面/结果目录，并合并 manifest/plan 条目。"""
    return build_batch(
        replace(
            options,
            only_packs=tuple(packs),
            merge_existing=True,
            auto_skip_completed=False,
            limit=None,
            start_after=None,
            require_full=False,
        )
    )


def build_batch(options: FaceBatchOptions | None = None) -> dict[str, Any]:
    options = options or FaceBatchOptions()
    layout = _load_json(options.layout_path)
    catalog = _load_json(options.catalog_path)
    portraits = layout.get("portraits") if isinstance(layout, Mapping) else None
    if not isinstance(portraits, Mapping):
        portraits = layout if isinstance(layout, Mapping) else {}
    generated_at = fb._now(options.fixed_time)
    root = options.root
    existing_manifest: Mapping[str, Any] | None = None
    existing_plan: Mapping[str, Any] | None = None
    if options.merge_existing:
        manifest_path = root / "batch_manifest.json"
        plan_path = root / "plan.json"
        if not manifest_path.is_file() or not plan_path.is_file():
            raise FaceBatchError(
                "定向重建需要已有 batch_manifest.json 与 plan.json"
            )
        existing_manifest = _load_json(manifest_path)
        existing_plan = _load_json(plan_path)
        if not isinstance(existing_manifest, Mapping) or not isinstance(
            existing_plan, Mapping
        ):
            raise FaceBatchError("已有 batch_manifest/plan 结构非法")
    selections, skipped = select_packs(options=options, catalog=catalog, portraits=portraits)
    if existing_manifest is not None:
        order_by_pack = {
            entry.get("pack"): entry.get("order")
            for entry in existing_manifest.get("packs") or []
            if isinstance(entry, Mapping)
        }
        for selection in selections:
            order = order_by_pack.get(selection.pack)
            if isinstance(order, int) and not isinstance(order, bool):
                selection.order = order
    if options.dry_run:
        summary = _dry_run_summary(selections, skipped, options=options)
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return summary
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
    contexts_loaded: dict[str, int] = {}
    if extractor is not None:
        contexts_loaded = prewarm_context(extractor, [item.pack for item in selections])
        print(
            f"[{options.batch_name}] context prewarm: packs={len(contexts_loaded)} "
            f"docs={sum(contexts_loaded.values())}",
            flush=True,
        )

    entries: list[dict[str, Any]] = []
    preview_rows: list[tuple[Mapping[str, Any], Image.Image]] = []
    for selection in selections:
        entry = _build_pack_entry(
            options=options, root=root, selection=selection, extractor=extractor
        )
        compare = entry.pop("_compareImage", None)
        if compare is not None:
            compare_rel, compare_image, compare_meta = compare
            fb._atomic_write_bytes(root / compare_rel, fb._encode_png(compare_image))
            entry["groupCompare"] = compare_meta
        entries.append(entry)
        print(
            f"[{options.batch_name}] built {entry['order']:02d} {entry['pack']} "
            f"pages={entry['pageCount']} diffs={entry['fullGroupDiffCount']}",
            flush=True,
        )
        for group in entry["groups"]:
            if group["pageImages"]:
                preview_rows.append((entry, group["pageImages"][0]))
                break

    merged_entries: Sequence[Mapping[str, Any]] = entries
    if existing_manifest is not None:
        merged_entries = _merge_entries(
            existing_manifest.get("packs") or [], entries
        )
    coverage = build_coverage(merged_entries, batch_id=options.batch_name)
    reports = root / "reports"
    failed = [name for name, value in coverage["assertions"].items() if not value]
    if failed:
        fb._write_json(reports / f"{options.prefix}_coverage.json", coverage)
        raise FaceBatchError(f"覆盖率断言失败，禁止进入打标：{failed}")
    if existing_plan is not None:
        plan = _merge_plan(
            existing_plan,
            merged_entries,
            options=options,
            generated_at=generated_at,
        )
    else:
        plan = build_plan(entries=entries, options=options, generated_at=generated_at)
    fb._write_json(reports / f"{options.prefix}_coverage.json", coverage)
    fb._write_json(root / "plan.json", plan)
    skipped_name = (
        f"{options.prefix}_rebuild_skipped.json"
        if existing_manifest is not None
        else f"{options.prefix}_skipped.json"
    )
    fb._write_json(
        reports / skipped_name,
        {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": options.batch_name,
            "rebuiltPacks": sorted(options.only_packs),
            "skipped": skipped,
        },
    )

    if existing_manifest is not None:
        manifest_payload = dict(existing_manifest)
        manifest_payload["generatedAt"] = generated_at
        manifest_payload["packs"] = [
            _public_manifest_entry(entry) for entry in merged_entries
        ]
        manifest_payload["totals"] = _manifest_totals(merged_entries)
        manifest_payload["rebuiltPacks"] = sorted(options.only_packs)
    else:
        manifest_payload = {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": options.batch_name,
            "generatedAt": generated_at,
            "generator": options.generator,
            "spec": "docs/specs/portrait_face_tagging_spec.md",
            "status": "pending",
            "selection": {
                "orderedBy": "character_catalog.frequency desc",
                "excludedPacks": list(options.exclude_packs),
                "targetPacks": options.limit,
                "startAfter": options.start_after,
                "autoSkipCompleted": options.auto_skip_completed,
                "selectedPacks": len(entries),
                "skipped": len(skipped),
                "skippedReasons": sorted({item["reason"] for item in skipped}),
            },
            "packs": [_public_manifest_entry(entry) for entry in entries],
            "totals": _manifest_totals(entries),
        }
    fb._write_json(root / "batch_manifest.json", manifest_payload)

    if options.render and preview_rows:
        preview = render_batch_preview(preview_rows)
        preview_name = (
            f"{options.prefix}_rebuild_preview.png"
            if existing_manifest is not None
            else f"{options.prefix}_preview.png"
        )
        fb._atomic_write_bytes(reports / preview_name, fb._encode_png(preview))

    check = selfcheck_batch(root, require_files=options.render)
    fb._write_json(reports / f"{options.prefix}_selfcheck.json", check)
    if not check["ok"]:
        raise FaceBatchError("; ".join(check["errors"]))
    return manifest_payload


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成通用立绘表情任务包（不调用 VLM）")
    parser.add_argument("--batch-name", required=True)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--start-after", default=None)
    parser.add_argument("--batch-root", type=Path, default=DEFAULT_BATCH_ROOT)
    parser.add_argument("--out-dir", type=Path, default=None)
    parser.add_argument("--layout", type=Path, default=fb.DEFAULT_LAYOUT)
    parser.add_argument("--catalog", type=Path, default=fb.DEFAULT_CATALOG)
    parser.add_argument("--assets", type=Path, default=fb.DEFAULT_ASSETS)
    parser.add_argument("--stories", type=Path, default=sc.DEFAULT_STORIES)
    parser.add_argument("--bgm-catalog", type=Path, default=sc.DEFAULT_BGM_CATALOG)
    parser.add_argument("--report-prefix", default=None)
    parser.add_argument("--exclude-pack", action="append", default=[])
    parser.add_argument("--exclude-reason", default="excluded")
    parser.add_argument("--only-pack", action="append", default=[])
    parser.add_argument("--merge-existing", action="store_true")
    parser.add_argument("--no-auto-skip", action="store_true")
    parser.add_argument("--require-full", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--no-render", action="store_true")
    parser.add_argument("--no-prompts", action="store_true")
    parser.add_argument("--selfcheck-only", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    options = FaceBatchOptions(
        batch_name=args.batch_name,
        batch_root=args.batch_root,
        out_dir=args.out_dir,
        layout_path=args.layout,
        catalog_path=args.catalog,
        assets_dir=args.assets,
        stories_root=args.stories,
        bgm_catalog_path=args.bgm_catalog,
        limit=args.limit,
        start_after=args.start_after,
        exclude_packs=tuple(args.exclude_pack),
        exclude_reasons={pack: args.exclude_reason for pack in args.exclude_pack},
        auto_skip_completed=not args.no_auto_skip,
        report_prefix=args.report_prefix,
        require_full=args.require_full,
        fixed_time=args.fixed_time,
        render=not args.no_render,
        write_prompts=not args.no_prompts,
        dry_run=args.dry_run,
        only_packs=tuple(args.only_pack),
        merge_existing=args.merge_existing or bool(args.only_pack),
    )
    if args.selfcheck_only:
        report = selfcheck_batch(options.root, require_files=not args.no_render)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1
    try:
        manifest = build_batch(options)
    except (FaceBatchError, fb.FaceBatchError) as exc:
        print(f"batch failed: {exc}", file=sys.stderr)
        return 1
    if options.dry_run:
        return 0
    print(
        json.dumps(
            {
                "batchId": manifest["batchId"],
                "packs": manifest["totals"]["packs"],
                "groups": manifest["totals"]["groups"],
                "generatedGroups": manifest["totals"]["generatedGroups"],
                "inheritedGroups": manifest["totals"]["inheritedGroups"],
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
