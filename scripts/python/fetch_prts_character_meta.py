"""PRTS 官方角色元数据抓取与纯函数建索引。

只访问 ``torappu.prts.wiki`` 的公开接口：

- ``/gamedata/latest/excel/char_meta_table.json`` → ``spCharGroups``
- ``/gamedata/latest/excel/char_patch_table.json`` → ``infos`` / ``patchChars``
- ``/gamedata/latest/excel/character_table.json`` → 全量干员表
- ``/api/v1/version`` → 最新 ``id`` / ``clientVersion`` / ``resVersion``

抓取结果缓存到 ``reference/prts_cache/``（该目录已整体 gitignore）。请求串行、
相邻请求至少间隔 ``MIN_INTERVAL`` 秒（≤2 req/s），任一请求失败时保留旧缓存。

本模块同时提供不依赖网络与文件系统的纯函数，供 ``build_character_catalog``
和 pytest 用固定 JSON 夹具复算。
"""

from __future__ import annotations

from collections import defaultdict
from difflib import SequenceMatcher
from pathlib import Path
from typing import Mapping
from urllib.error import URLError
from urllib.request import Request, urlopen

import argparse
import hashlib
import json
import os
import re
import sys
import time
import unicodedata

BASE_URL = "https://torappu.prts.wiki"
MIN_INTERVAL = 0.5
DEFAULT_TIMEOUT = 90.0
CACHE_REL = Path("reference") / "prts_cache"
USER_AGENT = "ST-Ark-StoryPlayer/0.1 (+local build)"

ENDPOINTS: dict[str, str] = {
    "character_table": "/gamedata/latest/excel/character_table.json",
    "char_meta_table": "/gamedata/latest/excel/char_meta_table.json",
    "char_patch_table": "/gamedata/latest/excel/char_patch_table.json",
    "version": "/api/v1/version",
}

REQUIRED_TABLES = ("character_table", "char_meta_table", "char_patch_table")

# AVG 立绘包的形态/服装词；只用于剥掉词法尾缀，不做语义猜测。
_FORM_TOKENS = frozenset(
    {"summer", "winter", "spring", "autumn", "skin", "outfit", "story", "ed"}
)
# 只允许这些长词黏在代号尾部（``mizukisummer``）；``ed`` 等短词必须独立成段，
# 否则 ``weed`` 会被误剥成 ``we``。
_COMPOUND_FORM_WORDS = frozenset(
    {"summer", "winter", "spring", "autumn", "skin", "outfit", "story"}
)
_FORM_SHORT_TOKENS = frozenset({"n", "ns", "na", "ex", "sp"})
_NON_OPERATOR_STEMS = frozenset({"doc"})
_PACK_PREFIXES = ("avgnew_", "avg_", "new_", "char_")
_VARIANT_RE = re.compile(r"_\d{1,2}$")
_CHAR_ID_RE = re.compile(r"^char_(?P<number>[^_]+)_(?P<suffix>.+)$")
_ALNUM_RE = re.compile(r"[^0-9a-z\u4e00-\u9fff]+")
SIMILARITY_THRESHOLD = 0.72


