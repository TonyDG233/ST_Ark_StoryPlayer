#!/usr/bin/env python3
"""构建「多版本世界书注释/UID ↔ 角色立绘」映射初稿与人工审查清单。

职责与红线：
1. 复用 `parse_worldbook_meta.py` 的零正文元数据读取器，绝不接触任何世界书正文 `content`；
2. 严格按主线 `scripts/build.mjs` 口径合流：
   - `data/generated/character_catalog.json`
   - `data/overrides/character_entities.json`（40 条跨名合并）
   - `data/overrides/character_names.json`（核验名与别名）
   - `data/overrides/character_states.json`（多形态锚点与 132 条 `visualDuplicateOf` 去重重定向）
3. 强约束：任何 `packId` 与 `fallbackPackId` 绝不指向被 `visualDuplicateOf` 隐藏的冗余立绘包；
4. 本轮默认落盘至隔离区 `reference/tagging_tasks/worldbook/`（待人工验收初稿后再晋升至 `data/generated/`）。
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from parse_worldbook_meta import (
    CONTROLLED_FORM_TAGS,
    DEFAULT_WORLDBOOK_DIR,
    ROOT_DIR,
    analyze_worldbooks,
    resolve_default_version_files,
)

DEFAULT_CATALOG_PATH = ROOT_DIR / "data" / "generated" / "character_catalog.json"
DEFAULT_ENTITIES_PATH = ROOT_DIR / "data" / "overrides" / "character_entities.json"
DEFAULT_NAMES_PATH = ROOT_DIR / "data" / "overrides" / "character_names.json"
DEFAULT_STATES_PATH = ROOT_DIR / "data" / "overrides" / "character_states.json"
DEFAULT_POSE_MANIFEST_PATH = (
    ROOT_DIR / "reference" / "tagging_tasks" / "portrait_pose" / "mvp3_states" / "batch_manifest.json"
)
DEFAULT_OUT_DIR = ROOT_DIR / "reference" / "tagging_tasks" / "worldbook"

# 已核验的「世界书核心名 → 仓库实体 ID」显式映射（覆盖本名/全名/称号/联动名差异）
EXPLICIT_NAME_TO_ENTITY: dict[str, tuple[str | None, float, str]] = {
    # 跨名幼年/本名/异格（全库已核验）
    "陈晖洁": ("char_010_chen", 0.96, "verified_realname_alias"),
    "切利尼娜·德克萨斯": ("char_102_texas", 0.96, "verified_realname_alias"),
    "碧翠克斯·施怀雅": ("char_308_swire", 0.96, "verified_realname_alias"),
    "维娜": ("char_112_siege", 0.96, "verified_realname_alias"),
    "维娜·维多利亚": ("char_112_siege", 0.98, "verified_alter_alias"),
    "夏洛特": ("char_230_savage", 0.95, "verified_realname_alias"),
    "博卓卡斯替": ("npc:爱国者", 0.95, "verified_realname_alias"),
    "Ama-10": ("char_003_kalts", 0.94, "verified_past_identity_alias"),
    "预见末日的贤人": ("char_003_kalts", 0.92, "verified_past_identity_alias"),
    "凯尔希·思衡托": ("char_003_kalts", 0.98, "verified_alter_alias"),
    "朔": ("char_2024_chyue", 0.94, "verified_realname_alias"),
    "塔露拉·雅特利亚斯": ("char_4247_oxi", 0.96, "verified_realname_alias"),
    "娜斯提·鲁诺瑞伊": ("char_4212_nasti", 0.96, "verified_realname_alias"),
    "拉普兰德·萨卢佐": ("char_140_whitew", 0.96, "verified_realname_alias"),
    "玛恩纳·临光": ("char_4064_mlynar", 0.96, "verified_realname_alias"),
    "薇薇安娜·冯·霍赫贝格": ("char_4098_vvana", 0.96, "verified_realname_alias"),
    "阿勒黛·坎伯兰": ("npc:阿勒黛", 0.96, "verified_realname_alias"),
    "阿尔图罗·吉亚洛": ("char_245_cello", 0.96, "verified_realname_alias"),
    "费德里科·吉亚洛": ("char_279_excu", 0.96, "verified_realname_alias"),
    "艾利奥特·格罗夫": ("char_472_pasngr", 0.96, "verified_realname_alias"),
    "林雨霞": ("char_4080_lin", 0.96, "verified_realname_alias"),
    "海蒂·汤姆森": ("char_4045_heidi", 0.96, "verified_realname_alias"),
    "蕾缪乐": ("char_103_angel", 0.96, "verified_realname_alias"),
    "拉芙希妮·都柏林": ("char_261_sddrag", 0.96, "verified_realname_alias"),
    "爱布拉娜·都柏林": ("char_450_necras", 0.96, "verified_realname_alias"),
    # 称号/全名/改名 NPC（经章节与目录核验）
    "罗小黑": ("npc:小黑", 0.95, "verified_collab_alias"),
    "锦织更纱": ("npc:更纱", 0.95, "verified_renamed_npc_alias"),
    "三船光平": ("npc:三船", 0.90, "verified_fullname_npc_alias"),
    "卡门": ("npc:圣徒卡门", 0.92, "verified_title_npc_alias"),
    "阿方索": ("npc:船长阿方索", 0.92, "verified_title_npc_alias"),
    "恰尔内": ("npc:发言人恰尔内", 0.92, "verified_title_npc_alias"),
    "麦基": ("npc:发言人麦基", 0.92, "verified_title_npc_alias"),
    "莫布": ("npc:大嘴莫布", 0.90, "verified_title_npc_alias"),
    "叶莉莎": ("npc:叶莉莎女大公", 0.90, "verified_title_npc_alias"),
    "赫尔昏佐伦": ("npc:巫王", 0.90, "verified_title_npc_alias"),
    # 需人工复核的跨名/未合并实体（置信度主动压至 < 0.85）
    "爱布拉娜": ("npc:爱布拉娜", 0.82, "unmerged_npc_entity_review"),
    "食腐者之王": ("npc:孽茨雷", 0.78, "dual_entity_pack_review"),
    "孽茨雷": ("pack:avg_npc_420_1", 0.76, "dual_entity_pack_review"),
    "冻河": ("npc:费奥多尔", 0.76, "single_pack_dual_form_review"),
    "大女妖": ("pack:avg_npc_1071_1", 0.70, "possible_same_character_review"),
}

# 7 个 [变格角色] 与愚人节 Q 版假冒形态包的 1:1 精确映射
APRIL_FOOLS_MAP: dict[str, tuple[str, str]] = {
    "博士士": ("npc:博士?", "avg_npc_2250_1"),
    "米米子": ("npc:阿米娅?", "avg_npc_2251_1"),
    "凯尔希炭": ("pack:avg_npc_2252_1", "avg_npc_2252_1"),
    "维维美": ("npc:维什戴尔?", "avg_npc_2253_1"),
    "靓眼银灰": ("npc:银灰?", "avg_npc_2254_1"),
    "闲游能天使": ("npc:能天使?", "avg_npc_2255_1"),
    "解闷德克萨斯": ("npc:德克萨斯?", "avg_npc_2256_1"),
}

# 特定多形态条目的精细立绘包候选提示（仅针对仓库真实存在的非冗余包；不确定的保持 <0.85 送审）
SPECIAL_FORM_PACK_RULES: dict[tuple[str, str], tuple[str | None, float, str, str]] = {
    # (entityId, formDetail) -> (packId_or_None_for_fallback, confidence, matchReason, reviewNote)
    ("char_002_amiya", "医疗"): (
        "avg_1037_amiya3_1",
        0.98,
        "exact_promotion_alter_pack",
        "",
    ),
    ("char_002_amiya", "近卫"): (
        "avg_npc_087",
        0.96,
        "exact_promotion_guard_pack",
        "",
    ),
    ("char_002_amiya", "炉芯终曲"): (
        None,
        0.82,
        "missing_skin_pack_fallback",
        "世界书为阿米娅时装/剧情态「炉芯终曲」，仓库无同名时装包（候选异象态 avg_npc_6666_1 / avg_npc_1980_1 需确认是否沿用常规回退）。",
    ),
    ("char_002_amiya", "又一年秋季"): (
        None,
        0.90,
        "missing_skin_pack_fallback",
        "仓库无「又一年秋季」专属立绘包，回退主线常服 avg_npc_394_1。",
    ),
    ("char_4247_oxi", "斗士"): (
        "avg_npc_078",
        0.78,
        "candidate_story_phase_pack_review",
        "塔露拉 4 个可用包（avg_npc_078 初期黑红披风 / char_011_talula_1 常规黑金长裙 / avg_npc_2247_1 十七章战裙 / avg_npc_1968_1 辞岁行便装），建议核对「斗士」对应 avg_npc_078。",
    ),
    ("char_4247_oxi", "黑蛇"): (
        "char_011_talula_1",
        0.74,
        "candidate_story_phase_pack_review",
        "黑蛇附身期与本格均使用常规黑金战裙立绘 char_011_talula_1（无独立黑蛇差分包），请确认是否保留绑定或改为 fallback。",
    ),
    ("char_4247_oxi", "新整合运动"): (
        "avg_npc_2247_1",
        0.76,
        "candidate_story_phase_pack_review",
        "新整合运动期在 avg_npc_2247_1（十七章黑红披风战裙）与 avg_npc_1968_1（辞岁行灰黑便装长裙）间需人工拍板。",
    ),
    ("char_122_beagle", "无畏"): (
        "avg_npc_2321_1",
        0.80,
        "candidate_outfit_pack_review",
        "avg_npc_2321_1（红黑重装护盾常服）疑似对应米格鲁「无畏」时装/未来形态，需人工看图确认。",
    ),
    ("char_195_glassb", "成年"): (
        "avg_npc_2156_1",
        0.80,
        "candidate_future_form_pack_review",
        "avg_npc_2156_1（深蓝长裙披肩装）疑似对应成年真理，需人工看图确认。",
    ),
    ("char_4231_clemnt", "执政官"): (
        "avg_npc_1382_1",
        0.78,
        "candidate_role_pack_review",
        "avg_npc_1382_1（生路早期阿戈尔礼服立绘）与 avg_4231_clemnt_1（干员常规）需确认执政官形态选用哪一包。",
    ),
    ("char_4064_mlynar", "远路"): (
        None,
        0.82,
        "missing_skin_pack_fallback",
        "玛恩纳「远路」为时装条目，仓库另有 avg_npc_108（长夜临光早期黑大衣），需确认是回退常规还是指向 avg_npc_108。",
    ),
    ("npc:霜星", "雪原"): (
        None,
        0.78,
        "missing_era_pack_fallback",
        "霜星有 char_1505_frstar_1（黑白斗篷常服）与 avg_1505_frstar_1（十四章罗德岛制服幻想），均非雪原早年专属包，暂回退常规。",
    ),
    ("npc:特雷西斯", "内战"): (
        "avg_npc_1297_1",
        0.76,
        "candidate_story_phase_pack_review",
        "特雷西斯有 avg_npc_1297_1（黑银重甲战装）与 avg_npc_1724_1（十五章战损甲），内战期暂指 avg_npc_1297_1 待确认。",
    ),
    ("npc:费奥多尔", "皇帝"): (
        "avg_npc_2155_1",
        0.76,
        "single_pack_dual_form_review",
        "仓库仅收录 avg_npc_2155_1（费奥多尔），需确认其外观对应「冻河(本格)」还是「费奥多尔(皇帝)」。",
    ),
    ("npc:博士", "男"): (
        "avg_npc_048",
        0.84,
        "shared_hooded_pack_review",
        "博士无分性别立绘，常规兜帽包为 avg_npc_048（另有未合并包 pack:avg_npc_1360_1 预言家）。",
    ),
    ("npc:博士", "女"): (
        "avg_npc_048",
        0.84,
        "shared_hooded_pack_review",
        "博士无分性别立绘，常规兜帽包为 avg_npc_048（另有未合并包 pack:avg_npc_1360_1 预言家）。",
    ),
}

# 属于异格干员时装的换装条目：缺时装包时回退到对应异格包而非本体包
ALTER_SKIN_FALLBACK_HINT: dict[tuple[str, str], str] = {
    ("char_103_angel", "寻翼之歌"): "avg_1041_angel2_1",
    ("char_172_svrash", "雪覆伦城"): "avg_1045_svash2_1",
    ("char_140_whitew", "无序的谦卑"): "avg_1038_whitw2_1",
    ("char_113_cqbw", "超新星"): "avg_1035_wisdel_1",
}


def load_unified_catalog(
    catalog_path: Path = DEFAULT_CATALOG_PATH,
    entities_path: Path = DEFAULT_ENTITIES_PATH,
    names_path: Path = DEFAULT_NAMES_PATH,
    states_path: Path = DEFAULT_STATES_PATH,
) -> dict[str, Any]:
    """按主线 `scripts/build.mjs` 完全一致的口径构建统一实体与非冗余立绘包视图。"""
    char_doc = json.loads(catalog_path.read_text(encoding="utf-8"))
    entities_ov = json.loads(entities_path.read_text(encoding="utf-8"))
    names_ov = json.loads(names_path.read_text(encoding="utf-8"))
    states_ov = json.loads(states_path.read_text(encoding="utf-8"))

    merge_map: dict[str, str] = {}
    for item in entities_ov.get("merges", []):
        from_id = str(item.get("fromEntityId") or "").strip()
        to_id = str(item.get("entityId") or "").strip()
        if from_id and to_id:
            merge_map[from_id] = to_id

    def resolve_entity_id(raw_id: str) -> str:
        seen: set[str] = set()
        cur = raw_id
        while cur in merge_map and cur not in seen:
            seen.add(cur)
            cur = merge_map[cur]
        return cur

    state_packs: dict[str, Any] = states_ov.get("packs") or {}
    entity_pack_ov: dict[str, Any] = entities_ov.get("packOverrides") or {}
    verified_names: dict[str, Any] = names_ov.get("names") or {}

    entities: dict[str, dict[str, Any]] = {}
    all_packs: dict[str, dict[str, Any]] = {}
    duplicate_packs: dict[str, str] = {}

    for pid, entry in sorted((char_doc.get("characters") or {}).items()):
        nov = verified_names.get(pid) or {}
        sov = state_packs.get(pid) or {}
        epov = entity_pack_ov.get(pid) or {}

        if entry.get("nonCharacter") or nov.get("nonCharacter") is True:
            continue
        is_generic = bool(entry.get("isGenericNpc") or nov.get("generic") is True)
        has_ov_name = isinstance(nov.get("name"), str) and len(nov["name"].strip()) > 0 and not is_generic
        if (entry.get("nameStatus") != "mapped" and not has_ov_name) or is_generic:
            continue

        raw_eid = (
            str(epov.get("entityId") or "").strip()
            or str(sov.get("entityId") or "").strip()
            or str(entry.get("entityId") or "").strip()
            or str(entry.get("baseCharId") or "").strip()
            or str(entry.get("charId") or "").strip()
            or pid
        )
        eid = resolve_entity_id(raw_eid)

        name = (
            (nov["name"].strip() if has_ov_name else None)
            or str(entry.get("canonicalName") or "").strip()
            or str(entry.get("name") or "").strip()
            or pid
        )
        aliases: set[str] = set()
        for src in (entry.get("aliases"), entry.get("extraAliases"), nov.get("extraAliases")):
            if isinstance(src, list):
                for a in src:
                    if isinstance(a, str) and a.strip():
                        aliases.add(a.strip())

        role = (
            str(sov.get("packRole") or "").strip()
            or str(epov.get("packRole") or "").strip()
            or str(entry.get("packRole") or "").strip()
            or "story_default"
        )
        raw_sl = str(sov.get("stateLabel") or "").strip()
        ep_sl = str(epov.get("stateLabel") or "").strip()
        state_label = (
            (raw_sl if raw_sl and raw_sl != name else None)
            or (ep_sl or None)
            or (raw_sl or None)
            or (str(entry.get("stateLabel") or "").strip() or None)
        )
        dup_of = str(sov.get("visualDuplicateOf") or "").strip() or None
        special_tags = [
            str(t).strip()
            for t in (sov.get("specialTags") or [])
            if isinstance(t, str) and str(t).strip()
        ]
        visual_diff = str(sov.get("visualDiff") or epov.get("visualDiff") or "").strip() or None

        pack_info = {
            "packId": pid,
            "entityId": eid,
            "name": name,
            "role": role,
            "stateLabel": state_label,
            "dupOf": dup_of,
            "specialTags": special_tags,
            "visualDiff": visual_diff,
            "freq": int(entry.get("frequency") or 0),
        }
        all_packs[pid] = pack_info
        if dup_of:
            duplicate_packs[pid] = dup_of

        ent = entities.setdefault(
            eid,
            {
                "entityId": eid,
                "names": set(),
                "aliases": set(),
                "packs": [],
                "activePacks": [],
            },
        )
        ent["names"].add(name)
        ent["aliases"].update(aliases)
        ent["packs"].append(pack_info)
        if not dup_of:
            ent["activePacks"].append(pack_info)

    # 构建名字/别名/异格名倒排索引
    name_to_eids: dict[str, set[str]] = defaultdict(set)
    for eid, ent in entities.items():
        all_names = set(ent["names"]) | set(ent["aliases"])
        for p in ent["packs"]:
            if p["role"] == "alter" and p["stateLabel"]:
                all_names.add(p["stateLabel"])
        for nm in all_names:
            norm = nm.strip().lower()
            if norm:
                name_to_eids[norm].add(eid)
            stripped = nm.strip("“”\"'‘’ ").lower()
            if stripped:
                name_to_eids[stripped].add(eid)

    return {
        "entities": entities,
        "allPacks": all_packs,
        "duplicatePacks": duplicate_packs,
        "nameToEids": name_to_eids,
    }


def _resolve_non_dup_pack(pack_id: str | None, duplicate_packs: dict[str, str]) -> str | None:
    """若意外命中被 visualDuplicateOf 隐藏的包，自动沿重定向链追踪至主包。"""
    if pack_id is None:
        return None
    seen: set[str] = set()
    cur = pack_id
    while cur in duplicate_packs and cur not in seen:
        seen.add(cur)
        cur = duplicate_packs[cur]
    return cur


def _select_default_pack(entity: dict[str, Any], duplicate_packs: dict[str, str]) -> str | None:
    """为实体挑选最佳常规非冗余立绘包。"""
    active: list[dict[str, Any]] = entity["activePacks"]
    if not active:
        # 极端兜底：从全包列表重定向
        for p in entity["packs"]:
            cand = _resolve_non_dup_pack(p["packId"], duplicate_packs)
            if cand and cand not in duplicate_packs:
                return cand
        return None

    def is_special_non_default(p: dict[str, Any]) -> bool:
        tags = set(p["specialTags"])
        return bool(tags & {"april_fools", "hologram", "shadow_mask"})

    normal_candidates = [p for p in active if not is_special_non_default(p)]
    pool = normal_candidates or active

    # 1. story_default
    story_defs = [p for p in pool if p["role"] == "story_default"]
    if story_defs:
        return max(story_defs, key=lambda p: p["freq"])["packId"]

    # 2. operator
    ops = [p for p in pool if p["role"] == "operator"]
    if ops:
        return max(ops, key=lambda p: p["freq"])["packId"]

    # 3. outfit_or_state 且 stateLabel 以「常规」开头（如 char_279_excu_4）
    reg_outfits = [
        p for p in pool if p["role"] == "outfit_or_state" and (p["stateLabel"] or "").startswith("常规")
    ]
    if reg_outfits:
        return max(reg_outfits, key=lambda p: p["freq"])["packId"]

    # 4. early_npc（避开 disguise / young_or_past / alter）
    early_npcs = [p for p in pool if p["role"] == "early_npc"]
    if early_npcs:
        return max(early_npcs, key=lambda p: p["freq"])["packId"]

    # 5. 非 alter/young_or_past/battle_damaged 的剩余活跃包
    non_variant = [
        p for p in pool if p["role"] not in {"alter", "young_or_past", "battle_damaged", "disguise"}
    ]
    if non_variant:
        return max(non_variant, key=lambda p: p["freq"])["packId"]

    return max(pool, key=lambda p: p["freq"])["packId"]


def _is_april_fools_entity(entity: dict[str, Any]) -> bool:
    return bool(entity["activePacks"]) and all(
        "april_fools" in p["specialTags"] for p in entity["activePacks"]
    )


def _rank_entity_candidates(cands: set[str], entities: dict[str, dict[str, Any]]) -> list[str]:
    """同名词冲突时优先主实体：char_* > npc:* > pack:*，并过滤愚人节假冒实体。"""
    filtered = [eid for eid in cands if not _is_april_fools_entity(entities[eid])]
    if not filtered:
        filtered = list(cands)

    def sort_key(eid: str) -> tuple[int, int, str]:
        if eid.startswith("char_"):
            tier = 0
        elif eid.startswith("npc:"):
            tier = 1
        else:
            tier = 2
        total_freq = sum(p["freq"] for p in entities[eid]["packs"])
        return (tier, -total_freq, eid)

    return sorted(filtered, key=sort_key)


def _match_entity(
    latest: dict[str, Any],
    catalog: dict[str, Any],
) -> tuple[str | None, float, str, list[str]]:
    """为单条世界书角色谱系匹配已合流实体，返回 (entityId, baseConfidence, reason, notes)。"""
    entities = catalog["entities"]
    name_to_eids = catalog["nameToEids"]
    core_name: str = latest["coreName"]
    prefix: str = latest["prefix"]
    form_detail: str | None = latest["formDetail"]
    is_endfield: bool = bool(latest["isEndfield"])
    notes: list[str] = []

    # 0. 终末地角色不在当前明日方舟正传立绘库中
    if is_endfield:
        return None, 1.0, "endfield_not_in_ak_catalog", notes

    # 1. Frost 特例消歧（彩六联动 vs 日落即逝乐队）
    if core_name == "Frost":
        if form_detail == "日落即逝":
            return ("npc:Frost" if "npc:Frost" in entities else None), 0.96, "disambiguated_aus_frost", notes
        return None, 1.0, "collab_not_in_catalog", notes

    # 2. [变格角色] 愚人节假冒形态
    if prefix == "[变格角色]" and core_name in APRIL_FOOLS_MAP:
        eid, _ = APRIL_FOOLS_MAP[core_name]
        if eid in entities:
            return eid, 0.96, "exact_april_fools_entity", notes

    # 3. 已核验显式映射表
    if core_name in EXPLICIT_NAME_TO_ENTITY:
        eid, conf, reason = EXPLICIT_NAME_TO_ENTITY[core_name]
        if eid is None or eid in entities:
            if reason == "unmerged_npc_entity_review":
                notes.append("npc:爱布拉娜 尚未并入 char_450_necras，建议后续评估是否合并实体。")
            elif reason == "dual_entity_pack_review":
                notes.append("目录中存在 npc:孽茨雷 (avg_npc_1339_1) 与 pack:avg_npc_420_1 (别名食腐者之王) 两个未合并包，需人工确认各形态归属。")
            elif reason == "single_pack_dual_form_review":
                notes.append("仓库仅收录 avg_npc_2155_1（费奥多尔），需确认其外观对应「冻河(本格)」还是「费奥多尔(皇帝)」。")
            elif reason == "possible_same_character_review":
                notes.append("「大女妖」暂指向 pack:avg_npc_1071_1（菈玛莲，别名女妖之主），需确认世界书条目是否确为菈玛莲。")
            return eid, conf, reason, notes

    # 4. 精确规范名 / 别名 / 异格名匹配
    norm = core_name.strip().lower()
    stripped = core_name.strip("“”\"'‘’ ").lower()
    cands = set(name_to_eids.get(norm) or set()) | set(name_to_eids.get(stripped) or set())

    if cands:
        ranked = _rank_entity_candidates(cands, entities)
        chosen = ranked[0]
        if len(ranked) > 1:
            # 检查其余候选是否为未合并的同人 pack:* 副包
            others = ranked[1:]
            notes.append(f"存在同名未合并候选实体：{', '.join(others)}（当前优先主实体 {chosen}）。")
            return chosen, 0.90, "exact_name_primary_entity", notes
        return chosen, 0.98, "exact_name_match", notes

    # 5. 含中点全名尝试前段匹配（仅当有显式互斥或幼年提示时，低置信度送审防误并）
    if "·" in core_name and (latest.get("mutexTargets") or latest.get("formTag") != "常规"):
        head = core_name.split("·", 1)[0].strip().lower()
        cands_head = set(name_to_eids.get(head) or set())
        if cands_head:
            ranked = _rank_entity_candidates(cands_head, entities)
            chosen = ranked[0]
            notes.append(f"通过全名前段「{head}」弱匹配至 {chosen}，需人工复核。")
            return chosen, 0.78, "prefix_name_weak_match", notes

    # 未命中
    if prefix == "[联动角色]":
        return None, 1.0, "collab_not_in_catalog", notes
    return None, 1.0, "no_entity_in_catalog", notes


def _select_pack_for_form(
    entity_id: str,
    latest: dict[str, Any],
    base_conf: float,
    entity_reason: str,
    catalog: dict[str, Any],
    notes: list[str],
) -> tuple[str | None, str | None, float, str, str]:
    """在已合流实体内为特定 formTag/formDetail 选择最匹配的非冗余立绘包。

    返回: (packId, fallbackPackId, confidence, matchStatus, matchReason)
    """
    entities = catalog["entities"]
    duplicate_packs = catalog["duplicatePacks"]
    entity = entities[entity_id]
    active: list[dict[str, Any]] = entity["activePacks"]
    default_pack = _select_default_pack(entity, duplicate_packs)

    prefix: str = latest["prefix"]
    core_name: str = latest["coreName"]
    form_tag: str = latest["formTag"]
    form_detail: str | None = latest["formDetail"]

    # 0. [变格角色] 精确指向 april_fools 包
    if prefix == "[变格角色]" and core_name in APRIL_FOOLS_MAP:
        _, af_pack = APRIL_FOOLS_MAP[core_name]
        af_pack_safe = _resolve_non_dup_pack(af_pack, duplicate_packs)
        return af_pack_safe, None, 0.96, "exact", "exact_april_fools_pack"

    # 1. 特例精细规则（含已知需要人工确认的候选包）
    special_key = (entity_id, form_detail or "")
    if special_key in SPECIAL_FORM_PACK_RULES:
        sp_pack, sp_conf, sp_reason, sp_note = SPECIAL_FORM_PACK_RULES[special_key]
        if sp_note:
            notes.append(sp_note)
        if sp_pack is not None:
            safe_pack = _resolve_non_dup_pack(sp_pack, duplicate_packs)
            return safe_pack, None, min(base_conf, sp_conf), "exact", sp_reason
        return None, default_pack, min(base_conf, sp_conf), "fallback_only", sp_reason

    # 2. 异格（含二异）
    if form_tag == "异格":
        alters = [p for p in active if p["role"] == "alter"]
        exact_alter = [
            p
            for p in alters
            if p["stateLabel"]
            and (
                p["stateLabel"] == core_name
                or core_name in p["stateLabel"]
                or p["stateLabel"] in core_name
            )
        ]
        if exact_alter:
            chosen = max(exact_alter, key=lambda p: p["freq"])["packId"]
            return chosen, None, min(base_conf, 0.98), "exact", "exact_alter_pack"
        if len(alters) == 1:
            return alters[0]["packId"], None, min(base_conf, 0.94), "exact", "single_alter_pack"
        notes.append(f"实体 {entity_id} 仓库缺少对应异格立绘包（{core_name}），回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_alter_pack_fallback"

    # 3. 幼年 / 少女 / 幼龙 / 幼狼
    if form_tag == "幼年":
        young_packs = [
            p
            for p in active
            if p["role"] == "young_or_past"
            and any(k in (p["stateLabel"] or "") for k in ("幼年", "少女", "少年", "幼龙"))
        ]
        if len(young_packs) == 1:
            return young_packs[0]["packId"], None, min(base_conf, 0.95), "exact", "exact_young_pack"
        if len(young_packs) > 1:
            # 优先包含「幼年」且频次更高，但压低置信度至 0.80 供人工选包
            ranked = sorted(
                young_packs,
                key=lambda p: (
                    0 if "幼年" in (p["stateLabel"] or "") else 1,
                    -p["freq"],
                    p["packId"],
                ),
            )
            cands_desc = " / ".join(f"{p['packId']}({p['stateLabel']})" for p in ranked)
            notes.append(f"存在多个幼年/少年候选包：{cands_desc}，暂选 {ranked[0]['packId']} 待人工确认。")
            return ranked[0]["packId"], None, min(base_conf, 0.80), "exact", "ambiguous_young_packs_review"
        notes.append(f"实体 {entity_id} 仓库缺少「{form_detail or '幼年'}」专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_young_pack_fallback"

    # 4. 巴别塔时期
    if form_tag == "巴别塔":
        babel_packs = [p for p in active if "巴别塔" in (p["stateLabel"] or "")]
        if len(babel_packs) == 1:
            return babel_packs[0]["packId"], None, min(base_conf, 0.95), "exact", "exact_babel_pack"
        if len(babel_packs) > 1:
            ranked = sorted(babel_packs, key=lambda p: (-p["freq"], p["packId"]))
            notes.append(
                "存在多个巴别塔候选包："
                + " / ".join(f"{p['packId']}({p['stateLabel']})" for p in ranked)
            )
            return ranked[0]["packId"], None, min(base_conf, 0.80), "exact", "ambiguous_babel_packs_review"
        notes.append(f"实体 {entity_id} 仓库缺少巴别塔时期立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_babel_pack_fallback"

    # 5. 早年 / 大学 / 前文明
    if form_tag == "早年":
        past_packs = [p for p in active if p["role"] == "young_or_past"]
        # Ama-10（前文明）不应直接绑定到巴别塔凯尔希旧装，需回退并提示
        if core_name == "Ama-10":
            fb = past_packs[0]["packId"] if past_packs else default_pack
            notes.append(f"仓库无前文明 Ama-10 专属立绘包，回退巴别塔/常规包 {fb}。")
            return None, fb, min(base_conf, 0.88), "fallback_only", "missing_pre_civ_pack_fallback"
        if len(past_packs) == 1:
            return past_packs[0]["packId"], None, min(base_conf, 0.92), "exact", "exact_past_pack"
        notes.append(f"实体 {entity_id} 仓库缺少「{form_detail or '早年'}」专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_past_pack_fallback"

    # 6. 898 年线
    if form_tag == "898年":
        if entity_id == "pack:avg_npc_420_1":
            # 孽茨雷(898年) 暂指向未合并老者包 avg_npc_420_1，低置信度送审
            return default_pack, None, min(base_conf, 0.76), "exact", "dual_entity_pack_review"
        notes.append(f"实体 {entity_id} 仓库缺少 898 年专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_898_pack_fallback"

    # 7. 换装 / 时装
    if form_tag == "换装":
        alter_fb = ALTER_SKIN_FALLBACK_HINT.get((entity_id, form_detail or ""))
        if alter_fb:
            alter_fb_safe = _resolve_non_dup_pack(alter_fb, duplicate_packs)
            notes.append(f"「{form_detail}」为异格干员时装，仓库无独立剧情立绘包，回退对应异格包 {alter_fb_safe}。")
            return None, alter_fb_safe, min(base_conf, 0.90), "fallback_only", "missing_alter_skin_pack_fallback"
        notes.append(f"实体 {entity_id} 仓库缺少「{form_detail or '换装'}」专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_skin_pack_fallback"

    # 8. 战损
    if form_tag == "战损":
        dmg = [p for p in active if p["role"] == "battle_damaged"]
        if dmg:
            return dmg[0]["packId"], None, min(base_conf, 0.94), "exact", "exact_battle_damaged_pack"
        notes.append(f"实体 {entity_id} 仓库缺少战损立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_battle_damaged_pack_fallback"

    # 9. 异态（魔王 / 领袖 / Ave Mujica 泰拉种族 / 贤人 / 朔壳等）
    if form_tag == "异态":
        if entity_id in {"char_4134_cetsyr", "npc:爱布拉娜"}:
            return default_pack, None, min(base_conf, 0.96 if entity_id == "char_4134_cetsyr" else 0.82), "exact", (
                "exact_distinct_entity_pack" if entity_id == "char_4134_cetsyr" else entity_reason
            )
        notes.append(f"实体 {entity_id} 仓库缺少「{form_detail or '异态'}」专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.88), "fallback_only", "missing_special_form_pack_fallback"

    # 10. 常规形态（含 简略本格 / 详细本格 / 单形态角色）
    if default_pack is not None:
        return default_pack, None, base_conf, "exact", (
            entity_reason if entity_reason != "exact_name_match" else "exact_default_pack"
        )

    notes.append(f"实体 {entity_id} 无可用活跃立绘包。")
    return None, None, 0.50, "unmatched", "entity_has_no_active_pack"


def _load_pose_sheet_index(
    manifest_path: Path,
    all_packs: dict[str, dict[str, Any]],
) -> dict[str, list[str]]:
    """可选：从 mvp3_states/batch_manifest.json 索引实体到多形态并排参考图路径（相对仓库根）。"""
    index: dict[str, list[str]] = defaultdict(list)
    if not manifest_path.is_file():
        return index
    try:
        doc = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return index

    tracks = doc.get("tracks") or {}
    pages_dir = manifest_path.parent / "pages"
    for track_val in tracks.values():
        pages = track_val if isinstance(track_val, list) else (
            track_val.get("pages") if isinstance(track_val, dict) else []
        )
        for page in pages or []:
            if not isinstance(page, dict):
                continue
            page_file = page.get("image") or page.get("file") or page.get("pageKey")
            if not page_file:
                continue
            fname = str(page_file)
            if not fname.endswith(".png"):
                fname = f"{fname}.png"
            candidate_path = pages_dir / Path(fname).name
            if not candidate_path.is_file():
                continue
            rel = str(candidate_path.relative_to(ROOT_DIR)).replace("\\", "/")
            for item in page.get("items") or page.get("entries") or []:
                if not isinstance(item, dict):
                    continue
                eid = item.get("entityId")
                if not isinstance(eid, str) or not eid:
                    pid = item.get("packId")
                    if isinstance(pid, str) and pid in all_packs:
                        eid = all_packs[pid]["entityId"]
                if isinstance(eid, str) and eid and rel not in index[eid]:
                    index[eid].append(rel)
    return index


def build_worldbook_portrait_map(
    diff_report: dict[str, Any],
    catalog: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, list[str]]]:
    """根据跨版本元数据谱系与统一目录构建映射初稿及逐条审查备注。"""
    entries_out: list[dict[str, Any]] = []
    notes_by_entry_id: dict[str, list[str]] = {}

    for lineage in diff_report["characterLineages"]:
        uid: int = int(lineage["uid"])
        entry_id = f"wb:{uid}"
        latest = lineage["latest"]
        notes: list[str] = []

        entity_id, base_conf, ent_reason, ent_notes = _match_entity(latest, catalog)
        notes.extend(ent_notes)

        if entity_id is not None:
            pack_id, fallback_pack_id, conf, match_status, match_reason = _select_pack_for_form(
                entity_id=entity_id,
                latest=latest,
                base_conf=base_conf,
                entity_reason=ent_reason,
                catalog=catalog,
                notes=notes,
            )
        else:
            pack_id = None
            fallback_pack_id = None
            conf = base_conf
            match_status = "unmatched"
            match_reason = ent_reason

        # 安全防线：绝对禁止任何 packId/fallbackPackId 指向 visualDuplicateOf 冗余包
        dup_packs = catalog["duplicatePacks"]
        if pack_id is not None and pack_id in dup_packs:
            raise AssertionError(f"冗余包违规指向: {entry_id} packId={pack_id} -> {dup_packs[pack_id]}")
        if fallback_pack_id is not None and fallback_pack_id in dup_packs:
            raise AssertionError(
                f"冗余包违规指向: {entry_id} fallbackPackId={fallback_pack_id} -> {dup_packs[fallback_pack_id]}"
            )

        uids_by_ver: dict[str, list[int]] = {
            ver: sorted({int(x) for x in ulist})
            for ver, ulist in lineage["uidsByVersion"].items()
        }
        all_uids = sorted({u for ulist in uids_by_ver.values() for u in ulist})

        entries_out.append(
            {
                "id": entry_id,
                "entityId": entity_id,
                "packId": pack_id,
                "fallbackPackId": fallback_pack_id,
                "formTag": latest["formTag"],
                "formDetail": latest["formDetail"],
                "familyName": latest["familyName"],
                "coreName": latest["coreName"],
                "prefix": latest["prefix"],
                "versions": list(lineage["versions"]),
                "uidsByVersion": uids_by_ver,
                "uids": all_uids,
                "comments": list(lineage["comments"]),
                "matchStatus": match_status,
                "matchReason": match_reason,
                "confidence": round(float(conf), 2),
                "reviewStatus": "auto",
            }
        )
        if notes:
            notes_by_entry_id[entry_id] = notes

    entries_out.sort(key=lambda e: (e["uids"][0], e["id"]))

    # 收集 UID 跨类复用护栏（供运行时避免在旧版本把非角色条目误锁为角色）
    uid_reuse_guards: list[dict[str, Any]] = []
    for tr in diff_report["transitions"]:
        for rep in tr["uidRepurposedFromNonChar"]:
            uid_val = int(rep["uid"])
            lin_match = next((e for e in entries_out if uid_val in e["uids"]), None)
            if lin_match:
                non_char_vers = [v for v in diff_report["versions"] if v not in lin_match["versions"]]
                uid_reuse_guards.append(
                    {
                        "uid": uid_val,
                        "entryId": lin_match["id"],
                        "nonCharVersions": non_char_vers,
                        "charVersions": lin_match["versions"],
                        "expectedPrefix": lin_match["prefix"],
                        "note": f"在 {', '.join(non_char_vers)} 中 uid={uid_val} 为非角色条目（{rep['previousComment']}），运行时须按 comment 前缀或版本号二次校验。",
                    }
                )

    status_counts = Counter(e["matchStatus"] for e in entries_out)
    low_conf_count = sum(1 for e in entries_out if e["confidence"] < 0.85)

    map_doc = {
        "schemaVersion": 1,
        "versions": list(diff_report["versions"]),
        "controlledFormTags": list(CONTROLLED_FORM_TAGS),
        "uidReuseGuards": uid_reuse_guards,
        "stats": {
            "totalEntries": len(entries_out),
            "exactMatched": status_counts.get("exact", 0),
            "fallbackOnly": status_counts.get("fallback_only", 0),
            "unmatched": status_counts.get("unmatched", 0),
            "lowConfidenceCount": low_conf_count,
        },
        "entries": entries_out,
    }
    return map_doc, notes_by_entry_id


def render_review_markdown(
    map_doc: dict[str, Any],
    notes_by_entry_id: dict[str, list[str]],
    catalog: dict[str, Any],
    pose_sheets: dict[str, list[str]],
) -> str:
    """生成重点人工审查清单（低置信度 <0.85、缺形态包回退、完全未命中三大分区）。"""
    entries: list[dict[str, Any]] = map_doc["entries"]
    stats = map_doc["stats"]

    low_conf = [e for e in entries if e["confidence"] < 0.85]
    fallback_only = [e for e in entries if e["matchStatus"] == "fallback_only"]
    unmatched = [e for e in entries if e["matchStatus"] == "unmatched"]

    lines: list[str] = [
        "# 世界书 ↔ 角色立绘映射初稿重点审查清单（`worldbook_map_review_needed.md`）",
        "",
        "> **零正文泄露声明**：本清单仅含世界书元数据（`uid`、`comment`、版本号）与仓库立绘元数据，不含任何世界书正文。",
        "",
        "## 1. 命中率与待审总览",
        "",
        "| 指标 | 数量 | 占比 |",
        "| --- | ---: | ---: |",
        f"| 跨 5 版本角色语义条目总数 | **{stats['totalEntries']}** | 100.0% |",
        f"| 精确命中 `entityId + packId`（`exact`） | **{stats['exactMatched']}** | {stats['exactMatched'] / stats['totalEntries'] * 100:.1f}% |",
        f"| 命中实体但缺特定形态包、仅回退本体/异格（`fallback_only`） | **{stats['fallbackOnly']}** | {stats['fallbackOnly'] / stats['totalEntries'] * 100:.1f}% |",
        f"| 仓库全库无对应实体（`unmatched`） | **{stats['unmatched']}** | {stats['unmatched'] / stats['totalEntries'] * 100:.1f}% |",
        f"| **低置信度待人工拍板（`confidence < 0.85`）** | **{stats['lowConfidenceCount']}** | {stats['lowConfidenceCount'] / stats['totalEntries'] * 100:.1f}% |",
        "",
        "---",
        "",
        f"## 2. 优先级 P0：低置信度待人工拍板清单（`confidence < 0.85`，共 {len(low_conf)} 条）",
        "",
    ]

    if not low_conf:
        lines.append("无。")
    else:
        lines.append("| ID | 角色/形态 | `formTag` | 拟关联 `entityId` | 拟选 `packId` / `fallback` | 置信度 | 仓库候选包与人工决策建议 |")
        lines.append("| --- | --- | --- | --- | --- | ---: | --- |")
        for e in sorted(low_conf, key=lambda x: (x["confidence"], x["uids"][0])):
            eid = e["entityId"] or "null"
            pack_disp = (
                f"`{e['packId']}`"
                if e["packId"]
                else f"`null` → fb:`{e['fallbackPackId']}`"
            )
            detail = f"{e['coreName']}({e['formDetail']})" if e["formDetail"] else e["coreName"]
            note_parts = list(notes_by_entry_id.get(e["id"], []))
            if e["entityId"] and e["entityId"] in catalog["entities"]:
                act = catalog["entities"][e["entityId"]]["activePacks"]
                if len(act) > 1:
                    packs_summary = "; ".join(
                        f"`{p['packId']}`[{p['role']}:{p['stateLabel'] or '常规'}]" for p in act
                    )
                    note_parts.append(f"全可用包: {packs_summary}")
                sheets = pose_sheets.get(e["entityId"], [])
                if sheets:
                    note_parts.append(f"参考拼图: {', '.join(f'`{s}`' for s in sheets[:2])}")
            note_text = "；".join(note_parts) if note_parts else e["matchReason"]
            lines.append(
                f"| `{e['id']}` | {detail} | `{e['formTag']}` | `{eid}` | {pack_disp} | {e['confidence']:.2f} | {note_text} |"
            )

    lines.extend(
        [
            "",
            "---",
            "",
            f"## 3. 优先级 P1：世界书有形态但仓库缺专属立绘包（`fallback_only`，共 {len(fallback_only)} 条）",
            "",
            "以下条目已精确锁定 `entityId` 并明确设 `packId: null` + 非冗余 `fallbackPackId`，开播前可安全回退至本体/异格默认包，后续若游戏新增对应立绘再升级：",
            "",
            "| ID | 所属家族 | 核心名 / 形态 | `formTag` | `entityId` | `fallbackPackId` | 置信度 | 说明 |",
            "| --- | --- | --- | --- | --- | --- | ---: | --- |",
        ]
    )
    for e in sorted(fallback_only, key=lambda x: (x["familyName"], x["uids"][0])):
        detail = f"{e['coreName']}({e['formDetail']})" if e["formDetail"] else e["coreName"]
        note_text = "；".join(notes_by_entry_id.get(e["id"], [])) or e["matchReason"]
        lines.append(
            f"| `{e['id']}` | {e['familyName']} | {detail} | `{e['formTag']}` | `{e['entityId']}` | `{e['fallbackPackId']}` | {e['confidence']:.2f} | {note_text} |"
        )

    lines.extend(
        [
            "",
            "---",
            "",
            f"## 4. 优先级 P2：仓库全库无对应立绘实体（`unmatched`，共 {len(unmatched)} 条）",
            "",
        ]
    )

    by_reason: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in unmatched:
        by_reason[e["matchReason"]].append(e)

    reason_titles = {
        "endfield_not_in_ak_catalog": "4.1 终末地条目（`同终末地条目`，非方舟正传立绘库）",
        "collab_not_in_catalog": "4.2 联动角色（仓库无剧情 AVG 立绘包，如彩六小队等）",
        "no_entity_in_catalog": "4.3 其余未命中角色（无剧情 AVG 立绘包或需人工核对别名）",
    }
    for reason_key in ("endfield_not_in_ak_catalog", "collab_not_in_catalog", "no_entity_in_catalog"):
        group = by_reason.get(reason_key, [])
        if not group:
            continue
        lines.append(f"### {reason_titles.get(reason_key, reason_key)}（{len(group)} 条）")
        lines.append("")
        compact = "、".join(f"`{e['id']}` {e['coreName']}" for e in group)
        lines.append(compact)
        lines.append("")

    # 额外列出剩余非标准 reason
    for reason_key, group in sorted(by_reason.items()):
        if reason_key in reason_titles:
            continue
        lines.append(f"### 4.x `{reason_key}`（{len(group)} 条）")
        lines.append("")
        lines.append("、".join(f"`{e['id']}` {e['coreName']}" for e in group))
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def render_schema_s18_proposal(map_doc: dict[str, Any]) -> str:
    """生成拟写入 `docs/DATA_SCHEMAS.md` §18 的完整契约草案（含真实零正文元数据样例）。"""
    # 精选 4 类典型样例：常规、异格、缺失形态包回退、变格角色
    by_id = {e["id"]: e for e in map_doc["entries"]}
    sample_ids = [x for x in ("wb:48", "wb:297", "wb:589", "wb:790") if x in by_id]
    sample_entries = [by_id[x] for x in sample_ids]
    sample_payload = {
        "schemaVersion": 1,
        "versions": map_doc["versions"],
        "controlledFormTags": map_doc["controlledFormTags"],
        "uidReuseGuards": map_doc["uidReuseGuards"],
        "stats": map_doc["stats"],
        "entries": sample_entries,
    }
    sample_json = json.dumps(sample_payload, ensure_ascii=False, indent=2)

    return f"""# `docs/DATA_SCHEMAS.md` §18 草案：`worldbook_portrait_map.json`

