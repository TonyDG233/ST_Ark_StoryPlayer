"""角色目录全表：``reference/game_assets`` + PRTS 官方元数据 → ``data/generated/``。

只读四类输入：

- ``1_stories/**/*.txt``：统计 ``[Character]`` / ``[charslot]`` / ``[CharacterCutin]``
  行里出现的立绘包 id，得到频次与章节文件；
- ``3_ui_and_specs/char_sprite_hubs.json``：立绘包 → 表情贴片元数据；
- ``4_visual_assets/characters/<pack>``：校验 ``packPath`` 真实存在（0 死链）；
- ``reference/prts_cache/*.json``：PRTS 官方三表（由 ``fetch_prts_character_meta``
  抓取）与最新版本号，用于补 ``charId`` / 异格分组；缺失时对应字段为 ``null``。

中文名以 PRTS 为唯一真源：已映射 ``charId`` 的包用 ``character_table`` / ``patchChars``
的 ``name`` 覆盖，``aliases`` 只保留同组 ``forms`` 中除自身外的其他名字。

未映射包的 ``name`` 只来自严格的「同屏独白/焦点」证据（``script_solo_focus``）：
逐行模拟 ``[charslot]`` / ``[Character]`` 的出场状态（空 ``[charslot]`` / ``[Character]``
清场，``name=`` 增换槽位）。老剧本的 ``Character`` 兼容写法同时支持 ``name=`` /
``name2=`` / ``slot=`` / ``focus=``（``focus=1/2`` 指向浮层第一/第二位）与 ``#N$k``
引用；仅当同屏只剩该包 1 人，或 ``focus="l/r/m"`` / ``focus=1/2`` 明确指向该包
所在槽位/浮层位时，才把紧随 ≤1 行内的 ``[name="..."]`` 计入候选；候选众数占比
≥70% 且出现 ≥2 次才写 ``name``，否则为 ``null``。``observedSpeakers`` 仍保留紧凑
窗口 top 8 作为旁证，但绝不参与命名。PRTS story-resources explore 只暴露
id/base/category/type/scriptCount，没有 name/cnName，也没有 NPC 名称表，因此不实现
``prts_story_index`` 回填，也绝不臆造名字。

每个角色条目的 ``nameStatus`` 明确区分四态：有 PRTS 或严格单人聚焦真名为
``mapped``；``name:null`` 为 ``unmapped``（不得当作「通用NPC」）；命中泛称词表的
名字为 ``generic`` 并写 ``isGenericNpc:true``；人工补丁标记为非立绘素材
（``nonCharacter:true``，如误放进立绘目录的 CG/背景）为 ``non_character``，
不进实体归并、未映射池与后续立绘打标队列。

输出无时间戳、``characters`` 按干员 ``sortIndex``/NPC 名字固定排序、多行缩进，重复运行
字节一致；不写任何正文与绝对路径。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path
from typing import Iterable, Mapping

import argparse
import hashlib
import json
import math
import os
import re
import unicodedata

from arkpipe.normalize import is_probable_pack, normalize_id
from arkpipe.paths import ensure_dir, repo_root
from arkpipe.story_scan import iter_commands, iter_story_files, parse_args
from fetch_prts_character_meta import load_prts_index, map_pack

SCHEMA_VERSION = 8
# alter_groups 的结构未变，保持 3 以免无关产物字节漂移。
ALTER_SCHEMA_VERSION = 3

ENTITY_OVERRIDES_SCHEMA_VERSION = 1
NAME_OVERRIDES_SCHEMA_VERSION = 1
NAME_OVERRIDE_CONFIDENCE = ("high", "medium", "low")
# 人工视觉校准可在 packOverrides 里补的状态字段；不改 merges/splits。
PACK_OVERRIDE_FIELDS = ("packRole", "stateLabel", "visualDiff")
DEFAULT_ENTITY_OVERRIDES = (
    Path("data") / "overrides" / "character_entities.json"
)
DEFAULT_NAME_OVERRIDES = (
    Path("data") / "overrides" / "character_names.json"
)
DEFAULT_PORTRAIT_LAYOUTS = (
    Path("data") / "generated" / "portrait_layouts.json"
)
DEFAULT_ENTITY_WORK_DIR = (
    Path("reference") / "tagging_tasks" / "portrait_face" / "entities"
)
DEFAULT_AMIYA_COMPARE = DEFAULT_ENTITY_WORK_DIR / "char_002_amiya_compare.png"
AMIYA_ENTITY_ID = "char_002_amiya"
AMIYA_CANONICAL_NAME = "阿米娅"
ENTITY_COMPARE_MAX_CELLS = 10
ENTITY_ID_NPC_PREFIX = "npc:"
ENTITY_ID_PACK_PREFIX = "pack:"

# 泛称词表：命中这些词（整名或词尾）的未映射 NPC 不得按名字并成同一实体。
# 只做整名/后缀命中，避免把「侍女艾尔希」「管家艾尔希」这类有真名的个体误判。
GENERIC_NPC_NAMES = frozenset(
    {
        "罗德岛干员",
        "整合运动成员",
        "市民",
        "士兵",
        "近卫干员",
        "医疗干员",
        "外勤干员",
        "乌萨斯村民",
        "感染者",
        "神秘人",
        "路人",
        "卫兵",
        "警卫",
        "盾卫",
        "禁军",
        "影卫",
        "教士",
        "主教",
        "大副",
        "狱警",
        "武士",
        "忍者",
        "萨卡兹",
        "卡特斯",
        "海嗣",
        "恐鱼",
        "云兽",
        "木攀兽",
        "驮兽",
        "盐鳞",
        "墨魉",
        "谛兽",
        "阿咬",
        "感染者骑士",
        "牧群化萨卡兹战士",
    }
)
GENERIC_NPC_SUFFIXES = (
    "干员",
    "成员",
    "市民",
    "士兵",
    "村民",
    "感染者",
    "神秘人",
    "路人",
    "卫兵",
    "警卫",
    "研究员",
    "研究馆员",
    "医生",
    "护士",
    "商人",
    "工匠",
    "工人",
    "农夫",
    "贵族",
    "领袖",
    "队长",
    "长官",
    "军官",
    "士官",
    "指挥官",
    "术师",
    "射手",
    "重装",
    "先锋",
    "狙击",
    "医疗",
    "辅助",
    "特种",
    "匪徒",
    "叛军",
    "雇佣兵",
    "战士",
    "哨兵",
    "学生",
    "病人",
    "居民",
    "村民",
    "樵夫",
    "船夫",
    "修士",
    "修女",
    "店主",
    "老板",
    "员工",
    "文员",
    "摊主",
    "学徒",
    "代表",
    "看守人",
    "弩手",
)
_PACK_FAMILY_ORDER = ("char", "avg", "avgnew", "avg_npc", "npc", "other")
# data/generated 大表不设 5 MiB 上限；保留一个宽松上限防止误写。
MAX_BYTES = 64 * 1024 * 1024
NEIGHBOR_WINDOW = 2
SPEAKER_LIMIT = 8
NPC_NAME_MIN_COUNT = 2
NPC_NAME_MIN_RATIO_NUM = 7
NPC_NAME_MIN_RATIO_DEN = 10
NAME_SOURCE_PRTS = "prts-wiki"
NAME_SOURCE_STORY_INDEX = "prts_story_index"
NAME_SOURCE_SCRIPT = "script_solo_focus"
NAME_SOURCE_LEGACY = "story-cooccurrence"
NAME_SOURCE_OVERRIDE = "manual_override"
NAME_SOURCE_NONE = "none"
# 只有剧本/人工补丁验证过的名字能与唯一已映射实体自动合并。
NAME_SOURCE_MERGEABLE = frozenset({NAME_SOURCE_SCRIPT, NAME_SOURCE_OVERRIDE})
NAME_STATUS_MAPPED = "mapped"
NAME_STATUS_UNMAPPED = "unmapped"
NAME_STATUS_GENERIC = "generic"
# 非立绘（CG/背景误放进立绘目录）单独一态：保留目录条目，但不进实体/未映射池/打标队列。
NAME_STATUS_NON_CHARACTER = "non_character"
NAME_STATUSES = (
    NAME_STATUS_MAPPED,
    NAME_STATUS_UNMAPPED,
    NAME_STATUS_GENERIC,
    NAME_STATUS_NON_CHARACTER,
)
# 只有这三个舞台槽位能被 focus 明确指向；其他 focus（all/none/n/数字）不参与命名。
_SOLO_FOCUS_SLOTS = frozenset({"l", "r", "m"})

DEFAULT_ASSETS_ROOT = Path("reference") / "game_assets"
DEFAULT_OUT = Path("data") / "generated" / "character_catalog.json"
DEFAULT_ALTER_OUT = Path("data") / "generated" / "alter_groups.json"
DEFAULT_UNMAPPED_REPORT = Path("data") / "checks" / "character_unmapped_report.json"
DEFAULT_NAME_CANDIDATES = (
    Path("data") / "checks" / "unmapped_names_candidates.json"
)
PRTS_CACHE_REL = Path("reference") / "prts_cache"
STORIES_REL = Path("1_stories")
HUB_REL = Path("3_ui_and_specs") / "char_sprite_hubs.json"
CHARACTERS_REL = Path("4_visual_assets") / "characters"

CHARACTER_COMMANDS = frozenset({"character", "charslot", "charactercutin"})
_NAME_ARG_KEYS = ("name", "name2")

# 占位/槽位词：``char_empty`` 只作为 ``name2`` 的宿主，绝不计入角色出场。
_PLACEHOLDER_PACKS = frozenset({"char_empty"})

SPEAKER_RE = re.compile(r'\[name="([^"]*)"', re.IGNORECASE)
_TRAILING_VARIANT_RE = re.compile(r"^(?P<root>.+)_(?P<index>\d{1,2})$")
_CODENAME_ALTER_RE = re.compile(r"^[a-z][a-z0-9]*[a-z]\d+$")

# 形态规则（按顺序命中，全部可复核；只依赖 id 词法，不猜语义）：
#   1. npc     —— 段名恰为 ``npc``，或占位包 ``char_empty``；
#   2. child   —— 段名命中 child/kid/young/little；
#   3. outfit  —— 段名命中 summer/winter/spring/autumn/skin/outfit/story/ed，
#                 或代号段内直接含 ``summer``（如 ``mizukisummer``）；
#   4. alter   —— 代号段以 2–9 结尾（nearl2/amiya3）、段名恰为 ex/n/ns/na/sp、
#                 代号段以 ``sp`` 结尾（skadisp）或以 ``sp`` 开头且长度 ≥5
#                 （spchen；spot/spuria/spring 等基础角色用 denylist 排除）；
#   5. base    —— 其余带 ``avg``/``avgnew``/``char``/``new`` 前缀的包；
#   6. unknown —— 无法识别的畸形 id。
_FORM_CHILD_TOKENS = frozenset({"child", "kid", "young", "little"})
_FORM_OUTFIT_TOKENS = frozenset(
    {"summer", "winter", "spring", "autumn", "skin", "outfit", "story", "ed"}
)
_FORM_ALTER_TOKENS = frozenset({"ex", "n", "ns", "na", "sp"})
_FORM_KNOWN_PREFIXES = frozenset({"avg", "avgnew", "char", "new"})
# ``sp`` 开头但确为普通角色的代号，避免把 spot/spuria 误判成 alter。
_FORM_SP_PREFIX_DENY = frozenset({"spot", "spuria", "spring", "spirit", "sprout"})

PACK_ROLE_ALTER = "alter"
PACK_ROLE_OPERATOR = "operator"
PACK_ROLE_STORY_DEFAULT = "story_default"
PACK_ROLE_OUTFIT_OR_STATE = "outfit_or_state"
PACK_ROLE_YOUNG_OR_PAST = "young_or_past"
PACK_ROLE_BATTLE_DAMAGED = "battle_damaged"
PACK_ROLE_DISGUISE = "disguise"
PACK_ROLE_EARLY_NPC = "early_npc"
PACK_ROLES = (
    PACK_ROLE_OPERATOR,
    PACK_ROLE_STORY_DEFAULT,
    PACK_ROLE_OUTFIT_OR_STATE,
    PACK_ROLE_YOUNG_OR_PAST,
    PACK_ROLE_BATTLE_DAMAGED,
    PACK_ROLE_DISGUISE,
    PACK_ROLE_ALTER,
    PACK_ROLE_EARLY_NPC,
)
STATE_LABEL_REGULAR = "常规"
STATE_LABEL_YOUNG = "幼年"
STATE_LABEL_DAMAGED = "战损"
STATE_LABEL_DISGUISE = "伪装"
STATE_LABEL_OUTFIT = "换装"
STATE_LABEL_EARLY_NPC = "早期NPC立绘"
# 职业中文短名只用于「升变（近卫）」这类由 PRTS profession 直接推出的标签。
_PROFESSION_LABELS = {
    "PIONEER": "先锋",
    "WARRIOR": "近卫",
    "TANK": "重装",
    "SNIPER": "狙击",
    "CASTER": "术师",
    "MEDIC": "医疗",
    "SUPPORT": "辅助",
    "SPECIAL": "特种",
}
# 换装/剧情形态标签：season 类允许代号段内直接包含（如 mizukisummer）。
_OUTFIT_SUBSTRING_LABELS = (
    ("summer", "夏装"),
    ("winter", "冬装"),
    ("spring", "春装"),
    ("autumn", "秋装"),
    ("skin", "皮肤"),
    ("outfit", STATE_LABEL_OUTFIT),
)
_OUTFIT_SEGMENT_LABELS = (
    ("story", "剧情装"),
    ("ed", "片尾装"),
)
_DAMAGED_TOKENS = frozenset(
    {"damage", "damaged", "hurt", "wound", "battle", "injur", "broken"}
)
_DISGUISE_TOKENS = frozenset(
    {"disguise", "mask", "cloak", "costume", "undercover"}
)
_STORY_VARIANT_RE = re.compile(
    r"(?:^|_)(?:n\d{1,2}|ns|na|ex|sp)(?:_|$)|summer|winter|spring|autumn|skin|outfit|story"
)
_CHAR_VARIANT_SUFFIX_RE = re.compile(r"_[2-9]$")


def _is_story_variant(pack: str) -> bool:
    normalized = normalize_id(pack)
    return _STORY_VARIANT_RE.search(normalized) is not None


def _pack_segments(pack: str) -> list[str]:
    return [segment.lower() for segment in normalize_id(pack).split("_") if segment]


def _outfit_label(pack: str) -> str | None:
    normalized = normalize_id(pack)
    segments = set(_pack_segments(pack))
    for token, label in _OUTFIT_SUBSTRING_LABELS:
        if token in normalized:
            return label
    for token, label in _OUTFIT_SEGMENT_LABELS:
        if token in segments:
            return label
    return None


def _profession_label(entry: Mapping[str, object]) -> str | None:
    char_id = entry.get("charId")
    forms = entry.get("forms")
    if not isinstance(forms, list):
        return None
    for form in forms:
        if not isinstance(form, Mapping):
            continue
        if form.get("charId") != char_id:
            continue
        profession = form.get("profession")
        if isinstance(profession, str):
            return _PROFESSION_LABELS.get(profession)
    return None


def classify_pack(pack: str, entry: Mapping[str, object]) -> tuple[str, str | None]:
    """返回 ``(packRole, stateLabel)``；标签只由 form/包名/PRTS 职业推出。"""
    form = entry.get("form")
    family = pack_family(pack)
    char_id = entry.get("charId")
    mapped = isinstance(char_id, str) and bool(char_id)

    if not mapped:
        if form == "npc" or family in {"npc", "avg_npc"}:
            return PACK_ROLE_EARLY_NPC, STATE_LABEL_EARLY_NPC
        return PACK_ROLE_EARLY_NPC, None

    if entry.get("isAlter") is True:
        return PACK_ROLE_ALTER, None

    segments = set(_pack_segments(pack))
    if form == "child":
        return PACK_ROLE_YOUNG_OR_PAST, STATE_LABEL_YOUNG
    if segments & _DAMAGED_TOKENS:
        return PACK_ROLE_BATTLE_DAMAGED, STATE_LABEL_DAMAGED
    if segments & _DISGUISE_TOKENS:
        return PACK_ROLE_DISGUISE, STATE_LABEL_DISGUISE

    outfit_label = _outfit_label(pack)
    if form == "outfit" or outfit_label is not None:
        return PACK_ROLE_OUTFIT_OR_STATE, outfit_label

    if family == "char":
        if _CHAR_VARIANT_SUFFIX_RE.search(pack):
            return PACK_ROLE_OUTFIT_OR_STATE, STATE_LABEL_OUTFIT
        if form == "base":
            return PACK_ROLE_OPERATOR, STATE_LABEL_REGULAR
        return PACK_ROLE_OUTFIT_OR_STATE, None

    base_char_id = entry.get("baseCharId")
    is_patch = (
        isinstance(base_char_id, str)
        and bool(base_char_id)
        and base_char_id != char_id
    )
    if is_patch and form == "alter":
        profession = _profession_label(entry)
        if profession:
            return PACK_ROLE_OUTFIT_OR_STATE, f"升变（{profession}）"
        return PACK_ROLE_OUTFIT_OR_STATE, "升变"
    if family in {"avg", "avgnew"} and _is_story_variant(pack):
        return PACK_ROLE_OUTFIT_OR_STATE, None
    return PACK_ROLE_STORY_DEFAULT, STATE_LABEL_REGULAR


def pack_role_of(pack: str, entry: Mapping[str, object]) -> str:
    return classify_pack(pack, entry)[0]


def state_label_of(pack: str, entry: Mapping[str, object]) -> str | None:
    return classify_pack(pack, entry)[1]


def _apply_pack_roles(characters: Mapping[str, dict[str, object]]) -> None:
    for pack, entry in characters.items():
        role, label = classify_pack(pack, entry)
        entry["packRole"] = role
        entry["stateLabel"] = label


def normalize_entity_name(name: str) -> str:
    """实体名归一：NFKC、去首尾空白、折叠内部空白；不做大小写折叠。"""
    text = unicodedata.normalize("NFKC", name)
    return " ".join(text.split())


def _strip_display_quotes(name: str) -> str:
    pairs = (("“", "”"), ('"', '"'), ("「", "」"), ("『", "』"))
    text = name.strip()
    for left, right in pairs:
        if len(text) >= 2 and text.startswith(left) and text.endswith(right):
            return text[len(left) : -len(right)].strip()
    return text


def is_generic_npc_name(name: str | None) -> bool:
    """未映射 NPC 的显示名是否是泛称；只做整名/词尾命中，不猜语义。"""
    if not isinstance(name, str):
        return True
    text = normalize_entity_name(name)
    if not text:
        return True
    candidates = {text}
    unquoted = _strip_display_quotes(text)
    if unquoted:
        candidates.add(unquoted)
    if candidates & GENERIC_NPC_NAMES:
        return True
    for candidate in candidates:
        for suffix in GENERIC_NPC_SUFFIXES:
            if candidate.endswith(suffix) and len(candidate) > len(suffix):
                return True
    return False


def is_non_character(entry: Mapping[str, object]) -> bool:
    """人工补丁标记的非立绘素材（CG/背景误放进立绘目录）。"""
    return entry.get("nonCharacter") is True


def name_status_of(entry: Mapping[str, object]) -> str:
    """名字四态：非立绘 → non_character；泛称 → generic；有真名 → mapped；空名 → unmapped。"""
    if is_non_character(entry):
        return NAME_STATUS_NON_CHARACTER
    if entry.get("isGenericNpc") is True:
        return NAME_STATUS_GENERIC
    name = entry.get("name")
    if isinstance(name, str) and name.strip():
        return NAME_STATUS_MAPPED
    return NAME_STATUS_UNMAPPED


def _apply_name_status(characters: Mapping[str, dict[str, object]]) -> None:
    for entry in characters.values():
        entry["nameStatus"] = name_status_of(entry)


def pack_family(pack: str) -> str:
    """包文件名族：char_* / avg_* / avgnew_* / avg_npc_* / npc_*。"""
    if pack.startswith("avg_npc_"):
        return "avg_npc"
    if pack.startswith("npc_"):
        return "npc"
    if pack.startswith("avgnew_"):
        return "avgnew"
    if pack.startswith("avg_"):
        return "avg"
    if pack.startswith("char_"):
        return "char"
    return "other"


def _canonical_name_for_entity(
    entity_id: str,
    prts_index: Mapping[str, object] | None,
    fallback: object = None,
) -> str:
    if entity_id.startswith(ENTITY_ID_NPC_PREFIX):
        return entity_id[len(ENTITY_ID_NPC_PREFIX) :]
    if entity_id.startswith(ENTITY_ID_PACK_PREFIX):
        return entity_id[len(ENTITY_ID_PACK_PREFIX) :]
    record = _prts_record(entity_id, prts_index)
    prts_name = record.get("name")
    if isinstance(prts_name, str):
        normalized = normalize_entity_name(prts_name)
        if normalized:
            return normalized
    if isinstance(fallback, str):
        normalized = normalize_entity_name(fallback)
        if normalized:
            return normalized
    return entity_id


def _default_entity_assignment(
    pack: str,
    entry: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    name_override: Mapping[str, object] | None = None,
) -> tuple[str, str, bool]:
    if isinstance(name_override, Mapping) and name_override.get("generic") is True:
        return (f"{ENTITY_ID_PACK_PREFIX}{pack}", pack, True)
    base_char_id = entry.get("baseCharId") or entry.get("charId")
    if isinstance(base_char_id, str) and base_char_id:
        return (
            base_char_id,
            _canonical_name_for_entity(base_char_id, prts_index, entry.get("name")),
            False,
        )
    explicit_named_override = (
        isinstance(name_override, Mapping)
        and name_override.get("generic") is not True
        and isinstance(name_override.get("name"), str)
        and bool(name_override["name"].strip())
    )
    name = entry.get("name")
    if isinstance(name, str):
        normalized = normalize_entity_name(name)
        if normalized:
            if not explicit_named_override and is_generic_npc_name(normalized):
                return (f"{ENTITY_ID_PACK_PREFIX}{pack}", pack, True)
            return (f"{ENTITY_ID_NPC_PREFIX}{normalized}", normalized, False)
    # 空名只是「未映射」，不等同于泛称 NPC，不得再标 isGenericNpc。
    return (f"{ENTITY_ID_PACK_PREFIX}{pack}", pack, False)


def _load_entity_overrides(
    path: str | Path | None,
) -> dict[str, object] | None:
    if path is None:
        return None
    overrides_path = Path(path)
    if not overrides_path.is_file():
        return None
    raw = json.loads(overrides_path.read_bytes().decode("utf-8"))
    if not isinstance(raw, Mapping):
        raise ValueError(f"实体 overrides 必须是 JSON 对象：{overrides_path}")
    schema_version = raw.get("schemaVersion")
    if schema_version is not None and schema_version != ENTITY_OVERRIDES_SCHEMA_VERSION:
        raise ValueError(f"实体 overrides schemaVersion 非法：{schema_version!r}")
    merges = raw.get("merges", [])
    splits = raw.get("splits", [])
    pack_overrides = raw.get("packOverrides", {})
    if not isinstance(merges, list) or not isinstance(splits, list):
        raise ValueError("实体 overrides merges/splits 必须是数组")
    if not isinstance(pack_overrides, Mapping):
        raise ValueError("实体 overrides packOverrides 必须是对象")
    return {
        "merges": merges,
        "splits": splits,
        "packOverrides": pack_overrides,
    }


def _name_override_string_list(
    value: object, pack: str, field: str
) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError(f"名字 overrides[{pack}].{field} 必须是数组")
    items: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise ValueError(f"名字 overrides[{pack}].{field} 含非法值")
        items.append(normalize_entity_name(item))
    return sorted(set(items))


def _load_name_overrides(
    path: str | Path | None,
) -> dict[str, dict[str, object]]:
    """读取人工核名补丁：``names[pack]`` 始终覆盖 PRTS/剧本推断。"""
    if path is None:
        return {}
    overrides_path = Path(path)
    if not overrides_path.is_file():
        return {}
    raw = json.loads(overrides_path.read_bytes().decode("utf-8"))
    if not isinstance(raw, Mapping):
        raise ValueError(f"名字 overrides 必须是 JSON 对象：{overrides_path}")
    schema_version = raw.get("schemaVersion")
    if schema_version != NAME_OVERRIDES_SCHEMA_VERSION:
        raise ValueError(f"名字 overrides schemaVersion 非法：{schema_version!r}")
    raw_names = raw.get("names", {})
    if not isinstance(raw_names, Mapping):
        raise ValueError("名字 overrides names 必须是对象")
    uncertain = raw.get("uncertain", [])
    if not isinstance(uncertain, list):
        raise ValueError("名字 overrides uncertain 必须是数组")

    resolved: dict[str, dict[str, object]] = {}
    allowed = {
        "name",
        "extraAliases",
        "archetypeTags",
        "generic",
        "nonCharacter",
        "assetKind",
        "note",
        "source",
        "confidence",
        "url",
        "reviewStatus",
        "verifiedAt",
    }
    for pack, override in raw_names.items():
        if not isinstance(pack, str) or not pack:
            raise ValueError("名字 overrides names 键必须是包 id")
        if not isinstance(override, Mapping):
            raise ValueError(f"名字 overrides[{pack}] 必须是对象")
        unknown = set(override) - allowed
        if unknown:
            raise ValueError(
                f"名字 overrides[{pack}] 含未知字段：{sorted(unknown)}"
            )
        name = override.get("name")
        if name is not None:
            if not isinstance(name, str) or not name.strip():
                raise ValueError(f"名字 overrides[{pack}].name 必须是非空字符串")
            name = normalize_entity_name(name)
        extra_aliases = _name_override_string_list(
            override.get("extraAliases"), pack, "extraAliases"
        )
        archetype_tags = _name_override_string_list(
            override.get("archetypeTags"), pack, "archetypeTags"
        )
        generic = override.get("generic", False)
        if not isinstance(generic, bool):
            raise ValueError(f"名字 overrides[{pack}].generic 必须是布尔值")
        non_character = override.get("nonCharacter", False)
        if not isinstance(non_character, bool):
            raise ValueError(
                f"名字 overrides[{pack}].nonCharacter 必须是布尔值"
            )
        asset_kind = override.get("assetKind")
        if non_character:
            if name is not None or generic:
                raise ValueError(
                    f"名字 overrides[{pack}] nonCharacter:true 时不得同时给 name/generic"
                )
            if not isinstance(asset_kind, str) or not asset_kind.strip():
                raise ValueError(
                    f"名字 overrides[{pack}] nonCharacter:true 时必须给 assetKind"
                )
            asset_kind = asset_kind.strip()
        elif asset_kind is not None:
            raise ValueError(
                f"名字 overrides[{pack}] assetKind 只能与 nonCharacter:true 同时使用"
            )
        note = override.get("note")
        if note is not None and (not isinstance(note, str) or not note.strip()):
            raise ValueError(f"名字 overrides[{pack}].note 必须是非空字符串")
        if name is None and not generic and not non_character:
            raise ValueError(
                f"名字 overrides[{pack}] 必须给 name，或显式 generic:true / nonCharacter:true"
            )
        if generic and not archetype_tags:
            raise ValueError(
                f"名字 overrides[{pack}] generic:true 时必须提供 archetypeTags"
            )
        if name is not None and name in extra_aliases:
            raise ValueError(f"名字 overrides[{pack}].extraAliases 不得包含自身名字")
        source = override.get("source")
        if not isinstance(source, str) or not source.strip():
            raise ValueError(f"名字 overrides[{pack}].source 必须是非空字符串")
        confidence = override.get("confidence")
        if confidence not in NAME_OVERRIDE_CONFIDENCE:
            raise ValueError(
                f"名字 overrides[{pack}].confidence 非法：{confidence!r}"
            )
        url = override.get("url")
        if url is not None and (not isinstance(url, str) or not url.strip()):
            raise ValueError(f"名字 overrides[{pack}].url 必须是非空字符串")
        resolved[pack] = {
            "name": name,
            "extraAliases": extra_aliases,
            "archetypeTags": archetype_tags,
            "generic": generic,
            "nonCharacter": non_character,
            "assetKind": asset_kind,
            "note": note.strip() if isinstance(note, str) else None,
            "source": source.strip(),
            "confidence": confidence,
            "url": url.strip() if isinstance(url, str) else None,
        }

    for entry in uncertain:
        if not isinstance(entry, Mapping) or not isinstance(entry.get("pack"), str):
            raise ValueError("名字 overrides uncertain 条目必须含 pack")
    return resolved


def _apply_name_overrides(
    characters: Mapping[str, dict[str, object]],
    name_overrides: Mapping[str, Mapping[str, object]],
) -> None:
    """人工核名最高优先级：名字/别名标签透传，并标记 nameSource。"""
    for pack, override in name_overrides.items():
        entry = characters.get(pack)
        if entry is None:
            raise ValueError(f"名字 overrides 指向不存在的包：{pack}")
        name = override.get("name")
        entry["name"] = name if isinstance(name, str) and name else None
        entry["nameSource"] = NAME_SOURCE_OVERRIDE
        entry["extraAliases"] = list(override.get("extraAliases", []))
        entry["archetypeTags"] = list(override.get("archetypeTags", []))
        if override.get("nonCharacter") is True:
            entry["nonCharacter"] = True
            entry["assetKind"] = override.get("assetKind")
            entry["isGenericNpc"] = False


def _override_rule(
    rule: object,
) -> tuple[list[str], str, str | None, bool | None, str | None]:
    if not isinstance(rule, Mapping):
        raise ValueError("实体 overrides 规则必须是对象")
    entity_id = rule.get("entityId")
    if not isinstance(entity_id, str) or not entity_id:
        raise ValueError("实体 overrides 规则缺少 entityId")
    raw_packs = rule.get("packs")
    from_entity_id = rule.get("fromEntityId")
    if from_entity_id is not None and (
        not isinstance(from_entity_id, str) or not from_entity_id
    ):
        raise ValueError(f"实体 overrides 规则 {entity_id} fromEntityId 非法")
    if raw_packs is None and from_entity_id is None:
        raise ValueError(f"实体 overrides 规则 {entity_id} 缺少 packs 或 fromEntityId")
    normalized_packs: list[str] = []
    if raw_packs is not None:
        if not isinstance(raw_packs, list):
            raise ValueError(f"实体 overrides 规则 {entity_id} packs 必须是数组")
        for pack in raw_packs:
            if not isinstance(pack, str) or not pack:
                raise ValueError(f"实体 overrides 规则 {entity_id} packs 含非法值")
            normalized_packs.append(pack)
    canonical_name = rule.get("canonicalName")
    if canonical_name is not None and not isinstance(canonical_name, str):
        raise ValueError(f"实体 overrides 规则 {entity_id} canonicalName 非法")
    is_generic = rule.get("isGenericNpc")
    if is_generic is not None and not isinstance(is_generic, bool):
        raise ValueError(f"实体 overrides 规则 {entity_id} isGenericNpc 非法")
    return normalized_packs, entity_id, canonical_name, is_generic, from_entity_id


def _apply_entity_overrides(
    assignments: dict[str, list[object]],
    overrides: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    default_assignments: Mapping[str, list[object]],
) -> tuple[dict[str, str], dict[str, dict[str, str]]]:
    entity_names: dict[str, str] = {}
    pack_fields: dict[str, dict[str, str]] = {}

    def assign(
        pack: str,
        entity_id: str,
        canonical_name: str | None,
        is_generic: bool | None,
    ) -> None:
        if pack not in assignments:
            raise ValueError(f"实体 overrides 指向不存在的包：{pack}")
        current = assignments[pack]
        fallback = current[1]
        resolved_name = (
            normalize_entity_name(canonical_name)
            if isinstance(canonical_name, str) and normalize_entity_name(canonical_name)
            else _canonical_name_for_entity(entity_id, prts_index, fallback)
        )
        if isinstance(is_generic, bool):
            resolved_generic = is_generic
        elif entity_id.startswith(ENTITY_ID_PACK_PREFIX):
            resolved_generic = bool(current[2])
        else:
            resolved_generic = False
        assignments[pack] = [entity_id, resolved_name, resolved_generic]
        if isinstance(canonical_name, str) and normalize_entity_name(canonical_name):
            entity_names[entity_id] = resolved_name

    for pack, override in overrides["packOverrides"].items():
        if not isinstance(pack, str) or not pack:
            raise ValueError("实体 overrides packOverrides 键必须是包 id")
        if not isinstance(override, Mapping):
            raise ValueError(f"实体 overrides packOverrides[{pack}] 必须是对象")
        allowed = {"entityId", "canonicalName", "isGenericNpc", *PACK_OVERRIDE_FIELDS}
        unknown = set(override) - allowed
        if unknown:
            raise ValueError(
                f"实体 overrides packOverrides[{pack}] 含未知字段：{sorted(unknown)}"
            )
        current = assignments.get(pack)
        if current is None:
            raise ValueError(f"实体 overrides 指向不存在的包：{pack}")
        entity_id = override.get("entityId", current[0])
        if not isinstance(entity_id, str) or not entity_id:
            raise ValueError(f"实体 overrides packOverrides[{pack}].entityId 非法")
        assign(
            pack,
            entity_id,
            override.get("canonicalName"),
            override.get("isGenericNpc"),
        )
        fields: dict[str, str] = {}
        pack_role = override.get("packRole")
        if pack_role is not None:
            if pack_role not in PACK_ROLES:
                raise ValueError(
                    f"实体 overrides packOverrides[{pack}].packRole 非法：{pack_role!r}"
                )
            fields["packRole"] = str(pack_role)
        for field in ("stateLabel", "visualDiff"):
            value = override.get(field)
            if value is not None:
                if not isinstance(value, str) or not value.strip():
                    raise ValueError(
                        f"实体 overrides packOverrides[{pack}].{field} 必须是非空字符串"
                    )
                fields[field] = value
        if fields:
            pack_fields[pack] = fields

    for key in ("merges", "splits"):
        for rule in overrides[key]:
            packs, entity_id, canonical_name, is_generic, from_entity_id = (
                _override_rule(rule)
            )
            if from_entity_id is not None:
                source_packs = sorted(
                    pack
                    for pack, default in default_assignments.items()
                    if default[0] == from_entity_id
                )
                if not source_packs and from_entity_id.startswith("pack:"):
                    direct_pack = from_entity_id[5:]
                    if direct_pack in default_assignments:
                        source_packs = [direct_pack]
                if not source_packs:
                    raise ValueError(
                        f"实体 overrides 的 fromEntityId 未命中任何包：{from_entity_id}"
                    )
                packs = sorted(set(packs) | set(source_packs))
            for pack in packs:
                assign(pack, entity_id, canonical_name, is_generic)
    return entity_names, pack_fields


def _merge_script_named_npcs(
    characters: Mapping[str, dict[str, object]],
    assignments: dict[str, list[object]],
) -> None:
    """未映射 NPC 若与唯一已映射具名实体同名且非泛称，则并入该实体。"""
    named_entities: dict[str, set[str]] = defaultdict(set)
    for pack, entry in characters.items():
        if not isinstance(entry, Mapping):
            continue
        if is_non_character(entry):
            continue
        char_id = entry.get("charId")
        if not (isinstance(char_id, str) and char_id):
            continue
        entity_id, canonical, generic = assignments[pack]
        if generic or not isinstance(canonical, str) or not canonical:
            continue
        named_entities[canonical].add(str(entity_id))

    for pack, entry in characters.items():
        if is_non_character(entry) or pack not in assignments:
            continue
        char_id = entry.get("charId")
        if isinstance(char_id, str) and char_id:
            continue
        if entry.get("nameSource") not in NAME_SOURCE_MERGEABLE:
            continue
        name = entry.get("name")
        if not isinstance(name, str):
            continue
        normalized = normalize_entity_name(name)
        if not normalized or is_generic_npc_name(normalized):
            continue
        candidates = named_entities.get(normalized)
        if candidates is None or len(candidates) != 1:
            continue
        assignments[pack] = [next(iter(candidates)), normalized, False]


def _apply_entities(
    characters: Mapping[str, dict[str, object]],
    prts_index: Mapping[str, object] | None,
    overrides: Mapping[str, object] | None = None,
    name_overrides: Mapping[str, Mapping[str, object]] | None = None,
) -> dict[str, dict[str, object]]:
    name_overrides = name_overrides or {}
    default_assignments: dict[str, list[object]] = {
        pack: list(
            _default_entity_assignment(
                pack, entry, prts_index, name_overrides.get(pack)
            )
        )
        for pack, entry in characters.items()
        if not is_non_character(entry)
    }
    assignments: dict[str, list[object]] = {
        pack: list(assignment) for pack, assignment in default_assignments.items()
    }
    _merge_script_named_npcs(characters, assignments)
    entity_names: dict[str, str] = {}
    pack_fields: dict[str, dict[str, str]] = {}
    if overrides:
        entity_names, pack_fields = _apply_entity_overrides(
            assignments, overrides, prts_index, default_assignments
        )
    for pack, fields in pack_fields.items():
        characters[pack].update(fields)

    grouped: dict[str, list[str]] = defaultdict(list)
    for pack, (entity_id, _canonical, _generic) in assignments.items():
        grouped[str(entity_id)].append(pack)

    entities: dict[str, dict[str, object]] = {}
    for entity_id, packs in grouped.items():
        packs.sort()
        names = Counter(
            str(assignments[pack][1]) for pack in packs if assignments[pack][1]
        )
        if entity_id in entity_names:
            canonical_name = entity_names[entity_id]
        elif names:
            canonical_name = sorted(names.items(), key=lambda item: (-item[1], item[0]))[0][0]
        else:
            canonical_name = entity_id
        is_generic = all(bool(assignments[pack][2]) for pack in packs)
        entity: dict[str, object] = {
            "canonicalName": canonical_name,
            "packs": packs,
            "packRoles": {
                pack: str(characters[pack].get("packRole")) for pack in packs
            },
        }
        if is_generic:
            entity["isGenericNpc"] = True
        entities[entity_id] = entity
        for pack in packs:
            entry = characters[pack]
            entry["entityId"] = entity_id
            entry["canonicalName"] = canonical_name
            entry["isGenericNpc"] = is_generic
    return entities


def _mapping_counts(
    characters: Mapping[str, Mapping[str, object]],
) -> dict[str, int]:
    """PRTS 映射计数；非立绘素材单列，不计入 mapped/unmapped/ambiguous。"""
    mapped = 0
    unmapped = 0
    ambiguous = 0
    non_character = 0
    for entry in characters.values():
        if is_non_character(entry):
            non_character += 1
            continue
        char_id = entry.get("charId")
        if isinstance(char_id, str) and char_id:
            mapped += 1
            continue
        unmapped += 1
        reason = entry.get("mappingReason")
        if isinstance(reason, str) and reason.startswith("ambiguous"):
            ambiguous += 1
    return {
        "mapped": mapped,
        "unmapped": unmapped,
        "ambiguous": ambiguous,
        "nonCharacter": non_character,
        "total": len(characters),
    }


def entity_stats(entities: Mapping[str, Mapping[str, object]]) -> dict[str, object]:
    cross_family = 0
    generic = 0
    max_entity_id = ""
    max_packs = 0
    for entity_id, entity in entities.items():
        packs = entity.get("packs")
        packs = [pack for pack in packs if isinstance(pack, str)] if isinstance(packs, list) else []
        if len({pack_family(pack) for pack in packs}) > 1:
            cross_family += 1
        if entity.get("isGenericNpc") is True:
            generic += 1
        if len(packs) > max_packs or (
            len(packs) == max_packs and entity_id < max_entity_id
        ):
            max_packs = len(packs)
            max_entity_id = entity_id
    return {
        "total": len(entities),
        "crossFamily": cross_family,
        "generic": generic,
        "maxPacks": max_packs,
        "maxEntityId": max_entity_id or None,
    }


ENTITY_OVERRIDES_TEMPLATE: dict[str, object] = {
    "schemaVersion": ENTITY_OVERRIDES_SCHEMA_VERSION,
    "merges": [],
    "splits": [],
    "packOverrides": {},
}


def ensure_entity_overrides_template(path: str | Path) -> bool:
    """只在文件缺失时写空模板；已存在的内容一律保留。返回是否新建。"""
    target = Path(path)
    if target.is_file():
        return False
    ensure_dir(target.parent)
    text = json.dumps(ENTITY_OVERRIDES_TEMPLATE, ensure_ascii=False, indent=2)
    target.write_bytes((text + "\n").encode("utf-8"))
    return True


def sha256_digest(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def pack_id_from_ref(value: str) -> str | None:
    """从 ``avg_x_1#2$1`` / ``avg_x_1`` 取包 id；变量与槽位词返回 ``None``。"""
    raw = value.strip()
    if not raw or raw.startswith("$"):
        return None
    head = normalize_id(raw).split("#", 1)[0]
    if not head or head in _PLACEHOLDER_PACKS or not is_probable_pack(head):
        return None
    return head


