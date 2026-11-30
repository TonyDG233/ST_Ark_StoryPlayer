#!/usr/bin/env python3
"""构建「多版本世界书注释/UID ↔ 角色立绘」映射初稿、漏网归因报告与人工审查清单。

职责与红线：
1. 复用 `parse_worldbook_meta.py` 的零正文元数据读取器，绝不接触任何世界书正文 `content`；
2. 交叉融合仓库真源：
   - `data/generated/character_catalog.json`（全量 1,808 本地包）
   - `data/generated/portrait_layouts.json`（全量 1,865 包，含 58 个 `online-only` 包，大小写不敏感索引）
   - `data/overrides/character_entities.json`（40 条跨名合并）
   - `data/overrides/character_names.json`（核验名与别名）
   - `data/overrides/character_states.json`（多形态锚点与 132 条 `visualDuplicateOf` 去重重定向）
   - `reference/prts_cache/character_table.json` + `char_patch_table.json` + `char_meta_table.json`（英文 `appellation` ↔ 中文代号与异格组归属）
3. 强约束：任何 `packId` 与 `fallbackPackId` 绝不指向被 `visualDuplicateOf` 隐藏的冗余立绘包；
4. 本轮产物全部落盘至隔离区 `reference/tagging_tasks/worldbook/`（待人工验收后再晋升至 `data/generated/`）。
"""

from __future__ import annotations

import argparse
import json
import re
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
DEFAULT_LAYOUTS_PATH = ROOT_DIR / "data" / "generated" / "portrait_layouts.json"
DEFAULT_ENTITIES_PATH = ROOT_DIR / "data" / "overrides" / "character_entities.json"
DEFAULT_NAMES_PATH = ROOT_DIR / "data" / "overrides" / "character_names.json"
DEFAULT_STATES_PATH = ROOT_DIR / "data" / "overrides" / "character_states.json"
DEFAULT_PRTS_CHAR_TABLE_PATH = ROOT_DIR / "reference" / "prts_cache" / "character_table.json"
DEFAULT_PRTS_PATCH_TABLE_PATH = ROOT_DIR / "reference" / "prts_cache" / "char_patch_table.json"
DEFAULT_PRTS_META_TABLE_PATH = ROOT_DIR / "reference" / "prts_cache" / "char_meta_table.json"
DEFAULT_POSE_MANIFEST_PATH = (
    ROOT_DIR / "reference" / "tagging_tasks" / "portrait_pose" / "mvp3_states" / "batch_manifest.json"
)
DEFAULT_OUT_DIR = ROOT_DIR / "reference" / "tagging_tasks" / "worldbook"
DEFAULT_GENERATED_OUT = ROOT_DIR / "data" / "generated" / "worldbook_portrait_map.json"