> 契约状态：**草案待审（待人工抽检初稿后正式落盘 `data/generated/worldbook_portrait_map.json` 并写入 `docs/DATA_SCHEMAS.md` §18）**
> 目标消费方：Windows 主线 Wave 6C-1B（开播前依据用户已启用的世界书角色条目，自动锁定多形态立绘）与后续世界书形态切换面板。
> 零正文红线：**严禁包含任何世界书条目 `content` 正文或正文摘要**，仅允许保存条目元数据（`uid`、`comment`、版本号）及关联的 `entityId` / `packId` / `fallbackPackId` / `formTag`。

---

## 18. `worldbook_portrait_map.json`（多版本世界书 ↔ 角色立绘映射表，草案）

- 路径：`data/generated/worldbook_portrait_map.json`（初稿阶段暂驻 `reference/tagging_tasks/worldbook/draft_worldbook_portrait_map.json`）
- 生成脚本：`scripts/python/tagging/build_worldbook_portrait_map.py`
- 校验脚本：`scripts/python/tagging/validate_worldbook_portrait_map.py`

### 18.1 顶层结构

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | :---: | --- |
| `schemaVersion` | `1` | 是 | 契约版本号（固定整型 `1`） |
| `versions` | `string[]` | 是 | 覆盖的世界书版本号有序数组，当前为 `["v0.1","v0.2","v0.3","v0.4","v0.5"]` |
| `controlledFormTags` | `string[]` | 是 | 受控形态标签全集（11 枚举）：`常规 / 异格 / 升变 / 幼年 / 早年 / 巴别塔 / 898年 / 换装 / 战损 / 变格 / 异态` |
| `uidReuseGuards` | `UidReuseGuard[]` | 是 | 跨版本非角色 UID 复用为角色的护栏列表（如 `uid=465`/`839` 在 `v0.1` 为非角色条目，在 `v0.2+` 为角色条目）；运行时按 UID 命中前须先校验 `comment` 前缀或版本号 |
| `stats` | `object` | 是 | 汇总计数（`totalEntries` / `exactMatched` / `fallbackOnly` / `unmatched` / `lowConfidenceCount`） |
| `entries` | `WorldbookPortraitMapEntry[]` | 是 | 按最小 UID 升序排列的语义角色形态映射条目数组（2 空格缩进、末尾换行、无时间戳） |

