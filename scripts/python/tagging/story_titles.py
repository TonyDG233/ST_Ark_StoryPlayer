"""明日方舟活动/主线/密录代号 → 完整中文剧情标题与泰拉地域元数据映射表。

纯结构化元数据（不含任何官方剧情正文），供剧本溯源提取器在隔离区 prompt 中提供
完整剧情标题、关卡标题与地域先验。
"""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Mapping

_REPO_ROOT = Path(__file__).resolve().parents[3]
_STORY_TITLES_JSON = _REPO_ROOT / "data" / "generated" / "story_titles.json"

# 地域先验表（官方表不含泰拉地域，仅保留地域映射；标题一律以 data/generated/story_titles.json 同步真源为准）
ACTIVITY_META: dict[str, tuple[str, str | None]] = {
    # 主线章节（按 level_main_XX 归一化）
    "main_00": ("序章·黑暗时代·上", "乌萨斯"),
    "main_01": ("第一章·黑暗时代·下", "乌萨斯"),
    "main_02": ("第二章·异卵同生", "龙门"),
    "main_03": ("第三章·二次呼吸", "龙门"),
    "main_04": ("第四章·急性衰竭", "龙门"),
    "main_05": ("第五章·靶向药物", "龙门"),
    "main_06": ("第六章·局部坏死", "龙门"),
    "main_07": ("第七章·苦难摇篮", "乌萨斯"),
    "main_08": ("第八章·怒号光明", "乌萨斯"),
    "main_09": ("第九章·风暴瞭望", "维多利亚"),
    "main_10": ("第十章·破碎日冕", "维多利亚"),
    "main_11": ("第十一章·淬火尘霾", "维多利亚"),
    "main_12": ("第十二章·惊霆无声", "维多利亚"),
    "main_13": ("第十三章·恶兆湍流", "维多利亚"),
    "main_14": ("第十四章·慈悲灯塔", "维多利亚"),
    "main_15": ("第十五章·离解复合", "罗德岛"),
    "main_16": ("第十六章·反常光谱", "乌萨斯"),
    "main_17": ("第十七章·残垣", "乌萨斯"),
    # 早期 SideStory 与故事集
    "a001": ("骑兵与猎人", "卡西米尔"),
    "act3d0": ("火蓝之心", "汐斯塔"),
    "act4d0": ("战地秘闻", None),
    "act5d0": ("喧闹法则", "龙门"),
    "act6d5": ("洪炉示岁", "炎国"),
    "act7d5": ("午间逸话", "罗德岛"),
    "act8d2": ("生于黑夜", "卡兹戴尔"),
    "act9d0": ("生于黑夜", "卡兹戴尔"),
    "act10d5": ("乌萨斯的孩子们", "乌萨斯"),
    "act11d0": ("沃伦姆德的薄暮", "莱塔尼亚"),
    "act11d7": ("密林悍将归来", "萨尔贡"),
    "act12d0": ("密林悍将归来", "萨尔贡"),
    "act12d6": ("踏寻往昔之风", None),
    "act13d0": ("玛莉娅·临光", "卡西米尔"),
    "act13d5": ("玛莉娅·临光", "卡西米尔"),
    "act15d0": ("孤岛风云", "哥伦比亚"),
    "act15d5": ("此地之外", None),
    "act16d5": ("画中人", "炎国"),
    "act17d0": ("源石尘行动", "萨尔贡"),
    "act17d7": ("遗尘漫步", None),
    "act18d0": ("遗尘漫步", None),
    "act18d3": ("覆潮之下", "伊比利亚"),
    # 故事集 (mini)
    "act7mini": ("灯火序曲", None),
    "act8mini": ("红松林", "卡西米尔"),
    "act9mini": ("如我所见", None),
    "act10mini": ("日暮寻路", None),
    "act11mini": ("未尽篇章", None),
    "act12mini": ("好久不见", None),
    "act14mini": ("春分", "炎国"),
    "act15mini": ("眠于树影之中", "萨米"),
    "act16mini": ("熔炉“还魂”记", "卡兹戴尔"),
    "act17mini": ("我们明日见", None),
    "act18mini": ("故事集·18", None),
    "act19mini": ("故事集·19", None),
    "act20mini": ("故事集·20", None),
    "act21mini": ("故事集·21", None),
    # SideStory (act12side .. act54side)
    "act12side": ("多索雷斯假日", "玻利瓦尔"),
    "act13side": ("长夜临光", "卡西米尔"),
    "act14side": ("风雪过境", "谢拉格"),
    "act15side": ("将进酒", "炎国"),
    "act16side": ("吾导先路", "拉特兰"),
    "act17side": ("愚人号", "伊比利亚"),
    "act18side": ("尘影余音", "莱塔尼亚"),
    "act19side": ("绿野幻梦", "哥伦比亚"),
    "act20side": ("理想城：长夏狂欢季", "萨尔贡"),
    "act21side": ("叙拉古人", "叙拉古"),
    "act22side": ("照我以火", "维多利亚"),
    "act23side": ("登临意", "炎国"),
    "act25side": ("孤星", "哥伦比亚"),
    "act26side": ("空想花庭", "拉特兰"),
    "act27side": ("火山旅梦", "汐斯塔"),
    "act28side": ("不义之财", "哥伦比亚"),
    "act29side": ("崔林特尔梅之金", "莱塔尼亚"),
    "act30side": ("银心湖列车", "谢拉格"),
    "act31side": ("怀黍离", "炎国"),
    "act32side": ("水晶箭行动", "哥伦比亚"),
    "act33side": ("巴别塔", "卡兹戴尔"),
    "act34side": ("生路", "伊比利亚"),
    "act35side": ("太阳甩在身后", "萨尔贡"),
    "act36side": ("追迹日落以西", "维多利亚"),
    "act37side": ("泰拉饭", None),
    "act38side": ("揭幕者们", "叙拉古"),
    "act39side": ("出苍白海", "伊比利亚"),
    "act40side": ("相见欢", "炎国"),
    "act41side": ("挽歌燃烧殆尽", "维多利亚"),
    "act42side": ("众生行记", "拉特兰"),
    "act43side": ("红丝绒", "维多利亚"),
    "act44side": ("墟", "东国"),
    "act45side": ("无忧梦呓", "罗德岛"),
    "act46side": ("雪山降临1101", "谢拉格"),
    "act47side": ("未许之地", "哥伦比亚"),
    "act48side": ("雅赛努斯复仇记", "米诺斯"),
    "act49side": ("辞岁行", "炎国"),
    "act50side": ("SideStory·50", None),
    "act51side": ("人们，我们", "乌萨斯"),
    "act52side": ("SideStory·52", None),
    "act53side": ("直到大地变成一颗酸橙", "雷姆必拓"),
    "act54side": ("SideStory·54", None),
    # 愚人节与衍生模式活动
    "act3fun": ("愚人节特别活动·2022", None),
    "act4fun": ("愚人节特别活动·2023", None),
    "act5fun": ("愚人节特别活动·2024", None),
    "act6fun": ("愚人节特别活动·2025", None),
    "act7fun": ("愚人节特别活动·2026", None),
    "act1vautochess": ("卫戍协议", None),
    "act1lock": ("全息作战矩阵", None),
    # 集成战略主题
    "rogue1": ("傀影与猩红孤钻", "维多利亚"),
    "rogue2": ("水月与深蓝之树", "伊比利亚"),
    "rogue3": ("探索者的银凇止境", "萨米"),
    "rogue4": ("萨卡兹的无终奇语", "卡兹戴尔"),
    "rogue5": ("界园", "炎国"),
}


