"""地点词 → 背景 id 的共现统计 → ``reference/tagging_tasks/stats/bg_location.json``。

独立于 ``story_stats.py``：只读剧本与索引，不改既有产物。对每个
``[Background(image=...)]`` / ``[background(...)]`` / ``[bg(...)]`` 指令取前后各
12 行的文本窗口，统计 CJK 2–4 字连续片段与已知地名别名的共现次数。

输出只含 token 与计数，绝不落任何句子或剧情原文。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path
from typing import Iterable, Iterator

import argparse
import json
import re

from arkpipe.index_build import canonical_json
from arkpipe.normalize import normalize_id
from arkpipe.paths import (
    default_index_dir,
    default_mappings_dir,
    default_stories_dir,
    default_work_root,
    ensure_dir,
    iso_timestamp,
)
from arkpipe.story_scan import (
    iter_commands,
    iter_story_files,
    load_json,
    parse_args,
    read_text,
    strip_commands,
)

SCHEMA_VERSION = 1
WINDOW_LINES = 12
TOP_TOKENS = 30
TOP_ALIAS = 20
MAX_TOKEN_CHARS = 8

CJK_RUN_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]+")

# 实际语料里的背景指令名（大小写折叠后）：Background / background，外加保留别名 bg。
BACKGROUND_COMMANDS = frozenset({"background", "bg"})

_IMAGE_KEYS = ("image", "bg", "id", "name")

DEFAULT_ALIASES: tuple[str, ...] = (
    "切城",
    "切尔诺伯格",
    "切尔诺伯格市",
    "chernobog",
    "龙门",
    "龙门外环",
    "罗德岛",
    "乌萨斯",
    "维多利亚",
    "莱塔尼亚",
    "卡兹戴尔",
    "萨尔贡",
    "叙拉古",
    "谢拉格",
    "哥伦比亚",
    "玻利瓦尔",
    "雷姆必拓",
    "东国",
    "炎国",
)

DEFAULT_QUERIES: tuple[str, ...] = ("切城", "切尔诺伯格", "chernobog")

# 单个背景的 token 累加器上限；只保留高频词，Top 30 不受影响。
_PRUNE_THRESHOLD = 6000
_PRUNE_KEEP = 4000


def default_backgrounds_index() -> Path:
    return default_index_dir() / "backgrounds.json"


def default_containers_index() -> Path:
    return default_mappings_dir() / "avg_container_index.json"


def default_bg_location_path() -> Path:
    return default_work_root() / "stats" / "bg_location.json"


def default_bg_location_query_path() -> Path:
    return default_work_root() / "stats" / "bg_location_query.json"


def _normalize_aliases(aliases: Iterable[str]) -> tuple[str, ...]:
    out: set[str] = set()
    for raw in aliases:
        value = normalize_id(str(raw))
        if value:
            out.add(value)
    return tuple(sorted(out))


def _build_alias_matchers(
    aliases: Iterable[str],
) -> list[tuple[str, re.Pattern[str] | None]]:
    """返回需要额外计数的别名；CJK 2–4 字别名已由滑窗切片覆盖，跳过。"""
    matchers: list[tuple[str, re.Pattern[str] | None]] = []
    for alias in _normalize_aliases(aliases):
        if alias.isascii():
            matchers.append((alias, re.compile(re.escape(alias), re.IGNORECASE)))
        elif len(alias) > 4:
            matchers.append((alias, None))
    return matchers


def _positional_arg(args_text: str) -> str:
    """``bg("xxx")`` 这类无 ``key=`` 的位置参数兜底。"""
    if not args_text or "=" in args_text:
        return ""
    first = args_text.split(",", 1)[0].strip()
    if len(first) >= 2 and first[0] == first[-1] and first[0] in "\"'":
        first = first[1:-1]
    return first if re.fullmatch(r"[A-Za-z0-9_.:#$ -]+", first) else ""


def _directive_image(args_text: str) -> str:
    args = parse_args(args_text)
    for key in _IMAGE_KEYS:
        value = args.get(key)
        if value:
            return value
    return _positional_arg(args_text)


def iter_background_directives(lines: list[str]) -> Iterator[tuple[int, str]]:
    """产出 ``(行号, 背景 id)``；同一行多个指令按出现顺序。"""
    for index, line in enumerate(lines):
        if "[" not in line:
            continue
        for command in iter_commands(line):
            if command.name.lower() not in BACKGROUND_COMMANDS:
                continue
            image = _directive_image(command.args)
            if not image:
                continue
            bg_id = normalize_id(image)
            if bg_id:
                yield index, bg_id


def _count_window(
    text: str, matchers: list[tuple[str, re.Pattern[str] | None]]
) -> Counter[str]:
    counter: Counter[str] = Counter()
    for match in CJK_RUN_RE.finditer(text):
        run = match.group(0)
        length = len(run)
        for size in (2, 3, 4):
            if length < size:
                continue
            for start in range(length - size + 1):
                counter[run[start : start + size]] += 1
    for alias, pattern in matchers:
        count = len(pattern.findall(text)) if pattern is not None else text.count(alias)
        if count:
            counter[alias] += count
    return counter


def _prune(counter: Counter[str], protected: frozenset[str]) -> None:
    if len(counter) <= _PRUNE_THRESHOLD:
        return
    kept = {token: count for token, count in counter.items() if token in protected}
    rest = [
        (token, count)
        for token, count in counter.items()
        if token not in protected
    ]
    rest.sort(key=lambda kv: (-kv[1], kv[0]))
    kept.update(rest[: max(_PRUNE_KEEP - len(kept), 0)])
    counter.clear()
    counter.update(kept)


def collect(
    *,
    stories: str | Path,
    generated_at: str,
    aliases: Iterable[str] = DEFAULT_ALIASES,
    window: int = WINDOW_LINES,
    top_tokens: int = TOP_TOKENS,
    top_alias: int = TOP_ALIAS,
    limit: int | None = None,
) -> dict[str, object]:
    """单次遍历剧本目录，返回可直接落盘的统计结构。"""
    if window < 0:
        raise ValueError("window 不能为负")
    alias_set = frozenset(_normalize_aliases(aliases))
    matchers = _build_alias_matchers(alias_set)
    cooc: dict[str, Counter[str]] = defaultdict(Counter)
    story_sets: dict[str, set[str]] = defaultdict(set)

    base = Path(stories)
    for path in iter_story_files(base, limit=limit):
        rel = path.relative_to(base).as_posix()
        text = read_text(path)
        if not text:
            continue
        lines = text.splitlines()
        stripped = [strip_commands(line) for line in lines]
        for index, bg_id in iter_background_directives(lines):
            story_sets[bg_id].add(rel)
            lo = max(0, index - window)
            hi = min(len(lines), index + window + 1)
            window_text = "\n".join(stripped[lo:hi])
            if not window_text:
                continue
            counts = _count_window(window_text, matchers)
            bucket = cooc[bg_id]
            for token, count in counts.items():
                bucket[token] += count
            _prune(bucket, alias_set)

    backgrounds: list[dict[str, object]] = []
    alias_lists: dict[str, list[tuple[int, str]]] = defaultdict(list)
    for bg_id in sorted(cooc):
        tokens = sorted(cooc[bg_id].items(), key=lambda kv: (-kv[1], kv[0]))
        backgrounds.append(
            {
                "bgId": bg_id,
                "stories": len(story_sets[bg_id]),
                "tokens": [
                    {"token": token, "count": count}
                    for token, count in tokens[:top_tokens]
                ],
            }
        )
        # aliasIndex 只索引「已输出的 Top-N 词」与「已知地名别名」，避免把每个
        # CJK 片段都展开成全库反表（全量会到 100 MB 级别）。
        emitted = {token for token, _ in tokens[:top_tokens]}
        emitted.update(token for token, _ in tokens if token in alias_set)
        for token in sorted(emitted):
            alias_lists[token].append((cooc[bg_id][token], bg_id))

    alias_index: dict[str, list[dict[str, object]]] = {}
    for token in sorted(alias_lists):
        ranked = sorted(alias_lists[token], key=lambda pair: (-pair[0], pair[1]))
        alias_index[token] = [
            {"bgId": bg_id, "count": count} for count, bg_id in ranked[:top_alias]
        ]

    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": generated_at,
        "backgrounds": backgrounds,
        "aliasIndex": alias_index,
    }


def _levenshtein(left: str, right: str) -> int:
    if left == right:
        return 0
    if len(left) < len(right):
        left, right = right, left
    previous = list(range(len(right) + 1))
    for i, a in enumerate(left, 1):
        current = [i]
        for j, b in enumerate(right, 1):
            current.append(
                min(
                    previous[j] + 1,
                    current[j - 1] + 1,
                    previous[j - 1] + (a != b),
                )
            )
        previous = current
    return previous[-1]


def nearest_tokens(
    tokens: Iterable[str], query: str, *, count: int = 3
) -> list[str]:
    """按「子串优先 → 编辑距离 → 更短 token」取最相近的若干 token。"""
    needle = normalize_id(query)
    scored: list[tuple[int, int, int, str]] = []
    for token in tokens:
        if not token:
            continue
        substring = needle in token or token in needle
        scored.append(
            (0 if substring else 1, _levenshtein(needle, token), -len(token), token)
        )
    scored.sort()
    return [entry[3] for entry in scored[:count]]


def query_alias(
    alias_index: dict[str, list[dict[str, object]]],
    query: str,
    *,
    top: int = 10,
) -> dict[str, object]:
    needle = normalize_id(query)
    exact = alias_index.get(needle)
    if exact:
        return {
            "query": query,
            "matched": True,
            "token": needle,
            "matches": exact[:top],
            "nearest": [],
        }
    return {
        "query": query,
        "matched": False,
        "token": None,
        "matches": [],
        "nearest": nearest_tokens(alias_index, query, count=3),
    }


def load_background_paths(path: str | Path) -> dict[str, str]:
    """``backgrounds.json`` → ``{bgId: 相对 game_assets 的 path}``。"""
    if not Path(path).is_file():
        return {}
    payload = load_json(path)
    if not isinstance(payload, dict):
        return {}
    entries = payload.get("backgrounds")
    if not isinstance(entries, list):
        return {}
    out: dict[str, str] = {}
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        bg_id = entry.get("id")
        rel = entry.get("path")
        if isinstance(bg_id, str) and isinstance(rel, str) and bg_id and rel:
            out[bg_id] = rel
    return out


def load_container_basenames(path: str | Path) -> set[str]:
    """``avg_container_index.json`` → 资源文件名集合（小写）。"""
    if not Path(path).is_file():
        return set()
    payload = load_json(path)
    if not isinstance(payload, dict):
        return set()
    return {Path(str(key)).name.lower() for key in payload}


def describe_query(
    result: dict[str, object],
    background_paths: dict[str, str],
    container_basenames: set[str],
    assets_root: str | Path,
) -> dict[str, object]:
    """给查询结果补上 path / 文件存在性 / 容器命中。"""
    root = Path(assets_root)
    matches: list[dict[str, object]] = []
    for item in result.get("matches", []):  # type: ignore[union-attr]
        if not isinstance(item, dict):
            continue
        bg_id = str(item.get("bgId"))
        rel = background_paths.get(bg_id)
        exists = bool(rel) and (root / rel).is_file()  # type: ignore[operator]
        matches.append(
            {
                "bgId": bg_id,
                "count": item.get("count"),
                "path": rel,
                "exists": exists,
                "inContainer": bool(rel)
                and Path(rel).name.lower() in container_basenames,
            }
        )
    return {
        "query": result.get("query"),
        "matched": bool(result.get("matched")),
        "token": result.get("token"),
        "matches": matches,
        "nearest": result.get("nearest", []),
    }


def _write_json(path: Path, payload: object) -> int:
    ensure_dir(path.parent)
    data = canonical_json(payload)
    path.write_bytes(data)
    return len(data)


def _load_existing(path: Path) -> dict[str, object] | None:
    if not path.is_file():
        return None
    payload = load_json(path)
    return payload if isinstance(payload, dict) else None


def _query_summary(
    index: dict[str, object],
    queries: Iterable[str],
    *,
    generated_at: str,
    top: int = 5,
) -> dict[str, object]:
    alias_index = index.get("aliasIndex")
    if not isinstance(alias_index, dict):
        alias_index = {}
    rows: list[dict[str, object]] = []
    for query in queries:
        result = query_alias(alias_index, query, top=top)
        if not result["matched"]:
            continue
        rows.append(
            {
                "query": query,
                "top5": [
                    {"bgId": item["bgId"], "count": item["count"]}
                    for item in result["matches"]  # type: ignore[union-attr]
                ],
            }
        )
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": generated_at,
        "queries": rows,
    }


def build(
    *,
    stories: str | Path,
    out: str | Path,
    query_out: str | Path,
    backgrounds: str | Path,
    containers: str | Path,
    generated_at: str,
    aliases: Iterable[str],
    window: int,
    limit: int | None,
) -> dict[str, object]:
    payload = collect(
        stories=stories,
        generated_at=generated_at,
        aliases=aliases,
        window=window,
        limit=limit,
    )
    size = _write_json(Path(out), payload)

    summary = _query_summary(
        payload, DEFAULT_QUERIES, generated_at=generated_at
    )
    query_path = Path(query_out)
    if summary["queries"]:
        _write_json(query_path, summary)
    elif query_path.is_file():
        query_path.unlink()

    print(f"bg_location: {out} ({size} B)")
    print(
        "backgrounds: "
        f"{len(payload['backgrounds'])} aliasTokens: {len(payload['aliasIndex'])}"
    )
    return payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="地点词与背景 id 的共现统计")
    parser.add_argument("--stories", default=str(default_stories_dir()))
    parser.add_argument("--backgrounds", default=str(default_backgrounds_index()))
    parser.add_argument("--containers", default=str(default_containers_index()))
    parser.add_argument("--out", default=str(default_bg_location_path()))
    parser.add_argument(
        "--query-out", default=str(default_bg_location_query_path())
    )
    parser.add_argument("--fixed-time", default=None, help="固定时间戳（ISO-8601 或 epoch）")
    parser.add_argument("--limit", type=int, default=None, help="只扫描前 N 个文件")
    parser.add_argument("--window", type=int, default=WINDOW_LINES)
    parser.add_argument(
        "--aliases", default=None, help="逗号分隔的额外别名（追加到内置表）"
    )
    parser.add_argument("--query", default=None, help="查询地点词，不写产物")
    parser.add_argument("--json", action="store_true", help="查询结果以 JSON 输出")
    parser.add_argument("--rebuild", action="store_true", help="查询前强制重算")
    args = parser.parse_args(argv)

    aliases = list(DEFAULT_ALIASES)
    if args.aliases:
        aliases.extend(part for part in args.aliases.split(",") if part.strip())
    generated_at = iso_timestamp(args.fixed_time)
    out_path = Path(args.out)

    if args.query is not None:
        payload = None if args.rebuild else _load_existing(out_path)
        if payload is None:
            payload = collect(
                stories=args.stories,
                generated_at=generated_at,
                aliases=aliases,
                window=args.window,
                limit=args.limit,
            )
        alias_index = payload.get("aliasIndex")
        if not isinstance(alias_index, dict):
            alias_index = {}
        result = query_alias(alias_index, args.query, top=10)
        described = describe_query(
            result,
            load_background_paths(args.backgrounds),
            load_container_basenames(args.containers),
            Path(args.stories).parent,
        )
        if args.json:
            print(
                json.dumps(described, ensure_ascii=False, indent=2, sort_keys=True)
            )
        elif not described["matched"]:
            print("no_match")
            nearest = described.get("nearest") or []
            print("nearest: " + ", ".join(str(token) for token in nearest))
        else:
            print(f"query: {described['query']} -> {described['token']}")
            for row in described["matches"]:  # type: ignore[union-attr]
                print(
                    f"{row['bgId']}\tcount={row['count']}\t"
                    f"path={row['path']}\texists={str(row['exists']).lower()}\t"
                    f"inContainer={str(row['inContainer']).lower()}"
                )
        return 0

    build(
        stories=args.stories,
        out=args.out,
        query_out=args.query_out,
        backgrounds=args.backgrounds,
        containers=args.containers,
        generated_at=generated_at,
        aliases=aliases,
        window=args.window,
        limit=args.limit,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