def sha256_digest(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def normalize_key(value: str | None) -> str:
    """名字/称呼归一：NFKC → lower → 只保留字母、数字与汉字。"""
    if not value:
        return ""
    folded = unicodedata.normalize("NFKC", value).lower()
    return _ALNUM_RE.sub("", folded)


def similarity(left: str, right: str) -> float:
    if not left or not right:
        return 0.0
    return SequenceMatcher(None, left, right).ratio()


def pack_stem(pack: str) -> str:
    """去 ``#...``、已知前缀与尾部 ``_N`` 变体。"""
    head = pack.split("#", 1)[0].strip().lower()
    for prefix in _PACK_PREFIXES:
        if head.startswith(prefix):
            head = head[len(prefix) :]
            break
    return _VARIANT_RE.sub("", head)


def strip_form_suffix(stem: str) -> str:
    """剥掉形态/服装词尾（``_summer``、``mizukisummer`` → ``mizuki``）。"""
    tokens = [token for token in stem.split("_") if token]
    while len(tokens) > 1 and tokens[-1] in _FORM_SHORT_TOKENS:
        tokens.pop()
    while len(tokens) > 1 and tokens[-1] in _FORM_TOKENS:
        tokens.pop()
    if tokens:
        last = tokens[-1]
        for word in sorted(_COMPOUND_FORM_WORDS, key=len, reverse=True):
            if last.endswith(word) and len(last) > len(word):
                tokens[-1] = last[: -len(word)]
                break
    return "_".join(tokens)


def numeric_of(char_id: str) -> int | None:
    match = _CHAR_ID_RE.match(char_id)
    if match is None:
        return None
    number = match.group("number")
    return int(number) if number.isdigit() else None


def suffix_of(char_id: str) -> str:
    match = _CHAR_ID_RE.match(char_id)
    return match.group("suffix") if match is not None else ""


def _record(entry: Mapping[str, object], *, is_patch: bool) -> dict[str, object]:
    name = entry.get("name")
    appellation = entry.get("appellation")
    profession = entry.get("profession")
    sub_profession = entry.get("subProfessionId")
    sort_index = entry.get("sortIndex")
    return {
        "name": name if isinstance(name, str) else None,
        "appellation": appellation if isinstance(appellation, str) else None,
        "profession": profession if isinstance(profession, str) else None,
        "subProfessionId": sub_profession if isinstance(sub_profession, str) else None,
        "sortIndex": sort_index
        if isinstance(sort_index, int) and not isinstance(sort_index, bool)
        else None,
        "isSpChar": bool(entry.get("isSpChar")) and not is_patch,
        "isPatch": is_patch,
    }


def _latest_version(payload: object) -> dict[str, object]:
    entries: list[dict[str, object]] = []
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, Mapping):
                entries.append(dict(item))
    elif isinstance(payload, Mapping):
        entries.append(dict(payload))
    latest: dict[str, object] | None = None
    for entry in entries:
        if latest is None:
            latest = entry
            continue
        current_id = entry.get("id")
        latest_id = latest.get("id")
        if isinstance(current_id, int) and isinstance(latest_id, int):
            if current_id >= latest_id:
                latest = entry
        elif isinstance(current_id, int):
            latest = entry
    if latest is None:
        return {"latestId": None, "clientVersion": None, "resVersion": None}
    return {
        "latestId": latest.get("id"),
        "clientVersion": latest.get("clientVersion"),
        "resVersion": latest.get("resVersion"),
    }


def build_prts_index(
    character_table: Mapping[str, object],
    char_meta_table: Mapping[str, object],
    char_patch_table: Mapping[str, object],
    version_payload: object = None,
    table_hashes: Mapping[str, str] | None = None,
) -> dict[str, object]:
    """把三张真表整理成可复算的 ``charId → 元数据`` 与异格分组索引。"""
    characters: dict[str, dict[str, object]] = {}
    for char_id, entry in character_table.items():
        if not isinstance(char_id, str) or not char_id.startswith("char_"):
            continue
        if not isinstance(entry, Mapping):
            continue
        characters[char_id] = _record(entry, is_patch=False)

    patch_table = char_patch_table.get("patchChars")
    patch_chars = patch_table if isinstance(patch_table, Mapping) else {}
    for char_id, entry in patch_chars.items():
        if not isinstance(char_id, str) or not char_id.startswith("char_"):
            continue
        if not isinstance(entry, Mapping):
            continue
        characters[char_id] = _record(entry, is_patch=True)

    sp_groups_raw = char_meta_table.get("spCharGroups")
    sp_groups_raw = sp_groups_raw if isinstance(sp_groups_raw, Mapping) else {}
    groups: list[dict[str, object]] = []
    for base_id, members in sp_groups_raw.items():
        if not isinstance(base_id, str) or not isinstance(members, list):
            continue
        member_ids = [item for item in members if isinstance(item, str)]
        if len(member_ids) <= 1:
            continue
        groups.append({"groupId": base_id, "kind": "alter", "members": member_ids})

    infos = char_patch_table.get("infos")
    infos = infos if isinstance(infos, Mapping) else {}
    for base_id, info in infos.items():
        if not isinstance(base_id, str) or not isinstance(info, Mapping):
            continue
        tmpl_ids = info.get("tmplIds")
        if not isinstance(tmpl_ids, list):
            continue
        member_ids = [item for item in tmpl_ids if isinstance(item, str)]
        if len(member_ids) <= 1:
            continue
        groups.append({"groupId": base_id, "kind": "patch", "members": member_ids})

    groups.sort(key=lambda group: (str(group["kind"]), str(group["groupId"])))

    group_by_char: dict[str, str] = {}
    for group in groups:
        for member in group["members"]:
            group_by_char.setdefault(str(member), str(group["groupId"]))

    by_name: dict[str, list[str]] = defaultdict(list)
    by_appellation: dict[str, list[str]] = defaultdict(list)
    by_suffix: dict[str, list[str]] = defaultdict(list)
    for char_id, record in characters.items():
        name = record.get("name")
        if isinstance(name, str) and name:
            by_name[name].append(char_id)
        appellation = record.get("appellation")
        if isinstance(appellation, str) and appellation:
            by_appellation[normalize_key(appellation)].append(char_id)
        suffix = suffix_of(char_id)
        if suffix:
            by_suffix[suffix].append(char_id)

    groups_by_base_name: dict[str, list[str]] = defaultdict(list)
    for group in groups:
        base_id = str(group["groupId"])
        base = characters.get(base_id)
        if base is None:
            continue
        name = base.get("name")
        if isinstance(name, str) and name:
            groups_by_base_name[name].append(base_id)

    return {
        "characters": characters,
        "groups": groups,
        "groupByChar": group_by_char,
        "byName": {key: sorted(value) for key, value in by_name.items()},
        "byAppellation": {
            key: sorted(value) for key, value in by_appellation.items()
        },
        "bySuffix": {key: sorted(value) for key, value in by_suffix.items()},
        "groupsByBaseName": {
            key: sorted(value) for key, value in groups_by_base_name.items()
        },
        "version": _latest_version(version_payload),
        "source": {"tables": dict(table_hashes or {})},
    }


