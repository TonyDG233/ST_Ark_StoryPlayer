"""CG 目录全表：``reference/game_assets`` → ``data/generated/cg_catalog.json``。

只读 ``4_visual_assets`` 与 ``1_stories``：

- 扫描剧本 ``Image`` / ``image`` / ``imagetween`` / ``cgitem`` 的 ``image=``
  引用，收集 CG id；
- 在 ``4_visual_assets/{images,imgs,items}`` 定位真实 PNG（id = 文件名去掉
  ``T_`` 前缀，或所在 bundle 目录名），用 Pillow 读取原始宽高；
- 统计 id 的引用频次、章节频次，以及同场景近邻（同一行 ±N 行窗口）出现过的
  角色 id（只记 id）；
- 找不到真实文件的引用只进 ``missing[]``（id + 频次），不编造路径。

输出无时间戳、按 id 排序、重复运行字节一致；不写绝对路径。
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from pathlib import Path
from typing import Callable, Iterable, Iterator

import argparse
import json
import re
import time
import urllib.error
import urllib.request

from PIL import Image

from arkpipe.index_build import canonical_json
from arkpipe.normalize import normalize_id
from arkpipe.paths import ensure_dir, repo_root
from arkpipe.story_scan import chapter_of, iter_commands, iter_story_files, parse_args, read_text

SCHEMA_VERSION = 1
ONLINE_CHECK_SCHEMA_VERSION = 1
DEFAULT_ASSETS_ROOT = Path("reference") / "game_assets"
DEFAULT_OUT = Path("data") / "generated" / "cg_catalog.json"
DEFAULT_CHECK_OUT = Path("data") / "checks" / "cg_online_check.json"
DEFAULT_CACHE_DIR = Path("reference") / "prts_cache"

PRTS_BASE = "https://torappu.prts.wiki"
PRTS_SOURCE = "prts-online"
CG_ONLINE_TEMPLATE = f"{PRTS_BASE}/assets/avg/images/{{id}}.png"
CG_CUTIN_TEMPLATE = f"{PRTS_BASE}/assets/avg/cutin/{{id}}.png"
EXPLORE_URL = f"{PRTS_BASE}/api/v1/story-resources/explore"
VERSION_URL = f"{PRTS_BASE}/api/v1/version"
EXPLORE_PAGE_SIZE = 500
EXPLORE_MAX_PAGES = 100
MIN_REQUEST_INTERVAL = 0.5
REQUEST_TIMEOUT = 60
USER_AGENT = "ST-Ark-StoryPlayer/0.1 (cg-catalog)"

CHECK_LOCAL_SAMPLE = 2
CHECK_ONLINE_ONLY_SAMPLE = 1

Fetch = Callable[[str], bytes]
Probe = Callable[[str], tuple[int, str, int]]

STORIES_REL = Path("1_stories")
VISUAL_REL = Path("4_visual_assets")
CG_DIRS = ("images", "imgs", "items")

IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp"})
IMAGE_COMMANDS = frozenset({"image", "imagetween"})
CGITEM_COMMANDS = frozenset({"cgitem"})
CHARACTER_COMMANDS = frozenset({"character", "charslot"})
NEARBY_WINDOW = 8
MAX_NEARBY = 24
MAX_BYTES = 5 * 1024 * 1024

_T_PREFIX_RE = re.compile(r"^[tT]_")


def cg_id_from_filename(filename: str) -> str:
    """``T_cg_a.png`` → ``cg_a``；``S_x.png`` 也按去 ``T_`` 规则兼容。"""
    stem = Path(filename).stem
    return normalize_id(_T_PREFIX_RE.sub("", stem))


def _bundle_alias(directory: str) -> str:
    """``avg_img_ac1_0`` → ``ac1`` / ``avg_img_ac1_0`` 双向候选。"""
    folded = normalize_id(directory)
    match = re.match(r"^avg_img_(.+?)(?:_\d+)?$", folded)
    return match.group(1) if match else folded


def online_url(cg_id: str) -> str:
    return CG_ONLINE_TEMPLATE.format(id=cg_id)


def cutin_url(cg_id: str) -> str:
    return CG_CUTIN_TEMPLATE.format(id=cg_id)


class _RateLimiter:
    """≤2 req/s：两次真实网络请求之间至少间隔 0.5 秒。"""

    def __init__(self, min_interval: float = MIN_REQUEST_INTERVAL) -> None:
        self._min_interval = min_interval
        self._last = 0.0

    def wait(self) -> None:
        delay = self._min_interval - (time.monotonic() - self._last)
        if delay > 0:
            time.sleep(delay)
        self._last = time.monotonic()


_LIMITER = _RateLimiter()


def parse_prts_version(payload: object) -> dict[str, object]:
    """``/api/v1/version`` 取最大 id 的 ``{latestId, resVersion}``。"""
    if isinstance(payload, dict):
        candidates: object = payload.get("versions") or payload.get("items") or [payload]
    else:
        candidates = payload
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("version 响应为空")
    best: dict[str, object] | None = None
    best_id = -1
    for entry in candidates:
        if not isinstance(entry, dict):
            continue
        raw_id = entry.get("id")
        if not isinstance(raw_id, int) or isinstance(raw_id, bool):
            continue
        if raw_id > best_id:
            best = entry
            best_id = raw_id
    if best is None:
        raise ValueError("version 响应缺少 id")
    res_version = best.get("resVersion")
    if not isinstance(res_version, str) or not res_version:
        raise ValueError("version 响应缺少 resVersion")
    return {"latestId": best_id, "resVersion": res_version}


def _explore_page_ids(payload: object) -> tuple[set[str], int]:
    if not isinstance(payload, dict):
        raise ValueError("explore 响应必须是对象")
    entries = payload.get("entries")
    if not isinstance(entries, list):
        raise ValueError("explore 响应缺少 entries")
    ids: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        resource = entry.get("resource")
        if not isinstance(resource, dict):
            continue
        cg_id = resource.get("id")
        if isinstance(cg_id, str) and cg_id:
            ids.add(cg_id)
    page_count = payload.get("pageCount")
    if not isinstance(page_count, int) or isinstance(page_count, bool) or page_count < 1:
        page_count = 1
    return ids, page_count


def _default_fetch(url: str) -> bytes:
    request = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"}
    )
    _LIMITER.wait()
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        return response.read()


def _cached_fetch(
    url: str, cache_path: Path, *, refresh: bool, fetch: Fetch
) -> bytes:
    if not refresh and cache_path.is_file():
        return cache_path.read_bytes()
    data = fetch(url)
    ensure_dir(cache_path.parent)
    cache_path.write_bytes(data)
    return data


def _load_json(data: bytes, source: str) -> object:
    try:
        return json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"{source} 不是合法 JSON：{error}") from error


def fetch_prts_version(
    *, cache_dir: str | Path, refresh: bool = False, fetch: Fetch | None = None
) -> dict[str, object]:
    fetch = fetch or _default_fetch
    data = _cached_fetch(
        VERSION_URL, Path(cache_dir) / "version.json", refresh=refresh, fetch=fetch
    )
    return parse_prts_version(_load_json(data, VERSION_URL))


def fetch_online_ids(
    *, cache_dir: str | Path, refresh: bool = False, fetch: Fetch | None = None
) -> set[str]:
    fetch = fetch or _default_fetch
    root = Path(cache_dir)
    ids: set[str] = set()
    page = 1
    while page <= EXPLORE_MAX_PAGES:
        url = f"{EXPLORE_URL}?type=image&pageSize={EXPLORE_PAGE_SIZE}&page={page}"
        payload = _load_json(
            _cached_fetch(
                url,
                root / f"explore_image_{page}.json",
                refresh=refresh,
                fetch=fetch,
            ),
            url,
        )
        page_ids, page_count = _explore_page_ids(payload)
        ids |= page_ids
        if page >= page_count:
            break
        page += 1
    return ids


def iter_cg_images(assets_root: Path) -> Iterator[dict[str, object]]:
    """产出 ``{id, bundleAlias, path, group, bytes}``，按相对路径稳定排序。"""
    root = Path(assets_root)
    for group in CG_DIRS:
        base = root / VISUAL_REL / group
        if not base.is_dir():
            continue
        files = sorted(
            (
                path
                for path in base.rglob("*")
                if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
            ),
            key=lambda path: path.relative_to(root).as_posix().lower(),
        )
        for path in files:
            cg_id = cg_id_from_filename(path.name)
            if not cg_id:
                continue
            yield {
                "id": cg_id,
                "bundleAlias": _bundle_alias(path.parent.name),
                "path": path.relative_to(root).as_posix(),
                "group": group,
                "bytes": path.stat().st_size,
            }


def _character_pack(args_text: str) -> str:
    args = parse_args(args_text)
    for key in ("name", "name2"):
        raw = args.get(key)
        if not raw or raw.startswith("$"):
            continue
        pack = normalize_id(raw.split("#", 1)[0])
        if pack:
            return pack
    return ""


def _image_value(args_text: str) -> str:
    value = parse_args(args_text).get("image")
    if not value or value.startswith("$"):
        return ""
    return normalize_id(value)


def scan_story_cg(
    stories_root: Path,
) -> tuple[dict[str, dict[str, object]], Counter[str]]:
    """``{cg_id: {frequency, chapters, nearby}}`` 与指令计数。"""
    refs: dict[str, dict[str, object]] = {}
    commands: Counter[str] = Counter()

    for path in iter_story_files(stories_root):
        rel = path.relative_to(stories_root).as_posix()
        chapter = chapter_of(rel)
        text = read_text(path)
        if not text:
            continue
        characters: list[tuple[int, str]] = []
        events: list[tuple[int, str]] = []
        for index, line in enumerate(text.splitlines()):
            if "[" not in line:
                continue
            for command in iter_commands(line):
                name = command.name.lower()
                commands[name] += 1
                if name in CHARACTER_COMMANDS:
                    pack = _character_pack(command.args)
                    if pack:
                        characters.append((index, pack))
                elif name in IMAGE_COMMANDS or name in CGITEM_COMMANDS:
                    cg_id = _image_value(command.args)
                    if cg_id:
                        events.append((index, cg_id))

        if not events:
            continue
        positions = [line for line, _ in characters]
        for line, cg_id in events:
            entry = refs.setdefault(
                cg_id, {"frequency": 0, "chapters": Counter(), "nearby": set()}
            )
            entry["frequency"] = int(entry["frequency"]) + 1  # type: ignore[arg-type]
            chapters: Counter[str] = entry["chapters"]  # type: ignore[assignment]
            chapters[chapter] += 1
            nearby: set[str] = entry["nearby"]  # type: ignore[assignment]
            left = bisect_left(positions, line - NEARBY_WINDOW)
            right = bisect_right(positions, line + NEARBY_WINDOW)
            for _, pack in characters[left:right]:
                if pack != cg_id:
                    nearby.add(pack)
    return refs, commands


def _image_size(path: Path) -> tuple[int, int] | None:
    try:
        with Image.open(path) as image:
            width, height = image.size
    except (OSError, ValueError):
        return None
    if width <= 0 or height <= 0:
        return None
    return int(width), int(height)


def build_catalog(
    assets_root: str | Path,
    *,
    online_ids: set[str] | None = None,
    prts_version: dict[str, object] | None = None,
) -> dict[str, object]:
    root = Path(assets_root)
    stories_root = root / STORIES_REL

    lookup: dict[str, dict[str, object]] = {}
    duplicates: set[str] = set()
    file_count = 0
    file_bytes = 0
    images = list(iter_cg_images(root))
    for item in images:
        file_count += 1
        file_bytes += int(item["bytes"])
        cg_id = str(item["id"])
        if cg_id in lookup:
            if lookup[cg_id]["path"] != item["path"]:
                duplicates.add(cg_id)
            continue
        lookup[cg_id] = item
    for item in images:
        alias = item.get("bundleAlias")
        if isinstance(alias, str) and alias:
            lookup.setdefault(alias, item)

    refs, commands = scan_story_cg(stories_root)

    cgs: dict[str, dict[str, object]] = {}
    missing: list[dict[str, object]] = []
    for cg_id in sorted(refs):
        item = lookup.get(cg_id)
        size = _image_size(root / str(item["path"])) if item is not None else None
        if item is None or size is None:
            missing.append(
                {"id": cg_id, "frequency": int(refs[cg_id]["frequency"])}  # type: ignore[arg-type]
            )
            continue
        width, height = size
        nearby = sorted(refs[cg_id]["nearby"])  # type: ignore[arg-type]
        entry: dict[str, object] = {
            "id": cg_id,
            "path": item["path"],
            "group": item["group"],
            "width": width,
            "height": height,
            "frequency": int(refs[cg_id]["frequency"]),  # type: ignore[arg-type]
            "chapters": [
                {"chapter": chapter, "count": count}
                for chapter, count in sorted(refs[cg_id]["chapters"].items())  # type: ignore[union-attr]
            ],
            "nearbyCharacters": nearby[:MAX_NEARBY],
        }
        if len(nearby) > MAX_NEARBY:
            entry["nearbyCharactersTruncated"] = True
        cgs[cg_id] = entry

    source_version: dict[str, object] = {
        "imageFileCount": file_count,
        "imageBytes": file_bytes,
        "storyFileCount": len(iter_story_files(stories_root)),
        "cgDirs": list(CG_DIRS),
        "commands": {
            "image": sum(
                count
                for name, count in commands.items()
                if name in IMAGE_COMMANDS or name in CGITEM_COMMANDS
            ),
            "character": sum(
                count for name, count in commands.items() if name in CHARACTER_COMMANDS
            ),
        },
    }
    catalog: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "sourceVersion": source_version,
        "cgs": {},
        "missing": sorted(missing, key=lambda item: str(item["id"])),
    }
    if online_ids is not None:
        online = {cg_id for cg_id in online_ids if cg_id}
        for cg_id, entry in cgs.items():
            if cg_id in online:
                entry["online"] = online_url(cg_id)
                entry["availability"] = "local+online"
            else:
                entry["availability"] = "local"
        for cg_id in sorted(online):
            if cg_id in cgs:
                continue
            cgs[cg_id] = {
                "online": online_url(cg_id),
                "availability": "online-only",
                "width": None,
                "height": None,
                "source": PRTS_SOURCE,
            }
        catalog["onlineRules"] = {
            "template": CG_ONLINE_TEMPLATE,
            "cutinTemplate": CG_CUTIN_TEMPLATE,
            "source": PRTS_SOURCE,
        }
        source_version["online"] = {
            "localWithOnline": sum(
                1
                for entry in cgs.values()
                if entry.get("availability") == "local+online"
            ),
            "localOnly": sum(
                1 for entry in cgs.values() if entry.get("availability") == "local"
            ),
            "onlineOnly": sum(
                1
                for entry in cgs.values()
                if entry.get("availability") == "online-only"
            ),
        }
        if prts_version is not None:
            source_version["prts"] = dict(prts_version)
    catalog["cgs"] = {cg_id: cgs[cg_id] for cg_id in sorted(cgs)}
    if duplicates:
        catalog["duplicateIds"] = sorted(duplicates)
    return catalog


def _is_relative_posix(value: str) -> bool:
    if not value or value.startswith(("/", "\\")) or "\\" in value:
        return False
    if re.match(r"^[A-Za-z]:", value):
        return False
    return ".." not in value.split("/")


def validate_catalog(catalog: dict[str, object], assets_root: str | Path) -> None:
    """校验契约与死链：有图条目必须落地，``missing`` 不得带 path。"""
    root = Path(assets_root)
    if catalog.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError("schemaVersion 非法")
    cgs = catalog.get("cgs")
    if not isinstance(cgs, dict):
        raise ValueError("cgs 必须是对象")
    if list(cgs) != sorted(cgs):
        raise ValueError("cgs 未按 id 排序")
    for cg_id, entry in cgs.items():
        if not isinstance(entry, dict):
            raise ValueError(f"{cg_id} 条目不是对象")
        availability = entry.get("availability")
        if availability not in {None, "local", "local+online", "online-only"}:
            raise ValueError(f"{cg_id} availability 非法：{availability!r}")
        if availability == "online-only":
            if "path" in entry:
                raise ValueError(f"{cg_id} online-only 不得带 path")
            if entry.get("online") != online_url(cg_id):
                raise ValueError(f"{cg_id} online 非法：{entry.get('online')!r}")
            if entry.get("width") is not None or entry.get("height") is not None:
                raise ValueError(f"{cg_id} online-only 宽高必须为 null")
            if entry.get("source") != PRTS_SOURCE:
                raise ValueError(f"{cg_id} online-only source 非法")
            continue

        if entry.get("id") != cg_id:
            raise ValueError(f"{cg_id} 条目 id 不一致")
        rel = entry.get("path")
        if not isinstance(rel, str) or not _is_relative_posix(rel):
            raise ValueError(f"{cg_id} path 非法：{rel!r}")
        if not (root / rel).is_file():
            raise ValueError(f"{cg_id} 死链：{rel}")
        if entry.get("group") not in CG_DIRS:
            raise ValueError(f"{cg_id} group 非法：{entry.get('group')!r}")
        for dimension in ("width", "height"):
            value = entry.get(dimension)
            if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
                raise ValueError(f"{cg_id} {dimension} 非法：{value!r}")
        frequency = entry.get("frequency")
        if isinstance(frequency, bool) or not isinstance(frequency, int) or frequency <= 0:
            raise ValueError(f"{cg_id} frequency 非法：{frequency!r}")
        chapters = entry.get("chapters")
        if not isinstance(chapters, list) or not chapters:
            raise ValueError(f"{cg_id} chapters 为空")
        names = [str(item["chapter"]) for item in chapters if isinstance(item, dict)]
        if names != sorted(names):
            raise ValueError(f"{cg_id} chapters 未排序")
        nearby = entry.get("nearbyCharacters")
        if not isinstance(nearby, list) or nearby != sorted(nearby):
            raise ValueError(f"{cg_id} nearbyCharacters 未排序")
        if availability == "local+online" and entry.get("online") != online_url(cg_id):
            raise ValueError(f"{cg_id} online 非法：{entry.get('online')!r}")
        if availability == "local" and "online" in entry:
            raise ValueError(f"{cg_id} availability=local 不得带 online")
    rules = catalog.get("onlineRules")
    if rules is not None:
        if not isinstance(rules, dict):
            raise ValueError("onlineRules 必须是对象")
        if rules.get("template") != CG_ONLINE_TEMPLATE:
            raise ValueError("onlineRules.template 非法")
        if rules.get("cutinTemplate") != CG_CUTIN_TEMPLATE:
            raise ValueError("onlineRules.cutinTemplate 非法")
        if rules.get("source") != PRTS_SOURCE:
            raise ValueError("onlineRules.source 非法")
        source_version = catalog.get("sourceVersion")
        if not isinstance(source_version, dict):
            raise ValueError("sourceVersion 必须是对象")
        online_stats = source_version.get("online")
        if not isinstance(online_stats, dict):
            raise ValueError("sourceVersion.online 缺失")
        prts = source_version.get("prts")
        if not isinstance(prts, dict):
            raise ValueError("sourceVersion.prts 缺失")
        latest_id = prts.get("latestId")
        if not isinstance(latest_id, int) or isinstance(latest_id, bool) or latest_id < 0:
            raise ValueError("sourceVersion.prts.latestId 非法")
        res_version = prts.get("resVersion")
        if not isinstance(res_version, str) or not res_version:
            raise ValueError("sourceVersion.prts.resVersion 非法")
    missing = catalog.get("missing")
    if not isinstance(missing, list):
        raise ValueError("missing 必须是数组")
    ids: list[str] = []
    for item in missing:
        if not isinstance(item, dict) or "path" in item:
            raise ValueError("missing 条目只允许 id 与 frequency")
        identity = item.get("id")
        frequency = item.get("frequency")
        if not isinstance(identity, str) or not identity:
            raise ValueError("missing 条目缺少 id")
        if isinstance(frequency, bool) or not isinstance(frequency, int) or frequency <= 0:
            raise ValueError(f"missing {identity} frequency 非法")
        ids.append(identity)
    if ids != sorted(ids) or len(ids) != len(set(ids)):
        raise ValueError("missing 未排序或存在重复 id")


def serialize_catalog(catalog: dict[str, object]) -> bytes:
    data = canonical_json(catalog)
    if len(data) > MAX_BYTES:
        raise ValueError(f"cg_catalog 超过 5 MiB：{len(data)} 字节")
    return data


def write_catalog(
    *,
    assets_root: str | Path,
    out: str | Path,
    online_ids: set[str] | None = None,
    prts_version: dict[str, object] | None = None,
) -> tuple[dict[str, object], int]:
    catalog = build_catalog(
        assets_root,
        online_ids=online_ids,
        prts_version=prts_version,
    )
    validate_catalog(catalog, assets_root)
    data = serialize_catalog(catalog)
    out_path = Path(out)
    ensure_dir(out_path.parent)
    out_path.write_bytes(data)
    return catalog, len(data)


def select_check_ids(
    local_ids: Iterable[str],
    online_only_ids: Iterable[str],
    *,
    local_count: int = CHECK_LOCAL_SAMPLE,
    online_count: int = CHECK_ONLINE_ONLY_SAMPLE,
) -> list[str]:
    """确定性抽样：先取排序后的本地 id，再取排序后的 online-only id。"""
    local_sorted = sorted(set(local_ids))
    online_sorted = sorted(set(online_only_ids))
    picked = local_sorted[:local_count] + online_sorted[:online_count]
    if len(picked) < local_count + online_count:
        seen = set(picked)
        for cg_id in online_sorted[online_count:] + local_sorted[local_count:]:
            if len(picked) >= local_count + online_count:
                break
            if cg_id not in seen:
                picked.append(cg_id)
                seen.add(cg_id)
    return picked


def _default_probe(url: str) -> tuple[int, str, int]:
    headers = {"User-Agent": USER_AGENT, "Accept": "image/png,*/*"}
    try:
        request = urllib.request.Request(url, method="HEAD", headers=headers)
        _LIMITER.wait()
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
            content_type = response.headers.get("Content-Type", "")
            length = response.headers.get("Content-Length")
            size = int(length) if length is not None and length.isdigit() else 0
            return int(response.status), content_type, size
    except urllib.error.HTTPError as error:
        if error.code not in {405, 501}:
            return int(error.code), "", 0
    except urllib.error.URLError:
        pass

    headers["Range"] = "bytes=0-15"
    request = urllib.request.Request(url, headers=headers)
    _LIMITER.wait()
    try:
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
            body = response.read()
            content_range = response.headers.get("Content-Range", "")
            match = re.search(r"/(\d+)$", content_range)
            size = int(match.group(1)) if match else len(body)
            return (
                int(response.status),
                response.headers.get("Content-Type", ""),
                size,
            )
    except urllib.error.HTTPError as error:
        return int(error.code), "", 0


def build_online_check(
    entries: Iterable[dict[str, object]], *, probe: Probe | None = None
) -> dict[str, object]:
    probe = probe or _default_probe
    checks: list[dict[str, object]] = []
    failures: list[str] = []
    for entry in entries:
        identity = str(entry["id"])
        url = str(entry["url"])
        status, content_type, size = probe(url)
        media_type = content_type.split(";", 1)[0].strip().lower()
        checks.append(
            {
                "id": identity,
                "availability": entry["availability"],
                "url": url,
                "status": int(status),
                "type": content_type,
                "bytes": int(size),
            }
        )
        if int(status) not in {200, 206} or media_type != "image/png":
            failures.append(f"{identity}: status={status} type={content_type!r}")
    if failures:
        raise ValueError("在线 CG 实测失败：" + "; ".join(failures))
    return {"schemaVersion": ONLINE_CHECK_SCHEMA_VERSION, "checks": checks}


def write_online_check(
    *,
    out: str | Path,
    entries: Iterable[dict[str, object]],
    probe: Probe | None = None,
) -> tuple[dict[str, object], int]:
    payload = build_online_check(entries, probe=probe)
    data = canonical_json(payload)
    out_path = Path(out)
    ensure_dir(out_path.parent)
    out_path.write_bytes(data)
    return payload, len(data)


def _default_assets_root() -> Path:
    return repo_root() / DEFAULT_ASSETS_ROOT


def _default_out() -> Path:
    return repo_root() / DEFAULT_OUT


def _default_check_out() -> Path:
    return repo_root() / DEFAULT_CHECK_OUT


def _default_cache_dir() -> Path:
    return repo_root() / DEFAULT_CACHE_DIR


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CG 目录全表（本地 + PRTS 在线）")
    parser.add_argument("--assets-root", default=str(_default_assets_root()))
    parser.add_argument("--out", default=str(_default_out()))
    parser.add_argument("--check-out", default=str(_default_check_out()))
    parser.add_argument("--cache-dir", default=str(_default_cache_dir()))
    parser.add_argument(
        "--offline",
        action="store_true",
        help="不访问网络，只生成本地部分（不追加线上字段）",
    )
    parser.add_argument(
        "--skip-online-check",
        action="store_true",
        help="不写 cg_online_check.json",
    )
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="忽略 reference/prts_cache/ 缓存，重新抓取线上清单",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)

    online_ids: set[str] | None = None
    prts_version: dict[str, object] | None = None
    if args.offline:
        catalog, size = write_catalog(
            assets_root=args.assets_root,
            out=args.out,
        )
    else:
        prts_version = fetch_prts_version(
            cache_dir=args.cache_dir, refresh=args.refresh
        )
        online_ids = fetch_online_ids(
            cache_dir=args.cache_dir, refresh=args.refresh
        )
        catalog, size = write_catalog(
            assets_root=args.assets_root,
            out=args.out,
            online_ids=online_ids,
            prts_version=prts_version,
        )

    cgs = catalog["cgs"]
    missing = catalog["missing"]
    assert isinstance(cgs, dict)
    assert isinstance(missing, list)
    with_nearby = sum(
        1
        for entry in cgs.values()
        if isinstance(entry, dict) and entry.get("nearbyCharacters")
    )
    local_ids = [
        cg_id
        for cg_id, entry in cgs.items()
        if isinstance(entry, dict) and entry.get("availability") != "online-only"
    ]
    online_only_ids = [
        cg_id
        for cg_id, entry in cgs.items()
        if isinstance(entry, dict) and entry.get("availability") == "online-only"
    ]
    source = catalog["sourceVersion"]
    assert isinstance(source, dict)
    print(f"cg_catalog: {args.out} ({size} B)")
    print(
        f"files: {source['imageFileCount']} bytes: {source['imageBytes']} "
        f"cgs: {len(cgs)} local: {len(local_ids)} "
        f"online-only: {len(online_only_ids)} missing: {len(missing)} "
        f"withNearby: {with_nearby}"
    )

    if online_ids is not None and not args.skip_online_check:
        check_ids = select_check_ids(local_ids, online_only_ids)
        entries = []
        for cg_id in check_ids:
            entry = cgs[cg_id]
            assert isinstance(entry, dict)
            entries.append(
                {
                    "id": cg_id,
                    "availability": entry.get("availability", "local+online"),
                    "url": online_url(cg_id),
                }
            )
        payload, check_size = write_online_check(
            out=args.check_out, entries=entries
        )
        checks = payload["checks"]
        assert isinstance(checks, list)
        print(
            f"cg_online_check: {args.check_out} ({check_size} B, "
            f"{len(checks)} urls)"
        )
        for check in checks:
            if isinstance(check, dict):
                print(
                    f"  {check.get('id')} [{check.get('availability')}]: "
                    f"{check.get('status')} {check.get('type')} {check.get('bytes')} B"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
