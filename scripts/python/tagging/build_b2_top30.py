"""b2_top30 打包器：按 ``character_catalog.frequency`` 取 Top30 立绘表情任务包。

严格复用 ``b1_verify`` 的冻结分页/裁切/参考带/prompt 逻辑，并补上 B2 需要的两点：

1. 多 group：结构同号对齐的组标记 ``inheritFrom: 0``，只为主组生成页；不对齐的组独立生成。
2. 参考带允许集合扩展到同包 group 0 的三种合法命名：``$1``、``char_*_N``、纯数字/``<pack>_N``。

产物只落 ``reference/tagging_tasks/portrait_face/b2_top30``（gitignored）。本模块只读
``reference/game_assets``、``data/generated``，不调用 VLM，也不写 ``data/``；官方台词
只写进任务包的 ``prompts/`` 隔离区。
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

from tagging import build_b1_verify as b1  # noqa: E402
from tagging import face_batches as fb  # noqa: E402
from tagging import script_context as sc  # noqa: E402

SCHEMA_VERSION = 1
BATCH_ID = "b2_top30"
DEFAULT_OUT = Path("reference/tagging_tasks/portrait_face/b2_top30")
B1_PACKS = ("char_010_chen_1", "avg_003_kalts_1", "char_002_amiya_1")
TARGET_PACKS = 30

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


class B2Error(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class B2Options:
    layout_path: Path = fb.DEFAULT_LAYOUT
    catalog_path: Path = fb.DEFAULT_CATALOG
    assets_dir: Path = fb.DEFAULT_ASSETS
    out_dir: Path = DEFAULT_OUT
    stories_root: Path = sc.DEFAULT_STORIES
    bgm_catalog_path: Path = sc.DEFAULT_BGM_CATALOG
    target_packs: int = TARGET_PACKS
    exclude_packs: tuple[str, ...] = B1_PACKS
    fixed_time: str | None = None
    render: bool = True
    write_prompts: bool = True


@dataclass
class GroupSelection:
    plan: fb.GroupPlan
    diffs: list[fb.SpriteInfo]
    excluded: list[dict[str, Any]]
    crop: tuple[int, int, int, int]
    crop_source: str
    inherit_from: int | None = None

    @property
    def group_index(self) -> int:
        return self.plan.group_index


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
    - ``char_*`` / ``avg_*`` 前缀命名：允许基体主干 ``<stem>_N``。
    - 纯数字命名（``1``/``2``… 的 avg NPC 表情贴片）：允许同包全部有效差分。
    """
    if name == base_name:
        return True
    if "$" in name:
        return name.endswith("$1")
    if name.isdigit():
        return True
    stem = base_name.rstrip("0123456789")
    if stem and name.startswith(stem) and name[len(stem) :].isdigit():
        return True
    prefix = f"{pack}_"
    return name.startswith(prefix) and name[len(prefix) :].isdigit()


def validate_refband_sprites(sprites: Sequence[str], base_name: str, pack: str) -> None:
    if not sprites:
        raise B2Error(f"{pack} 参考带为空")
    for name in sprites:
        if any(token in name for token in ("$2", "$3", "$4")):
            raise B2Error(f"参考带混入换装/战损基图：{name}")
        if not _refband_sprite_allowed(name, base_name, pack):
            raise B2Error(f"参考带 sprite 不在同包 group 0 允许范围：{name}")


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


