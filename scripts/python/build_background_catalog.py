"""背景目录全表：本地 ``reference/game_assets`` + 线上 PRTS 背景清单。

本地部分只读 ``4_visual_assets/bg`` 与 ``1_stories``：逐图读取 Pillow 原始宽高，
按缩样灰度 ``mean/std`` 区分 ``scene`` / ``solid``；再统计剧本
``[Background(image=...)]`` 与 ``[bgeffect]`` 的引用频次和章节文件。

线上部分只访问 ``torappu.prts.wiki``：``assets/avg/background.json`` 与
``api/v1/story-resources/explore`` 的并集给出全部背景 id，本地不存在的条目
按 ``online-only`` 追加，不伪造路径与宽高。原始响应缓存到
``reference/prts_cache/``（默认不刷新，``--refresh`` 才重新抓取）。

输出不含时间戳，重复运行（同一缓存）字节一致。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path
from typing import Callable, Iterable, Iterator

import argparse
import json
import re
import time
import urllib.error
import urllib.request

from PIL import Image, ImageStat

from arkpipe.index_build import canonical_json
from arkpipe.normalize import normalize_id
from arkpipe.paths import ensure_dir, repo_root
from arkpipe.story_scan import (
    iter_commands,
    iter_story_files,
    parse_args,
    read_text,
)

SCHEMA_VERSION = 1
ONLINE_CHECK_SCHEMA_VERSION = 1
BG_REL = Path("4_visual_assets") / "bg"
STORIES_REL = Path("1_stories")
DEFAULT_ASSETS_ROOT = Path("reference") / "game_assets"
DEFAULT_OUT = Path("data") / "generated" / "background_catalog.json"
DEFAULT_CHECK_OUT = Path("data") / "checks" / "background_online_check.json"
DEFAULT_CACHE_DIR = Path("reference") / "prts_cache"

MAX_BYTES = 5 * 1024 * 1024
THUMB_SIZE = 64
SOLID_STD = 3.0
SOLID_MEAN = 8.0

PRTS_BASE = "https://torappu.prts.wiki"
PRTS_SOURCE = "prts-online"
BACKGROUND_JSON_URL = f"{PRTS_BASE}/assets/avg/background.json"
EXPLORE_URL = f"{PRTS_BASE}/api/v1/story-resources/explore"
VERSION_URL = f"{PRTS_BASE}/api/v1/version"
ONLINE_TEMPLATE = f"{PRTS_BASE}/assets/avg/background/{{id}}.png"
EXPLORE_PAGE_SIZE = 500
EXPLORE_MAX_PAGES = 100
MIN_REQUEST_INTERVAL = 0.5
REQUEST_TIMEOUT = 60
USER_AGENT = "ST-Ark-StoryPlayer/0.1 (background-catalog)"

CHECK_LOCAL_SAMPLE = 3
CHECK_ONLINE_ONLY_SAMPLE = 2

IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp"})
BACKGROUND_COMMANDS = frozenset({"background", "backgroundtween"})
BGEFFECT_COMMANDS = frozenset({"bgeffect"})
_IMAGE_KEYS = ("image", "bg", "id", "name")
_S_PREFIX_RE = re.compile(r"^[sS]_")

Fetch = Callable[[str], bytes]
Probe = Callable[[str], tuple[int, str, int]]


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


def background_id_from_filename(filename: str) -> str:
    """文件名去扩展名与 ``S_`` 前缀后归一为 id。"""
    stem = Path(filename).stem
    return normalize_id(_S_PREFIX_RE.sub("", stem))


def online_url(bg_id: str) -> str:
    return ONLINE_TEMPLATE.format(id=bg_id)


def _image_kind(path: Path) -> tuple[int, int, str]:
    with Image.open(path) as image:
        width, height = image.size
        gray = image.convert("L")
        small = gray.resize((THUMB_SIZE, THUMB_SIZE), Image.Resampling.BILINEAR)
        stats = ImageStat.Stat(small)
        mean = float(stats.mean[0])
        std = float(stats.stddev[0])
    kind = "solid" if std < SOLID_STD or mean < SOLID_MEAN else "scene"
    return int(width), int(height), kind


def iter_background_images(
    assets_root: Path,
) -> Iterator[tuple[str, str, str, Path]]:
    """产出 ``(id, 相对 game_assets 路径, 目录组, 绝对路径)``，按路径稳定排序。"""
    bg_root = assets_root / BG_REL
    if not bg_root.is_dir():
        return
    files = sorted(
        (
            path
            for path in bg_root.rglob("*")
            if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
        ),
        key=lambda path: path.relative_to(assets_root).as_posix().lower(),
    )
    for path in files:
        bg_id = background_id_from_filename(path.name)
        if not bg_id:
            continue
        rel = path.relative_to(assets_root).as_posix()
        group = path.parent.relative_to(bg_root).as_posix()
        yield bg_id, rel, group, path


def _background_arg(args_text: str) -> str:
    args = parse_args(args_text)
    for key in _IMAGE_KEYS:
        value = args.get(key)
        if value:
            return value
    return ""


def _bgeffect_arg(args_text: str) -> str:
    """``$`` 前缀是效果/变量引用，不是背景 id，直接跳过。"""
    args = parse_args(args_text)
    for key in _IMAGE_KEYS:
        value = args.get(key)
        if value and not value.startswith("$"):
            return value
    return ""


def iter_story_background_refs(stories_root: Path) -> Iterator[tuple[str, str]]:
    """产出 ``(章节文件相对路径, 背景 id)``；同一行多次引用按出现顺序。"""
    for path in iter_story_files(stories_root):
        rel = path.relative_to(stories_root).as_posix()
        text = read_text(path)
        if not text:
            continue
        for line in text.splitlines():
            if "[" not in line:
                continue
            for command in iter_commands(line):
                name = command.name.lower()
                if name in BACKGROUND_COMMANDS:
                    value = _background_arg(command.args)
                elif name in BGEFFECT_COMMANDS:
                    value = _bgeffect_arg(command.args)
                else:
                    continue
                bg_id = normalize_id(value)
                if bg_id:
                    yield rel, bg_id


def collect_references(
    stories_root: Path,
) -> tuple[dict[str, Counter[str]], Counter[str]]:
    """``{id: {章节: 次数}}`` 与 ``{id: 总次数}``。"""
    chapters: dict[str, Counter[str]] = defaultdict(Counter)
    totals: Counter[str] = Counter()
    for rel, bg_id in iter_story_background_refs(stories_root):
        chapters[bg_id][rel] += 1
        totals[bg_id] += 1
    return dict(chapters), totals


def _default_fetch(url: str) -> bytes:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, "Accept": "*/*"},
    )
    _LIMITER.wait()
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        return response.read()


def _cached_fetch(
    url: str,
    cache_path: Path,
    *,
    refresh: bool,
    fetch: Fetch,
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


def _background_json_ids(payload: object) -> set[str]:
    if not isinstance(payload, dict):
        raise ValueError("background.json 必须是对象")
    return {key for key in payload if isinstance(key, str) and key}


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
        bg_id = resource.get("id")
        if isinstance(bg_id, str) and bg_id:
            ids.add(bg_id)
    page_count = payload.get("pageCount")
    if not isinstance(page_count, int) or isinstance(page_count, bool) or page_count < 1:
        page_count = 1
    return ids, page_count


def parse_online_ids(
    background_payload: object,
    explore_payloads: Iterable[object],
) -> set[str]:
    """``background.json`` 与 explore 全部分页的 id 并集。"""
    ids = _background_json_ids(background_payload)
    for payload in explore_payloads:
        page_ids, _ = _explore_page_ids(payload)
        ids |= page_ids
    return ids


def fetch_prts_version(
    *,
    cache_dir: str | Path,
    refresh: bool = False,
    fetch: Fetch | None = None,
) -> dict[str, object]:
    fetch = fetch or _default_fetch
    root = Path(cache_dir)
    data = _cached_fetch(
        VERSION_URL,
        root / "version.json",
        refresh=refresh,
        fetch=fetch,
    )
    return parse_prts_version(_load_json(data, VERSION_URL))


def fetch_online_ids(
    *,
    cache_dir: str | Path,
    refresh: bool = False,
    fetch: Fetch | None = None,
) -> set[str]:
    fetch = fetch or _default_fetch
    root = Path(cache_dir)
    background = _load_json(
        _cached_fetch(
            BACKGROUND_JSON_URL,
            root / "background.json",
            refresh=refresh,
            fetch=fetch,
        ),
        BACKGROUND_JSON_URL,
    )
    explore_payloads: list[object] = []
    page = 1
    while page <= EXPLORE_MAX_PAGES:
        url = f"{EXPLORE_URL}?type=background&pageSize={EXPLORE_PAGE_SIZE}&page={page}"
        payload = _load_json(
            _cached_fetch(
                url,
                root / f"explore_background_{page}.json",
                refresh=refresh,
                fetch=fetch,
            ),
            url,
        )
        explore_payloads.append(payload)
        _, page_count = _explore_page_ids(payload)
        if page >= page_count:
            break
        page += 1
    return parse_online_ids(background, explore_payloads)


def build_catalog(
    assets_root: str | Path,
    *,
    online_ids: set[str] | None = None,
    prts_version: dict[str, object] | None = None,
) -> dict[str, object]:
    root = Path(assets_root)
    chapter_refs, totals = collect_references(root / STORIES_REL)

    backgrounds: dict[str, dict[str, object]] = {}
    for bg_id, rel, group, path in iter_background_images(root):
        if bg_id in backgrounds:
            continue
        width, height, kind = _image_kind(path)
        backgrounds[bg_id] = {
            "path": rel,
            "width": width,
            "height": height,
            "kind": kind,
            "group": group,
            "frequency": int(totals.get(bg_id, 0)),
            "chapters": sorted(chapter_refs.get(bg_id, {})),
        }

    missing = [
        {"id": bg_id, "frequency": int(count)}
        for bg_id, count in sorted(totals.items())
        if bg_id not in backgrounds
    ]

    source_version: dict[str, object] = {"bgDirCount": len(backgrounds)}
    catalog: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "sourceVersion": source_version,
    }

    if online_ids is not None:
        online = {bg_id for bg_id in online_ids if bg_id}
        for bg_id, entry in backgrounds.items():
            if bg_id in online:
                entry["online"] = online_url(bg_id)
                entry["availability"] = "local+online"
            else:
                entry["availability"] = "local"
        for bg_id in sorted(online):
            if bg_id in backgrounds:
                continue
            backgrounds[bg_id] = {
                "online": online_url(bg_id),
                "availability": "online-only",
                "kind": "unknown",
                "width": None,
                "height": None,
                "source": PRTS_SOURCE,
            }
        catalog["onlineRules"] = {
            "template": ONLINE_TEMPLATE,
            "source": PRTS_SOURCE,
        }
        if prts_version is not None:
            source_version["prts"] = dict(prts_version)

    catalog["backgrounds"] = {
        bg_id: backgrounds[bg_id] for bg_id in sorted(backgrounds)
    }
    catalog["missing"] = missing
    return catalog


def _validate_online_url(bg_id: str, entry: dict[str, object]) -> None:
    online = entry.get("online")
    if not isinstance(online, str) or online != online_url(bg_id):
        raise ValueError(f"{bg_id} online 非法：{online!r}")


def validate_catalog(catalog: dict[str, object], assets_root: str | Path) -> None:
    """校验契约与死链：本地条目 path 必须存在，线上条目不得带 path。"""
    root = Path(assets_root)
    backgrounds = catalog.get("backgrounds")
    if not isinstance(backgrounds, dict):
        raise ValueError("backgrounds 必须是对象")
    for bg_id, entry in backgrounds.items():
        if not isinstance(entry, dict):
            raise ValueError(f"{bg_id} 条目不是对象")
        availability = entry.get("availability")
        if availability not in {None, "local", "local+online", "online-only"}:
            raise ValueError(f"{bg_id} availability 非法：{availability!r}")

        if availability == "online-only":
            if "path" in entry:
                raise ValueError(f"{bg_id} online-only 不得带 path")
            _validate_online_url(bg_id, entry)
            if entry.get("kind") != "unknown":
                raise ValueError(f"{bg_id} online-only kind 必须为 unknown")
            if entry.get("width") is not None or entry.get("height") is not None:
                raise ValueError(f"{bg_id} online-only 宽高必须为 null")
            if entry.get("source") != PRTS_SOURCE:
                raise ValueError(f"{bg_id} online-only source 非法")
            continue

        rel = entry.get("path")
        if not isinstance(rel, str) or not rel:
            raise ValueError(f"{bg_id} 缺少 path")
        if not (root / rel).is_file():
            raise ValueError(f"{bg_id} 死链：{rel}")
        kind = entry.get("kind")
        if kind not in {"scene", "solid"}:
            raise ValueError(f"{bg_id} kind 非法：{kind!r}")
        width = entry.get("width")
        height = entry.get("height")
        if not isinstance(width, int) or isinstance(width, bool) or width <= 0:
            raise ValueError(f"{bg_id} width 非法：{width!r}")
        if not isinstance(height, int) or isinstance(height, bool) or height <= 0:
            raise ValueError(f"{bg_id} height 非法：{height!r}")
        chapters = entry.get("chapters")
        if not isinstance(chapters, list) or chapters != sorted(chapters):
            raise ValueError(f"{bg_id} chapters 未排序")
        if availability == "local+online":
            _validate_online_url(bg_id, entry)

    missing = catalog.get("missing")
    if not isinstance(missing, list):
        raise ValueError("missing 必须是数组")
    for item in missing:
        if not isinstance(item, dict) or "path" in item:
            raise ValueError("missing 条目只允许 id 与 frequency")

    rules = catalog.get("onlineRules")
    if rules is not None:
        if not isinstance(rules, dict):
            raise ValueError("onlineRules 必须是对象")
        if rules.get("template") != ONLINE_TEMPLATE:
            raise ValueError("onlineRules.template 非法")
        if rules.get("source") != PRTS_SOURCE:
            raise ValueError("onlineRules.source 非法")
        version = catalog.get("sourceVersion")
        if not isinstance(version, dict):
            raise ValueError("sourceVersion 必须是对象")
        prts = version.get("prts")
        if not isinstance(prts, dict):
            raise ValueError("sourceVersion.prts 缺失")
        latest_id = prts.get("latestId")
        if not isinstance(latest_id, int) or isinstance(latest_id, bool) or latest_id < 0:
            raise ValueError("sourceVersion.prts.latestId 非法")
        res_version = prts.get("resVersion")
        if not isinstance(res_version, str) or not res_version:
            raise ValueError("sourceVersion.prts.resVersion 非法")


def serialize_catalog(catalog: dict[str, object]) -> bytes:
    data = canonical_json(catalog)
    if len(data) > MAX_BYTES:
        raise ValueError(f"background_catalog 超过 5 MiB：{len(data)} 字节")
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
        for bg_id in online_sorted[online_count:] + local_sorted[local_count:]:
            if len(picked) >= local_count + online_count:
                break
            if bg_id not in seen:
                picked.append(bg_id)
                seen.add(bg_id)
    return picked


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


def build_online_check(
    ids: Iterable[str],
    *,
    probe: Probe | None = None,
) -> dict[str, object]:
    probe = probe or _default_probe
    checks: list[dict[str, object]] = []
    failures: list[str] = []
    for bg_id in ids:
        url = online_url(bg_id)
        status, content_type, size = probe(url)
        media_type = content_type.split(";", 1)[0].strip().lower()
        checks.append(
            {
                "id": bg_id,
                "url": url,
                "status": int(status),
                "type": content_type,
                "bytes": int(size),
            }
        )
        if int(status) != 200 or media_type != "image/png":
            failures.append(f"{bg_id}: status={status} type={content_type!r}")
    if failures:
        raise ValueError("在线背景实测失败：" + "; ".join(failures))
    return {"schemaVersion": ONLINE_CHECK_SCHEMA_VERSION, "checks": checks}


def write_online_check(
    *,
    out: str | Path,
    ids: Iterable[str],
    probe: Probe | None = None,
) -> tuple[dict[str, object], int]:
    payload = build_online_check(ids, probe=probe)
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
    parser = argparse.ArgumentParser(description="背景目录全表（本地 + PRTS 在线）")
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
        help="不写 background_online_check.json",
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
            cache_dir=args.cache_dir,
            refresh=args.refresh,
        )
        online_ids = fetch_online_ids(
            cache_dir=args.cache_dir,
            refresh=args.refresh,
        )
        catalog, size = write_catalog(
            assets_root=args.assets_root,
            out=args.out,
            online_ids=online_ids,
            prts_version=prts_version,
        )

    backgrounds = catalog["backgrounds"]
    missing = catalog["missing"]
    assert isinstance(backgrounds, dict)
    assert isinstance(missing, list)
    solid = sum(
        1
        for entry in backgrounds.values()
        if isinstance(entry, dict) and entry.get("kind") == "solid"
    )
    referenced = sum(
        1
        for entry in backgrounds.values()
        if isinstance(entry, dict) and int(entry.get("frequency", 0)) > 0
    )
    local_ids = [
        bg_id
        for bg_id, entry in backgrounds.items()
        if isinstance(entry, dict) and entry.get("availability") != "online-only"
    ]
    online_only_ids = [
        bg_id
        for bg_id, entry in backgrounds.items()
        if isinstance(entry, dict) and entry.get("availability") == "online-only"
    ]
    print(f"background_catalog: {args.out} ({size} B)")
    print(
        "images: "
        f"{len(backgrounds)} local: {len(local_ids)} online-only: {len(online_only_ids)} "
        f"solid: {solid} referenced: {referenced} missing: {len(missing)}"
    )

    if online_ids is not None and not args.skip_online_check:
        check_ids = select_check_ids(local_ids, online_only_ids)
        payload, check_size = write_online_check(
            out=args.check_out,
            ids=check_ids,
        )
        checks = payload["checks"]
        assert isinstance(checks, list)
        print(
            f"background_online_check: {args.check_out} ({check_size} B, "
            f"{len(checks)} urls)"
        )
        for check in checks:
            if isinstance(check, dict):
                print(
                    f"  {check.get('id')}: {check.get('status')} "
                    f"{check.get('type')} {check.get('bytes')} B"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
