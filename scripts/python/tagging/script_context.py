"""剧本溯源提取器：6 类打标证据，只写 ``reference/tagging_tasks/portrait_face/prompts/``。

数据源仅限本地 ``reference/game_assets/1_stories``（gitignored）。本模块：

1. 立绘表情：对 ``(pack, sprite)`` 找 ``[Character(...)]`` 切换行，取前 1 句刺激 +
   后 1–2 句同角色台词；最多 6 条去重，附章节 / BGM / alias / scriptHitCount。
2. 角色多包 / 多 group：高频章节、同期背景、情境与 group 覆盖。
3. BG：切入后前 10 行的地名 / 时段 / 天气线索。
4. BGM：前后 3–5 句氛围、背景与特效，并合并 PRTS 官方曲名 / 归属活动。
5. CG：前后 5 句在场角色与场面。
6. SFX：``[PlaySound]`` 前后 3–5 行的伴随演出指令与高频共现模式。

官方台词只会落在 ``reference/tagging_tasks/portrait_face/prompts/``；本模块不写 ``data/``。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Iterator, Mapping, Sequence

import argparse
import json
import re
import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from arkpipe.normalize import SpriteRef, normalize_id, split_sprite  # noqa: E402
from arkpipe.story_scan import (  # noqa: E402
    SPEAKER_RE,
    chapter_of,
    iter_commands,
    iter_story_files,
    parse_args,
    read_text,
    strip_commands,
)
try:
    from tagging.face_batches import (  # noqa: E402
        EMOTIONS,
        EVIDENCE_SOURCES,
        EYE_STATES,
        MOUTH_STATES,
        STATE_DIMENSIONS,
    )
except ModuleNotFoundError:  # 纯文本环境（未安装 Pillow）回退到 §13 锁定枚举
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
    EYE_STATES = ("open", "closed", "narrowed", "wide", "occluded")
    MOUTH_STATES = ("closed", "talking", "smile", "frown", "open_wide", "occluded")
    STATE_DIMENSIONS = ("outfit", "prop", "pose", "sceneUsage", "shortLabel")
from tagging.story_titles import resolve_story_meta  # noqa: E402

DEFAULT_STORIES = Path("reference/game_assets/1_stories")
DEFAULT_LAYOUT = Path("data/generated/portrait_layouts.json")
DEFAULT_BGM_CATALOG = Path("data/generated/bgm_catalog.json")
DEFAULT_FACE_DIR = Path("reference/tagging_tasks/portrait_face/batches")
DEFAULT_PROMPTS = Path("reference/tagging_tasks/portrait_face/prompts")

MAX_ENTRIES = 6
BG_CLUE_LINES = 10
BGM_WINDOW = 5
SFX_WINDOW = 4
CG_WINDOW = 5
CHARACTER_COMMANDS = frozenset({"character", "charslot"})
BACKGROUND_COMMANDS = frozenset({"background", "backgroundtween"})
BGM_COMMANDS = frozenset({"playmusic"})
PLAYSOUND_COMMANDS = frozenset({"playsound"})
CG_COMMANDS = frozenset({"image", "imagetween", "cgitem"})
# ``[PlaySound]`` 前后 3–5 行内可帮助判断武器/爆炸/环境音的伴随演出指令。
PERFORMANCE_COMMANDS = frozenset(
    {
        "camerashake",
        "blocker",
        "character",
        "charslot",
        "background",
        "backgroundtween",
        "bgeffect",
        "effect",
        "createeffect",
        "charactercutin",
        "playanim",
        "cameraeffect",
        "curtain",
        "sticker",
        "image",
        "imagetween",
        "cgitem",
        "characteraction",
    }
)
EFFECT_COMMANDS = frozenset(
    {
        "playsound",
        "stopsound",
        "camerashake",
        "bgeffect",
        "effect",
        "createeffect",
        "charactercutin",
        "playanim",
        "cameraeffect",
        "curtain",
        "sticker",
    }
)
TIME_RE = re.compile(
    r"(凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|黄昏|夜晚|夜里|深夜|午夜|天亮|入夜|"
    r"\d{1,2}[:：]\d{2}|A\.M\.|P\.M\.)"
)
WEATHER_RE = re.compile(r"(晴|阴|雨|雪|雾|风|沙尘|暴风|雷|冰雹|寒潮|酷暑|潮湿|干燥)")
PLACE_RE = re.compile(
    r"(城|镇|村|街|区|室|厅|走廊|广场|码头|基地|营地|矿|山|林|海|港|站|塔|馆|院|楼|桥|"
    r"谷|洞|遗迹|荒野|平原|村庄|城市)"
)
SENTENCE_RE = re.compile(r"[^。！？!?；;]+[。！？!?；;]?")
# [charslot] / [Character] 的 name= 值：``id``、``id#N``、``id$k``、``id#N$k``。
# 默认组 = 无 $k；省略 #1 = ``id$k``；slot= 在取值时可选，不参与立绘 id 解析。
_CHAR_NAME_RE = re.compile(r'\b(name2?)\s*=\s*"([^"]+)"', re.IGNORECASE)
_SPRITE_SUFFIX_RE = re.compile(r"#?(\d+)?(?:\$(\d+))?$")


@dataclass(frozen=True)
class StoryLine:
    index: int
    raw: str
    dialogue: str
    speaker: str | None
    speaker_pack: str | None
    focus: int | None
    refs: tuple[SpriteRef, ...]
    backgrounds: tuple[str, ...]
    bgms: tuple[str, ...]
    cgs: tuple[str, ...]
    sounds: tuple[str, ...]
    effects: tuple[str, ...]


@dataclass(frozen=True)
class StoryDoc:
    rel_path: str
    chapter: str
    lines: tuple[StoryLine, ...]


def load_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _clean_bgm(value: str) -> str:
    folded = normalize_id(value)
    for suffix in ("_intro", "_loop"):
        if folded.endswith(suffix):
            return folded[: -len(suffix)]
    return folded


def _clean_sfx(value: str) -> str:
    return normalize_id(value)


def _activity_of(entry: Mapping[str, Any]) -> str | None:
    bank = entry.get("bank")
    if isinstance(bank, str):
        prefix = "sys.ON_ACTIVITY_LOADED."
        if bank.startswith(prefix) and len(bank) > len(prefix):
            return bank[len(prefix) :]
    key = entry.get("id") or entry.get("key")
    if isinstance(key, str) and key.startswith(("act", "main")):
        return key
    return None


def _sentence(text: str) -> str:
    match = SENTENCE_RE.search(text.strip())
    return match.group(0).strip() if match else text.strip()


def _token_pack(value: str) -> str | None:
    ref = split_sprite(value)
    if ref is not None:
        return ref.pack
    head = value.split("#", 1)[0].strip()
    return normalize_id(head) or None


def _parse_focus(value: str | None) -> int | None:
    if value is None:
        return None
    try:
        slot = int(value)
    except ValueError:
        return None
    return slot if slot in (1, 2) else None


def parse_story(path: Path, base: Path) -> StoryDoc:
    rel_path = path.relative_to(base).as_posix()
    slots: dict[int, str] = {}
    last_focus = 1
    out: list[StoryLine] = []
    for index, raw in enumerate(read_text(path).splitlines()):
        dialogue = strip_commands(raw)
        speaker_match = SPEAKER_RE.search(raw)
        speaker = speaker_match.group(1).strip() if speaker_match else None
        refs: list[SpriteRef] = []
        backgrounds: list[str] = []
        bgms: list[str] = []
        cgs: list[str] = []
        sounds: list[str] = []
        effects: list[str] = []
        line_focus: int | None = None
        for command in iter_commands(raw):
            name = command.name.lower()
            if name in CHARACTER_COMMANDS:
                args = parse_args(command.args)
                tokens: list[tuple[int, str | None]] = [
                    (1, args.get("name")),
                    (2, args.get("name2")),
                ]
                if not any(token for _slot, token in tokens):
                    tokens = [
                        (position + 1, token)
                        for position, token in enumerate(
                            _character_names(args, command.args)[:2]
                        )
                    ]
                if not args or not any(token for _slot, token in tokens):
                    slots.clear()
                    continue
                for slot, token in tokens:
                    if not token:
                        continue
                    pack = _token_pack(token)
                    if pack:
                        slots[slot] = pack
                    ref = split_sprite(token)
                    if ref is not None:
                        refs.append(ref)
                    elif pack:
                        refs.append(SpriteRef(pack=pack, diff=None, sub=None))
                focus = _parse_focus(args.get("focus"))
                if focus is not None:
                    line_focus = focus
                    last_focus = focus
            elif name in BACKGROUND_COMMANDS:
                image = parse_args(command.args).get("image")
                if image:
                    backgrounds.append(normalize_id(image))
            elif name in BGM_COMMANDS:
                key = parse_args(command.args).get("key")
                if key:
                    bgms.append(_clean_bgm(key))
            elif name in CG_COMMANDS:
                image = parse_args(command.args).get("image")
                if image:
                    cgs.append(normalize_id(image))
            elif name in EFFECT_COMMANDS:
                effects.append(name)
                if name in PLAYSOUND_COMMANDS:
                    key = parse_args(command.args).get("key")
                    if key:
                        sounds.append(_clean_sfx(key))
        speaker_pack = None
        if speaker:
            speaker_pack = slots.get(line_focus or last_focus)
        out.append(
            StoryLine(
                index=index,
                raw=raw,
                dialogue=dialogue,
                speaker=speaker,
                speaker_pack=speaker_pack,
                focus=line_focus,
                refs=tuple(refs),
                backgrounds=tuple(backgrounds),
                bgms=tuple(bgms),
                cgs=tuple(cgs),
                sounds=tuple(sounds),
                effects=tuple(effects),
            )
        )
    return StoryDoc(rel_path=rel_path, chapter=chapter_of(rel_path), lines=tuple(out))


def _with_default_refs(
    target: str, diff: int | None, sub: int | None
) -> set[SpriteRef]:
    """补全省略写法：缺 ``$k`` 视为默认组 0（sub=1），缺 ``#N`` 视为默认差分 1。

    因此 ``#3$1`` 同时接受剧本里的 ``id#3$1`` 与 ``id#3``；``1$1`` 额外接受
    ``id$1``（省略 #1）与 ``id``（默认组 + 默认差分）。
    """
    default_diff = 1 if diff is None else diff
    default_sub = 1 if sub is None else sub
    refs = {
        SpriteRef(target, diff, sub),
        SpriteRef(target, default_diff, default_sub),
    }
    if default_sub == 1:
        refs.add(SpriteRef(target, diff, None))
        refs.add(SpriteRef(target, default_diff, None))
    if default_diff == 1:
        refs.add(SpriteRef(target, None, sub))
        refs.add(SpriteRef(target, None, default_sub))
    if default_diff == 1 and default_sub == 1:
        refs.add(SpriteRef(target, None, None))
    return refs


def _target_refs(pack: str, sprite: str) -> set[SpriteRef]:
    target = normalize_id(pack)
    name = sprite.strip().lower()
    if name == target:
        return {
            SpriteRef(target, None, None),
            SpriteRef(target, 1, None),
            SpriteRef(target, None, 1),
            SpriteRef(target, 1, 1),
        }
    match = re.fullmatch(
        re.escape(target) + r"(?:#(\d+))?(?:\$(\d+))?", name
    )
    if match is not None:
        diff = int(match.group(1)) if match.group(1) else None
        sub = int(match.group(2)) if match.group(2) else None
        return _with_default_refs(target, diff, sub)
    match = re.fullmatch(r"#?(\d+)(?:\$(\d+))?", name)
    if match is not None:
        diff = int(match.group(1))
        sub = int(match.group(2)) if match.group(2) else None
        return _with_default_refs(target, diff, sub)
    stem = target.rsplit("_", 1)[0]
    if stem and name.startswith(f"{stem}_"):
        suffix = name[len(stem) + 1 :]
        match = _SPRITE_SUFFIX_RE.fullmatch(suffix)
        if match is not None and match.group(1):
            refs = {
                SpriteRef(target, int(match.group(1)), None),
                # 剧本里 char_* 差分常把整名写在 name= 上，而不是 pack#N。
                SpriteRef(name, None, None),
            }
            if match.group(1) == "1":
                refs.add(SpriteRef(target, None, None))
            return refs
    return {SpriteRef(target, None, None)}


def _character_names(args: Mapping[str, str], raw_args: str) -> list[str]:
    """从 ``[charslot]`` / ``[Character]`` 参数取 name/name2，slot= 可有可无。"""
    names: list[str] = []
    for slot, key in ((1, "name"), (2, "name2")):
        token = args.get(key)
        if isinstance(token, str) and token.strip():
            names.append(token.strip())
    if not names and raw_args:
        for _key, token in _CHAR_NAME_RE.findall(raw_args):
            if token.strip() and token.strip() not in names:
                names.append(token.strip())
    return names


def _group_of_ref(ref: SpriteRef) -> int:
    if ref.sub is not None:
        return max(ref.sub - 1, 0)
    return 0


def _pack_matches(candidate: str | None, pack: str) -> bool:
    if not candidate:
        return False
    if candidate == pack:
        return True
    if not pack.startswith("char_"):
        return False
    stem = pack.rsplit("_", 1)[0]
    return candidate.startswith(f"{stem}_") and candidate[len(stem) + 1 :].isdigit()


def _classify_clues(texts: Sequence[str]) -> dict[str, list[str]]:
    places: list[str] = []
    times: list[str] = []
    weathers: list[str] = []
    for text in texts:
        if PLACE_RE.search(text) and text not in places:
            places.append(text)
        if TIME_RE.search(text) and text not in times:
            times.append(text)
        if WEATHER_RE.search(text) and text not in weathers:
            weathers.append(text)
    return {
        "placeClues": places[:3],
        "timeClues": times[:3],
        "weatherClues": weathers[:3],
    }


class ScriptContext:
    """剧本文本到 6 类打标证据的只读提取器。"""

    def __init__(
        self,
        *,
        stories_root: str | Path = DEFAULT_STORIES,
        layout_path: str | Path = DEFAULT_LAYOUT,
        bgm_catalog_path: str | Path = DEFAULT_BGM_CATALOG,
        limit: int | None = None,
    ) -> None:
        self.stories_root = Path(stories_root)
        self.layout_path = Path(layout_path)
        self.bgm_catalog_path = Path(bgm_catalog_path)
        self.limit = limit
        self._cache: dict[str, list[StoryDoc]] = {}
        self._layout: Mapping[str, Any] | None = None
        self._bgm_catalog: Mapping[str, Any] | None = None

    def _layout_entry(self, pack: str) -> Mapping[str, Any] | None:
        if self._layout is None:
            try:
                payload = load_json(self.layout_path)
            except (OSError, ValueError):
                payload = {}
            portraits = payload.get("portraits") if isinstance(payload, Mapping) else None
            self._layout = portraits if isinstance(portraits, Mapping) else {}
        entry = self._layout.get(pack.lower())
        return entry if isinstance(entry, Mapping) else None

    def _bgm_entry(self, key: str) -> Mapping[str, Any] | None:
        if self._bgm_catalog is None:
            try:
                payload = load_json(self.bgm_catalog_path)
            except (OSError, ValueError):
                payload = {}
            bgm = payload.get("bgm") if isinstance(payload, Mapping) else None
            self._bgm_catalog = bgm if isinstance(bgm, Mapping) else {}
        entry = self._bgm_catalog.get(key)
        return entry if isinstance(entry, Mapping) else None

    def alias_for(self, pack: str, sprite: str) -> str:
        entry = self._layout_entry(pack)
        sprites = entry.get("sprites") if entry is not None else None
        if isinstance(sprites, list):
            for item in sprites:
                if isinstance(item, Mapping) and item.get("name") == sprite:
                    alias = item.get("alias")
                    return alias if isinstance(alias, str) else ""
        return ""

    def _documents_for(self, token: str) -> list[StoryDoc]:
        key = token.lower()
        cached = self._cache.get(key)
        if cached is not None:
            return cached
        docs: list[StoryDoc] = []
        for path in iter_story_files(self.stories_root, limit=self.limit):
            text = read_text(path)
            if key not in text.lower():
                continue
            docs.append(parse_story(path, self.stories_root))
        self._cache[key] = docs
        return docs

    def _all_documents(self) -> Iterator[StoryDoc]:
        for path in iter_story_files(self.stories_root, limit=self.limit):
            yield parse_story(path, self.stories_root)

    @staticmethod
    def _current_bgm(doc: StoryDoc, index: int) -> str | None:
        for line in reversed(doc.lines[: index + 1]):
            if line.bgms:
                return line.bgms[-1]
        return None

    @staticmethod
    def _current_background(doc: StoryDoc, index: int) -> str | None:
        for line in reversed(doc.lines[: index + 1]):
            if line.backgrounds:
                return line.backgrounds[-1]
        return None

    @staticmethod
    def _nearby_bgm(doc: StoryDoc, index: int, window: int = 10) -> str | None:
        current = ScriptContext._current_bgm(doc, index)
        if current is not None:
            return current
        for line in doc.lines[index + 1 : index + 1 + window]:
            if line.bgms:
                return line.bgms[-1]
        return None

    @staticmethod
    def _previous_text(doc: StoryDoc, index: int, window: int = 8) -> str | None:
        for line in reversed(doc.lines[max(0, index - window) : index]):
            if line.dialogue:
                return _sentence(line.dialogue)
        return None

    @staticmethod
    def _following_replies(
        doc: StoryDoc, index: int, pack: str, limit: int = 2, window: int = 10
    ) -> list[str]:
        replies: list[str] = []
        for line in doc.lines[index + 1 : index + 1 + window]:
            if not _pack_matches(line.speaker_pack, pack) or not line.dialogue:
                continue
            replies.append(_sentence(line.dialogue))
            if len(replies) >= limit:
                break
        return replies

    def sprite_context(
        self,
        pack: str,
        sprite: str,
        *,
        alias: str | None = None,
        max_entries: int = MAX_ENTRIES,
    ) -> dict[str, Any]:
        targets = _target_refs(pack, sprite)
        entries: list[dict[str, Any]] = []
        chapters: list[str] = []
        hits = 0
        for doc in self._documents_for(pack):
            for line in doc.lines:
                if not any(ref in targets for ref in line.refs):
                    continue
                hits += 1
                if doc.chapter not in chapters:
                    chapters.append(doc.chapter)
                if len(entries) >= max_entries:
                    continue
                window = doc.lines[
                    max(0, line.index - SFX_WINDOW) : line.index + SFX_WINDOW + 1
                ]
                entry = {
                    "chapter": doc.chapter,
                    "story": doc.rel_path,
                    "line": line.index + 1,
                    "sprite": sprite,
                    "stimulus": self._previous_text(doc, line.index),
                    "replies": self._following_replies(doc, line.index, pack),
                    "background": self._current_background(doc, line.index),
                    "bgm": self._current_bgm(doc, line.index),
                    "sfx": sorted({sound for item in window for sound in item.sounds}),
                    "effects": sorted(
                        {effect for item in window for effect in item.effects}
                    ),
                    "alias": alias if alias is not None else self.alias_for(pack, sprite),
                }
                if entry not in entries:
                    entries.append(entry)
        return {
            "pack": pack,
            "sprite": sprite,
            "alias": alias if alias is not None else self.alias_for(pack, sprite),
            "scriptHitCount": hits,
            "chapters": chapters,
            "entries": entries,
        }

    def character_context(self, pack: str) -> dict[str, Any]:
        chapters: Counter[str] = Counter()
        backgrounds: Counter[str] = Counter()
        bgms: Counter[str] = Counter()
        groups: Counter[int] = Counter()
        entries: list[dict[str, Any]] = []
        for doc in self._documents_for(pack):
            for line in doc.lines:
                if not any(_pack_matches(ref.pack, pack) for ref in line.refs):
                    continue
                chapters[doc.chapter] += 1
                for ref in line.refs:
                    if _pack_matches(ref.pack, pack):
                        groups[_group_of_ref(ref)] += 1
            for line in doc.lines:
                for bg in line.backgrounds:
                    backgrounds[bg] += 1
                for bgm in line.bgms:
                    bgms[bgm] += 1
            if len(entries) < 4:
                for line in doc.lines:
                    if not any(_pack_matches(ref.pack, pack) for ref in line.refs):
                        continue
                    if not line.dialogue and not line.refs:
                        continue
                    entry = {
                        "chapter": doc.chapter,
                        "story": doc.rel_path,
                        "line": line.index + 1,
                        "speaker": line.speaker,
                        "background": self._current_background(doc, line.index),
                        "bgm": self._current_bgm(doc, line.index),
                        "text": _sentence(line.dialogue) if line.dialogue else "",
                    }
                    if entry not in entries:
                        entries.append(entry)
                    break
        return {
            "pack": pack,
            "highFreqChapters": [
                {"chapter": key, "count": count}
                for key, count in chapters.most_common(5)
            ],
            "backgrounds": [
                {"id": key, "count": count} for key, count in backgrounds.most_common(5)
            ],
            "bgms": [{"key": key, "count": count} for key, count in bgms.most_common(3)],
            "groupHitCounts": [
                {"groupIndex": key, "count": count}
                for key, count in sorted(groups.items())
            ],
            "entries": entries,
        }

    def _documents_from_files(
        self, files: Sequence[Path], target: str
    ) -> list[StoryDoc]:
        docs: list[StoryDoc] = []
        key = target.lower()
        for path in files:
            if not path.is_file():
                continue
            text = read_text(path)
            if key not in text.lower():
                continue
            docs.append(parse_story(path, self.stories_root))
        return docs

    @staticmethod
    def _following_scene_lines(
        doc: StoryDoc,
        start_index: int,
        *,
        target_bg: str | None = None,
        max_lines: int = 8,
        scan_limit: int = 40,
    ) -> tuple[list[str], list[str], list[str]]:
        """提取 [Background]/[Image] 设置后的紧邻下文情景（4–8 行有效对白/旁白摘要）与共现角色。

        遇到下一次切换为不同背景时提前截止，避免串场。
        返回 ``(raw_dialogues, formatted_scene_lines, cooccurring_packs)``。
        """
        raw_texts: list[str] = []
        formatted: list[str] = []
        packs: list[str] = []
        end = min(len(doc.lines), start_index + 1 + scan_limit)
        for item in doc.lines[start_index + 1 : end]:
            if target_bg and item.backgrounds and target_bg not in item.backgrounds:
                break
            if item.speaker_pack and item.speaker_pack not in packs:
                packs.append(item.speaker_pack)
            for ref in item.refs:
                if ref.pack and ref.pack not in packs:
                    packs.append(ref.pack)
            if item.dialogue:
                snippet = item.dialogue.strip()
                if len(snippet) > 90:
                    snippet = snippet[:90] + "…"
                raw_texts.append(item.dialogue)
                prefix = f"[{item.speaker}] " if item.speaker else "[旁白] "
                formatted.append(f"{prefix}{snippet}")
                if len(formatted) >= max_lines:
                    break
        return raw_texts, formatted, packs

    def background_context(
        self,
        bg_id: str,
        *,
        max_entries: int = MAX_ENTRIES,
        candidate_files: Sequence[Path] | None = None,
        char_names: Mapping[str, str] | None = None,
        char_token_names: Mapping[str, str] | None = None,
    ) -> dict[str, Any]:
        target = normalize_id(bg_id)
        docs = (
            self._documents_from_files(candidate_files, target)
            if candidate_files is not None
            else self._documents_for(target)
        )
        info_briefs = self.stories_root / "info_briefs"
        briefs_root = info_briefs if info_briefs.is_dir() else None

        entries: list[dict[str, Any]] = []
        story_counter: Counter[str] = Counter()
        char_counter: Counter[str] = Counter()
        bgm_counter: Counter[str] = Counter()
        region_counter: Counter[str] = Counter()
        seen_stories: set[str] = set()

        for doc in docs:
            meta = resolve_story_meta(
                doc.rel_path,
                info_briefs_root=briefs_root,
                char_name_by_token=char_token_names,
            )
            st_title = meta["storyTitle"] or doc.chapter
            if meta["activityRegion"]:
                region_counter[meta["activityRegion"]] += 1

            for line in doc.lines:
                if target not in line.backgrounds:
                    continue
                story_counter[st_title] += 1
                bgm_key = self._nearby_bgm(doc, line.index, BG_CLUE_LINES)
                if bgm_key:
                    bgm_counter[bgm_key] += 1
                raw_texts, scene_lines, co_packs = self._following_scene_lines(
                    doc, line.index, target_bg=target, max_lines=8
                )
                co_names: list[str] = []
                for pk in co_packs:
                    label = (char_names or {}).get(pk.lower()) or pk
                    char_counter[label] += 1
                    if label not in co_names:
                        co_names.append(label)

                if len(entries) >= max_entries:
                    continue
                # 优先跨不同剧情抽样，同一剧情内避免重复刷屏
                if doc.rel_path in seen_stories and len(docs) > max_entries:
                    continue
                seen_stories.add(doc.rel_path)

                bgm_meta = self._bgm_entry(bgm_key) if bgm_key else None
                bgm_dn = (
                    bgm_meta.get("displayName")
                    if isinstance(bgm_meta, Mapping) and isinstance(bgm_meta.get("displayName"), str)
                    else None
                )
                entry = {
                    "chapter": doc.chapter,
                    "story": doc.rel_path,
                    "storyTitle": st_title,
                    "stageTitle": meta["stageTitle"],
                    "activityRegion": meta["activityRegion"],
                    "brief": meta["brief"],
                    "line": line.index + 1,
                    "bgm": bgm_key,
                    "bgmDisplayName": bgm_dn,
                    "cooccurringCharacters": co_names[:8],
                    "lines": raw_texts[:8],
                    "followingSceneLines": scene_lines[:8],
                    **_classify_clues(raw_texts),
                }
                if entry not in entries:
                    entries.append(entry)

        top_bgms = []
        for k, cnt in bgm_counter.most_common(5):
            bm = self._bgm_entry(k) or {}
            dn = bm.get("displayName") if isinstance(bm.get("displayName"), str) else None
            top_bgms.append({"key": k, "displayName": dn, "count": cnt})

        return {
            "id": target,
            "topStories": [{"title": k, "count": c} for k, c in story_counter.most_common(5)],
            "topCharacters": [{"name": k, "count": c} for k, c in char_counter.most_common(8)],
            "topBgms": top_bgms,
            "inferredRegions": [k for k, _c in region_counter.most_common(3)],
            "entries": entries,
        }

    def bgm_context(self, bgm_key: str, *, max_entries: int = MAX_ENTRIES) -> dict[str, Any]:
        target = _clean_bgm(bgm_key)
        entries: list[dict[str, Any]] = []
        backgrounds: Counter[str] = Counter()
        effects: Counter[str] = Counter()
        chapters: Counter[str] = Counter()
        for doc in self._documents_for(target):
            for line in doc.lines:
                if target not in line.bgms:
                    continue
                chapters[doc.chapter] += 1
                window = doc.lines[
                    max(0, line.index - BGM_WINDOW) : line.index + BGM_WINDOW + 1
                ]
                for item in window:
                    for bg in item.backgrounds:
                        backgrounds[bg] += 1
                    for effect in item.effects:
                        effects[effect] += 1
                if len(entries) >= max_entries:
                    continue
                texts = [item.dialogue for item in window if item.dialogue][:5]
                entry = {
                    "chapter": doc.chapter,
                    "story": doc.rel_path,
                    "line": line.index + 1,
                    "background": self._current_background(doc, line.index),
                    "atmosphere": texts,
                    "effects": sorted(
                        {effect for item in window for effect in item.effects}
                    ),
                }
                if entry not in entries:
                    entries.append(entry)
        meta = self._bgm_entry(target) or {}
        display_name = meta.get("displayName")
        official_chapters = meta.get("chapters")
        return {
            "key": target,
            "displayName": display_name
            if isinstance(display_name, str) and display_name
            else None,
            "activity": _activity_of(meta),
            "officialChapters": [
                value for value in official_chapters if isinstance(value, str)
            ]
            if isinstance(official_chapters, list)
            else [],
            "entries": entries,
            "chapters": [
                {"chapter": key, "count": count}
                for key, count in chapters.most_common(8)
            ],
            "backgrounds": [
                {"id": key, "count": count} for key, count in backgrounds.most_common(5)
            ],
            "effects": [
                {"name": key, "count": count} for key, count in effects.most_common(6)
            ],
        }

    def sfx_context(
        self,
        sfx_key: str,
        *,
        window: int = SFX_WINDOW,
        max_entries: int = MAX_ENTRIES,
    ) -> dict[str, Any]:
        target = _clean_sfx(sfx_key)
        entries: list[dict[str, Any]] = []
        commands: Counter[str] = Counter()
        backgrounds: Counter[str] = Counter()
        characters: Counter[str] = Counter()
        chapters: Counter[str] = Counter()
        for doc in self._documents_for(target):
            for line in doc.lines:
                if target not in line.sounds:
                    continue
                chapters[doc.chapter] += 1
                nearby = doc.lines[
                    max(0, line.index - window) : line.index + window + 1
                ]
                companions: list[dict[str, Any]] = []
                texts: list[str] = []
                for item in nearby:
                    if item.index != line.index:
                        for command in iter_commands(item.raw):
                            name = command.name.lower()
                            if name in PERFORMANCE_COMMANDS:
                                companions.append(
                                    {
                                        "line": item.index + 1,
                                        "command": command.name,
                                        "args": command.args,
                                    }
                                )
                                commands[name] += 1
                        for bg in item.backgrounds:
                            backgrounds[bg] += 1
                        for ref in item.refs:
                            characters[ref.pack] += 1
                    if item.dialogue:
                        texts.append(_sentence(item.dialogue))
                if len(entries) >= max_entries:
                    continue
                entry = {
                    "chapter": doc.chapter,
                    "story": doc.rel_path,
                    "line": line.index + 1,
                    "key": target,
                    "background": self._current_background(doc, line.index),
                    "bgm": self._current_bgm(doc, line.index),
                    "nearbyText": texts[:6],
                    "companions": companions[:16],
                }
                if entry not in entries:
                    entries.append(entry)
        return {
            "key": target,
            "window": window,
            "entries": entries,
            "chapters": [
                {"chapter": key, "count": count}
                for key, count in chapters.most_common(8)
            ],
            "cooccurrence": {
                "commands": [
                    {"name": key, "count": count}
                    for key, count in commands.most_common(8)
                ],
                "backgrounds": [
                    {"id": key, "count": count}
                    for key, count in backgrounds.most_common(5)
                ],
                "characters": [
                    {"pack": key, "count": count}
                    for key, count in characters.most_common(5)
                ],
            },
        }

    def cg_context(
        self,
        cg_id: str,
        *,
        max_entries: int = MAX_ENTRIES,
        candidate_files: Sequence[Path] | None = None,
    ) -> dict[str, Any]:
        target = normalize_id(cg_id)
        docs = (
            self._documents_from_files(candidate_files, target)
            if candidate_files is not None
            else self._documents_for(target)
        )
        info_briefs = self.stories_root / "info_briefs"
        briefs_root = info_briefs if info_briefs.is_dir() else None
        entries: list[dict[str, Any]] = []
        for doc in docs:
            meta = resolve_story_meta(doc.rel_path, info_briefs_root=briefs_root)
            for line in doc.lines:
                if target not in line.cgs:
                    continue
                if len(entries) >= max_entries:
                    continue
                window = doc.lines[
                    max(0, line.index - CG_WINDOW) : line.index + CG_WINDOW + 1
                ]
                actors: list[str] = []
                for item in window:
                    if item.speaker_pack and item.speaker_pack not in actors:
                        actors.append(item.speaker_pack)
                    for ref in item.refs:
                        if ref.pack not in actors:
                            actors.append(ref.pack)
                _raw_after, following_lines, _after_packs = self._following_scene_lines(
                    doc, line.index, max_lines=6
                )
                entry = {
                    "chapter": doc.chapter,
                    "story": doc.rel_path,
                    "storyTitle": meta["storyTitle"],
                    "stageTitle": meta["stageTitle"],
                    "activityRegion": meta["activityRegion"],
                    "brief": meta["brief"],
                    "line": line.index + 1,
                    "background": self._current_background(doc, line.index),
                    "bgm": self._current_bgm(doc, line.index),
                    "presentCharacters": actors[:10],
                    "sceneLines": [item.dialogue for item in window if item.dialogue][:10],
                    "followingSceneLines": following_lines[:6],
                }
                if entry not in entries:
                    entries.append(entry)
        return {"id": target, "entries": entries}

    def first_cg(self) -> str | None:
        """优先选前后 5 句内有在场角色的 CG，保证样例能展示人物+场面。"""
        fallback: str | None = None
        for doc in self._all_documents():
            for line in doc.lines:
                if not line.cgs:
                    continue
                if fallback is None:
                    fallback = line.cgs[0]
                window = doc.lines[
                    max(0, line.index - CG_WINDOW) : line.index + CG_WINDOW + 1
                ]
                has_actor = any(
                    item.speaker_pack or item.refs for item in window
                )
                if has_actor:
                    return line.cgs[0]
        return fallback

    def first_bgm(self) -> str | None:
        for doc in self._all_documents():
            for line in doc.lines:
                if line.bgms:
                    return line.bgms[0]
        return None

    def first_sfx(self) -> str | None:
        for doc in self._all_documents():
            for line in doc.lines:
                if line.sounds:
                    return line.sounds[0]
        return None


def _write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def _quote_block(lines: Iterable[str | None]) -> str:
    quoted = [f"> {line}" for line in lines if line]
    return "\n".join(quoted) if quoted else "> （无可用台词）"


def _sample_markdown(cls: str, title: str, payload: Mapping[str, Any]) -> str:
    body = [
        f"# 剧本溯源样例｜{cls}｜{title}",
        "",
        "来源：`reference/game_assets/1_stories`（本地隔离区，不入库）。",
        "",
        "```json",
        json.dumps(payload, ensure_ascii=False, indent=2),
        "```",
        "",
    ]
    return "\n".join(body)


def _prompt_markdown(
    *,
    pack: str,
    group_index: int,
    manifest: Mapping[str, Any],
    contexts: Sequence[tuple[Mapping[str, Any], Mapping[str, Any]]],
    ref_band_note: str | None,
    face_dir: Path = DEFAULT_FACE_DIR,
) -> str:
    lines = [
        f"# 表情打标 Prompt｜{pack}:g{group_index}",
        "",
        f"- image: `{face_dir.as_posix()}/{manifest.get('image')}`",
        f"- manifest: `{face_dir.as_posix()}/{pack}_g{group_index}.manifest.json`",
        f"- crop: `{json.dumps(manifest.get('crop'), ensure_ascii=False)}`",
        "- 参考带：仅用于理解角色常态，**不得作为标注对象**。"
        if ref_band_note
        else "- 参考带：无。",
        f"- 参考带图：`{manifest.get('refBandPath')}`" if ref_band_note else "",
        f"- 参考带来源：`{manifest.get('refBandSource')}`"
        if ref_band_note and manifest.get("refBandSource")
        else "",
        f"- refBandNote：{ref_band_note}" if ref_band_note else "",
        "",
        "## 锁定规范（`docs/DATA_SCHEMAS.md` 最终打标规范）",
        "",
        f"- `coreEmotion` 13 词：{'/'.join(EMOTIONS)}；不得增删。",
        "- `faceOccluded: boolean`；true 时 `coreEmotion=null`，false 时必须为 13 词之一。",
        "- `nuanceTags` 2–4 个：只写情绪/神态/语气微调（神色复杂、克制无奈、"
        "挑眉审视、礼貌疏离、闭目沉吟、浅淡自嘲）；禁止眉/眼/睑/唇/嘴角/下颌/"
        "瞳孔/睫毛/鼻/脸等纯五官解剖。",
        "- `visualCue` 专职五官物理变化（眉峰微蹙、嘴角轻抿），不得抄台词。",
        "- `usageContexts` 1–2 个：抽象为可复用 RP 触发情景（如「面对沉重真相或"
        "棘手妥协时」「评估局势、审慎追问时」）；禁止「剧情对话/常规对话/战斗指挥」"
        "等废话，禁止照抄单次事件（如「审阅申请」），每项至少 4 字。",
        f"- `evidenceSource`：{'/'.join(EVIDENCE_SOURCES)}。",
        "- `confidence`：双/多信号 0.85–0.95；单信号 0.70–0.84；<0.70 缺证据禁止提交。",
        f"- `eyes`：{'/'.join(EYE_STATES)}；`mouth`：{'/'.join(MOUTH_STATES)}。",
        "- 结果文件只写 `items`，禁止 `cells`。",
        "",
        "## nuance / usage 反例（校验器会拒绝）",
        "",
        "- `nuanceTags: [\"眉眼放松\", \"唇线平直\"]`：纯五官解剖 → 移入 `visualCue`。",
        "- `usageContexts: [\"常规对话\"]`：废话标签。",
        "- `usageContexts: [\"审阅申请\"]`：照抄单次事件，未抽象为可复用情景。",
        "",
        "## 待标单元格",
        "",
        "| cell | id | sprite | alias | role |",
        "| ---: | --- | --- | --- | --- |",
    ]
    for item in manifest.get("items") or []:
        if not isinstance(item, Mapping):
            continue
        lines.append(
            f"| {item.get('cellIndex')} | `{item.get('id')}` | `{item.get('sprite')}` | "
            f"{item.get('alias') or '-'} | {item.get('role')} |"
        )
    lines.append("")
    lines.append("## 剧本溯源证据（本地剧本文本，仅用于推理）")
    lines.append("")
    lines.append(
        "- 每条 `bg/bgm/sfx/effects` 取自切换行邻近窗口，只作情绪与气氛线索；"
        "官方台词不得写入结果 JSON。"
    )
    lines.append("")
    for item, context in contexts:
        lines.append(f"### {item.get('cellIndex')} {item.get('sprite')}（hit={context.get('scriptHitCount')}）")
        lines.append("")
        entries = context.get("entries")
        if not isinstance(entries, list) or not entries:
            lines.append("> （未找到该立绘的切换行）")
            lines.append("")
            continue
        for entry in entries:
            sfx = ",".join(entry.get("sfx") or []) or "-"
            effects = ",".join(entry.get("effects") or []) or "-"
            lines.append(
                f"- `{entry.get('story')}` L{entry.get('line')}｜chapter={entry.get('chapter')}"
                f"｜bg={entry.get('background')}｜bgm={entry.get('bgm')}｜alias={entry.get('alias') or '-'}"
                f"｜sfx={sfx}｜effects={effects}"
            )
            lines.append(_quote_block([entry.get("stimulus"), *list(entry.get("replies") or [])]))
            lines.append("")
    lines.extend(
        [
            "## 输出 JSON 模板（只允许 items）",
            "",
            "```json",
            "{",
            f'  "pack": "{pack}",',
            f'  "groupIndex": {group_index},',
            '  "items": [',
            "    {",
            '      "id": "<manifest item id>",',
            '      "coreEmotion": "平静",',
            '      "faceOccluded": false,',
            '      "nuanceTags": ["克制无奈", "礼貌疏离"],',
            '      "eyes": "open",',
            '      "mouth": "closed",',
            '      "usageContexts": ["面对沉重真相或棘手妥协时", '
            '"评估局势、审慎追问时"],',
            '      "evidenceSource": "visual+script",',
            '      "confidence": 0.86,',
            '      "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。"',
            "    }",
            "  ]",
            "}",
            "```",
            "",
        ]
    )
    return "\n".join(line for line in lines if line is not None)


def _bgm_prompt_markdown(
    key: str,
    context: Mapping[str, Any],
    sample_path: str,
) -> str:
    lines = [
        f"# BGM 打标 Prompt｜{key}",
        "",
        f"- 官方曲名：{context.get('displayName') or '（PRTS 未提供）'}",
        f"- 归属活动：{context.get('activity') or '（未识别）'}",
        f"- 官方章节：{', '.join(context.get('officialChapters') or []) or '-'}",
        f"- 剧本样例：`{sample_path}`",
        "",
        "## 联合上下文规则",
        "",
        "- 先读 PRTS 官方曲名/归属活动，再结合剧本高频使用环境（章节 / 背景 / 特效）判断曲目功能。",
        "- 不得只凭曲名臆测战斗、悲伤等用途；剧本高频使用环境是主证据，官方名与活动只作联合上下文。",
        "- 产物只写去文本化标签；台词摘录仅留在本 prompts 隔离区。",
        "",
        "## 剧本高频环境",
        "",
        "| 维度 | Top 项 |",
        "| --- | --- |",
    ]
    chapters = ", ".join(
        f"{item['chapter']}×{item['count']}" for item in context.get("chapters") or []
    ) or "-"
    backgrounds = ", ".join(
        f"{item['id']}×{item['count']}"
        for item in context.get("backgrounds") or []
    ) or "-"
    effects = ", ".join(
        f"{item['name']}×{item['count']}" for item in context.get("effects") or []
    ) or "-"
    lines.extend(
        [
            f"| 章节 | {chapters} |",
            f"| 背景 | {backgrounds} |",
            f"| 特效 | {effects} |",
            "",
            "## 代表性使用场景",
            "",
        ]
    )
    entries = context.get("entries")
    if not isinstance(entries, list) or not entries:
        lines.extend(["> （未找到该 BGM 的剧本使用行）", ""])
    else:
        for entry in entries:
            if not isinstance(entry, Mapping):
                continue
            lines.append(
                f"- `{entry.get('story')}` L{entry.get('line')}｜"
                f"chapter={entry.get('chapter')}｜bg={entry.get('background')}"
            )
            lines.append(_quote_block(list(entry.get("atmosphere") or [])))
            lines.append("")
    return "\n".join(line for line in lines if line is not None)


def _manifest_for(face_dir: Path, pack: str, group_index: int) -> Mapping[str, Any]:
    path = face_dir / f"{pack}_g{group_index}.manifest.json"
    payload = load_json(path)
    if not isinstance(payload, Mapping):
        raise ValueError(f"manifest 顶层不是对象：{path}")
    return payload


def generate_prompts(
    *,
    stories_root: str | Path = DEFAULT_STORIES,
    layout_path: str | Path = DEFAULT_LAYOUT,
    bgm_catalog_path: str | Path = DEFAULT_BGM_CATALOG,
    face_dir: str | Path = DEFAULT_FACE_DIR,
    prompts_dir: str | Path = DEFAULT_PROMPTS,
    limit: int | None = None,
) -> dict[str, Any]:
    """生成 6 类真实样例、1 个 BGM prompt 与 3 个 group prompt；只写 prompts 目录。"""
    extractor = ScriptContext(
        stories_root=stories_root,
        layout_path=layout_path,
        bgm_catalog_path=bgm_catalog_path,
        limit=limit,
    )
    out_dir = Path(prompts_dir)
    face = Path(face_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for stale in out_dir.glob("sample_*.md"):
        stale.unlink()

    face_sample = extractor.sprite_context(
        "char_003_kalts_1", "char_003_kalts_1", alias="normal"
    )
    character_sample = extractor.character_context("avg_4046_ebnhlz_1")
    background_sample = extractor.background_context("bg_cher_1")
    bgm_key = None
    for entry in background_sample.get("entries") or []:
        if entry.get("bgm"):
            bgm_key = str(entry["bgm"])
            break
    if bgm_key is None:
        bgm_key = extractor.first_bgm()
    bgm_sample = (
        extractor.bgm_context(bgm_key) if bgm_key else {"key": None, "entries": []}
    )
    cg_id = extractor.first_cg()
    cg_sample = extractor.cg_context(cg_id) if cg_id else {"id": None, "entries": []}
    sfx_key = extractor.first_sfx()
    sfx_sample = (
        extractor.sfx_context(sfx_key) if sfx_key else {"key": None, "entries": []}
    )

    samples = {
        "face": ("立绘表情", "char_003_kalts_1", face_sample),
        "character": ("角色多包多 group", "avg_4046_ebnhlz_1", character_sample),
        "background": ("背景", "bg_cher_1", background_sample),
        "bgm": ("BGM", str(bgm_key or "none"), bgm_sample),
        "cg": ("CG", str(cg_id or "none"), cg_sample),
        "sfx": ("SFX", str(sfx_key or "none"), sfx_sample),
    }
    sample_paths: dict[str, str] = {}
    for kind, (label, name, payload) in samples.items():
        suffix = re.sub(r"[^0-9a-zA-Z_\u4e00-\u9fff-]+", "_", name)[:80]
        path = out_dir / f"sample_{kind}_{suffix}.md"
        _write_text(path, _sample_markdown(label, name, payload))
        sample_paths[kind] = path.as_posix()

    bgm_prompt_path: Path | None = None
    if bgm_key:
        suffix = re.sub(r"[^0-9a-zA-Z_\u4e00-\u9fff-]+", "_", str(bgm_key))[:80]
        bgm_prompt_path = out_dir / f"bgm_{suffix}.prompt.md"
        _write_text(
            bgm_prompt_path,
            _bgm_prompt_markdown(str(bgm_key), bgm_sample, sample_paths["bgm"]),
        )

    prompt_paths: list[dict[str, Any]] = []
    targets = (
        ("char_003_kalts_1", 0),
        ("avg_4046_ebnhlz_1", 0),
        ("avg_4046_ebnhlz_1", 1),
    )
    for pack, group_index in targets:
        manifest = _manifest_for(face, pack, group_index)
        contexts: list[tuple[Mapping[str, Any], Mapping[str, Any]]] = []
        for item in manifest.get("items") or []:
            if not isinstance(item, Mapping):
                continue
            sprite = item.get("sprite")
            if not isinstance(sprite, str):
                continue
            contexts.append(
                (
                    item,
                    extractor.sprite_context(
                        pack, sprite, alias=item.get("alias") if isinstance(item.get("alias"), str) else None
                    ),
                )
            )
        note = (
            "REFERENCE ONLY - DO NOT LABEL；01 BASE=该角色常态 0 点"
            if pack == "char_003_kalts_1"
            else None
        )
        prompt_path = out_dir / f"{pack}_g{group_index}.prompt.md"
        _write_text(
            prompt_path,
            _prompt_markdown(
                pack=pack,
                group_index=group_index,
                manifest=manifest,
                contexts=contexts,
                ref_band_note=note,
                face_dir=face,
            ),
        )
        prompt_paths.append(
            {"pack": pack, "groupIndex": group_index, "path": prompt_path.as_posix()}
        )

    manifest_payload = {
        "schemaVersion": 1,
        "classes": {
            key: {"label": label, "sample": sample_paths[key], "name": name}
            for key, (label, name, _payload) in samples.items()
        },
        "prompts": prompt_paths,
        "bgmPrompt": bgm_prompt_path.as_posix() if bgm_prompt_path else None,
        "stateDimensions": list(STATE_DIMENSIONS),
    }
    _write_text(
        out_dir / "manifest.json",
        json.dumps(manifest_payload, ensure_ascii=False, indent=2) + "\n",
    )
    return {
        "samples": sample_paths,
        "prompts": prompt_paths,
        "bgmKey": bgm_key,
        "bgmPrompt": bgm_prompt_path.as_posix() if bgm_prompt_path else None,
        "cgId": cg_id,
        "sfxKey": sfx_key,
        "faceHits": face_sample["scriptHitCount"],
        "characterEntries": len(character_sample["entries"]),
        "backgroundEntries": len(background_sample["entries"]),
        "bgmEntries": len(bgm_sample.get("entries") or []),
        "cgEntries": len(cg_sample.get("entries") or []),
        "sfxEntries": len(sfx_sample.get("entries") or []),
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成 6 类剧本溯源样例、BGM prompt 与 group prompt")
    parser.add_argument("--stories", default=str(DEFAULT_STORIES))
    parser.add_argument("--layout", default=str(DEFAULT_LAYOUT))
    parser.add_argument("--bgm-catalog", default=str(DEFAULT_BGM_CATALOG))
    parser.add_argument("--face", default=str(DEFAULT_FACE_DIR))
    parser.add_argument("--prompts", default=str(DEFAULT_PROMPTS))
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--json", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    summary = generate_prompts(
        stories_root=args.stories,
        layout_path=args.layout,
        bgm_catalog_path=args.bgm_catalog,
        face_dir=args.face,
        prompts_dir=args.prompts,
        limit=args.limit,
    )
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"script context: faceHits={summary['faceHits']} "
            f"character={summary['characterEntries']} bg={summary['backgroundEntries']} "
            f"bgm={summary['bgmEntries']} cg={summary['cgEntries']} "
            f"sfx={summary['sfxEntries']} prompts={len(summary['prompts'])}"
        )
        for kind, path in summary["samples"].items():
            print(f"  sample {kind}: {path}")
        for prompt in summary["prompts"]:
            print(f"  prompt {prompt['pack']}:g{prompt['groupIndex']}: {prompt['path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