def select_packs(
    *,
    options: B2Options,
    catalog: Mapping[str, Any],
    portraits: Mapping[str, Any],
) -> tuple[list[PackSelection], list[dict[str, Any]]]:
    """按 frequency 降序取包，排除 B1 已完成组并跳过无差分/无素材包。"""
    characters = catalog.get("characters")
    if not isinstance(characters, Mapping):
        raise B2Error("character_catalog 缺少 characters")
    candidates = sorted(
        (
            (int(entry.get("frequency") or 0), pack, entry)
            for pack, entry in characters.items()
            if isinstance(entry, Mapping)
        ),
        key=lambda item: (-item[0], item[1]),
    )
    exclude = set(options.exclude_packs)
    selected: list[PackSelection] = []
    skipped: list[dict[str, Any]] = []
    for frequency, pack, entry in candidates:
        if len(selected) >= options.target_packs:
            break
        if pack in exclude:
            skipped.append(
                _skip(pack=pack, frequency=frequency, entry=entry, reason="b1_done")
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
        print(
            f"[b2] {selection.order:02d} {pack} freq={frequency} "
            f"groups={len(groups)} diffs={total_valid} "
            f"inherit={[g.group_index for g in groups if g.inherit_from is not None]}",
            flush=True,
        )
    if len(selected) < options.target_packs:
        raise B2Error(
            f"可用包不足：{len(selected)} < {options.target_packs}"
            "（frequency 靠前的包已全部检查）"
        )
    return selected, skipped


def _ensure_dirs(root: Path) -> None:
    for name in ("pages", "refbands", "prompts", "results", "merged", "reports"):
        (root / name).mkdir(parents=True, exist_ok=True)


def prewarm_context(
    extractor: sc.ScriptContext, packs: Sequence[str]
) -> dict[str, int]:
    """单次扫描剧本语料，预填 ``ScriptContext`` 的 per-pack 缓存。

    语义与 ``_documents_for`` 完全一致（同一 ``iter_story_files`` 顺序、同一
    ``parse_story``），只是把 30 包各自全量读盘合并成一次读盘；仅在语料存在时启用。
    """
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
        raise B2Error(f"{source_group.pack} 参考带存在人脸裁切为空")
    return canvas, names, face_validated


def render_group_compare_4d(
    *,
    pack: str,
    groups: Sequence[GroupSelection],
    assets: fb.PackAssets,
) -> tuple[Image.Image, dict[str, Any]]:
    """多 group 四维状态对比图：outfit 首位，五维留白待标。"""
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
    inherited_groups: Sequence[int],
    compare_image: str | None,
) -> str:
    total = int(page["totalPages"])
    page_no = int(page["page"])
    group_index = int(page["groupIndex"])
    diff_records = list(page["diffs"])
    spectrum = page["spectrum"]
    lines = [
        f"# 表情打标 Prompt｜{pack}:g{group_index}:p{page_no}/{total}",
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
            "## 锁定规范",
            "",
            f"- `coreEmotion` 13 词：{'/'.join(fb.EMOTIONS)}；不得增删。",
            "- `faceOccluded: boolean`；true 时 `coreEmotion=null`，false 时必须为 13 词之一。",
            "- `nuanceTags` 2–4 个：只写情绪/神态/语气微调；禁止眉/眼/睑/唇/嘴角/下颌/瞳孔/睫毛/鼻/脸等纯五官解剖。",
            "- `visualCue` 只写五官物理变化，不得抄台词。",
            "- `usageContexts` 1–2 个：抽象为可复用 RP 情景，禁止「剧情对话/常规对话/战斗指挥」等废话与单次事件。",
            f"- `evidenceSource`：{'/'.join(fb.EVIDENCE_SOURCES)}。",
            "- `confidence`：双/多信号 0.85–0.95；单信号 0.70–0.84；<0.70 缺证据禁止提交。",
            f"- `eyes`：{'/'.join(fb.EYE_STATES)}；`mouth`：{'/'.join(fb.MOUTH_STATES)}。",
            "- 结果文件只写 `items`，禁止 `cells`；`items[].id` 必须恰好覆盖本页 `expectedIds`。",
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
            "## 输出 JSON 模板（只允许 items，且只含本页差分）",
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
            '      "evidenceSource": "visual+script",',
            '      "confidence": 0.86,',
            '      "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。",',
            '      "reviewStatus": "auto"',
            "    }",
            "  ]",
            "}",
            "```",
            "",
        ]
    )
    return "\n".join(line for line in lines if line is not None) + "\n"


