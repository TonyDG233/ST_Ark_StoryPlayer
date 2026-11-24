"""音频目录全表：``reference/game_assets`` → 两张单 kind 表。

- ``data/generated/bgm_catalog.json``：295 个 BGM 基名（13 个本地 + 282 个
  online-only），保留 intro/loop/path/duration/frequency/container/pathId；
- ``data/generated/sfx_catalog.json``：1,338 个本地 SFX，另把 248 个
  online-only SFX 引用保留在 ``missing`` 供追溯。

只读 ``5_audio``、``0_demo_player``、``2_mappings``、``3_ui_and_specs`` 与
``1_stories``：

- 枚举 ``reference/game_assets/`` 下真实存在的 ``.wav`` / ``.ogg`` / ``.mp3``；
  时长优先用标准库 ``wave`` 读 PCM 头，读不到时写 ``null`` 并标记
  ``durationSource="unavailable"``，绝不估算；
- 以 ``audio_container_index.json`` / ``avg_container_index.json`` 的
  「逻辑路径 → bundle / path_id」为线索补 ``container`` / ``pathId``，
  ``story_variables.json`` 负责把剧本 key 解析到逻辑路径；
- 扫描剧本的 ``playMusic`` / ``PlaySound``（大小写不敏感）统计引用频次与
  章节；同一个 base key 的 ``_intro`` / ``_loop`` 合并成一条 ``variants``；
- 没有任何真实文件的引用只进 ``missing[]``（id/kind/频次，可带已查到的
  container/pathId，但不写 path）。

输出无时间戳、按 key 排序、重复运行字节一致；不写绝对路径。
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
import wave

from arkpipe.index_build import canonical_json
from arkpipe.normalize import normalize_id
from arkpipe.paths import ensure_dir, repo_root
from arkpipe.story_scan import (
    chapter_of,
    iter_commands,
    iter_story_files,
    load_json,
    parse_args,
    read_text,
)

SCHEMA_VERSION = 1
ONLINE_CHECK_SCHEMA_VERSION = 1
DEFAULT_ASSETS_ROOT = Path("reference") / "game_assets"
DEFAULT_BGM_OUT = Path("data") / "generated" / "bgm_catalog.json"
DEFAULT_SFX_OUT = Path("data") / "generated" / "sfx_catalog.json"
DEFAULT_CHECK_OUT = Path("data") / "checks" / "bgm_sfx_online_check.json"
DEFAULT_CACHE_DIR = Path("reference") / "prts_cache"

PRTS_BASE = "https://torappu.prts.wiki"
PRTS_SOURCE = "prts-online"
AUDIO_ASSETS_URL = f"{PRTS_BASE}/assets/audio"
VERSION_URL = f"{PRTS_BASE}/api/v1/version"
AUDIO_DATA_URL = f"{PRTS_BASE}/gamedata/latest/excel/audio_data.json"
BGM_ONLINE_TEMPLATE = f"{AUDIO_ASSETS_URL}/{{resource}}.mp3"
SFX_ONLINE_TEMPLATE = f"{AUDIO_ASSETS_URL}/{{resource}}.mp3"
MIN_REQUEST_INTERVAL = 0.5
REQUEST_TIMEOUT = 60
USER_AGENT = "ST-Ark-StoryPlayer/0.1 (audio-catalog)"

CHECK_BGM_ONLINE_ONLY = 3
CHECK_BGM_LOCAL = 2
CHECK_SFX = 2

Fetch = Callable[[str], bytes]
Probe = Callable[[str], tuple[int, str, int]]

STORIES_REL = Path("1_stories")
AUDIO_INDEX_REL = Path("2_mappings") / "audio_container_index.json"
AVG_INDEX_REL = Path("2_mappings") / "avg_container_index.json"
VARIABLES_REL = Path("2_mappings") / "story_variables.json"
MATERIALS_REL = Path("3_ui_and_specs") / "avg_materials.json"

AUDIO_EXTENSIONS = frozenset({".wav", ".ogg", ".mp3"})
MUSIC_COMMANDS = frozenset({"playmusic"})
SOUND_COMMANDS = frozenset({"playsound"})
STOP_MUSIC_COMMANDS = frozenset({"stopmusic"})
STOP_SOUND_COMMANDS = frozenset({"stopsound"})
_KIND_BGM = "bgm"
_KIND_SFX = "sfx"
_KIND_TABLE_KEY = {_KIND_BGM: "bgm", _KIND_SFX: "sfx"}
_ROLE_INTRO = "intro"
_ROLE_LOOP = "loop"
_ROLE_SINGLE = "single"
_ROLE_ORDER = {_ROLE_INTRO: 0, _ROLE_LOOP: 1, _ROLE_SINGLE: 2}
_DURATION_SOURCES = frozenset({"wave", "unavailable"})
_PATH_ID_RE = re.compile(r"^-?\d+$")

MAX_BYTES = 5 * 1024 * 1024


def music_base(value: str) -> str:
    """``$drift_loop`` → ``drift``（去 ``$``、折叠大小写、剥 intro/loop 后缀）。"""
    key = normalize_id(value)
    for suffix in ("_intro", "_loop"):
        if key.endswith(suffix):
            return key[: -len(suffix)]
    return key


def music_role(value: str) -> str:
    """引用的角色：``_intro`` / ``_loop`` / 单文件。"""
    key = normalize_id(value)
    if key.endswith("_intro"):
        return _ROLE_INTRO
    if key.endswith("_loop"):
        return _ROLE_LOOP
    return _ROLE_SINGLE


_AUDIO_EXT_RE = re.compile(r"\.(wav|ogg|mp3|ab)$", re.IGNORECASE)
_AUDIO_PREFIXES = ("audio/sound_beta_2/", "sound_beta_2/")
_KEY_VARIANT_PREFIXES = ("sys_", "m_sys_", "m_avg_", "m_dia_", "m_bat_", "avg_")
_STEM_ALIAS_PREFIXES = (
    "m_sys_",
    "m_avg_",
    "m_dia_",
    "m_bat_",
    "m_",
    "d_avg_",
    "d_",
    "a_bat_",
    "a_",
)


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


def normalize_audio_resource(value: str) -> str:
    """``Audio/Sound_Beta_2/Music/x.ab`` → ``music/x``（小写、去扩展名与前缀）。"""
    text = value.strip().replace("\\", "/").lower()
    text = _AUDIO_EXT_RE.sub("", text)
    for prefix in _AUDIO_PREFIXES:
        if text.startswith(prefix):
            text = text[len(prefix) :]
            break
    return text.strip("/")


def online_audio_url(resource: str) -> str:
    return f"{AUDIO_ASSETS_URL}/{normalize_audio_resource(resource)}.mp3"


def _bgm_resource(container: str, role: str) -> str:
    """``.../m_dia_x.ab`` + ``loop`` → ``.../m_dia_x_loop``。"""
    base = _AUDIO_EXT_RE.sub("", container.strip().replace("\\", "/"))
    return f"{base}_{role}"


def _key_variants(key: str) -> list[str]:
    """``sys_friend`` → ``friend``；``m_bat_wang`` → ``wang``。"""
    variants = [key]
    for prefix in _KEY_VARIANT_PREFIXES:
        if key.startswith(prefix):
            stripped = key[len(prefix) :]
            if stripped and stripped not in variants:
                variants.append(stripped)
    return variants


def _stem_alias(stem: str) -> str:
    for prefix in _STEM_ALIAS_PREFIXES:
        if stem.startswith(prefix) and len(stem) > len(prefix):
            return stem[len(prefix) :]
    return stem


def _role_sort_key(role: str) -> int:
    return {"intro": 0, "loop": 1, "single": 2}.get(role, 9)


def _online_object(resources: dict[str, str]) -> dict[str, str] | None:
    online = {
        role: online_audio_url(resource)
        for role, resource in resources.items()
        if resource
    }
    if not online:
        return None
    return {role: online[role] for role in sorted(online, key=_role_sort_key)}


def _build_index_maps(
    index: dict[str, dict[str, str]],
) -> tuple[
    dict[str, str],
    dict[str, dict[str, dict[str, str]]],
    dict[str, str],
    dict[str, list[str]],
]:
    """由 container 索引派生 pathId / bundle / 别名 / 完整 stem 四张查询表。"""
    by_path_id: dict[str, str] = {}
    by_bundle: dict[str, dict[str, dict[str, str]]] = defaultdict(
        lambda: defaultdict(dict)
    )
    by_alias: dict[str, str] = {}
    by_stem: dict[str, list[str]] = defaultdict(list)
    for resource, located in sorted(index.items()):
        path_id = located.get("pathId")
        if path_id is not None:
            by_path_id[str(path_id)] = resource
        bundle = str(located.get("bundle") or "").lower()
        stem = resource.rsplit("/", 1)[-1]
        by_stem[stem].append(resource)
        if stem.endswith("_intro"):
            by_bundle[bundle][stem[: -len("_intro")]]["intro"] = resource
        elif stem.endswith("_loop"):
            by_bundle[bundle][stem[: -len("_loop")]]["loop"] = resource
        alias = _stem_alias(stem)
        if alias != stem:
            by_alias.setdefault(alias, resource)
    return by_path_id, by_bundle, by_alias, dict(by_stem)


def _resolve_bgm_resources(
    key: str,
    container: str | None,
    *,
    by_bundle: dict[str, dict[str, dict[str, str]]],
    by_alias: dict[str, str],
    by_stem: dict[str, list[str]],
    variables: dict[str, str],
) -> dict[str, str]:
    """给出 ``intro`` / ``loop`` / ``single`` 对应的逻辑资源路径。"""
    resources: dict[str, str] = {}
    single_candidates: list[str] = []
    for variant in _key_variants(key):
        for role in (_ROLE_INTRO, _ROLE_LOOP):
            mapped = variables.get(_resource_key(f"{variant}_{role}"))
            if mapped:
                resources.setdefault(role, mapped)
        single = variables.get(_resource_key(variant))
        if single and single not in single_candidates:
            single_candidates.append(single)

    if container:
        bundle = container.lower()
        stem = bundle.rsplit("/", 1)[-1]
        if stem.endswith(".ab"):
            stem = stem[: -len(".ab")]
        roles = by_bundle.get(bundle, {}).get(stem, {})
        for role, resource in roles.items():
            resources.setdefault(role, resource)
        for base, role_map in by_bundle.get(bundle, {}).items():
            if base == stem or base.startswith(f"{stem}_") or stem.startswith(f"{base}_"):
                for role, resource in role_map.items():
                    resources.setdefault(role, resource)

    if _ROLE_INTRO not in resources or _ROLE_LOOP not in resources:
        for variant in _key_variants(key):
            for role in (_ROLE_INTRO, _ROLE_LOOP):
                if role in resources:
                    continue
                resource = by_alias.get(f"{variant}_{role}")
                if resource:
                    resources[role] = resource
            resource = by_alias.get(variant)
            if resource and resource not in single_candidates:
                single_candidates.append(resource)

    if _ROLE_INTRO in resources or _ROLE_LOOP in resources:
        return resources

    if single_candidates:
        resources[_ROLE_SINGLE] = single_candidates[0]
        return resources

    for variant in _key_variants(key):
        hits = by_stem.get(variant)
        if hits:
            resources[_ROLE_SINGLE] = hits[0]
            return resources

    if container:
        resources[_ROLE_SINGLE] = _AUDIO_EXT_RE.sub("", container)
    return resources


def _resolve_sfx_resource(
    key: str,
    path_id: object,
    stem: str | None,
    *,
    by_path_id: dict[str, str],
    by_alias: dict[str, str],
    by_stem: dict[str, list[str]],
    variables: dict[str, str],
) -> str | None:
    if path_id is not None:
        resource = by_path_id.get(str(path_id))
        if resource:
            return resource
    mapped = variables.get(_resource_key(key))
    if mapped:
        return mapped
    for variant in _key_variants(key):
        resource = by_alias.get(variant)
        if resource:
            return resource
        hits = by_stem.get(variant)
        if hits:
            return hits[0]
    if stem:
        hits = by_stem.get(stem.lower())
        if hits:
            return hits[0]
    return None


def _bank_metadata(
    resources: dict[str, str],
    audio_meta: dict[str, object] | None,
) -> tuple[str | None, str | None, bool]:
    """用 ``audio_data`` 的 bank 表校验逻辑路径并取 ``musics.name``。"""
    if not audio_meta:
        return None, None, False
    bank_paths = audio_meta.get("bankPaths")
    display_by_bank = audio_meta.get("displayByBank")
    if not isinstance(bank_paths, dict) or not isinstance(display_by_bank, dict):
        return None, None, False
    for role in sorted(resources, key=_role_sort_key):
        normalized = normalize_audio_resource(resources[role])
        bank = bank_paths.get(normalized)
        if isinstance(bank, str) and bank:
            display = display_by_bank.get(bank)
            return bank, display if isinstance(display, str) and display else None, True
    return None, None, False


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


def parse_audio_meta(payload: object) -> dict[str, object]:
    """抽出 ``bgmBanks`` 与 ``musics`` 的路径校验表与显示名表。"""
    if not isinstance(payload, dict):
        raise ValueError("audio_data 必须是对象")
    banks = payload.get("bgmBanks")
    musics = payload.get("musics")
    if not isinstance(banks, list) or not isinstance(musics, list):
        raise ValueError("audio_data 缺少 bgmBanks/musics")
    bank_paths: dict[str, str] = {}
    for bank in banks:
        if not isinstance(bank, dict):
            continue
        name = bank.get("name")
        if not isinstance(name, str) or not name:
            continue
        for role in (_ROLE_INTRO, _ROLE_LOOP):
            resource = bank.get(role)
            if isinstance(resource, str) and resource:
                bank_paths.setdefault(normalize_audio_resource(resource), name)
    display_by_bank: dict[str, str] = {}
    for music in musics:
        if not isinstance(music, dict):
            continue
        bank = music.get("bank")
        name = music.get("name")
        if isinstance(bank, str) and bank and isinstance(name, str) and name.strip():
            display_by_bank.setdefault(bank, name.strip())
    return {
        "bankPaths": bank_paths,
        "displayByBank": display_by_bank,
        "bgmBankCount": len(banks),
        "musicCount": len(musics),
    }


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


def fetch_audio_meta(
    *, cache_dir: str | Path, refresh: bool = False, fetch: Fetch | None = None
) -> dict[str, object]:
    fetch = fetch or _default_fetch
    data = _cached_fetch(
        AUDIO_DATA_URL, Path(cache_dir) / "audio_data.json", refresh=refresh, fetch=fetch
    )
    return parse_audio_meta(_load_json(data, AUDIO_DATA_URL))


def audio_kind_for_file(stem: str) -> str:
    """``d_*`` 一律音效；其余只有成对 ``_intro``/``_loop`` 才算 BGM。"""
    folded = stem.lower()
    if folded.startswith("d_"):
        return _KIND_SFX
    if folded.endswith(("_intro", "_loop")):
        return _KIND_BGM
    return _KIND_SFX


def _duration_ms(path: Path) -> tuple[int | None, str]:
    """PCM WAV 用 ``wave`` 取精确时长；其余容器一律 ``null``。"""
    if path.suffix.lower() != ".wav":
        return None, "unavailable"
    try:
        with wave.open(str(path), "rb") as handle:
            rate = handle.getframerate()
            frames = handle.getnframes()
    except (wave.Error, EOFError, OSError):
        return None, "unavailable"
    if rate <= 0 or frames <= 0:
        return None, "unavailable"
    return round(frames * 1000 / rate), "wave"


def iter_audio_files(assets_root: Path) -> Iterator[dict[str, object]]:
    """产出真实音频文件记录，按相对路径稳定排序。"""
    root = Path(assets_root)
    if not root.is_dir():
        return
    paths = sorted(
        (
            path
            for path in root.rglob("*")
            if path.is_file() and path.suffix.lower() in AUDIO_EXTENSIONS
        ),
        key=lambda path: path.relative_to(root).as_posix().lower(),
    )
    for path in paths:
        rel = path.relative_to(root).as_posix()
        stem = path.stem
        kind = audio_kind_for_file(stem)
        duration_ms, source = _duration_ms(path)
        yield {
            "path": rel,
            "stem": stem.lower(),
            "key": music_base(stem) if kind == _KIND_BGM else stem.lower(),
            "kind": kind,
            "role": music_role(stem) if kind == _KIND_BGM else _ROLE_SINGLE,
            "bytes": path.stat().st_size,
            "durationMs": duration_ms,
            "durationSource": source,
        }


def _resource_key(value: str) -> str:
    return value.strip().replace("\\", "/").lower()


def _looks_audio_resource(resource: str, container_path: str) -> bool:
    """``avg_container_index`` 混杂全资源，只收音频口径的条目。"""
    folded = resource.replace("\\", "/").lower()
    if "/audio/" in folded or "/sound" in folded:
        return True
    if container_path.startswith("dyn/audio/"):
        return True
    return folded.endswith((".wav", ".ogg", ".mp3"))


def _load_container_index(assets_root: Path) -> dict[str, dict[str, str]]:
    """``逻辑路径(lower) → {bundle, pathId}``；音频索引优先，其余只补空缺。"""
    root = Path(assets_root)
    out: dict[str, dict[str, str]] = {}
    for rel in (AUDIO_INDEX_REL, AVG_INDEX_REL):
        path = root / rel
        if not path.is_file():
            continue
        try:
            payload = load_json(path)
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(payload, dict):
            continue
        for key, value in payload.items():
            if not isinstance(value, dict):
                continue
            bundle = value.get("bundle")
            path_id = value.get("path_id")
            if not isinstance(bundle, str) or path_id is None:
                continue
            if isinstance(path_id, bool) or not isinstance(path_id, int):
                continue
            container_path = str(value.get("container_path") or "")
            if rel == AVG_INDEX_REL and not _looks_audio_resource(str(key), container_path):
                continue
            out.setdefault(
                _resource_key(str(key)),
                {
                    "bundle": bundle,
                    "pathId": str(path_id),
                    "containerPath": container_path,
                },
            )
    return out


def _load_variables(assets_root: Path) -> dict[str, str]:
    path = Path(assets_root) / VARIABLES_REL
    if not path.is_file():
        return {}
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(payload, dict):
        return {}
    out: dict[str, str] = {}
    for key, value in payload.items():
        if isinstance(key, str) and isinstance(value, str) and value.strip():
            out[_resource_key(key)] = value.strip()
    return out


def _load_materials_count(assets_root: Path) -> int:
    path = Path(assets_root) / MATERIALS_REL
    if not path.is_file():
        return 0
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return 0
    return len(payload) if isinstance(payload, list) else 0


def _basename(value: str) -> str:
    return _resource_key(value).rsplit("/", 1)[-1]


def _resolve_index(
    index: dict[str, dict[str, str]],
    by_basename: dict[str, list[dict[str, str]]],
    *resource_candidates: str,
) -> dict[str, str] | None:
    """先按完整逻辑路径命中，再退回 basename（同名的取路径序第一条）。"""
    for candidate in resource_candidates:
        if not candidate:
            continue
        key = _resource_key(candidate)
        if key in index:
            return index[key]
        hits = by_basename.get(_basename(key))
        if hits:
            return hits[0]
    return None


def scan_story_audio(
    stories_root: Path,
) -> tuple[dict[str, dict[str, object]], dict[str, dict[str, object]], Counter[str]]:
    """扫描剧本音频引用：``bgm`` 按 base key、``sfx`` 按 key 聚合。"""
    music: dict[str, dict[str, object]] = {}
    sound: dict[str, dict[str, object]] = {}
    commands: Counter[str] = Counter()

    for path in iter_story_files(stories_root):
        rel = path.relative_to(stories_root).as_posix()
        chapter = chapter_of(rel)
        text = read_text(path)
        if not text:
            continue
        for line in text.splitlines():
            if "[" not in line:
                continue
            for command in iter_commands(line):
                name = command.name.lower()
                commands[name] += 1
                if name in MUSIC_COMMANDS:
                    args = parse_args(command.args)
                    key_arg = args.get("key", "")
                    intro_arg = args.get("intro", "")
                    loop_arg = args.get("loop", "")
                    anchor = music_base(key_arg or intro_arg or loop_arg)
                    if not anchor:
                        continue
                    entry = music.setdefault(
                        anchor,
                        {
                            "names": {
                                _ROLE_INTRO: Counter(),
                                _ROLE_LOOP: Counter(),
                                _ROLE_SINGLE: Counter(),
                            },
                            "chapters": Counter(),
                        },
                    )
                    names: dict[str, Counter[str]] = entry["names"]  # type: ignore[assignment]
                    for raw in (key_arg, intro_arg, loop_arg):
                        if raw:
                            names[music_role(raw)][normalize_id(raw)] += 1
                    chapters: Counter[str] = entry["chapters"]  # type: ignore[assignment]
                    chapters[chapter] += 1
                elif name in SOUND_COMMANDS:
                    key_arg = parse_args(command.args).get("key", "")
                    key = normalize_id(key_arg)
                    if not key:
                        continue
                    entry = sound.setdefault(key, {"count": 0, "chapters": Counter()})
                    entry["count"] = int(entry["count"]) + 1  # type: ignore[arg-type]
                    chapters = entry["chapters"]  # type: ignore[assignment]
                    chapters[chapter] += 1  # type: ignore[index]
    return music, sound, commands


def _pick_duplicates(files: list[dict[str, object]]) -> tuple[dict[str, dict[str, object]], int]:
    """同 stem 多份文件时优先 ``5_audio/``，其余计入重复数。"""
    ordered = sorted(
        files,
        key=lambda item: (
            not str(item["path"]).startswith("5_audio/"),
            str(item["path"]).lower(),
        ),
    )
    chosen: dict[str, dict[str, object]] = {}
    duplicates = 0
    for item in ordered:
        stem = str(item["stem"])
        if stem in chosen:
            duplicates += 1
            continue
        chosen[stem] = item
    return chosen, duplicates


def _variant(
    role: str,
    item: dict[str, object] | None,
    *,
    index: dict[str, dict[str, str]],
    by_basename: dict[str, list[dict[str, str]]],
    resource: str | None,
) -> dict[str, object] | None:
    """variant 只对应真实文件；container/pathId 查不到时写 ``None``。"""
    if item is None:
        return None
    located = _resolve_index(
        index, by_basename, resource or "", str(item["stem"])
    )
    return {
        "role": role,
        "path": item["path"],
        "bytes": item["bytes"],
        "durationMs": item["durationMs"],
        "durationSource": item["durationSource"],
        "container": located["bundle"] if located is not None else None,
        "pathId": located["pathId"] if located is not None else None,
    }


def build_catalog(
    assets_root: str | Path,
    *,
    audio_meta: dict[str, object] | None = None,
    prts_version: dict[str, object] | None = None,
) -> dict[str, object]:
    root = Path(assets_root)
    stories_root = root / STORIES_REL

    all_files = list(iter_audio_files(root))
    files, duplicate_stems = _pick_duplicates(all_files)
    by_key: dict[str, dict[str, list[dict[str, object]]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for item in files.values():
        by_key[str(item["kind"])][str(item["key"])].append(item)

    index = _load_container_index(root)
    by_basename: dict[str, list[dict[str, str]]] = defaultdict(list)
    for resource, located in sorted(index.items()):
        by_basename[_basename(resource)].append(located)
    by_path_id, by_bundle, by_alias, by_stem = _build_index_maps(index)

    variables = _load_variables(root)
    music, sound, commands = scan_story_audio(stories_root)

    audio: dict[str, dict[str, object]] = {}
    missing: list[dict[str, object]] = []

    for key in sorted(by_key[_KIND_BGM]):
        variants = by_key[_KIND_BGM][key]
        usage = music.get(key)
        names: dict[str, Counter[str]] = (
            usage["names"]  # type: ignore[assignment]
            if usage is not None
            else {_ROLE_INTRO: Counter(), _ROLE_LOOP: Counter(), _ROLE_SINGLE: Counter()}
        )
        by_role = {str(item["role"]): item for item in variants}
        intro_name = next(iter(sorted(names[_ROLE_INTRO])), "")
        loop_name = next(iter(sorted(names[_ROLE_LOOP])), "")
        intro_resource = variables.get(_resource_key(intro_name)) if intro_name else None
        loop_resource = variables.get(_resource_key(loop_name)) if loop_name else None
        variant_list = [
            variant
            for variant in (
                _variant(
                    _ROLE_INTRO,
                    by_role.get(_ROLE_INTRO),
                    index=index,
                    by_basename=by_basename,
                    resource=intro_resource or (intro_name or None),
                ),
                _variant(
                    _ROLE_LOOP,
                    by_role.get(_ROLE_LOOP),
                    index=index,
                    by_basename=by_basename,
                    resource=loop_resource or (loop_name or None),
                ),
            )
            if variant is not None
        ]
        if not variant_list:
            continue
        primary = variant_list[0]
        for variant in variant_list:
            if variant["role"] == _ROLE_LOOP:
                primary = variant
                break
        entry: dict[str, object] = {
            "key": key,
            "kind": _KIND_BGM,
            "intro": intro_name or (f"{key}_intro" if _ROLE_INTRO in by_role else None),
            "loop": loop_name or (f"{key}_loop" if _ROLE_LOOP in by_role else None),
            "path": primary.get("path"),
            "durationMs": primary.get("durationMs"),
            "durationSource": primary.get("durationSource", "unavailable"),
            "bytes": sum(int(v.get("bytes") or 0) for v in variant_list),
            "frequency": {
                "key": sum(names[_ROLE_SINGLE].values()),
                "intro": sum(names[_ROLE_INTRO].values()),
                "loop": sum(names[_ROLE_LOOP].values()),
            },
            "chapters": sorted(usage["chapters"]) if usage is not None else [],
            "variants": sorted(
                variant_list, key=lambda variant: _ROLE_ORDER[str(variant["role"])]
            ),
        }
        entry["container"] = primary.get("container")
        entry["pathId"] = primary.get("pathId")
        resources = _resolve_bgm_resources(
            key,
            primary.get("container") if isinstance(primary.get("container"), str) else None,
            by_bundle=by_bundle,
            by_alias=by_alias,
            by_stem=by_stem,
            variables=variables,
        )
        online = _online_object(resources)
        if online is not None:
            entry["online"] = online
            entry["availability"] = "local+online"
        else:
            entry["online"] = None
            entry["availability"] = "local"
            entry["reason"] = "无法从 container/variables/bank 推导在线音频路径"
        bank, display_name, verified = _bank_metadata(resources, audio_meta)
        if bank is not None:
            entry["bank"] = bank
            entry["bankVerified"] = verified
        if display_name is not None:
            entry["displayName"] = display_name
        audio[key] = entry

    for key in sorted(music):
        if key in audio:
            continue
        usage = music[key]
        names: dict[str, Counter[str]] = usage["names"]  # type: ignore[assignment]
        intro_name = next(iter(sorted(names[_ROLE_INTRO])), "")
        loop_name = next(iter(sorted(names[_ROLE_LOOP])), "")
        located = _resolve_index(
            index,
            by_basename,
            variables.get(_resource_key(intro_name), "") if intro_name else "",
            variables.get(_resource_key(loop_name), "") if loop_name else "",
            intro_name,
            loop_name,
            key,
        )
        entry = {
            "id": key,
            "kind": _KIND_BGM,
            "frequency": sum(usage["chapters"].values()),  # type: ignore[union-attr]
            "container": located["bundle"] if located is not None else None,
            "pathId": located["pathId"] if located is not None else None,
        }
        container = entry["container"] if isinstance(entry["container"], str) else None
        resources = _resolve_bgm_resources(
            key,
            container,
            by_bundle=by_bundle,
            by_alias=by_alias,
            by_stem=by_stem,
            variables=variables,
        )
        online = _online_object(resources)
        if online is not None:
            entry["online"] = online
            entry["availability"] = "online-only"
        else:
            entry["online"] = None
            entry["availability"] = "unavailable"
            entry["reason"] = "无法从 container/variables/bank 推导在线音频路径"
        bank, display_name, verified = _bank_metadata(resources, audio_meta)
        if bank is not None:
            entry["bank"] = bank
            entry["bankVerified"] = verified
        if display_name is not None:
            entry["displayName"] = display_name
        missing.append(entry)

    aliases: dict[str, set[str]] = defaultdict(set)
    for key in sorted(sound):
        candidates = [key]
        variable = variables.get(key)
        if variable:
            candidates.append(_basename(variable))
        hit = next((candidate for candidate in candidates if candidate in files), None)
        if hit is None:
            located = _resolve_index(
                index, by_basename, variable or "", key
            )
            entry = {
                "id": key,
                "kind": _KIND_SFX,
                "frequency": int(sound[key]["count"]),  # type: ignore[arg-type]
                "container": located["bundle"] if located is not None else None,
                "pathId": located["pathId"] if located is not None else None,
            }
            resource = _resolve_sfx_resource(
                key,
                entry["pathId"],
                None,
                by_path_id=by_path_id,
                by_alias=by_alias,
                by_stem=by_stem,
                variables=variables,
            )
            online = _online_object({_ROLE_SINGLE: resource}) if resource else None
            if online is not None:
                entry["online"] = online
                entry["availability"] = "online-only"
            else:
                entry["online"] = None
                entry["availability"] = "unavailable"
                entry["reason"] = "无法从 pathId/variables/container 推导在线音效路径"
            missing.append(entry)
            continue
        aliases[hit].add(key)

    for key in sorted(by_key[_KIND_SFX]):
        variants = by_key[_KIND_SFX][key]
        variant_list = [
            _variant(
                _ROLE_SINGLE,
                item,
                index=index,
                by_basename=by_basename,
                resource=variables.get(key, "") or key,
            )
            for item in variants
        ]
        names = set(aliases.get(key, set())) | ({key} if key in sound else set())
        total = sum(int(sound[name]["count"]) for name in names if name in sound)  # type: ignore[arg-type]
        chapters: set[str] = set()
        for name in names:
            usage = sound.get(name)
            if usage is not None:
                chapters.update(usage["chapters"])  # type: ignore[arg-type]
        primary = variant_list[0]
        entry = {
            "key": key,
            "kind": _KIND_SFX,
            "intro": None,
            "loop": None,
            "path": primary.get("path"),
            "durationMs": primary.get("durationMs"),
            "durationSource": primary.get("durationSource", "unavailable"),
            "bytes": sum(int(v.get("bytes") or 0) for v in variant_list),
            "frequency": {"key": total, "intro": 0, "loop": 0},
            "chapters": sorted(chapters),
            "variants": variant_list,
            "container": primary.get("container"),
            "pathId": primary.get("pathId"),
        }
        story_keys = sorted(aliases.get(key, set()) - {key})
        if story_keys:
            entry["storyKeys"] = story_keys
        resource = _resolve_sfx_resource(
            key,
            primary.get("pathId"),
            Path(str(primary.get("path"))).stem,
            by_path_id=by_path_id,
            by_alias=by_alias,
            by_stem=by_stem,
            variables=variables,
        )
        online = _online_object({_ROLE_SINGLE: resource}) if resource else None
        if online is not None:
            entry["online"] = online
            entry["availability"] = "local+online"
        else:
            entry["online"] = None
            entry["availability"] = "local"
            entry["reason"] = "无法从 pathId/variables/container 推导在线音效路径"
        bank, display_name, verified = _bank_metadata(
            {_ROLE_SINGLE: resource} if resource else {}, audio_meta
        )
        if bank is not None:
            entry["bank"] = bank
            entry["bankVerified"] = verified
        if display_name is not None:
            entry["displayName"] = display_name
        audio[key] = entry

    total_bytes = sum(int(item["bytes"]) for item in all_files)
    local_entries = list(audio.values())
    online_stats = {
        "bgmLocal": sum(
            1
            for entry in local_entries
            if entry["kind"] == _KIND_BGM and entry.get("online") is not None
        ),
        "bgmLocalWithoutOnline": sum(
            1
            for entry in local_entries
            if entry["kind"] == _KIND_BGM and entry.get("online") is None
        ),
        "sfxLocal": sum(
            1
            for entry in local_entries
            if entry["kind"] == _KIND_SFX and entry.get("online") is not None
        ),
        "sfxLocalWithoutOnline": sum(
            1
            for entry in local_entries
            if entry["kind"] == _KIND_SFX and entry.get("online") is None
        ),
        "bgmOnlineOnly": sum(
            1
            for entry in missing
            if entry["kind"] == _KIND_BGM and entry.get("online") is not None
        ),
        "bgmUnresolved": sum(
            1
            for entry in missing
            if entry["kind"] == _KIND_BGM and entry.get("online") is None
        ),
        "sfxOnlineOnly": sum(
            1
            for entry in missing
            if entry["kind"] == _KIND_SFX and entry.get("online") is not None
        ),
        "sfxUnresolved": sum(
            1
            for entry in missing
            if entry["kind"] == _KIND_SFX and entry.get("online") is None
        ),
    }
    source_version: dict[str, object] = {
        "audioFileCount": len(all_files),
        "audioBytes": total_bytes,
        "duplicateStemCount": duplicate_stems,
        "storyFileCount": len(iter_story_files(stories_root)),
        "containerIndexEntries": len(index),
        "avgMaterialsEntries": _load_materials_count(root),
        "commands": {
            "playMusic": sum(
                count for name, count in commands.items() if name in MUSIC_COMMANDS
            ),
            "stopMusic": sum(
                count for name, count in commands.items() if name in STOP_MUSIC_COMMANDS
            ),
            "playSound": sum(
                count for name, count in commands.items() if name in SOUND_COMMANDS
            ),
            "stopSound": sum(
                count for name, count in commands.items() if name in STOP_SOUND_COMMANDS
            ),
        },
        "online": online_stats,
    }
    if audio_meta is not None:
        source_version["audioMeta"] = {
            "bgmBankCount": audio_meta.get("bgmBankCount"),
            "musicCount": audio_meta.get("musicCount"),
        }
    if prts_version is not None:
        source_version["prts"] = dict(prts_version)
    catalog: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "onlineRules": {
            "bgm": BGM_ONLINE_TEMPLATE,
            "sfx": SFX_ONLINE_TEMPLATE,
            "source": PRTS_SOURCE,
        },
        "sourceVersion": source_version,
        "audio": {key: audio[key] for key in sorted(audio)},
        "missing": sorted(missing, key=lambda item: (str(item["kind"]), str(item["id"]))),
    }
    return catalog


def _is_relative_posix(value: str) -> bool:
    if not value or value.startswith(("/", "\\")) or "\\" in value:
        return False
    if re.match(r"^[A-Za-z]:", value):
        return False
    return ".." not in value.split("/")


def _validate_online(
    entry: dict[str, object],
    identity: str,
    *,
    allowed_roles: set[str],
) -> None:
    online = entry.get("online")
    if not isinstance(online, dict) or not online:
        raise ValueError(f"{identity} online 非法：{online!r}")
    if not set(online) <= allowed_roles:
        raise ValueError(f"{identity} online 角色非法：{sorted(online)}")
    for role, url in online.items():
        if not isinstance(role, str) or not isinstance(url, str):
            raise ValueError(f"{identity} online 角色/URL 类型非法")
        if not url.startswith(f"{AUDIO_ASSETS_URL}/") or not url.endswith(".mp3"):
            raise ValueError(f"{identity} online URL 非法：{url!r}")


def validate_catalog(catalog: dict[str, object], assets_root: str | Path) -> None:
    """校验契约、死链与排序：有文件条目必须落地，missing 不得带 path。"""
    root = Path(assets_root)
    if catalog.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError("schemaVersion 非法")
    audio = catalog.get("audio")
    if not isinstance(audio, dict):
        raise ValueError("audio 必须是对象")
    if list(audio) != sorted(audio):
        raise ValueError("audio 未按 key 排序")
    for key, entry in audio.items():
        if not isinstance(entry, dict) or entry.get("key") != key:
            raise ValueError(f"{key} 条目 key 不一致")
        if entry.get("kind") not in {_KIND_BGM, _KIND_SFX}:
            raise ValueError(f"{key} kind 非法：{entry.get('kind')!r}")
        variants = entry.get("variants")
        if not isinstance(variants, list) or not variants:
            raise ValueError(f"{key} 缺少 variants")
        for variant in variants:
            if not isinstance(variant, dict):
                raise ValueError(f"{key} variant 不是对象")
            rel = variant.get("path")
            if not isinstance(rel, str) or not _is_relative_posix(rel):
                raise ValueError(f"{key} variant path 非法：{rel!r}")
            if not (root / rel).is_file():
                raise ValueError(f"{key} 死链：{rel}")
            duration = variant.get("durationMs")
            if duration is not None and (
                isinstance(duration, bool) or not isinstance(duration, int) or duration < 0
            ):
                raise ValueError(f"{key} durationMs 非法：{duration!r}")
            if variant.get("durationSource") not in _DURATION_SOURCES:
                raise ValueError(f"{key} durationSource 非法")
            path_id = variant.get("pathId")
            if path_id is not None and not _PATH_ID_RE.match(str(path_id)):
                raise ValueError(f"{key} pathId 非法：{path_id!r}")
        rel = entry.get("path")
        if not isinstance(rel, str) or not _is_relative_posix(rel):
            raise ValueError(f"{key} path 非法：{rel!r}")
        if not (root / rel).is_file():
            raise ValueError(f"{key} 死链：{rel}")
        chapters = entry.get("chapters")
        if not isinstance(chapters, list) or chapters != sorted(chapters):
            raise ValueError(f"{key} chapters 未排序")
        frequency = entry.get("frequency")
        if not isinstance(frequency, dict) or set(frequency) != {"key", "intro", "loop"}:
            raise ValueError(f"{key} frequency 结构非法")
        for value in frequency.values():
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError(f"{key} frequency 计数非法")
        if "container" not in entry or "pathId" not in entry:
            raise ValueError(f"{key} 缺少 container/pathId 占位")
        if entry["pathId"] is not None and not _PATH_ID_RE.match(str(entry["pathId"])):
            raise ValueError(f"{key} pathId 非法：{entry['pathId']!r}")
        availability = entry.get("availability")
        if availability not in {"local", "local+online"}:
            raise ValueError(f"{key} availability 非法：{availability!r}")
        roles = (
            {_ROLE_INTRO, _ROLE_LOOP, _ROLE_SINGLE}
            if entry["kind"] == _KIND_BGM
            else {_ROLE_SINGLE}
        )
        if availability == "local+online":
            _validate_online(entry, key, allowed_roles=roles)
        else:
            if entry.get("online") is not None:
                raise ValueError(f"{key} availability=local 时 online 必须为 null")
            if "online" in entry:
                reason = entry.get("reason")
                if not isinstance(reason, str) or not reason:
                    raise ValueError(f"{key} 无在线直链时必须写 reason")
        if "bankVerified" in entry and not isinstance(entry["bankVerified"], bool):
            raise ValueError(f"{key} bankVerified 非法")
        if "bank" in entry and not isinstance(entry["bank"], str):
            raise ValueError(f"{key} bank 非法")
        if "displayName" in entry and not isinstance(entry["displayName"], str):
            raise ValueError(f"{key} displayName 非法")
    missing = catalog.get("missing")
    if not isinstance(missing, list):
        raise ValueError("missing 必须是数组")
    allowed_keys = {
        "id",
        "kind",
        "frequency",
        "container",
        "pathId",
        "online",
        "availability",
        "reason",
        "bank",
        "bankVerified",
        "displayName",
    }
    seen: set[str] = set()
    for item in missing:
        if not isinstance(item, dict):
            raise ValueError("missing 条目不是对象")
        if "path" in item or "variants" in item:
            raise ValueError("missing 条目不得带 path/variants")
        if not set(item) <= allowed_keys:
            raise ValueError(f"missing 条目字段非法：{sorted(set(item) - allowed_keys)}")
        identity = item.get("id")
        if not isinstance(identity, str) or not identity:
            raise ValueError("missing 条目缺少 id")
        if identity in seen:
            raise ValueError(f"missing 重复 id：{identity}")
        seen.add(identity)
        if item.get("kind") not in {_KIND_BGM, _KIND_SFX}:
            raise ValueError(f"missing {identity} kind 非法")
        frequency = item.get("frequency")
        if isinstance(frequency, bool) or not isinstance(frequency, int) or frequency < 0:
            raise ValueError(f"missing {identity} frequency 非法")
        path_id = item.get("pathId")
        if path_id is not None and not _PATH_ID_RE.match(str(path_id)):
            raise ValueError(f"missing {identity} pathId 非法：{path_id!r}")
        availability = item.get("availability")
        if availability not in {"online-only", "unavailable"}:
            raise ValueError(f"missing {identity} availability 非法：{availability!r}")
        roles = (
            {_ROLE_INTRO, _ROLE_LOOP, _ROLE_SINGLE}
            if item["kind"] == _KIND_BGM
            else {_ROLE_SINGLE}
        )
        if availability == "online-only":
            _validate_online(item, f"missing {identity}", allowed_roles=roles)
            if "reason" in item:
                raise ValueError(f"missing {identity} online-only 不得带 reason")
        else:
            if item.get("online") is not None:
                raise ValueError(f"missing {identity} unavailable 时 online 必须为 null")
            reason = item.get("reason")
            if not isinstance(reason, str) or not reason:
                raise ValueError(f"missing {identity} unavailable 时必须写 reason")
        if "bankVerified" in item and not isinstance(item["bankVerified"], bool):
            raise ValueError(f"missing {identity} bankVerified 非法")
        if "bank" in item and not isinstance(item["bank"], str):
            raise ValueError(f"missing {identity} bank 非法")
        if "displayName" in item and not isinstance(item["displayName"], str):
            raise ValueError(f"missing {identity} displayName 非法")

    rules = catalog.get("onlineRules")
    if not isinstance(rules, dict):
        raise ValueError("onlineRules 必须是对象")
    if rules.get("bgm") != BGM_ONLINE_TEMPLATE:
        raise ValueError("onlineRules.bgm 非法")
    if rules.get("sfx") != SFX_ONLINE_TEMPLATE:
        raise ValueError("onlineRules.sfx 非法")
    if rules.get("source") != PRTS_SOURCE:
        raise ValueError("onlineRules.source 非法")
    source_version = catalog.get("sourceVersion")
    if not isinstance(source_version, dict):
        raise ValueError("sourceVersion 必须是对象")
    online_stats = source_version.get("online")
    if not isinstance(online_stats, dict):
        raise ValueError("sourceVersion.online 缺失")


def _entry_identity(entry: dict[str, object]) -> object:
    return entry.get("key") if entry.get("key") is not None else entry.get("id")


def split_catalog(
    catalog: dict[str, object],
) -> tuple[dict[str, object], dict[str, object]]:
    """把内部全表拆成 BGM / SFX 两张单 kind 表。

    BGM 的 online-only 引用（``missing`` 中的 282 条）并入 ``bgm``，因为播放器
    必须按基名解析全部 BGM；SFX 只收本地 1,338 条，248 条 online-only 引用
    保留在 ``missing`` 供追溯，不参与 ``sfx`` 计数。
    """
    audio = catalog.get("audio")
    missing = catalog.get("missing")
    if not isinstance(audio, dict) or not isinstance(missing, list):
        raise ValueError("catalog 结构非法")

    tables: dict[str, dict[str, object]] = {}
    for kind in (_KIND_BGM, _KIND_SFX):
        entries: dict[str, dict[str, object]] = {
            key: entry
            for key, entry in audio.items()
            if isinstance(entry, dict) and entry.get("kind") == kind
        }
        leftovers: list[dict[str, object]] = []
        for item in missing:
            if not isinstance(item, dict) or item.get("kind") != kind:
                continue
            identity = item.get("id")
            if not isinstance(identity, str) or not identity:
                raise ValueError(f"{kind} missing 缺少 id")
            if kind == _KIND_BGM:
                if identity in entries:
                    raise ValueError(f"bgm {identity} 同时出现在 audio 与 missing")
                entries[identity] = item
            else:
                leftovers.append(item)
        payload: dict[str, object] = {
            "schemaVersion": catalog.get("schemaVersion"),
            "onlineRules": catalog.get("onlineRules"),
            "sourceVersion": catalog.get("sourceVersion"),
            _KIND_TABLE_KEY[kind]: {key: entries[key] for key in sorted(entries)},
        }
        if leftovers:
            payload["missing"] = sorted(leftovers, key=lambda item: str(item["id"]))
        tables[kind] = payload
    return tables[_KIND_BGM], tables[_KIND_SFX]


def validate_kind_catalog(
    payload: dict[str, object], kind: str, assets_root: str | Path
) -> None:
    """校验单 kind 表：排序、身份、死链、online 规则与 missing 无 path。"""
    root = Path(assets_root)
    if payload.get("schemaVersion") != SCHEMA_VERSION:
        raise ValueError(f"{kind} schemaVersion 非法")
    entries = payload.get(_KIND_TABLE_KEY[kind])
    if not isinstance(entries, dict):
        raise ValueError(f"{kind} 表必须是对象")
    if list(entries) != sorted(entries):
        raise ValueError(f"{kind} 未按 key 排序")
    allowed_roles = (
        {_ROLE_INTRO, _ROLE_LOOP, _ROLE_SINGLE}
        if kind == _KIND_BGM
        else {_ROLE_SINGLE}
    )
    for identity, entry in entries.items():
        if not isinstance(entry, dict):
            raise ValueError(f"{kind} {identity} 条目不是对象")
        if entry.get("kind") != kind:
            raise ValueError(f"{kind} {identity} kind 非法")
        if _entry_identity(entry) != identity:
            raise ValueError(f"{kind} {identity} 条目身份不一致")
        variants = entry.get("variants")
        if variants is None:
            if "path" in entry:
                raise ValueError(f"{kind} {identity} 无 variants 却带 path")
        else:
            if not isinstance(variants, list) or not variants:
                raise ValueError(f"{kind} {identity} variants 非法")
            for variant in variants:
                if not isinstance(variant, dict):
                    raise ValueError(f"{kind} {identity} variant 不是对象")
                rel = variant.get("path")
                if not isinstance(rel, str) or not _is_relative_posix(rel):
                    raise ValueError(f"{kind} {identity} path 非法：{rel!r}")
                if not (root / rel).is_file():
                    raise ValueError(f"{kind} {identity} 死链：{rel}")
        if entry.get("online") is not None:
            _validate_online(entry, str(identity), allowed_roles=allowed_roles)
        elif "reason" in entry and not isinstance(entry["reason"], str):
            raise ValueError(f"{kind} {identity} reason 非法")

    missing = payload.get("missing", [])
    if not isinstance(missing, list):
        raise ValueError(f"{kind} missing 必须是数组")
    for item in missing:
        if not isinstance(item, dict) or item.get("kind") != kind:
            raise ValueError(f"{kind} missing 条目 kind 非法")
        if "path" in item:
            raise ValueError(f"{kind} missing 条目不得带 path")


def serialize_kind_catalog(payload: dict[str, object]) -> bytes:
    data = canonical_json(payload)
    if len(data) > MAX_BYTES:
        raise ValueError(f"音频单表超过 5 MiB：{len(data)} 字节")
    return data


def write_kind_catalogs(
    *,
    assets_root: str | Path,
    bgm_out: str | Path,
    sfx_out: str | Path,
    audio_meta: dict[str, object] | None = None,
    prts_version: dict[str, object] | None = None,
) -> tuple[
    dict[str, object],
    dict[str, object],
    dict[str, object],
    int,
    int,
]:
    catalog = build_catalog(
        assets_root,
        audio_meta=audio_meta,
        prts_version=prts_version,
    )
    validate_catalog(catalog, assets_root)
    bgm_payload, sfx_payload = split_catalog(catalog)
    validate_kind_catalog(bgm_payload, _KIND_BGM, assets_root)
    validate_kind_catalog(sfx_payload, _KIND_SFX, assets_root)

    sizes: list[int] = []
    for payload, out in ((bgm_payload, bgm_out), (sfx_payload, sfx_out)):
        data = serialize_kind_catalog(payload)
        out_path = Path(out)
        ensure_dir(out_path.parent)
        out_path.write_bytes(data)
        sizes.append(len(data))
    return catalog, bgm_payload, sfx_payload, sizes[0], sizes[1]


def _first_online_role(entry: dict[str, object]) -> tuple[str, str] | None:
    online = entry.get("online")
    if not isinstance(online, dict):
        return None
    for role in sorted(online, key=_role_sort_key):
        url = online.get(role)
        if isinstance(url, str) and url:
            return role, url
    return None


def select_check_entries(catalog: dict[str, object]) -> list[dict[str, object]]:
    """确定性抽样：3 个 online-only BGM、2 个本地 BGM、2 个 SFX。"""
    audio = catalog["audio"]
    missing = catalog["missing"]
    assert isinstance(audio, dict)
    assert isinstance(missing, list)

    local_bgm = sorted(
        key
        for key, entry in audio.items()
        if isinstance(entry, dict)
        and entry.get("kind") == _KIND_BGM
        and entry.get("online") is not None
    )
    online_bgm = sorted(
        str(entry["id"])
        for entry in missing
        if isinstance(entry, dict)
        and entry.get("kind") == _KIND_BGM
        and entry.get("online") is not None
    )
    local_sfx = sorted(
        key
        for key, entry in audio.items()
        if isinstance(entry, dict)
        and entry.get("kind") == _KIND_SFX
        and entry.get("online") is not None
    )
    online_sfx = sorted(
        str(entry["id"])
        for entry in missing
        if isinstance(entry, dict)
        and entry.get("kind") == _KIND_SFX
        and entry.get("online") is not None
    )

    selections: list[tuple[str, dict[str, object], str]] = []
    for identity in online_bgm[:CHECK_BGM_ONLINE_ONLY]:
        selections.append(("bgm", {"id": identity, **_missing_lookup(missing, identity)}, "online-only"))
    for identity in local_bgm[:CHECK_BGM_LOCAL]:
        selections.append(("bgm", {"id": identity, **_audio_lookup(audio, identity)}, "local+online"))
    sfx_ids = local_sfx[:1] + online_sfx[:1]
    if len(sfx_ids) < CHECK_SFX:
        sfx_ids += local_sfx[1:] + online_sfx[1:]
    for identity in sfx_ids[:CHECK_SFX]:
        source = (
            _audio_lookup(audio, identity)
            if identity in audio
            else _missing_lookup(missing, identity)
        )
        availability = (
            "local+online" if identity in audio else "online-only"
        )
        selections.append(("sfx", {"id": identity, **source}, availability))

    checks: list[dict[str, object]] = []
    for kind, entry, availability in selections:
        picked = _first_online_role(entry)
        if picked is None:
            continue
        role, url = picked
        checks.append(
            {
                "id": entry["id"],
                "kind": kind,
                "role": role,
                "url": url,
                "availability": availability,
            }
        )
    return checks


def _audio_lookup(audio: dict[str, object], identity: str) -> dict[str, object]:
    entry = audio.get(identity)
    return entry if isinstance(entry, dict) else {}


def _missing_lookup(missing: list[object], identity: str) -> dict[str, object]:
    for item in missing:
        if isinstance(item, dict) and item.get("id") == identity:
            return item
    return {}


def _parse_content_range(value: str | None) -> int:
    if not value:
        return 0
    match = re.search(r"/(\d+)$", value)
    return int(match.group(1)) if match else 0


def _default_probe(url: str) -> tuple[int, str, int]:
    headers = {"User-Agent": USER_AGENT, "Accept": "audio/mpeg,*/*"}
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
            content_range = response.headers.get("Content-Range")
            size = _parse_content_range(content_range) or len(body)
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
                "kind": entry["kind"],
                "role": entry["role"],
                "availability": entry["availability"],
                "url": url,
                "status": int(status),
                "type": content_type,
                "bytes": int(size),
            }
        )
        if int(status) not in {200, 206} or media_type != "audio/mpeg":
            failures.append(f"{identity}: status={status} type={content_type!r}")
    if failures:
        raise ValueError("在线音频实测失败：" + "; ".join(failures))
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


def _default_bgm_out() -> Path:
    return repo_root() / DEFAULT_BGM_OUT


def _default_sfx_out() -> Path:
    return repo_root() / DEFAULT_SFX_OUT


def _default_check_out() -> Path:
    return repo_root() / DEFAULT_CHECK_OUT


def _default_cache_dir() -> Path:
    return repo_root() / DEFAULT_CACHE_DIR


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="音频目录全表（BGM / SFX 两张表）")
    parser.add_argument("--assets-root", default=str(_default_assets_root()))
    parser.add_argument("--bgm-out", default=str(_default_bgm_out()))
    parser.add_argument("--sfx-out", default=str(_default_sfx_out()))
    parser.add_argument("--check-out", default=str(_default_check_out()))
    parser.add_argument("--cache-dir", default=str(_default_cache_dir()))
    parser.add_argument(
        "--offline",
        action="store_true",
        help="不访问网络、不加载 bank 元数据（仍从本地索引推导在线路径）",
    )
    parser.add_argument(
        "--skip-online-check",
        action="store_true",
        help="不写 data/checks/bgm_sfx_online_check.json",
    )
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="忽略 reference/prts_cache/ 缓存，重新抓取线上元数据",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)

    audio_meta: dict[str, object] | None = None
    prts_version: dict[str, object] | None = None
    if not args.offline:
        prts_version = fetch_prts_version(
            cache_dir=args.cache_dir, refresh=args.refresh
        )
        audio_meta = fetch_audio_meta(
            cache_dir=args.cache_dir, refresh=args.refresh
        )

    catalog, bgm_payload, sfx_payload, bgm_size, sfx_size = write_kind_catalogs(
        assets_root=args.assets_root,
        bgm_out=args.bgm_out,
        sfx_out=args.sfx_out,
        audio_meta=audio_meta,
        prts_version=prts_version,
    )
    bgm_entries = bgm_payload["bgm"]
    sfx_entries = sfx_payload["sfx"]
    sfx_missing = sfx_payload.get("missing", [])
    assert isinstance(bgm_entries, dict)
    assert isinstance(sfx_entries, dict)
    assert isinstance(sfx_missing, list)
    local_bgm = sum(
        1
        for entry in bgm_entries.values()
        if isinstance(entry, dict) and "variants" in entry
    )
    unavailable = sum(
        1
        for entries in (bgm_entries, sfx_entries)
        for entry in entries.values()
        if isinstance(entry, dict)
        for variant in entry.get("variants", [])
        if isinstance(variant, dict) and variant.get("durationSource") == "unavailable"
    )
    source = catalog["sourceVersion"]
    assert isinstance(source, dict)
    online_stats = source["online"]
    assert isinstance(online_stats, dict)
    print(f"bgm_catalog: {args.bgm_out} ({bgm_size} B)")
    print(
        f"  bgm: {len(bgm_entries)} local={local_bgm} "
        f"online-only={len(bgm_entries) - local_bgm}"
    )
    print(f"sfx_catalog: {args.sfx_out} ({sfx_size} B)")
    print(
        f"  sfx: {len(sfx_entries)} missing(online-only)={len(sfx_missing)} "
        f"durationUnavailable={unavailable}"
    )
    print(
        f"files: {source['audioFileCount']} bytes: {source['audioBytes']} "
        f"online: bgm-local={online_stats['bgmLocal']} "
        f"bgm-online-only={online_stats['bgmOnlineOnly']} "
        f"sfx-local={online_stats['sfxLocal']} "
        f"sfx-online-only={online_stats['sfxOnlineOnly']}"
    )

    if not args.offline and not args.skip_online_check:
        entries = select_check_entries(catalog)
        payload, check_size = write_online_check(
            out=args.check_out, entries=entries
        )
        checks = payload["checks"]
        assert isinstance(checks, list)
        print(
            f"bgm_sfx_online_check: {args.check_out} ({check_size} B, "
            f"{len(checks)} urls)"
        )
        for check in checks:
            if isinstance(check, dict):
                print(
                    f"  {check.get('kind')} {check.get('id')} [{check.get('role')}]: "
                    f"{check.get('status')} {check.get('type')} {check.get('bytes')} B"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