def is_display_name(value: str) -> bool:
    """说话人标签是否可当角色名：非空、非变量、且至少含一个字母/汉字/数字。"""
    text = value.strip()
    if not text or text.startswith("$") or "[" in text or "]" in text:
        return False
    return any(ch.isalnum() for ch in text)


def _codename_segments(pack: str) -> list[str]:
    """剥掉前缀与纯数字段，返回可能是代号的段（保持原顺序）。"""
    segments = [segment for segment in pack.split("_") if segment and not segment.isdigit()]
    if segments and segments[0] in _FORM_KNOWN_PREFIXES | {"npc"}:
        segments = segments[1:]
    return segments


def form_of(pack: str) -> str:
    """按 id 词法判定形态；规则见模块顶部注释。"""
    normalized = normalize_id(pack)
    if normalized in _PLACEHOLDER_PACKS:
        return "npc"
    codename = _codename_segments(normalized)
    if "npc" in normalized.split("_"):
        return "npc"
    if any(token in _FORM_CHILD_TOKENS for token in codename):
        return "child"
    if any(token in _FORM_OUTFIT_TOKENS for token in codename) or any(
        "summer" in token for token in codename
    ):
        return "outfit"
    for token in codename:
        if token in _FORM_ALTER_TOKENS:
            return "alter"
        match = _CODENAME_ALTER_RE.search(token)
        if match is not None and int(match.group(0)[-1]) >= 2:
            return "alter"
        if token.endswith("sp") and token not in _FORM_SP_PREFIX_DENY:
            return "alter"
        if (
            token.startswith("sp")
            and len(token) >= 5
            and token not in _FORM_SP_PREFIX_DENY
        ):
            return "alter"
    if normalized.split("_", 1)[0] in _FORM_KNOWN_PREFIXES:
        return "base"
    return "unknown"


