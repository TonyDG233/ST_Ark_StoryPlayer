"""MVP-2 全量 unmapped 角色包核验与人工终审队列生成器（严守 spec §1.6）。

职责：
1. 读取 data/generated/{character_catalog,portrait_layouts}.json 与 data/overrides/character_names.json；
2. 按频次降序扫描全部 unmapped 包（486 包），区分：
   - already_overridden：已在 data/overrides/character_names.json 中落盘；
   - A_prts_verified：经 PRTS Wiki + 剧本主说话人 + 立绘差分数量交叉核验的高置信具名角色候选；
   - A_strong_clue：单一非泛用说话人高度集中、立绘差分丰富的具名候选（待 Tab 1 看图确认）；
   - B_non_character_or_creature_suspect：疑似非人形立绘 / 道具 / 源石结晶 / 生物群（§1.6 必看图终审）；
   - B_generic_or_multi：多角色复用基座 / 泛用路人 NPC / 低线索包（严禁自动标 generic:true，仅提供原型标签预填建议，待 Tab 1 人工终审）。
3. 生成确定性白名单检查文件 data/checks/unmapped_review_queue.json，供 scripts/calibrator/ Tab 1 直接接入；
   永不自动覆盖 data/overrides/character_names.json 中已有人工条目，绝不写入任何官方剧情台词正文。
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import sys
from typing import Any

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.story_titles import resolve_story_meta  # noqa: E402

DEFAULT_CHAR_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_PORTRAIT_LAYOUTS = Path("data/generated/portrait_layouts.json")
DEFAULT_NAME_OVERRIDES = Path("data/overrides/character_names.json")
DEFAULT_OUT_JSON = Path("data/checks/unmapped_review_queue.json")
DEFAULT_OUT_REPORT = Path("reference/tagging_tasks/reports/mvp2_unmapped_report.md")

# 经 PRTS Wiki 与剧本归属双重核验的 A 类高置信具名候选（只作为 Tab 1 一键填入候选，仍由人工终审确认）
PRTS_VERIFIED_CANDIDATES: dict[str, dict[str, Any]] = {
    "avg_npc_183": {
        "name": "达里奥",
        "aliases": ["大审判官达里奥", "大审判官", "Dario"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "伊比利亚大审判官达里奥（覆潮之下/愚人号）；3 张立绘差分，主说话人集中于达里奥本人。",
    },
    "avg_npc_356_1": {
        "name": "伊万杰利斯塔十一世",
        "aliases": ["教宗", "Evangelista XI"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "拉特兰现任教宗（吾导先路/众生行记/空想花庭）；13 张独立表情差分。",
    },
    "avg_npc_786_1": {
        "name": "睚",
        "aliases": ["山海众首领"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "炎国岁兽相关剧情角色（登临意/辞岁行）；14 张独立表情差分。",
    },
    "avg_npc_2225_1": {
        "name": "伊凡·图林",
        "aliases": ["图林"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "第十七章乌萨斯剧情核心角色（图林 / 伊凡·图林）；12 张独立表情差分。",
    },
    "avg_npc_103nc_1": {
        "name": "瑟奇亚克",
        "aliases": ["塑料骑士", "“塑料”瑟奇亚克"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "卡西米尔竞技骑士（红松林/长夜临光）；7 张独立表情差分。",
    },
    "avg_npc_785_1": {
        "name": "槐天裴",
        "aliases": ["槐姓男子"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "大炎玉门参知、槐琥之父（登临意/怀黍离）；13 张独立表情差分。",
    },
    "avg_npc_210_1": {
        "name": "伊奥莱塔·罗素",
        "aliases": ["伊奥莱塔", "大宗师", "Iolanta Russell"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "卡西米尔征战骑士团大骑士长/监正会主席（长夜临光）；7 张独立表情差分。",
    },
    "avg_npc_1071_1": {
        "name": "菈玛莲",
        "aliases": ["菈玛莲·杜康珐丽丝", "女妖之主"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "女妖王庭之主、Logos 之母（巴别塔/第十三章/第十四章）；11 张独立表情差分。",
    },
    "avg_npc_2006_1": {
        "name": "阿尔贝塔",
        "aliases": ["维多利亚记者"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "雪山降临1101 核心剧情人物（13 张独立表情差分，需看图复核是否兼作记者形态）。",
    },
    "avg_npc_2162_1": {
        "name": "瓦西里",
        "aliases": ["瓦西里·戈尔奇科夫"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "乌萨斯帝国议会常务副议长（SideStory·51 / 第十七章）；11 张独立表情差分。",
    },
    "avg_npc_1869_1": {
        "name": "易",
        "aliases": ["岁家老八"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "大炎岁家排行第八代理人（故事集·19 / 辞岁行）；12 张独立表情差分。",
    },
    "avg_npc_420_1": {
        "name": "孽茨雷",
        "aliases": ["食腐者之王", "样貌奇特的老者"],
        "packRole": "outfit_or_state",
        "stateLabel": "老者化身",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "枯朽王庭之主孽茨雷的人形/老者立绘形态（巴别塔/第十四章）；建议核对是否合并至孽茨雷实体。",
    },
    "avg_npc_1484_1": {
        "name": "阿雅吉",
        "aliases": [],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "萨尔贡《太阳甩在身后》重要角色（26 张独立表情差分）。",
    },
    "avg_npc_1300_1": {
        "name": "Mantra",
        "aliases": ["真言"],
        "packRole": "outfit_or_state",
        "stateLabel": "早期/巴别塔",
        "prtsUrl": "https://prts.wiki/w/真言",
        "note": "罗德岛精英干员真言（Mantra，12 张独立表情差分）；建议合并至真言实体。",
    },
    "avg_npc_1452_1": {
        "name": "卡莱莎",
        "aliases": ["北风女巫"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "《我们明日见》剧情具名角色（10 张独立表情差分）。",
    },
    "avg_npc_2129_1": {
        "name": "岁",
        "aliases": ["望？", "岁兽化身"],
        "packRole": "outfit_or_state",
        "stateLabel": "岁兽/望异态",
        "prtsUrl": "https://prts.wiki/w/辞岁行",
        "note": "《辞岁行》关键角色立绘（16 张独立表情差分，主说话人 望？/岁，需看图确认归属）。",
    },
    "avg_npc_1663_1": {
        "name": "帕尤卡卡",
        "aliases": ["独立探险家"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "故事集/肉鸽剧情具名角色（26 张独立表情差分）。",
    },
    "avg_npc_1837_1": {
        "name": "道尔顿",
        "aliases": [],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/红丝绒",
        "note": "《红丝绒》剧情角色（10 张独立表情差分）。",
    },
    "avg_npc_2052_1": {
        "name": "娜斯提",
        "aliases": ["幼小的女妖"],
        "packRole": "young_or_past",
        "stateLabel": "幼年",
        "prtsUrl": "https://prts.wiki/w/娜斯提",
        "note": "娜斯提幼年形态（11 张独立表情差分，建议合并至娜斯提实体）。",
    },
    "avg_npc_1840_1": {
        "name": "雅拉",
        "aliases": ["玛丽安娜"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/红丝绒",
        "note": "《红丝绒》剧情角色（12 张独立表情差分）。",
    },
    "avg_npc_2035_1": {
        "name": "拂哀菈",
        "aliases": ["虚弱的女妖"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "女妖具名角色（10 张独立表情差分）。",
    },
    "avg_npc_1685_1": {
        "name": "爱布拉娜",
        "aliases": ["冰冷的幼龙", "死芒"],
        "packRole": "young_or_past",
        "stateLabel": "幼年",
        "prtsUrl": "https://prts.wiki/w/死芒",
        "note": "《挽歌燃烧殆尽》幼年爱布拉娜立绘（24 张差分，建议合并至爱布拉娜/死芒实体）。",
    },
    "avg_npc_1684_1": {
        "name": "苇草",
        "aliases": ["拉芙希妮", "温热的幼龙"],
        "packRole": "young_or_past",
        "stateLabel": "幼年",
        "prtsUrl": "https://prts.wiki/w/苇草",
        "note": "《挽歌燃烧殆尽》幼年苇草（拉芙希妮）立绘（26 张差分，建议合并至苇草实体）。",
    },
    "avg_npc_1798_1": {
        "name": "蕾缪乐",
        "aliases": ["能天使", "幼年能天使"],
        "packRole": "young_or_past",
        "stateLabel": "幼年",
        "prtsUrl": "https://prts.wiki/w/能天使",
        "note": "能天使本名蕾缪乐幼年形态（众生行记，4 张差分，建议合并至能天使实体）。",
    },
    "avg_npc_1841_1": {
        "name": "傀影",
        "aliases": ["卢西恩", "小卢西恩"],
        "packRole": "young_or_past",
        "stateLabel": "幼年",
        "prtsUrl": "https://prts.wiki/w/傀影",
        "note": "《红丝绒》幼年卢西恩（傀影）立绘，建议合并至傀影实体。",
    },
    "avg_npc_084": {
        "name": "梅菲斯特",
        "aliases": ["伊诺"],
        "packRole": "young_or_past",
        "stateLabel": "幼年",
        "prtsUrl": "https://prts.wiki/w/梅菲斯特",
        "note": "主线回忆中的幼年伊诺（梅菲斯特），建议合并至梅菲斯特实体。",
    },
    "avg_npc_1803_1": {
        "name": "伍德洛",
        "aliases": [],
        "packRole": "young_or_past",
        "stateLabel": "青年/早年",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "11 张独立表情差分，建议看图确认后合并至伍德洛实体。",
    },
    "avg_npc_1804_1": {
        "name": "克里夫",
        "aliases": ["“桥夹”克里夫"],
        "packRole": "young_or_past",
        "stateLabel": "青年/早年",
        "prtsUrl": "https://prts.wiki/w/剧情角色一览",
        "note": "11 张独立表情差分，建议看图确认后合并至克里夫实体。",
    },
    "avg_npc_1238_1": {
        "name": "老天师",
        "aliases": ["“老天师”"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/怀黍离",
        "note": "炎国怀黍离/辞岁行高频角色（13 张差分，需看图确认是否兼作年轻天师形态）。",
    },
    "avg_npc_1866_1": {
        "name": "带剑的女子",
        "aliases": ["垂眉的女子"],
        "packRole": "story_default",
        "prtsUrl": "https://prts.wiki/w/故事集",
        "note": "故事集·19 拥有 22 张独立表情差分的重要女性角色（需看图核对正式本名）。",
    },
}

GENERIC_KEYWORDS: tuple[str, ...] = (
    "市民", "士兵", "村民", "干员", "雇佣兵", "佣兵", "警卫", "成员", "人员", "工人", "商人", "贵族",
    "孩子", "男人", "女人", "老人", "老妇", "青年", "混混", "群众", "战士", "学生", "员工", "侍从",
    "研究员", "警官", "医生", "路人", "声音", "军官", "族人", "镇民", "女仆", "保镖", "海盗", "黑帮",
    "教徒", "修女", "骑士", "警探", "牧民", "农夫", "掌柜", "老板", "船员", "猎人", "守卫", "感染者",
    "矿工", "巡警", "信使", "记者", "法卫", "术师", "狙击", "近卫", "重装", "医疗", "辅助", "特种",
    "先锋", "男性", "女性", "男孩", "女孩", "少年", "少女", "拓荒", "暴徒", "守兵", "卫兵", "官僚",
    "职员", "学者", "乘客", "伙计", "服务员", "店员", "侍者", "观众", "警员", "保安", "狱警", "囚犯",
    "士兵", "村民", "居民", "小孩", "孩童", "邻居", "摊主", "店主", "小贩", "流民", "难民", "病人",
    "学徒", "天师", "教士", "宪兵", "警察", "忍者", "武士", "船工", "司机", "摄影", "场记", "场工",
    "体验员", "巡卫", "考官", "厨师", "秉烛人", "萨科塔", "杜林", "女妖", "萨卡兹", "阿达克利斯",
    "？", "?", "A", "B", "C",
)

NON_CHAR_OR_CREATURE_HINTS: tuple[tuple[str, str, str], ...] = (
    ("源石结晶", "non_character", "item_or_prop"),
    ("形状奇特的物体", "non_character", "item_or_prop"),
    ("递质", "non_character", "item_or_prop"),
    ("箱子", "non_character", "item_or_prop"),
    ("奇怪的机械", "non_character", "item_or_prop"),
    ("沙地兽", "generic", "动物/沙地兽"),
    ("驮兽", "generic", "动物/驮兽"),
    ("牧兽", "generic", "动物/牧兽"),
    ("墨魉", "generic", "造物/墨魉"),
    ("熔火蜗", "generic", "生物/异兽"),
    ("海嗣", "generic", "生物/海嗣"),
    ("有袋鼷兽", "generic", "生物/野兽"),
    ("野兽", "generic", "生物/野兽"),
    ("鸟类", "generic", "动物/鸟类"),
    ("小飞虫", "generic", "生物/虫类"),
    ("生物", "generic", "生物/未知"),
    ("阴影", "non_character", "effect_or_ui"),
)

ARCHETYPE_RULES: tuple[tuple[tuple[str, ...], str], ...] = (
    (("罗德岛", "干员", "医疗部", "工程部", "后勤"), "罗德岛干员"),
    (("萨卡兹", "王庭军"), "萨卡兹战士"),
    (("维多利亚士兵", "深池士兵", "士兵", "军官", "士官", "警备", "巡防营", "军人"), "士兵"),
    (("宪兵", "警察", "巡警", "警探", "狱警", "巡卫", "守卫", "警卫"), "警卫"),
    (("雇佣兵", "佣兵", "打手", "刺客", "杀手"), "雇佣兵"),
    (("黑帮", "黑道", "家族成员", "家族干部", "混混"), "黑帮"),
    (("贵族", "议员", "子爵", "伯爵", "富商"), "贵族"),
    (("商人", "行商", "掌柜", "店主", "摊主", "小贩", "老板", "货郎"), "商人"),
    (("村民", "农夫", "农人", "镇民", "牧民"), "村民"),
    (("市民", "居民", "游客", "乘客", "邻居"), "市民"),
    (("工人", "矿工", "船工", "司机", "场工", "工匠", "拓荒"), "工人"),
    (("感染者", "流民", "难民", "病人"), "感染者"),
    (("孩子", "小孩", "男孩", "女孩", "孩童", "顽童"), "孩童"),
    (("老人", "老妇", "老汉", "老者", "年迈"), "长者"),
    (("研究员", "学者", "医生", "天师", "教授", "学生", "学徒", "记者", "摄影"), "学者"),
    (("女妖", "萨科塔", "杜林", "阿达克利斯", "教士", "修女", "骑士", "武士", "忍者"), "地区阵营成员"),
)


def _is_generic_speaker(name: str) -> bool:
    if not name or len(name) >= 9:
        return True
    return any(tok in name for tok in GENERIC_KEYWORDS)


def _infer_archetype_tags(speakers: list[dict[str, Any]], regions: list[str]) -> list[str]:
    joined = " ".join(str(o.get("name") or "") for o in speakers[:8])
    tags: list[str] = []
    for kws, tag in ARCHETYPE_RULES:
        if any(kw in joined for kw in kws) and tag not in tags:
            tags.append(tag)
        if len(tags) >= 3:
            break
    if not tags:
        tags.append("路人市民")
    if regions and regions[0] not in ("泰拉通用", "") and len(tags) < 4:
        tags.append(regions[0])
    return tags


def _match_non_char_hint(speakers: list[dict[str, Any]]) -> tuple[str, str] | None:
    top_names = [str(o.get("name") or "") for o in speakers[:3]]
    joined = " ".join(top_names)
    for kw, decision, detail in NON_CHAR_OR_CREATURE_HINTS:
        if kw in joined:
            return decision, detail
    return None


def _build_entity_lookup(char_catalog: dict[str, Any]) -> dict[str, str]:
    lookup: dict[str, str] = {}
    for eid, ent in (char_catalog.get("entities") or {}).items():
        cname = str(ent.get("canonicalName") or "").strip()
        if cname:
            lookup[cname] = eid
    return lookup


def build_unmapped_review_queue(
    char_catalog: dict[str, Any],
    portrait_layouts: dict[str, Any],
    name_overrides: dict[str, Any],
) -> dict[str, Any]:
    chars: dict[str, Any] = char_catalog.get("characters") or {}
    portraits: dict[str, Any] = portrait_layouts.get("portraits") or {}
    ov_names: dict[str, Any] = name_overrides.get("names") or {}
    entity_lookup = _build_entity_lookup(char_catalog)

    mapped_names: set[str] = set()
    for entry in chars.values():
        if entry.get("nameStatus") == "mapped":
            for k in ("name", "canonicalName"):
                val = entry.get(k)
                if isinstance(val, str) and val.strip():
                    mapped_names.add(val.strip())

    unmapped_pairs = [
        (pid, entry)
        for pid, entry in chars.items()
        if entry.get("nameStatus") == "unmapped"
    ]
    unmapped_pairs.sort(key=lambda pair: (-int(pair[1].get("frequency") or 0), pair[0]))

    items: dict[str, dict[str, Any]] = {}
    class_counts: Counter[str] = Counter()
    tier_counts: Counter[str] = Counter()

    for rank, (pid, entry) in enumerate(unmapped_pairs, start=1):
        freq = int(entry.get("frequency") or 0)
        chapters: list[str] = list(entry.get("chapters") or [])
        obs: list[dict[str, Any]] = list(entry.get("observedSpeakers") or [])
        layout = portraits.get(pid) or {}
        sprite_count = len(entry.get("sprites") or layout.get("sprites") or [])

        story_counter: Counter[str] = Counter()
        region_counter: Counter[str] = Counter()
        for ch in chapters:
            meta = resolve_story_meta(ch)
            st = meta.get("storyTitle")
            rg = meta.get("region")
            if st:
                story_counter[st] += 1
            if rg:
                region_counter[rg] += 1
        top_stories = [s for s, _ in story_counter.most_common(3)]
        top_regions = [r for r, _ in region_counter.most_common(2)]

        if rank <= 100:
            priority_tier = "top100"
        elif rank <= 200:
            priority_tier = "top200"
        else:
            priority_tier = "long_tail"
        tier_counts[priority_tier] += 1

        total_obs = sum(int(o.get("count") or 0) for o in obs)
        top_speaker = str(obs[0].get("name") or "") if obs else ""
        top_cnt = int(obs[0].get("count") or 0) if obs else 0
        top_ratio = round(top_cnt / total_obs, 3) if total_obs > 0 else 0.0

        row: dict[str, Any] = {
            "packId": pid,
            "rank": rank,
            "priorityTier": priority_tier,
            "frequency": freq,
            "spriteCount": sprite_count,
            "chaptersCount": len(chapters),
            "topStories": top_stories,
            "topRegions": top_regions,
            "topSpeaker": top_speaker or None,
            "topSpeakerRatio": top_ratio,
        }

        if pid in ov_names:
            row["candidateClass"] = "already_overridden"
            row["suggestedDecision"] = (
                "non_character"
                if ov_names[pid].get("nonCharacter")
                else ("generic" if ov_names[pid].get("generic") else "named")
            )
            row["suggestedName"] = ov_names[pid].get("name")
            row["evidenceNote"] = "已在 data/overrides/character_names.json 中记录，待后续重建 character_catalog 生效。"
        elif pid in PRTS_VERIFIED_CANDIDATES:
            spec = PRTS_VERIFIED_CANDIDATES[pid]
            row["candidateClass"] = "A_prts_verified"
            row["suggestedDecision"] = "named"
            row["suggestedName"] = spec["name"]
            row["suggestedAliases"] = list(spec.get("aliases") or [])
            row["suggestedPackRole"] = spec.get("packRole") or "story_default"
            if spec.get("stateLabel"):
                row["suggestedStateLabel"] = spec["stateLabel"]
            merge_eid = entity_lookup.get(spec["name"])
            if merge_eid:
                row["suggestedEntityId"] = merge_eid
            row["prtsUrl"] = spec.get("prtsUrl")
            row["confidence"] = "high"
            row["evidenceNote"] = spec["note"]
        else:
            non_char_hit = _match_non_char_hint(obs)
            if non_char_hit is not None:
                dec, detail = non_char_hit
                row["candidateClass"] = "B_non_character_or_creature_suspect"
                row["suggestedDecision"] = dec
                if dec == "non_character":
                    row["suggestedAssetKind"] = detail
                    row["evidenceNote"] = f"说话人指向非人形物体/特效（{top_speaker}），§1.6 须看图确认后标为非立绘。"
                else:
                    row["suggestedArchetypeTags"] = [detail, *top_regions[:1]]
                    row["evidenceNote"] = f"说话人指向生物/造物群体（{top_speaker}），§1.6 须看图确认归为通用原型或非立绘。"
                row["confidence"] = "medium"
            elif (
                top_speaker
                and not _is_generic_speaker(top_speaker)
                and top_speaker not in mapped_names
                and sprite_count >= 4
                and top_ratio >= 0.45
            ):
                row["candidateClass"] = "A_strong_clue"
                row["suggestedDecision"] = "named"
                row["suggestedName"] = top_speaker
                row["suggestedAliases"] = [
                    str(o.get("name"))
                    for o in obs[1:3]
                    if o.get("name") and not _is_generic_speaker(str(o.get("name")))
                ]
                row["suggestedPackRole"] = "story_default"
                row["confidence"] = "medium"
                row["evidenceNote"] = (
                    f"具备 {sprite_count} 张独立差分且主说话人「{top_speaker}」占比 {top_ratio:.0%}，"
                    "强烈疑似具名角色，待 Tab 1 看图并确认 PRTS 归属。"
                )
            else:
                row["candidateClass"] = "B_generic_or_multi"
                row["suggestedDecision"] = "generic"
                row["suggestedArchetypeTags"] = _infer_archetype_tags(obs, top_regions)
                row["confidence"] = "low"
                if not obs:
                    row["evidenceNote"] = "剧本未观测到独白说话人（可能为占位/隐藏/非立绘素材），§1.6 必看图人工终审。"
                elif top_speaker in mapped_names:
                    row["evidenceNote"] = (
                        f"主说话人「{top_speaker}」为已映射角色（多为同屏共现干扰或复用 NPC），§1.6 必看图人工终审。"
                    )
                else:
                    row["evidenceNote"] = (
                        f"跨 {len(chapters)} 章节多角色复用/泛用称谓（主称谓「{top_speaker}」占比 {top_ratio:.0%}），"
                        "严禁 AI 自动标 generic:true，已备好原型标签建议待 Tab 1 点选。"
                    )

        class_counts[row["candidateClass"]] += 1
        items[pid] = row

    return {
        "schemaVersion": 1,
        "specRef": "docs/specs/portrait_face_tagging_spec.md §1.6",
        "summary": {
            "totalUnmapped": len(unmapped_pairs),
            "totalFrequency": sum(int(e.get("frequency") or 0) for _, e in unmapped_pairs),
            "top100Frequency": sum(int(e.get("frequency") or 0) for _, e in unmapped_pairs[:100]),
            "top200Frequency": sum(int(e.get("frequency") or 0) for _, e in unmapped_pairs[:200]),
            "byClass": dict(sorted(class_counts.items())),
            "byTier": dict(sorted(tier_counts.items())),
        },
        "items": items,
    }


def render_report_md(queue: dict[str, Any]) -> str:
    s = queue["summary"]
    tot_f = max(1, s["totalFrequency"])
    lines = [
        "# MVP-2 全量 unmapped 人名↔立绘匹配准备报告（spec §1.6）",
        "",
        f"- 全量 `unmapped`：**{s['totalUnmapped']}** 包（总频次 {s['totalFrequency']:,}）",
        f"- Top-100 覆盖频次：{s['top100Frequency']:,}（{s['top100Frequency'] / tot_f:.1%}）",
        f"- Top-200 覆盖频次：{s['top200Frequency']:,}（{s['top200Frequency'] / tot_f:.1%}）",
        "",
        "## 分类统计",
        "",
        "| 分类 | 数量 | 说明 |",
        "| --- | ---: | --- |",
    ]
    desc_map = {
        "already_overridden": "已在 character_names.json 落盘（待后续重建 catalog）",
        "A_prts_verified": "A 类：PRTS 核验高置信具名候选（Tab 1 一键填入终审）",
        "A_strong_clue": "A 类：多差分单说话人强线索候选（Tab 1 看图确认）",
        "B_non_character_or_creature_suspect": "B 类：疑似非立绘/道具/生物群（§1.6 必看图终审）",
        "B_generic_or_multi": "B 类：多角色复用/泛用 NPC（§1.6 严禁自动标 generic，已备标签建议）",
    }
    for cls, cnt in s["byClass"].items():
        lines.append(f"| `{cls}` | {cnt} | {desc_map.get(cls, '-')} |")

    lines.extend(["", "## A 类 PRTS 核验高置信具名候选清单", "", "| 排名 | packId | 频次 | 差分 | 建议规范名 | 建议角色态 | 证据摘要 |", "| ---: | --- | ---: | ---: | --- | --- | --- |"])
    a_items = [
        it
        for it in queue["items"].values()
        if it["candidateClass"] in ("A_prts_verified", "A_strong_clue")
    ]
    a_items.sort(key=lambda x: x["rank"])
    for it in a_items:
        role = it.get("suggestedPackRole") or "-"
        if it.get("suggestedStateLabel"):
            role = f"{role} ({it['suggestedStateLabel']})"
        lines.append(
            f"| #{it['rank']} | `{it['packId']}` | {it['frequency']} | {it['spriteCount']} | "
            f"**{it.get('suggestedName') or '-'}** | {role} | {it.get('evidenceNote') or ''} |"
        )
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成 MVP-2 全量 unmapped 人工终审候选队列")
    parser.add_argument("--char-catalog", default=str(DEFAULT_CHAR_CATALOG))
    parser.add_argument("--portrait-layouts", default=str(DEFAULT_PORTRAIT_LAYOUTS))
    parser.add_argument("--name-overrides", default=str(DEFAULT_NAME_OVERRIDES))
    parser.add_argument("--out-json", default=str(DEFAULT_OUT_JSON))
    parser.add_argument("--out-report", default=str(DEFAULT_OUT_REPORT))
    args = parser.parse_args(argv)

    char_cat = json.loads(Path(args.char_catalog).read_text(encoding="utf-8"))
    layouts = json.loads(Path(args.portrait_layouts).read_text(encoding="utf-8"))
    overrides = (
        json.loads(Path(args.name_overrides).read_text(encoding="utf-8"))
        if Path(args.name_overrides).is_file()
        else {"names": {}}
    )

    queue = build_unmapped_review_queue(char_cat, layouts, overrides)
    out_json = Path(args.out_json)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(queue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    out_report = Path(args.out_report)
    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text(render_report_md(queue), encoding="utf-8")

    s = queue["summary"]
    print(
        f"[prepare-unmapped] total={s['totalUnmapped']} byClass={s['byClass']} "
        f"top100Freq={s['top100Frequency']}/{s['totalFrequency']} -> {out_json}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
