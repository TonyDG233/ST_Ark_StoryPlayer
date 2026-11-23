"""剧本文本扫描：纯函数，只产出统计量，不写盘、不保留正文。

输入是 ``1_stories`` 下的 ``.txt``（纯文本方括号 DSL）。所有解析都是容错的：
标签未闭合、参数畸形、编码异常都不会抛错，只会让该行按「无法解析」处理。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

import json
import re

from . import SCHEMA_VERSION
from .normalize import (
    SpriteRef,
    is_probable_pack,
    normalize_id,
    normalize_name,
)

SPEAKER_RE = re.compile(r'\[name="([^"]*)"', re.IGNORECASE)
_TOKEN_RE = re.compile(
    r"[A-Za-z0-9_]+|[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+"
)

CHARACTER_COMMANDS = frozenset({"charslot", "character"})
BACKGROUND_COMMANDS = frozenset({"background", "backgroundtween"})
MUSIC_COMMANDS = frozenset({"playmusic"})
ARG_NAME_ALIASES = {"nameage": "name", "blok": "block"}

KNOWN_OPS = frozenset(
    {
        "header",
        "name",
        "dialog",
        "popupdialog",
        "delay",
        "background",
        "backgroundtween",
        "image",
        "imagetween",
        "character",
        "charslot",
        "blocker",
        "camerashake",
        "playmusic",
        "stopmusic",
        "playsound",
        "stopsound",
        "musicvolume",
        "soundvolume",
        "subtitle",
        "sticker",
        "predicate",
        "decision",
        "characteraction",
        "cameraeffect",
        "curtain",
        "interlude",
        "effect",
        "bgeffect",
        "multiline",
        "tutorial",
        "withdraw",
        "playanim",
        "naration",
        "narration",
        "animtext",
        "focusout",
        "inputblocker",
        "charactercutin",
        "end",
        "executeactionarray",
        "summonenemy",
        "summontrap",
        "createeffect",
        "startsystem",
        "executeaction",
    }
)

_EMOTION_PRUNE_THRESHOLD = 1024
_EMOTION_PRUNE_KEEP = 512


class Command(tuple):
    """``(name, args_text)``；用 tuple 子类保持轻量。"""

    __slots__ = ()

    def __new__(cls, name: str, args: str) -> "Command":
        return super().__new__(cls, (name, args))

    @property
    def name(self) -> str:
        return self[0]

    @property
    def args(self) -> str:
        return self[1]


def iter_commands(line: str) -> list[Command]:
    """逐标签扫描一行的方括号指令（大小写原样返回）。

    仅识别 ``[Name]`` / ``[Name(args)]``；括号内引号与嵌套括号按平衡规则跳过。
    """
    out: list[Command] = []
    i = 0
    n = len(line)
    while i < n:
        if line[i] != "[":
            i += 1
            continue
        j = i + 1
        while j < n and line[j].isspace():
            j += 1
        k = j
        while k < n and (line[k].isalnum() or line[k] in "_.:"):
            k += 1
        if k == j:
            i += 1
            continue
        name = line[j:k]
        m = k
        while m < n and line[m].isspace():
            m += 1
        args = ""
        cursor = k
        if m < n and line[m] == "(":
            depth = 1
            quote: str | None = None
            p = m + 1
            closed = False
            while p < n:
                ch = line[p]
                if quote is not None:
                    if ch == "\\":
                        p += 2
                        continue
                    if ch == quote:
                        quote = None
                elif ch in "\"'":
                    quote = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        args = line[m + 1 : p]
                        cursor = p + 1
                        closed = True
                        break
                p += 1
            if not closed:
                out.append(Command(name, args))
                return out
        else:
            cursor = k
        tail = cursor
        while tail < n and line[tail].isspace():
            tail += 1
        if tail < n and line[tail] == "]":
            cursor = tail + 1
        elif tail < n and line[tail] == "=":
            bracket = _scan_to_bracket(line, tail)
            if bracket is not None:
                cursor = bracket
        out.append(Command(name, args))
        i = max(cursor, i + 1)
    return out


def _scan_to_bracket(line: str, start: int) -> int | None:
    """从 ``start`` 扫到引号外的 ``]``，返回其后一位；未闭合返回 ``None``。"""
    quote: str | None = None
    p = start
    n = len(line)
    while p < n:
        ch = line[p]
        if quote is not None:
            if ch == "\\":
                p += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "]":
            return p + 1
        p += 1
    return None


def strip_commands(line: str) -> str:
    """去掉所有方括号指令，返回剩余文本（同行对白）。"""
    pieces: list[str] = []
    last = 0
    i = 0
    n = len(line)
    while i < n:
        if line[i] != "[":
            i += 1
            continue
        end = _command_end(line, i)
        if end is None:
            i += 1
            continue
        pieces.append(line[last:i])
        last = end
        i = end
    pieces.append(line[last:])
    return "".join(pieces).strip()


def _command_end(line: str, start: int) -> int | None:
    n = len(line)
    j = start + 1
    while j < n and line[j].isspace():
        j += 1
    k = j
    while k < n and (line[k].isalnum() or line[k] in "_.:"):
        k += 1
    if k == j:
        return None
    m = k
    while m < n and line[m].isspace():
        m += 1
    cursor = k
    if m < n and line[m] == "(":
        depth = 1
        quote: str | None = None
        p = m + 1
        while p < n:
            ch = line[p]
            if quote is not None:
                if ch == "\\":
                    p += 2
                    continue
                if ch == quote:
                    quote = None
            elif ch in "\"'":
                quote = ch
            elif ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    cursor = p + 1
                    break
            p += 1
        else:
            return None
    tail = cursor
    while tail < n and line[tail].isspace():
        tail += 1
    if tail < n and line[tail] == "]":
        return tail + 1
    if tail < n and line[tail] == "=":
        return _scan_to_bracket(line, tail)
    return cursor


def parse_args(args_text: str) -> dict[str, str]:
    """解析 ``k=v`` 参数；键小写，值去引号，容错跳过畸形片段。"""
    result: dict[str, str] = {}
    if not args_text:
        return result
    for raw in _split_top_level(args_text):
        if "=" not in raw:
            continue
        key, _, value = raw.partition("=")
        key = key.strip().lower()
        if not key:
            continue
        key = ARG_NAME_ALIASES.get(key, key)
        result.setdefault(key, _unquote(value.strip()))
    return result


def _split_top_level(text: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    quote: str | None = None
    buf: list[str] = []
    i = 0
    while i < len(text):
        ch = text[i]
        if quote is not None:
            buf.append(ch)
            if ch == "\\" and i + 1 < len(text):
                buf.append(text[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
            buf.append(ch)
        elif ch in "([{":
            depth += 1
            buf.append(ch)
        elif ch in ")]}":
            depth -= 1
            buf.append(ch)
        elif ch == "," and depth == 0:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
        i += 1
    parts.append("".join(buf))
    return [p for p in parts if p.strip()]


def _unquote(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1].replace('\\"', '"').replace("\\'", "'")
    return value


def tokenize(text: str) -> list[str]:
    """确定性分词：ASCII 词 + CJK 二元组（无第三方分词器）。"""
    tokens: list[str] = []
    for match in _TOKEN_RE.finditer(text):
        chunk = match.group(0)
        if chunk.isascii():
            tokens.append(chunk.lower())
            continue
        if len(chunk) == 1:
            tokens.append(chunk)
        else:
            tokens.extend(chunk[i : i + 2] for i in range(len(chunk) - 1))
    return tokens


_GENERIC_HEADS = frozenset(
    {"story", "dialog", "text", "month", "guide", "training", "level", "endbook", "mechanism", "ref", "trig", "sandbox"}
)


def chapter_of(rel_path: str) -> str:
    """从文件名提取章节标识（文件名即事实）。

    ``act<N>[side|mini|...]`` 优先；主线的 ``main_<N>`` 保留章号；其余取首段。
    """
    stem = Path(rel_path).stem.lower()
    act = re.search(r"act[0-9a-z]+", stem)
    if act is not None:
        return normalize_id(act.group(0))
    main = re.search(r"\bmain_(\d+)", stem)
    if main is not None:
        return f"main_{main.group(1)}"
    leading_number = re.match(r"^(\d+)_", stem)
    if leading_number is not None:
        return leading_number.group(1)
    tokens = [t for t in stem.split("_") if t]
    if not tokens:
        return normalize_id(stem) or "unknown"
    head = tokens[0]
    if head in _GENERIC_HEADS and len(tokens) > 1:
        return normalize_id(f"{head}_{tokens[1]}")
    return normalize_id(head)


class EmotionAcc:
    """单个 ``(pack,#N$k)`` 的情绪先验累加器（只存词频与长度）。"""

    __slots__ = ("count", "chars_total", "chars_max", "tokens")

    def __init__(self) -> None:
        self.count = 0
        self.chars_total = 0
        self.chars_max = 0
        self.tokens: Counter[str] = Counter()

    def add_tokens(self, tokens: list[str], chars: int) -> None:
        if chars <= 0:
            return
        self.count += 1
        self.chars_total += chars
        if chars > self.chars_max:
            self.chars_max = chars
        self.tokens.update(tokens)
        if len(self.tokens) > _EMOTION_PRUNE_THRESHOLD:
            top = sorted(self.tokens.items(), key=lambda kv: (-kv[1], kv[0]))[
                :_EMOTION_PRUNE_KEEP
            ]
            self.tokens = Counter(dict(top))

    def to_json(self) -> dict[str, object]:
        top = sorted(self.tokens.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
        return {
            "textSampleCount": self.count,
            "charCountTotal": self.chars_total,
            "charCountMax": self.chars_max,
            "topTokens": [{"token": token, "count": count} for token, count in top],
        }


@dataclass
class Aggregate:
    """跨文件累加器。"""

    speakers: Counter[str] = field(default_factory=Counter)
    speaker_counts_display: Counter[str] = field(default_factory=Counter)
    sprites: Counter[SpriteRef] = field(default_factory=Counter)
    name2_total: int = 0
    bgms: Counter[str] = field(default_factory=Counter)
    backgrounds: Counter[str] = field(default_factory=Counter)
    commands: Counter[str] = field(default_factory=Counter)
    emotion: dict[str, EmotionAcc] = field(default_factory=dict)
    emotion_context: dict[str, EmotionAcc] = field(default_factory=dict)
    files: list[dict[str, object]] = field(default_factory=list)
    total_lines: int = 0
    files_with_commands: int = 0

    def emotion_for(self, key: str) -> EmotionAcc:
        acc = self.emotion.get(key)
        if acc is None:
            acc = EmotionAcc()
            self.emotion[key] = acc
        return acc

    def context_for(self, key: str) -> EmotionAcc:
        acc = self.emotion_context.get(key)
        if acc is None:
            acc = EmotionAcc()
            self.emotion_context[key] = acc
        return acc


def scan_text(text: str, *, rel_path: str, size_bytes: int, agg: Aggregate) -> None:
    """扫描单个文件文本；本函数不返回正文。"""
    chapter = chapter_of(rel_path)
    speakers_here: set[str] = set()
    sprite_here: set[SpriteRef] = set()
    bg_here: set[str] = set()
    bgm_here: set[str] = set()
    ops_here: Counter[str] = Counter()
    speaker_hits = 0
    lines = 0
    active_combos: set[str] = set()

    for line in text.splitlines():
        lines += 1
        if not line:
            continue
        for raw_name in SPEAKER_RE.findall(line):
            if not raw_name.strip():
                continue
            speaker_hits += 1
            folded = normalize_name(raw_name)
            agg.speakers[folded] += 1
            agg.speaker_counts_display[raw_name.strip()] += 1
            speakers_here.add(folded)

        line_sprites: list[SpriteRef] = []
        for command in iter_commands(line):
            folded_name = command.name.lower()
            ops_here[folded_name] += 1
            agg.commands[folded_name] += 1
            if folded_name in CHARACTER_COMMANDS:
                args = parse_args(command.args)
                for key in ("name", "name2"):
                    value = args.get(key)
                    if not value:
                        continue
                    ref = _parse_ref(value)
                    if ref is None:
                        continue
                    agg.sprites[ref] += 1
                    if key == "name2":
                        agg.name2_total += 1
                    sprite_here.add(ref)
                    line_sprites.append(ref)
            elif command.name.lower() in BACKGROUND_COMMANDS:
                image = parse_args(command.args).get("image")
                if image:
                    bg = normalize_id(image)
                    if bg:
                        agg.backgrounds[bg] += 1
                        bg_here.add(bg)
            elif folded_name in MUSIC_COMMANDS:
                key = parse_args(command.args).get("key")
                if key:
                    bgm = normalize_id(key)
                    if bgm:
                        agg.bgms[bgm] += 1
                        bgm_here.add(bgm)

        line_combos = {
            ref.combo for ref in line_sprites if ref.diff is not None and ref.combo
        }
        if line_sprites or active_combos:
            dialogue = strip_commands(line)
            if dialogue:
                tokens = tokenize(dialogue)
                length = len(dialogue)
                for combo in sorted(line_combos):
                    agg.emotion_for(combo).add_tokens(tokens, length)
                for combo in sorted(line_combos or active_combos):
                    agg.context_for(combo).add_tokens(tokens, length)
        if line_combos:
            active_combos = line_combos

    total_commands = sum(ops_here.values())
    actor_ids = sorted({ref.pack for ref in sprite_here})
    unmapped = sorted(name for name in ops_here if name not in KNOWN_OPS)
    agg.total_lines += lines
    if total_commands:
        agg.files_with_commands += 1
    agg.files.append(
        {
            "path": rel_path,
            "chapter": chapter,
            "bytes": size_bytes,
            "lines": lines,
            "speakerHits": speaker_hits,
            "actors": actor_ids,
            "backgrounds": sorted(bg_here),
            "bgms": sorted(bgm_here),
            "commands": total_commands,
            "unmappedOps": unmapped,
        }
    )


def _parse_ref(value: str) -> SpriteRef | None:
    from .normalize import split_sprite

    ref = split_sprite(value)
    if ref is not None:
        return ref
    plain = normalize_id(value)
    if is_probable_pack(plain) and "#" not in value:
        return SpriteRef(pack=plain, diff=None, sub=None)
    return None


def load_json(path: str | Path) -> object:
    with Path(path).open("r", encoding="utf-8") as handle:
        return json.load(handle)


def load_sprite_index(path: str | Path | None) -> dict[str, set[str]]:
    """``char_sprite_hubs.json`` → ``{pack: {sprite_string, ...}}``。"""
    index: dict[str, set[str]] = {}
    if path is None or not Path(path).is_file():
        return index
    raw = load_json(path)
    if not isinstance(raw, dict):
        return index
    for pack, value in raw.items():
        if not isinstance(value, dict):
            continue
        groups = value.get("groups")
        sprites: set[str] = set()
        if isinstance(groups, list):
            for group in groups:
                if not isinstance(group, dict):
                    continue
                entries = group.get("sprites")
                if isinstance(entries, list):
                    for entry in entries:
                        if isinstance(entry, dict):
                            sprite = entry.get("sprite")
                            if isinstance(sprite, str) and sprite:
                                sprites.add(sprite.lower())
        index[normalize_id(str(pack))] = sprites
    return index


def load_story_variables(path: str | Path | None) -> dict[str, str]:
    result: dict[str, str] = {}
    if path is None or not Path(path).is_file():
        return result
    raw = load_json(path)
    if not isinstance(raw, dict):
        return result
    for key, value in raw.items():
        if isinstance(key, str) and isinstance(value, str):
            result[normalize_id(key)] = value
    return result


def load_audio_container_keys(path: str | Path | None) -> set[str]:
    if path is None or not Path(path).is_file():
        return set()
    raw = load_json(path)
    if not isinstance(raw, dict):
        return set()
    return {str(key).lower() for key in raw}


def iter_story_files(root: str | Path, limit: int | None = None) -> list[Path]:
    base = Path(root)
    if not base.is_dir():
        return []
    files = sorted(
        (p for p in base.rglob("*.txt") if p.is_file()),
        key=lambda p: p.relative_to(base).as_posix().lower(),
    )
    if limit is not None:
        files = files[: max(limit, 0)]
    return files


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def build_stats(
    *,
    stories_root: str | Path,
    sprite_index: dict[str, set[str]],
    variables: dict[str, str],
    container_keys: set[str],
    generated_at: str,
    limit: int | None = None,
    top_speakers: int = 50,
    top_chapters: int = 50,
    top_per_chapter: int = 10,
) -> dict[str, object]:
    """扫描全库 → 统计 dict（结构稳定、可直接落盘）。"""
    base = Path(stories_root)
    agg = Aggregate()
    file_list = iter_story_files(base, limit=limit)
    for path in file_list:
        rel = path.relative_to(base).as_posix()
        text = read_text(path)
        try:
            size = path.stat().st_size
        except OSError:
            size = len(text.encode("utf-8"))
        scan_text(text, rel_path=rel, size_bytes=size, agg=agg)

    hub_packs = set(sprite_index)
    sprite_combos: list[dict[str, object]] = []
    for ref, count in sorted(
        agg.sprites.items(), key=lambda kv: (kv[0].pack, kv[0].diff or 0, kv[0].sub or 0)
    ):
        if ref.diff is None:
            continue
        sprite_combos.append(
            {
                "pack": ref.pack,
                "diff": f"#{ref.diff}",
                "sub": f"${ref.sub}" if ref.sub is not None else None,
                "count": count,
                "hasSprite": _has_sprite(ref, sprite_index),
            }
        )
    sub_combos = [entry for entry in sprite_combos if entry["sub"] is not None]
    with_sprite = sum(1 for entry in sub_combos if entry["hasSprite"])

    unique_diffs = {
        (ref.pack, ref.diff) for ref in agg.sprites if ref.diff is not None
    }
    bgm_entries: list[dict[str, object]] = []
    resolved_vars = 0
    resolved_containers = 0
    for key, count in sorted(agg.bgms.items()):
        value = variables.get(key)
        in_vars = value is not None
        in_container = bool(in_vars and str(value).lower() in container_keys)
        resolved_vars += 1 if in_vars else 0
        resolved_containers += 1 if in_container else 0
        bgm_entries.append(
            {
                "key": key,
                "count": count,
                "resolvedInVariables": in_vars,
                "resolvedInContainer": in_container,
                "variableValue": str(value) if in_vars else None,
            }
        )

    background_entries = [
        {"id": bg_id, "count": count} for bg_id, count in sorted(agg.backgrounds.items())
    ]

    emotion_hints = {
        combo: acc.to_json() for combo, acc in sorted(agg.emotion.items())
    }
    emotion_context = {
        combo: acc.to_json() for combo, acc in sorted(agg.emotion_context.items())
    }

    chapters = _chapter_cooccurrence(
        agg.files, top_chapters=top_chapters, top_per_chapter=top_per_chapter
    )

    speakers_top = [
        {"name": name, "count": count}
        for name, count in sorted(
            agg.speaker_counts_display.items(), key=lambda kv: (-kv[1], kv[0])
        )[:top_speakers]
    ]

    stats: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": generated_at,
        "counts": {
            "stories": len(file_list),
            "storiesWithCommands": agg.files_with_commands,
            "lines": agg.total_lines,
            "speakers": {
                "total": sum(agg.speakers.values()),
                "unique": len(agg.speakers),
            },
            "name2Refs": agg.name2_total,
            "spriteRefs": {
                "total": sum(agg.sprites.values()),
                "uniquePacks": len({ref.pack for ref in agg.sprites}),
                "uniquePacksWithHub": len({ref.pack for ref in agg.sprites} & hub_packs),
                "uniqueSprites": len(sub_combos),
                "uniqueSpritesWithHub": with_sprite,
                "uniqueDiffs": len(unique_diffs),
                "uniqueDiffOnly": len(sprite_combos) - len(sub_combos),
            },
            "bgm": {
                "total": sum(agg.bgms.values()),
                "unique": len(agg.bgms),
                "resolvedInVariables": resolved_vars,
                "resolvedInContainers": resolved_containers,
            },
            "backgrounds": {
                "total": sum(agg.backgrounds.values()),
                "unique": len(agg.backgrounds),
            },
            "emotionHints": {
                "combos": len(emotion_hints),
                "contextCombos": len(emotion_context),
            },
            "chapters": {"unique": len({str(f["chapter"]) for f in agg.files})},
            "commands": {
                "total": sum(agg.commands.values()),
                "unique": len(agg.commands),
            },
        },
        "speakersTop": speakers_top,
        "spriteCombos": sprite_combos,
        "bgmKeys": bgm_entries,
        "backgroundIds": background_entries,
        "emotionHints": emotion_hints,
        "emotionHintsContext": emotion_context,
        "chapterCooccurrence": chapters,
        "files": agg.files,
    }
    return stats


def _has_sprite(ref: SpriteRef, sprite_index: dict[str, set[str]]) -> bool:
    hub = sprite_index.get(ref.pack)
    if hub is None:
        return False
    if ref.diff is None:
        return True
    if ref.sub is not None:
        return f"{ref.diff}${ref.sub}" in hub
    return str(ref.diff) in hub


def _chapter_cooccurrence(
    files: list[dict[str, object]], *, top_chapters: int, top_per_chapter: int
) -> list[dict[str, object]]:
    chapters: dict[str, dict[str, Counter[str]]] = {}
    for entry in files:
        chapter = str(entry["chapter"])
        bucket = chapters.setdefault(
            chapter, {"backgrounds": Counter(), "bgms": Counter(), "stories": Counter()}
        )
        bucket["stories"][chapter] += 1
        for bg in entry["backgrounds"]:  # type: ignore[union-attr]
            bucket["backgrounds"][str(bg)] += 1
        for bgm in entry["bgms"]:  # type: ignore[union-attr]
            bucket["bgms"][str(bgm)] += 1

    ranked = sorted(chapters.items(), key=lambda kv: (-kv[1]["stories"][kv[0]], kv[0]))
    out: list[dict[str, object]] = []
    for chapter, bucket in ranked[:top_chapters]:
        out.append(
            {
                "chapter": chapter,
                "stories": bucket["stories"][chapter],
                "backgrounds": _top_counter(bucket["backgrounds"], top_per_chapter),
                "bgms": _top_counter(bucket["bgms"], top_per_chapter),
            }
        )
    return out


def _top_counter(counter: Counter[str], limit: int) -> list[dict[str, object]]:
    return [
        {"id": key, "count": count}
        for key, count in sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))[:limit]
    ]