def group_root(pack: str) -> str:
    """同角色组根：只剥掉一个 1–2 位的 ``_数字`` 尾缀。

    3 位以上数字是 NPC 编号本身（``avg_npc_001``），不能当作形态序号剥掉，
    否则所有 NPC 会被并成同一组。
    """
    match = _TRAILING_VARIANT_RE.match(pack)
    return match.group("root") if match is not None else pack


def _read_story(path: Path) -> bytes | None:
    try:
        return path.read_bytes()
    except OSError:
        return None


def _decode(raw: bytes) -> str:
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("utf-8", errors="replace")


def _apply_cast_ops(
    ops: list[tuple[str, Mapping[str, str]]],
    stage: dict[str, str],
    overlay: dict[str, str],
) -> set[str]:
    """把一行的 ``charslot`` / ``Character`` 指令落到舞台与浮层，返回可命名包集合。

    - 真正空的 ``[charslot]`` / ``[Character]`` 才清场；带参数的动画/淡出指令不改变出场，
      避免把 2.6 万条位移动画误当清场。
    - ``Character`` 一次只描述当前浮层（``name``/``name2``），因此有名字时整层替换。
    - 同屏唯一包或 ``focus="l/r/m"`` 指向的槽位包才可能被命名。
    """
    focused: set[str] = set()
    for name, args in ops:
        slot = args.get("slot", "").strip().lower()
        focus = args.get("focus", "").strip().lower()
        first = pack_id_from_ref(args.get("name", ""))
        second = pack_id_from_ref(args.get("name2", ""))
        if name == "charslot" or slot:
            # 老剧本兼容：Character(slot="m", name="...") 与 charslot 同义。
            pack = first if first is not None else second
            if pack is not None:
                stage[slot or "stage"] = pack
            elif not args:
                stage.clear()
            if focus in _SOLO_FOCUS_SLOTS and focus in stage:
                focused.add(stage[focus])
            continue
        if first is None and second is None:
            if not args:
                overlay.clear()
        else:
            overlay.clear()
            if first is not None:
                overlay["c1"] = first
            if second is not None:
                overlay["c2"] = second
        if focus in _SOLO_FOCUS_SLOTS and focus in stage:
            focused.add(stage[focus])
        elif focus.isdigit():
            # 老剧本 Character 的 focus=1/2 指向浮层第一/第二位。
            target = overlay.get(f"c{int(focus)}")
            if target is not None:
                focused.add(target)
    on_screen = set(stage.values()) | set(overlay.values())
    eligible = set(focused)
    if len(on_screen) == 1:
        eligible |= on_screen
    return eligible