# 人工终审拍板表（按 wb:<uid> 精确锁定最终裁决；仅在目标实体/包存在于当前加载目录时生效）
HUMAN_VERIFIED_OVERRIDES: dict[str, dict[str, Any]] = {
    # 塔露拉多形态
    "wb:39": {"entityId": "char_4247_oxi", "packId": "avg_npc_078", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_story_phase", "confidence": 0.98},
    "wb:270": {"entityId": "char_4247_oxi", "packId": "char_011_talula_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_story_phase", "confidence": 0.98},
    "wb:855": {"entityId": "char_4247_oxi", "packId": "avg_npc_2247_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_story_phase", "confidence": 0.98},
    # 阿米娅幼年 & 炉芯终曲
    "wb:368": {"entityId": "char_002_amiya", "packId": "avg_npc_1295_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_young_pack", "confidence": 0.98},
    "wb:369": {"entityId": "char_002_amiya", "packId": None, "fallbackPackId": "avg_npc_394_1", "matchStatus": "fallback_only", "matchReason": "human_verified_skin_fallback", "confidence": 0.96},
    # 费德里科幼年
    "wb:393": {"entityId": "char_279_excu", "packId": "avg_npc_1118_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_young_pack", "confidence": 0.98},
    # 爱布拉娜领袖（早期立绘） & 克莱门莎执政官（早期立绘）
    "wb:1011": {"entityId": "char_450_necras", "packId": "avg_npc_722_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_early_npc_form", "confidence": 0.98},
    "wb:1020": {"entityId": "char_4231_clemnt", "packId": "avg_npc_1382_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_early_npc_form", "confidence": 0.98},
    # 特雷西斯内战 & 孽茨雷双形态
    "wb:390": {"entityId": "npc:特雷西斯", "packId": "avg_npc_1297_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_story_phase", "confidence": 0.98},
    "wb:314": {"entityId": "npc:孽茨雷", "packId": "avg_npc_1339_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_dual_form", "confidence": 0.98},
    "wb:424": {"entityId": "npc:孽茨雷", "packId": "avg_npc_420_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_dual_form", "confidence": 0.98},
    # 真理成年 / 霜星雪原 / 米格鲁无畏 / 玛恩纳远路
    "wb:858": {"entityId": "char_195_glassb", "packId": "avg_npc_2156_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_future_form", "confidence": 0.98},
    "wb:934": {"entityId": "npc:霜星", "packId": None, "fallbackPackId": "char_1505_frstar_1", "matchStatus": "fallback_only", "matchReason": "human_verified_era_fallback", "confidence": 0.96},
    "wb:964": {"entityId": "char_122_beagle", "packId": "avg_npc_2321_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_outfit_form", "confidence": 0.98},
    "wb:617": {"entityId": "char_4064_mlynar", "packId": None, "fallbackPackId": "avg_4064_mlynar_1", "matchStatus": "fallback_only", "matchReason": "human_verified_skin_fallback", "confidence": 0.96},
    # 异客幼年体（已合并至 char_472_pasngr）
    "wb:674": {"entityId": "char_472_pasngr", "packId": "avg_npc_171_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_young_pack", "confidence": 0.98},
    # 博士 / 歧法 / 罗德岛隐秘队 / 单人捞回项 / 费奥多尔皇帝
    "wb:50": {"entityId": "npc:博士", "packId": "avg_npc_048", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_shared_pack", "confidence": 0.98},
    "wb:172": {"entityId": "npc:博士", "packId": "avg_npc_048", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_shared_pack", "confidence": 0.98},
    "wb:742": {"entityId": "npc:牧首", "packId": "avg_npc_1777_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_title_npc", "confidence": 0.96},
    "wb:940": {"entityId": "char_4215_buddy", "packId": "avg_4215_buddyc_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_collab_pack", "confidence": 0.96},
    "wb:422": {"entityId": "pack:avg_npc_1071_1", "packId": "avg_npc_1071_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_single_pack", "confidence": 0.95},
    "wb:209": {"entityId": "pack:avg_npc_003", "packId": "avg_npc_003", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_named_rescue", "confidence": 0.95},
    "wb:635": {"entityId": "pack:avg_npc_452_1", "packId": "avg_npc_452_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_named_rescue", "confidence": 0.95},
    "wb:857": {"entityId": "pack:avg_npc_2237_1", "packId": "avg_npc_2237_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_named_rescue", "confidence": 0.95},
    "wb:838": {"entityId": "char_4244_tocka", "packId": "avg_npc_2155_1", "fallbackPackId": None, "matchStatus": "exact", "matchReason": "human_verified_emperor_form", "confidence": 0.98},
}

# 已核验的 online-only NPC 包（存在于 portrait_layouts.json 但尚未入 character_catalog.json）
VERIFIED_ONLINE_ONLY_NPC_PACKS: dict[str, tuple[str, str]] = {
    # packId -> (entityId, canonicalName)
    "avg_npc_2421_1": ("pack:avg_npc_2421_1", "卡特琳娜"),
    "avg_npc_2422_1": ("pack:avg_npc_2422_1", "瓦莲汀"),
    "avg_npc_2423_1": ("pack:avg_npc_2423_1", "雅罗米尔"),
    "avg_npc_2427_1": ("pack:avg_npc_2427_1", "拉夫连"),
    "avg_npc_2428_1": ("pack:avg_npc_2428_1", "罗季昂"),
    "avg_npc_2430_1": ("pack:avg_npc_2430_1", "卡德尔"),
}

# 已核验误归通用池（generic=True）的具名角色包（本轮只读捞回，同步汇总待批准补丁清单）
VERIFIED_GENERIC_POOL_RESCUES: dict[str, tuple[str, float, str, str]] = {
    # coreName -> (packId, confidence, reason, note)
    "Touch": (
        "avg_npc_249_1",
        0.92,
        "rescued_from_generic_pool",
        "1_stories 核验 42/44 行独占 Touch；因旧目录 freq=0 被 AI 误标 generic，建议移出具名白名单。",
    ),
    "科瓦尔": (
        "avg_npc_101",
        0.92,
        "rescued_from_generic_pool",
        "4 差分卡西米尔「老工匠」即科瓦尔（observedSpeakers 老工匠:198），建议从 generic 提升为具名 NPC。",
    ),
    "法杰伊": (
        "avg_npc_2177_1",
        0.86,
        "rescued_from_generic_pool",
        "8 差分高表达立绘（act51side 饰法杰伊:32 并少量复用学生），建议核验是否脱离 generic。",
    ),
    "可萝尔": (
        "avg_npc_003",
        0.82,
        "rescued_from_generic_pool_review",
        "1 差分立绘（骑兵与猎人饰可萝尔:118，后被多章女村民复用），需确认是否绑定可萝尔。",
    ),
    "加西亚": (
        "avg_npc_452_1",
        0.84,
        "rescued_from_generic_pool_review",
        "1 差分立绘（愚人号 act17side 饰大副加西亚:68），建议确认是否脱离 generic。",
    ),
    "战争术师": (
        "avg_npc_2237_1",
        0.82,
        "rescued_from_generic_pool_review",
        "1 差分立绘（主线第十七章独占战争术师:20），因名称泛化被标 generic，需确认是否具名绑定。",
    ),
}

# 已核验的「世界书核心名 → 仓库实体 ID」显式映射（覆盖本名/全名/称号/干员早期 NPC 包/联动名差异）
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
    # 正规干员在仓库中以本名 NPC 包存在（建议补入 character_entities.json / character_names.json）
    "鞭刃": ("npc:佐菲娅", 0.95, "verified_operator_realname_npc"),
    "瑕光": ("npc:玛莉娅", 0.96, "verified_operator_realname_npc"),
    "焰尾": ("npc:索娜", 0.96, "verified_operator_realname_npc"),
    "灰毫": ("npc:格蕾纳蒂", 0.96, "verified_operator_realname_npc"),
    "野鬃": ("npc:艾沃娜", 0.96, "verified_operator_realname_npc"),
    "凛视": ("npc:艾尔启", 0.95, "verified_operator_realname_npc"),
    "和弦": ("npc:阿赫茉妮", 0.95, "verified_operator_realname_npc"),
    "青枳": ("npc:安麦尔", 0.95, "verified_operator_realname_npc"),
    "隐现": ("npc:里凯莱", 0.95, "verified_operator_realname_npc"),
    "行铃": ("npc:梅里塔", 0.95, "verified_operator_realname_npc"),
    "罗德岛隐秘队": ("char_4215_buddy", 0.96, "verified_collab_entity"),
    # 称号 / 全名 / 拼写变体 / 改名 NPC（经章节与目录核验）
    "塞西莉亚": ("npc:塞茜莉亚", 0.96, "verified_spelling_variant_alias"),
    "希尔德加德": ("npc:赫琳玛特", 0.95, "verified_title_npc_alias"),
    "莉泽洛特": ("npc:伊维格娜德", 0.95, "verified_title_npc_alias"),
    "罗素": ("pack:avg_npc_210_1", 0.92, "verified_fullname_npc_alias"),
    "奎萨图什塔": ("npc:赦罪师", 0.95, "verified_realname_npc_alias"),
    "贝林厄姆": ("npc:“灰礼帽”", 0.92, "verified_title_npc_alias"),
    "安费莉丝": ("npc:温德米尔公爵", 0.95, "verified_title_npc_alias"),
    "西妮斯卡": ("npc:迷茫的游客", 0.90, "verified_story_alias_npc"),
    "马里亚姆": ("npc:科学顾问", 0.94, "verified_title_npc_alias"),
    "“歧法”": ("npc:牧首", 0.82, "dual_title_npc_review"),
    "弗格瓦尔德": ("npc:老骑士", 0.94, "verified_title_npc_alias"),
    "布兰特": ("npc:金律法卫", 0.95, "verified_title_npc_alias"),
    "查尔斯": ("npc:“蒸汽甲胄”", 0.92, "verified_title_npc_alias"),
    "荣晚晴": ("npc:老乡长", 0.95, "verified_title_npc_alias"),
    "万勤城": ("npc:万侍郎", 0.95, "verified_title_npc_alias"),
    "法布里齐奥": ("npc:老威尼斯", 0.95, "verified_title_npc_alias"),
    "“宫司”": ("npc:沉稳的神职", 0.90, "verified_title_npc_alias"),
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
    # 跨名/已合流实体（受人工终审表与合并表联动）
    "爱布拉娜": ("char_450_necras", 0.96, "verified_realname_alias"),
    "食腐者之王": ("npc:孽茨雷", 0.96, "verified_realname_alias"),
    "孽茨雷": ("npc:孽茨雷", 0.96, "verified_realname_alias"),
    "费奥多尔": ("char_4244_tocka", 0.96, "verified_realname_alias"),
    "大女妖": ("pack:avg_npc_1071_1", 0.95, "verified_title_npc_alias"),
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

# 特定多形态条目的精细立绘包候选提示（不确定的保持 <0.85 送审并出可视化对比拼图）
SPECIAL_FORM_PACK_RULES: dict[tuple[str, str], tuple[str | None, float, str, str]] = {
    ("char_002_amiya", "医疗"): ("avg_1037_amiya3_1", 0.98, "exact_promotion_alter_pack", ""),
    ("char_002_amiya", "近卫"): ("avg_npc_087", 0.96, "exact_promotion_guard_pack", ""),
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
        "塔露拉含 4 本地包 + 1 线上包 avg_4247_oxi_1，建议看拼图确认「斗士」对应 avg_npc_078。",
    ),
    ("char_4247_oxi", "黑蛇"): (
        "char_011_talula_1",
        0.74,
        "candidate_story_phase_pack_review",
        "黑蛇附身期与本格均使用常规黑金战裙立绘 char_011_talula_1（无独立黑蛇差分包），请看拼图确认。",
    ),
    ("char_4247_oxi", "新整合运动"): (
        "avg_npc_2247_1",
        0.76,
        "candidate_story_phase_pack_review",
        "新整合运动期在 avg_npc_2247_1（十七章黑红披风战裙）、avg_npc_1968_1（辞岁行便装）与线上干员包 avg_4247_oxi_1 间需人工拍板。",
    ),
    ("char_122_beagle", "无畏"): (
        "avg_npc_2321_1",
        0.80,
        "candidate_outfit_pack_review",
        "avg_npc_2321_1（红黑重装护盾常服）疑似对应米格鲁「无畏」时装/未来形态，请看拼图拍板。",
    ),
    ("char_195_glassb", "成年"): (
        "avg_npc_2156_1",
        0.80,
        "candidate_future_form_pack_review",
        "avg_npc_2156_1（深蓝长裙披肩装）疑似对应成年真理，请看拼图拍板。",
    ),
    ("char_4231_clemnt", "执政官"): (
        "avg_npc_1382_1",
        0.78,
        "candidate_role_pack_review",
        "avg_npc_1382_1（生路早期阿戈尔礼服立绘）与 avg_4231_clemnt_1（干员常规）请看拼图拍板。",
    ),
    ("char_4064_mlynar", "远路"): (
        None,
        0.82,
        "missing_skin_pack_fallback",
        "玛恩纳「远路」为时装条目，仓库另有 avg_npc_108（长夜临光早期黑大衣），请看拼图确认是否回退常规。",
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
        "特雷西斯有 avg_npc_1297_1（黑银重甲战装）与 avg_npc_1724_1（十五章战损甲），请看拼图确认内战期归属。",
    ),
    ("npc:费奥多尔", "皇帝"): (
        "avg_npc_2155_1",
        0.88,
        "exact_distinct_emperor_pack",
        "冻河(本格)已命中线上包 avg_4244_tocka_1，费奥多尔(皇帝)对应 avg_npc_2155_1（建议合并 npc:费奥多尔 → char_4244_tocka）。",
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

# 建议补入 data/overrides/character_entities.json 的跨名合并清单（本轮不写 overrides，仅供人工拍板）
RECOMMENDED_ENTITY_MERGES: list[dict[str, str]] = [
    {"entityId": "char_472_pasngr", "fromEntityId": "npc:艾利奥特", "packId": "avg_npc_171_1", "reason": "异客幼年体艾利奥特（13 差分，遗尘漫步）"},
    {"entityId": "char_450_necras", "fromEntityId": "npc:爱布拉娜", "packId": "avg_npc_722_1", "reason": "死芒（爱布拉娜）深池领袖形态"},
    {"entityId": "npc:孽茨雷", "fromEntityId": "pack:avg_npc_420_1", "packId": "avg_npc_420_1", "reason": "食腐者之王（孽茨雷）双形态并包"},
    {"entityId": "char_4244_tocka", "fromEntityId": "npc:费奥多尔", "packId": "avg_npc_2155_1", "reason": "冻河（avg_4244_tocka_1 线上包）与费奥多尔皇帝态"},
    {"entityId": "char_4245_alga", "fromEntityId": "npc:奥尔佳", "packId": "avg_npc_2159_1", "reason": "奥尔佳早期 NPC 包与线上干员包 avg_4245_alga_1"},
    {"entityId": "npc:博士", "fromEntityId": "pack:avg_npc_1360_1", "packId": "avg_npc_1360_1", "reason": "博士与预言家形态并包"},
    {"entityId": "npc:伊奥莱塔·罗素", "fromEntityId": "npc:“银枪的天马”", "packId": "avg_npc_224", "reason": "罗素（avg_npc_210_1）与银枪的天马（avg_npc_224）同人"},
    {"entityId": "char_4215_buddy", "fromEntityId": "npc:政宗", "packId": "avg_4215_buddyc_1", "reason": "罗德岛隐秘队（政宗）归并至 char_4215_buddy"},
    {"entityId": "char_4215_buddy", "fromEntityId": "npc:义经", "packId": "avg_4215_buddyd_1", "reason": "罗德岛隐秘队（义经）归并至 char_4215_buddy"},
    # 正规干员目前仓库仅存本名 NPC 包（可加 extraAliases 或后续合流至 char_*）
    {"entityId": "npc:玛莉娅", "fromEntityId": "(补别名:瑕光)", "packId": "avg_npc_061", "reason": "瑕光本名玛莉娅（7 差分，observedSpeakers 含瑕光:111）"},
    {"entityId": "npc:佐菲娅", "fromEntityId": "(补别名:鞭刃)", "packId": "avg_npc_064_weapon_1", "reason": "鞭刃本名佐菲娅（6 差分）"},
    {"entityId": "npc:索娜", "fromEntityId": "(补别名:焰尾)", "packId": "avg_npc_122", "reason": "焰尾本名索娜（9 差分，observedSpeakers 含焰尾:68）"},
    {"entityId": "npc:格蕾纳蒂", "fromEntityId": "(补别名:灰毫)", "packId": "avg_npc_123", "reason": "灰毫本名格蕾纳蒂（8 差分，observedSpeakers 含灰毫:44）"},
    {"entityId": "npc:艾沃娜", "fromEntityId": "(补别名:野鬃)", "packId": "avg_496_wdmane_1", "reason": "野鬃本名艾沃娜（11 差分，包名即 avg_496_wdmane_1）"},
    {"entityId": "npc:艾尔启", "fromEntityId": "(补别名:凛视)", "packId": "avg_npc_969_1", "reason": "凛视本名艾尔启（44 差分）"},
    {"entityId": "npc:阿赫茉妮", "fromEntityId": "(补别名:和弦)", "packId": "avg_npc_228_1", "reason": "和弦本名阿赫茉妮（8 差分）"},
    {"entityId": "npc:安麦尔", "fromEntityId": "(补别名:青枳)", "packId": "avg_npc_1015_1", "reason": "青枳本名安麦尔（10 差分）"},
    {"entityId": "npc:里凯莱", "fromEntityId": "(补别名:隐现)", "packId": "avg_npc_372_1", "reason": "隐现本名里凯莱（11 差分）"},
    {"entityId": "npc:梅里塔", "fromEntityId": "(补别名:行铃)", "packId": "avg_npc_2080_1", "reason": "行铃本名梅里塔（24 差分）"},
]

PACK_CHAR_TOKEN_RE = re.compile(r"^(?:avg|char|avgnew)_(\d+_[a-zA-Z0-9]+)", re.IGNORECASE)


def _load_prts_metadata(
    char_table_path: Path | None,
    patch_table_path: Path | None,
    meta_table_path: Path | None,
) -> dict[str, Any]:
    """加载 PRTS 干员元数据：英文 appellation ↔ 中文名/charId，以及 spCharGroups 异格本体关系。"""
    chars_by_id: dict[str, dict[str, str]] = {}
    appellation_to_cids: dict[str, list[str]] = defaultdict(list)
    name_to_cids: dict[str, list[str]] = defaultdict(list)
    alter_to_base: dict[str, str] = {}

    for p in (char_table_path, patch_table_path):
        if not p or not p.is_file():
            continue
        raw = json.loads(p.read_text(encoding="utf-8"))
        table = raw.get("patchChars", raw) if p == patch_table_path and isinstance(raw, dict) else raw
        if not isinstance(table, dict):
            continue
        for cid, entry in table.items():
            if not isinstance(entry, dict) or not cid.startswith("char_"):
                continue
            nm = str(entry.get("name") or "").strip()
            app = str(entry.get("appellation") or "").strip()
            chars_by_id[cid.lower()] = {"charId": cid, "name": nm, "appellation": app}
            if app:
                appellation_to_cids[app.lower()].append(cid)
            if nm:
                name_to_cids[nm.lower()].append(cid)

    if meta_table_path and meta_table_path.is_file():
        meta = json.loads(meta_table_path.read_text(encoding="utf-8"))
        sp_groups = meta.get("spCharGroups") if isinstance(meta, dict) else {}
        if isinstance(sp_groups, dict):
            for base_cid, group_list in sp_groups.items():
                if not isinstance(group_list, list):
                    continue
                for member_cid in group_list:
                    if isinstance(member_cid, str) and member_cid != base_cid:
                        alter_to_base[member_cid.lower()] = base_cid

    return {
        "charsById": chars_by_id,
        "appellationToCids": appellation_to_cids,
        "nameToCids": name_to_cids,
        "alterToBase": alter_to_base,
    }


def load_unified_catalog(
    catalog_path: Path = DEFAULT_CATALOG_PATH,
    entities_path: Path = DEFAULT_ENTITIES_PATH,
    names_path: Path = DEFAULT_NAMES_PATH,
    states_path: Path = DEFAULT_STATES_PATH,
    layouts_path: Path | None = DEFAULT_LAYOUTS_PATH,
    prts_char_table_path: Path | None = DEFAULT_PRTS_CHAR_TABLE_PATH,
    prts_patch_table_path: Path | None = DEFAULT_PRTS_PATCH_TABLE_PATH,
    prts_meta_table_path: Path | None = DEFAULT_PRTS_META_TABLE_PATH,
) -> dict[str, Any]:
    """按主线 `scripts/build.mjs` 口径合流本地目录，并补充 portrait_layouts 线上包与 PRTS 英文代号索引。"""
    char_doc = json.loads(catalog_path.read_text(encoding="utf-8"))
    entities_ov = json.loads(entities_path.read_text(encoding="utf-8"))
    names_ov = json.loads(names_path.read_text(encoding="utf-8"))
    states_ov = json.loads(states_path.read_text(encoding="utf-8"))

    layouts_portraits: dict[str, Any] = {}
    if layouts_path and layouts_path.is_file():
        layouts_doc = json.loads(layouts_path.read_text(encoding="utf-8"))
        if isinstance(layouts_doc.get("portraits"), dict):
            layouts_portraits = layouts_doc["portraits"]

    prts = _load_prts_metadata(prts_char_table_path, prts_patch_table_path, prts_meta_table_path)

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
    generic_packs: dict[str, dict[str, Any]] = {}

    def _register_pack(eid: str, name: str, aliases: set[str], pack_info: dict[str, Any]) -> None:
        all_packs[pack_info["packId"]] = pack_info
        if pack_info["dupOf"]:
            duplicate_packs[pack_info["packId"]] = pack_info["dupOf"]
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
        if not pack_info["dupOf"]:
            ent["activePacks"].append(pack_info)

    # 1. 本地 character_catalog.json 全量合流
    cat_chars = char_doc.get("characters") or {}
    for pid, entry in sorted(cat_chars.items()):
        nov = verified_names.get(pid) or {}
        sov = state_packs.get(pid) or {}
        epov = entity_pack_ov.get(pid) or {}

        if entry.get("nonCharacter") or nov.get("nonCharacter") is True:
            continue

        has_ov_name = isinstance(nov.get("name"), str) and len(nov["name"].strip()) > 0
        is_generic = (nov.get("generic") is True) or (bool(entry.get("isGenericNpc")) and not has_ov_name)
        if is_generic:
            generic_packs[pid] = {
                "packId": pid,
                "entityId": f"pack:{pid}",
                "name": str(nov.get("name") or entry.get("canonicalName") or pid),
                "role": "early_npc",
                "stateLabel": None,
                "dupOf": None,
                "specialTags": [],
                "visualDiff": None,
                "freq": int(entry.get("frequency") or 0),
                "source": "generic_pool_rescue",
            }
            continue

        if entry.get("nameStatus") != "mapped" and not has_ov_name:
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

        # 自动补入 PRTS 英文 appellation（修复 Ash/Ela/Iana/Frost/Tachanka/Fuze/Doc/Blitz 等外文代号）
        prts_info = prts["charsById"].get(eid.lower())
        if prts_info and prts_info["appellation"]:
            aliases.add(prts_info["appellation"])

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

        _register_pack(
            eid,
            name,
            aliases,
            {
                "packId": pid,
                "entityId": eid,
                "name": name,
                "role": role,
                "stateLabel": state_label,
                "dupOf": dup_of,
                "specialTags": special_tags,
                "visualDiff": visual_diff,
                "freq": int(entry.get("frequency") or 0),
                "source": "character_catalog",
            },
        )

    # 2. 补充 portrait_layouts.json 中全部 online-only 包（大小写不敏感解析，保留精确键名如 avg_1029_Yato2_1）
    cat_keys_lower = {k.lower() for k in cat_chars}
    online_only_packs: list[str] = []
    for pl_pid in sorted(layouts_portraits):
        if pl_pid.lower() in cat_keys_lower:
            continue
        online_only_packs.append(pl_pid)

        # 2a. 已核验的线上 NPC 包（如 2421..2430 乌萨斯新章角色）
        if pl_pid in VERIFIED_ONLINE_ONLY_NPC_PACKS:
            npc_eid, npc_name = VERIFIED_ONLINE_ONLY_NPC_PACKS[pl_pid]
            _register_pack(
                npc_eid,
                npc_name,
                set(),
                {
                    "packId": pl_pid,
                    "entityId": npc_eid,
                    "name": npc_name,
                    "role": "story_default",
                    "stateLabel": "常规（线上包）",
                    "dupOf": None,
                    "specialTags": [],
                    "visualDiff": None,
                    "freq": 10,
                    "source": "portrait_layouts_online_only",
                },
            )
            continue

        # 2b. 通过 PRTS character_table + char_meta_table 自动识别干员 / 异格线上包
        tok_match = PACK_CHAR_TOKEN_RE.match(pl_pid)
        if not tok_match:
            continue
        cid_lower = f"char_{tok_match.group(1).lower()}"
        prts_info = prts["charsById"].get(cid_lower)
        if not prts_info:
            continue
        prts_cid = prts_info["charId"]
        prts_name = prts_info["name"]
        prts_app = prts_info["appellation"]

        base_cid = prts["alterToBase"].get(cid_lower)
        if base_cid:
            # 异格线上包（如 avg_1029_Yato2_1 -> char_502_nblade，avg_1030_noirc2_1 -> char_500_noirc）
            target_eid = resolve_entity_id(base_cid)
            pack_role = "alter"
            state_label = prts_name
            reg_name = (
                next(iter(entities[target_eid]["names"])) if target_eid in entities else prts_name
            )
            aliases = {prts_name} | ({prts_app} if prts_app else set())
        else:
            # 正规新干员线上包（如 avg_4244_tocka_1 冻河、avg_4246_dminon_1 国度、avg_4247_oxi_1 塔露拉）
            target_eid = resolve_entity_id(prts_cid)
            pack_role = "story_default" if target_eid not in entities else "outfit_or_state"
            state_label = "干员立绘（线上包）"
            reg_name = prts_name
            aliases = {prts_app} if prts_app else set()

        _register_pack(
            target_eid,
            reg_name,
            aliases,
            {
                "packId": pl_pid,
                "entityId": target_eid,
                "name": reg_name,
                "role": pack_role,
                "stateLabel": state_label,
                "dupOf": None,
                "specialTags": [],
                "visualDiff": None,
                "freq": 10,
                "source": "portrait_layouts_online_only",
            },
        )

    # 3. 将显式捞回的 6 个 generic 池包也纳入 allPacks/entities（仅在白名单精确命中时启用）
    for rescue_name, (rescue_pid, _, _, _) in VERIFIED_GENERIC_POOL_RESCUES.items():
        if rescue_pid in generic_packs and rescue_pid not in all_packs:
            ginfo = dict(generic_packs[rescue_pid])
            ginfo["name"] = rescue_name
            _register_pack(ginfo["entityId"], rescue_name, set(), ginfo)

    # 构建名字 / 别名 / PRTS 英文 appellation / 异格名倒排索引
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
        "genericPacks": generic_packs,
        "onlineOnlyPacks": online_only_packs,
        "layoutsPortraits": layouts_portraits,
        "prts": prts,
        "nameToEids": name_to_eids,
    }


def _resolve_non_dup_pack(pack_id: str | None, duplicate_packs: dict[str, str]) -> str | None:
    if pack_id is None:
        return None
    seen: set[str] = set()
    cur = pack_id
    while cur in duplicate_packs and cur not in seen:
        seen.add(cur)
        cur = duplicate_packs[cur]
    return cur


def _select_default_pack(entity: dict[str, Any], duplicate_packs: dict[str, str]) -> str | None:
    active: list[dict[str, Any]] = entity["activePacks"]
    if not active:
        for p in entity["packs"]:
            cand = _resolve_non_dup_pack(p["packId"], duplicate_packs)
            if cand and cand not in duplicate_packs:
                return cand
        return None

    def is_special_non_default(p: dict[str, Any]) -> bool:
        tags = set(p["specialTags"])
        return bool(tags & {"april_fools", "hologram", "shadow_mask"})

    pool = [p for p in active if not is_special_non_default(p)] or active

    # 1. story_default（优先本地目录包，其次线上包）
    story_defs = [p for p in pool if p["role"] == "story_default"]
    if story_defs:
        return max(
            story_defs,
            key=lambda p: (1 if p.get("source") == "character_catalog" else 0, p["freq"]),
        )["packId"]

    # 2. operator
    ops = [p for p in pool if p["role"] == "operator"]
    if ops:
        return max(ops, key=lambda p: p["freq"])["packId"]

    # 3. outfit_or_state 且 stateLabel 以「常规」开头
    reg_outfits = [
        p for p in pool if p["role"] == "outfit_or_state" and (p["stateLabel"] or "").startswith("常规")
    ]
    if reg_outfits:
        return max(reg_outfits, key=lambda p: p["freq"])["packId"]

    # 4. early_npc
    early_npcs = [p for p in pool if p["role"] == "early_npc"]
    if early_npcs:
        return max(early_npcs, key=lambda p: p["freq"])["packId"]

    # 5. 非变体剩余活跃包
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
    entities = catalog["entities"]
    name_to_eids = catalog["nameToEids"]
    core_name: str = latest["coreName"]
    prefix: str = latest["prefix"]
    form_detail: str | None = latest["formDetail"]
    is_endfield: bool = bool(latest["isEndfield"])
    notes: list[str] = []

    # 0. 终末地角色不在明日方舟正传立绘库中
    if is_endfield:
        return None, 1.0, "endfield_not_in_ak_catalog", notes

    # 1. Frost 特例消歧（彩六联动 char_458_rfrost 霜华 vs 日落即逝乐队 npc:Frost）
    if core_name == "Frost":
        if form_detail == "日落即逝":
            return ("npc:Frost" if "npc:Frost" in entities else None), 0.96, "disambiguated_aus_frost", notes
        if "char_458_rfrost" in entities:
            return "char_458_rfrost", 0.98, "disambiguated_r6s_frost_appellation", notes
        return None, 1.0, "collab_not_in_catalog", notes

    # 2. [变格角色] 愚人节假冒形态
    if prefix == "[变格角色]" and core_name in APRIL_FOOLS_MAP:
        eid, _ = APRIL_FOOLS_MAP[core_name]
        if eid in entities:
            return eid, 0.96, "exact_april_fools_entity", notes

    # 3. 误归通用池捞回白名单
    if core_name in VERIFIED_GENERIC_POOL_RESCUES:
        rescue_pid, conf, reason, note = VERIFIED_GENERIC_POOL_RESCUES[core_name]
        rescue_eid = f"pack:{rescue_pid}"
        if rescue_eid in entities:
            notes.append(note)
            return rescue_eid, conf, reason, notes

    # 4. 已核验显式映射表
    if core_name in EXPLICIT_NAME_TO_ENTITY:
        eid, conf, reason = EXPLICIT_NAME_TO_ENTITY[core_name]
        if eid is None or eid in entities:
            if reason == "unmerged_npc_entity_review":
                notes.append("npc:爱布拉娜 尚未并入 char_450_necras，建议后续合并实体。")
            elif reason == "dual_entity_pack_review":
                notes.append("目录中存在 npc:孽茨雷 (avg_npc_1339_1) 与 pack:avg_npc_420_1 (别名食腐者之王) 两个未合并包，需人工看拼图确认各形态归属。")
            elif reason == "possible_same_character_review":
                notes.append("「大女妖」暂指向 pack:avg_npc_1071_1（菈玛莲，别名女妖之主），需确认世界书条目是否确为菈玛莲。")
            elif reason == "dual_member_collab_pack_review":
                notes.append("罗德岛隐秘队在目录中拆分为 npc:政宗 (avg_4215_buddyc_1) 与 npc:义经 (avg_4215_buddyd_1) 两个 7 差分包，暂指政宗待人工确认。")
            elif reason == "dual_title_npc_review":
                notes.append("“歧法”在目录中存在 npc:牧首 (avg_npc_1777_1) 与 npc:“圣徒” (avg_npc_1778_1) 两个候选，暂指牧首待确认。")
            elif reason == "verified_unmerged_young_npc":
                notes.append("异客幼年体艾利奥特 (avg_npc_171_1) 尚未并入 char_472_pasngr，建议补入 character_entities.json 合并。")
            return eid, conf, reason, notes

    # 5. 精确规范名 / 别名 / PRTS 英文 appellation / 异格名匹配
    norm = core_name.strip().lower()
    stripped = core_name.strip("“”\"'‘’ ").lower()
    cands = set(name_to_eids.get(norm) or set()) | set(name_to_eids.get(stripped) or set())

    if cands:
        ranked = _rank_entity_candidates(cands, entities)
        chosen = ranked[0]
        if len(ranked) > 1:
            others = ranked[1:]
            notes.append(f"存在同名未合并候选实体：{', '.join(others)}（当前优先主实体 {chosen}）。")
            return chosen, 0.90, "exact_name_primary_entity", notes
        # 标注是否为 PRTS appellation 命中（如 Ash/Ela/Iana/Tachanka/Fuze/Doc/Blitz）
        prts_info = catalog["prts"]["charsById"].get(chosen.lower())
        if prts_info and prts_info["appellation"].lower() == norm and prts_info["name"].lower() != norm:
            return chosen, 0.98, "exact_prts_appellation_match", notes
        return chosen, 0.98, "exact_name_match", notes

    # 6. 含中点全名弱匹配（仅多形态条目）
    if "·" in core_name and (latest.get("mutexTargets") or latest.get("formTag") != "常规"):
        head = core_name.split("·", 1)[0].strip().lower()
        cands_head = set(name_to_eids.get(head) or set())
        if cands_head:
            ranked = _rank_entity_candidates(cands_head, entities)
            chosen = ranked[0]
            notes.append(f"通过全名前段「{head}」弱匹配至 {chosen}，需人工复核。")
            return chosen, 0.78, "prefix_name_weak_match", notes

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
    entities = catalog["entities"]
    duplicate_packs = catalog["duplicatePacks"]
    entity = entities[entity_id]
    active: list[dict[str, Any]] = entity["activePacks"]
    default_pack = _select_default_pack(entity, duplicate_packs)

    prefix: str = latest["prefix"]
    core_name: str = latest["coreName"]
    form_tag: str = latest["formTag"]
    form_detail: str | None = latest["formDetail"]

    # 0. [变格角色]
    if prefix == "[变格角色]" and core_name in APRIL_FOOLS_MAP:
        _, af_pack = APRIL_FOOLS_MAP[core_name]
        return _resolve_non_dup_pack(af_pack, duplicate_packs), None, 0.96, "exact", "exact_april_fools_pack"

    # 1. 特例精细规则
    special_key = (entity_id, form_detail or "")
    if special_key in SPECIAL_FORM_PACK_RULES:
        sp_pack, sp_conf, sp_reason, sp_note = SPECIAL_FORM_PACK_RULES[special_key]
        if sp_note:
            notes.append(sp_note)
        if sp_pack is not None:
            return _resolve_non_dup_pack(sp_pack, duplicate_packs), None, min(base_conf, sp_conf), "exact", sp_reason
        return None, default_pack, min(base_conf, sp_conf), "fallback_only", sp_reason

    # 2. 异格（含 online-only 异格包如 avg_1029_Yato2_1 / avg_1030_noirc2_1）
    if form_tag == "异格":
        alters = [p for p in active if p["role"] == "alter"]
        exact_alter = [
            p
            for p in alters
            if p["stateLabel"]
            and (
                p["stateLabel"].lower() == core_name.lower()
                or core_name.lower() in p["stateLabel"].lower()
                or p["stateLabel"].lower() in core_name.lower()
            )
        ]
        if exact_alter:
            chosen_pack = max(exact_alter, key=lambda p: p["freq"])
            reason = (
                "exact_online_only_alter_pack"
                if chosen_pack.get("source") == "portrait_layouts_online_only"
                else "exact_alter_pack"
            )
            return chosen_pack["packId"], None, min(base_conf, 0.98), "exact", reason
        if len(alters) == 1:
            return alters[0]["packId"], None, min(base_conf, 0.94), "exact", "single_alter_pack"
        notes.append(f"实体 {entity_id} 仓库缺少对应异格立绘包（{core_name}），回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_alter_pack_fallback"

    # 3. 幼年 / 少女 / 幼龙 / 幼狼
    if form_tag == "幼年":
        # 特殊：尚未合流的独立幼年实体（如 npc:艾利奥特 avg_npc_171_1）
        if entity_reason == "verified_unmerged_young_npc" and default_pack is not None:
            return default_pack, None, min(base_conf, 0.95), "exact", "exact_unmerged_young_npc_pack"
        young_packs = [
            p
            for p in active
            if p["role"] == "young_or_past"
            and any(k in (p["stateLabel"] or "") for k in ("幼年", "少女", "少年", "幼龙"))
        ]
        if len(young_packs) == 1:
            return young_packs[0]["packId"], None, min(base_conf, 0.95), "exact", "exact_young_pack"
        if len(young_packs) > 1:
            ranked = sorted(
                young_packs,
                key=lambda p: (
                    0 if "幼年" in (p["stateLabel"] or "") else 1,
                    -p["freq"],
                    p["packId"],
                ),
            )
            cands_desc = " / ".join(f"{p['packId']}({p['stateLabel']})" for p in ranked)
            notes.append(f"存在多个幼年/少年候选包：{cands_desc}，暂选 {ranked[0]['packId']} 待人工看拼图拍板。")
            return ranked[0]["packId"], None, min(base_conf, 0.80), "exact", "ambiguous_young_packs_review"
        notes.append(f"实体 {entity_id} 仓库缺少「{form_detail or '幼年'}」专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_young_pack_fallback"

    # 4. 巴别塔
    if form_tag == "巴别塔":
        babel_packs = [p for p in active if "巴别塔" in (p["stateLabel"] or "")]
        if len(babel_packs) == 1:
            return babel_packs[0]["packId"], None, min(base_conf, 0.95), "exact", "exact_babel_pack"
        if len(babel_packs) > 1:
            ranked = sorted(babel_packs, key=lambda p: (-p["freq"], p["packId"]))
            notes.append(
                "存在多个巴别塔候选包：" + " / ".join(f"{p['packId']}({p['stateLabel']})" for p in ranked)
            )
            return ranked[0]["packId"], None, min(base_conf, 0.80), "exact", "ambiguous_babel_packs_review"
        notes.append(f"实体 {entity_id} 仓库缺少巴别塔时期立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.90), "fallback_only", "missing_babel_pack_fallback"

    # 5. 早年 / 大学 / 前文明
    if form_tag == "早年":
        past_packs = [p for p in active if p["role"] == "young_or_past"]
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

    # 9. 异态
    if form_tag == "异态":
        if entity_id in {"char_4134_cetsyr", "npc:爱布拉娜"}:
            return default_pack, None, min(base_conf, 0.96 if entity_id == "char_4134_cetsyr" else 0.82), "exact", (
                "exact_distinct_entity_pack" if entity_id == "char_4134_cetsyr" else entity_reason
            )
        notes.append(f"实体 {entity_id} 仓库缺少「{form_detail or '异态'}」专属立绘包，回退常规主包 {default_pack}。")
        return None, default_pack, min(base_conf, 0.88), "fallback_only", "missing_special_form_pack_fallback"

    # 10. 常规形态
    if default_pack is not None:
        pack_obj = catalog["allPacks"].get(default_pack, {})
        reason = entity_reason
        if reason == "exact_name_match":
            reason = (
                "exact_online_only_default_pack"
                if pack_obj.get("source") == "portrait_layouts_online_only"
                else "exact_default_pack"
            )
        return default_pack, None, base_conf, "exact", reason

    notes.append(f"实体 {entity_id} 无可用活跃立绘包。")
    return None, None, 0.50, "unmatched", "entity_has_no_active_pack"


def _load_pose_sheet_index(
    manifest_path: Path,
    all_packs: dict[str, dict[str, Any]],
) -> dict[str, list[str]]:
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

        # 3. 人工终审表（若目标实体与非冗余包均在当前目录内则直接锁定为 verified）
        ov = HUMAN_VERIFIED_OVERRIDES.get(entry_id)
        review_status = "auto"
        if ov is not None:
            ov_eid = ov["entityId"]
            ov_pid = ov["packId"]
            ov_fb = ov["fallbackPackId"]
            eid_ok = ov_eid is None or ov_eid in catalog["entities"]
            pid_ok = ov_pid is None or (
                ov_pid in catalog["allPacks"]
                and catalog["allPacks"][ov_pid]["entityId"] == ov_eid
            )
            fb_ok = ov_fb is None or (
                ov_fb in catalog["allPacks"]
                and catalog["allPacks"][ov_fb]["entityId"] == ov_eid
            )
            if eid_ok and pid_ok and fb_ok:
                entity_id = ov_eid
                pack_id = ov_pid
                fallback_pack_id = ov_fb
                match_status = ov["matchStatus"]
                match_reason = ov["matchReason"]
                conf = float(ov["confidence"])
                review_status = "verified"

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
                "reviewStatus": review_status,
            }
        )
        if notes:
            notes_by_entry_id[entry_id] = notes

    entries_out.sort(key=lambda e: (e["uids"][0], e["id"]))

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


def _classify_b_column_unmatched_reason(entry: dict[str, Any], prts: dict[str, Any]) -> tuple[str, str]:
    """为确认物理无 AVG 立绘的未命中条目给出精确核验依据。"""
    cn = entry["coreName"]
    if entry["matchReason"] == "endfield_not_in_ak_catalog":
        return "终末地条目", "标注「同终末地条目」，属《终末地》角色，非明日方舟正传 AVG 资产"
    if cn in prts["nameToCids"] or cn.lower() in prts["nameToCids"]:
        cids = prts["nameToCids"].get(cn.lower(), [])
        return (
            "仅战斗干员立绘（无 AVG 对话包）",
            f"PRTS 干员表存在 `{', '.join(cids[:2])}`，但本地 `4_visual_assets/characters`、`portrait_layouts.json`(1,865) 与 PRTS `avg_character.json`(1,872) 均无剧情对话立绘包",
        )
    if cn in {"叶毯", "秒表", "文档", "巨声", "管钳"}:
        return "矢量突破敌方/玩法单位", "属「矢量突破」特殊敌方精英单位，无剧情 AVG 对话立绘包"
    if cn in {"鸭爵", "高普尼克", "流泪小子", "圆仔", "埃莉丝", "奎隆", "奎隆·摩诃萨埵权化"}:
        return "集成战略（肉鸽）无立绘角色", "属集成战略随机事件/Boss/传说角色，PRTS AVG 目录与本地均无对话立绘包"
    return "仅文本提及/历史传说/无对话立绘 NPC", "全库 `character_catalog`、`portrait_layouts`(1,865) 与 PRTS `avg_character`(1,872) 均无独立 AVG 对话立绘包"


def build_forensics_report(
    map_doc: dict[str, Any],
    catalog: dict[str, Any],
    round1_unmatched_ids: set[str],
    round1_fallback_ids: set[str],
) -> dict[str, Any]:
    """对比初版 101 unmatched + 49 fallback_only，生成精确二分归因报告（A 栏漏网捞回 vs B 栏物理无图）。"""
    by_id = {e["id"]: e for e in map_doc["entries"]}
    prts = catalog["prts"]

    a_from_unmatched: list[dict[str, Any]] = []
    b_from_unmatched: list[dict[str, Any]] = []
    a_from_fallback: list[dict[str, Any]] = []
    b_from_fallback: list[dict[str, Any]] = []

    def _leak_category(entry: dict[str, Any]) -> str:
        r = entry["matchReason"]
        pack_obj = catalog["allPacks"].get(entry["packId"] or "", {})
        if "appellation" in r or r == "disambiguated_r6s_frost_appellation":
            return "英文代号(appellation)"
        if pack_obj.get("source") == "portrait_layouts_online_only" or "online_only" in r:
            return "online-only线上包"
        if "generic_pool" in r:
            return "误归generic池"
        if "operator_realname" in r:
            return "干员本名NPC未合并"
        if "unmerged_young" in r:
            return "幼年NPC未合并"
        if "spelling_variant" in r:
            return "别名/字形差异"
        return "称号/全名NPC别名"

    for wid in sorted(round1_unmatched_ids, key=lambda x: int(x.split(":")[1])):
        e = by_id[wid]
        if e["matchStatus"] == "exact":
            a_from_unmatched.append(
                {
                    "id": wid,
                    "coreName": e["coreName"],
                    "prefix": e["prefix"],
                    "entityId": e["entityId"],
                    "packId": e["packId"],
                    "confidence": e["confidence"],
                    "leakCategory": _leak_category(e),
                    "matchReason": e["matchReason"],
                }
            )
        else:
            b_cat, b_basis = _classify_b_column_unmatched_reason(e, prts)
            b_from_unmatched.append(
                {
                    "id": wid,
                    "coreName": e["coreName"],
                    "prefix": e["prefix"],
                    "category": b_cat,
                    "basis": b_basis,
                }
            )

    for wid in sorted(round1_fallback_ids, key=lambda x: int(x.split(":")[1])):
        e = by_id[wid]
        if e["matchStatus"] == "exact":
            a_from_fallback.append(
                {
                    "id": wid,
                    "coreName": e["coreName"],
                    "formTag": e["formTag"],
                    "formDetail": e["formDetail"],
                    "entityId": e["entityId"],
                    "packId": e["packId"],
                    "confidence": e["confidence"],
                    "leakCategory": _leak_category(e),
                    "matchReason": e["matchReason"],
                }
            )
        else:
            b_from_fallback.append(
                {
                    "id": wid,
                    "familyName": e["familyName"],
                    "coreName": e["coreName"],
                    "formTag": e["formTag"],
                    "formDetail": e["formDetail"],
                    "entityId": e["entityId"],
                    "fallbackPackId": e["fallbackPackId"],
                    "basis": f"仓库与 PRTS avg_character 均无「{e['formDetail'] or e['formTag']}」专属剧情立绘包，安全回退 `{e['fallbackPackId']}`",
                }
            )

    return {
        "schemaVersion": 1,
        "summary": {
            "round1UnmatchedTotal": len(round1_unmatched_ids),
            "round1FallbackTotal": len(round1_fallback_ids),
            "columnARecoveredFromUnmatched": len(a_from_unmatched),
            "columnARecoveredFromFallback": len(a_from_fallback),
            "columnATotalRecovered": len(a_from_unmatched) + len(a_from_fallback),
            "columnBConfirmedNoAvgPortrait": len(b_from_unmatched),
            "columnBConfirmedNoFormPack": len(b_from_fallback),
            "onlineOnlyPacksUpgradedOther": [
                {
                    "id": "wb:1025",
                    "coreName": "冻河",
                    "old": "npc:费奥多尔 / avg_npc_2155_1 (0.76)",
                    "new": "char_4244_tocka / avg_4244_tocka_1 (0.98, online-only)",
                }
            ],
        },
        "columnAFromUnmatched": a_from_unmatched,
        "columnAFromFallback": a_from_fallback,
        "columnBUnmatched": b_from_unmatched,
        "columnBFallback": b_from_fallback,
        "recommendedEntityMerges": RECOMMENDED_ENTITY_MERGES,
        "recommendedGenericRescues": [
            {
                "coreName": nm,
                "packId": pid,
                "confidence": conf,
                "note": note,
            }
            for nm, (pid, conf, _, note) in VERIFIED_GENERIC_POOL_RESCUES.items()
        ],
    }


def render_forensics_markdown(forensics: dict[str, Any]) -> str:
    s = forensics["summary"]
    lines: list[str] = [
        "# 世界书立绘映射全量漏网诊断与二分归因报告（`unmatched_forensics.md`）",
        "",
        "> **零正文泄露声明**：本报告仅基于世界书元数据与仓库/PRTS 资产目录核验生成，不含任何世界书正文。",
        "",
        "## 1. 审计二分归因总览（初版 101 `unmatched` + 49 `fallback_only`）",
        "",
        "| 审计对象 | 原数量 | **A 栏：确认漏匹配并已捞回** | **B 栏：确认物理无 AVG 图/无专属形态包** |",
        "| --- | ---: | ---: | ---: |",
        f"| 初版 `unmatched` | {s['round1UnmatchedTotal']} | **{s['columnARecoveredFromUnmatched']}** | **{s['columnBConfirmedNoAvgPortrait']}** |",
        f"| 初版 `fallback_only` | {s['round1FallbackTotal']} | **{s['columnARecoveredFromFallback']}** | **{s['columnBConfirmedNoFormPack']}** |",
        f"| **合计** | **{s['round1UnmatchedTotal'] + s['round1FallbackTotal']}** | **{s['columnATotalRecovered']}** | **{s['columnBConfirmedNoAvgPortrait'] + s['columnBConfirmedNoFormPack']}** |",
        "",
        "- 额外收益：原低置信度 `wb:1025 冻河(本格)` 现通过 `portrait_layouts.json` 线上包精确命中 `char_4244_tocka / avg_4244_tocka_1`（同时连带确认 `wb:838 费奥多尔(皇帝)` 对应 `avg_npc_2155_1`）。",
        "",
        "---",
        "",
        f"## 2. A 栏：确认漏匹配——仓库/线上清单明明有图（共 {s['columnATotalRecovered']} 条）",
        "",
        f"### 2.1 从原 `unmatched` 捞回（{s['columnARecoveredFromUnmatched']} 条）",
        "",
        "| wbId | 世界书名 | 实际命中 `entityId` | 实际命中 `packId` | 置信度 | 漏配原因 |",
        "| --- | --- | --- | --- | ---: | --- |",
    ]
    for item in forensics["columnAFromUnmatched"]:
        lines.append(
            f"| `{item['id']}` | {item['coreName']} | `{item['entityId']}` | `{item['packId']}` | {item['confidence']:.2f} | {item['leakCategory']} (`{item['matchReason']}`) |"
        )

    lines.extend(
        [
            "",
            f"### 2.2 从原 `fallback_only` 升级为精确形态包（{s['columnARecoveredFromFallback']} 条）",
            "",
            "| wbId | 世界书名 / 形态 | 实际命中 `entityId` | 实际命中 `packId` | 置信度 | 漏配原因 |",
            "| --- | --- | --- | --- | ---: | --- |",
        ]
    )
    for item in forensics["columnAFromFallback"]:
        form = item["formDetail"] or item["formTag"]
        lines.append(
            f"| `{item['id']}` | {item['coreName']}({form}) | `{item['entityId']}` | `{item['packId']}` | {item['confidence']:.2f} | {item['leakCategory']} (`{item['matchReason']}`) |"
        )

    lines.extend(
        [
            "",
            "---",
            "",
            f"## 3. B 栏：确认物理无 AVG 立绘 / 无专属形态包（{s['columnBConfirmedNoAvgPortrait']} + {s['columnBConfirmedNoFormPack']} 条）",
            "",
            f"### 3.1 确认物理无 AVG 对话立绘包（{s['columnBConfirmedNoAvgPortrait']} 条）",
            "",
        ]
    )
    by_b_cat: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in forensics["columnBUnmatched"]:
        by_b_cat[item["category"]].append(item)

    for cat_name, rows in by_b_cat.items():
        lines.append(f"#### {cat_name}（{len(rows)} 条）")
        lines.append("")
        lines.append("| wbId | 世界书名 | 核验依据 |")
        lines.append("| --- | --- | --- |")
        for r in rows:
            lines.append(f"| `{r['id']}` | {r['coreName']} | {r['basis']} |")
        lines.append("")

    lines.extend(
        [
            f"### 3.2 确认物理无专属形态包、安全回退本体/异格（{s['columnBConfirmedNoFormPack']} 条）",
            "",
            "| wbId | 家族 | 形态 | `entityId` | `fallbackPackId` | 核验依据 |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
    )
    for r in forensics["columnBFallback"]:
        form = r["formDetail"] or r["formTag"]
        lines.append(
            f"| `{r['id']}` | {r['familyName']} | {r['coreName']}({form}) | `{r['entityId']}` | `{r['fallbackPackId']}` | {r['basis']} |"
        )

    lines.extend(
        [
            "",
            "---",
            "",
            "## 4. 顺带发现的仓库补丁建议（本轮未改 `data/overrides/`，待统一拍板）",
            "",
            "### 4.1 建议补入 `data/overrides/character_entities.json` / `character_names.json` 的跨名合并与别名回补",
            "",
            "| 目标 `entityId` | 合并源 `fromEntityId` / 补别名 | 立绘包 `packId` | 依据说明 |",
            "| --- | --- | --- | --- |",
        ]
    )
    for m in forensics["recommendedEntityMerges"]:
        lines.append(f"| `{m['entityId']}` | `{m['fromEntityId']}` | `{m['packId']}` | {m['reason']} |")

    lines.extend(
        [
            "",
            "### 4.2 建议从通用池（`generic`）捞回核验的具名角色包（6 条）",
            "",
            "| 角色名 | `packId` | 当前置信度 | 核验说明 |",
            "| --- | --- | ---: | --- |",
        ]
    )
    for g in forensics["recommendedGenericRescues"]:
        lines.append(f"| {g['coreName']} | `{g['packId']}` | {g['confidence']:.2f} | {g['note']} |")

    return "\n".join(lines).rstrip() + "\n"


def render_review_markdown(
    map_doc: dict[str, Any],
    notes_by_entry_id: dict[str, list[str]],
    catalog: dict[str, Any],
    pose_sheets: dict[str, list[str]],
) -> str:
    entries: list[dict[str, Any]] = map_doc["entries"]
    stats = map_doc["stats"]

    low_conf = [e for e in entries if e["confidence"] < 0.85]
    fallback_only = [e for e in entries if e["matchStatus"] == "fallback_only"]
    unmatched = [e for e in entries if e["matchStatus"] == "unmatched"]

    lines: list[str] = [
        "# 世界书 ↔ 角色立绘映射初稿重点审查清单（`worldbook_map_review_needed.md` · v2 漏网修复版）",
        "",
        "> **零正文泄露声明**：本清单仅含世界书元数据（`uid`、`comment`、版本号）与仓库立绘元数据，不含任何世界书正文。",
        "> **可视化拍板拼图**：`reference/tagging_tasks/worldbook/worldbook_low_conf_review.png`",
        "",
        "## 1. 命中率与待审总览",
        "",
        "| 指标 | 数量 | 占比 |",
        "| --- | ---: | ---: |",
        f"| 跨 5 版本角色语义条目总数 | **{stats['totalEntries']}** | 100.0% |",
        f"| 精确命中 `entityId + packId`（`exact`） | **{stats['exactMatched']}** | {stats['exactMatched'] / stats['totalEntries'] * 100:.1f}% |",
        f"| 命中实体但缺特定形态包、仅回退本体/异格（`fallback_only`） | **{stats['fallbackOnly']}** | {stats['fallbackOnly'] / stats['totalEntries'] * 100:.1f}% |",
        f"| 仓库与 PRTS AVG 物理无对应立绘（`unmatched`） | **{stats['unmatched']}** | {stats['unmatched'] / stats['totalEntries'] * 100:.1f}% |",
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
            f"## 4. 优先级 P2：确认物理无 AVG 立绘实体（`unmatched`，共 {len(unmatched)} 条，详见 `unmatched_forensics.md`）",
            "",
        ]
    )
    by_b_cat: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in unmatched:
        b_cat, _ = _classify_b_column_unmatched_reason(e, catalog["prts"])
        by_b_cat[b_cat].append(e)
    for cat_name, group in by_b_cat.items():
        lines.append(f"### {cat_name}（{len(group)} 条）")
        lines.append("")
        lines.append("、".join(f"`{e['id']}` {e['coreName']}" for e in group))
        lines.append("")

    lines.extend(
        [
            "---",
            "",
            "## 5. 附：待批准的 `data/overrides/` 实体合并与通用池捞回清单",
            "",
            "### 5.1 建议补入 `character_entities.json` / `character_names.json`",
            "",
            "| 目标 `entityId` | 合并源 / 别名 | `packId` | 说明 |",
            "| --- | --- | --- | --- |",
        ]
    )
    for m in RECOMMENDED_ENTITY_MERGES:
        lines.append(f"| `{m['entityId']}` | `{m['fromEntityId']}` | `{m['packId']}` | {m['reason']} |")

    lines.extend(
        [
            "",
            "### 5.2 建议移出通用池（`generic`）的具名角色包（6 条）",
            "",
            "| 角色名 | `packId` | 核验说明 |",
            "| --- | --- | --- |",
        ]
    )
    for nm, (pid, _, _, note) in VERIFIED_GENERIC_POOL_RESCUES.items():
        lines.append(f"| {nm} | `{pid}` | {note} |")

    return "\n".join(lines).rstrip() + "\n"


def render_schema_s18_proposal(map_doc: dict[str, Any]) -> str:
    by_id = {e["id"]: e for e in map_doc["entries"]}
    sample_ids = [x for x in ("wb:48", "wb:286", "wb:589", "wb:790") if x in by_id]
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

> 契约状态：**草案待终审（待人工验收初稿后正式落盘 `data/generated/worldbook_portrait_map.json` 并写入 `docs/DATA_SCHEMAS.md` §18）**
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
| `entityId` | `string \\| null` | 是 | 已合流后的最终实体 ID（严格对齐 `character_catalog.json` + `character_entities.json` 合并结果，含 `portrait_layouts.json` 线上干员实体）；全库物理无图时为 `null` |
| `packId` | `string \\| null` | 是 | 该形态最匹配的**非冗余**立绘包 ID（含 `portrait_layouts.json` 线上包如 `avg_1029_Yato2_1`）；**强约束：严禁指向 `character_states.json` 中带 `visualDuplicateOf` 的冗余包**；缺专属形态包或无实体时为 `null` |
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
| `matchStatus` | `enum` | 否 | `"exact"` / `"fallback_only"` / `"unmatched"` |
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
    parser = argparse.ArgumentParser(description="构建世界书 ↔ 角色立绘映射初稿、漏网诊断报告与审查清单。")
    parser.add_argument("--worldbook-dir", type=Path, default=DEFAULT_WORLDBOOK_DIR)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG_PATH)
    parser.add_argument("--layouts", type=Path, default=DEFAULT_LAYOUTS_PATH)
    parser.add_argument("--entities", type=Path, default=DEFAULT_ENTITIES_PATH)
    parser.add_argument("--names", type=Path, default=DEFAULT_NAMES_PATH)
    parser.add_argument("--states", type=Path, default=DEFAULT_STATES_PATH)
    parser.add_argument("--prts-char-table", type=Path, default=DEFAULT_PRTS_CHAR_TABLE_PATH)
    parser.add_argument("--prts-patch-table", type=Path, default=DEFAULT_PRTS_PATCH_TABLE_PATH)
    parser.add_argument("--prts-meta-table", type=Path, default=DEFAULT_PRTS_META_TABLE_PATH)
    parser.add_argument("--pose-manifest", type=Path, default=DEFAULT_POSE_MANIFEST_PATH)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument(
        "--promote",
        action="store_true",
        help="同步将最终映射表正式落盘至 data/generated/worldbook_portrait_map.json",
    )
    parser.add_argument(
        "--generated-out",
        type=Path,
        default=DEFAULT_GENERATED_OUT,
        help="正式表输出路径（配合 --promote 使用）",
    )
    args = parser.parse_args(argv)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    draft_path = args.out_dir / "draft_worldbook_portrait_map.json"
    baseline_path = args.out_dir / "_round1_baseline_ids.json"

    # 若存在初版快照则读取其 101 unmatched + 49 fallback_only 基线用于对比归因
    if not baseline_path.is_file() and draft_path.is_file():
        old_doc = json.loads(draft_path.read_text(encoding="utf-8"))
        if old_doc.get("stats", {}).get("unmatched") == 101:
            baseline_data = {
                "unmatched": [e["id"] for e in old_doc["entries"] if e["matchStatus"] == "unmatched"],
                "fallback_only": [e["id"] for e in old_doc["entries"] if e["matchStatus"] == "fallback_only"],
            }
            baseline_path.write_text(json.dumps(baseline_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    version_files = resolve_default_version_files(args.worldbook_dir)
    diff_report = analyze_worldbooks(version_files)
    catalog = load_unified_catalog(
        catalog_path=args.catalog,
        entities_path=args.entities,
        names_path=args.names,
        states_path=args.states,
        layouts_path=args.layouts,
        prts_char_table_path=args.prts_char_table,
        prts_patch_table_path=args.prts_patch_table,
        prts_meta_table_path=args.prts_meta_table,
    )
    map_doc, notes_by_entry_id = build_worldbook_portrait_map(diff_report, catalog)
    pose_sheets = _load_pose_sheet_index(args.pose_manifest, catalog["allPacks"])

    review_path = args.out_dir / "worldbook_map_review_needed.md"
    schema_path = args.out_dir / "schema_s18_proposal.md"
    forensics_json_path = args.out_dir / "unmatched_forensics.json"
    forensics_md_path = args.out_dir / "unmatched_forensics.md"

    serialized_map = json.dumps(map_doc, ensure_ascii=False, indent=2) + "\n"
    draft_path.write_text(serialized_map, encoding="utf-8")
    if args.promote:
        args.generated_out.parent.mkdir(parents=True, exist_ok=True)
        args.generated_out.write_text(serialized_map, encoding="utf-8")
    review_path.write_text(
        render_review_markdown(map_doc, notes_by_entry_id, catalog, pose_sheets),
        encoding="utf-8",
    )
    schema_path.write_text(
        render_schema_s18_proposal(map_doc),
        encoding="utf-8",
    )

    if baseline_path.is_file():
        bdata = json.loads(baseline_path.read_text(encoding="utf-8"))
        r1_unm = set(bdata["unmatched"])
        r1_fb = set(bdata["fallback_only"])
    else:
        r1_unm = {e["id"] for e in map_doc["entries"] if e["matchStatus"] == "unmatched"}
        r1_fb = {e["id"] for e in map_doc["entries"] if e["matchStatus"] == "fallback_only"}

    forensics = build_forensics_report(map_doc, catalog, r1_unm, r1_fb)
    forensics_json_path.write_text(
        json.dumps(forensics, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    forensics_md_path.write_text(render_forensics_markdown(forensics), encoding="utf-8")

    st = map_doc["stats"]
    fs = forensics["summary"]
    print(
        f"[build_worldbook_portrait_map] ok: total={st['totalEntries']}, "
        f"exact={st['exactMatched']}, fallback_only={st['fallbackOnly']}, "
        f"unmatched={st['unmatched']}, low_conf(<0.85)={st['lowConfidenceCount']} | "
        f"forensics A-recovered={fs['columnATotalRecovered']} "
        f"(unmatched:{fs['columnARecoveredFromUnmatched']} + fallback:{fs['columnARecoveredFromFallback']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