def _unmapped(reason: str) -> dict[str, object]:
    return {
        "charId": None,
        "mappingReason": reason,
        "isAlter": None,
        "baseCharId": None,
        "alterGroupId": None,
        "alterGroup": [],
        "forms": [],
    }


def _form_entry(
    char_id: str, kind: str, index: Mapping[str, object]
) -> dict[str, object]:
    characters = index["characters"]
    record = characters.get(char_id, {}) if isinstance(characters, Mapping) else {}
    profession = record.get("profession") if isinstance(record, Mapping) else None
    name = record.get("name") if isinstance(record, Mapping) else None
    return {
        "charId": char_id,
        "name": name if isinstance(name, str) else None,
        "kind": kind,
        "profession": profession if isinstance(profession, str) else None,
        "source": "prts-wiki",
    }


def _group_info(
    char_id: str, index: Mapping[str, object]
) -> tuple[dict[str, object] | None, int]:
    group_by_char = index["groupByChar"]
    group_id = group_by_char.get(char_id) if isinstance(group_by_char, Mapping) else None
    if not isinstance(group_id, str):
        return None, -1
    groups = index["groups"]
    if not isinstance(groups, list):
        return None, -1
    for group in groups:
        if not isinstance(group, Mapping):
            continue
        if group.get("groupId") != group_id:
            continue
        members = group.get("members")
        if not isinstance(members, list):
            return None, -1
        for position, member in enumerate(members):
            if member == char_id:
                return dict(group), position
    return None, -1


def _resolved(char_id: str, reason: str, index: Mapping[str, object]) -> dict[str, object]:
    group, position = _group_info(char_id, index)
    if group is None:
        return {
            "charId": char_id,
            "mappingReason": reason,
            "isAlter": False,
            "baseCharId": char_id,
            "alterGroupId": None,
            "alterGroup": [],
            "forms": [_form_entry(char_id, "base", index)],
        }
    members = [str(member) for member in group.get("members", [])]
    kind = "patch" if group.get("kind") == "patch" else "alter"
    forms: list[dict[str, object]] = []
    for form_position, member in enumerate(members):
        member_kind = "base" if form_position == 0 else kind
        forms.append(_form_entry(member, member_kind, index))
    return {
        "charId": char_id,
        "mappingReason": reason,
        "isAlter": position > 0 and kind == "alter",
        "baseCharId": members[0] if members else char_id,
        "alterGroupId": str(group.get("groupId")),
        "alterGroup": members,
        "forms": forms,
    }