def _build_group_entry(
    *,
    options: B2Options,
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
    diff_records = [
        b1._diff_record(pack, group_index, sprite, index)
        for index, sprite in enumerate(diffs, start=1)
    ]
    all_ids = [record["id"] for record in diff_records]
    crop_payload = b1._crop_payload(group_selection.crop, group_selection.crop_source)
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

    pages = b1.paginate(diffs)
    total_pages = len(pages)
    refband_rel = f"refbands/{pack}__g{group_index}__refband.png"
    provenance_rel = f"refbands/{pack}__g{group_index}__refband.ref.json"
    contexts: dict[str, Mapping[str, Any]] = {}
    if extractor is not None:
        contexts = b1._contexts_for(extractor, pack, [group.base, *diffs])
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
            "crop": crop_payload,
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
    options: B2Options,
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


def build_coverage(entries: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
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
        "batchId": BATCH_ID,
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
    options: B2Options,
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
        "batchId": BATCH_ID,
        "generatedAt": generated_at,
        "status": "pending",
        "spec": "docs/specs/portrait_face_tagging_spec.md",
        "selection": {
            "orderedBy": "character_catalog.frequency desc",
            "excludedPacks": list(options.exclude_packs),
            "targetPacks": options.target_packs,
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
                if crop.get("source") == "diffUnion":
                    box = crop.get("box") or [0, 0, 0, 0]
                    if box[2] - box[0] < MIN_CROP_SIDE or box[3] - box[1] < MIN_CROP_SIDE:
                        errors.append(
                            f"{pack} g{group_index}: diffUnion 裁切小于 {MIN_CROP_SIDE}px"
                        )
                for record in page.get("diffs") or []:
                    if record["id"] not in expected:
                        errors.append(f"{pack} g{group_index}: diffs 与 expectedIds 不一致")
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
        "batchId": manifest.get("batchId", BATCH_ID),
        "ok": not errors,
        "errors": errors,
        "checkedPacks": len(manifest.get("packs", [])),
        "checkedGroups": checked_groups,
    }


def render_b2_preview(rows: Sequence[tuple[Mapping[str, Any], Image.Image]]) -> Image.Image:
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


def build_b2(options: B2Options | None = None) -> dict[str, Any]:
    options = options or B2Options()
    layout = _load_json(options.layout_path)
    catalog = _load_json(options.catalog_path)
    portraits = layout.get("portraits") if isinstance(layout, Mapping) else None
    if not isinstance(portraits, Mapping):
        portraits = layout if isinstance(layout, Mapping) else {}
    generated_at = fb._now(options.fixed_time)
    root = Path(options.out_dir)
    _ensure_dirs(root)
    selections, skipped = select_packs(
        options=options, catalog=catalog, portraits=portraits
    )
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
            f"[b2] context prewarm: packs={len(contexts_loaded)} "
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
            f"[b2] built {entry['order']:02d} {entry['pack']} "
            f"pages={entry['pageCount']} diffs={entry['fullGroupDiffCount']}",
            flush=True,
        )
        for group in entry["groups"]:
            if group["pageImages"]:
                preview_rows.append((entry, group["pageImages"][0]))
                break

    coverage = build_coverage(entries)
    reports = root / "reports"
    failed = [name for name, value in coverage["assertions"].items() if not value]
    if failed:
        fb._write_json(reports / "b2_coverage.json", coverage)
        raise B2Error(f"覆盖率断言失败，禁止进入打标：{failed}")
    plan = build_plan(entries=entries, options=options, generated_at=generated_at)
    fb._write_json(reports / "b2_coverage.json", coverage)
    fb._write_json(root / "plan.json", plan)
    fb._write_json(
        reports / "b2_skipped.json",
        {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": BATCH_ID,
            "skipped": skipped,
        },
    )

    manifest_payload: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "batchId": BATCH_ID,
        "generatedAt": generated_at,
        "generator": "scripts/python/tagging/build_b2_top30.py",
        "spec": "docs/specs/portrait_face_tagging_spec.md",
        "status": "pending",
        "selection": {
            "orderedBy": "character_catalog.frequency desc",
            "excludedPacks": list(options.exclude_packs),
            "targetPacks": options.target_packs,
            "selectedPacks": len(entries),
            "skipped": len(skipped),
            "skippedReasons": sorted({item["reason"] for item in skipped}),
        },
        "packs": [_public_entry(entry) | {"groups": [_public_group(g) for g in entry["groups"]]} for entry in entries],
        "totals": {
            "packs": len(entries),
            "groups": sum(len(entry["groups"]) for entry in entries),
            "generatedGroups": sum(entry["generatedGroups"] for entry in entries),
            "inheritedGroups": sum(entry["inheritedGroups"] for entry in entries),
            "pages": sum(entry["pageCount"] for entry in entries),
            "fullGroupDiffCount": sum(
                entry["fullGroupDiffCount"] for entry in entries
            ),
            "expectedTotal": sum(entry["expectedTotal"] for entry in entries),
        },
    }
    fb._write_json(root / "batch_manifest.json", manifest_payload)

    if options.render and preview_rows:
        preview = render_b2_preview(preview_rows)
        fb._atomic_write_bytes(reports / "b2_preview.png", fb._encode_png(preview))

    check = selfcheck_batch(root, require_files=options.render)
    fb._write_json(reports / "b2_selfcheck.json", check)
    if not check["ok"]:
        raise B2Error("; ".join(check["errors"]))
    return manifest_payload


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成 b2_top30 任务包（不调用 VLM）")
    parser.add_argument("--layout", type=Path, default=fb.DEFAULT_LAYOUT)
    parser.add_argument("--catalog", type=Path, default=fb.DEFAULT_CATALOG)
    parser.add_argument("--assets", type=Path, default=fb.DEFAULT_ASSETS)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--stories", type=Path, default=sc.DEFAULT_STORIES)
    parser.add_argument("--bgm-catalog", type=Path, default=sc.DEFAULT_BGM_CATALOG)
    parser.add_argument("--target-packs", type=int, default=TARGET_PACKS)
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
    options = B2Options(
        layout_path=args.layout,
        catalog_path=args.catalog,
        assets_dir=args.assets,
        out_dir=args.out_dir,
        stories_root=args.stories,
        bgm_catalog_path=args.bgm_catalog,
        target_packs=args.target_packs,
        fixed_time=args.fixed_time,
        render=not args.no_render,
        write_prompts=not args.no_prompts,
    )
    try:
        manifest = build_b2(options)
    except (B2Error, fb.FaceBatchError) as exc:
        print(f"b2 failed: {exc}", file=sys.stderr)
        return 1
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
