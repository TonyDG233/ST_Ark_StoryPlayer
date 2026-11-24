"""PRTS 增量同步：版本探测 → manifest 差分 → 增量队列（默认不改大表）。

默认只写两个纯派生文件：

- ``data/generated/source-version.json``：同步状态机（最新版本、本地基线、计数、
  失败时的 ``lastError``）；
- ``data/checks/sync_queue.json``：仅记录新增/变更的 ``avg/characters``、
  ``avg/backgrounds``、``avg/images``、``audio`` bundle，不直接改写任何大表。

``--merge`` 才会按受影响类别调用现有 builder 的入口（现有 builder 本身是全量重建，
因此默认关闭；失败时不推进本地基线）。

在线只访问 ``torappu.prts.wiki``；请求串行、相邻至少 ``MIN_INTERVAL`` 秒
（≤2 req/s），并发 1。原始响应缓存在 ``reference/prts_cache/``（整目录
gitignore），``--offline`` 只读缓存，``--refresh`` 忽略缓存重抓。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Mapping
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time

from arkpipe.paths import ensure_dir, iso_timestamp, repo_root

SCHEMA_VERSION = 1
PRTS_BASE = "https://torappu.prts.wiki"
VERSION_URL = f"{PRTS_BASE}/api/v1/version"
VERSION_DETAIL_URL = f"{PRTS_BASE}/api/v1/version/{{id}}"
INDEX_URLS: dict[str, str] = {
    "character": f"{PRTS_BASE}/assets/avg/character.json",
    "background": f"{PRTS_BASE}/assets/avg/background.json",
}
CATEGORY_PREFIXES: tuple[tuple[str, str], ...] = (
    ("avg/characters/", "characters"),
    ("avg/backgrounds/", "backgrounds"),
    ("avg/images/", "images"),
    ("audio/", "audio"),
)
CATEGORY_ORDER = ("characters", "backgrounds", "images", "audio")

DEFAULT_STATE = Path("data") / "generated" / "source-version.json"
DEFAULT_QUEUE = Path("data") / "checks" / "sync_queue.json"
DEFAULT_CACHE = Path("reference") / "prts_cache"
ETAG_CACHE_NAME = "sync_etags.json"

MIN_INTERVAL = 0.5
REQUEST_TIMEOUT = 60.0
USER_AGENT = "ST-Ark-StoryPlayer/0.1 (prts-sync)"

BUILDER_SCRIPTS: dict[str, str] = {
    "characters": "build_character_catalog.py",
    "backgrounds": "build_background_catalog.py",
    "audio": "build_audio_catalog.py",
}

Headers = Mapping[str, str]
Fetch = Callable[[str, Mapping[str, str]], tuple[int, Mapping[str, str], bytes]]
MergeRunner = Callable[[list[str]], None]


class SyncError(RuntimeError):
    """同步过程中可预期的失败（网络、缓存缺失、契约不符）。"""


@dataclass(frozen=True)
class SyncConfig:
    state_path: Path
    queue_path: Path
    cache_dir: Path
    base_url: str = PRTS_BASE
    offline: bool = False
    refresh: bool = False
    dry_run: bool = False
    merge: bool = False
    timeout: float = REQUEST_TIMEOUT
    min_interval: float = MIN_INTERVAL
    now: str | None = None

    @property
    def version_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/api/v1/version"

    @property
    def detail_url_template(self) -> str:
        return f"{self.base_url.rstrip('/')}/api/v1/version/{{id}}"

    @property
    def index_urls(self) -> dict[str, str]:
        base = self.base_url.rstrip("/")
        return {
            "character": f"{base}/assets/avg/character.json",
            "background": f"{base}/assets/avg/background.json",
        }


@dataclass(frozen=True)
class SyncOutcome:
    status: str
    exit_code: int
    message: str
    report: dict[str, object]


class _RateLimiter:
    """≤2 req/s：两次真实网络请求之间至少间隔 ``min_interval`` 秒。"""

    def __init__(self, min_interval: float = MIN_INTERVAL) -> None:
        self._min_interval = max(MIN_INTERVAL, min_interval)
        self._last = 0.0

    def wait(self) -> None:
        delay = self._min_interval - (time.monotonic() - self._last)
        if delay > 0:
            time.sleep(delay)
        self._last = time.monotonic()


def _resolve(path: str | Path) -> Path:
    candidate = Path(path)
    return candidate if candidate.is_absolute() else repo_root() / candidate


def _display(path: str | Path) -> str:
    candidate = Path(path)
    try:
        return candidate.resolve().relative_to(repo_root()).as_posix()
    except (OSError, ValueError):
        return candidate.name


def _serialize_json(payload: object, *, sort_keys: bool = True) -> bytes:
    text = json.dumps(
        payload, ensure_ascii=False, sort_keys=sort_keys, indent=2
    )
    return (text + "\n").encode("utf-8")


def _atomic_write(path: Path, data: bytes) -> None:
    try:
        ensure_dir(path.parent)
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_bytes(data)
        os.replace(temporary, path)
    except OSError as error:
        raise SyncError(f"写入 {_display(path)} 失败：{error}") from error


def _read_json(path: Path) -> object | None:
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _header(headers: Headers, name: str) -> str | None:
    lowered = name.lower()
    for key, value in headers.items():
        if key.lower() == lowered:
            return value
    return None


def _default_fetch_factory(config: SyncConfig) -> Fetch:
    limiter = _RateLimiter(config.min_interval)

    def fetch(url: str, headers: Mapping[str, str]) -> tuple[int, Headers, bytes]:
        merged = {"User-Agent": USER_AGENT, "Accept": "*/*"}
        merged.update(headers)
        request = Request(url, headers=merged)
        limiter.wait()
        try:
            with urlopen(request, timeout=config.timeout) as response:
                return (
                    int(response.status),
                    dict(response.headers),
                    response.read(),
                )
        except HTTPError as error:
            return int(error.code), dict(error.headers or {}), b""

    return fetch


def _request_json(config: SyncConfig, fetch: Fetch, url: str) -> object:
    try:
        status, _headers, body = fetch(
            url, {"User-Agent": USER_AGENT, "Accept": "application/json"}
        )
    except (OSError, URLError) as error:
        raise SyncError(f"请求 {url} 失败：{error}") from error
    if status != 200:
        raise SyncError(f"请求 {url} 返回 HTTP {status}")
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SyncError(f"{url} 不是合法 JSON：{error}") from error


def parse_version_entries(payload: object) -> list[dict[str, object]]:
    """把 ``/api/v1/version`` 归一成按 ``id`` 升序的版本列表。"""
    if isinstance(payload, Mapping):
        candidates: object = (
            payload.get("versions") or payload.get("items") or [payload]
        )
    else:
        candidates = payload
    if not isinstance(candidates, list):
        raise SyncError("version 响应不是数组")
    entries: list[dict[str, object]] = []
    for item in candidates:
        if not isinstance(item, Mapping):
            continue
        raw_id = item.get("id")
        res_version = item.get("resVersion")
        client_version = item.get("clientVersion")
        if (
            not isinstance(raw_id, int)
            or isinstance(raw_id, bool)
            or not isinstance(res_version, str)
            or not res_version
            or not isinstance(client_version, str)
            or not client_version
        ):
            continue
        entries.append(
            {
                "id": raw_id,
                "clientVersion": client_version,
                "resVersion": res_version,
            }
        )
    if not entries:
        raise SyncError("version 响应没有可用条目（需要 id/clientVersion/resVersion）")
    entries.sort(key=lambda entry: int(entry["id"]))
    return entries


def _valid_manifest(payload: object) -> dict[str, object] | None:
    if not isinstance(payload, Mapping):
        return None
    bundles = payload.get("bundles")
    if not isinstance(bundles, Mapping):
        return None
    for name, item in bundles.items():
        if not isinstance(name, str) or not name or not isinstance(item, Mapping):
            return None
    return dict(payload)


def decode_hot_update(payload: object) -> dict[str, object]:
    """解码 ``hotUpdateList``（字符串或对象）为 manifest 快照。

    只保留 ``manifestName``/``manifestVersion`` 与每个 bundle 的 ``md5``/
    ``totalSize``。``abInfos[].hash`` 是整包版本号（同版本所有条目相同），不能用
    来判断单包变更，因此不入快照。
    """
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except json.JSONDecodeError as error:
            raise SyncError(f"hotUpdateList 不是合法 JSON：{error}") from error
    if not isinstance(payload, Mapping):
        raise SyncError("hotUpdateList 必须是对象")
    raw_bundles = payload.get("abInfos")
    if not isinstance(raw_bundles, list):
        raise SyncError("hotUpdateList 缺少 abInfos 数组")
    bundles: dict[str, dict[str, object]] = {}
    for item in raw_bundles:
        if not isinstance(item, Mapping):
            continue
        name = item.get("name")
        if not isinstance(name, str) or not name:
            continue
        raw_md5 = item.get("md5")
        md5 = raw_md5 if isinstance(raw_md5, str) and raw_md5 else None
        raw_size = item.get("totalSize")
        total_size = (
            raw_size
            if isinstance(raw_size, int)
            and not isinstance(raw_size, bool)
            and raw_size >= 0
            else None
        )
        bundles[name] = {"md5": md5, "totalSize": total_size}
    version_id = payload.get("versionId")
    manifest_name = payload.get("manifestName")
    manifest_version = payload.get("manifestVersion")
    return {
        "versionId": version_id if isinstance(version_id, str) else None,
        "manifestName": manifest_name if isinstance(manifest_name, str) else None,
        "manifestVersion": (
            manifest_version if isinstance(manifest_version, str) else None
        ),
        "bundles": bundles,
    }


def categorize_bundle(name: str) -> str | None:
    lowered = name.lower()
    for prefix, category in CATEGORY_PREFIXES:
        if lowered.startswith(prefix):
            return category
    return None


def _fingerprint(item: Mapping[str, object]) -> tuple[str, str]:
    """以内容 md5 判等；缺失时退回 totalSize（忽略同版本共享的 hash）。"""
    md5 = item.get("md5")
    if isinstance(md5, str) and md5:
        return ("md5", md5)
    size = item.get("totalSize")
    if isinstance(size, int) and not isinstance(size, bool) and size >= 0:
        return ("size", str(size))
    return ("none", "")


def diff_relevant_bundles(
    baseline: Mapping[str, object] | None,
    latest: Mapping[str, object] | None,
) -> tuple[list[dict[str, object]], dict[str, dict[str, int]]]:
    """只返回四类相关 bundle 的新增/变更；删除项不进队列。"""
    baseline_bundles: Mapping[str, object] = {}
    if isinstance(baseline, Mapping):
        candidate = baseline.get("bundles")
        if isinstance(candidate, Mapping):
            baseline_bundles = candidate
    latest_bundles: Mapping[str, object] = {}
    if isinstance(latest, Mapping):
        candidate = latest.get("bundles")
        if isinstance(candidate, Mapping):
            latest_bundles = candidate

    counts = {
        category: {"added": 0, "changed": 0} for category in CATEGORY_ORDER
    }
    entries: list[dict[str, object]] = []
    for name in sorted(latest_bundles):
        if not isinstance(name, str):
            continue
        category = categorize_bundle(name)
        if category is None:
            continue
        current = latest_bundles[name]
        if not isinstance(current, Mapping):
            continue
        previous = baseline_bundles.get(name)
        if previous is None:
            change = "added"
        elif not isinstance(previous, Mapping) or _fingerprint(previous) != _fingerprint(
            current
        ):
            change = "changed"
        else:
            continue
        entry: dict[str, object] = {
            "bundle": name,
            "category": category,
            "change": change,
        }
        md5 = current.get("md5")
        if isinstance(md5, str) and md5:
            entry["md5"] = md5
        if change == "changed" and isinstance(previous, Mapping):
            previous_md5 = previous.get("md5")
            if isinstance(previous_md5, str) and previous_md5:
                entry["previousMd5"] = previous_md5
        entries.append(entry)
        counts[category][change] += 1
    entries.sort(
        key=lambda entry: (
            CATEGORY_ORDER.index(str(entry["category"])),
            str(entry["bundle"]),
        )
    )
    return entries, counts


def manifest_category_counts(
    manifest: Mapping[str, object] | None,
) -> dict[str, int]:
    counts = {category: 0 for category in CATEGORY_ORDER}
    if not isinstance(manifest, Mapping):
        return counts
    bundles = manifest.get("bundles")
    if not isinstance(bundles, Mapping):
        return counts
    for name in bundles:
        if isinstance(name, str):
            category = categorize_bundle(name)
            if category is not None:
                counts[category] += 1
    return counts


def compute_assets_digest(manifest: Mapping[str, object] | None) -> str:
    """manifestName + 四类相关 bundle 的内容指纹；与队列/时间无关，可复算。"""
    hasher = hashlib.sha256()
    manifest_name = ""
    bundles: Mapping[str, object] = {}
    if isinstance(manifest, Mapping):
        raw_name = manifest.get("manifestName")
        if isinstance(raw_name, str):
            manifest_name = raw_name
        raw_bundles = manifest.get("bundles")
        if isinstance(raw_bundles, Mapping):
            bundles = raw_bundles
    hasher.update(f"manifest\0{manifest_name}\n".encode("utf-8"))
    for name in sorted(bundles):
        if not isinstance(name, str):
            continue
        if categorize_bundle(name) is None:
            continue
        item = bundles[name]
        if not isinstance(item, Mapping):
            continue
        kind, value = _fingerprint(item)
        hasher.update(f"{name}\0{kind}\0{value}\n".encode("utf-8"))
    return "sha256:" + hasher.hexdigest()


def _state_baseline(state: Mapping[str, object] | None) -> str | None:
    if not isinstance(state, Mapping):
        return None
    local = state.get("local")
    if isinstance(local, Mapping):
        baseline = local.get("baselineResVersion")
        if isinstance(baseline, str) and baseline:
            return baseline
    prts = state.get("prts")
    if isinstance(prts, Mapping):
        res_version = prts.get("resVersion")
        if isinstance(res_version, str) and res_version:
            return res_version
    return None


def _load_state(config: SyncConfig) -> dict[str, object] | None:
    if not config.state_path.is_file():
        return None
    payload = _read_json(config.state_path)
    if not isinstance(payload, Mapping):
        raise SyncError(f"状态文件不是 JSON 对象：{_display(config.state_path)}")
    return dict(payload)


def _try_load_state(config: SyncConfig) -> dict[str, object] | None:
    try:
        return _load_state(config)
    except SyncError:
        return None


def _load_versions(
    config: SyncConfig, fetch: Fetch
) -> tuple[list[dict[str, object]], str]:
    cache_path = config.cache_dir / "version.json"
    if config.offline:
        payload = _read_json(cache_path)
        if payload is None:
            raise SyncError(f"离线模式缺少版本缓存：{_display(cache_path)}")
        entries = parse_version_entries(payload)
        return entries, "cache"
    payload = _request_json(config, fetch, config.version_url)
    entries = parse_version_entries(payload)
    if not config.dry_run:
        _atomic_write(cache_path, _serialize_json(entries, sort_keys=False))
    return entries, "network"


def _load_manifest(
    config: SyncConfig,
    fetch: Fetch,
    entry: Mapping[str, object],
) -> tuple[dict[str, object], str]:
    res_version = entry.get("resVersion")
    if not isinstance(res_version, str) or not res_version:
        raise SyncError("版本条目缺少 resVersion")
    cache_path = config.cache_dir / f"manifest_{res_version}.json"
    if not config.refresh and cache_path.is_file():
        cached = _valid_manifest(_read_json(cache_path))
        if cached is not None:
            return cached, "cache"
        if config.offline:
            raise SyncError(f"离线模式 manifest 缓存损坏：{_display(cache_path)}")
    if config.offline:
        raise SyncError(f"离线模式缺少 manifest 缓存：{_display(cache_path)}")

    raw_id = entry.get("id")
    if not isinstance(raw_id, int) or isinstance(raw_id, bool):
        raise SyncError("版本条目缺少整数 id")
    url = config.detail_url_template.format(id=raw_id)
    payload = _request_json(config, fetch, url)
    if not isinstance(payload, Mapping):
        raise SyncError(f"{url} 响应不是对象")
    response_id = payload.get("id")
    if response_id is not None and response_id != raw_id:
        raise SyncError(f"{url} 返回 id={response_id}，期望 {raw_id}")
    response_res = payload.get("resVersion")
    if response_res is not None and response_res != res_version:
        raise SyncError(f"{url} 返回 resVersion={response_res}，期望 {res_version}")
    manifest = decode_hot_update(payload.get("hotUpdateList"))
    version_id = manifest.get("versionId")
    if isinstance(version_id, str) and version_id and version_id != res_version:
        raise SyncError(
            f"{url} hotUpdateList.versionId={version_id}，与 resVersion 不一致"
        )
    if not config.dry_run:
        _atomic_write(cache_path, _serialize_json(manifest))
    return manifest, "network"


def _load_etag_cache(config: SyncConfig) -> dict[str, dict[str, object]]:
    payload = _read_json(config.cache_dir / ETAG_CACHE_NAME)
    if not isinstance(payload, Mapping):
        return {}
    cache: dict[str, dict[str, object]] = {}
    for url, item in payload.items():
        if isinstance(url, str) and isinstance(item, Mapping):
            cache[url] = dict(item)
    return cache


def _check_indexes(
    config: SyncConfig, fetch: Fetch
) -> tuple[dict[str, dict[str, object]], dict[str, dict[str, object]], bool]:
    """对 character.json / background.json 发条件请求；304 视为未变更。"""
    etags = _load_etag_cache(config)
    reports: dict[str, dict[str, object]] = {}
    changed = False
    for name, url in config.index_urls.items():
        previous = etags.get(url)
        if config.offline:
            report: dict[str, object] = {
                "url": url,
                "status": "offline-skipped",
            }
            if previous is not None:
                report["etag"] = previous.get("etag")
            reports[name] = report
            continue

        headers: dict[str, str] = {"Accept": "application/json"}
        previous_etag = previous.get("etag") if previous is not None else None
        if (
            not config.refresh
            and isinstance(previous_etag, str)
            and previous_etag
        ):
            headers["If-None-Match"] = previous_etag
        try:
            status, response_headers, body = fetch(url, headers)
        except (OSError, URLError) as error:
            raise SyncError(f"索引请求 {url} 失败：{error}") from error
        if status == 304:
            report = {"url": url, "status": "not-modified"}
            if isinstance(previous_etag, str) and previous_etag:
                report["etag"] = previous_etag
            reports[name] = report
            continue
        if status != 200:
            raise SyncError(f"索引请求 {url} 返回 HTTP {status}")
        digest = "sha256:" + _sha256_hex(body)
        etag = _header(response_headers, "ETag")
        previous_digest = previous.get("sha256") if previous is not None else None
        status_label = "unchanged" if previous_digest == digest else "updated"
        report = {"url": url, "status": status_label, "sha256": digest}
        if etag:
            report["etag"] = etag
        reports[name] = report
        etags[url] = {"etag": etag, "sha256": digest}
        changed = True
    return reports, etags, changed


def _write_etag_cache(config: SyncConfig, etags: Mapping[str, object]) -> None:
    _atomic_write(
        config.cache_dir / ETAG_CACHE_NAME,
        _serialize_json(etags),
    )


def _write_state(config: SyncConfig, state: Mapping[str, object]) -> None:
    _atomic_write(config.state_path, _serialize_json(state, sort_keys=False))


def _record_failure(config: SyncConfig, message: str) -> None:
    if config.dry_run:
        return
    state = _try_load_state(config)
    if state is None:
        return
    state["lastError"] = message
    try:
        _write_state(config, state)
    except (OSError, SyncError):
        pass


def _run_merge(
    config: SyncConfig,
    categories: list[str],
    runner: MergeRunner | None,
) -> None:
    if runner is None:
        runner = _default_merge_runner
    try:
        runner(categories)
    except SyncError:
        raise
    except (OSError, subprocess.CalledProcessError) as error:
        raise SyncError(f"merge 失败：{error}") from error


def _default_merge_runner(categories: list[str]) -> None:
    scripts_dir = Path(__file__).resolve().parent
    for category in categories:
        script_name = BUILDER_SCRIPTS.get(category)
        if script_name is None:
            continue
        script = scripts_dir / script_name
        if not script.is_file():
            raise SyncError(f"缺少 builder：{_display(script)}")
        subprocess.run(
            [sys.executable, str(script)],
            check=True,
            cwd=str(repo_root()),
        )


def _queue_payload(
    *,
    now: str,
    initial: bool,
    baseline_entry: Mapping[str, object] | None,
    baseline_manifest: Mapping[str, object] | None,
    latest_entry: Mapping[str, object],
    latest_manifest: Mapping[str, object],
    entries: list[dict[str, object]],
    category_counts: dict[str, dict[str, int]],
    indexes: Mapping[str, dict[str, object]],
    digest: str,
    version_source: str,
) -> dict[str, object]:
    baseline_id = (
        baseline_entry.get("id") if isinstance(baseline_entry, Mapping) else None
    )
    baseline_res = (
        baseline_entry.get("resVersion")
        if isinstance(baseline_entry, Mapping)
        else None
    )
    baseline_manifest_name = (
        baseline_manifest.get("manifestName")
        if isinstance(baseline_manifest, Mapping)
        else None
    )
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": iso_timestamp(now),
        "initial": initial,
        "versionSource": version_source,
        "from": {
            "id": baseline_id,
            "resVersion": baseline_res,
            "manifestName": baseline_manifest_name,
        },
        "to": {
            "id": latest_entry.get("id"),
            "clientVersion": latest_entry.get("clientVersion"),
            "resVersion": latest_entry.get("resVersion"),
            "manifestName": latest_manifest.get("manifestName"),
            "manifestVersion": latest_manifest.get("manifestVersion"),
        },
        "counts": {
            "added": sum(item["added"] for item in category_counts.values()),
            "changed": sum(item["changed"] for item in category_counts.values()),
            "byCategory": category_counts,
        },
        "indexes": dict(indexes),
        "assetsDigest": digest,
        "queue": entries,
    }


def _source_version_payload(
    *,
    now: str,
    latest_entry: Mapping[str, object],
    counts: Mapping[str, int],
    digest: str,
) -> dict[str, object]:
    return {
        "schemaVersion": SCHEMA_VERSION,
        "indexBuiltAt": iso_timestamp(now),
        "prts": {
            "latestId": latest_entry.get("id"),
            "clientVersion": latest_entry.get("clientVersion"),
            "resVersion": latest_entry.get("resVersion"),
        },
        "local": {
            "baselineResVersion": latest_entry.get("resVersion"),
            "assetsDigest": digest,
        },
        "counts": {
            "characters": int(counts.get("characters", 0)),
            "backgrounds": int(counts.get("backgrounds", 0)),
            "audio": int(counts.get("audio", 0)),
            "images": int(counts.get("images", 0)),
        },
    }


def _print_indexes(indexes: Mapping[str, Mapping[str, object]]) -> None:
    for name in ("character", "background"):
        report = indexes.get(name)
        if isinstance(report, Mapping):
            print(f"[sync] etag {name}: {report.get('status')}")


def _sync_once(
    config: SyncConfig,
    fetch: Fetch,
    merge_runner: MergeRunner | None,
    started: float,
) -> SyncOutcome:
    entries, version_source = _load_versions(config, fetch)
    latest_entry = entries[-1]
    latest_res = latest_entry["resVersion"]
    print(
        "[sync] prts latest: "
        f"id={latest_entry['id']} clientVersion={latest_entry['clientVersion']} "
        f"resVersion={latest_res}"
    )

    state = _load_state(config)
    baseline_res = _state_baseline(state)
    latest_by_res = {
        entry["resVersion"]: entry for entry in entries if entry.get("resVersion")
    }

    if baseline_res == latest_res:
        if state is not None and "lastError" in state and not config.dry_run:
            state.pop("lastError", None)
            _write_state(config, state)
            print("[sync] cleared lastError")
        elapsed = int((time.perf_counter() - started) * 1000)
        print(
            f"[sync] zero-download: resVersion unchanged ({latest_res}); "
            "no manifest/asset fetch"
        )
        print(f"[sync] done in {elapsed}ms")
        return SyncOutcome(
            "zero-download",
            0,
            "zero-download",
            {
                "latest": dict(latest_entry),
                "baselineResVersion": baseline_res,
                "elapsedMs": elapsed,
            },
        )

    initial = baseline_res is None
    if initial:
        print("[sync] local baseline: none (initial)")
    else:
        print(f"[sync] local baseline: {baseline_res}")

    latest_manifest, latest_source = _load_manifest(config, fetch, latest_entry)
    baseline_entry: Mapping[str, object] | None = None
    baseline_manifest: Mapping[str, object] | None = None
    if not initial:
        baseline_entry = latest_by_res.get(str(baseline_res))
        if baseline_entry is None:
            raise SyncError(
                f"本地基线 {baseline_res} 不在官方版本列表中，无法定位差分"
            )
        baseline_manifest, _baseline_source = _load_manifest(
            config, fetch, baseline_entry
        )

    relevant_counts = manifest_category_counts(latest_manifest)
    entries_queue, category_counts = diff_relevant_bundles(
        baseline_manifest, latest_manifest
    )
    digest = compute_assets_digest(latest_manifest)
    print(
        "[sync] manifest: "
        f"{latest_manifest.get('manifestName')} "
        f"{latest_manifest.get('manifestVersion')} "
        f"bundles={len(latest_manifest.get('bundles', {}))} "
        f"relevant={sum(relevant_counts.values())}"
    )
    print(
        "[sync] assets: "
        f"added={sum(item['added'] for item in category_counts.values())} "
        f"changed={sum(item['changed'] for item in category_counts.values())} "
        f"byCategory={category_counts}"
    )

    index_reports, etags, etags_changed = _check_indexes(config, fetch)
    _print_indexes(index_reports)

    queue_payload = _queue_payload(
        now=config.now,
        initial=initial,
        baseline_entry=baseline_entry,
        baseline_manifest=baseline_manifest,
        latest_entry=latest_entry,
        latest_manifest=latest_manifest,
        entries=entries_queue,
        category_counts=category_counts,
        indexes=index_reports,
        digest=digest,
        version_source=version_source,
    )

    if config.dry_run:
        elapsed = int((time.perf_counter() - started) * 1000)
        print(
            f"[sync] dry-run: would queue {len(entries_queue)} entries -> "
            f"{_display(config.queue_path)} (不写任何文件)"
        )
        print(f"[sync] done in {elapsed}ms")
        return SyncOutcome(
            "dry-run",
            0,
            "dry-run",
            {
                "latest": dict(latest_entry),
                "baselineResVersion": baseline_res,
                "initial": initial,
                "queueEntries": len(entries_queue),
                "categoryCounts": category_counts,
                "indexes": index_reports,
                "assetsDigest": digest,
                "elapsedMs": elapsed,
            },
        )

    _atomic_write(config.queue_path, _serialize_json(queue_payload))
    print(
        f"[sync] queue -> {_display(config.queue_path)} "
        f"({len(entries_queue)} entries)"
    )

    if config.merge:
        categories = [
            category
            for category in CATEGORY_ORDER
            if category_counts[category]["added"]
            + category_counts[category]["changed"]
            > 0
        ]
        if categories:
            print(f"[sync] merge: {categories}")
            _run_merge(config, categories, merge_runner)
        else:
            print("[sync] merge skipped: queue empty")

    if etags_changed and not config.offline:
        _write_etag_cache(config, etags)

    source_version = _source_version_payload(
        now=config.now,
        latest_entry=latest_entry,
        counts=relevant_counts,
        digest=digest,
    )
    _write_state(config, source_version)
    print(f"[sync] source-version -> {_display(config.state_path)}")
    elapsed = int((time.perf_counter() - started) * 1000)
    print(f"[sync] done in {elapsed}ms")
    return SyncOutcome(
        "synced",
        0,
        "synced",
        {
            "latest": dict(latest_entry),
            "baselineResVersion": baseline_res,
            "initial": initial,
            "queueEntries": len(entries_queue),
            "categoryCounts": category_counts,
            "indexes": index_reports,
            "assetsDigest": digest,
            "sourceVersion": source_version,
            "elapsedMs": elapsed,
        },
    )


def sync(
    config: SyncConfig,
    *,
    fetch: Fetch | None = None,
    merge_runner: MergeRunner | None = None,
) -> SyncOutcome:
    """执行一次同步；失败时保留旧状态并写 ``lastError``。"""
    started = time.perf_counter()
    active_fetch = fetch if fetch is not None else _default_fetch_factory(config)
    try:
        return _sync_once(config, active_fetch, merge_runner, started)
    except SyncError as error:
        _record_failure(config, str(error))
        elapsed = int((time.perf_counter() - started) * 1000)
        print(f"[sync] failed: {error}")
        if config.state_path.is_file() and not config.dry_run:
            print(f"[sync] lastError -> {_display(config.state_path)}")
        print(f"[sync] done in {elapsed}ms")
        return SyncOutcome("failed", 1, str(error), {"elapsedMs": elapsed})


def _default_state() -> Path:
    return repo_root() / DEFAULT_STATE


def _default_queue() -> Path:
    return repo_root() / DEFAULT_QUEUE


def _default_cache() -> Path:
    return repo_root() / DEFAULT_CACHE


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="PRTS 增量同步（版本探测 → manifest 差分 → 增量队列）"
    )
    parser.add_argument("--state-file", default=str(_default_state()))
    parser.add_argument("--queue-out", default=str(_default_queue()))
    parser.add_argument("--cache-dir", default=str(_default_cache()))
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="只探测与打印，不写队列/状态/缓存",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="不访问网络，只用 reference/prts_cache/ 缓存",
    )
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="忽略 manifest/ETag 缓存重新抓取",
    )
    parser.add_argument(
        "--merge",
        action="store_true",
        help="按受影响类别调用现有 builder 入口（全量重建，默认只写队列）",
    )
    parser.add_argument("--timeout", type=float, default=REQUEST_TIMEOUT)
    parser.add_argument(
        "--min-interval",
        type=float,
        default=MIN_INTERVAL,
        help=f"真实请求最小间隔秒数（不得低于 {MIN_INTERVAL}）",
    )
    parser.add_argument(
        "--now",
        default=None,
        help="固定 indexBuiltAt/generatedAt（ISO-8601 或 epoch，复算用）",
    )
    return parser


def main(argv: Iterable[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.offline and args.refresh:
        parser.error("--offline 与 --refresh 不能同时使用")
    config = SyncConfig(
        state_path=_resolve(args.state_file),
        queue_path=_resolve(args.queue_out),
        cache_dir=_resolve(args.cache_dir),
        offline=args.offline,
        refresh=args.refresh,
        dry_run=args.dry_run,
        merge=args.merge,
        timeout=args.timeout,
        min_interval=max(MIN_INTERVAL, args.min_interval),
        now=args.now,
    )
    outcome = sync(config)
    return outcome.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