class CatalogAccumulator:
    """扫描期累加器：只存频次、章节路径、紧凑窗口说话人与同名候选，不保留正文。"""

    __slots__ = ("frequency", "chapters", "chapter_counts", "speakers", "script_names")

    def __init__(self) -> None:
        self.frequency: Counter[str] = Counter()
        self.chapters: dict[str, set[str]] = defaultdict(set)
        self.chapter_counts: dict[str, Counter[str]] = defaultdict(Counter)
        self.speakers: dict[str, Counter[str]] = defaultdict(Counter)
        self.script_names: dict[str, Counter[str]] = defaultdict(Counter)

    def absorb(self, text: str, chapter: str) -> None:
        lines = text.splitlines()
        line_ids: list[set[str]] = []
        line_speakers: list[list[str]] = []
        line_ops: list[list[tuple[str, dict[str, str]]]] = []
        for line in lines:
            ids: set[str] = set()
            ops: list[tuple[str, dict[str, str]]] = []
            if line and "[" in line:
                for command in iter_commands(line):
                    name = command.name.lower()
                    if name not in CHARACTER_COMMANDS:
                        continue
                    args = parse_args(command.args)
                    for key in _NAME_ARG_KEYS:
                        pack = pack_id_from_ref(args.get(key, ""))
                        if pack is not None:
                            ids.add(pack)
                    if name in {"charslot", "character"}:
                        ops.append((name, args))
            line_ids.append(ids)
            line_speakers.append(SPEAKER_RE.findall(line))
            line_ops.append(ops)

        for index, ids in enumerate(line_ids):
            if not ids:
                continue
            for pack in ids:
                self.frequency[pack] += 1
                self.chapters[pack].add(chapter)
                self.chapter_counts[pack][chapter] += 1
            window_names: list[str] = []
            stop = min(index + NEIGHBOR_WINDOW + 1, len(lines))
            for offset in range(index, stop):
                for candidate in line_speakers[offset]:
                    if is_display_name(candidate):
                        window_names.append(candidate.strip())
            for pack in ids:
                for candidate in window_names:
                    self.speakers[pack][candidate] += 1

        stage: dict[str, str] = {}
        overlay: dict[str, str] = {}
        pending: set[str] | None = None
        for index, names in enumerate(line_speakers):
            display = [name.strip() for name in names if is_display_name(name)]
            ops = line_ops[index]
            if ops:
                pending = _apply_cast_ops(ops, stage, overlay)
                for pack in pending:
                    for candidate in display:
                        self.script_names[pack][candidate] += 1
                continue
            if pending is not None:
                for pack in pending:
                    for candidate in display:
                        self.script_names[pack][candidate] += 1
            pending = None

    def observed_speakers(self, pack: str) -> list[dict[str, object]]:
        """紧凑窗口内说话人 top N，按频次降序、名字升序稳定排序。"""
        counter = self.speakers.get(pack)
        if not counter:
            return []
        ranked = sorted(counter.items(), key=lambda item: (-item[1], item[0]))
        return [
            {"name": name, "count": count}
            for name, count in ranked[:SPEAKER_LIMIT]
        ]

    def script_name(self, pack: str) -> str | None:
        """同屏独白/焦点候选的众数；需出现 ≥2 次且占比 ≥70%，否则 ``None``。"""
        counter = self.script_names.get(pack)
        if not counter:
            return None
        total = sum(counter.values())
        if total < NPC_NAME_MIN_COUNT:
            return None
        ranked = sorted(counter.items(), key=lambda item: (-item[1], item[0]))
        name, count = ranked[0]
        if count * NPC_NAME_MIN_RATIO_DEN < total * NPC_NAME_MIN_RATIO_NUM:
            return None
        return name


def scan_stories(stories_root: Path) -> tuple[CatalogAccumulator, dict[str, object]]:
    accumulator = CatalogAccumulator()
    hasher = hashlib.sha256()
    file_count = 0
    total_bytes = 0
    for path in iter_story_files(stories_root):
        raw = _read_story(path)
        if raw is None:
            continue
        relative = path.relative_to(stories_root).as_posix()
        hasher.update(relative.encode("utf-8"))
        hasher.update(b"\0")
        hasher.update(raw)
        hasher.update(b"\0")
        file_count += 1
        total_bytes += len(raw)
        accumulator.absorb(_decode(raw), Path(relative).with_suffix("").as_posix())
    source = {
        "fileCount": file_count,
        "totalBytes": total_bytes,
        "sha256": "sha256:" + hasher.hexdigest(),
    }
    return accumulator, source


def _hub_sprites(entry: Mapping[str, object]) -> list[dict[str, object]]:
    """按 hub 原顺序合并 sprite；同 sprite 多组出现时补齐 alias/alpha。"""
    groups = entry.get("groups")
    if not isinstance(groups, list):
        return []
    sprites: list[dict[str, object]] = []
    index: dict[str, int] = {}
    for group in groups:
        if not isinstance(group, Mapping):
            continue
        items = group.get("sprites")
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, Mapping):
                continue
            name = item.get("sprite")
            if not isinstance(name, str) or not name:
                continue
            alias = item.get("alias")
            alias = alias if isinstance(alias, str) else ""
            alpha = item.get("alphaTex")
            alpha = alpha if isinstance(alpha, str) and alpha else None
            whole = bool(item.get("isWholeBody"))
            if name in index:
                existing = sprites[index[name]]
                if not existing["alias"] and alias:
                    existing["alias"] = alias
                if existing["alpha"] is None and alpha is not None:
                    existing["alpha"] = alpha
                if whole:
                    existing["isWholeBody"] = True
                continue
            index[name] = len(sprites)
            sprites.append(
                {"name": name, "alias": alias, "isWholeBody": whole, "alpha": alpha}
            )
    return sprites


def load_hubs(path: Path) -> dict[str, dict[str, object]]:
    if not path.is_file():
        return {}
    raw = json.loads(path.read_bytes().decode("utf-8"))
    if not isinstance(raw, dict):
        return {}
    hubs: dict[str, dict[str, object]] = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not isinstance(value, Mapping):
            continue
        hubs[normalize_id(key)] = dict(value)
    return hubs


def _pack_path(pack: str) -> str:
    return f"{CHARACTERS_REL.as_posix()}/{pack}"


def _attach_prts_metadata(
    characters: Mapping[str, dict[str, object]],
    prts_index: Mapping[str, object] | None,
) -> dict[str, object]:
    mapped = 0
    ambiguous = 0
    unmapped = 0
    for pack, entry in characters.items():
        name = entry.get("name")
        form = entry.get("form")
        result = map_pack(
            pack,
            name if isinstance(name, str) else None,
            form if isinstance(form, str) else "unknown",
            prts_index,
        )
        entry.update(result)
        char_id = result.get("charId")
        reason = result.get("mappingReason")
        if isinstance(char_id, str) and char_id:
            mapped += 1
        else:
            unmapped += 1
            if isinstance(reason, str) and reason.startswith("ambiguous"):
                ambiguous += 1
    return {
        "mapped": mapped,
        "unmapped": unmapped,
        "ambiguous": ambiguous,
        "total": len(characters),
    }


def _prts_record(
    char_id: str, prts_index: Mapping[str, object] | None
) -> Mapping[str, object]:
    if not isinstance(prts_index, Mapping):
        return {}
    characters = prts_index.get("characters")
    if not isinstance(characters, Mapping):
        return {}
    record = characters.get(char_id)
    return record if isinstance(record, Mapping) else {}


def _form_aliases(entry: Mapping[str, object], name: str) -> list[str]:
    names: set[str] = set()
    forms = entry.get("forms")
    if isinstance(forms, list):
        for form in forms:
            if not isinstance(form, Mapping):
                continue
            form_name = form.get("name")
            if isinstance(form_name, str) and form_name and form_name != name:
                names.add(form_name)
    return sorted(names)


def _apply_script_name(entry: dict[str, object], script_name: str | None) -> None:
    if isinstance(script_name, str) and script_name:
        entry["name"] = script_name
        entry["nameSource"] = NAME_SOURCE_SCRIPT
    else:
        entry["name"] = None
        entry["nameSource"] = NAME_SOURCE_NONE
    entry["aliases"] = []
    entry["sortIndex"] = None


def _apply_character_names(
    characters: Mapping[str, dict[str, object]],
    prts_index: Mapping[str, object] | None,
    accumulator: CatalogAccumulator,
) -> None:
    """已映射包强制 PRTS 真名；未映射包只接受同屏独白/焦点众数。"""
    for pack, entry in characters.items():
        char_id = entry.get("charId")
        if not isinstance(char_id, str) or not char_id:
            _apply_script_name(entry, accumulator.script_name(pack))
            continue
        record = _prts_record(char_id, prts_index)
        prts_name = record.get("name")
        if not isinstance(prts_name, str) or not prts_name:
            _apply_script_name(entry, accumulator.script_name(pack))
            continue
        sort_index = record.get("sortIndex")
        entry["name"] = prts_name
        entry["nameSource"] = NAME_SOURCE_PRTS
        entry["aliases"] = _form_aliases(entry, prts_name)
        entry["sortIndex"] = (
            sort_index
            if isinstance(sort_index, int) and not isinstance(sort_index, bool)
            else None
        )


def _ordered_characters(
    characters: Mapping[str, dict[str, object]],
) -> dict[str, dict[str, object]]:
    """干员按 sortIndex → name → id；NPC/未映射在后按 name → id。"""

    def key(item: tuple[str, dict[str, object]]) -> tuple[int, int, str, str]:
        pack, entry = item
        name = entry.get("name")
        label = name if isinstance(name, str) else ""
        char_id = entry.get("charId")
        if isinstance(char_id, str) and char_id:
            sort_index = entry.get("sortIndex")
            index = (
                sort_index
                if isinstance(sort_index, int) and not isinstance(sort_index, bool)
                else 10**9
            )
            return (0, index, label, pack)
        return (1, 0 if label else 1, label, pack)

    return {pack: entry for pack, entry in sorted(characters.items(), key=key)}