### 18.2 条目字段（`WorldbookPortraitMapEntry`）

| 字段 | 类型 | 可空 | 规则与说明 |
| --- | --- | :---: | --- |
| `id` | `string` | 否 | 稳定条目主键，格式 `wb:<canonicalUid>`，全表唯一 |
| `entityId` | `string \\| null` | 是 | 已合流后的最终实体 ID（严格对齐 `character_catalog.json` + `character_entities.json` 合并结果）；全库无该角色立绘时为 `null` |
| `packId` | `string \\| null` | 是 | 该形态最匹配的**非冗余**立绘包 ID；**强约束：严禁指向 `character_states.json` 中带 `visualDuplicateOf` 的冗余包**；缺专属形态包或无实体时为 `null` |
| `fallbackPackId` | `string \\| null` | 是 | 当 `entityId != null && packId == null` 时必填，指向该实体最佳非冗余回退包（常规主包或对应异格包）；其余情况为 `null` |
| `formTag` | `enum` | 否 | 11 项受控简短形态标签之一：`常规` / `异格` / `升变` / `幼年` / `早年` / `巴别塔` / `898年` / `换装` / `战损` / `变格` / `异态` |
| `formDetail` | `string \\| null` | 是 | 细分形态词（如 `医疗` / `近卫` / `二异` / `斗士` / `黑蛇` / `雪原` / `简略本格` / `详细本格`）；无细分时为 `null` |
| `familyName` | `string` | 否 | 归并后的角色家族中文名（用于世界书切换面板将同一角色的本体/异格/幼年/变格聚拢展示） |
| `coreName` | `string` | 否 | 清洗括号互斥说明后的条目核心名 |
| `prefix` | `enum` | 否 | 最新版本世界书前缀：`[角色]` / `[联动角色]` / `[变格角色]` / `[支援机械]` |
| `versions` | `string[]` | 否 | 该条目出现过的版本号有序数组（非空，元素均属于顶层 `versions`） |
| `uidsByVersion` | `Record<string, number[]>` | 否 | 按版本号映射的 UID 数组，键集合与 `versions` 完全一致 |
| `uids` | `number[]` | 否 | 跨版本去重升序的历史 UID 集合 |
| `comments` | `string[]` | 否 | 跨版本去重后的历史 `comment` 集合（确保任意版本与微调版均可按 `comment` 或 `uid` 稳定命中） |
| `matchStatus` | `enum` | 否 | `"exact"`（精确命中 `entityId + packId`） / `"fallback_only"`（命中 `entityId`，`packId: null` 且有 `fallbackPackId`） / `"unmatched"`（`entityId: null, packId: null, fallbackPackId: null`） |
| `matchReason` | `string` | 否 | 机器可读的匹配/回退原因码 |
| `confidence` | `number` | 否 | `0.0`–`1.0` 匹配置信度；`< 0.85` 均进入人工审查清单 |
| `reviewStatus` | `enum` | 否 | `"auto"`（机器初稿） / `"verified"`（人工终审通过） |