def _overlay_official_synced_titles() -> None:
    """加载 scripts/python/sync_story_titles.py 同步的官方中文标题真源，消除一切历史硬编码错位。"""
    if not _STORY_TITLES_JSON.is_file():
        return
    try:
        doc = json.loads(_STORY_TITLES_JSON.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    for code, title in (doc.get("mainChapters") or {}).items():
        if not title:
            continue
        ep_m = re.match(r"^main_(\d+)$", str(code))
        prefix = f"第{int(ep_m.group(1))}章·" if ep_m and int(ep_m.group(1)) > 0 else ("序章·" if ep_m else "")
        region = ACTIVITY_META.get(code, (None, None))[1]
        ACTIVITY_META[code] = (f"{prefix}{title}", region)
    for code, title in (doc.get("activities") or {}).items():
        if not title:
            continue
        low = str(code).lower()
        region = ACTIVITY_META.get(low, (None, None))[1]
        ACTIVITY_META[low] = (str(title), region)
    for code, title in (doc.get("rogueThemes") or {}).items():
        if not title:
            continue
        low = str(code).lower()
        region = ACTIVITY_META.get(low, (None, None))[1]
        ACTIVITY_META[low] = (str(title), region)


_overlay_official_synced_titles()

_PHASE_CN = {
    "beg": "行动前",
    "end": "行动后",
}

_ACT_RE = re.compile(r"^(?:level_)?(act\d+[a-z0-9]*|a\d+)(?:_(.+))?$", re.IGNORECASE)
_MAIN_RE = re.compile(r"^level_(main_\d+|st_\d+|spst_\d+)[_-]?(.+)?$", re.IGNORECASE)
_MEM_RE = re.compile(r"^story_([a-z0-9]+)_(\d+)_(\d+)$", re.IGNORECASE)


def resolve_story_meta(
    rel_path: str,
    *,
    info_briefs_root: Path | None = None,
    char_name_by_token: Mapping[str, str] | None = None,
) -> dict[str, str | None]:
    """根据剧本相对路径解析完整剧情标题、关卡标题、活动地域与可选首行梗概。"""
    stem = Path(rel_path).stem
    low = stem.lower()

    story_title: str = stem
    stage_title: str = stem
    region: str | None = None

    m_main = _MAIN_RE.match(low)
    m_act = _ACT_RE.match(low)
    m_mem = _MEM_RE.match(low)

    if m_main:
        code = m_main.group(1)
        rest = m_main.group(2) or ""
        if code.startswith("main_"):
            meta = ACTIVITY_META.get(code)
            story_title = meta[0] if meta else f"主线 {code}"
            region = meta[1] if meta else None
        else:
            story_title = f"主线间幕 ({code})"
        stage_title = _format_stage_suffix(code, rest)
    elif m_act:
        code = m_act.group(1)
        rest = m_act.group(2) or ""
        meta = ACTIVITY_META.get(code)
        story_title = meta[0] if meta else f"活动 {code}"
        region = meta[1] if meta else None
        stage_title = _format_stage_suffix(code, rest)
    elif m_mem:
        token, idx1, idx2 = m_mem.group(1), m_mem.group(2), m_mem.group(3)
        cname = (char_name_by_token or {}).get(token) or token
        story_title = f"干员密录·{cname}"
        stage_title = f"{cname} 密录 {idx1}-{idx2}"
    elif "ro" in rel_path.lower():
        story_title = "集成战略"
        stage_title = stem
    elif "sandbox" in rel_path.lower():
        story_title = "生息演算"
        region = "萨尔贡"
        stage_title = stem

    brief: str | None = None
    if info_briefs_root is not None:
        bf = info_briefs_root / f"{stem}.txt"
        if not bf.is_file():
            # 兼容大小写后缀差异（如 _BEG vs _beg）
            alt = info_briefs_root / f"{low}.txt"
            if alt.is_file():
                bf = alt
        if bf.is_file():
            try:
                lines = [ln.strip() for ln in bf.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
                if lines:
                    brief = " ".join(lines[:2])[:140]
            except OSError:
                brief = None

    return {
        "storyTitle": story_title,
        "stageTitle": stage_title,
        "activityRegion": region,
        "brief": brief,
    }


def _format_stage_suffix(code: str, rest: str) -> str:
    if not rest:
        return code
    parts = [p for p in rest.split("_") if p]
    phase = ""
    if parts and parts[-1] in _PHASE_CN:
        phase = f" {_PHASE_CN[parts[-1]]}"
        parts = parts[:-1]
    stage_num = "-".join(parts) if parts else code
    if code.startswith("main_"):
        ep = code.split("_", 1)[1].lstrip("0") or "0"
        return f"{ep}-{stage_num}{phase}"
    return f"{code} {stage_num}{phase}".strip()