def _load_online_only_layouts(
    path: str | Path | None,
) -> dict[str, Mapping[str, object]]:
    """读取 portrait_layouts.json 中 availability == 'online-only' 的线上独占包。"""
    if path is None:
        return {}
    layouts_path = Path(path)
    if not layouts_path.is_file():
        return {}
    raw = json.loads(layouts_path.read_bytes().decode("utf-8"))
    portraits = raw.get("portraits") if isinstance(raw, Mapping) else None
    if not isinstance(portraits, Mapping):
        return {}
    result: dict[str, Mapping[str, object]] = {}
    for pack, entry in portraits.items():
        if (
            isinstance(pack, str)
            and pack
            and isinstance(entry, Mapping)
            and entry.get("availability") == "online-only"
            and isinstance(entry.get("onlineBase"), str)
            and entry.get("onlineBase")
        ):
            result[pack] = entry
    return result


def _layout_sprites(entry: Mapping[str, object]) -> list[dict[str, object]]:
    """从 portrait_layouts 条目构造符合 CharacterCatalogSpriteSchema 的 sprite 列表。"""
    whole_names: set[str] = set()
    groups = entry.get("groups")
    if isinstance(groups, list):
        for group in groups:
            if not isinstance(group, Mapping):
                continue
            if group.get("mode") == "face_overlay":
                continue
            g_sprites = group.get("sprites")
            if isinstance(g_sprites, list):
                for item in g_sprites:
                    if isinstance(item, Mapping):
                        name = item.get("name")
                        if isinstance(name, str) and name:
                            whole_names.add(name)
    sprites: list[dict[str, object]] = []
    seen: set[str] = set()
    raw_sprites = entry.get("sprites")
    if isinstance(raw_sprites, list):
        for item in raw_sprites:
            if not isinstance(item, Mapping):
                continue
            name = item.get("name")
            if not isinstance(name, str) or not name or name in seen:
                continue
            seen.add(name)
            alias = item.get("alias")
            alias_str = alias if isinstance(alias, str) else ""
            sprites.append(
                {
                    "name": name,
                    "alias": alias_str,
                    "isWholeBody": bool(
                        item.get("isWholeBody")
                        or item.get("isBody")
                        or name in whole_names
                    ),
                    "alpha": None,
                }
            )
    return sprites


def build_catalog(
    assets_root: str | Path,
    prts_index: Mapping[str, object] | None = None,
    entity_overrides: Mapping[str, object] | None = None,
    *,
    stories: tuple[CatalogAccumulator, Mapping[str, object]] | None = None,
    name_overrides: Mapping[str, Mapping[str, object]] | None = None,
    online_layouts: Mapping[str, Mapping[str, object]] | None = None,
) -> dict[str, object]:
    root = Path(assets_root)
    if stories is None:
        accumulator, stories_source = scan_stories(root / STORIES_REL)
    else:
        accumulator, stories_source = stories

    hubs_path = root / HUB_REL
    hubs_bytes = hubs_path.read_bytes() if hubs_path.is_file() else b""
    hubs = load_hubs(hubs_path)

    frequency = accumulator.frequency
    characters: dict[str, dict[str, object]] = {}
    missing: list[dict[str, object]] = []
    group_winner: dict[str, str] = {}

    for pack in sorted(hubs):
        relative = _pack_path(pack)
        count = int(frequency.get(pack, 0))
        if not (root / relative).is_dir():
            missing.append({"id": pack, "packPath": relative, "frequency": count})
            continue
        observed = accumulator.observed_speakers(pack)
        characters[pack] = {
            # 仅作 map_pack 的消歧提示，最终名字一律由 PRTS 或 script_solo_focus 覆盖。
            "name": observed[0]["name"] if observed else None,
            "nameSource": NAME_SOURCE_NONE,
            "aliases": [],
            "extraAliases": [],
            "archetypeTags": [],
            "observedSpeakers": observed,
            "sortIndex": None,
            "form": form_of(pack),
            "defaultPack": pack,
            "packPath": relative,
            "frequency": count,
            "chapters": sorted(accumulator.chapters.get(pack, ())),
            "sprites": _hub_sprites(hubs[pack]),
        }
        group = group_root(pack)
        current = group_winner.get(group)
        if current is None or (-count, pack) < (-frequency[current], current):
            group_winner[group] = pack

    online_added = 0
    for pack in sorted(online_layouts or {}):
        if pack in characters:
            continue
        relative = _pack_path(pack)
        count = int(frequency.get(pack, 0))
        observed = accumulator.observed_speakers(pack)
        characters[pack] = {
            "name": observed[0]["name"] if observed else None,
            "nameSource": NAME_SOURCE_NONE,
            "aliases": [],
            "extraAliases": [],
            "archetypeTags": [],
            "observedSpeakers": observed,
            "sortIndex": None,
            "form": form_of(pack),
            "defaultPack": pack,
            "packPath": relative,
            "frequency": count,
            "chapters": sorted(accumulator.chapters.get(pack, ())),
            "sprites": _layout_sprites(online_layouts[pack]),
        }
        online_added += 1
        group = group_root(pack)
        current = group_winner.get(group)
        if current is None or (-count, pack) < (-frequency[current], current):
            group_winner[group] = pack

    for pack, entry in characters.items():
        entry["defaultPack"] = group_winner.get(group_root(pack), pack)

    _attach_prts_metadata(characters, prts_index)
    _apply_character_names(characters, prts_index, accumulator)
    if name_overrides:
        _apply_name_overrides(characters, name_overrides)
    _apply_pack_roles(characters)
    entities = _apply_entities(
        characters, prts_index, entity_overrides, name_overrides
    )
    _apply_name_status(characters)
    mapping_counts = _mapping_counts(characters)

    ordered = _ordered_characters(characters)
    named = sum(1 for entry in ordered.values() if entry["name"] is not None)
    npc = sum(1 for entry in ordered.values() if entry["form"] == "npc")
    alters = sum(1 for entry in ordered.values() if entry["isAlter"] is True)
    name_sources = Counter(entry["nameSource"] for entry in ordered.values())
    name_statuses = Counter(entry["nameStatus"] for entry in ordered.values())
    pack_roles = Counter(entry["packRole"] for entry in ordered.values())
    stats = entity_stats(entities)
    sort_indexed = sum(
        1
        for entry in ordered.values()
        if isinstance(entry.get("charId"), str)
        and entry.get("charId")
        and isinstance(entry.get("sortIndex"), int)
    )
    prts_version = (
        dict(prts_index.get("version", {}))
        if isinstance(prts_index, Mapping)
        else None
    )
    catalog: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "sourceVersion": {
            "stories": stories_source,
            "hubs": sha256_digest(hubs_bytes),
            "prts": prts_version,
            "counts": {
                "packs": len(hubs) + online_added,
                "characters": len(characters),
                "missing": len(missing),
                "named": named,
                "idOnly": len(characters) - named,
                "npc": npc,
                "alters": alters,
                "mapped": mapping_counts["mapped"],
                "unmapped": mapping_counts["unmapped"],
                "ambiguous": mapping_counts["ambiguous"],
                "nonCharacter": mapping_counts["nonCharacter"],
                "sortIndexed": sort_indexed,
                "nameOverrides": len(name_overrides or {}),
                "nameSources": {
                    name: name_sources.get(name, 0)
                    for name in (
                        NAME_SOURCE_PRTS,
                        NAME_SOURCE_SCRIPT,
                        NAME_SOURCE_OVERRIDE,
                        NAME_SOURCE_NONE,
                    )
                },
                "nameStatus": {
                    status: name_statuses.get(status, 0)
                    for status in NAME_STATUSES
                },
                "packRoles": {
                    role: pack_roles.get(role, 0) for role in PACK_ROLES
                },
                "entityStats": stats,
            },
        },
        "characters": ordered,
        "entities": entities,
        "missing": missing,
    }
    return catalog


