"""从四张真表重建全量立绘布局真值表（Milestone M4b）。

输入（只读）：
- ``3_ui_and_specs/char_sprite_hubs.json``：1,814 个立绘包的面部坐标与 sprite 清单。
- ``4_visual_assets/characters/<pack>/T_*.png``：RGB 贴图与可选的 ``[alpha]`` 遮罩。

做法：
1. 按 hub 的 ``sprite`` 还原贴图名（``1$1`` → ``T_1_1.png``），排除 ``[alpha]`` 本体；
2. 用 ``alphaTex`` 或同名 ``[alpha]`` 遮罩在内存中合成 RGBA（``RGB.putalpha(L)``）；
3. 舞台几何优先取 PRTS ``character.json`` 的 ``pos/size``（720 单位）：
   ``width=size.x``、``height=size.y``、``left=pos.x-size.x/2``、
   ``top=720-pos.y-size.y/2``；缺 ``pos/size`` 时才用 bbox×K 兜底；
4. ``facePos/faceSize`` 是**基体贴图自身像素坐标**（左上原点、y 向下），1:1 写入，
   且只挂到每个 group 的基体（``groups[].base`` 的 basename）；表情贴片 face=null。

输出为确定性 JSON（键排序、紧凑分隔符、末尾换行、无时间戳、无绝对路径）。
缺图/无像素一律写入 missing 报告，绝不写 estimated 假值。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence

import argparse
import hashlib
import io
import json
import os
import shutil
import statistics
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageChops, ImageDraw, ImageFont

SCHEMA_VERSION = 2
ONLINE_CHECK_SCHEMA_VERSION = 1
ONLINE_MISSING_SCHEMA_VERSION = 1
ALPHA_THRESHOLD = 8
STAGE_HEIGHT = 720
STAGE_WIDTH = 1280
TARGET_BODY_MEDIAN = 680
TEXTURE_PREFIX = "T_"

GEOMETRY_POS_SIZE = "prts-pos-size"
GEOMETRY_BBOX_K = "bbox-k"
GEOMETRY_FACE_RECT = "face-rect"

PRTS_BASE = "https://torappu.prts.wiki"
PRTS_SOURCE = "prts-online"
CHARACTER_JSON_URL = f"{PRTS_BASE}/assets/avg/character.json"
VERSION_URL = f"{PRTS_BASE}/api/v1/version"
FILES_URL = f"{PRTS_BASE}/api/v1/files"
ONLINE_PORTRAIT_TEMPLATE = f"{PRTS_BASE}/assets/avg/characters/{{pack}}/{{name}}.png"
ONLINE_BASE_TEMPLATE = f"{PRTS_BASE}/assets/avg/characters/{{pack}}/"
MIN_REQUEST_INTERVAL = 0.5
REQUEST_TIMEOUT = 60
USER_AGENT = "ST-Ark-StoryPlayer/0.1 (portrait-layouts)"

DEFAULT_HUBS = "reference/game_assets/3_ui_and_specs/char_sprite_hubs.json"
DEFAULT_CHARACTERS = "reference/game_assets/4_visual_assets/characters"
DEFAULT_LAYOUT_OUT = "data/generated/portrait_layouts.json"
DEFAULT_MISSING_OUT = "data/checks/portrait_missing_report.json"
DEFAULT_ONLINE_CHECK_OUT = "data/checks/portrait_online_check.json"
DEFAULT_ONLINE_MISSING_OUT = "data/checks/portrait_online_missing.json"
DEFAULT_ONLINE_TMP_DIR = "reference/tagging_tasks/portrait_face/online_tmp"
DEFAULT_CACHE_DIR = "reference/prts_cache"
DEFAULT_QA_OUT = "reference/qa_snapshots/qa_portrait_layouts.png"
DEFAULT_QA_COMPOSITE_OUT = "reference/qa_snapshots/preview_face_composite.png"
DEFAULT_QA_CROPS_OUT = "reference/qa_snapshots/preview_face_crops.png"
DEFAULT_CHARACTER_CATALOG = "data/generated/character_catalog.json"

# 实测：线上 body PNG 为真实 RGBA（alpha 0..255），可直接复用本地 alpha>8 口径；
# 纯 RGB/无透明度通道时一律记 ``no-alpha`` 并保留 null，绝不以整图 bbox 伪造。
ONLINE_SCAN_CONCURRENCY = 4  # ≤4；限速仍由 _LIMITER 保证 ≤2 req/s
ONLINE_BBOX_SOURCE = "online-scanned"

# 实测样本：5 个本地包 + 3 个仅线上包；名字均为确定存在的包，避免抽样随数据漂移。
CHECK_LOCAL_PACKS: tuple[str, ...] = (
    "char_002_amiya_1",
    "avg_003_kalts_1",
    "avg_007_closre_1",
    "avg_1012_skadisp_1",
    "avg_1013_spchen_1",
)
CHECK_ONLINE_PACKS: tuple[str, ...] = (
    "avg_1029_Yato2_1",
    "avg_npc_750_1",
    "avg_4244_tocka_1",
)
# alpha 线上规则取证：两个已知带 [alpha] 遮罩的本地 sprite。
ALPHA_CHECK_SPRITES: tuple[tuple[str, str], ...] = (
    ("char_002_amiya_1", "char_002_amiya_3[alpha]"),
    ("char_002_amiya_1", "char_002_amiya_2[alpha]"),
    ("avg_007_closre_1", "1$[alpha]"),
)

Fetch = Callable[[str], bytes]
Probe = Callable[[str], tuple[int, str, int]]
ListDir = Callable[[str], list[str]]

# QA 抽样：覆盖主角、宽武器、矮体型、NPC、alpha 共享、异常命名等差异化情况。
# 标签只作缺目录时的兜底；正常显示名一律取 character_catalog.json 的 name。
QA_PACKS: tuple[tuple[str, str], ...] = (
    ("char_002_amiya_1", "Amiya lead"),
    ("char_010_chen_1", "Chen"),
    ("char_2014_nian_1", "Nian wide-weapon"),
    ("char_003_kalts_1", "Kaltsit"),
    ("avg_003_kalts_1", "Kaltsit avg pieces"),
    ("avg_007_closre_1", "Closure shared-alpha"),
    ("avg_123_fang_1", "Fang short"),
    ("avg_1013_spchen_1", "Holiday Chen single-alpha"),
    ("avg_1012_skadisp_1", "Skadi multi-body"),
    ("avg_npc_1800_1", "NPC five-groups"),
    ("avg_npc_1008_1", "NPC short"),
    ("char_259_jessica_1", "Jessica upper-case"),
    ("avg_4155_talr_1", "Talr odd-name"),
    ("avg_4217_makoto_1", "Makoto seven-groups"),
    ("avg_6d5_1", "6D5 wide-object"),
    ("char_219_meteo_1", "Meteor cross-pack"),
    ("avg_4000_jnight_1", "Jnight dup-entry"),
    ("avg_1050_chen3_1", "Chen3 alt-form"),
    ("avgnew_2014_nian_1", "Nian new-pack"),
    ("avg_1014_nearl2_1", "Nearl alias-rich"),
)


def sha256_digest(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def encode_online_name(name: str) -> str:
    """PRTS 静态文件名只转义 ``$``（``1$1`` → ``1%241``），其余字符保持原样。"""
    return name.replace("$", "%24")


def online_base(pack: str) -> str:
    return ONLINE_BASE_TEMPLATE.format(pack=pack)


def online_portrait_url(pack: str, name: str) -> str:
    return ONLINE_PORTRAIT_TEMPLATE.format(pack=pack, name=encode_online_name(name))


class _RateLimiter:
    """≤2 req/s：跨线程的两次真实网络请求之间至少间隔 ``MIN_REQUEST_INTERVAL`` 秒。"""

    def __init__(self, min_interval: float = MIN_REQUEST_INTERVAL) -> None:
        self._min_interval = min_interval
        self._last = 0.0
        self._lock = threading.Lock()

    def wait(self) -> None:
        # 持锁 sleep：让所有线程的准入时刻严格串行，避免并发把速率抬过 2 req/s。
        with self._lock:
            delay = self._min_interval - (time.monotonic() - self._last)
            if delay > 0:
                time.sleep(delay)
            self._last = time.monotonic()


_LIMITER = _RateLimiter()


def _default_fetch(url: str) -> bytes:
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"}
    )
    _LIMITER.wait()
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        return response.read()


def cached_fetch(
    url: str,
    cache_path: str | Path,
    *,
    refresh: bool = False,
    fetch: Fetch | None = None,
) -> bytes:
    """命中缓存直接读盘；否则抓取并落到 ``reference/prts_cache/``。"""
    path = Path(cache_path)
    if not refresh and path.is_file():
        return path.read_bytes()
    data = (fetch or _default_fetch)(url)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


def load_online_character(
    cache_dir: str | Path,
    *,
    refresh: bool = False,
    fetch: Fetch | None = None,
) -> Mapping[str, Any]:
    raw = cached_fetch(
        CHARACTER_JSON_URL,
        Path(cache_dir) / "avg_character.json",
        refresh=refresh,
        fetch=fetch,
    )
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, Mapping):
        raise SystemExit("character.json 必须是 JSON 对象")
    return payload


def latest_prts_version(versions: object) -> dict[str, Any] | None:
    """``/api/v1/version`` 顶层是数组；取 ``id`` 最大的最新版本摘要。"""
    if not isinstance(versions, list):
        return None
    candidates = [
        item
        for item in versions
        if isinstance(item, Mapping)
        and isinstance(item.get("id"), int)
        and not isinstance(item.get("id"), bool)
    ]
    if not candidates:
        return None
    latest = max(candidates, key=lambda item: item["id"])
    version: dict[str, Any] = {"latestId": int(latest["id"])}
    res_version = latest.get("resVersion")
    if isinstance(res_version, str) and res_version:
        version["resVersion"] = res_version
    return version


def load_prts_version(
    cache_dir: str | Path,
    *,
    refresh: bool = False,
    fetch: Fetch | None = None,
) -> dict[str, Any] | None:
    raw = cached_fetch(
        VERSION_URL,
        Path(cache_dir) / "version.json",
        refresh=refresh,
        fetch=fetch,
    )
    return latest_prts_version(json.loads(raw.decode("utf-8")))


def texture_candidates(sprite_id: str) -> list[str]:
    """``1$1`` → ``T_1_1.png``；``2$2.png`` → ``T_2_2.png.png``（原版命名即如此）。"""
    return [f"{TEXTURE_PREFIX}{sprite_id.replace('$', '_')}.png"]


def mask_candidates(sprite_id: str, alpha: str | None) -> list[str]:
    """遮罩候选：先 hub 的 ``alphaTex``，再同名 ``[alpha]``，最后按一级编号兜底。"""
    names: list[str] = []
    if alpha:
        names.append(f"{TEXTURE_PREFIX}{alpha.replace('$', '_')}.png")
    names.append(f"{TEXTURE_PREFIX}{sprite_id.replace('$', '_')}[alpha].png")
    if "$" in sprite_id:
        head = sprite_id.split("$", 1)[0]
        names.append(f"{TEXTURE_PREFIX}{head}_[alpha].png")
        if head != sprite_id:
            names.append(f"{TEXTURE_PREFIX}{head}[alpha].png")
    unique: list[str] = []
    for name in names:
        if name not in unique:
            unique.append(name)
    return unique


def index_directory(directory: Path) -> dict[str, str]:
    """大小写折叠后的文件名索引（``AVG_4081_WARMY_1`` 之类必须可解）。"""
    index: dict[str, str] = {}
    for entry in os.listdir(directory):
        index.setdefault(entry.lower(), entry)
    return index


def resolve(names: Iterable[str], index: Mapping[str, str]) -> str | None:
    for name in names:
        actual = index.get(name.lower())
        if actual is not None:
            return actual
    return None


def alpha_bbox(image: Image.Image) -> list[int] | None:
    binary = image.getchannel("A").point(lambda value: 255 if value > ALPHA_THRESHOLD else 0)
    box = binary.getbbox()
    return [int(box[0]), int(box[1]), int(box[2]), int(box[3])] if box else None


def compose_rgba(base_path: Path, mask_path: Path | None) -> tuple[Image.Image, bool]:
    """RGB 贴图叠 ``[alpha]`` 遮罩；返回合成图与「遮罩尺寸不一致已缩放」标记。"""
    image = Image.open(base_path).convert("RGBA")
    if mask_path is None:
        return image, False
    mask = Image.open(mask_path).convert("L")
    scaled = mask.size != image.size
    if scaled:
        mask = mask.resize(image.size, Image.LANCZOS)
    image.putalpha(mask)
    return image, scaled


def pack_stem(pack: str) -> str:
    head, sep, _tail = pack.rpartition("_")
    return head if sep else pack


def is_body_sprite(pack: str, texture: str, is_whole_body: bool) -> bool:
    """主体立绘判定：贴图名以包名主干开头，或 hub 显式标记整身。

    分层包的 ``T_<N>_<k>.png`` 只是面部/表情碎片，不能参与全局尺度中位数。
    """
    if is_whole_body:
        return True
    stem = texture[len(TEXTURE_PREFIX) :] if texture.startswith(TEXTURE_PREFIX) else texture
    if stem.lower().endswith(".png"):
        stem = stem[:-4]
    return stem.lower().startswith(pack_stem(pack).lower())


def hub_sprite_groups(hub: Mapping[str, Any]) -> list[tuple[Mapping[str, Any], list[Any]]]:
    """展开 ``groups[]`` → ``(group, sprites[])``；保持 hub 原始顺序。"""
    groups = hub.get("groups")
    if not isinstance(groups, list):
        return []
    result: list[tuple[Mapping[str, Any], list[Any]]] = []
    for group in groups:
        if not isinstance(group, Mapping):
            continue
        items = group.get("sprites")
        result.append((group, items if isinstance(items, list) else []))
    return result


def _finite(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


def face_rect(group: Mapping[str, Any]) -> list[float] | None:
    """``facePos/faceSize`` 是基体贴图自身像素坐标，1:1 返回 ``[x, y, x+w, y+h]``。

    原版 ``facePos`` 位于 1024 容器只是误读；实测基体贴图有 1024/1280/1400 等多种尺寸，
    face 坐标始终以基体自身左上角为原点，不做任何缩放。
    """
    size = group.get("faceSize")
    if not isinstance(size, Mapping):
        return None
    width = _finite(size.get("x"))
    height = _finite(size.get("y"))
    if width is None or height is None or width <= 0 or height <= 0:
        return None
    position = group.get("facePos")
    position = position if isinstance(position, Mapping) else {}
    x = _finite(position.get("x"))
    y = _finite(position.get("y"))
    x = 0.0 if x is None else x
    y = 0.0 if y is None else y
    if x < 0 or y < 0:
        return None
    return [round(x, 2), round(y, 2), round(x + width, 2), round(y + height, 2)]


def is_base_sprite_name(pack: str, name: object) -> bool:
    """基体 sprite 名（``groups[].base`` basename）：``avg_x_1$1`` / ``avg_x_1``。

    表情贴片名是纯数字（``1$1``、``12``）；基体名以包名开头（含少量 ``avg_npc_122_1``
    这类 hub 键去后缀的特例）。该判定与 ``character.json`` 的 ``groups[].base`` 实测一致。
    """
    head = str(name).split("$", 1)[0]
    if not head or head.isdigit():
        return False
    lowered = head.lower()
    pack_lower = pack.lower()
    return lowered.startswith(pack_lower) or pack_lower.startswith(lowered)


def group_base_name(pack: str, items: Sequence[Any]) -> str | None:
    for item in items:
        if not isinstance(item, Mapping):
            continue
        name = item.get("sprite")
        if is_base_sprite_name(pack, name):
            return str(name)
    return None


def measure_pack(
    pack: str,
    hub: Mapping[str, Any],
    directory: Path,
    *,
    report: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], int, int]:
    """测量一个包；返回 ``(已写完的 sprite, 原始测量记录, 有效数, 遮罩数)``。"""
    index = index_directory(directory)
    written: list[dict[str, Any]] = []
    measured: list[dict[str, Any]] = []
    masked = 0
    seen: set[tuple[Any, ...]] = set()

    for group_index, (group, items) in enumerate(hub_sprite_groups(hub)):
        base_name = group_base_name(pack, items)
        group_face = face_rect(group)
        for item in items:
            if not isinstance(item, Mapping):
                continue
            raw_name = item.get("sprite")
            if not isinstance(raw_name, (str, int)):
                continue
            name = str(raw_name)
            alpha_raw = item.get("alphaTex")
            alpha = alpha_raw if isinstance(alpha_raw, str) and alpha_raw else None
            alias_raw = item.get("alias")
            alias = alias_raw if isinstance(alias_raw, str) else ""
            whole = bool(item.get("isWholeBody"))

            if name == "0":
                report.append({"id": pack, "sprite": name, "reason": "placeholder_sprite", "tried": []})
                continue

            texture = resolve(texture_candidates(name), index)
            if texture is None:
                report.append(
                    {
                        "id": pack,
                        "sprite": name,
                        "reason": "missing_texture",
                        "tried": texture_candidates(name),
                    }
                )
                continue

            mask = resolve(mask_candidates(name, alpha), index)
            try:
                image, scaled = compose_rgba(directory / texture, directory / mask if mask else None)
            except OSError as error:  # 损坏 PNG
                report.append(
                    {
                        "id": pack,
                        "sprite": name,
                        "reason": "decode_error",
                        "tried": [texture] + ([mask] if mask else []),
                        "detail": str(error)[:120],
                    }
                )
                continue

            box = alpha_bbox(image)
            raw_width, raw_height = image.size
            if box is None:
                report.append(
                    {
                        "id": pack,
                        "sprite": name,
                        "reason": "no_visible_pixels",
                        "tried": [texture] + ([mask] if mask else []),
                    }
                )
                continue

            body = is_body_sprite(pack, texture, whole)
            if mask is not None:
                masked += 1
            is_base = name == base_name
            record = {
                "pack": pack,
                "name": name,
                "alpha": alpha,
                "alias": alias,
                "isWholeBody": whole,
                "isBody": body,
                "groupIndex": group_index,
                "isBase": is_base,
                "rawWidth": int(raw_width),
                "rawHeight": int(raw_height),
                "bbox": box,
                "texture": texture,
                "mask": mask,
                "scaledMask": scaled,
                # face 只属于组基体；贴片（含 1,2018 个表情碎片）一律 null。
                "face": group_face if is_base else None,
            }
            measured.append(record)

            key = (name, alpha, alias, whole, raw_width, raw_height, tuple(box))
            if key in seen:
                continue
            seen.add(key)
            written.append(record)

    return written, measured, len(written), masked


def compute_scale(body_heights: Sequence[int]) -> float:
    """``K = 680 / median(主体 bbox 高度)``，保留 6 位小数。"""
    if not body_heights:
        raise SystemExit("没有可用的主体立绘，无法计算 layoutScaleK")
    median = statistics.median(body_heights)
    if median <= 0:
        raise SystemExit("主体立绘中位高度为 0，无法计算 layoutScaleK")
    return round(TARGET_BODY_MEDIAN / float(median), 6)


def bbox_fields(raw_width: int, raw_height: int, box: Sequence[int]) -> dict[str, Any]:
    """bbox 仅作诊断：原图像素坐标与归一化坐标。"""
    x0, y0, x1, y1 = box
    return {
        "bbox": [int(value) for value in box],
        "bboxNorm": [
            round(x0 / raw_width, 6),
            round(y0 / raw_height, 6),
            round(x1 / raw_width, 6),
            round(y1 / raw_height, 6),
        ],
    }


def stage_geometry(
    raw_width: int, raw_height: int, box: Sequence[int], scale: float
) -> dict[str, Any]:
    """缺 ``pos/size`` 时的 bbox×K 兜底几何；本地与线上扫描共用同一口径。"""
    x0, y0, x1, y1 = box
    center_x = (x0 + x1) / 2
    return {
        **bbox_fields(raw_width, raw_height, box),
        "width": round(raw_width * scale, 2),
        "height": round(raw_height * scale, 2),
        "left": round(-center_x * scale, 2),
        "top": round(STAGE_HEIGHT - y1 * scale, 2),
    }


def pos_size_geometry(pos: Mapping[str, float], size: Mapping[str, float]) -> dict[str, float]:
    """PRTS ``pos/size``（720 单位）→ 舞台几何；``left`` 相对槽位中心。"""
    width = float(size["x"])
    height = float(size["y"])
    return {
        "width": round(width, 2),
        "height": round(height, 2),
        "left": round(float(pos["x"]) - width / 2, 2),
        "top": round(STAGE_HEIGHT - float(pos["y"]) - height / 2, 2),
    }


def mapped_face_geometry(
    pack_geometry: Mapping[str, float],
    base_raw: tuple[int, int],
    face: Sequence[float],
) -> dict[str, float]:
    """把基体像素 faceRect 映射到舞台；与 QA 绿框共用同一套线性变换。"""
    raw_width, raw_height = base_raw
    scale_x = float(pack_geometry["width"]) / raw_width
    scale_y = float(pack_geometry["height"]) / raw_height
    x0, y0, x1, y1 = face
    return {
        "left": round(float(pack_geometry["left"]) + x0 * scale_x, 2),
        "top": round(float(pack_geometry["top"]) + y0 * scale_y, 2),
        "width": round((x1 - x0) * scale_x, 2),
        "height": round((y1 - y0) * scale_y, 2),
    }


def face_stage_box(entry: Mapping[str, Any]) -> list[float] | None:
    """绿框公式：``left + faceX*(width/rawW)``、``top + faceY*(height/rawH)``。

    返回相对槽位中心的舞台坐标；QA 渲染时再统一加 ``STAGE_WIDTH / 2``。
    """
    face = entry.get("face")
    raw_width = entry.get("rawWidth")
    raw_height = entry.get("rawHeight")
    width = entry.get("width")
    height = entry.get("height")
    left = entry.get("left")
    top = entry.get("top")
    if (
        not isinstance(face, (list, tuple))
        or len(face) != 4
        or not all(isinstance(value, (int, float)) for value in (raw_width, raw_height, width, height, left, top))
        or not raw_width
        or not raw_height
    ):
        return None
    scale_x = float(width) / float(raw_width)
    scale_y = float(height) / float(raw_height)
    return [
        float(left) + float(face[0]) * scale_x,
        float(top) + float(face[1]) * scale_y,
        float(left) + float(face[2]) * scale_x,
        float(top) + float(face[3]) * scale_y,
    ]


def group_measurements(records: Sequence[Mapping[str, Any]]) -> dict[int, dict[str, Any]]:
    """每个 group 的基体名、基体原始尺寸与 faceRect（来自 hub 的 1:1 坐标）。"""
    info: dict[int, dict[str, Any]] = {}
    for record in records:
        group_index = record["groupIndex"]
        if record.get("isBase") and group_index not in info:
            info[group_index] = {
                "baseName": record["name"],
                "baseRaw": (record["rawWidth"], record["rawHeight"]),
                "face": record.get("face"),
            }
    for record in records:
        group_index = record["groupIndex"]
        if group_index not in info:
            info[group_index] = {
                "baseName": None,
                "baseRaw": (record["rawWidth"], record["rawHeight"]),
                "face": None,
            }
    return info


def pick_body_record(records: Sequence[Mapping[str, Any]]) -> Mapping[str, Any] | None:
    for record in records:
        if record.get("isBase"):
            return record
    for record in records:
        if record.get("isBody"):
            return record
    return records[0] if records else None


def sprite_geometry(
    record: Mapping[str, Any],
    scale: float,
    *,
    pack_geometry: Mapping[str, float] | None,
    pack_source: str,
    group: Mapping[str, Any],
) -> dict[str, Any]:
    raw_width = record["rawWidth"]
    raw_height = record["rawHeight"]
    entry: dict[str, Any] = {
        "name": record["name"],
        "alpha": record["alpha"],
        "alias": record["alias"],
        "isWholeBody": record["isWholeBody"],
        "isBody": record["isBody"],
        "groupIndex": record["groupIndex"],
        "rawWidth": raw_width,
        "rawHeight": raw_height,
        **bbox_fields(raw_width, raw_height, record["bbox"]),
        "face": record.get("face"),
    }
    base_raw = group.get("baseRaw")
    is_canvas = base_raw is not None and (raw_width, raw_height) == tuple(base_raw)
    if pack_geometry is not None and (record.get("isBase") or is_canvas):
        entry.update(
            {
                "width": pack_geometry["width"],
                "height": pack_geometry["height"],
                "left": pack_geometry["left"],
                "top": pack_geometry["top"],
                "geometrySource": pack_source,
            }
        )
    elif pack_geometry is not None and group.get("face") is not None and not record.get("isBase"):
        entry.update(
            mapped_face_geometry(pack_geometry, tuple(base_raw), group["face"])
        )
        entry["geometrySource"] = GEOMETRY_FACE_RECT
    else:
        entry.update(stage_geometry(raw_width, raw_height, record["bbox"], scale))
        entry["geometrySource"] = GEOMETRY_BBOX_K
    return entry


def _vector(value: object) -> dict[str, float] | None:
    if not isinstance(value, Mapping):
        return None
    x = _finite(value.get("x"))
    y = _finite(value.get("y"))
    if x is None or y is None:
        return None
    return {"x": x, "y": y}


def _face_rect_online(value: object) -> dict[str, int] | None:
    if not isinstance(value, Mapping):
        return None
    rect: dict[str, int] = {}
    for key in ("x", "y", "w", "h"):
        number = _finite(value.get(key))
        if number is None:
            return None
        rect[key] = int(number)
    return rect


def _online_sprites(array: Sequence[Mapping[str, Any]]) -> list[dict[str, str]]:
    sprites: list[dict[str, str]] = []
    for item in array:
        name = item.get("name")
        if not isinstance(name, str) or not name:
            continue
        alias = item.get("alias")
        sprites.append(
            {
                "name": name,
                "alias": alias if isinstance(alias, str) else "",
                "onlineName": encode_online_name(name),
                "availability": "online-only",
            }
        )
    return sprites


def _online_groups(
    groups: object, array: Sequence[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    """真实 ``groups`` 保留 mode/base/faceRect，并把 ``array`` 按 group 归并为仅 name/alias。"""
    output: list[dict[str, Any]] = []
    raw_groups = groups if isinstance(groups, list) else []
    for index, group in enumerate(raw_groups):
        if not isinstance(group, Mapping):
            continue
        sprites = [
            {"name": str(item.get("name")), "alias": str(item.get("alias") or "")}
            for item in array
            if _finite(item.get("group")) == float(index)
            and isinstance(item.get("name"), str)
            and item.get("name")
        ]
        entry: dict[str, Any] = {"sprites": sprites}
        mode = group.get("mode")
        if isinstance(mode, str) and mode:
            entry["mode"] = mode
        base = group.get("base")
        if isinstance(base, str) and base:
            entry["base"] = base
        face = _face_rect_online(group.get("faceRect"))
        if face is not None:
            entry["faceRect"] = face
        output.append(entry)
    # ``group == -1`` 的整图条目没有 overlay 组，按自身的 image 路径单列，避免丢 sprite。
    for item in array:
        if _finite(item.get("group")) != -1.0:
            continue
        name = item.get("name")
        image = item.get("image")
        if not isinstance(name, str) or not name:
            continue
        sprite: dict[str, str] = {"name": name, "alias": str(item.get("alias") or "")}
        entry = {"sprites": [sprite]}
        if isinstance(image, str) and image:
            entry["base"] = image
        output.append(entry)
    return output


def _sync_online_face_rects(
    entry: dict[str, Any],
    online_payload: Mapping[str, Any],
) -> int:
    """用 PRTS ``character.json`` 的 ``groups[].faceRect`` 校准已漂移的本地脸区坐标。

    线上运行时拉取的是 PRTS 现行贴图；若官方热修过某立绘包的贴片裁切区或基体分辨率
    （如 ``avg_npc_2156_1``、``avg_497_ctable_1``、``avg_npc_1938_1``），沿用旧解包
    ``char_sprite_hubs.json`` 的 ``face`` 会导致脸部贴片错位/压扁。
    当 ``faceRect`` 漂移 > 1px 时以 PRTS 为准，并清除过期的本地 ``rawWidth/rawHeight``
    （让运行时自动采用实载基体 ``naturalWidth/naturalHeight``）。
    """
    raw_groups = online_payload.get("groups")
    sprites = entry.get("sprites")
    if not isinstance(raw_groups, list) or not isinstance(sprites, list):
        return 0
    synced = 0
    for group_index, group in enumerate(raw_groups):
        if not isinstance(group, Mapping) or group.get("mode") != "face_overlay":
            continue
        online_face = _face_rect_online(group.get("faceRect"))
        if online_face is None:
            continue
        prts_rect = [
            online_face["x"],
            online_face["y"],
            online_face["x"] + online_face["w"],
            online_face["y"] + online_face["h"],
        ]
        body = next(
            (
                sprite
                for sprite in sprites
                if isinstance(sprite, dict)
                and sprite.get("isBody") is True
                and sprite.get("groupIndex") == group_index
            ),
            None,
        )
        if body is None:
            continue
        local_face = body.get("face")
        if isinstance(local_face, list) and len(local_face) == 4:
            max_delta = max(abs(float(p) - float(l)) for p, l in zip(prts_rect, local_face))
            if max_delta <= 1.0:
                continue
        body["face"] = prts_rect
        body.pop("rawWidth", None)
        body.pop("rawHeight", None)
        synced += 1
    return synced


def apply_online(
    portraits: dict[str, Any],
    character: Mapping[str, Any],
    *,
    local_packs: Iterable[str] | None = None,
) -> dict[str, int]:
    """在本地布局上补在线寻址信息，同步漂移的 PRTS ``faceRect``，并追加仅线上包（不下载图片）。"""
    online_by_lower = {
        pack.lower(): payload
        for pack, payload in character.items()
        if isinstance(pack, str) and isinstance(payload, Mapping)
    }
    for pack, entry in portraits.items():
        if not isinstance(entry, dict):
            continue
        entry["onlineBase"] = online_base(pack)
        sprites = entry.get("sprites")
        if not isinstance(sprites, list):
            continue
        for sprite in sprites:
            if not isinstance(sprite, dict):
                continue
            name = sprite.get("name")
            if isinstance(name, str) and name:
                sprite["onlineName"] = encode_online_name(name)
            sprite["availability"] = "local+online"
        online_payload = online_by_lower.get(pack.lower())
        if online_payload is not None:
            _sync_online_face_rects(entry, online_payload)

    # 归属判断用完整 hub 键集（含本地缺图的包），确保「仅线上新增」严格等于 58 个差集。
    local_lower = {pack.lower() for pack in (local_packs if local_packs is not None else portraits)}
    added = 0
    for pack, payload in character.items():
        if not isinstance(pack, str) or not isinstance(payload, Mapping):
            continue
        if pack.lower() in local_lower:
            continue
        array = [item for item in payload.get("array") or [] if isinstance(item, Mapping)]
        sprites = _online_sprites(array)
        if not sprites:
            continue
        pos = _vector(payload.get("pos")) or {"x": 0.0, "y": 0.0}
        size = _vector(payload.get("size")) or {"x": 0.0, "y": 0.0}
        geometry = pos_size_geometry(pos, size)
        portraits[pack] = {
            "id": pack,
            "pos": pos,
            "size": size,
            "groups": _online_groups(payload.get("groups"), array),
            "sprites": sprites,
            "source": PRTS_SOURCE,
            "availability": "online-only",
            "onlineBase": online_base(pack),
            # 58 个仅线上包不下载图片：几何直接取 PRTS pos/size，bbox 保持未扫描。
            "width": geometry["width"],
            "height": geometry["height"],
            "left": geometry["left"],
            "top": geometry["top"],
            "geometrySource": GEOMETRY_POS_SIZE,
            "bbox": None,
            "bboxSource": "online-unscanned",
        }
        added += 1
    return {
        "characterJsonKeys": len(character),
        "onlineOnlyPacks": added,
    }


def image_has_alpha(image: Image.Image) -> bool:
    """判断 PNG 是否自带透明度通道；RGB/无透明色的 P 图一律视为无 alpha。"""
    if image.mode in {"RGBA", "LA", "PA"}:
        return True
    return "transparency" in image.info


def measure_png(data: bytes) -> tuple[dict[str, Any] | None, str | None, str | None]:
    """从内存 PNG 求 ``rawWidth/rawHeight/bbox``；失败返回 ``(None, reason, detail)``。"""
    try:
        image = Image.open(io.BytesIO(data))
        image.load()
    except OSError as error:
        return None, "decode_error", str(error)[:120]
    raw_width, raw_height = image.size
    if not image_has_alpha(image):
        return None, "no-alpha", None
    box = alpha_bbox(image.convert("RGBA"))
    if box is None:
        return None, "no_visible_pixels", None
    return {
        "rawWidth": int(raw_width),
        "rawHeight": int(raw_height),
        "bbox": box,
    }, None, None


def online_image_url(pack: str, online_name: str) -> str:
    """``onlineName`` 已是转义后的名字（``1%241``），这里不再二次转义。"""
    return f"{online_base(pack)}{online_name}.png"


def _measurement_stage(
    stage: str,
    *,
    status: int,
    measure: Mapping[str, Any] | None,
    reason: str | None,
    detail: str | None,
) -> dict[str, Any]:
    record: dict[str, Any] = {"status": int(status), "stage": stage}
    if measure is not None:
        record["measure"] = dict(measure)
    else:
        record["reason"] = reason or "unknown"
    if detail:
        record["detail"] = detail
    return record


def _download_measure(
    url: str,
    *,
    fetch: Fetch,
    tmp_dir: Path | None,
    relative: str,
) -> dict[str, Any]:
    """抓取单个 PNG；落临时目录（可选）后解码测 bbox。网络失败绝不抛穿整轮扫描。"""
    try:
        data = fetch(url)
    except urllib.error.HTTPError as error:
        reason = "not_found" if error.code == 404 else "http_error"
        return _measurement_stage(
            "http", status=int(error.code), measure=None, reason=reason, detail=None
        )
    except (urllib.error.URLError, OSError) as error:
        return _measurement_stage(
            "network", status=0, measure=None, reason="fetch_error", detail=str(error)[:120]
        )
    if tmp_dir is not None:
        target = tmp_dir / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    measure, reason, detail = measure_png(data)
    return _measurement_stage(
        "decode", status=200, measure=measure, reason=reason, detail=detail
    )


def _fetch_many(
    targets: Mapping[str, str],
    *,
    fetch: Fetch,
    tmp_dir: Path | None,
) -> dict[str, dict[str, Any]]:
    """并发抓取 ``url → relative``；限速器负责 ≤2 req/s，线程数 ≤4。"""

    def worker(item: tuple[str, str]) -> tuple[str, dict[str, Any]]:
        url, relative = item
        return url, _download_measure(
            url, fetch=fetch, tmp_dir=tmp_dir, relative=relative
        )

    results: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=ONLINE_SCAN_CONCURRENCY) as pool:
        for url, result in pool.map(worker, list(targets.items())):
            results[url] = result
    return results


def scan_online_portraits(
    portraits: dict[str, Any],
    *,
    scale: float,
    fetch: Fetch,
    tmp_dir: str | Path | None = None,
) -> dict[str, Any]:
    """扫描全部 ``online-only`` 包的 sprite 与 group base，补几何并产出 missing 统计。

    - 每个 ``sprites[]`` 都按 ``onlineName`` 下载并补 sprite 级几何；
    - 每个 ``groups[].base`` 是真正的身体图，用首个成功测量的 group 作为包级几何；
    - 无 alpha 通道记 ``no-alpha``，404/损坏/网络失败分别记录，几何字段保持 null。
    """
    root = Path(tmp_dir) if tmp_dir is not None else None
    missing: list[dict[str, Any]] = []
    counts = {
        "onlinePacks": 0,
        "packsScanned": 0,
        "packsNoAlpha": 0,
        "spriteTotal": 0,
        "spritesScanned": 0,
        "spritesNoAlpha": 0,
        "imagesRequested": 0,
        "imagesOk": 0,
        "notFound404": 0,
        "corrupted": 0,
        "noAlpha": 0,
        "fetchErrors": 0,
    }

    def record_failure(
        pack: str, sprite: str, kind: str, url: str, result: Mapping[str, Any]
    ) -> None:
        entry: dict[str, Any] = {
            "id": pack,
            "sprite": sprite,
            "kind": kind,
            "url": url,
            "reason": result.get("reason", "unknown"),
            "status": int(result.get("status", 0)),
        }
        if result.get("detail"):
            entry["detail"] = result["detail"]
        missing.append(entry)

    online_packs = sorted(
        pack
        for pack, entry in portraits.items()
        if isinstance(entry, Mapping) and entry.get("availability") == "online-only"
    )

    # 先按固定顺序收集全部唯一 URL，再并发抓取；应用阶段仍按原顺序遍历，输出可复现。
    targets: dict[str, str] = {}

    def add_target(pack: str, online_name: str) -> str:
        url = online_image_url(pack, online_name)
        targets.setdefault(url, f"{pack}/{online_name}.png")
        return url

    for pack in online_packs:
        entry = portraits[pack]
        sprites = entry.get("sprites")
        if isinstance(sprites, list):
            for sprite in sprites:
                if not isinstance(sprite, Mapping):
                    continue
                name = sprite.get("name")
                online_name = sprite.get("onlineName")
                if not isinstance(name, str) or not name:
                    continue
                if not isinstance(online_name, str) or not online_name:
                    online_name = encode_online_name(name)
                add_target(pack, online_name)
        groups = entry.get("groups")
        if isinstance(groups, list):
            for group in groups:
                if not isinstance(group, Mapping):
                    continue
                base = group.get("base")
                if not isinstance(base, str) or not base:
                    continue
                name = base.rstrip("/").rsplit("/", 1)[-1]
                if name:
                    add_target(pack, encode_online_name(name))

    fetched = _fetch_many(targets, fetch=fetch, tmp_dir=root)

    for pack in online_packs:
        entry = portraits[pack]
        counts["onlinePacks"] += 1
        sprites = entry.get("sprites")
        if isinstance(sprites, list):
            for sprite in sprites:
                if not isinstance(sprite, dict):
                    continue
                name = sprite.get("name")
                online_name = sprite.get("onlineName")
                if not isinstance(name, str) or not name:
                    continue
                if not isinstance(online_name, str) or not online_name:
                    online_name = encode_online_name(name)
                counts["spriteTotal"] += 1
                url = online_image_url(pack, online_name)
                result = fetched[url]
                measure = result.get("measure")
                if measure is not None:
                    sprite.update(
                        {
                            "rawWidth": measure["rawWidth"],
                            "rawHeight": measure["rawHeight"],
                            **stage_geometry(
                                measure["rawWidth"],
                                measure["rawHeight"],
                                measure["bbox"],
                                scale,
                            ),
                        }
                    )
                    counts["spritesScanned"] += 1
                else:
                    if result.get("reason") == "no-alpha":
                        counts["spritesNoAlpha"] += 1
                    record_failure(pack, name, "sprite", url, result)

        body_measure: Mapping[str, Any] | None = None
        body_no_alpha = False
        groups = entry.get("groups")
        if isinstance(groups, list):
            for group in groups:
                if not isinstance(group, Mapping):
                    continue
                base = group.get("base")
                if not isinstance(base, str) or not base:
                    continue
                name = base.rstrip("/").rsplit("/", 1)[-1]
                if not name:
                    continue
                url = online_image_url(pack, encode_online_name(name))
                result = fetched[url]
                measure = result.get("measure")
                if measure is not None:
                    if body_measure is None:
                        body_measure = measure
                    continue
                if result.get("reason") == "no-alpha":
                    body_no_alpha = True
                record_failure(pack, name, "body", url, result)
        if body_measure is not None:
            # 包级 width/height/left/top 始终来自 PRTS pos/size；扫描结果只补诊断 bbox。
            entry.update(
                {
                    "rawWidth": body_measure["rawWidth"],
                    "rawHeight": body_measure["rawHeight"],
                    **bbox_fields(
                        body_measure["rawWidth"],
                        body_measure["rawHeight"],
                        body_measure["bbox"],
                    ),
                    "bboxSource": ONLINE_BBOX_SOURCE,
                }
            )
            counts["packsScanned"] += 1
        elif body_no_alpha:
            counts["packsNoAlpha"] += 1

    for result in fetched.values():
        counts["imagesRequested"] += 1
        reason = result.get("reason")
        if result.get("measure") is not None:
            counts["imagesOk"] += 1
        elif reason == "no-alpha":
            counts["noAlpha"] += 1
        elif reason in {"decode_error", "no_visible_pixels"}:
            counts["corrupted"] += 1
        elif reason == "not_found":
            counts["notFound404"] += 1
        else:
            counts["fetchErrors"] += 1

    return {
        "counts": counts,
        "missing": sorted(
            missing, key=lambda item: (item["id"], item["kind"], item["sprite"], item["url"])
        ),
    }


def write_online_missing(payload: Mapping[str, Any], out: str | Path) -> int:
    data = serialize(payload, indent=2)
    target = Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return len(data)


def cleanup_online_tmp(tmp_dir: str | Path | None) -> None:
    if tmp_dir is None:
        return
    shutil.rmtree(Path(tmp_dir), ignore_errors=True)


def character_pos_size(
    character: Mapping[str, Any],
) -> dict[str, dict[str, dict[str, float]]]:
    """``character.json`` → 小写包名 → ``{pos, size}``；尺寸非正一律视为缺失。"""
    lookup: dict[str, dict[str, dict[str, float]]] = {}
    for pack, payload in character.items():
        if not isinstance(pack, str) or not isinstance(payload, Mapping):
            continue
        pos = _vector(payload.get("pos"))
        size = _vector(payload.get("size"))
        if pos is None or size is None or size["x"] <= 0 or size["y"] <= 0:
            continue
        lookup[pack.lower()] = {"pos": pos, "size": size}
    return lookup


def build_table(
    hubs: Mapping[str, Any],
    characters_dir: Path,
    *,
    hubs_sha256: str,
    online_character: Mapping[str, Any] | None = None,
    prts_version: Mapping[str, Any] | None = None,
    online_scan: bool = False,
    online_fetch: Fetch | None = None,
    online_tmp_dir: str | Path | None = None,
) -> dict[str, Any]:
    """构建布局表与 missing 报告（纯函数式：不写盘）。"""
    directories = sorted(
        entry for entry in os.listdir(characters_dir) if (characters_dir / entry).is_dir()
    )
    by_lower = {entry.lower(): entry for entry in directories}

    report: list[dict[str, Any]] = []
    measured_all: list[dict[str, Any]] = []
    portraits: dict[str, Any] = {}
    written_total = 0
    masked_total = 0
    valid_packs = 0

    for pack in sorted(hubs):
        hub = hubs[pack]
        if not isinstance(hub, Mapping):
            continue
        actual = by_lower.get(pack.lower())
        if actual is None:
            for _group, items in hub_sprite_groups(hub):
                for item in items:
                    if not isinstance(item, Mapping):
                        continue
                    raw_name = item.get("sprite")
                    if not isinstance(raw_name, (str, int)):
                        continue
                    report.append(
                        {
                            "id": pack,
                            "sprite": str(raw_name),
                            "reason": "missing_directory",
                            "tried": [],
                        }
                    )
            continue

        written, measured, count, masked = measure_pack(
            pack, hub, characters_dir / actual, report=report
        )
        masked_total += masked
        measured_all.extend(measured)
        if count:
            valid_packs += 1
            written_total += count
            portraits[pack] = {"sprites": written}

    body_heights = [record["bbox"][3] - record["bbox"][1] for record in measured_all if record["isBody"]]
    scale = compute_scale(body_heights)

    pos_size_lookup = character_pos_size(online_character or {})
    for pack, entry in portraits.items():
        records = entry["sprites"]
        groups = group_measurements(records)
        body_record = pick_body_record(records)
        pos_size = pos_size_lookup.get(pack.lower())
        pack_geometry: dict[str, float] | None
        pack_source = GEOMETRY_BBOX_K
        if pos_size is not None:
            pack_geometry = pos_size_geometry(pos_size["pos"], pos_size["size"])
            entry["pos"] = pos_size["pos"]
            entry["size"] = pos_size["size"]
            pack_source = GEOMETRY_POS_SIZE
            entry["geometrySource"] = GEOMETRY_POS_SIZE
        elif body_record is not None:
            fallback = stage_geometry(
                body_record["rawWidth"],
                body_record["rawHeight"],
                body_record["bbox"],
                scale,
            )
            pack_geometry = {key: fallback[key] for key in ("width", "height", "left", "top")}
            entry["geometrySource"] = GEOMETRY_BBOX_K
        else:
            pack_geometry = None

        entry["sprites"] = [
            sprite_geometry(
                record,
                scale,
                pack_geometry=pack_geometry,
                pack_source=pack_source,
                group=groups[record["groupIndex"]],
            )
            for record in records
        ]
        if body_record is not None:
            entry["bodySprite"] = body_record["name"]
        if pack_geometry is not None:
            entry["width"] = pack_geometry["width"]
            entry["height"] = pack_geometry["height"]
            entry["left"] = pack_geometry["left"]
            entry["top"] = pack_geometry["top"]

    source = {"hubsSha256": hubs_sha256, "charactersDirCount": len(directories)}
    layout: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "sourceVersion": source,
        "layoutScaleK": scale,
        "portraits": portraits,
    }
    if online_character is not None:
        online_counts = apply_online(portraits, online_character, local_packs=hubs.keys())
        online_source: dict[str, Any] = {"characterJsonKeys": online_counts["characterJsonKeys"]}
        if prts_version:
            if isinstance(prts_version.get("latestId"), int):
                online_source["latestId"] = prts_version["latestId"]
            if isinstance(prts_version.get("resVersion"), str) and prts_version["resVersion"]:
                online_source["resVersion"] = prts_version["resVersion"]
        online_source["onlineOnlyPacks"] = online_counts["onlineOnlyPacks"]
        source["online"] = online_source
        layout["onlineRules"] = {
            "portraitTemplate": ONLINE_PORTRAIT_TEMPLATE,
            "alphaTemplate": None,
            "source": CHARACTER_JSON_URL,
        }

    online_missing: dict[str, Any] | None = None
    if online_character is not None and online_scan:
        scan = scan_online_portraits(
            portraits,
            scale=scale,
            fetch=online_fetch or _default_fetch,
            tmp_dir=online_tmp_dir,
        )
        online_missing = {
            "schemaVersion": ONLINE_MISSING_SCHEMA_VERSION,
            "source": ONLINE_PORTRAIT_TEMPLATE,
            "alphaThreshold": ALPHA_THRESHOLD,
            "concurrency": ONLINE_SCAN_CONCURRENCY,
            "counts": scan["counts"],
            "missing": scan["missing"],
        }
        source["online"]["onlineScannedPacks"] = scan["counts"]["packsScanned"]
        source["online"]["onlineScannedSprites"] = scan["counts"]["spritesScanned"]

    missing = {
        "schemaVersion": SCHEMA_VERSION,
        "sourceVersion": source,
        "counts": {
            "hubKeys": len(hubs),
            "characterDirs": len(directories),
            "packsWithValidSprite": valid_packs,
            "missingPacks": len(hubs) - valid_packs,
            "sprites": sum(
                len(items)
                for hub_entry in hubs.values()
                if isinstance(hub_entry, Mapping)
                for _group, items in hub_sprite_groups(hub_entry)
            ),
            "validSprites": sum(1 for _ in measured_all),
            "writtenSprites": written_total,
            "missingSprites": len(report),
            "maskedSprites": masked_total,
        },
        "missing": sorted(
            report, key=lambda item: (item["id"], item["sprite"], item["reason"])
        ),
    }
    return {
        "layout": layout,
        "missing": missing,
        "records": measured_all,
        "scale": scale,
        "onlineMissing": online_missing,
    }


def serialize(payload: Mapping[str, Any], *, indent: int = 2) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=indent)
    return (text + "\n").encode("utf-8")


def _default_probe(url: str) -> tuple[int, str, int]:
    headers = {"User-Agent": USER_AGENT, "Accept": "image/png,*/*"}
    try:
        request = urllib.request.Request(url, method="HEAD", headers=headers)
        _LIMITER.wait()
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
            content_type = response.headers.get("Content-Type", "")
            length = response.headers.get("Content-Length")
            if length is not None and length.isdigit():
                return int(response.status), content_type, int(length)
            return int(response.status), content_type, len(response.read())
    except urllib.error.HTTPError as error:
        if error.code not in {405, 501}:
            return int(error.code), "", 0
    except urllib.error.URLError:
        pass

    request = urllib.request.Request(url, headers=headers)
    _LIMITER.wait()
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
            body = response.read()
            return (
                int(response.status),
                response.headers.get("Content-Type", ""),
                len(body),
            )
    except urllib.error.HTTPError as error:
        return int(error.code), "", 0


def _default_list_dir(pack: str) -> list[str]:
    data = _default_fetch(f"{FILES_URL}?path=avg/characters/{pack}&limit=200")
    payload = json.loads(data.decode("utf-8"))
    results = payload.get("results") if isinstance(payload, Mapping) else None
    if not isinstance(results, list):
        return []
    return [
        str(item["name"])
        for item in results
        if isinstance(item, Mapping) and isinstance(item.get("name"), str) and not item.get("is_dir")
    ]


def _probe_record(url: str, probe: Probe) -> dict[str, Any]:
    status, content_type, size = probe(url)
    return {
        "url": url,
        "status": int(status),
        "type": content_type,
        "bytes": int(size),
    }


def _ok(record: Mapping[str, Any]) -> bool:
    return record["status"] == 200 and str(record["type"]).split(";", 1)[0].strip().lower() == "image/png"


def select_check_packs(
    portraits: Mapping[str, Any],
    preferred: Sequence[str],
    count: int,
) -> list[str]:
    """优先使用固定样本包；缺失时按名字排序补齐，保证 5/3 数量。"""
    picked = [pack for pack in preferred if pack in portraits]
    if len(picked) < count:
        for pack in sorted(portraits):
            if pack not in picked:
                picked.append(pack)
            if len(picked) >= count:
                break
    return picked[:count]


def select_check_sprite(entry: Mapping[str, Any]) -> str | None:
    sprites = entry.get("sprites")
    if not isinstance(sprites, list):
        return None
    fallback: str | None = None
    for sprite in sprites:
        if not isinstance(sprite, Mapping):
            continue
        name = sprite.get("name")
        if not isinstance(name, str) or not name:
            continue
        if fallback is None:
            fallback = name
        if sprite.get("isBody") is True:
            return name
    return fallback


def build_online_check(
    portraits: Mapping[str, Any],
    *,
    probe: Probe | None = None,
    list_dir: ListDir | None = None,
    local_packs: Sequence[str] = CHECK_LOCAL_PACKS,
    online_packs: Sequence[str] = CHECK_ONLINE_PACKS,
    alpha_sprites: Sequence[tuple[str, str]] = ALPHA_CHECK_SPRITES,
) -> dict[str, Any]:
    """实测 5 本地 + 3 仅线上立绘 URL，并取证 alpha 规则；失败即抛错，不写假值。"""
    probe = probe or _default_probe
    list_dir = list_dir or _default_list_dir

    checks: list[dict[str, Any]] = []
    failures: list[str] = []
    for kind, preferred, count in (
        ("local", local_packs, len(local_packs)),
        ("online-only", online_packs, len(online_packs)),
    ):
        for pack in select_check_packs(portraits, preferred, count):
            entry = portraits.get(pack)
            sprite = select_check_sprite(entry) if isinstance(entry, Mapping) else None
            if sprite is None:
                failures.append(f"{pack}: 无 sprite")
                continue
            record = _probe_record(online_portrait_url(pack, sprite), probe)
            record.update({"kind": kind, "pack": pack, "sprite": sprite})
            checks.append(record)
            if not _ok(record):
                failures.append(
                    f"{pack}: status={record['status']} type={record['type']!r}"
                )

    alpha_probes: list[dict[str, Any]] = []
    alpha_found = False
    for pack, alpha in alpha_sprites:
        raw = online_portrait_url(pack, alpha)
        encoded = raw.replace("[", "%5B").replace("]", "%5D")
        urls = [_probe_record(raw, probe)]
        if encoded != raw:
            urls.append(_probe_record(encoded, probe))
        found = any(_ok(record) for record in urls)
        alpha_found = alpha_found or found
        alpha_probes.append(
            {"pack": pack, "alpha": alpha, "found": found, "urls": urls}
        )

    listings: list[dict[str, Any]] = []
    for pack in dict.fromkeys(pack for pack, _alpha in alpha_sprites):
        try:
            names = list_dir(pack)
        except (urllib.error.URLError, OSError, ValueError):
            listings.append({"pack": pack, "listed": False, "alphaFiles": []})
            continue
        listings.append(
            {
                "pack": pack,
                "listed": True,
                "alphaFiles": sorted(name for name in names if "alpha" in name.lower()),
            }
        )

    if failures:
        raise ValueError("在线立绘实测失败：" + "; ".join(failures))

    return {
        "schemaVersion": ONLINE_CHECK_SCHEMA_VERSION,
        "source": CHARACTER_JSON_URL,
        "portraitTemplate": ONLINE_PORTRAIT_TEMPLATE,
        "alphaTemplate": ONLINE_PORTRAIT_TEMPLATE if alpha_found else None,
        "alphaOnline": ONLINE_PORTRAIT_TEMPLATE if alpha_found else None,
        "checks": checks,
        "alpha": {"probes": alpha_probes, "listings": listings},
    }


def write_online_check(
    *,
    portraits: Mapping[str, Any],
    out: str | Path,
    probe: Probe | None = None,
    list_dir: ListDir | None = None,
) -> tuple[dict[str, Any], int]:
    payload = build_online_check(portraits, probe=probe, list_dir=list_dir)
    data = serialize(payload, indent=2)
    out_path = Path(out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(data)
    return payload, len(data)


def generate(
    hubs_path: str | Path,
    characters_dir: str | Path,
    out_path: str | Path,
    missing_path: str | Path,
    *,
    online_character: Mapping[str, Any] | None = None,
    prts_version: Mapping[str, Any] | None = None,
    online_scan: bool = False,
    online_fetch: Fetch | None = None,
    online_tmp_dir: str | Path | None = None,
    online_missing_path: str | Path | None = None,
) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
    hubs_bytes = Path(hubs_path).read_bytes()
    hubs = json.loads(hubs_bytes.decode("utf-8"))
    if not isinstance(hubs, Mapping):
        raise SystemExit("hubs 必须是 JSON 对象")

    table = build_table(
        hubs,
        Path(characters_dir),
        hubs_sha256=sha256_digest(hubs_bytes),
        online_character=online_character,
        prts_version=prts_version,
        online_scan=online_scan,
        online_fetch=online_fetch,
        online_tmp_dir=online_tmp_dir,
    )
    data = serialize(table["layout"], indent=2)

    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)

    missing_out = Path(missing_path)
    missing_out.parent.mkdir(parents=True, exist_ok=True)
    missing_out.write_bytes(serialize(table["missing"], indent=2))

    if table["onlineMissing"] is not None and online_missing_path is not None:
        write_online_missing(table["onlineMissing"], online_missing_path)
    return table["layout"], table["missing"], table["records"]


_CJK_FONT_NAMES = (
    "msyh.ttc",
    "msyhbd.ttc",
    "simhei.ttf",
    "simsun.ttc",
    "NotoSansCJK-Regular.ttc",
    "NotoSansCJKsc-Regular.otf",
)


def _font(size: int) -> ImageFont.ImageFont:
    """优先系统 CJK 字体（否则中文标签会变成方块），失败再退回 Pillow 默认字体。"""
    fonts_dir = os.environ.get("WINDIR") or os.environ.get("SystemRoot")
    if fonts_dir:
        root = Path(fonts_dir) / "Fonts"
        for name in _CJK_FONT_NAMES:
            candidate = root / name
            try:
                if candidate.is_file():
                    return ImageFont.truetype(str(candidate), size)
            except OSError:
                continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow < 10.1
        return ImageFont.load_default()


def _record_lookup(
    records: Sequence[Mapping[str, Any]],
) -> tuple[dict[tuple[str, str], Mapping[str, Any]], dict[str, Mapping[str, Any]]]:
    by_name: dict[tuple[str, str], Mapping[str, Any]] = {}
    by_pack: dict[str, Mapping[str, Any]] = {}
    for record in records:
        pack = str(record.get("pack", "")).lower()
        if not pack:
            continue
        name = record.get("name")
        if isinstance(name, str):
            by_name[(pack, name)] = record
        by_pack.setdefault(pack, record)
    return by_name, by_pack


def _portrait_lookup(layout: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    portraits = layout.get("portraits")
    if not isinstance(portraits, Mapping):
        return {}
    return {
        str(pack).lower(): entry
        for pack, entry in portraits.items()
        if isinstance(entry, Mapping)
    }


def _sprite_for_name(
    entry: Mapping[str, Any], name: object
) -> Mapping[str, Any] | None:
    sprites = entry.get("sprites")
    if not isinstance(sprites, list):
        return None
    for sprite in sprites:
        if isinstance(sprite, Mapping) and sprite.get("name") == name:
            return sprite
    return None


def _select_body(
    entry: Mapping[str, Any],
    by_name: Mapping[tuple[str, str], Mapping[str, Any]],
    by_pack: Mapping[str, Mapping[str, Any]],
    pack: str,
) -> tuple[Mapping[str, Any] | None, Mapping[str, Any] | None]:
    body_name = entry.get("bodySprite")
    body = _sprite_for_name(entry, body_name)
    if body is None:
        sprites = entry.get("sprites")
        if isinstance(sprites, list):
            for sprite in sprites:
                if isinstance(sprite, Mapping) and sprite.get("face"):
                    body = sprite
                    break
            if body is None and sprites and isinstance(sprites[0], Mapping):
                body = sprites[0]
    if body is None:
        return None, by_pack.get(pack.lower())
    record = by_name.get((pack.lower(), body.get("name")))
    if record is None:
        record = by_pack.get(pack.lower())
    return body, record


def _compose_record(record: Mapping[str, Any] | None) -> Image.Image | None:
    if record is None:
        return None
    base_path = record.get("base_path")
    if not isinstance(base_path, str) or not base_path:
        return None
    mask_path = record.get("mask_path")
    mask = Path(mask_path) if isinstance(mask_path, str) and mask_path else None
    return compose_rgba(Path(base_path), mask)[0]


def _contain(image: Image.Image, size: tuple[int, int], background: tuple[int, int, int]) -> Image.Image:
    """等比缩放到完全落入 ``size``，其余区域用中性底色填充。"""
    width, height = image.size
    if width <= 0 or height <= 0:
        return Image.new("RGB", size, background)
    scale = min(size[0] / width, size[1] / height)
    resized = image.resize(
        (max(1, round(width * scale)), max(1, round(height * scale))), Image.LANCZOS
    )
    canvas = Image.new("RGB", size, background)
    if resized.mode == "RGBA":
        canvas.paste(resized, ((size[0] - resized.width) // 2, (size[1] - resized.height) // 2), resized)
    else:
        canvas.paste(resized, ((size[0] - resized.width) // 2, (size[1] - resized.height) // 2))
    return canvas


def _fit_view(
    boxes: Sequence[Sequence[float]],
    area: tuple[int, int],
    pad: float,
) -> tuple[float, float, float]:
    xs = [box[0] for box in boxes] + [box[2] for box in boxes]
    ys = [box[1] for box in boxes] + [box[3] for box in boxes]
    x0, x1 = min(xs) - pad, max(xs) + pad
    y0, y1 = min(ys) - pad, max(ys) + pad
    span_x = max(1.0, x1 - x0)
    span_y = max(1.0, y1 - y0)
    scale = min(area[0] / span_x, area[1] / span_y)
    offset_x = (area[0] - span_x * scale) / 2 - x0 * scale
    offset_y = (area[1] - span_y * scale) / 2 - y0 * scale
    return scale, offset_x, offset_y


def load_catalog_names(path: str | Path) -> dict[str, str]:
    """读取 ``character_catalog.json`` 的 ``characters[].name``；缺失时返回空映射。"""
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    characters = payload.get("characters") if isinstance(payload, Mapping) else None
    if not isinstance(characters, Mapping):
        return {}
    names: dict[str, str] = {}
    for pack, entry in characters.items():
        if not isinstance(pack, str) or not isinstance(entry, Mapping):
            continue
        name = entry.get("name")
        if isinstance(name, str) and name:
            names[pack] = name
            names[pack.lower()] = name
    return names


def render_qa(
    layout: Mapping[str, Any],
    records: Sequence[Mapping[str, Any]],
    out_path: str | Path,
    *,
    packs: Sequence[tuple[str, str]] = QA_PACKS,
    names: Mapping[str, str] | None = None,
) -> Path:
    """20 格立绘验收图：几何全部读生成表，红=bbox 诊断、绿=face、蓝=720 基线。

    - 立绘位置直接使用生成表里的 ``width/height/left/top``，不再用 factor/bbox 重算；
    - 绿框与合成预览共用 ``face_stage_box``（``left + faceX*(width/rawW)``）；
    - 每格按「[0,720] 基线与立绘联合范围」自动缩放，保证不出格、不盖标题；
    - 显示名来自 ``character_catalog.json``，不硬编码任何角色名。
    """
    names = names or {}
    columns = 5
    panel_w = 320
    stage_h = 190
    label_h = 54
    panel_h = stage_h + label_h
    title_h = 34
    pad = 14.0
    rows = (len(packs) + columns - 1) // columns
    canvas = Image.new("RGB", (columns * panel_w, title_h + rows * panel_h), (12, 17, 27))
    ImageDraw.Draw(canvas).text(
        (8, 9),
        "portrait_layouts QA | red=bbox(diagnostic)  green=face  blue=720 baseline"
        "  | geometry from generated table, names from character_catalog.json",
        fill=(190, 200, 215),
        font=_font(13),
    )

    by_name, by_pack = _record_lookup(records)
    portraits = _portrait_lookup(layout)
    offset = STAGE_WIDTH / 2

    for slot, (pack, tag) in enumerate(packs):
        panel = Image.new("RGB", (panel_w, panel_h), (12, 17, 27))
        draw = ImageDraw.Draw(panel)
        draw.rectangle([0, label_h, panel_w - 1, label_h + stage_h - 1], fill=(22, 30, 44))
        draw.rectangle([0, 0, panel_w - 1, panel_h - 1], outline=(46, 58, 78))

        entry = portraits.get(pack.lower())
        body, record = (
            _select_body(entry, by_name, by_pack, pack) if entry is not None else (None, None)
        )
        image = _compose_record(record)
        display = names.get(pack) or names.get(pack.lower()) or tag

        if entry is None or body is None or image is None:
            draw.text((6, 4), f"{display}\n{pack}", fill=(232, 238, 248), font=_font(10))
            draw.text((6, 26), "no body sprite", fill=(250, 120, 120), font=_font(10))
        else:
            body_box = [
                offset + float(body["left"]),
                float(body["top"]),
                offset + float(body["left"]) + float(body["width"]),
                float(body["top"]) + float(body["height"]),
            ]
            face_box = face_stage_box(body)
            if face_box is not None:
                face_box = [
                    offset + face_box[0],
                    face_box[1],
                    offset + face_box[2],
                    face_box[3],
                ]
            boxes = [body_box]
            if face_box is not None:
                boxes.append(face_box)
            baseline = [0.0, float(STAGE_HEIGHT), float(STAGE_WIDTH), float(STAGE_HEIGHT)]
            boxes.append(baseline)
            scale, view_x, view_y = _fit_view(boxes, (panel_w, stage_h), pad)

            def to_px(x: float, y: float) -> tuple[float, float]:
                return view_x + x * scale, label_h + view_y + y * scale

            sprite = image.resize(
                (
                    max(1, round((body_box[2] - body_box[0]) * scale)),
                    max(1, round((body_box[3] - body_box[1]) * scale)),
                ),
                Image.LANCZOS,
            )
            paste_x, paste_y = to_px(body_box[0], body_box[1])
            panel.paste(sprite, (round(paste_x), round(paste_y)), sprite)

            raw = body.get("bbox")
            raw_width = body.get("rawWidth")
            raw_height = body.get("rawHeight")
            if (
                isinstance(raw, (list, tuple))
                and len(raw) == 4
                and isinstance(raw_width, (int, float))
                and isinstance(raw_height, (int, float))
                and raw_width
                and raw_height
            ):
                scale_x = float(body["width"]) / float(raw_width)
                scale_y = float(body["height"]) / float(raw_height)
                red = [
                    offset + float(body["left"]) + float(raw[0]) * scale_x,
                    float(body["top"]) + float(raw[1]) * scale_y,
                    offset + float(body["left"]) + float(raw[2]) * scale_x,
                    float(body["top"]) + float(raw[3]) * scale_y,
                ]
                draw.rectangle(
                    [to_px(red[0], red[1]), to_px(red[2], red[3])],
                    outline=(255, 90, 90),
                )
            if face_box is not None:
                draw.rectangle(
                    [to_px(face_box[0], face_box[1]), to_px(face_box[2], face_box[3])],
                    outline=(64, 230, 120),
                    width=2,
                )
            baseline_y = to_px(0, STAGE_HEIGHT)[1]
            draw.line([(0, round(baseline_y)), (panel_w - 1, round(baseline_y))], fill=(120, 190, 255))
            draw.text((6, 3), display, fill=(232, 238, 248), font=_font(12))
            draw.text((6, 22), pack[:40], fill=(176, 188, 205), font=_font(9))
            draw.text((6, 36), f"body={body.get('name')}", fill=(140, 152, 170), font=_font(9))

        canvas.paste(
            panel, ((slot % columns) * panel_w, title_h + (slot // columns) * panel_h)
        )

    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(target, format="PNG", optimize=True)
    return target


FACE_COMPOSITE_TARGETS: tuple[tuple[str, str], ...] = (
    ("avg_003_kalts_1", "凯尔希"),
    ("avg_007_closre_1", "可露希尔"),
    ("avg_1014_nearl2_1", "耀骑士临光"),
)


def _pick_patch(
    entry: Mapping[str, Any], body: Mapping[str, Any]
) -> Mapping[str, Any] | None:
    sprites = entry.get("sprites")
    if not isinstance(sprites, list):
        return None
    group_index = body.get("groupIndex")
    candidates = [
        sprite
        for sprite in sprites
        if isinstance(sprite, Mapping)
        and sprite.get("name") != body.get("name")
        and sprite.get("groupIndex") == group_index
    ]
    for sprite in candidates:
        if sprite.get("name") in ("1$1", "1"):
            return sprite
    return candidates[0] if candidates else None


def _face_int_rect(face: Sequence[float], size: tuple[int, int]) -> tuple[int, int, int, int]:
    """faceRect → 整数像素框（clamp 到图内），合成与校验共用同一框。"""
    width, height = size
    x0 = max(0, min(width - 1, round(float(face[0]))))
    y0 = max(0, min(height - 1, round(float(face[1]))))
    x1 = max(x0 + 1, min(width, round(float(face[2]))))
    y1 = max(y0 + 1, min(height, round(float(face[3]))))
    return x0, y0, x1, y1


def composite_face(
    base: Image.Image, patch: Image.Image, face: Sequence[float]
) -> Image.Image:
    """基体 RGBA + 真实脸贴片 resize 到 faceRect 后整块替换 RGBA（含透明区，对齐 AVG_Char_AlphaSplit）。"""
    composite = base.convert("RGBA").copy()
    x0, y0, x1, y1 = _face_int_rect(face, composite.size)
    thumb = patch.convert("RGBA").resize((x1 - x0, y1 - y0), Image.LANCZOS)
    composite.paste(thumb, (x0, y0))
    return composite


def face_composite_diff(
    base: Image.Image, composite: Image.Image, face: Sequence[float]
) -> dict[str, Any]:
    """校验贴脸是否只在 faceRect 内生效；返回外部/内部变化像素数。"""
    if base.size != composite.size:
        raise ValueError("base 与 composite 尺寸不一致")
    x0, y0, x1, y1 = _face_int_rect(face, base.size)
    diff = ImageChops.difference(base.convert("RGBA"), composite.convert("RGBA"))
    red, green, blue, alpha = diff.split()
    max_diff = ImageChops.lighter(
        ImageChops.lighter(red, green), ImageChops.lighter(blue, alpha)
    )
    outside = max_diff.copy()
    ImageDraw.Draw(outside).rectangle([x0, y0, x1 - 1, y1 - 1], fill=0)
    inside = max_diff.crop((x0, y0, x1, y1))
    return {
        "faceRect": [x0, y0, x1, y1],
        "outsideChanged": int(sum(outside.histogram()[1:])),
        "insideChanged": int(sum(inside.histogram()[1:])),
        "totalChanged": int(sum(max_diff.histogram()[1:])),
        "diffBBox": max_diff.getbbox(),
    }


def _clamp_square_box(
    center_x: float, center_y: float, side: float, size: tuple[int, int]
) -> tuple[int, int, int, int]:
    """以中心 + 边长生成严格正方形框，超出画布时整体平移而不是缩小。"""
    width, height = size
    side_int = max(1, min(int(round(side)), width, height))
    left = min(max(0, int(round(center_x - side_int / 2))), width - side_int)
    top = min(max(0, int(round(center_y - side_int / 2))), height - side_int)
    return left, top, left + side_int, top + side_int


def head_closeup_box(
    face: Sequence[float], size: tuple[int, int], *, factor: float = 1.5, minimum: float = 180.0
) -> tuple[int, int, int, int]:
    """合成头部特写：faceRect 中心扩 1.5×，并保留 180px 下限以含头发/下巴。"""
    x0, y0, x1, y1 = [float(value) for value in face]
    center_x = (x0 + x1) / 2
    center_y = (y0 + y1) / 2
    side = max((x1 - x0) * factor, (y1 - y0) * factor, minimum)
    return _clamp_square_box(center_x, center_y, side, size)


def face_padded_crop_box(
    face: Sequence[float],
    size: tuple[int, int],
    *,
    min_source: float = 200.0,
    pad_ratio: float = 0.25,
) -> tuple[int, int, int, int]:
    """VLM 裁切框：以 faceRect 中心加 pad，保证源裁切 ≥200×200 且含嘴/下巴。

    ``pad = max(25%*w, 25%*h, (200-min(w,h))/2)``；取正方形边长以避免缩放变形。
    """
    x0, y0, x1, y1 = [float(value) for value in face]
    width = x1 - x0
    height = y1 - y0
    pad = max(pad_ratio * width, pad_ratio * height, (min_source - min(width, height)) / 2)
    side = max(width + 2 * pad, height + 2 * pad, min_source)
    return _clamp_square_box((x0 + x1) / 2, (y0 + y1) / 2, side, size)


VISIBLE_DIFF_THRESHOLD = 12
VISIBLE_DIFF_ALPHA_FLOOR = 8
DIFF_FALLBACK_AREA_RATIO = 0.35
DIFF_PAD_RATIO = 0.25


def visible_diff_bbox(
    base: Image.Image,
    variant: Image.Image,
    *,
    threshold: int = VISIBLE_DIFF_THRESHOLD,
    alpha_floor: int = VISIBLE_DIFF_ALPHA_FLOOR,
) -> tuple[int, int, int, int] | None:
    """合成 RGBA 后只统计双方都不透明的像素，避免透明区 RGB 噪声撑满全图。"""
    if base.size != variant.size:
        raise ValueError("base 与 variant 尺寸不一致")
    base_rgba = base.convert("RGBA")
    variant_rgba = variant.convert("RGBA")
    diff = ImageChops.difference(base_rgba.convert("RGB"), variant_rgba.convert("RGB"))
    red, green, blue = diff.split()
    max_diff = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    changed = max_diff.point(lambda value: 255 if value > threshold else 0)
    visible = ImageChops.multiply(
        base_rgba.getchannel("A"), variant_rgba.getchannel("A")
    ).point(lambda value: 255 if value > alpha_floor else 0)
    box = ImageChops.multiply(changed, visible).getbbox()
    if box is None:
        return None
    return (int(box[0]), int(box[1]), int(box[2]), int(box[3]))


def _box_area(box: Sequence[float] | None) -> int:
    if box is None:
        return 0
    return max(0, int(box[2]) - int(box[0])) * max(0, int(box[3]) - int(box[1]))


def _union_box(
    boxes: Sequence[tuple[int, int, int, int] | None],
) -> tuple[int, int, int, int] | None:
    valid = [box for box in boxes if box is not None]
    if not valid:
        return None
    return (
        min(box[0] for box in valid),
        min(box[1] for box in valid),
        max(box[2] for box in valid),
        max(box[3] for box in valid),
    )


def head_fallback_box(bbox: Sequence[int]) -> tuple[int, int, int, int]:
    """无可靠差分时回退到人物 bbox 顶部 35% 的整头区域。"""
    x0, y0, x1, y1 = [int(value) for value in bbox]
    return (x0, y0, x1, y0 + max(1, int(round((y1 - y0) * 0.35))))


def diff_square_crop_box(
    diff_box: Sequence[int],
    size: tuple[int, int],
    *,
    pad_ratio: float = DIFF_PAD_RATIO,
    minimum: float = 0.0,
) -> tuple[int, int, int, int]:
    """差分框总外扩 50%（四周各 25%），取最大边成正方形。"""
    x0, y0, x1, y1 = [int(value) for value in diff_box]
    side = max(x1 - x0, y1 - y0) * (1 + 2 * pad_ratio)
    side = max(side, float(minimum), 1.0)
    return _clamp_square_box((x0 + x1) / 2, (y0 + y1) / 2, side, size)


def head_diff_crop_boxes(
    base: Image.Image,
    variants: Sequence[Image.Image],
    *,
    subject_bbox: Sequence[int] | None = None,
    fallback_ratio: float = DIFF_FALLBACK_AREA_RATIO,
    pad_ratio: float = DIFF_PAD_RATIO,
) -> tuple[list[tuple[int, int, int, int]], dict[str, Any]]:
    """为 mode=head 包生成差分裁切框；返回 (每张图对应的框, 诊断信息)。

    基准图使用包内有效差分框的并集；单张差分的框若超过主体 bbox 35% 则回退整头。
    并集最大边的 2×（外扩 50%）作为下限，避免只改嘴型时裁到嘴角。
    """
    bbox = list(subject_bbox) if subject_bbox is not None else alpha_bbox(base)
    if not bbox:
        bbox = [0, 0, base.width, base.height]
    subject_area = max(1, _box_area(bbox))
    diff_boxes = [visible_diff_bbox(base, variant) for variant in variants]
    valid = [
        box
        for box in diff_boxes
        if box is not None and _box_area(box) <= subject_area * fallback_ratio
    ]
    union = _union_box(valid)
    fallback = head_fallback_box(bbox)
    floor_side = (
        max(union[2] - union[0], union[3] - union[1]) * (1 + 2 * pad_ratio)
        if union
        else 0.0
    )
    boxes: list[tuple[int, int, int, int]] = []
    for box in diff_boxes:
        if box is None or _box_area(box) > subject_area * fallback_ratio:
            boxes.append(fallback)
        else:
            boxes.append(
                diff_square_crop_box(
                    box, base.size, pad_ratio=pad_ratio, minimum=floor_side
                )
            )
    base_box = (
        diff_square_crop_box(
            union, base.size, pad_ratio=pad_ratio, minimum=floor_side
        )
        if union
        else fallback
    )
    info = {
        "subjectBBox": list(bbox),
        "diffBoxes": [list(box) if box else None for box in diff_boxes],
        "validUnion": list(union) if union else None,
        "floorSide": round(floor_side, 2),
        "baseBox": list(base_box),
        "fallbackBox": list(fallback),
    }
    return boxes, info


def _resize_supersampled(image: Image.Image, cell: int) -> Image.Image:
    """先放大到 2× 再降采样，减少小图放大的锯齿。"""
    return (
        image.convert("RGBA")
        .resize((cell * 2, cell * 2), Image.LANCZOS)
        .resize((cell, cell), Image.LANCZOS)
    )


def render_face_composite(
    layout: Mapping[str, Any],
    records: Sequence[Mapping[str, Any]],
    out_path: str | Path,
    *,
    targets: Sequence[tuple[str, str]] = FACE_COMPOSITE_TARGETS,
    names: Mapping[str, str] | None = None,
) -> Path:
    """换脸合成验真：完整合成身体图 + 合成/原始头部特写三栏对照。"""
    names = names or {}
    by_name, by_pack = _record_lookup(records)
    portraits = _portrait_lookup(layout)
    margin = 14
    cell = 280
    gap = 16
    header_h = 30
    caption_h = 18
    banner_h = 38
    row_w = margin * 2 + cell * 3 + gap * 2
    row_h = header_h + cell + caption_h + 10
    canvas = Image.new("RGB", (row_w, banner_h + row_h * len(targets)), (12, 17, 27))
    ImageDraw.Draw(canvas).text(
        (margin, 10),
        "face composite verification | base RGBA + real patch resized to faceRect → pasted → full body",
        fill=(190, 200, 215),
        font=_font(13),
    )
    columns = (
        "① original body",
        "② composite head (1.5×, min 180)",
        "③ original head (control)",
    )

    for index, (pack, fallback) in enumerate(targets):
        top = banner_h + index * row_h
        row = Image.new("RGB", (row_w, row_h), (18, 24, 34))
        draw = ImageDraw.Draw(row)
        draw.rectangle([0, 0, row_w - 1, row_h - 1], outline=(46, 58, 78))
        entry = portraits.get(pack.lower())
        display = names.get(pack) or names.get(pack.lower()) or fallback
        body, base_record = (
            _select_body(entry, by_name, by_pack, pack) if entry is not None else (None, None)
        )
        base_image = _compose_record(base_record)
        face = body.get("face") if isinstance(body, Mapping) else None
        patch = _pick_patch(entry, body) if entry is not None and isinstance(body, Mapping) else None
        patch_record = by_name.get((pack.lower(), patch.get("name"))) if patch else None
        patch_image = _compose_record(patch_record)

        header = f"{display}  {pack}  |  patch={patch.get('name') if patch else None}"
        stats: dict[str, Any] | None = None
        composite: Image.Image | None = None
        if base_image is not None and isinstance(face, (list, tuple)):
            header += f"  |  faceRect={list(face)}"
            if patch_image is not None:
                composite = composite_face(base_image, patch_image, face)
                stats = face_composite_diff(base_image, composite, face)
                header += (
                    f"  |  diff outside={stats['outsideChanged']}"
                    f" inside={stats['insideChanged']}"
                )
                if stats["outsideChanged"] != 0:
                    raise ValueError(f"{pack} 合成在 faceRect 外出现差异：{stats}")
                if stats["insideChanged"] <= 0:
                    raise ValueError(f"{pack} 合成在 faceRect 内没有任何变化：{stats}")
                print(
                    f"[face-composite] {pack} faceRect={stats['faceRect']}"
                    f" patch={patch.get('name')} outsideDiff={stats['outsideChanged']}"
                    f" insideDiff={stats['insideChanged']} bbox={stats['diffBBox']}"
                )
        draw.text((margin, 7), header, fill=(232, 238, 248), font=_font(11))

        origin_y = header_h
        for column, title in enumerate(columns):
            column_x = margin + column * (cell + gap)
            draw.text((column_x, origin_y - 12), title, fill=(150, 164, 184), font=_font(9))

        if base_image is not None:
            body_thumb = _contain(base_image, (cell, cell), (30, 38, 50))
            body_x = margin
            row.paste(body_thumb, (body_x, origin_y))
            draw.rectangle(
                [body_x, origin_y, body_x + cell - 1, origin_y + cell - 1],
                outline=(70, 84, 108),
            )
            if isinstance(face, (list, tuple)):
                fx0, fy0, fx1, fy1 = _face_int_rect(face, base_image.size)
                scale = min(cell / base_image.width, cell / base_image.height)
                off_x = body_x + (cell - base_image.width * scale) / 2
                off_y = origin_y + (cell - base_image.height * scale) / 2
                draw.rectangle(
                    [
                        round(off_x + fx0 * scale),
                        round(off_y + fy0 * scale),
                        round(off_x + fx1 * scale),
                        round(off_y + fy1 * scale),
                    ],
                    outline=(64, 230, 120),
                )
        else:
            draw.text((margin, origin_y + 10), "base image missing", fill=(250, 120, 120), font=_font(10))

        if composite is not None and base_image is not None and isinstance(face, (list, tuple)):
            box = head_closeup_box(face, base_image.size)
            composite_head = _contain(composite.crop(box), (cell, cell), (128, 128, 128))
            base_head = _contain(base_image.crop(box), (cell, cell), (128, 128, 128))
            head_x = margin + (cell + gap)
            base_x = margin + 2 * (cell + gap)
            row.paste(composite_head, (head_x, origin_y))
            row.paste(base_head, (base_x, origin_y))
            draw.rectangle([head_x, origin_y, head_x + cell - 1, origin_y + cell - 1], outline=(70, 84, 108))
            draw.rectangle([base_x, origin_y, base_x + cell - 1, origin_y + cell - 1], outline=(70, 84, 108))
            caption_y = origin_y + cell + 2
            box_w = box[2] - box[0]
            box_h = box[3] - box[1]
            draw.text(
                (head_x, caption_y),
                f"composite · crop {box_w}×{box_h} (center+1.5×)",
                fill=(170, 184, 204),
                font=_font(9),
            )
            draw.text(
                (base_x, caption_y),
                f"base control · crop {box_w}×{box_h}",
                fill=(170, 184, 204),
                font=_font(9),
            )

        canvas.paste(row, (0, top))

    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(target, format="PNG", optimize=True)
    return target


CROP_TARGETS: tuple[tuple[str, str, str], ...] = (
    ("char_002_amiya_1", "阿米娅", "head"),
    ("avg_003_kalts_1", "凯尔希", "face"),
    ("avg_1013_spchen_1", "假日威龙陈", "face"),
    ("avg_1014_nearl2_1", "耀骑士临光", "face"),
)


def _numbered_cell(
    image: Image.Image, index: int, caption: str, *, cell: int = 256
) -> Image.Image:
    cell_canvas = Image.new("RGB", (cell, cell), (128, 128, 128))
    if image.mode == "RGBA":
        cell_canvas.paste(image, ((cell - image.width) // 2, (cell - image.height) // 2), image)
    else:
        cell_canvas.paste(image, ((cell - image.width) // 2, (cell - image.height) // 2))
    draw = ImageDraw.Draw(cell_canvas)
    draw.rectangle([0, 0, 48, 32], fill=(0, 0, 0))
    draw.text((6, 4), f"{index:02d}", fill=(255, 255, 255), font=_font(20))
    draw.text((6, cell - 16), caption[:36], fill=(20, 20, 20), font=_font(10))
    return cell_canvas


def render_face_crops(
    layout: Mapping[str, Any],
    records: Sequence[Mapping[str, Any]],
    out_path: str | Path,
    *,
    names: Mapping[str, str] | None = None,
    targets: Sequence[tuple[str, str, str]] = CROP_TARGETS,
) -> Path:
    """实际喂 VLM 的裁切预览（只生成图片，不调用任何 VLM）。

    - 阿米娅无 face：取 bbox 顶部 0–35% 头部区；
    - 其余角色：基体 + 真实脸贴片合成后用 ``face_padded_crop_box`` 裁切；
      ``pad = max(25%*w, 25%*h, (200-min(w,h))/2)``，保证源裁切 ≥200×200；
    - 每角色 6 个差分，单脸格 256×256（2× 超采样），中性灰底 + 清晰编号。
    """
    names = names or {}
    by_name, by_pack = _record_lookup(records)
    portraits = _portrait_lookup(layout)
    cell = 256
    gap = 8
    margin = 12
    row_header = 26
    caption_h = 20
    columns = 6
    row_h = row_header + cell + caption_h + gap
    width = margin * 2 + columns * (cell + gap)
    canvas = Image.new("RGB", (width, row_header + row_h * len(targets) + 10), (16, 20, 28))
    ImageDraw.Draw(canvas).text(
        (margin, 8),
        "VLM face crops preview (NOT sent to any VLM) | 6 diffs/character | 256×256 | grey background",
        fill=(190, 200, 215),
        font=_font(13),
    )

    for row_index, (pack, fallback, mode) in enumerate(targets):
        row_top = row_header + row_index * row_h
        entry = portraits.get(pack.lower())
        display = names.get(pack) or names.get(pack.lower()) or fallback
        body, base_record = (
            _select_body(entry, by_name, by_pack, pack) if entry is not None else (None, None)
        )
        header = f"{display}  |  {pack}  |  mode={mode}"
        if isinstance(body, Mapping) and isinstance(body.get("face"), (list, tuple)):
            header += f"  |  faceRect={list(body['face'])}"
        ImageDraw.Draw(canvas).text((margin, row_top), header, fill=(232, 238, 248), font=_font(12))

        cell_y = row_top + row_header
        if entry is None:
            continue

        if mode == "head":
            sprites = entry.get("sprites")
            candidates = [
                sprite
                for sprite in sprites
                if isinstance(sprite, Mapping) and sprite.get("groupIndex") == 0
            ] if isinstance(sprites, list) else []
            loaded: list[tuple[Mapping[str, Any], Image.Image]] = []
            for sprite in candidates:
                record = by_name.get((pack.lower(), sprite.get("name")))
                image = _compose_record(record)
                if image is not None:
                    loaded.append((sprite, image))
            if not loaded:
                continue
            base_image = loaded[0][1]
            base_bbox = alpha_bbox(base_image)
            boxes, info = head_diff_crop_boxes(
                base_image,
                [image for _sprite, image in loaded[1:]],
                subject_bbox=base_bbox,
            )
            diff_union = info["validUnion"]
            floor_side = info["floorSide"]
            ratio_note = ""
            if diff_union:
                diff_h = float(diff_union[3] - diff_union[1])
                ratio_note = (
                    f" diffUnion={diff_union[0]},{diff_union[1]},"
                    f"{diff_union[2]},{diff_union[3]}"
                    f" floorSide={floor_side:g}"
                    f" diffHeightRatio={diff_h / max(1.0, floor_side):.1%}"
                )
            ImageDraw.Draw(canvas).text(
                (margin + 4, row_top + 13),
                f"head diff crop{ratio_note}",
                fill=(150, 164, 184),
                font=_font(10),
            )
            print(f"[face-crops] {pack} headCrop{ratio_note or ' fallback=whole-head'}")
            for index, (sprite, image) in enumerate(loaded[:columns], start=1):
                box = info["baseBox"] if index == 1 else list(boxes[index - 2])
                crop = image.convert("RGBA").crop(tuple(int(v) for v in box))
                sized = _contain(crop, (cell * 2, cell * 2), (128, 128, 128)).resize(
                    (cell, cell), Image.LANCZOS
                )
                caption = (
                    f"{sprite.get('alias') or sprite.get('name')} · src "
                    f"{box[2] - box[0]}x{box[3] - box[1]}"
                )
                cell_image = _numbered_cell(sized, index, caption, cell=cell)
                canvas.paste(cell_image, (margin + (index - 1) * (cell + gap), cell_y))
        else:
            base_image = _compose_record(base_record)
            if base_image is None or not isinstance(body, Mapping):
                continue
            face = body.get("face")
            if not isinstance(face, (list, tuple)):
                continue
            crop_box = face_padded_crop_box(face, base_image.size)
            crop_w = crop_box[2] - crop_box[0]
            crop_h = crop_box[3] - crop_box[1]
            below = crop_box[3] - round(float(face[3]))
            ImageDraw.Draw(canvas).text(
                (margin + 4, row_top + 13),
                f"crop={crop_w}×{crop_h} belowFace={below}px",
                fill=(150, 164, 184),
                font=_font(10),
            )
            print(
                f"[face-crops] {pack} crop={crop_w}x{crop_h} box={list(crop_box)}"
                f" belowFace={below}px"
            )
            group_index = body.get("groupIndex")
            sprites = entry.get("sprites")
            patches = [
                sprite
                for sprite in sprites
                if isinstance(sprite, Mapping)
                and sprite.get("name") != body.get("name")
                and sprite.get("groupIndex") == group_index
            ] if isinstance(sprites, list) else []
            patches = patches[:columns]
            for index, sprite in enumerate(patches, start=1):
                patch_record = by_name.get((pack.lower(), sprite.get("name")))
                patch_image = _compose_record(patch_record)
                if patch_image is None:
                    continue
                composite = composite_face(base_image, patch_image, face)
                crop = composite.crop(crop_box)
                sized = _resize_supersampled(crop, cell)
                caption = (
                    f"{sprite.get('alias') or sprite.get('name')} · src "
                    f"{crop_w}x{crop_h}"
                )
                cell_image = _numbered_cell(sized, index, caption, cell=cell)
                canvas.paste(cell_image, (margin + (index - 1) * (cell + gap), cell_y))

    target = Path(out_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(target, format="PNG", optimize=True)
    return target


def _offline_fetch(url: str) -> bytes:
    raise SystemExit(f"离线模式缺少缓存，拒绝联网：{url}")


def prepare_preview_records(
    hubs_path: str | Path,
    characters_dir: str | Path,
    packs: Iterable[str],
) -> list[dict[str, Any]]:
    """只为预览目标包重新测量贴图路径，不重建全表、不改任何数据字段。"""
    hubs = json.loads(Path(hubs_path).read_text(encoding="utf-8"))
    if not isinstance(hubs, Mapping):
        return []
    by_lower = {str(key).lower(): key for key in hubs}
    root = Path(characters_dir)
    directories = {
        entry.lower(): entry for entry in os.listdir(root) if (root / entry).is_dir()
    }
    prepared: list[dict[str, Any]] = []
    for pack in dict.fromkeys(packs):
        key = by_lower.get(pack.lower())
        actual = directories.get(pack.lower())
        if key is None or actual is None or not isinstance(hubs[key], Mapping):
            continue
        _written, measured, _count, _masked = measure_pack(
            key, hubs[key], root / actual, report=[]
        )
        for record in measured:
            item = dict(record)
            item["base_path"] = str(root / actual / record["texture"])
            item["mask_path"] = (
                str(root / actual / record["mask"]) if record["mask"] else None
            )
            prepared.append(item)
    return prepared


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="重建全量立绘布局真值表")
    parser.add_argument("--hubs", default=DEFAULT_HUBS, help="char_sprite_hubs.json")
    parser.add_argument("--characters", default=DEFAULT_CHARACTERS, help="characters/ 目录")
    parser.add_argument("--out", default=DEFAULT_LAYOUT_OUT, help="布局表输出路径")
    parser.add_argument("--missing-out", default=DEFAULT_MISSING_OUT, help="missing 报告输出路径")
    parser.add_argument("--qa", action="store_true", help="同时输出 QA 验收图")
    parser.add_argument("--qa-out", default=DEFAULT_QA_OUT, help="QA 图输出路径")
    parser.add_argument(
        "--qa-composite", action="store_true", help="输出换脸合成验真图"
    )
    parser.add_argument("--qa-composite-out", default=DEFAULT_QA_COMPOSITE_OUT)
    parser.add_argument(
        "--qa-crops", action="store_true", help="输出实际喂 VLM 的裁切预览（不调用 VLM）"
    )
    parser.add_argument("--qa-crops-out", default=DEFAULT_QA_CROPS_OUT)
    parser.add_argument("--character-catalog", default=DEFAULT_CHARACTER_CATALOG)
    parser.add_argument(
        "--previews-only",
        action="store_true",
        help="只读现有布局表重生成预览图，不重建全表、不改数据",
    )
    parser.add_argument("--online", action="store_true", help="合并 PRTS character.json 的在线寻址信息")
    parser.add_argument(
        "--online-check", action="store_true", help="实测 5 本地 + 3 仅线上立绘 URL 并写出报告"
    )
    parser.add_argument("--online-check-out", default=DEFAULT_ONLINE_CHECK_OUT)
    parser.add_argument(
        "--online-scan",
        action="store_true",
        help="下载 58 个 online-only 包的 sprite 与 body 图，补全几何并写 checks 报告",
    )
    parser.add_argument("--online-missing-out", default=DEFAULT_ONLINE_MISSING_OUT)
    parser.add_argument("--online-tmp-dir", default=DEFAULT_ONLINE_TMP_DIR)
    parser.add_argument("--cache-dir", default=DEFAULT_CACHE_DIR, help="PRTS 抓取缓存目录")
    parser.add_argument("--refresh", action="store_true", help="忽略缓存重新抓取")
    parser.add_argument("--offline", action="store_true", help="禁止联网，只读本地缓存")
    args = parser.parse_args(argv)

    if args.previews_only:
        layout = json.loads(Path(args.out).read_text(encoding="utf-8"))
        packs = [pack for pack, _fallback in FACE_COMPOSITE_TARGETS] + [
            pack for pack, _fallback, _mode in CROP_TARGETS
        ]
        prepared = prepare_preview_records(args.hubs, args.characters, packs)
        names = load_catalog_names(args.character_catalog)
        render_both = not (args.qa_composite or args.qa_crops)
        qa_paths: list[Path] = []
        if args.qa_composite or render_both:
            qa_paths.append(
                render_face_composite(layout, prepared, args.qa_composite_out, names=names)
            )
        if args.qa_crops or render_both:
            qa_paths.append(
                render_face_crops(layout, prepared, args.qa_crops_out, names=names)
            )
        print(f"[previews-only] {','.join(str(path) for path in qa_paths)}")
        return 0

    if args.online_scan:
        args.online = True

    online_character: Mapping[str, Any] | None = None
    prts_version: Mapping[str, Any] | None = None
    if args.online or args.online_check:
        fetch = _offline_fetch if args.offline else None
        online_character = load_online_character(
            args.cache_dir, refresh=args.refresh, fetch=fetch
        )
        prts_version = load_prts_version(
            args.cache_dir, refresh=args.refresh, fetch=fetch
        )

    try:
        layout, missing, records = generate(
            args.hubs,
            args.characters,
            args.out,
            args.missing_out,
            online_character=online_character,
            prts_version=prts_version,
            online_scan=args.online_scan,
            online_tmp_dir=args.online_tmp_dir if args.online_scan else None,
            online_missing_path=args.online_missing_out if args.online_scan else None,
        )
    finally:
        if args.online_scan:
            cleanup_online_tmp(args.online_tmp_dir)

    check_size: int | None = None
    if args.online_check:
        _payload, check_size = write_online_check(
            portraits=layout["portraits"], out=args.online_check_out
        )

    qa_paths: list[Path] = []
    if args.qa or args.qa_composite or args.qa_crops:
        characters_dir = Path(args.characters)
        directories = {entry.lower(): entry for entry in os.listdir(characters_dir)}
        prepared: list[dict[str, Any]] = []
        for record in records:
            item = dict(record)
            actual = directories.get(record["pack"].lower(), record["pack"])
            pack_dir = characters_dir / actual
            item["base_path"] = str(pack_dir / record["texture"])
            item["mask_path"] = str(pack_dir / record["mask"]) if record["mask"] else None
            prepared.append(item)
        names = load_catalog_names(args.character_catalog)
        if args.qa:
            qa_paths.append(render_qa(layout, prepared, args.qa_out, names=names))
        if args.qa_composite:
            qa_paths.append(
                render_face_composite(layout, prepared, args.qa_composite_out, names=names)
            )
        if args.qa_crops:
            qa_paths.append(render_face_crops(layout, prepared, args.qa_crops_out, names=names))

    counters = missing["counts"]
    online_note = ""
    if online_character is not None:
        online = layout["sourceVersion"]["online"]
        online_note = f" online-only={online['onlineOnlyPacks']}"
        if args.online_scan:
            online_note += (
                f" scannedPacks={online.get('onlineScannedPacks', 0)}"
                f" scannedSprites={online.get('onlineScannedSprites', 0)}"
            )
    print(
        f"[portraits] packs={counters['packsWithValidSprite']}/{counters['hubKeys']} "
        f"sprites={counters['writtenSprites']} masked={counters['maskedSprites']} "
        f"missing={counters['missingSprites']} K={layout['layoutScaleK']} "
        f"bytes={Path(args.out).stat().st_size}{online_note}"
        + (f" checkBytes={check_size}" if check_size is not None else "")
        + (f" qa={','.join(str(path) for path in qa_paths)}" if qa_paths else "")
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
