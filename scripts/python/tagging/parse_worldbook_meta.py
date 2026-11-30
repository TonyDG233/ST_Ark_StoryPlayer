#!/usr/bin/env python3
"""零正文泄露的多版本世界书元数据解析器与跨版本 Diff 报告生成器。

隐私与安全铁律：
1. 读取世界书 JSON 时在解码层即刻丢弃 `content` 字段，绝不缓存、不打印、不落盘；
2. 仅保留元数据（`uid`、`comment`、`disable`、版本号）及由此派生的结构化形态标签；
3. 输出产物默认写入 `reference/tagging_tasks/reports/`（永不入库）。
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[3]
DEFAULT_WORLDBOOK_DIR = ROOT_DIR / "reference" / "worldbooks"
DEFAULT_REPORT_DIR = ROOT_DIR / "reference" / "tagging_tasks" / "reports"

DEFAULT_VERSION_SPECS: tuple[tuple[str, str], ...] = (
    ("v0.1", "明日方舟！.json"),
    ("v0.2", "明日方舟v0.2.json"),
    ("v0.3", "明日方舟v0.3.json"),
    ("v0.4", "明日方舟v0.4.json"),
    ("v0.5", "明日方舟v0.5.json"),
)

CHARACTER_PREFIXES: tuple[str, ...] = (
    "[角色]",
    "[联动角色]",
    "[变格角色]",
    "[支援机械]",
)
CHARACTER_PREFIX_SET = frozenset(CHARACTER_PREFIXES)

CONTROLLED_FORM_TAGS: tuple[str, ...] = (
    "常规",
    "异格",
    "升变",
    "幼年",
    "早年",
    "巴别塔",
    "898年",
    "换装",
    "战损",
    "变格",
    "异态",
)
CONTROLLED_FORM_TAG_SET = frozenset(CONTROLLED_FORM_TAGS)

PREFIX_RE = re.compile(r"^(\[[^\]]+\]|【[^】]+】)\s*[:：]?\s*(.*)$")
OUTER_PAREN_RE = re.compile(r"^([^()（）]+?)\s*[（(](.+)[）)]$")
MUTEX_CLAUSE_RE = re.compile(r"(?:^|[,，]\s*)与(.+?)(?:选一开|仅开其一)$")
USAGE_NOTE_RE = re.compile(r"(?:请关闭|非游玩|选一开|仅开其一|建议关闭)")
ALT_BASE_RE = re.compile(r"^本格为(.+)$")

# 受控形态词映射：将世界书括号内的形态描述归一至受控 formTag
EXACT_HINT_TO_FORM_TAG: dict[str, str] = {
    "本格": "常规",
    "简略本格": "常规",
    "详细本格": "常规",
    "男": "常规",
    "女": "常规",
    "日落即逝": "常规",
    "彩六": "常规",
    "异格": "异格",
    "二异": "异格",
    "医疗": "升变",
    "近卫": "升变",
    "幼年": "幼年",
    "幼龙": "幼年",
    "幼狼": "幼年",
    "少女": "幼年",
    "早年": "早年",
    "大学": "早年",
    "前文明": "早年",
    "巴别塔": "巴别塔",
    "898年": "898年",
    "战损": "战损",
    # 明确时装/特别装束/平行活动形态
    "炉芯终曲": "换装",
    "又一年秋季": "换装",
    "寻翼之歌": "换装",
    "雪覆伦城": "换装",
    "无序的谦卑": "换装",
    "超新星": "换装",
    "无畏": "换装",
    "远路": "换装",
    "雪原": "换装",
    # 剧情阶段 / 特殊身份 / 泰拉化种族异态
    "斗士": "异态",
    "黑蛇": "异态",
    "新整合运动": "异态",
    "内战": "异态",
    "领袖": "异态",
    "执政官": "异态",
    "皇帝": "异态",
    "佛祖": "异态",
    "朔壳": "异态",
    "成年": "异态",
    "佩洛": "异态",
    "萨卡兹": "异态",
    "鲁珀": "异态",
    "菲林": "异态",
    "卡特斯": "异态",
}

# 跨名/异格世界书角色归并至同一家族名（仅用于多形态角色家族汇总展示）
FAMILY_CANONICAL_ALIAS: dict[str, str] = {
    # 异格名 -> 本体家族名
    "浊心斯卡蒂": "斯卡蒂",
    "假日威龙陈": "陈",
    "赤刃明霄陈": "陈",
    "陈晖洁": "陈",
    "耀骑士临光": "临光",
    "予愿安洁莉娜": "安洁莉娜",
    "纯烬艾雅法拉": "艾雅法拉",
    "维娜·维多利亚": "推进之王",
    "维娜": "推进之王",
    "焰影苇草": "苇草",
    "拉芙希妮·都柏林": "苇草",
    "寒芒克洛丝": "克洛丝",
    "撷英调香师": "调香师",
    "归溟幽灵鲨": "幽灵鲨",
    "濯尘芙蓉": "芙蓉",
    "百炼嘉维尔": "嘉维尔",
    "承曦格雷伊": "格雷伊",
    "缄默德克萨斯": "德克萨斯",
    "切利尼娜·德克萨斯": "德克萨斯",
    "淬羽赫默": "赫默",
    "圣约送葬人": "送葬人",
    "费德里科·吉亚洛": "送葬人",
    "琳琅诗怀雅": "诗怀雅",
    "碧翠克斯·施怀雅": "诗怀雅",
    "涤火杰西卡": "杰西卡",
    "维什戴尔": "W",
    "历阵锐枪芬": "芬",
    "荒芜拉普兰德": "拉普兰德",
    "拉普兰德·萨卢佐": "拉普兰德",
    "引星棘刺": "棘刺",
    "烛煌": "煌",
    "新约能天使": "能天使",
    "蕾缪乐": "能天使",
    "酒神": "傀影",
    "司霆惊蛰": "惊蛰",
    "斩业星熊": "星熊",
    "凛御银灰": "银灰",
    "圣聆初雪": "初雪",
    "溯光星源": "星源",
    "焰狐龙梓兰": "梓兰",
    "雷狼龙S空爆": "空爆",
    "怒潮凛冬": "凛冬",
    "炎狱炎熔": "炎熔",
    "麒麟R夜刀": "夜刀",
    "火龙S黑角": "黑角",
    # 凯尔希多形态
    "凯尔希·思衡托": "凯尔希",
    "Ama-10": "凯尔希",
    "预见末日的贤人": "凯尔希",
    # 其余本名/幼年/身份跨名多形态
    "爱布拉娜": "死芒",
    "爱布拉娜·都柏林": "死芒",
    "博卓卡斯替": "爱国者",
    "魔王": "特蕾西娅",
    "塔露拉·雅特利亚斯": "塔露拉",
    "夏洛特": "暴行",
    "奎隆·摩诃萨埵权化": "奎隆",
    "娜斯提·鲁诺瑞伊": "娜斯提",
    "孽茨雷": "食腐者之王",
    "艾利奥特·格罗夫": "异客",
    "林雨霞": "林",
    "海蒂·汤姆森": "海蒂",
    "玛恩纳·临光": "玛恩纳",
    "薇薇安娜·冯·霍赫贝格": "薇薇安娜",
    "费奥多尔": "冻河",
    "阿勒黛·坎伯兰": "阿勒黛",
    "阿尔图罗·吉亚洛": "塑心",
    "朔": "重岳",
}

SPECIAL_CORE_NAME_FORM: dict[str, tuple[str, str]] = {
    "预见末日的贤人": ("异态", "预见末日的贤人"),
    "魔王": ("异态", "魔王"),
}


@dataclass(frozen=True)
class RawMetaEntry:
    """严格剥离正文后的世界书条目元数据（绝不含 content）。"""

    version: str
    uid: int
    comment: str
    disable: bool


@dataclass(frozen=True)
class ParsedCharacterMeta:
    """解析清洗后的角色类世界书条目元数据。"""

    version: str
    uid: int
    prefix: str
    rawComment: str
    coreName: str
    rawFormHint: str | None
    formTag: str
    formDetail: str | None
    familyName: str
    mutexTargets: tuple[str, ...]
    baseCharacterHint: str | None
    isEndfield: bool
    defaultDisabled: bool


def _strip_content_object_hook(obj: dict[str, Any]) -> dict[str, Any]:
    """JSON 解码钩子：凡出现 content 键在反序列化瞬间立刻删除，确保永不进入内存对象图。"""
    if "content" in obj:
        obj.pop("content", None)
    return obj


def load_worldbook_metadata(path: Path, version: str) -> list[RawMetaEntry]:
    """从单个世界书 JSON 读取条目元数据；解码瞬间剥离 content 且只保留 uid/comment/disable。"""
    with path.open("r", encoding="utf-8") as fh:
        raw = json.load(fh, object_hook=_strip_content_object_hook)

    entries_obj = raw.get("entries", {}) if isinstance(raw, dict) else {}
    if isinstance(entries_obj, dict):
        items = list(entries_obj.values())
    elif isinstance(entries_obj, list):
        items = entries_obj
    else:
        items = []

    result: list[RawMetaEntry] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        # 防御性双保险：绝不允许 content 键残留
        item.pop("content", None)
        uid_val = item.get("uid")
        if uid_val is None:
            continue
        try:
            uid_int = int(uid_val)
        except (TypeError, ValueError):
            continue
        comment_str = str(item.get("comment") or "").strip()
        disable_bool = bool(item.get("disable", False))
        result.append(
            RawMetaEntry(
                version=version,
                uid=uid_int,
                comment=comment_str,
                disable=disable_bool,
            )
        )
    result.sort(key=lambda e: e.uid)
    return result


def classify_prefix(comment: str) -> tuple[str, str]:
    """提取条目前缀（如 `[角色]`）与正文名部分；无方括号前缀返回 `<NO_PREFIX>`。"""
    stripped = comment.strip()
    match = PREFIX_RE.match(stripped)
    if not match:
        return "<NO_PREFIX>", stripped
    prefix = match.group(1)
    # 兼容中文全角方括号
    if prefix.startswith("【") and prefix.endswith("】"):
        prefix = f"[{prefix[1:-1]}]"
    return prefix, match.group(2).strip()


def is_character_entry(comment: str) -> bool:
    """判定该条目是否属于角色类条目。"""
    prefix, _ = classify_prefix(comment)
    return prefix in CHARACTER_PREFIX_SET


def parse_character_comment(entry: RawMetaEntry) -> ParsedCharacterMeta:
    """清洗角色注释：剥离互斥开关与游玩提示，提取核心角色名与受控 formTag。"""
    prefix, body = classify_prefix(entry.comment)
    match = OUTER_PAREN_RE.match(body)
    if match:
        core_name = match.group(1).strip()
        inner = match.group(2).strip()
    else:
        core_name = body.strip()
        inner = ""

    mutex_targets: list[str] = []
    kept_hints: list[str] = []
    base_char_hint: str | None = None
    is_endfield = False

    if inner:
        # 优先按中英文逗号切分各子句
        clauses = [c.strip() for c in re.split(r"[,，]", inner) if c.strip()]
        for clause in clauses:
            if clause == "同终末地条目":
                is_endfield = True
                continue
            alt_match = ALT_BASE_RE.match(clause)
            if alt_match:
                base_char_hint = alt_match.group(1).strip()
                continue
            mutex_match = MUTEX_CLAUSE_RE.search(clause)
            if mutex_match:
                raw_targets = mutex_match.group(1).strip()
                for tok in re.split(r"[、/]", raw_targets):
                    tok_clean = tok.strip()
                    if tok_clean:
                        mutex_targets.append(tok_clean)
                continue
            if USAGE_NOTE_RE.search(clause):
                continue
            kept_hints.append(clause)

    raw_form_hint = "·".join(kept_hints) if kept_hints else None

    # 判定受控 formTag 与细分 formDetail
    if prefix == "[变格角色]":
        form_tag = "变格"
        form_detail: str | None = "变格"
    elif core_name in SPECIAL_CORE_NAME_FORM and raw_form_hint is None:
        form_tag, form_detail = SPECIAL_CORE_NAME_FORM[core_name]
    elif raw_form_hint is None:
        form_tag = "常规"
        form_detail = None
    elif raw_form_hint in EXACT_HINT_TO_FORM_TAG:
        form_tag = EXACT_HINT_TO_FORM_TAG[raw_form_hint]
        form_detail = None if raw_form_hint == "本格" else raw_form_hint
    else:
        # 兜底规则：识别包含关键时期/状态词的未登录括号备注
        if "战损" in raw_form_hint:
            form_tag = "战损"
        elif "巴别塔" in raw_form_hint:
            form_tag = "巴别塔"
        elif "898" in raw_form_hint:
            form_tag = "898年"
        elif any(k in raw_form_hint for k in ("幼年", "幼龙", "幼狼", "少女", "少年")):
            form_tag = "幼年"
        elif "早年" in raw_form_hint:
            form_tag = "早年"
        elif "异格" in raw_form_hint:
            form_tag = "异格"
        elif "肉鸽" in raw_form_hint:
            form_tag = "常规"
        else:
            form_tag = "异态"
        form_detail = raw_form_hint

    # 计算多形态家族名（用于把同一角色的本体/异格/幼年/变格聚拢）
    # 特例消歧：彩六联动 Frost 与泰拉乐队 Frost（日落即逝）为不同角色，避免误归同家族
    if core_name == "Frost":
        if raw_form_hint == "日落即逝":
            family_name = "Frost（日落即逝）"
        else:
            family_name = "Frost（彩六）"
    elif base_char_hint:
        family_name = FAMILY_CANONICAL_ALIAS.get(base_char_hint, base_char_hint)
    else:
        family_name = FAMILY_CANONICAL_ALIAS.get(core_name, core_name)

    return ParsedCharacterMeta(
        version=entry.version,
        uid=entry.uid,
        prefix=prefix,
        rawComment=entry.comment,
        coreName=core_name,
        rawFormHint=raw_form_hint,
        formTag=form_tag,
        formDetail=form_detail,
        familyName=family_name,
        mutexTargets=tuple(mutex_targets),
        baseCharacterHint=base_char_hint,
        isEndfield=is_endfield,
        defaultDisabled=entry.disable,
    )


def _classify_comment_change(old: ParsedCharacterMeta, new: ParsedCharacterMeta) -> str:
    """区分同 UID 注释变动的性质。"""
    if old.prefix != new.prefix and old.coreName == new.coreName and old.rawFormHint == new.rawFormHint:
        return "prefix_migration"
    if old.prefix != new.prefix:
        return "prefix_and_name_change"
    if old.coreName != new.coreName:
        return "core_name_rename"
    if old.rawFormHint != new.rawFormHint:
        return "form_hint_change"
    return "mutex_note_only"


def analyze_worldbooks(
    version_files: list[tuple[str, Path]],
) -> dict[str, Any]:
    """扫描全版本世界书元数据，产出完整跨版本 Diff 与多形态角色家族汇总。"""
    versions = [ver for ver, _ in version_files]
    version_stats: list[dict[str, Any]] = []
    non_char_prefix_matrix: dict[str, dict[str, int]] = defaultdict(dict)

    all_raw_by_ver: dict[str, dict[int, RawMetaEntry]] = {}
    char_by_ver: dict[str, dict[int, ParsedCharacterMeta]] = {}

    for ver, path in version_files:
        raw_entries = load_worldbook_metadata(path, ver)
        all_raw_by_ver[ver] = {e.uid: e for e in raw_entries}
        char_map: dict[int, ParsedCharacterMeta] = {}
        char_prefix_counts: Counter[str] = Counter()
        non_char_prefix_counts: Counter[str] = Counter()

        for entry in raw_entries:
            prefix, _ = classify_prefix(entry.comment)
            if prefix in CHARACTER_PREFIX_SET:
                parsed = parse_character_comment(entry)
                char_map[entry.uid] = parsed
                char_prefix_counts[prefix] += 1
            else:
                non_char_prefix_counts[prefix] += 1

        char_by_ver[ver] = char_map
        for npref, cnt in non_char_prefix_counts.items():
            non_char_prefix_matrix[npref][ver] = cnt

        version_stats.append(
            {
                "version": ver,
                "sourceFile": path.name,
                "totalEntries": len(raw_entries),
                "characterEntries": len(char_map),
                "nonCharacterEntries": len(raw_entries) - len(char_map),
                "characterByPrefix": {p: char_prefix_counts.get(p, 0) for p in CHARACTER_PREFIXES},
            }
        )

    # 跨相邻版本 Diff
    transitions: list[dict[str, Any]] = []
    for ver_a, ver_b in zip(versions, versions[1:]):
        chars_a = char_by_ver[ver_a]
        chars_b = char_by_ver[ver_b]
        raw_a = all_raw_by_ver[ver_a]
        raw_b = all_raw_by_ver[ver_b]

        added_uids = sorted(set(chars_b) - set(chars_a))
        removed_uids = sorted(set(chars_a) - set(chars_b))
        common_uids = sorted(set(chars_a) & set(chars_b))

        # 识别已有角色的家族集合（用于区分「新增形态」vs「全新角色」）
        existing_families_a = {c.familyName for c in chars_a.values()}

        added_new_forms: list[dict[str, Any]] = []
        added_new_characters: list[dict[str, Any]] = []
        uid_repurposed_from_non_char: list[dict[str, Any]] = []

        for uid in added_uids:
            cb = chars_b[uid]
            rec = {
                "uid": uid,
                "prefix": cb.prefix,
                "comment": cb.rawComment,
                "coreName": cb.coreName,
                "familyName": cb.familyName,
                "formTag": cb.formTag,
                "formDetail": cb.formDetail,
                "defaultDisabled": cb.defaultDisabled,
            }
            if uid in raw_a:
                uid_repurposed_from_non_char.append(
                    {
                        "uid": uid,
                        "previousComment": raw_a[uid].comment,
                        "newComment": cb.rawComment,
                        "familyName": cb.familyName,
                    }
                )
            if cb.familyName in existing_families_a or bool(cb.mutexTargets) or cb.baseCharacterHint:
                added_new_forms.append(rec)
            else:
                added_new_characters.append(rec)

        removed_chars: list[dict[str, Any]] = []
        for uid in removed_uids:
            ca = chars_a[uid]
            removed_chars.append(
                {
                    "uid": uid,
                    "prefix": ca.prefix,
                    "comment": ca.rawComment,
                    "coreName": ca.coreName,
                    "familyName": ca.familyName,
                    "stillExistsAsNonChar": uid in raw_b,
                    "newNonCharComment": raw_b[uid].comment if uid in raw_b else None,
                }
            )

        # 检查是否存在「同语义角色改换 UID」（删除 + 新增同名同形态）
        uid_changes: list[dict[str, Any]] = []
        removed_by_sig = {(c["coreName"], c["familyName"]): c for c in removed_chars}
        for rec in added_new_forms + added_new_characters:
            sig = (rec["coreName"], rec["familyName"])
            if sig in removed_by_sig:
                uid_changes.append(
                    {
                        "coreName": rec["coreName"],
                        "familyName": rec["familyName"],
                        "oldUid": removed_by_sig[sig]["uid"],
                        "newUid": rec["uid"],
                        "oldComment": removed_by_sig[sig]["comment"],
                        "newComment": rec["comment"],
                    }
                )

        comment_renames: list[dict[str, Any]] = []
        for uid in common_uids:
            ca, cb = chars_a[uid], chars_b[uid]
            if ca.rawComment != cb.rawComment:
                comment_renames.append(
                    {
                        "uid": uid,
                        "changeType": _classify_comment_change(ca, cb),
                        "oldComment": ca.rawComment,
                        "newComment": cb.rawComment,
                        "familyName": cb.familyName,
                    }
                )

        removed_non_char_uids = sorted((set(raw_a) - set(raw_b)) - set(removed_uids))
        removed_non_chars = [
            {"uid": uid, "comment": raw_a[uid].comment} for uid in removed_non_char_uids
        ]

        transitions.append(
            {
                "from": ver_a,
                "to": ver_b,
                "charCountFrom": len(chars_a),
                "charCountTo": len(chars_b),
                "delta": len(chars_b) - len(chars_a),
                "commentRenames": comment_renames,
                "uidChanges": uid_changes,
                "uidRepurposedFromNonChar": uid_repurposed_from_non_char,
                "addedNewForms": added_new_forms,
                "addedNewCharacters": added_new_characters,
                "removedCharacters": removed_chars,
                "removedNonCharacters": removed_non_chars,
            }
        )

    # 汇总全版本所有唯一角色 UID 谱系
    lineage_by_uid: dict[int, dict[str, Any]] = {}
    for ver in versions:
        for uid, parsed in sorted(char_by_ver[ver].items()):
            rec = lineage_by_uid.get(uid)
            if rec is None:
                rec = {
                    "uid": uid,
                    "versions": [],
                    "uidsByVersion": {},
                    "commentsByVersion": {},
                    "comments": [],
                    "latest": None,
                }
                lineage_by_uid[uid] = rec
            rec["versions"].append(ver)
            rec["uidsByVersion"][ver] = [uid]
            rec["commentsByVersion"][ver] = parsed.rawComment
            if parsed.rawComment not in rec["comments"]:
                rec["comments"].append(parsed.rawComment)
            rec["latest"] = asdict(parsed)

    # 汇总「存在多形态世界书条目的角色精简清单」
    families: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for uid in sorted(lineage_by_uid):
        rec = lineage_by_uid[uid]
        fam = rec["latest"]["familyName"]
        families[fam].append(rec)

    multi_form_families: list[dict[str, Any]] = []
    for fam in sorted(families):
        members = families[fam]
        # 多形态定义：同家族有 >= 2 条世界书角色条目，或含显式互斥/变格声明
        if len(members) >= 2:
            sorted_members = sorted(
                members,
                key=lambda m: (
                    0 if m["latest"]["formTag"] == "常规" else 1,
                    m["latest"]["formTag"],
                    m["uid"],
                ),
            )
            multi_form_families.append(
                {
                    "familyName": fam,
                    "formCount": len(sorted_members),
                    "forms": [
                        {
                            "uid": m["uid"],
                            "prefix": m["latest"]["prefix"],
                            "coreName": m["latest"]["coreName"],
                            "formTag": m["latest"]["formTag"],
                            "formDetail": m["latest"]["formDetail"],
                            "versions": m["versions"],
                            "uidsByVersion": m["uidsByVersion"],
                            "comments": m["comments"],
                            "latestComment": m["latest"]["rawComment"],
                            "defaultDisabled": m["latest"]["defaultDisabled"],
                        }
                        for m in sorted_members
                    ],
                }
            )

    return {
        "schemaVersion": 1,
        "versions": versions,
        "filterRules": {
            "includedCharacterPrefixes": list(CHARACTER_PREFIXES),
            "controlledFormTags": list(CONTROLLED_FORM_TAGS),
            "excludedNote": "仅纳入 [角色]、[联动角色]、[变格角色]、[支援机械] 四类前缀；[阿米娅的衣柜] 为服装设定辅助条目、[化物]/[生物] 为非具名物种/造物、[组织]/[设定]/[开局] 等为世界观条目，均统计于非角色条目明细中。",
        },
        "versionStats": version_stats,
        "nonCharacterPrefixCounts": {
            pref: {v: non_char_prefix_matrix[pref].get(v, 0) for v in versions}
            for pref in sorted(non_char_prefix_matrix)
        },
        "summary": {
            "uniqueCharacterUidLineages": len(lineage_by_uid),
            "multiFormFamilyCount": len(multi_form_families),
            "multiFormEntryCount": sum(f["formCount"] for f in multi_form_families),
            "totalCommentRenameEvents": sum(len(t["commentRenames"]) for t in transitions),
            "totalUidChangeEvents": sum(len(t["uidChanges"]) for t in transitions),
            "totalUidRepurposedEvents": sum(len(t["uidRepurposedFromNonChar"]) for t in transitions),
            "totalRemovedCharacterEvents": sum(len(t["removedCharacters"]) for t in transitions),
        },
        "transitions": transitions,
        "multiFormFamilies": multi_form_families,
        "characterLineages": [lineage_by_uid[uid] for uid in sorted(lineage_by_uid)],
    }


def render_diff_markdown(report: dict[str, Any]) -> str:
    """生成人类可读的跨版本世界书 Diff 报告（严禁包含任何正文内容）。"""
    versions: list[str] = report["versions"]
    summary = report["summary"]
    lines: list[str] = [
        "# 明日方舟世界书跨版本元数据 Diff 报告（v0.1 → v0.5）",
        "",
        "> **零正文泄露声明**：本报告仅基于世界书条目元数据（`uid`、`comment`、`disable`、版本号）生成，读取层已即刻丢弃 `content` 字段，不含任何世界书正文。",
        "",
        "## 1. 全版本体量与角色条目演变总览",
        "",
        "| 版本 | 源文件 | 总条目 | 角色类条目 | `[角色]` | `[联动角色]` | `[变格角色]` | `[支援机械]` | 非角色条目 | 角色增量 |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]

    prev_chars: int | None = None
    for st in report["versionStats"]:
        by_p = st["characterByPrefix"]
        delta_str = "—" if prev_chars is None else f"+{st['characterEntries'] - prev_chars}"
        prev_chars = st["characterEntries"]
        lines.append(
            f"| `{st['version']}` | `{st['sourceFile']}` | {st['totalEntries']} | **{st['characterEntries']}** | "
            f"{by_p['[角色]']} | {by_p['[联动角色]']} | {by_p['[变格角色]']} | {by_p['[支援机械]']} | "
            f"{st['nonCharacterEntries']} | {delta_str} |"
        )

    lines.extend(
        [
            "",
            "### 核心统计摘要",
            f"- 跨 5 版本唯一角色 UID 谱系总数：**{summary['uniqueCharacterUidLineages']}** 条",
            f"- 存在多形态世界书条目的角色家族数：**{summary['multiFormFamilyCount']}** 个（共涵盖 **{summary['multiFormEntryCount']}** 条多形态条目）",
            f"- 跨版本同 UID `comment` 改名/迁移事件总数：**{summary['totalCommentRenameEvents']}** 次",
            f"- 跨版本同角色 UID 变更事件：**{summary['totalUidChangeEvents']}** 次（角色 UID 跨版本高度稳定）",
            f"- **高危 UID 复用提醒**：非角色 UID 被复用为角色条目共 **{summary['totalUidRepurposedEvents']}** 次（详见下方各版本 Diff）",
            f"- 跨版本删减角色条目总数：**{summary['totalRemovedCharacterEvents']}** 次",
            "",
            "## 2. 过滤规则与非角色条目分布（防漏检对账）",
            "",
            f"- **纳入角色类前缀**：{', '.join(f'`{p}`' for p in report['filterRules']['includedCharacterPrefixes'])}",
            f"- **排除说明**：{report['filterRules']['excludedNote']}",
            "",
            "| 非角色前缀 | " + " | ".join(f"`{v}`" for v in versions) + " |",
            "| --- | " + " | ".join("---:" for _ in versions) + " |",
        ]
    )

    for pref, counts in report["nonCharacterPrefixCounts"].items():
        row = " | ".join(str(counts.get(v, 0)) for v in versions)
        lines.append(f"| `{pref}` | {row} |")

    lines.extend(["", "## 3. 逐版本变更详情", ""])

    change_type_labels = {
        "prefix_migration": "前缀迁移",
        "prefix_and_name_change": "前缀迁移+改名",
        "core_name_rename": "角色改名",
        "form_hint_change": "形态标注更新",
        "mutex_note_only": "互斥括号同步",
    }

    for tr in report["transitions"]:
        lines.append(
            f"### {tr['from']} → {tr['to']}（角色条目 {tr['charCountFrom']} → {tr['charCountTo']}，增量 `+{tr['delta']}`）"
        )
        lines.append("")

        # UID 变更与复用
        if tr["uidChanges"] or tr["uidRepurposedFromNonChar"]:
            lines.append("#### UID 变更与跨类复用")
            for u in tr["uidChanges"]:
                lines.append(
                    f"- [UID 变更] `{u['coreName']}`: `uid={u['oldUid']}` (`{u['oldComment']}`) → `uid={u['newUid']}` (`{u['newComment']}`)"
                )
            for u in tr["uidRepurposedFromNonChar"]:
                lines.append(
                    f"- **[非角色 UID 复用为角色]** `uid={u['uid']}`: `{u['previousComment']}` → `{u['newComment']}`（在 `{tr['from']}` 中该 UID 并非角色，运行时须校验版本或注释）"
                )
            lines.append("")
        else:
            lines.append("- **UID 变更 / 复用**：无（0 条）")
            lines.append("")

        # comment 改名清单
        renames = tr["commentRenames"]
        if renames:
            by_type = Counter(r["changeType"] for r in renames)
            breakdown = "、".join(
                f"{change_type_labels.get(k, k)} {v} 条" for k, v in sorted(by_type.items())
            )
            lines.append(f"#### `comment` 改名与迁移清单（共 {len(renames)} 条：{breakdown}）")
            lines.append("")
            lines.append("| UID | 变动类型 | 旧注释 | 新注释 |")
            lines.append("| ---: | --- | --- | --- |")
            for r in renames:
                label = change_type_labels.get(r["changeType"], r["changeType"])
                lines.append(f"| `{r['uid']}` | {label} | `{r['oldComment']}` | `{r['newComment']}` |")
            lines.append("")
        else:
            lines.append("- **`comment` 改名清单**：无（0 条）")
            lines.append("")

        # 新增形态清单
        new_forms = tr["addedNewForms"]
        if new_forms:
            lines.append(f"#### 新增角色形态清单（共 {len(new_forms)} 条）")
            lines.append("")
            lines.append("| UID | 所属家族 | 形态标签 | 细分标注 | 默认关闭 | 注释 |")
            lines.append("| ---: | --- | --- | --- | :---: | --- |")
            for item in new_forms:
                detail = item["formDetail"] or "—"
                dis = "是" if item["defaultDisabled"] else "否"
                lines.append(
                    f"| `{item['uid']}` | {item['familyName']} | `{item['formTag']}` | {detail} | {dis} | `{item['comment']}` |"
                )
            lines.append("")
        else:
            lines.append("- **新增角色形态**：无（0 条）")
            lines.append("")

        # 新增常规角色清单
        new_chars = tr["addedNewCharacters"]
        if new_chars:
            lines.append(f"#### 新增角色清单（共 {len(new_chars)} 条）")
            lines.append("")
            compact = "、".join(f"`{c['uid']}` {c['coreName']}" for c in new_chars)
            lines.append(compact)
            lines.append("")

        # 删减清单
        rem_c = tr["removedCharacters"]
        rem_nc = tr["removedNonCharacters"]
        if rem_c or rem_nc:
            lines.append(f"#### 删减清单（角色 {len(rem_c)} 条 / 非角色 {len(rem_nc)} 条）")
            for r in rem_c:
                lines.append(f"- [角色删减] `uid={r['uid']}` `{r['comment']}`")
            for r in rem_nc:
                lines.append(f"- [非角色删减] `uid={r['uid']}` `{r['comment']}`")
            lines.append("")
        else:
            lines.append("- **删减清单**：角色 0 条 / 非角色 0 条")
            lines.append("")

    # 独立汇总：存在多形态世界书条目的角色精简清单
    lines.extend(
        [
            "## 4. 存在多形态世界书条目的角色精简清单（直接服务世界书切换面板）",
            "",
            f"共 **{summary['multiFormFamilyCount']}** 个多形态角色家族，涵盖 **{summary['multiFormEntryCount']}** 条世界书条目：",
            "",
        ]
    )

    for fam in report["multiFormFamilies"]:
        lines.append(f"### {fam['familyName']}（{fam['formCount']} 形态）")
        lines.append("")
        lines.append("| UID | `formTag` | 细分标注 | 出现版本 | 默认状态 | 最新注释（历史去重数） |")
        lines.append("| ---: | --- | --- | --- | :---: | --- |")
        for f in fam["forms"]:
            detail = f["formDetail"] or "—"
            vers_str = (
                f"{f['versions'][0]}–{f['versions'][-1]}"
                if len(f["versions"]) > 1
                else f["versions"][0]
            )
            state_str = "默认关" if f["defaultDisabled"] else "默认开"
            hist_note = f"（历史 {len(f['comments'])} 版文案）" if len(f["comments"]) > 1 else ""
            lines.append(
                f"| `{f['uid']}` | `{f['formTag']}` | {detail} | {vers_str} | {state_str} | `{f['latestComment']}`{hist_note} |"
            )
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def write_diff_reports(
    report: dict[str, Any],
    json_out: Path,
    md_out: Path,
) -> None:
    """将 Diff JSON 与 Markdown 报告落盘（按键有序、末尾换行）。"""
    json_out.parent.mkdir(parents=True, exist_ok=True)
    md_out.parent.mkdir(parents=True, exist_ok=True)
    json_out.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    md_out.write_text(render_diff_markdown(report), encoding="utf-8")


def resolve_default_version_files(worldbook_dir: Path) -> list[tuple[str, Path]]:
    return [(ver, worldbook_dir / fname) for ver, fname in DEFAULT_VERSION_SPECS]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="解析多版本世界书元数据并生成跨版本 Diff 报告（零正文泄露）。")
    parser.add_argument(
        "--worldbook-dir",
        type=Path,
        default=DEFAULT_WORLDBOOK_DIR,
        help="世界书原始 JSON 目录（默认 reference/worldbooks/）",
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=DEFAULT_REPORT_DIR / "worldbook_version_diff.json",
        help="Diff JSON 输出路径",
    )
    parser.add_argument(
        "--md-out",
        type=Path,
        default=DEFAULT_REPORT_DIR / "worldbook_version_diff.md",
        help="Diff Markdown 输出路径",
    )
    args = parser.parse_args(argv)

    version_files = resolve_default_version_files(args.worldbook_dir)
    for ver, path in version_files:
        if not path.is_file():
            raise FileNotFoundError(f"缺少世界书版本 {ver} 输入文件: {path}")

    report = analyze_worldbooks(version_files)
    write_diff_reports(report, args.json_out, args.md_out)

    s = report["summary"]
    print(
        f"[parse_worldbook_meta] ok: {len(version_files)} versions, "
        f"{s['uniqueCharacterUidLineages']} unique char UIDs, "
        f"{s['multiFormFamilyCount']} multi-form families ({s['multiFormEntryCount']} entries), "
        f"{s['totalCommentRenameEvents']} comment renames, "
        f"{s['totalUidRepurposedEvents']} repurposed UIDs"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