def validate_catalog(
    catalog: Mapping[str, object],
    assets_root: str | Path,
    entity_overrides: Mapping[str, object] | None = None,
    *,
    online_packs: set[str] | frozenset[str] | None = None,
) -> None:
    """契约与死链校验：每个 ``packPath`` 必须存在，缺失包不得进入 characters。"""
    root = Path(assets_root)
    characters = catalog.get("characters")
    if not isinstance(characters, Mapping):
        raise ValueError("characters 必须是对象")
    overridden_packs = set()
    if entity_overrides:
        raw_overrides = entity_overrides.get("packOverrides")
        if isinstance(raw_overrides, Mapping):
            overridden_packs = {
                pack for pack in raw_overrides if isinstance(pack, str) and pack
            }
    forms = {"base", "alter", "child", "npc", "outfit", "unknown"}
    non_character_packs = {
        pack for pack, entry in characters.items() if is_non_character(entry)
    }
    for pack, entry in characters.items():
        if not isinstance(entry, Mapping):
            raise ValueError(f"{pack} 条目不是对象")
        non_character = is_non_character(entry)
        relative = entry.get("packPath")
        if not isinstance(relative, str) or not relative:
            raise ValueError(f"{pack} 缺少 packPath")
        if not (root / relative).is_dir() and pack not in (online_packs or ()):
            raise ValueError(f"{pack} 死链：{relative}")
        form = entry.get("form")
        if form not in forms:
            raise ValueError(f"{pack} form 非法：{form!r}")
        role = entry.get("packRole")
        if role not in PACK_ROLES:
            raise ValueError(f"{pack} packRole 非法：{role!r}")
        state_label = entry.get("stateLabel")
        if state_label is not None and not isinstance(state_label, str):
            raise ValueError(f"{pack} stateLabel 非法：{state_label!r}")
        if state_label != state_label_of(pack, entry) and pack not in overridden_packs:
            raise ValueError(f"{pack} stateLabel 与 packRole 不一致：{state_label!r}")
        name = entry.get("name")
        if name is not None and not isinstance(name, str):
            raise ValueError(f"{pack} name 非法：{name!r}")
        name_source = entry.get("nameSource")
        if name_source not in {
            NAME_SOURCE_PRTS,
            NAME_SOURCE_SCRIPT,
            NAME_SOURCE_OVERRIDE,
            NAME_SOURCE_NONE,
        }:
            raise ValueError(f"{pack} nameSource 非法：{name_source!r}")
        aliases = entry.get("aliases")
        if (
            not isinstance(aliases, list)
            or aliases != sorted(aliases)
            or len(aliases) != len(set(aliases))
        ):
            raise ValueError(f"{pack} aliases 未排序或重复")
        if isinstance(name, str) and name in aliases:
            raise ValueError(f"{pack} aliases 不得包含自身名字")
        extra_aliases = entry.get("extraAliases")
        if (
            not isinstance(extra_aliases, list)
            or extra_aliases != sorted(extra_aliases)
            or len(extra_aliases) != len(set(extra_aliases))
            or not all(isinstance(alias, str) and alias for alias in extra_aliases)
        ):
            raise ValueError(f"{pack} extraAliases 未排序、重复或含空值")
        if isinstance(name, str) and name in extra_aliases:
            raise ValueError(f"{pack} extraAliases 不得包含自身名字")
        archetype_tags = entry.get("archetypeTags")
        if (
            not isinstance(archetype_tags, list)
            or archetype_tags != sorted(archetype_tags)
            or len(archetype_tags) != len(set(archetype_tags))
            or not all(
                isinstance(tag, str) and tag for tag in archetype_tags
            )
        ):
            raise ValueError(f"{pack} archetypeTags 未排序、重复或含空值")
        observed = entry.get("observedSpeakers")
        if not isinstance(observed, list) or len(observed) > SPEAKER_LIMIT:
            raise ValueError(f"{pack} observedSpeakers 必须是 ≤{SPEAKER_LIMIT} 的数组")
        seen_speakers: set[str] = set()
        for speaker in observed:
            if not isinstance(speaker, Mapping):
                raise ValueError(f"{pack} observedSpeakers 条目必须是对象")
            speaker_name = speaker.get("name")
            speaker_count = speaker.get("count")
            if not isinstance(speaker_name, str) or not speaker_name:
                raise ValueError(f"{pack} observedSpeakers.name 非法")
            if speaker_name in seen_speakers:
                raise ValueError(f"{pack} observedSpeakers 重复：{speaker_name}")
            seen_speakers.add(speaker_name)
            if (
                not isinstance(speaker_count, int)
                or isinstance(speaker_count, bool)
                or speaker_count <= 0
            ):
                raise ValueError(f"{pack} observedSpeakers.count 非法")
        ranked = sorted(
            observed,
            key=lambda item: (-int(item["count"]), str(item["name"])),
        )
        if observed != ranked:
            raise ValueError(f"{pack} observedSpeakers 未按频次排序")
        chapters = entry.get("chapters")
        if not isinstance(chapters, list) or chapters != sorted(chapters):
            raise ValueError(f"{pack} chapters 未排序")
        default_pack = entry.get("defaultPack")
        if default_pack not in characters:
            raise ValueError(f"{pack} defaultPack 指向不存在的包：{default_pack!r}")
        if group_root(str(default_pack)) != group_root(pack):
            raise ValueError(f"{pack} defaultPack 不在同组：{default_pack!r}")
        sprites = entry.get("sprites")
        if not isinstance(sprites, list):
            raise ValueError(f"{pack} sprites 必须是数组")
        reason = entry.get("mappingReason")
        if not isinstance(reason, str) or not reason:
            raise ValueError(f"{pack} mappingReason 必须是非空字符串")
        char_id = entry.get("charId")
        if char_id is not None and not isinstance(char_id, str):
            raise ValueError(f"{pack} charId 非法：{char_id!r}")
        sort_index = entry.get("sortIndex")
        if sort_index is not None and (
            not isinstance(sort_index, int) or isinstance(sort_index, bool)
        ):
            raise ValueError(f"{pack} sortIndex 非法：{sort_index!r}")
        if isinstance(char_id, str) and char_id:
            if not isinstance(name, str) or not name:
                raise ValueError(f"{pack} 已映射但 name 为空")
            if name_source not in {NAME_SOURCE_PRTS, NAME_SOURCE_OVERRIDE}:
                raise ValueError(
                    f"{pack} 已映射但 nameSource 不是 prts-wiki/manual_override"
                )
            if not isinstance(sort_index, int) or isinstance(sort_index, bool):
                raise ValueError(f"{pack} 已映射但缺少整数 sortIndex")
        else:
            if aliases:
                raise ValueError(f"{pack} 未映射包 aliases 必须为空")
            if sort_index is not None:
                raise ValueError(f"{pack} 未映射包 sortIndex 必须为 null")
            if name is None:
                if name_source not in {NAME_SOURCE_NONE, NAME_SOURCE_OVERRIDE}:
                    raise ValueError(
                        f"{pack} 未映射无名字但 nameSource 不是 none/manual_override"
                    )
            elif name_source not in {NAME_SOURCE_SCRIPT, NAME_SOURCE_OVERRIDE}:
                raise ValueError(
                    f"{pack} 未映射包 nameSource 必须是 script_solo_focus/manual_override"
                )
        is_alter = entry.get("isAlter")
        if is_alter is not None and not isinstance(is_alter, bool):
            raise ValueError(f"{pack} isAlter 非法：{is_alter!r}")
        base_char_id = entry.get("baseCharId")
        if base_char_id is not None and not isinstance(base_char_id, str):
            raise ValueError(f"{pack} baseCharId 非法：{base_char_id!r}")
        alter_group_id = entry.get("alterGroupId")
        if alter_group_id is not None and not isinstance(alter_group_id, str):
            raise ValueError(f"{pack} alterGroupId 非法：{alter_group_id!r}")
        alter_group = entry.get("alterGroup")
        if not isinstance(alter_group, list) or not all(
            isinstance(item, str) for item in alter_group
        ):
            raise ValueError(f"{pack} alterGroup 必须是字符数组")
        entry_forms = entry.get("forms")
        if not isinstance(entry_forms, list):
            raise ValueError(f"{pack} forms 必须是数组")
        for form in entry_forms:
            if not isinstance(form, Mapping):
                raise ValueError(f"{pack} forms 条目必须是对象")
            if not isinstance(form.get("charId"), str):
                raise ValueError(f"{pack} forms.charId 非法")
            if form.get("kind") not in {"base", "alter", "patch"}:
                raise ValueError(f"{pack} forms.kind 非法：{form.get('kind')!r}")
            if form.get("source") != "prts-wiki":
                raise ValueError(f"{pack} forms.source 非法：{form.get('source')!r}")
        if char_id is not None and base_char_id is None:
            raise ValueError(f"{pack} 已映射但缺少 baseCharId")
        entity_id = entry.get("entityId")
        canonical_name = entry.get("canonicalName")
        if not non_character:
            if not isinstance(entity_id, str) or not entity_id:
                raise ValueError(f"{pack} entityId 非法：{entity_id!r}")
            if not isinstance(canonical_name, str) or not canonical_name:
                raise ValueError(f"{pack} canonicalName 非法：{canonical_name!r}")
        if not isinstance(entry.get("isGenericNpc"), bool):
            raise ValueError(f"{pack} isGenericNpc 必须是布尔值")
        name_status = entry.get("nameStatus")
        if name_status not in NAME_STATUSES:
            raise ValueError(f"{pack} nameStatus 非法：{name_status!r}")
        if name_status != name_status_of(entry):
            raise ValueError(f"{pack} nameStatus 与 name/isGenericNpc 不一致")
        is_generic_entry = entry.get("isGenericNpc") is True
        if name_status == NAME_STATUS_NON_CHARACTER:
            if entry.get("nonCharacter") is not True:
                raise ValueError(f"{pack} nameStatus=non_character 但缺少 nonCharacter:true")
            if name is not None or is_generic_entry:
                raise ValueError(
                    f"{pack} nameStatus=non_character 时 name 必须为 null 且非 generic"
                )
            asset_kind = entry.get("assetKind")
            if not isinstance(asset_kind, str) or not asset_kind:
                raise ValueError(f"{pack} nameStatus=non_character 但 assetKind 为空")
        elif entry.get("nonCharacter") is not None:
            raise ValueError(f"{pack} 非 non_character 条目不得带 nonCharacter 字段")
        if name_status == NAME_STATUS_MAPPED and (
            not isinstance(name, str) or not name.strip()
        ):
            raise ValueError(f"{pack} nameStatus=mapped 但 name 为空")
        if name_status == NAME_STATUS_UNMAPPED and name is not None:
            raise ValueError(f"{pack} nameStatus=unmapped 但 name 非空")

    entities = catalog.get("entities")
    if not isinstance(entities, Mapping):
        raise ValueError("entities 必须是对象")
    owner: dict[str, str] = {}
    for entity_id, entity in entities.items():
        if not isinstance(entity_id, str) or not entity_id:
            raise ValueError(f"entities 键非法：{entity_id!r}")
        if not isinstance(entity, Mapping):
            raise ValueError(f"entities[{entity_id}] 必须是对象")
        canonical_name = entity.get("canonicalName")
        if not isinstance(canonical_name, str) or not canonical_name:
            raise ValueError(f"entities[{entity_id}] canonicalName 非法")
        packs = entity.get("packs")
        if (
            not isinstance(packs, list)
            or not packs
            or packs != sorted(packs)
            or len(packs) != len(set(packs))
            or not all(isinstance(pack, str) and pack for pack in packs)
        ):
            raise ValueError(f"entities[{entity_id}] packs 必须是已排序唯一数组")
        pack_roles = entity.get("packRoles")
        if not isinstance(pack_roles, Mapping) or set(pack_roles) != set(packs):
            raise ValueError(f"entities[{entity_id}] packRoles 必须覆盖全部 packs")
        is_generic = entity.get("isGenericNpc", False)
        if not isinstance(is_generic, bool):
            raise ValueError(f"entities[{entity_id}] isGenericNpc 非法")
        for pack in packs:
            if pack not in characters:
                raise ValueError(f"entities[{entity_id}] 含不存在包：{pack}")
            if pack in non_character_packs:
                raise ValueError(f"entities[{entity_id}] 含非立绘素材：{pack}")
            if pack in owner:
                raise ValueError(f"{pack} 同时属于 {owner[pack]} 与 {entity_id}")
            owner[pack] = entity_id
            entry = characters[pack]
            if entry.get("entityId") != entity_id:
                raise ValueError(f"{pack} entityId 与 entities 不一致")
            if entry.get("canonicalName") != canonical_name:
                raise ValueError(f"{pack} canonicalName 与 entities 不一致")
            if entry.get("isGenericNpc") is not is_generic:
                raise ValueError(f"{pack} isGenericNpc 与 entities 不一致")
            if entry.get("packRole") != pack_roles[pack]:
                raise ValueError(f"{pack} packRole 与 entities 不一致")
    if set(owner) != set(characters) - non_character_packs:
        raise ValueError("characters 中存在未归入 entities 的包")
    missing = catalog.get("missing")
    if not isinstance(missing, list):
        raise ValueError("missing 必须是数组")
    for item in missing:
        if not isinstance(item, Mapping) or "id" not in item:
            raise ValueError("missing 条目必须含 id")
        if (root / str(item.get("packPath", ""))).is_dir():
            raise ValueError(f"missing 条目实际存在：{item.get('id')}")


def _canonical_json(value: object) -> object:
    """递归键排序；列表顺序保持原样。"""
    if isinstance(value, Mapping):
        return {
            str(key): _canonical_json(item)
            for key, item in sorted(value.items(), key=lambda pair: str(pair[0]))
        }
    if isinstance(value, list):
        return [_canonical_json(item) for item in value]
    return value


def serialize_catalog(catalog: Mapping[str, object]) -> bytes:
    """多行、键排序，仅 ``characters`` 保留干员/NPC 固定顺序；末尾换行。"""
    ordered: dict[str, object] = {}
    for key in sorted(catalog):
        value = catalog[key]
        if key == "characters" and isinstance(value, Mapping):
            ordered[key] = {
                str(pack): _canonical_json(entry) for pack, entry in value.items()
            }
        else:
            ordered[key] = _canonical_json(value)
    text = json.dumps(ordered, ensure_ascii=False, sort_keys=False, indent=2)
    data = (text + "\n").encode("utf-8")
    if len(data) > MAX_BYTES:
        raise ValueError(f"character_catalog 超过 {MAX_BYTES} 字节：{len(data)}")
    return data


def build_alter_groups(
    catalog: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
) -> dict[str, object]:
    characters = catalog.get("characters")
    characters = characters if isinstance(characters, Mapping) else {}
    prts_characters = (
        prts_index.get("characters") if isinstance(prts_index, Mapping) else None
    )
    prts_characters = (
        prts_characters if isinstance(prts_characters, Mapping) else {}
    )
    raw_groups = prts_index.get("groups") if isinstance(prts_index, Mapping) else None
    raw_groups = raw_groups if isinstance(raw_groups, list) else []

    groups: list[dict[str, object]] = []
    for raw in raw_groups:
        if not isinstance(raw, Mapping):
            continue
        members = raw.get("members")
        if not isinstance(members, list):
            continue
        member_payload: list[dict[str, object]] = []
        for position, member in enumerate(members):
            if not isinstance(member, str):
                continue
            record = prts_characters.get(member)
            record = record if isinstance(record, Mapping) else {}
            name = record.get("name")
            profession = record.get("profession")
            kind = "base" if position == 0 else (
                "patch" if raw.get("kind") == "patch" else "alter"
            )
            member_payload.append(
                {
                    "charId": member,
                    "name": name if isinstance(name, str) else None,
                    "kind": kind,
                    "profession": profession if isinstance(profession, str) else None,
                }
            )
        groups.append(
            {
                "groupId": str(raw.get("groupId")),
                "kind": str(raw.get("kind")),
                "baseCharId": member_payload[0]["charId"] if member_payload else None,
                "members": member_payload,
            }
        )
    groups.sort(key=lambda group: (str(group["kind"]), str(group["groupId"])))

    sp_group_count = sum(1 for group in groups if group["kind"] == "alter")
    patch_group_count = sum(1 for group in groups if group["kind"] == "patch")
    unmatched: list[str] = []
    mapped = 0
    ambiguous = 0
    for pack, entry in characters.items():
        if not isinstance(entry, Mapping):
            continue
        if is_non_character(entry):
            continue
        char_id = entry.get("charId")
        if isinstance(char_id, str) and char_id:
            mapped += 1
            continue
        unmatched.append(pack)
        reason = entry.get("mappingReason")
        if isinstance(reason, str) and reason.startswith("ambiguous"):
            ambiguous += 1
    unmatched = sorted(unmatched)

    version = (
        dict(prts_index.get("version", {}))
        if isinstance(prts_index, Mapping)
        else None
    )
    return {
        "schemaVersion": ALTER_SCHEMA_VERSION,
        "sourceVersion": {
            "prts": version,
            "counts": {
                "spCharGroups": sp_group_count,
                "patchGroups": patch_group_count,
                "totalGroups": len(groups),
                "packs": len(characters),
                "mappedPacks": mapped,
                "unmatchedPacks": len(unmatched),
                "ambiguousPacks": ambiguous,
            },
        },
        "groups": groups,
        "unmatchedPacks": len(unmatched),
        "unmatchedPackIds": unmatched,
    }


def serialize_alter_groups(payload: Mapping[str, object]) -> bytes:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2)
    data = (text + "\n").encode("utf-8")
    if len(data) > MAX_BYTES:
        raise ValueError(f"alter_groups 超过 5 MiB：{len(data)} 字节")
    return data


def write_catalog(
    *,
    assets_root: str | Path,
    out: str | Path,
    prts_index: Mapping[str, object] | None = None,
    entity_overrides: Mapping[str, object] | None = None,
    stories: tuple[CatalogAccumulator, Mapping[str, object]] | None = None,
    name_overrides: Mapping[str, Mapping[str, object]] | None = None,
    online_layouts: Mapping[str, Mapping[str, object]] | None = None,
) -> tuple[dict[str, object], int]:
    catalog = build_catalog(
        assets_root,
        prts_index=prts_index,
        entity_overrides=entity_overrides,
        stories=stories,
        name_overrides=name_overrides,
        online_layouts=online_layouts,
    )
    validate_catalog(
        catalog,
        assets_root,
        entity_overrides=entity_overrides,
        online_packs=set(online_layouts or {}),
    )
    data = serialize_catalog(catalog)
    out_path = Path(out)
    ensure_dir(out_path.parent)
    out_path.write_bytes(data)
    return catalog, len(data)


def write_alter_groups(
    *,
    catalog: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    out: str | Path,
) -> tuple[dict[str, object], int]:
    payload = build_alter_groups(catalog, prts_index)
    data = serialize_alter_groups(payload)
    out_path = Path(out)
    ensure_dir(out_path.parent)
    out_path.write_bytes(data)
    return payload, len(data)