def _unique(values: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        ordered.append(value)
    return ordered


def map_pack(
    pack: str,
    catalog_name: str | None,
    form: str,
    index: Mapping[str, object] | None,
) -> dict[str, object]:
    """把单个 AVG 包映射到 PRTS ``charId``；只接受唯一、可复核的命中。"""
    if form == "npc":
        return _unmapped("npc-pack")
    if not isinstance(index, Mapping):
        return _unmapped("prts-unavailable")

    characters = index.get("characters")
    if not isinstance(characters, Mapping):
        return _unmapped("prts-unavailable")
    stem = pack_stem(pack)
    if not stem:
        return _unmapped("no-unique-match")
    if stem in _NON_OPERATOR_STEMS:
        return _unmapped("reserved-non-operator")

    exact_id = f"char_{stem}"
    exact = characters.get(exact_id)
    if isinstance(exact, Mapping):
        reason = "prts:patch" if exact.get("isPatch") else "prts:exact"
        return _resolved(exact_id, reason, index)

    stripped = strip_form_suffix(stem)
    if stripped and stripped != stem:
        base_id = f"char_{stripped}"
        base = characters.get(base_id)
        if isinstance(base, Mapping):
            reason = "prts:patch" if base.get("isPatch") else "prts:base-affix"
            return _resolved(base_id, reason, index)

    token = stripped.split("_")[-1] if stripped else ""
    numeric = numeric_of(f"char_{stem}")
    if numeric is not None:
        by_suffix = index.get("bySuffix")
        by_suffix = by_suffix if isinstance(by_suffix, Mapping) else {}
        matches = by_suffix.get(token)
        if isinstance(matches, list) and len(matches) == 1:
            return _resolved(str(matches[0]), "prts:token-suffix", index)

        by_appellation = index.get("byAppellation")
        by_appellation = by_appellation if isinstance(by_appellation, Mapping) else {}
        matches = by_appellation.get(normalize_key(token))
        if isinstance(matches, list) and len(matches) == 1:
            return _resolved(str(matches[0]), "prts:appellation", index)
    groups_by_base_name = index.get("groupsByBaseName")
    groups_by_base_name = (
        groups_by_base_name if isinstance(groups_by_base_name, Mapping) else {}
    )
    groups = index.get("groups")
    groups = groups if isinstance(groups, list) else []
    group_candidates: list[str] = []
    if catalog_name:
        for group_id in groups_by_base_name.get(catalog_name, []):
            for group in groups:
                if not isinstance(group, Mapping) or group.get("groupId") != group_id:
                    continue
                members = group.get("members")
                if not isinstance(members, list):
                    continue
                for member in members:
                    if not isinstance(member, str):
                        continue
                    if numeric is not None and numeric_of(member) == numeric:
                        group_candidates.append(member)
    group_candidates = _unique(group_candidates)
    if len(group_candidates) == 1:
        return _resolved(
            group_candidates[0], "prts:alter-group-numbering", index
        )
    if len(group_candidates) > 1:
        return _unmapped("ambiguous-alter-group-numbering")

    by_name = index.get("byName")
    by_name = by_name if isinstance(by_name, Mapping) else {}
    name_candidates = by_name.get(catalog_name, []) if catalog_name else []
    name_candidates = (
        [item for item in name_candidates if isinstance(item, str)]
        if isinstance(name_candidates, list)
        else []
    )
    if numeric is not None:
        numbered = [
            char_id for char_id in name_candidates if numeric_of(char_id) == numeric
        ]
        if len(numbered) == 1:
            return _resolved(numbered[0], "prts:name-numbering", index)
        if len(numbered) > 1:
            return _unmapped("ambiguous-name-numbering")

    weak: list[str] = []
    for char_id in name_candidates:
        suffix_score = similarity(token, suffix_of(char_id))
        record = characters.get(char_id)
        appellation = record.get("appellation") if isinstance(record, Mapping) else None
        appellation_score = similarity(token, normalize_key(appellation))
        if max(suffix_score, appellation_score) >= SIMILARITY_THRESHOLD:
            weak.append(char_id)
    weak = _unique(weak)
    if len(weak) == 1:
        return _resolved(weak[0], "prts:name-similarity", index)
    if len(weak) > 1:
        return _unmapped("ambiguous-name-similarity")

    return _unmapped("no-unique-match")


def _cache_path(cache_dir: Path, name: str) -> Path:
    return cache_dir / f"{name}.json"


def _read_cache(path: Path) -> bytes | None:
    try:
        return path.read_bytes()
    except OSError:
        return None


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def fetch_json(
    name: str,
    *,
    cache_dir: Path,
    base_url: str = BASE_URL,
    timeout: float = DEFAULT_TIMEOUT,
    force: bool = False,
) -> tuple[bytes, bool]:
    """抓取单个 JSON；成功写缓存，失败回退旧缓存。返回 ``(bytes, from_cache)``。"""
    if name not in ENDPOINTS:
        raise KeyError(f"未知端点：{name}")
    path = _cache_path(cache_dir, name)
    if not force:
        cached = _read_cache(path)
        if cached is not None:
            try:
                json.loads(cached.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                cached = None
            if cached is not None:
                return cached, True

    url = f"{base_url.rstrip('/')}{ENDPOINTS[name]}"
    request = Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urlopen(request, timeout=timeout) as response:
            data = response.read()
        json.loads(data.decode("utf-8"))
    except (OSError, URLError, UnicodeDecodeError, json.JSONDecodeError) as error:
        cached = _read_cache(path)
        if cached is None:
            raise RuntimeError(f"抓取 {url} 失败且无旧缓存：{error}") from error
        print(f"[prts] 抓取 {name} 失败，沿用旧缓存：{error}", file=sys.stderr)
        return cached, True
    _atomic_write(path, data)
    return data, False


def fetch_tables(
    *,
    cache_dir: str | Path,
    base_url: str = BASE_URL,
    timeout: float = DEFAULT_TIMEOUT,
    force: bool = False,
    min_interval: float = MIN_INTERVAL,
) -> dict[str, object]:
    """按固定顺序串行抓取三张角色表与版本表（并发 1，≤2 req/s）。"""
    directory = Path(cache_dir)
    tables: dict[str, object] = {}
    last_request = 0.0
    for name in (*REQUIRED_TABLES, "version"):
        if last_request:
            time.sleep(max(0.0, min_interval - (time.monotonic() - last_request)))
        data, from_cache = fetch_json(
            name,
            cache_dir=directory,
            base_url=base_url,
            timeout=timeout,
            force=force,
        )
        last_request = time.monotonic()
        tables[name] = json.loads(data.decode("utf-8"))
        state = "cache" if from_cache else "network"
        print(f"[prts] {name}: {len(data)} B ({state})")
    return tables


def load_prts_tables(cache_dir: str | Path) -> dict[str, object]:
    directory = Path(cache_dir)
    tables: dict[str, object] = {}
    for name in (*REQUIRED_TABLES, "version"):
        path = _cache_path(directory, name)
        data = _read_cache(path)
        if data is None:
            raise FileNotFoundError(f"缺少 PRTS 缓存：{path}")
        tables[name] = json.loads(data.decode("utf-8"))
    return tables


def load_prts_index(cache_dir: str | Path) -> dict[str, object]:
    directory = Path(cache_dir)
    tables = load_prts_tables(directory)
    hashes: dict[str, str] = {}
    for name in (*REQUIRED_TABLES, "version"):
        data = _read_cache(_cache_path(directory, name))
        if data is not None:
            hashes[name] = sha256_digest(data)
    character_table = tables["character_table"]
    char_meta_table = tables["char_meta_table"]
    char_patch_table = tables["char_patch_table"]
    if not all(
        isinstance(table, Mapping)
        for table in (character_table, char_meta_table, char_patch_table)
    ):
        raise ValueError("PRTS 表必须是 JSON 对象")
    return build_prts_index(
        character_table,
        char_meta_table,
        char_patch_table,
        tables.get("version"),
        hashes,
    )


def _default_cache_dir() -> Path:
    return Path(__file__).resolve().parents[2] / CACHE_REL


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="抓取并缓存 PRTS 角色元数据")
    parser.add_argument("--cache-dir", default=str(_default_cache_dir()))
    parser.add_argument("--base-url", default=BASE_URL)
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
    parser.add_argument("--min-interval", type=float, default=MIN_INTERVAL)
    parser.add_argument("--force", action="store_true", help="忽略旧缓存重新抓取")
    args = parser.parse_args(argv)

    tables = fetch_tables(
        cache_dir=args.cache_dir,
        base_url=args.base_url,
        timeout=args.timeout,
        force=args.force,
        min_interval=args.min_interval,
    )
    index = build_prts_index(
        tables["character_table"],
        tables["char_meta_table"],
        tables["char_patch_table"],
        tables.get("version"),
    )
    print(
        "characters: "
        f"{len(index['characters'])} groups: {len(index['groups'])} "
        f"version: {index['version']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