### 18.3 运行时匹配优先级约定（供 Wave 6C-1B 参考）

1. 仅扫描当前聊天激活世界书中 `disable === false` 且 `comment` 具备角色前缀（`[角色]` / `[联动角色]` / `[变格角色]` / `[支援机械]`）的条目；
2. 优先按完整 `comment` 精确命中 `entries[].comments`；其次按清洗后的 `(coreName, formTag)` 命中；最后按 `uid` 命中（命 `uidReuseGuards` 中 UID 时必须校验 `comment` 前缀，防止 `v0.1` 误命中非角色条目）；
3. 命中条目若 `packId != null`，直接锁定 `entityId -> packId`；若 `packId == null && fallbackPackId != null`，回退锁定 `entityId -> fallbackPackId` 并记录缺形态包提示；若 `entityId == null` 则跳过不锁定。

### 18.4 JSON 结构样例（仅含元数据，零正文）

```json
{sample_json}
```
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建世界书 ↔ 角色立绘映射初稿与重点审查清单。")
    parser.add_argument("--worldbook-dir", type=Path, default=DEFAULT_WORLDBOOK_DIR)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG_PATH)
    parser.add_argument("--entities", type=Path, default=DEFAULT_ENTITIES_PATH)
    parser.add_argument("--names", type=Path, default=DEFAULT_NAMES_PATH)
    parser.add_argument("--states", type=Path, default=DEFAULT_STATES_PATH)
    parser.add_argument("--pose-manifest", type=Path, default=DEFAULT_POSE_MANIFEST_PATH)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    args = parser.parse_args(argv)

    version_files = resolve_default_version_files(args.worldbook_dir)
    diff_report = analyze_worldbooks(version_files)
    catalog = load_unified_catalog(
        catalog_path=args.catalog,
        entities_path=args.entities,
        names_path=args.names,
        states_path=args.states,
    )
    map_doc, notes_by_entry_id = build_worldbook_portrait_map(diff_report, catalog)
    pose_sheets = _load_pose_sheet_index(args.pose_manifest, catalog["allPacks"])

    args.out_dir.mkdir(parents=True, exist_ok=True)
    draft_path = args.out_dir / "draft_worldbook_portrait_map.json"
    review_path = args.out_dir / "worldbook_map_review_needed.md"
    schema_path = args.out_dir / "schema_s18_proposal.md"

    draft_path.write_text(
        json.dumps(map_doc, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    review_path.write_text(
        render_review_markdown(map_doc, notes_by_entry_id, catalog, pose_sheets),
        encoding="utf-8",
    )
    schema_path.write_text(
        render_schema_s18_proposal(map_doc),
        encoding="utf-8",
    )

    st = map_doc["stats"]
    print(
        f"[build_worldbook_portrait_map] ok: total={st['totalEntries']}, "
        f"exact={st['exactMatched']}, fallback_only={st['fallbackOnly']}, "
        f"unmatched={st['unmatched']}, low_conf(<0.85)={st['lowConfidenceCount']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