def build_unmapped_report(
    catalog: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    *,
    source_label: str = DEFAULT_OUT.as_posix(),
) -> dict[str, object]:
    """清查基线目录：非 NPC 未映射、name:null、疑似错名。只读目录/PRTS。"""
    characters = catalog.get("characters")
    characters = characters if isinstance(characters, Mapping) else {}
    prts_characters = (
        prts_index.get("characters") if isinstance(prts_index, Mapping) else None
    )
    prts_characters = (
        prts_characters if isinstance(prts_characters, Mapping) else {}
    )
    prts_name_map: dict[str, list[str]] = defaultdict(list)
    for char_id, record in prts_characters.items():
        if not isinstance(char_id, str) or not isinstance(record, Mapping):
            continue
        record_name = record.get("name")
        if isinstance(record_name, str) and record_name:
            prts_name_map[record_name].append(char_id)
    for value in prts_name_map.values():
        value.sort()

    mapped = 0
    unmapped = 0
    non_character = 0
    unmapped_non_npc: list[dict[str, object]] = []
    name_null: list[dict[str, object]] = []
    wrong_names: list[dict[str, object]] = []
    script_matches: list[dict[str, object]] = []
    name_sources: Counter[str] = Counter()
    name_statuses: Counter[str] = Counter()

    for pack, entry in characters.items():
        if not isinstance(entry, Mapping):
            continue
        char_id = entry.get("charId")
        name = entry.get("name")
        form = entry.get("form")
        name_source = entry.get("nameSource")
        name_sources[str(name_source)] += 1
        name_statuses[str(entry.get("nameStatus", name_status_of(entry)))] += 1
        if is_non_character(entry):
            # 非立绘素材保留在目录与 nameStatus 计数中，但不进未映射/NPC/错名统计。
            non_character += 1
            continue
        if isinstance(char_id, str) and char_id:
            mapped += 1
        else:
            unmapped += 1
            if form != "npc":
                unmapped_non_npc.append(
                    {
                        "id": pack,
                        "currentName": name,
                        "form": form,
                        "mappingReason": entry.get("mappingReason"),
                        "frequency": entry.get("frequency"),
                        "reason": entry.get("mappingReason") or "no-unique-match",
                    }
                )
        if name is None:
            if isinstance(char_id, str) and char_id:
                reason = "mapped-without-story-name"
            elif form == "npc":
                reason = "npc-without-solo-focus-name"
            else:
                reason = "unmapped-without-solo-focus-name"
            name_null.append(
                {
                    "id": pack,
                    "currentName": None,
                    "charId": char_id,
                    "form": form,
                    "mappingReason": entry.get("mappingReason"),
                    "reason": reason,
                }
            )
        if isinstance(char_id, str) and char_id:
            record = prts_characters.get(char_id)
            prts_name = record.get("name") if isinstance(record, Mapping) else None
            if (
                isinstance(name, str)
                and name
                and isinstance(prts_name, str)
                and prts_name
                and prts_name != name
            ):
                wrong_names.append(
                    {
                        "id": pack,
                        "currentName": name,
                        "expectedName": prts_name,
                        "charId": char_id,
                        "reason": "mapped-name-differs-from-prts",
                    }
                )
        elif isinstance(name, str) and name in prts_name_map:
            matched = prts_name_map[name]
            if name_source in {NAME_SOURCE_SCRIPT, NAME_SOURCE_OVERRIDE}:
                # 剧本/人工补丁验证过的 NPC 与干员同名属于预期（NPC 近似立绘），不算错名。
                script_matches.append(
                    {
                        "id": pack,
                        "currentName": name,
                        "nameSource": name_source,
                        "matchedCharIds": matched,
                    }
                )
            else:
                wrong_names.append(
                    {
                        "id": pack,
                        "currentName": name,
                        "matchedCharIds": matched,
                        "reason": "unmapped-uses-prts-character-name",
                    }
                )

    unmapped_non_npc.sort(key=lambda item: str(item["id"]))
    name_null.sort(key=lambda item: str(item["id"]))
    wrong_names.sort(key=lambda item: str(item["id"]))
    script_matches.sort(key=lambda item: str(item["id"]))

    return {
        "schemaVersion": 2,
        "scope": "source-catalog-audit",
        "sourceCatalog": source_label,
        "catalogSchemaVersion": catalog.get("schemaVersion"),
        "namePolicy": {
            "mapped": NAME_SOURCE_PRTS,
            "unmapped": NAME_SOURCE_SCRIPT,
            "prtsStoryIndex": "no-npc-name-table",
        },
        "counts": {
            "characters": len(characters),
            "mapped": mapped,
            "unmapped": unmapped,
            "nonCharacter": non_character,
            "unmappedNonNpc": len(unmapped_non_npc),
            "nameNull": len(name_null),
            "suspectedWrongNames": len(wrong_names),
            "scriptNamesMatchingPrts": len(script_matches),
        },
        "nameSourceCounts": {
            source: name_sources.get(source, 0)
            for source in (
                NAME_SOURCE_PRTS,
                NAME_SOURCE_STORY_INDEX,
                NAME_SOURCE_SCRIPT,
                NAME_SOURCE_LEGACY,
                NAME_SOURCE_OVERRIDE,
                NAME_SOURCE_NONE,
            )
        },
        "nameStatusCounts": {
            status: name_statuses.get(status, 0) for status in NAME_STATUSES
        },
        "unmappedNonNpc": unmapped_non_npc,
        "nameNull": name_null,
        "suspectedWrongNames": wrong_names,
        "scriptNamesMatchingPrts": script_matches,
    }


def write_unmapped_report(
    *,
    catalog: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    out: str | Path,
    source_label: str = DEFAULT_OUT.as_posix(),
) -> tuple[dict[str, object], int]:
    payload = build_unmapped_report(
        catalog, prts_index, source_label=source_label
    )
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2)
    data = (text + "\n").encode("utf-8")
    out_path = Path(out)
    ensure_dir(out_path.parent)
    out_path.write_bytes(data)
    return payload, len(data)


def _prts_names_by_name(
    prts_index: Mapping[str, object] | None,
) -> dict[str, list[str]]:
    characters = (
        prts_index.get("characters") if isinstance(prts_index, Mapping) else None
    )
    characters = characters if isinstance(characters, Mapping) else {}
    index: dict[str, list[str]] = defaultdict(list)
    for char_id, record in characters.items():
        if not isinstance(char_id, str) or not isinstance(record, Mapping):
            continue
        name = record.get("name")
        if isinstance(name, str) and name:
            index[normalize_entity_name(name)].append(char_id)
    for values in index.values():
        values.sort()
    return dict(index)


def _candidate_confidence(
    count: int, total: int, *, script: bool, prts_match: bool
) -> str:
    ratio = count / total if total else 0.0
    if script:
        if prts_match and count >= 2:
            return "high"
        if count >= 2 and ratio >= (NPC_NAME_MIN_RATIO_NUM / NPC_NAME_MIN_RATIO_DEN):
            return "high"
        if count >= 2 and ratio >= 0.4:
            return "medium"
        return "low"
    if prts_match and count >= 2:
        return "medium"
    return "low"


def _name_candidates_for_pack(
    pack: str,
    accumulator: CatalogAccumulator,
    prts_name_map: Mapping[str, list[str]],
) -> list[dict[str, object]]:
    script_counter = accumulator.script_names.get(pack)
    script_counter = script_counter if script_counter else Counter()
    script_total = sum(script_counter.values())
    candidates: list[dict[str, object]] = []
    seen: set[str] = set()

    ranked_script = sorted(
        script_counter.items(), key=lambda item: (-item[1], item[0])
    )
    for raw_name, count in ranked_script:
        name = normalize_entity_name(raw_name)
        if not name or name in seen or is_generic_npc_name(name):
            continue
        seen.add(name)
        prts_ids = prts_name_map.get(name, [])
        evidence = ["script_solo_focus"]
        if script_total:
            evidence.append(f"ratio={count / script_total:.2f}")
        evidence.extend(f"prts_name_match:{char_id}" for char_id in prts_ids)
        candidates.append(
            {
                "name": name,
                "count": count,
                "evidence": evidence,
                "confidence": _candidate_confidence(
                    count, script_total, script=True, prts_match=bool(prts_ids)
                ),
            }
        )

    for speaker in accumulator.observed_speakers(pack):
        raw_name = speaker.get("name")
        count = speaker.get("count")
        if not isinstance(raw_name, str) or not isinstance(count, int):
            continue
        name = normalize_entity_name(raw_name)
        if not name or name in seen or is_generic_npc_name(name):
            continue
        seen.add(name)
        prts_ids = prts_name_map.get(name, [])
        evidence = ["observed_speakers", *(
            f"prts_name_match:{char_id}" for char_id in prts_ids
        )]
        candidates.append(
            {
                "name": name,
                "count": count,
                "evidence": evidence,
                "confidence": _candidate_confidence(
                    count, 0, script=False, prts_match=bool(prts_ids)
                ),
            }
        )

    candidates.sort(
        key=lambda item: (
            0 if "script_solo_focus" in item["evidence"] else 1,
            -int(item["count"]),
            str(item["name"]),
        )
    )
    return candidates[:SPEAKER_LIMIT]


def build_name_candidates(
    catalog: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    accumulator: CatalogAccumulator,
    *,
    source_label: str = DEFAULT_OUT.as_posix(),
) -> dict[str, object]:
    """输出未映射包的人工复核候选名；本函数只读统计、不写回 name。"""
    characters = catalog.get("characters")
    characters = characters if isinstance(characters, Mapping) else {}
    prts_name_map = _prts_names_by_name(prts_index)

    def row(pack: str, entry: Mapping[str, object]) -> dict[str, object]:
        return {
            "packId": pack,
            "currentName": entry.get("name"),
            "nameStatus": entry.get("nameStatus", name_status_of(entry)),
            "form": entry.get("form"),
            "frequency": entry.get("frequency"),
            "candidates": _name_candidates_for_pack(
                pack, accumulator, prts_name_map
            ),
        }

    non_npc: list[tuple[str, Mapping[str, object]]] = []
    npc_pending: list[tuple[str, Mapping[str, object]]] = []
    name_status_counts: Counter[str] = Counter()
    for pack, entry in characters.items():
        if not isinstance(entry, Mapping):
            continue
        name_status = entry.get("nameStatus", name_status_of(entry))
        name_status_counts[str(name_status)] += 1
        if is_non_character(entry):
            continue
        char_id = entry.get("charId")
        if isinstance(char_id, str) and char_id:
            continue
        if entry.get("form") == "npc":
            if name_status == NAME_STATUS_UNMAPPED:
                npc_pending.append((pack, entry))
        else:
            non_npc.append((pack, entry))

    non_npc.sort(
        key=lambda item: (-int(item[1].get("frequency") or 0), item[0])
    )
    npc_pending.sort(
        key=lambda item: (-int(item[1].get("frequency") or 0), item[0])
    )
    top_npcs = npc_pending[:20]

    non_npc_rows = [row(pack, entry) for pack, entry in non_npc]
    npc_rows = [row(pack, entry) for pack, entry in top_npcs]
    return {
        "schemaVersion": 1,
        "scope": "unmapped-name-candidates",
        "sourceCatalog": source_label,
        "catalogSchemaVersion": catalog.get("schemaVersion"),
        "selection": {
            "nonNpcUnmapped": "charId:null 且 form!=npc，全部列出",
            "highFrequencyNpcs": (
                "charId:null、form=npc 且 nameStatus=unmapped，按 frequency 取前 20"
            ),
            "namePolicy": "本轮只给候选，不强行写入 name",
            "strictRule": (
                "仅同屏 1 人或 focus 指向该槽/浮层位；候选需 ≥2 次且众数 ≥70% 才会自动命名"
            ),
        },
        "counts": {
            "nonNpcUnmapped": len(non_npc_rows),
            "highFrequencyNpcs": len(npc_rows),
            "nameStatus": {
                status: name_status_counts.get(status, 0)
                for status in NAME_STATUSES
            },
        },
        "nonNpcUnmapped": non_npc_rows,
        "highFrequencyNpcs": npc_rows,
    }


def write_name_candidates(
    *,
    catalog: Mapping[str, object],
    prts_index: Mapping[str, object] | None,
    accumulator: CatalogAccumulator,
    out: str | Path,
    source_label: str = DEFAULT_OUT.as_posix(),
) -> tuple[dict[str, object], int]:
    payload = build_name_candidates(
        catalog,
        prts_index,
        accumulator,
        source_label=source_label,
    )
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2)
    data = (text + "\n").encode("utf-8")
    if len(data) > MAX_BYTES:
        raise ValueError(f"unmapped_names_candidates 过大：{len(data)} 字节")
    out_path = Path(out)
    ensure_dir(out_path.parent)
    out_path.write_bytes(data)
    return payload, len(data)


_COMPARE_FONT_CANDIDATES = (
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/System/Library/Fonts/PingFang.ttc",
)


