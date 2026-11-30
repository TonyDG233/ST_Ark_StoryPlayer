"""表情批次 R1：按 ``(pack, groupIndex)`` 生成单行横条、共用裁切框与清单。

只读 ``reference/game_assets``、``data/generated/portrait_layouts.json`` 与
``data/generated/character_catalog.json``；产物全部落在
``reference/tagging_tasks/portrait_face/batches`` 与
``reference/tagging_tasks/portrait_face/prompts``。
本模块不调用 VLM，也不写 ``data/``。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

import argparse
import json
import os
import re
import sys

try:
    from PIL import Image, ImageChops, ImageDraw, ImageFilter
except ImportError:  # pragma: no cover - WSL2 stdlib 校验/聚合无需 Pillow
    Image = ImageChops = ImageDraw = ImageFilter = None  # type: ignore[assignment]

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

try:
    from build_portrait_layouts import (  # noqa: E402
        DIFF_PAD_RATIO,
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
except ImportError:  # pragma: no cover - 仅校验/聚合导入常量时允许缺省图像依赖
    DIFF_PAD_RATIO = 0.25
    _clamp_square_box = _font = _portrait_lookup = _union_box = None  # type: ignore[assignment]
    alpha_bbox = composite_face = compose_rgba = diff_square_crop_box = None  # type: ignore[assignment]
    head_fallback_box = index_directory = mask_candidates = resolve = None  # type: ignore[assignment]
    texture_candidates = visible_diff_bbox = None  # type: ignore[assignment]

SCHEMA_VERSION = 3
# 最终打标规范锁定的 13 个核心情绪，顺序不可增删或重排。
EMOTIONS = (
    "微笑",
    "开心",
    "害羞",
    "平静",
    "沉思",
    "疑惑",
    "严肃",
    "生气",
    "惊讶",
    "担忧",
    "无奈",
    "悲伤",
    "痛苦",
)
EYE_STATES = ("open", "closed", "narrowed", "wide", "occluded")
MOUTH_STATES = ("closed", "talking", "smile", "frown", "open_wide", "occluded")
EVIDENCE_SOURCES = (
    "visual",
    "script",
    "alias",
    "ref",
    "visual+script",
    "visual+alias",
    "visual+ref",
    "visual+ref+script",
    "visual+script+alias",
    "visual+ref+script+alias",
    "human",
)
# (下限, 上限)；单信号 0.70–0.84，双/多信号 0.85–0.95；<0.70 视为缺证据。
CONFIDENCE_BANDS = {
    "visual": (0.70, 0.84),
    "script": (0.70, 0.84),
    "alias": (0.70, 0.84),
    "ref": (0.70, 0.84),
    "visual+script": (0.85, 0.95),
    "visual+alias": (0.85, 0.95),
    "visual+ref": (0.85, 0.95),
    "visual+ref+script": (0.85, 0.95),
    "visual+script+alias": (0.85, 0.95),
    "visual+ref+script+alias": (0.85, 0.95),
    "human": (0.70, 0.95),
}
NUANCE_TAG_RANGE = (2, 4)
USAGE_CONTEXT_RANGE = (1, 2)
STATE_DIMENSIONS = ("outfit", "prop", "pose", "sceneUsage", "shortLabel")
# 单页结果可选 imageIssues 的问题类型；无异常必须写空数组。
IMAGE_ISSUE_TYPES = (
    "crop_truncated",
    "black_or_blank",
    "corrupted",
    "refband_misaligned",
    "cross_group_ref",
    "non_face",
    "diff_mismatch",
    "other",
)

# nuanceTags 只写情绪/神态/语气微调；这些解剖词只属于 visualCue。
ANATOMY_TERMS = (
    "嘴角",
    "下颌",
    "下巴",
    "瞳孔",
    "睫毛",
    "虹膜",
    "眼眶",
    "眼睑",
    "眼形",
    "眼",
    "眉心",
    "眉峰",
    "眉尾",
    "眉梢",
    "眉",
    "睑",
    "唇形",
    "唇线",
    "唇",
    "鼻梁",
    "鼻",
    "脸颊",
    "脸",
)
# 解剖词旁的方位/程度/动作修饰不算语义信息。
_ANATOMY_NOISE = frozenset(
    "上下左右内外双侧半微略再很稍更最轻紧收张闭合压抬垂平直弯舒展放柔硬短长大小圆扁"
    "线形峰梢尾尖梁翼心窝球带区段度些许有无一二三两边缘面前后中央扬低蹙绑颊角"
)
GENERIC_USAGE_CONTEXTS = frozenset(
    {
        "剧情对话",
        "常规对话",
        "战斗指挥",
        "日常对话",
        "普通对话",
        "通用对话",
        "剧情独白",
        "静场对话",
        "闲聊",
        "对话",
        "战斗",
        "剧情",
        "独白",
        "场景",
    }
)
_GENERIC_USAGE_RE = re.compile(
    r"^(剧情|常规|普通|日常|通用|战斗|闲聊|对白|对话|演出|应试)(的)?"
    r"(对话|交流|互动|指挥|场景|独白)?$"
)
SINGLE_EVENT_USAGE = frozenset(
    {"审阅申请", "登台演出", "选拔赛应试", "提交报告", "递交申请"}
)
_SCENARIO_MARKERS = (
    "时",
    "际",
    "场合",
    "场景",
    "局面",
    "局势",
    "面对",
    "应对",
    "处于",
    "期间",
    "之前",
    "之后",
    "当下",
    "瞬间",
    "时刻",
    "关头",
    "途中",
    "底下",
)


def is_anatomy_only_nuance(value: str) -> bool:
    """判断标签是否只是纯五官解剖（含修饰、无任何情绪/神态语义残留）。"""
    text = value.strip()
    if not text:
        return False
    residue = text
    for term in ANATOMY_TERMS:
        residue = residue.replace(term, "")
    if residue == text:
        return False
    residue = "".join(ch for ch in residue if ch not in _ANATOMY_NOISE and not ch.isspace())
    return residue == ""


def is_generic_usage_context(value: str) -> bool:
    """命中废话表、纯类型短语或未抽象的单次事件。"""
    text = value.strip()
    if not text:
        return True
    if text in GENERIC_USAGE_CONTEXTS or text in SINGLE_EVENT_USAGE:
        return True
    if _GENERIC_USAGE_RE.fullmatch(text):
        return True
    if len(text) < 4:
        return True
    if len(text) <= 5 and not any(marker in text for marker in _SCENARIO_MARKERS):
        return True
    return False

DEFAULT_LAYOUT = Path("data/generated/portrait_layouts.json")
DEFAULT_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_ASSETS = Path("reference/game_assets/4_visual_assets/characters")
DEFAULT_OUT = Path("reference/tagging_tasks/portrait_face/batches")
DEFAULT_PROMPTS = Path("reference/tagging_tasks/portrait_face/prompts")
DEFAULT_PACKS = ("char_003_kalts_1", "avg_4046_ebnhlz_1")
COMPARE_PACK = "avg_4046_ebnhlz_1"
REF_BAND_PACK = "char_003_kalts_1"
REF_BAND_SOURCE_PACK = "avg_003_kalts_1"
REF_BAND_COUNT = 6
REF_BAND_NOTE = "REFERENCE ONLY - DO NOT LABEL；01 BASE=该角色常态 0 点"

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
COMPARE_4D_ROW = 24
COMPARE_4D_FOOTER = COMPARE_4D_ROW * len(STATE_DIMENSIONS) + 16
REF_BAND_HEADER = 38
REF_BAND_IMAGE_HEIGHT = 246
REF_BAND_CAPTION = 34
REF_BAND_FOOTER = 38
BACKGROUND = (18, 24, 34)
GREY = (128, 128, 128)
FACE_CROP_FACTOR = 1.5
MIN_FACE_CROP_SIDE = 200.0
HEAD_LOWER_RATIO = 0.2
# diffUnion 防炸框：单边上限、头部 ROI、阈值分层、最小连通域与开运算。
MAX_CROP_SIDE = 360
SUBJECT_HEAD_RATIO = 0.45
DIFF_COARSE_THRESHOLD = 28
DIFF_FINE_THRESHOLD = 11
MIN_DIFF_COMPONENT_PX = 40
MIN_DIFF_CROP_SIDE = 160.0
COARSE_OPEN_SIZE = 5
FINE_OPEN_SIZE = 3
MIN_CELL_FACE_SIDE = 48


class FaceBatchError(ValueError):
    """可预期的输入/输出错误；CLI 转成非零退出码。"""


@dataclass(frozen=True)
class BuildOptions:
    layout_path: Path = DEFAULT_LAYOUT
    catalog_path: Path = DEFAULT_CATALOG
    assets_dir: Path = DEFAULT_ASSETS
    out_dir: Path = DEFAULT_OUT
    prompts_dir: Path = DEFAULT_PROMPTS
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
    alpha: str | None = None
    is_whole_body: bool = False

    @property
    def id(self) -> str:
        return f"{self.pack}|{self.group_index}|{self.name}"


@dataclass(frozen=True)
class CropFace:
    center_x: float
    center_y: float
    side: float
    source: str = "faceRect"
    face_short: float | None = None


@dataclass(frozen=True)
class CropDecision:
    """一次人脸裁切决策：来源、框、阈值、连通域与硬阻断原因。"""

    source: str
    box: tuple[int, int, int, int]
    threshold: Mapping[str, int]
    cc: int
    blocked: bool
    issues: tuple[Mapping[str, Any], ...] = ()
    limit: int = MAX_CROP_SIDE
    subject_box: tuple[int, int, int, int] | None = None
    face_short: float | None = None
    face_short_in_cell: float | None = None
    fallback_from: str | None = None

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "source": self.source,
            "box": [int(value) for value in self.box],
            "threshold": dict(self.threshold),
            "cc": int(self.cc),
            "blocked": bool(self.blocked),
            "limit": int(self.limit),
            "issues": [dict(item) for item in self.issues],
        }
        if self.subject_box is not None:
            payload["subjectBox"] = [int(value) for value in self.subject_box]
        if self.face_short is not None:
            payload["faceShort"] = round(float(self.face_short), 3)
        if self.face_short_in_cell is not None:
            payload["faceShortInCell"] = round(float(self.face_short_in_cell), 3)
        if self.fallback_from is not None:
            payload["fallbackFrom"] = self.fallback_from
        return payload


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
    crop_decision: CropDecision | None = None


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
        mask_name = resolve(mask_candidates(sprite.name, sprite.alpha), self.index)
        if sprite.alpha and mask_name is None:
            raise FaceBatchError(
                f"缺少 alpha 遮罩：{self.directory.name}/{sprite.name}"
                f"（hub alphaTex={sprite.alpha!r}）"
            )
        mask = self.directory / mask_name if mask_name else None
        if mask is not None:
            with Image.open(self.directory / texture) as texture_image:
                texture_size = texture_image.size
            with Image.open(mask) as mask_image:
                mask_size = mask_image.size
            if mask_size != texture_size:
                raise FaceBatchError(
                    f"alpha 遮罩尺寸不符：{self.directory.name}/{mask_name} "
                    f"{mask_size[0]}×{mask_size[1]} != 贴图 "
                    f"{texture_size[0]}×{texture_size[1]}"
                )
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
    alpha_raw = sprite.get("alpha")
    alpha = alpha_raw if isinstance(alpha_raw, str) and alpha_raw else None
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
        alpha=alpha,
        is_whole_body=bool(sprite.get("isWholeBody")),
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
    return CropFace(
        (x0 + x1) / 2,
        (y0 + y1) / 2,
        side,
        source="faceRect",
        face_short=min(x1 - x0, y1 - y0),
    )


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
    return CropFace(
        (x0 + x1) / 2 * scale,
        (y0 + y1) / 2 * scale,
        side,
        source="companionFaceRect",
        face_short=min(x1 - x0, y1 - y0) * scale,
    )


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
    """同组共用裁切框：经 diffUnion 防炸框守卫后固定为单一方框。"""
    decision = plan_head_crop(group, base_image, diff_images)
    group.crop_decision = decision
    return decision.box, decision.source


def _open_mask(mask: Image.Image, kernel: int) -> Image.Image:
    """形态学开运算（先腐蚀后膨胀），去掉 1–2px 噪点。"""
    size = max(3, int(kernel) | 1)
    return mask.filter(ImageFilter.MinFilter(size)).filter(ImageFilter.MaxFilter(size))


def _row_runs(row: bytes) -> list[tuple[int, int]]:
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for x, value in enumerate(row):
        if value:
            if start is None:
                start = x
        elif start is not None:
            runs.append((start, x))
            start = None
    if start is not None:
        runs.append((start, len(row)))
    return runs


def _component_union(
    mask: Image.Image,
    roi: tuple[int, int, int, int],
    *,
    min_area: int = MIN_DIFF_COMPONENT_PX,
) -> tuple[int, tuple[int, int, int, int] | None]:
    """行程并查集：返回（达标且落在 ROI 内的连通域数, 其并集 bbox）。"""
    width, height = mask.size
    parent: list[int] = []
    area: list[int] = []
    boxes: list[list[int]] = []
    previous: list[tuple[int, int, int]] = []

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(left: int, right: int) -> None:
        left_root, right_root = find(left), find(right)
        if left_root != right_root:
            parent[right_root] = left_root

    for y in range(height):
        current: list[tuple[int, int, int]] = []
        for x0, x1 in _row_runs(mask.crop((0, y, width, y + 1)).tobytes()):
            index = len(parent)
            parent.append(index)
            area.append(x1 - x0)
            boxes.append([x0, y, x1, y + 1])
            current.append((x0, x1, index))
        left = right = 0
        while left < len(previous) and right < len(current):
            prev_run, cur_run = previous[left], current[right]
            if prev_run[1] <= cur_run[0]:
                left += 1
            elif cur_run[1] <= prev_run[0]:
                right += 1
            else:
                union(prev_run[2], cur_run[2])
                if prev_run[1] < cur_run[1]:
                    left += 1
                elif cur_run[1] < prev_run[1]:
                    right += 1
                else:
                    left += 1
                    right += 1
        previous = current

    roots: dict[int, list[int]] = {}
    for index in range(len(parent)):
        root = find(index)
        aggregate = roots.get(root)
        if aggregate is None:
            roots[root] = [area[index], *boxes[index]]
        else:
            aggregate[0] += area[index]
            aggregate[1] = min(aggregate[1], boxes[index][0])
            aggregate[2] = min(aggregate[2], boxes[index][1])
            aggregate[3] = max(aggregate[3], boxes[index][2])
            aggregate[4] = max(aggregate[4], boxes[index][3])

    rx0, ry0, rx1, ry1 = roi
    kept = 0
    union_box: list[int] | None = None
    for total_area, x0, y0, x1, y1 in roots.values():
        if total_area < min_area:
            continue
        cx0, cy0 = max(x0, rx0), max(y0, ry0)
        cx1, cy1 = min(x1, rx1), min(y1, ry1)
        if cx0 >= cx1 or cy0 >= cy1:
            continue
        kept += 1
        if union_box is None:
            union_box = [cx0, cy0, cx1, cy1]
        else:
            union_box[0] = min(union_box[0], cx0)
            union_box[1] = min(union_box[1], cy0)
            union_box[2] = max(union_box[2], cx1)
            union_box[3] = max(union_box[3], cy1)
    if union_box is None:
        return kept, None
    return kept, (union_box[0], union_box[1], union_box[2], union_box[3])


def _diff_mask(
    base_image: Image.Image,
    diff_image: Image.Image,
    roi: tuple[int, int, int, int],
) -> Image.Image | None:
    """阈值分层差分掩膜：ROI 内细阈值 + 3×3 开运算，ROI 外粗阈值 + 5×5。"""
    if base_image.size != diff_image.size:
        return None
    diff = ImageChops.difference(
        base_image.convert("RGB"), diff_image.convert("RGB")
    )
    red, green, blue = diff.split()
    max_diff = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    coarse = _open_mask(
        max_diff.point(lambda value: 255 if value > DIFF_COARSE_THRESHOLD else 0),
        COARSE_OPEN_SIZE,
    )
    fine = _open_mask(
        max_diff.point(lambda value: 255 if value > DIFF_FINE_THRESHOLD else 0),
        FINE_OPEN_SIZE,
    )
    mask = coarse.copy()
    mask.paste(fine.crop(roi), roi)
    visible = ImageChops.multiply(
        base_image.convert("RGBA").getchannel("A"),
        diff_image.convert("RGBA").getchannel("A"),
    ).point(lambda value: 255 if value > 8 else 0)
    return ImageChops.multiply(mask, visible)


def _head_roi_box(subject: Sequence[int]) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = [int(value) for value in subject]
    height = max(1, y1 - y0)
    lower = y0 + max(1, int(round(height * SUBJECT_HEAD_RATIO)))
    return x0, y0, x1, lower


def max_crop_side(subject: Sequence[int] | None) -> int:
    if not subject:
        return MAX_CROP_SIDE
    height = max(1, int(subject[3]) - int(subject[1]))
    return max(1, min(MAX_CROP_SIDE, int(height * SUBJECT_HEAD_RATIO)))


def crop_guard_issues(
    box: Sequence[int],
    *,
    subject_box: Sequence[int] | None,
    face_short: float | None,
    cell_size: int = CELL_WIDTH,
    min_cell_face_side: int = MIN_CELL_FACE_SIDE,
) -> tuple[list[dict[str, Any]], float | None]:
    """硬阻断口径：超 360 / >0.45×主体高 / 格内脸短边 <48px。"""
    x0, y0, x1, y1 = [int(value) for value in box]
    width, height = x1 - x0, y1 - y0
    side = max(width, height)
    issues: list[dict[str, Any]] = []
    if side > MAX_CROP_SIDE:
        issues.append(
            {
                "type": "crop_side_over_360",
                "detail": f"裁切单边 {side}px 超过 {MAX_CROP_SIDE}px 上限",
            }
        )
    if subject_box:
        subject_height = max(1, int(subject_box[3]) - int(subject_box[1]))
        ratio_limit = subject_height * SUBJECT_HEAD_RATIO
        if side > ratio_limit:
            issues.append(
                {
                    "type": "crop_side_over_subject_ratio",
                    "detail": (
                        f"裁切单边 {side}px 超过主体高 {subject_height}px 的 45%"
                        f"（{ratio_limit:.1f}px）"
                    ),
                }
            )
    in_cell: float | None = None
    if face_short is not None and side > 0:
        in_cell = float(face_short) * float(cell_size) / float(side)
        if in_cell < min_cell_face_side:
            issues.append(
                {
                    "type": "face_too_small_in_cell",
                    "detail": (
                        f"格内脸短边 {in_cell:.1f}px 小于 {min_cell_face_side}px"
                        f"（源脸短边 {float(face_short):.1f}px / 裁切 {side}px）"
                    ),
                }
            )
    return issues, in_cell


def plan_head_crop(
    group: GroupPlan,
    base_image: Image.Image,
    diff_images: Sequence[Image.Image],
) -> CropDecision:
    """diffUnion 防炸框 + 超限回退链：diffUnion → faceRect → 伴生 AVG → 头部 ROI。"""
    subject_raw = alpha_bbox(base_image)
    subject: tuple[int, int, int, int] = (
        tuple(int(value) for value in subject_raw)
        if subject_raw
        else (0, 0, base_image.width, base_image.height)
    )
    roi = _head_roi_box(subject)
    limit = max_crop_side(subject)
    threshold = {"coarse": DIFF_COARSE_THRESHOLD, "fine": DIFF_FINE_THRESHOLD}
    mask: Image.Image | None = None
    for image in diff_images:
        current = _diff_mask(base_image, image, roi)
        if current is None:
            continue
        mask = current if mask is None else ImageChops.lighter(mask, current)
    cc = 0
    union: tuple[int, int, int, int] | None = None
    if mask is not None:
        cc, union = _component_union(mask, roi)

    face_short = group.crop_face.face_short if group.crop_face is not None else None
    source = "headRoi"
    fallback_from: str | None = None
    box: tuple[int, int, int, int] | None = None
    if union is not None:
        side = max(union[2] - union[0], union[3] - union[1]) * (1 + 2 * DIFF_PAD_RATIO)
        if side <= limit:
            side = min(max(side, min(MIN_DIFF_CROP_SIDE, limit)), limit)
            candidate = _clamp_square_box(
                (union[0] + union[2]) / 2, (union[1] + union[3]) / 2, side, base_image.size
            )
            candidate = _cover_head_lower_edge(candidate, subject, base_image.size)
            if max(candidate[2] - candidate[0], candidate[3] - candidate[1]) <= limit:
                box = candidate
                source = "diffUnion"
        if box is None:
            fallback_from = "diffUnion"

    if box is None and group.crop_face is not None:
        face = group.crop_face
        side = min(float(face.side), float(limit))
        box = _clamp_square_box(face.center_x, face.center_y, side, base_image.size)
        source = face.source or "faceRect"
    elif box is None:
        head = head_fallback_box(subject)
        side = min(float(max(1, roi[3] - roi[1])), float(limit))
        box = _clamp_square_box(
            (head[0] + head[2]) / 2, (head[1] + head[3]) / 2, side, base_image.size
        )
        source = "headRoi"
        if face_short is None:
            face_short = float(min(subject[2] - subject[0], roi[3] - roi[1]))

    assert box is not None
    issues, in_cell = crop_guard_issues(box, subject_box=subject, face_short=face_short)
    return CropDecision(
        source=source,
        box=box,
        threshold=threshold,
        cc=cc,
        blocked=bool(issues),
        issues=tuple(issues),
        limit=limit,
        subject_box=subject,
        face_short=face_short,
        face_short_in_cell=in_cell,
        fallback_from=fallback_from,
    )


WHOLE_BODY_MIN_SIDE = 512
_WHOLE_BODY_SIZE_TOLERANCE = 2


def _raw_size(
    info: SpriteInfo, image: Image.Image | None = None
) -> tuple[int, int] | None:
    if info.raw_width and info.raw_height:
        return int(info.raw_width), int(info.raw_height)
    if image is not None:
        return image.size
    return None


def is_whole_body_diff(
    base: SpriteInfo,
    sprite: SpriteInfo,
    image: Image.Image,
    base_image: Image.Image | None = None,
) -> bool:
    """整身差分判定：hub 显式 ``isWholeBody``，或原始尺寸≈BASE 且 >512。

    整身差分必须直接按同组 crop 裁脸，不能整图 resize 到 faceRect，否则会出现
    「缩小全身叠在脸上」的错位。
    """
    if sprite.is_whole_body:
        return True
    target = _raw_size(sprite, image)
    origin = _raw_size(base, base_image)
    if target is None or origin is None:
        return False
    if max(target) <= WHOLE_BODY_MIN_SIDE:
        return False
    return (
        abs(target[0] - origin[0]) <= _WHOLE_BODY_SIZE_TOLERANCE
        and abs(target[1] - origin[1]) <= _WHOLE_BODY_SIZE_TOLERANCE
    )


def cell_render(
    group: GroupPlan, assets: PackAssets, sprite: SpriteInfo
) -> tuple[Image.Image, dict[str, Any]]:
    """返回单元格图像与其合成模式；整身差分只裁脸、绝不 resize 贴进 faceRect。"""
    image = assets.load(sprite)
    mode: dict[str, Any] = {
        "sprite": sprite.name,
        "alphaTex": bool(sprite.alpha),
        "alphaVerified": True,
    }
    if group.face is None or group.base.name == sprite.name:
        mode.update({"mode": "raw", "wholeBody": False, "composited": False})
        return image, mode
    base_image = assets.load(group.base)
    if is_whole_body_diff(group.base, sprite, image, base_image):
        mode.update({"mode": "wholeBodyCrop", "wholeBody": True, "composited": False})
        return image, mode
    mode.update({"mode": "faceRectComposite", "wholeBody": False, "composited": True})
    return composite_face(base_image, image, group.face), mode


def _cell_image(
    group: GroupPlan, assets: PackAssets, sprite: SpriteInfo
) -> Image.Image:
    return cell_render(group, assets, sprite)[0]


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


def prompt_path_for(
    pack: str, group_index: int, prompts_dir: Path = DEFAULT_PROMPTS
) -> str:
    return f"{prompts_dir.as_posix()}/{pack}_g{group_index}.prompt.md"


def ref_band_path_for(pack: str, group_index: int) -> str | None:
    if pack != REF_BAND_PACK or group_index != 0:
        return None
    return f"{DEFAULT_OUT.as_posix()}/{pack}_g{group_index}_refband.png"


def ref_band_note_for(pack: str, group_index: int) -> str | None:
    if pack != REF_BAND_PACK or group_index != 0:
        return None
    return REF_BAND_NOTE


def _manifest_trace_fields(
    pack: str, group_index: int, prompts_dir: Path = DEFAULT_PROMPTS
) -> dict[str, Any]:
    return {
        "promptPath": prompt_path_for(pack, group_index, prompts_dir),
        "refBandPath": ref_band_path_for(pack, group_index),
        "refBandNote": ref_band_note_for(pack, group_index),
    }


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
    """两格并排 + 底部五行 4 维状态待标位（outfit 在首位）。"""
    selected = {group.group_index: group for group in groups}
    width = COMPARE_CELL_SIZE * 2
    height = COMPARE_HEADER + COMPARE_CELL_SIZE + COMPARE_4D_FOOTER
    canvas = Image.new("RGB", (width, height), BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 12),
        f"{selected[next(iter(selected))].pack} | group compare 4d | "
        "outfit / prop / pose / sceneUsage / shortLabel 待标",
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
        draw.rectangle(
            [x, y, x + COMPARE_CELL_SIZE - 1, y + COMPARE_CELL_SIZE],
            outline=(70, 90, 120),
        )
        draw.text(
            (x + 10, y + 8),
            f"group {group_index} | {group.base.name}",
            fill=(255, 236, 140),
            font=_font(12),
        )
        row_top = y + COMPARE_CELL_SIZE + 8
        for offset, dimension in enumerate(STATE_DIMENSIONS):
            draw.text(
                (x + 10, row_top + offset * COMPARE_4D_ROW),
                f"{dimension}：?",
                fill=(220, 228, 240),
                font=_font(13),
            )
        placements.append(
            {
                "groupIndex": group_index,
                "x": x,
                "y": y,
                "width": COMPARE_CELL_SIZE,
                "height": COMPARE_CELL_SIZE,
                "crop": _crop_dict(box, "halfBody"),
                "dimensions": list(STATE_DIMENSIONS),
            }
        )
    return canvas, placements


def _evenly_spaced(items: Sequence[SpriteInfo], count: int) -> list[SpriteInfo]:
    if len(items) <= count:
        return list(items)
    step = (len(items) - 1) / (count - 1)
    picked: list[SpriteInfo] = []
    for index in range(count):
        candidate = items[round(index * step)]
        if candidate not in picked:
            picked.append(candidate)
    return picked


def _reference_sprite_order(sprite: SpriteInfo) -> tuple[int, str]:
    head = sprite.name.split("$", 1)[0]
    try:
        return int(head), sprite.name
    except ValueError:
        return 10**6, sprite.name


def render_reference_band(
    options: BuildOptions, source_entry: Mapping[str, Any]
) -> dict[str, Any] | None:
    """上方参考带（avg 差分，先合成再裁脸）+ 下方已生成的 3 格主图。"""
    directory = options.assets_dir / REF_BAND_SOURCE_PACK
    if not directory.is_dir():
        raise FaceBatchError(f"参考带素材目录不存在：{directory}")
    base_image_path = options.out_dir / f"{REF_BAND_PACK}_g0.png"
    if not base_image_path.is_file():
        raise FaceBatchError(f"参考带缺少下方主图：{base_image_path}")

    assets = PackAssets(directory=directory, index=index_directory(directory))
    sprites = source_entry.get("sprites")
    if not isinstance(sprites, list):
        return None
    usable = [
        info
        for sprite in sprites
        if isinstance(sprite, Mapping)
        for info in [_sprite_info(REF_BAND_SOURCE_PACK, 0, sprite)]
        if info is not None and assets.has(info)
    ]
    if len(usable) < 2:
        return None
    body_sprite = source_entry.get("bodySprite")
    base = _choose_base(usable, body_sprite if isinstance(body_sprite, str) else None)
    diffs = sorted(
        (item for item in usable if item.name != base.name),
        key=_reference_sprite_order,
    )
    selected = _evenly_spaced(diffs, REF_BAND_COUNT)
    if not selected:
        return None

    base_image = assets.load(base)
    if base.face is not None:
        crop = face_square_crop_box(base.face, base_image.size)
    else:
        crop = _half_body_box(base_image)

    tile_width = BOARD_WIDTH // len(selected)
    band_height = REF_BAND_IMAGE_HEIGHT + REF_BAND_CAPTION
    with Image.open(base_image_path) as bottom_source:
        bottom = bottom_source.convert("RGB")
    if bottom.width != BOARD_WIDTH:
        bottom = bottom.resize((BOARD_WIDTH, int(bottom.height * BOARD_WIDTH / bottom.width)))

    height = REF_BAND_HEADER + band_height + 8 + bottom.height + REF_BAND_FOOTER
    canvas = Image.new("RGB", (BOARD_WIDTH, height), BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (12, 10),
        "REFERENCE ONLY - DO NOT LABEL｜avg_003_kalts_1 代表差分（仅参考，不标注）",
        fill=(255, 120, 120),
        font=_font(14),
    )

    for position, sprite in enumerate(selected):
        image = assets.load(sprite)
        if (
            base.face is not None
            and sprite.name != base.name
            and not is_whole_body_diff(base, sprite, image, base_image)
        ):
            image = composite_face(base_image, image, base.face)
        cropped = image.convert("RGBA").crop(crop)
        thumb = cropped.copy()
        thumb.thumbnail((tile_width, REF_BAND_IMAGE_HEIGHT), Image.LANCZOS)
        fitted = Image.new("RGBA", (tile_width, REF_BAND_IMAGE_HEIGHT), (*BACKGROUND, 255))
        fitted.paste(
            thumb,
            ((tile_width - thumb.width) // 2, (REF_BAND_IMAGE_HEIGHT - thumb.height) // 2),
            thumb,
        )
        x = position * tile_width
        y = REF_BAND_HEADER
        canvas.paste(fitted, (x, y))
        draw.rectangle(
            [x, y, x + tile_width - 1, y + REF_BAND_IMAGE_HEIGHT], outline=(90, 90, 100)
        )
        draw.text(
            (x + 6, y + REF_BAND_IMAGE_HEIGHT + 6),
            f"REF {sprite.name}"[:30],
            fill=(230, 200, 200),
            font=_font(10),
        )

    bottom_top = REF_BAND_HEADER + band_height + 8
    canvas.paste(bottom, (0, bottom_top))
    draw.rectangle(
        [0, bottom_top, BOARD_WIDTH - 1, bottom_top + bottom.height - 1],
        outline=(70, 90, 120),
    )
    draw.text(
        (12, bottom_top + bottom.height + 8),
        "01 BASE=该角色常态 0 点；02/03 待标（char_003_kalts_1 g0）",
        fill=(255, 236, 140),
        font=_font(13),
    )

    output_path = options.out_dir / f"{REF_BAND_PACK}_g0_refband.png"
    _atomic_write_bytes(output_path, _encode_png(canvas))
    return {
        "image": output_path.name,
        "width": canvas.width,
        "height": canvas.height,
        "sourcePack": REF_BAND_SOURCE_PACK,
        "count": len(selected),
        "sprites": [sprite.name for sprite in selected],
        "crop": _crop_dict(crop, "faceRect" if base.face is not None else "halfBody"),
        "note": REF_BAND_NOTE,
    }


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
                        **_manifest_trace_fields(group.pack, group.group_index, options.prompts_dir),
                    }
                )
                continue
            cells, crop, crop_source = plan_cells(
                group, assets, max_diffs=options.max_diffs
            )
            decision = group.crop_decision
            if decision is not None and decision.blocked:
                raise FaceBatchError(
                    f"{group.pack} g{group.group_index} 裁切被硬阻断："
                    + "; ".join(str(issue.get("detail")) for issue in decision.issues)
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
                "cropDecision": decision.as_dict() if decision is not None else None,
                "items": _manifest_items(group, cells),
                "singleSprite": False,
                **_manifest_trace_fields(group.pack, group.group_index, options.prompts_dir),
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
                    **_manifest_trace_fields(group.pack, group.group_index, options.prompts_dir),
                }
            )

    ref_band_meta: dict[str, Any] | None = None
    if (
        options.render
        and REF_BAND_PACK in options.packs
        and (options.force or not (options.out_dir / f"{REF_BAND_PACK}_g0_refband.png").is_file())
    ):
        source_entry = portraits.get(REF_BAND_SOURCE_PACK.lower())
        if source_entry is not None:
            ref_band_meta = render_reference_band(options, source_entry)

    compare_meta: dict[str, Any] | None = None
    if compare_groups and compare_assets is not None and options.render:
        compare_image, placements = render_group_compare(
            compare_groups, compare_assets
        )
        compare_path = options.out_dir / f"{COMPARE_PACK}_group_compare_4d.png"
        _atomic_write_bytes(compare_path, _encode_png(compare_image))
        compare_meta = {
            "image": compare_path.name,
            "width": compare_image.width,
            "height": compare_image.height,
            "dimensions": list(STATE_DIMENSIONS),
            "promptPath": prompt_path_for(COMPARE_PACK, 0, options.prompts_dir),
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
        "referenceBand": ref_band_meta,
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
    parser.add_argument("--prompts", default=str(DEFAULT_PROMPTS))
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
        prompts_dir=Path(args.prompts),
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