def _load_compare_font(size: int):
    from PIL import ImageFont

    for path in _COMPARE_FONT_CANDIDATES:
        if os.path.isfile(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def _body_image_path(pack_dir: Path, body: Mapping[str, object]) -> Path | None:
    name = body.get("name")
    if not isinstance(name, str) or not name:
        return None
    if "$" in name:
        base, index = name.rsplit("$", 1)
        filename = f"T_{base}_{index}.png"
    else:
        filename = f"T_{name}.png"
    direct = pack_dir / filename
    if direct.is_file():
        return direct
    stem = name.split("$", 1)[0]
    for candidate in sorted(pack_dir.glob("T_*.png")):
        if "[alpha]" in candidate.name:
            continue
        if candidate.name.startswith(f"T_{stem}"):
            return candidate
    return None


def _alpha_image_path(pack_dir: Path, alpha_name: object) -> Path | None:
    if not isinstance(alpha_name, str) or not alpha_name:
        return None
    core = alpha_name[: -len("[alpha]")] if alpha_name.endswith("[alpha]") else alpha_name
    if "$" in core:
        base, index = core.rsplit("$", 1)
        filename = f"T_{base}_{index}[alpha].png"
    else:
        filename = f"T_{core}[alpha].png"
    direct = pack_dir / filename
    if direct.is_file():
        return direct
    stem = core.split("$", 1)[0]
    for candidate in sorted(pack_dir.glob("T_*[alpha].png")):
        if candidate.name.startswith(f"T_{stem}"):
            return candidate
    return None


def _half_body_crop(image, bbox: object):
    width, height = image.size
    if isinstance(bbox, (list, tuple)) and len(bbox) == 4:
        values = []
        for value in bbox:
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                values = []
                break
            values.append(float(value))
        if values:
            x0, y0, x1, y1 = values
            x0 = max(0, min(width, int(round(x0))))
            x1 = max(0, min(width, int(round(x1))))
            y0 = max(0, min(height, int(round(y0))))
            y1 = max(0, min(height, int(round(y1))))
            if x1 > x0 and y1 > y0:
                cut = y0 + max(1, int(round((y1 - y0) * 0.62)))
                return image.crop((x0, y0, x1, cut))
    return image.crop((0, 0, width, max(1, int(round(height * 0.62)))))


def _top_chapter(
    pack: str,
    chapter_counts: Mapping[str, object],
    fallback: object,
) -> str:
    counter = chapter_counts.get(pack)
    if isinstance(counter, Counter) and counter:
        return sorted(counter.items(), key=lambda item: (-item[1], item[0]))[0][0]
    if isinstance(fallback, list) and fallback:
        first = fallback[0]
        if isinstance(first, str):
            return first
    return "(no chapter)"


def build_amiya_compare(
    catalog: Mapping[str, object],
    assets_root: str | Path,
    out: str | Path,
    *,
    layouts: Mapping[str, object] | None = None,
    chapter_counts: Mapping[str, object] | None = None,
) -> dict[str, object]:
    """把阿米娅实体的全部包拼成对比图（最多 10 格），供视觉 Agent 标状态。"""
    from PIL import Image, ImageDraw

    characters = catalog.get("characters")
    characters = characters if isinstance(characters, Mapping) else {}
    packs = [
        pack
        for pack, entry in characters.items()
        if isinstance(entry, Mapping)
        and (
            entry.get("entityId") == AMIYA_ENTITY_ID
            or entry.get("canonicalName") == AMIYA_CANONICAL_NAME
        )
    ]
    if not packs:
        raise ValueError("目录中没有阿米娅实体包")
    packs.sort(
        key=lambda pack: (
            -int(characters[pack].get("frequency") or 0),
            pack,
        )
    )
    total = len(packs)
    selected = packs[:ENTITY_COMPARE_MAX_CELLS]

    root = Path(assets_root)
    if chapter_counts is None:
        accumulator, _source = scan_stories(root / STORIES_REL)
        chapter_counts = accumulator.chapter_counts
    if layouts is None:
        layout_path = repo_root() / Path("data") / "generated" / "portrait_layouts.json"
        if layout_path.is_file():
            payload = json.loads(layout_path.read_bytes().decode("utf-8"))
            portraits = payload.get("portraits") if isinstance(payload, Mapping) else None
            layouts = portraits if isinstance(portraits, Mapping) else {}
        else:
            layouts = {}

    cell_w = 300
    image_h = 380
    label_h = 132
    cell_h = image_h + label_h
    margin = 16
    header_h = 68
    columns = min(5, max(1, math.ceil(math.sqrt(len(selected)))))
    rows = math.ceil(len(selected) / columns)
    canvas_w = margin * 2 + columns * cell_w
    canvas_h = header_h + margin + rows * cell_h + margin
    canvas = Image.new("RGBA", (canvas_w, canvas_h), (22, 24, 30, 255))
    draw = ImageDraw.Draw(canvas)
    title_font = _load_compare_font(20)
    pack_font = _load_compare_font(15)
    small_font = _load_compare_font(12)
    omitted = total - len(selected)
    title = (
        "Amiya compare  ·  entityId=char_002_amiya OR "
        f"canonicalName={AMIYA_CANONICAL_NAME}  ·  {total} packs"
    )
    if omitted:
        title += f"  ·  showing top {len(selected)}"
    draw.text((margin, 16), title, fill=(235, 238, 245, 255), font=title_font)

    pack_root = root / CHARACTERS_REL

    for index, pack in enumerate(selected):
        row = index // columns
        column = index % columns
        x = margin + column * cell_w
        y = header_h + margin + row * cell_h
        draw.rounded_rectangle(
            (x + 3, y + 3, x + cell_w - 3, y + cell_h - 3),
            radius=12,
            fill=(38, 41, 50, 255),
            outline=(70, 76, 90, 255),
        )
        entry = characters[pack]
        role = str(entry.get("packRole") or "")
        state_label = entry.get("stateLabel")
        state = state_label if isinstance(state_label, str) and state_label else "—"
        chapter = _top_chapter(pack, chapter_counts, entry.get("chapters"))
        draw.text(
            (x + 14, y + 10),
            pack,
            fill=(230, 234, 242, 255),
            font=pack_font,
        )
        chapter_text = chapter if len(chapter) <= 38 else "…" + chapter[-37:]
        draw.text(
            (x + 14, y + 33),
            chapter_text,
            fill=(170, 178, 194, 255),
            font=small_font,
        )
        draw.text(
            (x + 14, y + 51),
            f"{role} / {state}",
            fill=(150, 205, 235, 255),
            font=small_font,
        )

        image_area = (x + 8, y + label_h, x + cell_w - 8, y + cell_h - 8)
        draw.rectangle(image_area, fill=(52, 56, 66, 255))
        tile = 16
        for ty in range(image_area[1], image_area[3], tile):
            for tx in range(image_area[0], image_area[2], tile):
                if ((tx - image_area[0]) // tile + (ty - image_area[1]) // tile) % 2 == 0:
                    draw.rectangle(
                        (tx, ty, min(tx + tile, image_area[2]), min(ty + tile, image_area[3])),
                        fill=(60, 64, 76, 255),
                    )

        layout_entry = layouts.get(pack)
        body = None
        if isinstance(layout_entry, Mapping):
            sprites = layout_entry.get("sprites")
            if isinstance(sprites, list):
                body = next(
                    (
                        sprite
                        for sprite in sprites
                        if isinstance(sprite, Mapping) and sprite.get("isBody") is True
                    ),
                    None,
                )
        body_path = None
        if isinstance(body, Mapping):
            body_path = _body_image_path(pack_root / pack, body)
        if body_path is not None:
            try:
                with Image.open(body_path) as source:
                    sprite_image = source.convert("RGBA")
                alpha_path = _alpha_image_path(
                    pack_root / pack, body.get("alpha") if isinstance(body, Mapping) else None
                )
                if alpha_path is not None:
                    with Image.open(alpha_path) as mask_source:
                        mask = mask_source.convert("L")
                    if mask.size != sprite_image.size:
                        mask = mask.resize(
                            sprite_image.size, Image.Resampling.LANCZOS
                        )
                    sprite_image.putalpha(mask)
                sprite_image = _half_body_crop(sprite_image, body.get("bbox"))
                max_w = image_area[2] - image_area[0] - 12
                max_h = image_area[3] - image_area[1] - 12
                sprite_image.thumbnail((max_w, max_h), Image.Resampling.LANCZOS)
                paste_x = image_area[0] + (image_area[2] - image_area[0] - sprite_image.width) // 2
                paste_y = image_area[3] - 6 - sprite_image.height
                canvas.alpha_composite(sprite_image, (paste_x, paste_y))
            except OSError:
                body_path = None
        if body_path is None:
            draw.text(
                (image_area[0] + 18, image_area[1] + 18),
                "no local body image",
                fill=(200, 120, 120, 255),
                font=small_font,
            )

    out_path = Path(out)
    ensure_dir(out_path.parent)
    canvas.convert("RGB").save(out_path, format="PNG", optimize=True)
    return {
        "path": str(out_path),
        "width": canvas_w,
        "height": canvas_h,
        "cells": len(selected),
        "totalPacks": total,
        "omitted": omitted,
    }


def _default_assets_root() -> Path:
    return repo_root() / DEFAULT_ASSETS_ROOT


def _default_out() -> Path:
    return repo_root() / DEFAULT_OUT


def _default_alter_out() -> Path:
    return repo_root() / DEFAULT_ALTER_OUT


def _default_unmapped_report() -> Path:
    return repo_root() / DEFAULT_UNMAPPED_REPORT


def _default_name_candidates() -> Path:
    return repo_root() / DEFAULT_NAME_CANDIDATES


def _default_prts_cache() -> Path:
    return repo_root() / PRTS_CACHE_REL


def _default_entity_overrides() -> Path:
    return repo_root() / DEFAULT_ENTITY_OVERRIDES


def _default_name_overrides() -> Path:
    return repo_root() / DEFAULT_NAME_OVERRIDES


def _default_portrait_layouts() -> Path:
    return repo_root() / DEFAULT_PORTRAIT_LAYOUTS


def _default_amiya_compare() -> Path:
    return repo_root() / DEFAULT_AMIYA_COMPARE


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="角色目录全表 + 异格分组 + 实体归并")
    parser.add_argument("--assets-root", default=str(_default_assets_root()))
    parser.add_argument("--out", default=str(_default_out()))
    parser.add_argument("--alter-out", default=str(_default_alter_out()))
    parser.add_argument("--prts-cache", default=str(_default_prts_cache()))
    parser.add_argument(
        "--entity-overrides", default=str(_default_entity_overrides())
    )
    parser.add_argument(
        "--name-overrides", default=str(_default_name_overrides())
    )
    parser.add_argument(
        "--portrait-layouts", default=str(_default_portrait_layouts())
    )
    parser.add_argument(
        "--amiya-compare", default=str(_default_amiya_compare())
    )
    parser.add_argument(
        "--skip-amiya-compare",
        action="store_true",
        help="不生成阿米娅实体对比图",
    )
    parser.add_argument(
        "--unmapped-report", default=str(_default_unmapped_report())
    )
    parser.add_argument(
        "--name-candidates", default=str(_default_name_candidates())
    )
    parser.add_argument(
        "--audit-only",
        action="store_true",
        help="只读 --audit-catalog 生成清查报告，不重建目录",
    )
    parser.add_argument(
        "--audit-catalog",
        default=str(_default_out()),
        help="--audit-only 时读取的目录基线",
    )
    parser.add_argument(
        "--skip-prts",
        action="store_true",
        help="不读取 PRTS 缓存（charId/isAlter 全部写 null）",
    )
    args = parser.parse_args(list(argv) if argv is not None else None)

    prts_index: Mapping[str, object] | None = None
    if not args.skip_prts:
        try:
            prts_index = load_prts_index(args.prts_cache)
        except FileNotFoundError as error:
            parser.error(
                f"{error}；先运行 scripts/python/fetch_prts_character_meta.py，"
                "或显式加 --skip-prts"
            )

    if args.audit_only:
        audit_path = Path(args.audit_catalog)
        if not audit_path.is_file():
            parser.error(f"清查基线不存在：{audit_path}")
        baseline = json.loads(audit_path.read_bytes().decode("utf-8"))
        if not isinstance(baseline, Mapping):
            parser.error(f"清查基线不是 JSON 对象：{audit_path}")
        try:
            source_label = audit_path.resolve().relative_to(repo_root()).as_posix()
        except ValueError:
            source_label = audit_path.name
        report, report_size = write_unmapped_report(
            catalog=baseline,
            prts_index=prts_index,
            out=args.unmapped_report,
            source_label=source_label,
        )
        report_counts = report["counts"]
        assert isinstance(report_counts, Mapping)
        print(
            f"unmapped_report: {args.unmapped_report} ({report_size} B) "
            f"unmappedNonNpc={report_counts['unmappedNonNpc']} "
            f"nameNull={report_counts['nameNull']} "
            f"suspectedWrongNames={report_counts['suspectedWrongNames']}"
        )
        return 0

    ensure_entity_overrides_template(args.entity_overrides)
    assets_root = Path(args.assets_root)
    name_overrides = _load_name_overrides(args.name_overrides)
    online_layouts = _load_online_only_layouts(args.portrait_layouts)
    accumulator, stories_source = scan_stories(assets_root / STORIES_REL)
    catalog, size = write_catalog(
        assets_root=assets_root,
        out=args.out,
        prts_index=prts_index,
        entity_overrides=_load_entity_overrides(args.entity_overrides),
        stories=(accumulator, stories_source),
        name_overrides=name_overrides,
        online_layouts=online_layouts,
    )
    payload, alter_size = write_alter_groups(
        catalog=catalog,
        prts_index=prts_index,
        out=args.alter_out,
    )
    report, report_size = write_unmapped_report(
        catalog=catalog,
        prts_index=prts_index,
        out=args.unmapped_report,
    )
    candidates, candidates_size = write_name_candidates(
        catalog=catalog,
        prts_index=prts_index,
        accumulator=accumulator,
        out=args.name_candidates,
    )
    source = catalog["sourceVersion"]
    assert isinstance(source, Mapping)
    counts = source["counts"]
    assert isinstance(counts, Mapping)
    alter_counts = payload["sourceVersion"]["counts"]
    assert isinstance(alter_counts, Mapping)
    report_counts = report["counts"]
    assert isinstance(report_counts, Mapping)
    candidate_counts = candidates["counts"]
    assert isinstance(candidate_counts, Mapping)
    print(f"character_catalog: {args.out} ({size} B)")
    print(f"name_overrides: {args.name_overrides} ({len(name_overrides)} packs)")
    print(f"alter_groups: {args.alter_out} ({alter_size} B)")
    print(f"unmapped_report: {args.unmapped_report} ({report_size} B)")
    print(
        f"name_candidates: {args.name_candidates} ({candidates_size} B) "
        f"nonNpcUnmapped={candidate_counts['nonNpcUnmapped']} "
        f"highFrequencyNpcs={candidate_counts['highFrequencyNpcs']}"
    )
    print(
        "packs: "
        f"{counts['packs']} characters: {counts['characters']} "
        f"named: {counts['named']} idOnly: {counts['idOnly']} "
        f"npc: {counts['npc']} missing: {counts['missing']}"
    )
    print(
        "prts: "
        f"mapped={counts['mapped']} unmapped={counts['unmapped']} "
        f"ambiguous={counts['ambiguous']} alters={counts['alters']} "
        f"sortIndexed={counts['sortIndexed']} "
        f"nameSources={counts['nameSources']} "
        f"spCharGroups={alter_counts['spCharGroups']} "
        f"patchGroups={alter_counts['patchGroups']} "
        f"unmatchedPacks={alter_counts['unmatchedPacks']}"
    )
    stats = counts["entityStats"]
    assert isinstance(stats, Mapping)
    print(
        "entities: "
        f"total={stats['total']} crossFamily={stats['crossFamily']} "
        f"generic={stats['generic']} maxPacks={stats['maxPacks']} "
        f"maxEntityId={stats['maxEntityId']}"
    )
    if not args.skip_amiya_compare:
        try:
            compare = build_amiya_compare(
                catalog, args.assets_root, args.amiya_compare
            )
        except (OSError, ValueError, ImportError) as error:
            print(f"amiya_compare: skipped ({error})")
        else:
            print(
                f"amiya_compare: {compare['path']} "
                f"({compare['width']}x{compare['height']}, "
                f"cells={compare['cells']}/{compare['totalPacks']})"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
