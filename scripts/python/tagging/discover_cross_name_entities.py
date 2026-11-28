"""跨名/幼名/称号/?尾缀多形态立绘 4 层发现与同屏共存防误合并管线（只读发现，不改正式库）。

4 层发现规则：
  - L1 确定性清洗与编号对齐（零联网）：
      1) 剥离规范名末尾 ?/？/引号，匹配唯一既有具名实体；
      2) 提取 avg_<num>_<stem> / avgnew_<num>_<stem> / char_<num>_<stem> 编号段对齐既有干员实体；
      3) 核对 data/overrides/character_names.json 中已给出明确干员中文名但尚未并入实体的孤立包。
  - L2 本地剧情信号（零联网）：
      1) observedSpeakers 跨包交叉命中（孤立包主名出现在目标实体 observedSpeakers，或反之）；
      2) 同活动/同章节前缀下的名字子串/前缀匹配（过滤泛称词与常见称谓）。
  - L3 PRTS MediaWiki 只读元数据反查（可选联网，仅存结构化元数据缓存，严禁抓媒体或正文）：
      1) 词条 redirects 重定向查询（如 烛骑士 -> 薇薇安娜、拉菲艾拉 -> 羽毛笔）；
      2) 文件引用 fileusage 反查（File:Avg_npc_*.png 被哪个干员主页嵌入）。
  - 硬防呆：全量扫描 reference/game_assets/1_stories 统计每对候选 (sourcePack, targetEntity)
    在同一幕/同一画面不同槽位同时站场的次数 coOccursOnScreen；>0 强制标红拦截预警。

输出（只落 checks 与 reference 报告区，绝不直接修改 character_entities.json）：
  - data/checks/entity_merge_candidates.json
  - reference/tagging_tasks/reports/entity_merge_pilot_report.md
  - reference/tagging_tasks/reports/entity_merge_pilot_grid.png（Top-30 并排去背核验图）
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Mapping, Sequence

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from arkpipe.normalize import normalize_id, split_sprite  # noqa: E402
from arkpipe.story_scan import iter_commands, iter_story_files, parse_args, read_text  # noqa: E402

DEFAULT_CHAR_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_PORTRAIT_LAYOUTS = Path("data/generated/portrait_layouts.json")
DEFAULT_NAMES_OVERRIDE = Path("data/overrides/character_names.json")
DEFAULT_STATES_OVERRIDE = Path("data/overrides/character_states.json")
DEFAULT_ENTITIES_OVERRIDE = Path("data/overrides/character_entities.json")
DEFAULT_CHAR_TABLE = Path("reference/prts_cache/character_table.json")
DEFAULT_ASSETS_ROOT = Path("reference/game_assets")
DEFAULT_PRTS_CACHE = Path("reference/tagging_tasks/_cache/prts_entity_meta.json")
DEFAULT_CANDIDATES_OUT = Path("data/checks/entity_merge_candidates.json")
DEFAULT_REPORT_OUT = Path("reference/tagging_tasks/reports/entity_merge_pilot_report.md")
DEFAULT_GRID_OUT = Path("reference/tagging_tasks/reports/entity_merge_pilot_grid.png")
COMPOSE_POSE_GRID = Path(__file__).resolve().parent / "_compose_pose_grid.mjs"
PRTS_API = "https://prts.wiki/api.php"
USER_AGENT = "ST-Ark-StoryPlayer-EntityDiscovery/1.0 (+local-metadata-audit)"

_PACK_NUM_RE = re.compile(r"^(?:avg|avgnew|char)_(\d{2,5})_([a-z0-9]+)", re.IGNORECASE)
_STRIP_PUNCT_RE = re.compile(r'^[\s"\'“”‘’「」『』]+|[\s"\'“”‘’「」『』?？!！]+$')
_CHARACTER_CMDS = frozenset({"character", "charslot"})

# 容易误命中的泛称/公共称谓词（L2 交叉与子串匹配黑名单）
_GENERIC_STOPWORDS = frozenset(
    {
        "博士",
        "干员",
        "士兵",
        "市民",
        "村民",
        "警卫",
        "卫兵",
        "医生",
        "护士",
        "商人",
        "骑士",
        "贵族",
        "长官",
        "队长",
        "研究员",
        "工作人员",
        "罗德岛干员",
        "整合运动",
        "整合运动成员",
        "整合运动士兵",
        "近卫干员",
        "医疗干员",
        "外勤干员",
        "感染者",
        "神秘人",
        "路人",
        "少年",
        "少女",
        "老人",
        "孩子",
        "母亲",
        "父亲",
        "先生",
        "小姐",
        "女士",
        "声音",
        "通信",
        "广播",
        "旁白",
        "大家",
        "众人",
        "？？？",
        "???",
        "?",
        "？",
    }
)

# 已知需强制进入试跑验收与拼图的重点包 ID
BENCHMARK_SOURCE_PACKS = (
    "avg_npc_1121_1",  # 薇薇安 -> 薇薇安娜
    "avg_npc_215_1",   # 烛骑士 -> 薇薇安娜
    "avg_npc_1694_1",  # 拉芙希妮 -> 苇草
    "avg_npc_1684_1",  # 幼年苇草 -> 苇草
    "avg_421_laplum_1",  # 拉菲艾拉 -> 羽毛笔
    "avg_npc_2255_1",  # 能天使?
    "avg_npc_2256_1",  # 德克萨斯?
    "avg_npc_2251_1",  # 阿米娅?
    "npc_10003_1",     # Mon3tr?
    "avg_npc_2033_1",  # 娜斯提?
    "avg_npc_1424_1",  # 刻俄柏?
    "avg_npc_2254_1",  # 银灰?
    "avg_npc_2253_1",  # 维什戴尔?
)


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def clean_name(raw: str | None) -> str:
    if not isinstance(raw, str):
        return ""
    s = _STRIP_PUNCT_RE.sub("", raw.strip())
    return s.strip()


def extract_chapter_bucket(chapter_path: str) -> str:
    """将剧本路径归入活动/主线大章节桶，如 activities/act30side -> activities/act30side。"""
    parts = [p for p in chapter_path.replace("\\", "/").split("/") if p]
    if len(parts) >= 2:
        return f"{parts[0]}/{parts[1]}"
    return parts[0] if parts else ""


def _extract_pack_num(pack_id: str) -> str | None:
    m = _PACK_NUM_RE.match(pack_id)
    if not m:
        return None
    if m.group(2).lower() == "npc":
        return None
    return m.group(1)


def _is_usable_name(name: str) -> bool:
    if not name or len(name) < 2:
        return False
    if name in _GENERIC_STOPWORDS:
        return False
    if name.endswith(("干员", "士兵", "村民", "市民", "警卫", "成员", "卫兵", "骑士团", "的声音", "民众")):
        return False
    return True


def _pick_target_primary_pack(
    target_entity_id: str,
    entities: Mapping[str, Any],
    characters: Mapping[str, Any],
) -> str | None:
    ent = entities.get(target_entity_id)
    if not isinstance(ent, Mapping):
        return None
    packs = list(ent.get("packs") or [])
    if not packs:
        return None
    # 优先 story_default / operator 中频次最高者
    def rank(pid: str) -> tuple[int, int, str]:
        c = characters.get(pid) or {}
        role = c.get("packRole") or ""
        role_pri = 0 if role == "story_default" else (1 if role == "operator" else 2)
        freq = int(c.get("frequency") or 0)
        return (role_pri, -freq, pid)

    packs.sort(key=rank)
    return packs[0]


def _prts_get_json(params: Mapping[str, str]) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    url = f"{PRTS_API}?{qs}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=25) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_prts_metadata(
    *,
    npc_names: Sequence[str],
    npc_pack_ids: Sequence[str],
    cache_path: Path = DEFAULT_PRTS_CACHE,
    refresh: bool = False,
) -> dict[str, Any]:
    """只读抓 PRTS MediaWiki 结构化元数据（redirects + fileusage），绝不抓媒体或正文。"""
    cache: dict[str, Any] = {"redirects": {}, "fileusage": {}}
    if cache_path.is_file() and not refresh:
        try:
            loaded = _load_json(cache_path)
            if isinstance(loaded, dict):
                cache["redirects"] = dict(loaded.get("redirects") or {})
                cache["fileusage"] = dict(loaded.get("fileusage") or {})
        except Exception:
            pass

    missing_names = [n for n in sorted(set(npc_names)) if n and n not in cache["redirects"]]
    for i in range(0, len(missing_names), 40):
        batch = missing_names[i : i + 40]
        try:
            data = _prts_get_json(
                {
                    "action": "query",
                    "titles": "|".join(batch),
                    "redirects": "1",
                    "format": "json",
                    "formatversion": "2",
                }
            )
            q = data.get("query") or {}
            norm_map = {n["from"]: n["to"] for n in (q.get("normalized") or [])}
            redir_map = {r["from"]: r["to"] for r in (q.get("redirects") or [])}
            pages_by_title = {p.get("title"): p for p in (q.get("pages") or [])}
            for raw in batch:
                cur = norm_map.get(raw, raw)
                target = redir_map.get(cur)
                if target:
                    cache["redirects"][raw] = target
                else:
                    pg = pages_by_title.get(cur) or {}
                    cache["redirects"][raw] = None if pg.get("missing") else cur
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            break

    missing_packs = [p for p in sorted(set(npc_pack_ids)) if p and p not in cache["fileusage"]]
    for i in range(0, len(missing_packs), 30):
        batch = missing_packs[i : i + 30]
        # PRTS 文件名首字母大写，如 File:Avg_npc_215_1.png
        file_titles = [f"File:{p[0].upper()}{p[1:]}.png" for p in batch]
        title_to_pack = dict(zip(file_titles, batch))
        try:
            data = _prts_get_json(
                {
                    "action": "query",
                    "titles": "|".join(file_titles),
                    "prop": "fileusage",
                    "funamespace": "0",
                    "fulimit": "max",
                    "format": "json",
                    "formatversion": "2",
                }
            )
            q = data.get("query") or {}
            norm_rev: dict[str, str] = {}
            for n in q.get("normalized") or []:
                norm_rev[n["to"]] = n["from"]
            for pg in q.get("pages") or []:
                t = pg.get("title") or ""
                orig = norm_rev.get(t, t)
                pid = title_to_pack.get(orig) or title_to_pack.get(t)
                if not pid:
                    # 容错按大小写归一
                    low = t.replace("File:", "").replace("文件:", "").removesuffix(".png").lower()
                    for cand in batch:
                        if cand.lower() == low:
                            pid = cand
                            break
                if not pid:
                    continue
                used_by = [
                    u.get("title")
                    for u in (pg.get("fileusage") or [])
                    if isinstance(u.get("title"), str)
                ]
                cache["fileusage"][pid] = used_by
            for pid in batch:
                cache["fileusage"].setdefault(pid, [])
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            break

    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(cache, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return cache


def scan_onscreen_cooccurrence(
    stories_root: Path,
    candidate_pairs: Sequence[tuple[str, set[str]]],
) -> dict[tuple[str, int], dict[str, Any]]:
    """硬防呆：单遍扫描 1_stories，统计每对候选 (sourcePack, targetPacks) 同屏站场次数。"""
    if not candidate_pairs or not stories_root.is_dir():
        return {}

    # 反向索引：packId -> 涉及的候选下标列表
    pack_to_source_idxs: dict[str, list[int]] = defaultdict(list)
    pack_to_target_idxs: dict[str, list[int]] = defaultdict(list)
    interesting_packs: set[str] = set()
    for idx, (src_pack, tgt_packs) in enumerate(candidate_pairs):
        pack_to_source_idxs[src_pack].append(idx)
        interesting_packs.add(src_pack)
        for tp in tgt_packs:
            pack_to_target_idxs[tp].append(idx)
            interesting_packs.add(tp)

    counts: dict[int, int] = defaultdict(int)
    sample_chapters: dict[int, list[str]] = defaultdict(list)

    for story_file in iter_story_files(stories_root):
        rel = story_file.relative_to(stories_root).as_posix()
        text = read_text(story_file)
        # 快速预检：文件不含任何候选源包则跳过解析
        lower_text = text.lower()
        has_any_src = any(sp in lower_text for sp in pack_to_source_idxs)
        if not has_any_src:
            continue

        slots: dict[str, str] = {}
        file_hit_idxs: set[int] = set()
        for raw_line in text.splitlines():
            if "[" not in raw_line:
                continue
            for cmd in iter_commands(raw_line):
                cname = cmd.name.lower()
                if cname not in _CHARACTER_CMDS:
                    continue
                args = parse_args(cmd.args)
                if cname == "character":
                    n1 = args.get("name")
                    n2 = args.get("name2")
                    if not n1 and not n2:
                        slots.clear()
                        continue
                    slots.clear()
                    if n1:
                        p1 = _extract_pack_from_arg(n1)
                        if p1:
                            slots["1"] = p1
                    if n2:
                        p2 = _extract_pack_from_arg(n2)
                        if p2:
                            slots["2"] = p2
                else:  # charslot
                    if not args:
                        slots.clear()
                        continue
                    slot_key = (args.get("slot") or "m").lower()
                    n1 = args.get("name")
                    if n1 is not None:
                        p1 = _extract_pack_from_arg(n1)
                        if p1:
                            slots[slot_key] = p1
                        else:
                            slots.pop(slot_key, None)

                # 检查当前活跃槽位中是否出现 (sourcePack, targetPack) 同屏共存
                active = set(slots.values()) & interesting_packs
                if len(active) < 2:
                    continue
                active_sources: set[int] = set()
                for p in active:
                    for idx in pack_to_source_idxs.get(p, ()):
                        active_sources.add(idx)
                if not active_sources:
                    continue
                for idx in active_sources:
                    src_pack, tgt_packs = candidate_pairs[idx]
                    if src_pack in active and (active & tgt_packs):
                        counts[idx] += 1
                        if idx not in file_hit_idxs:
                            file_hit_idxs.add(idx)
                            if len(sample_chapters[idx]) < 3:
                                sample_chapters[idx].append(rel)

    out: dict[tuple[str, int], dict[str, Any]] = {}
    for idx, (src_pack, _tgt) in enumerate(candidate_pairs):
        out[(src_pack, idx)] = {
            "count": counts.get(idx, 0),
            "sampleChapters": sample_chapters.get(idx, []),
        }
    return out


def _extract_pack_from_arg(val: str) -> str | None:
    s = val.strip()
    if not s or s.lower() == "char_empty":
        return None
    ref = split_sprite(s)
    if ref is not None:
        return ref.pack
    head = s.split("#", 1)[0].split("$", 1)[0].strip()
    norm = normalize_id(head)
    return norm or None


def discover_cross_name_entities(
    *,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE,
    states_override_path: Path = DEFAULT_STATES_OVERRIDE,
    entities_override_path: Path = DEFAULT_ENTITIES_OVERRIDE,
    char_table_path: Path = DEFAULT_CHAR_TABLE,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    prts_cache_path: Path = DEFAULT_PRTS_CACHE,
    enable_prts: bool = False,
    refresh_prts: bool = False,
    skip_cooccurrence: bool = False,
) -> dict[str, Any]:
    catalog = _load_json(char_catalog_path)
    characters: dict[str, Any] = catalog.get("characters") or {}
    entities: dict[str, Any] = catalog.get("entities") or {}
    char_table: dict[str, Any] = (
        _load_json(char_table_path) if char_table_path.is_file() else {}
    )
    names_override = (
        (_load_json(names_override_path).get("names") or {})
        if names_override_path.is_file()
        else {}
    )
    states_override = (
        (_load_json(states_override_path).get("packs") or {})
        if states_override_path.is_file()
        else {}
    )
    existing_merges = (
        (_load_json(entities_override_path).get("merges") or [])
        if entities_override_path.is_file()
        else []
    )
    already_merged_from = {
        m.get("fromEntityId") for m in existing_merges if isinstance(m, Mapping)
    }

    # 构建目标具名实体索引（优先 char_* 干员实体，其次高频具名实体含 npc:博士）
    target_entities: dict[str, dict[str, Any]] = {}
    name_to_targets: dict[str, list[str]] = defaultdict(list)
    num_to_targets: dict[str, list[str]] = defaultdict(list)
    target_chapters: dict[str, set[str]] = defaultdict(set)
    target_observed_speakers: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    target_speaker_ranks: dict[str, dict[str, tuple[int, float]]] = {}

    for eid, ent in entities.items():
        if ent.get("isGenericNpc"):
            continue
        packs = list(ent.get("packs") or [])
        if not packs:
            continue
        cname = str(ent.get("canonicalName") or "").strip()
        if cname.endswith(("?", "？")):
            continue  # 问号悬疑伪装实体只作候选源，不作为合并目标
        is_operator = any(bool((characters.get(p) or {}).get("charId")) for p in packs) or eid.startswith("char_")
        total_freq = sum(int((characters.get(p) or {}).get("frequency") or 0) for p in packs)
        # 目标实体：所有干员实体（含单字名 W/年/令/夕/黍/锏/空/黑）+ 频次>=10 的具名实体（含唯一主角 npc:博士）
        is_doctor_ent = clean_name(cname) == "博士"
        if not is_operator and not is_doctor_ent and len(packs) == 1 and total_freq < 10:
            continue
        if not is_operator and not is_doctor_ent and not _is_usable_name(clean_name(cname)):
            continue
        if not clean_name(cname):
            continue
        target_entities[eid] = {
            "entityId": eid,
            "canonicalName": cname,
            "cleanName": clean_name(cname),
            "isOperator": is_operator,
            "packs": packs,
            "totalFrequency": total_freq,
        }
        names_for_eid = {cname, clean_name(cname)}
        for p in packs:
            c = characters.get(p) or {}
            for a in (c.get("aliases") or []) + (c.get("extraAliases") or []):
                if isinstance(a, str) and a.strip():
                    names_for_eid.add(a.strip())
                    names_for_eid.add(clean_name(a))
            if isinstance(c.get("name"), str) and c["name"].strip():
                names_for_eid.add(c["name"].strip())
                names_for_eid.add(clean_name(c["name"]))
            # 补充异格 charId 在 character_table.json 中的官方干员名（如 char_1035_wisdel -> 维什戴尔）
            for alt_id in c.get("alterGroup") or []:
                alt_entry = char_table.get(alt_id)
                if isinstance(alt_entry, Mapping):
                    aname = alt_entry.get("name")
                    if isinstance(aname, str) and aname.strip():
                        names_for_eid.add(aname.strip())
                        names_for_eid.add(clean_name(aname))
            for ch in c.get("chapters") or []:
                target_chapters[eid].add(extract_chapter_bucket(ch))
            for obs in c.get("observedSpeakers") or []:
                oname = obs.get("name")
                cnt = int(obs.get("count") or 0)
                if isinstance(oname, str) and cnt > 0:
                    target_observed_speakers[eid][oname] += cnt
                    cn = clean_name(oname)
                    if cn and cn != oname:
                        target_observed_speakers[eid][cn] += cnt
            num = _extract_pack_num(p)
            if num and eid not in num_to_targets[num]:
                num_to_targets[num].append(eid)
        # 预计算目标实体的 observedSpeakers 排名与占比（过滤偶发对话搭档噪声）
        obs_items = sorted(
            target_observed_speakers[eid].items(), key=lambda kv: (-kv[1], kv[0])
        )
        obs_total = sum(v for _k, v in obs_items) or 1
        target_speaker_ranks[eid] = {
            k: (rank, v / obs_total) for rank, (k, v) in enumerate(obs_items, start=1)
        }
        for nm in names_for_eid:
            if nm and eid not in name_to_targets[nm]:
                name_to_targets[nm].append(eid)

    # 识别可疑孤立源包（尚未归属干员实体的非泛称立绘包）
    source_packs: list[str] = []
    for pid, c in sorted(characters.items()):
        if c.get("nonCharacter"):
            continue
        ov = names_override.get(pid) or {}
        if ov.get("nonCharacter") is True:
            continue
        if c.get("isGenericNpc") or ov.get("generic") is True:
            continue
        if c.get("charId"):
            continue  # 已有明确 PRTS charId 的干员包不作为孤立 NPC 源
        eid = c.get("entityId") or ""
        if eid in target_entities and target_entities[eid]["isOperator"]:
            continue  # 已归属 char_* 干员实体的 avg_npc_* 换装/剧情包不再作为孤立源
        if eid in already_merged_from:
            continue
        source_packs.append(pid)

    # L3 PRTS 元数据（联网或复用本地缓存）
    prts_meta: dict[str, Any] = {"redirects": {}, "fileusage": {}}
    if enable_prts or prts_cache_path.is_file():
        query_names: list[str] = []
        query_packs: list[str] = []
        for pid in source_packs:
            c = characters[pid]
            freq = int(c.get("frequency") or 0)
            ov = names_override.get(pid) or {}
            nm = clean_name(ov.get("name") or c.get("name") or c.get("canonicalName") or "")
            if _is_usable_name(nm) and (freq >= 5 or pid in BENCHMARK_SOURCE_PACKS):
                query_names.append(nm)
            if (pid.startswith(("avg_npc_", "avg_", "npc_")) and freq >= 10) or pid in BENCHMARK_SOURCE_PACKS:
                query_packs.append(pid)
        if enable_prts:
            prts_meta = fetch_prts_metadata(
                npc_names=query_names,
                npc_pack_ids=query_packs,
                cache_path=prts_cache_path,
                refresh=refresh_prts,
            )
        elif prts_cache_path.is_file():
            prts_meta = _load_json(prts_cache_path)

    # 汇总候选：(sourcePack, targetEntityId) -> signals list
    pair_signals: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)

    def add_signal(src_pid: str, tgt_eid: str, layer: str, rule: str, score: float, detail: str) -> None:
        src_eid = (characters.get(src_pid) or {}).get("entityId")
        if not tgt_eid or src_eid == tgt_eid:
            return
        if tgt_eid not in target_entities:
            return
        pair_signals[(src_pid, tgt_eid)].append(
            {"layer": layer, "rule": rule, "score": score, "detail": detail}
        )

    for pid in source_packs:
        c = characters[pid]
        ov = names_override.get(pid) or {}
        raw_name = str(c.get("name") or c.get("canonicalName") or "").strip()
        ov_name = str(ov.get("name") or "").strip()
        cleaned_raw = clean_name(raw_name)
        cleaned_ov = clean_name(ov_name)
        src_chapters = {extract_chapter_bucket(ch) for ch in (c.get("chapters") or [])}
        src_obs = {o["name"]: int(o.get("count") or 0) for o in (c.get("observedSpeakers") or []) if o.get("name")}

        # --- L1a: ? / ？ / 引号剥离（保留唯一主角 博士? -> npc:博士） ---
        src_eid_cur = c.get("entityId")
        if raw_name and raw_name != cleaned_raw and (
            _is_usable_name(cleaned_raw) or cleaned_raw == "博士"
        ):
            matches = [
                e for e in (name_to_targets.get(cleaned_raw) or []) if e != src_eid_cur
            ]
            op_matches = [e for e in matches if target_entities[e]["isOperator"]] or matches
            if len(op_matches) == 1:
                add_signal(
                    pid,
                    op_matches[0],
                    "L1",
                    "strip_question_or_quote",
                    0.96,
                    f"规范名 {raw_name!r} 剥离标点 -> {cleaned_raw!r} 唯一命中",
                )

        # --- L1b: 包名编号段对齐 (avg_<num>_* -> char_<num>_*) ---
        num = _extract_pack_num(pid)
        if num:
            num_matches = [e for e in (num_to_targets.get(num) or []) if target_entities[e]["isOperator"]]
            if len(num_matches) == 1:
                add_signal(
                    pid,
                    num_matches[0],
                    "L1",
                    "pack_numeric_code_match",
                    0.95,
                    f"包名编号段 {num} 唯一对齐干员实体 {num_matches[0]}",
                )

        # --- L1c: character_names.json 已人工/PRTS 核出目标实体主名 ---
        if cleaned_ov and _is_usable_name(cleaned_ov):
            ov_matches = [e for e in (name_to_targets.get(cleaned_ov) or []) if target_entities[e]["isOperator"]]
            if len(ov_matches) == 1:
                src_tag = ov.get("source") or "override"
                add_signal(
                    pid,
                    ov_matches[0],
                    "L1",
                    "character_names_override_match",
                    0.93 if "prts" in str(src_tag) or "manual" in str(src_tag) else 0.84,
                    f"character_names.json ({src_tag}) 命名 {cleaned_ov!r} 命中目标实体",
                )

        # --- L2a: observedSpeakers 跨包交叉命中 ---
        cand_names_for_l2 = [nm for nm in {cleaned_raw, cleaned_ov} if _is_usable_name(nm)]
        if cand_names_for_l2:
            for tgt_eid, tinfo in target_entities.items():
                if not tinfo["isOperator"]:
                    continue
                shared_ch = sorted((src_chapters & target_chapters[tgt_eid]) - {""})
                if not shared_ch:
                    continue
                # 正向：孤立包主名在目标实体 observedSpeakers 中显著命中（Top-2 或占比>=5% 或名字互含，抑制普通对话搭档噪声）
                t_cname = tinfo["cleanName"]
                for nm in cand_names_for_l2:
                    hit_cnt = target_observed_speakers[tgt_eid].get(nm, 0)
                    if hit_cnt < 2:
                        continue
                    rank, ratio = target_speaker_ranks[tgt_eid].get(nm, (99, 0.0))
                    is_name_overlap = len(nm) >= 2 and len(t_cname) >= 2 and (nm in t_cname or t_cname in nm)
                    if rank <= 2 or ratio >= 0.05 or is_name_overlap:
                        add_signal(
                            pid,
                            tgt_eid,
                            "L2",
                            "observed_speakers_cross_hit",
                            0.86 if (hit_cnt >= 5 and (rank <= 2 or ratio >= 0.10)) else 0.78,
                            f"主名 {nm!r} 在目标实体 observedSpeakers 命中 {hit_cnt} 次（rank #{rank}, {ratio:.1%}），共现章节 {shared_ch[:2]}",
                        )
                # 反向：目标实体名出现在孤立包 observedSpeakers 中（仅作辅佐，需结合子串或高占比）
                t_cname = tinfo["cleanName"]
                rev_cnt = src_obs.get(t_cname, 0)
                if rev_cnt >= 3 and any(
                    (nm in t_cname or t_cname in nm) and nm != t_cname
                    for nm in cand_names_for_l2
                ):
                    add_signal(
                        pid,
                        tgt_eid,
                        "L2",
                        "reverse_speaker_and_substring",
                        0.82,
                        f"目标名 {t_cname!r} 出现在源包 observedSpeakers({rev_cnt}) 且名称互含",
                    )

        # --- L2b: 同活动/章节内名称严格子串/前缀匹配 ---
        for nm in cand_names_for_l2:
            if len(nm) < 2:
                continue
            for tgt_eid, tinfo in target_entities.items():
                if not tinfo["isOperator"]:
                    continue
                t_cname = tinfo["cleanName"]
                if nm == t_cname or len(t_cname) < 2:
                    continue
                # 仅当较短名长度>=2，且属于前缀或明确包含关系，且共享活动章节
                is_sub = (
                    (len(nm) >= 2 and (t_cname.startswith(nm) or (len(nm) >= 3 and nm in t_cname)))
                    or (len(t_cname) >= 2 and (nm.startswith(t_cname) or (len(t_cname) >= 3 and t_cname in nm)))
                )
                if not is_sub:
                    continue
                shared_ch = sorted((src_chapters & target_chapters[tgt_eid]) - {""})
                if shared_ch:
                    add_signal(
                        pid,
                        tgt_eid,
                        "L2",
                        "same_activity_name_substring",
                        0.76,
                        f"同活动章节 {shared_ch[:2]} 内名称包含：{nm!r} ↔ {t_cname!r}",
                    )

        # --- L3a: PRTS redirects（精确匹配 + 称号前缀后缀匹配，如 烛骑士 -> 烛骑士薇薇安娜 -> 薇薇安娜） ---
        redir_dict = prts_meta.get("redirects") or {}
        for nm in cand_names_for_l2:
            redir_target = redir_dict.get(nm)
            if isinstance(redir_target, str) and redir_target and redir_target != nm:
                rt_clean = clean_name(redir_target)
                matches = [e for e in (name_to_targets.get(rt_clean) or []) if target_entities[e]["isOperator"]]
                rule_name = "prts_redirect"
                score_val = 0.95
                if not matches and len(rt_clean) >= 3:
                    suffix_hits = [
                        e
                        for e, tinfo in target_entities.items()
                        if tinfo["isOperator"]
                        and len(tinfo["cleanName"]) >= 2
                        and rt_clean.endswith(tinfo["cleanName"])
                    ]
                    if len(suffix_hits) == 1:
                        matches = suffix_hits
                        rule_name = "prts_redirect_title_suffix"
                        score_val = 0.94
                if len(matches) == 1:
                    add_signal(
                        pid,
                        matches[0],
                        "L3",
                        rule_name,
                        score_val,
                        f"PRTS 词条重定向：{nm!r} → {redir_target!r}",
                    )

        # --- L3b: PRTS fileusage 反查 ---
        fu_dict = prts_meta.get("fileusage") or {}
        used_pages = fu_dict.get(pid) or []
        if used_pages:
            matched_eids: set[str] = set()
            for page_title in used_pages:
                pt_clean = clean_name(page_title)
                exact_hits = [
                    e for e in (name_to_targets.get(pt_clean) or []) if target_entities[e]["isOperator"]
                ]
                if exact_hits:
                    matched_eids.update(exact_hits)
                elif len(pt_clean) >= 3:
                    suf_hits = [
                        e
                        for e, tinfo in target_entities.items()
                        if tinfo["isOperator"]
                        and len(tinfo["cleanName"]) >= 2
                        and pt_clean.endswith(tinfo["cleanName"])
                    ]
                    if len(suf_hits) == 1:
                        matched_eids.add(suf_hits[0])
            if len(matched_eids) == 1:
                only_eid = next(iter(matched_eids))
                add_signal(
                    pid,
                    only_eid,
                    "L3",
                    "prts_fileusage",
                    0.94,
                    f"PRTS 干员页剧情立绘嵌入反查命中：{used_pages[:3]}",
                )

    # 聚合为候选列表（每个 sourcePack 保留得分最高的 Top-1；仅当次佳同为 L1/L3 强信号时保留 Top-2）
    by_source: dict[str, list[tuple[str, list[dict[str, Any]]]]] = defaultdict(list)
    for (src_pid, tgt_eid), sigs in pair_signals.items():
        by_source[src_pid].append((tgt_eid, sigs))

    raw_candidates: list[dict[str, Any]] = []
    for src_pid, tgt_list in sorted(by_source.items()):
        c = characters[src_pid]
        ov = names_override.get(src_pid) or {}
        src_eid = str(c.get("entityId") or f"pack:{src_pid}")
        src_ent_packs = list((entities.get(src_eid) or {}).get("packs") or [src_pid])
        src_name = str(c.get("name") or ov.get("name") or c.get("canonicalName") or src_pid)

        scored: list[tuple[float, str, list[dict[str, Any]]]] = []
        for tgt_eid, sigs in tgt_list:
            # 综合置信度：最高单层分 + 跨层交叉加分
            layers = sorted({s["layer"] for s in sigs})
            base_score = max(s["score"] for s in sigs)
            bonus = min(0.06, 0.03 * (len(layers) - 1))
            total_score = round(min(0.99, base_score + bonus), 3)
            scored.append((total_score, tgt_eid, sigs))

        scored.sort(key=lambda x: (-x[0], -target_entities[x[1]]["totalFrequency"], x[1]))
        # 保留最佳匹配；若最佳已是强确定信号(L1/L3)，仅当次佳同具 L1/L3 时保留次佳
        top_layers = {s["layer"] for s in scored[0][2]}
        keep = [scored[0]]
        if len(scored) > 1:
            second_layers = {s["layer"] for s in scored[1][2]}
            if ("L1" in second_layers or "L3" in second_layers) or (
                "L1" not in top_layers and "L3" not in top_layers and scored[1][0] >= 0.85
            ):
                keep.append(scored[1])

        for score, tgt_eid, sigs in keep:
            tinfo = target_entities[tgt_eid]
            tgt_primary = _pick_target_primary_pack(tgt_eid, entities, characters)
            layers = sorted({s["layer"] for s in sigs})
            # 建议补入父实体的 extraAliases
            alias_cands: list[str] = []
            for a in (clean_name(c.get("name")), clean_name(ov.get("name")), *(ov.get("extraAliases") or [])):
                if _is_usable_name(a) and a != tinfo["canonicalName"] and a != tinfo["cleanName"]:
                    if a not in alias_cands:
                        alias_cands.append(a)
            raw_candidates.append(
                {
                    "sourcePack": src_pid,
                    "sourceEntityId": src_eid,
                    "sourceEntityPackCount": len(src_ent_packs),
                    "sourceName": src_name,
                    "sourceFrequency": int(c.get("frequency") or 0),
                    "targetEntityId": tgt_eid,
                    "targetCanonicalName": tinfo["canonicalName"],
                    "targetPrimaryPack": tgt_primary,
                    "targetPacks": tinfo["packs"],
                    "confidence": score,
                    "layers": layers,
                    "signals": sigs,
                    "mergeRule": {
                        "entityId": tgt_eid,
                        "fromEntityId": src_eid,
                    },
                    "suggestedExtraAliases": alias_cands,
                    "isBenchmark": src_pid in BENCHMARK_SOURCE_PACKS,
                }
            )

    # 硬防呆：同屏共存扫描
    cooccur_map: dict[tuple[str, int], dict[str, Any]] = {}
    if not skip_cooccurrence and raw_candidates:
        pair_specs = [(cand["sourcePack"], set(cand["targetPacks"])) for cand in raw_candidates]
        cooccur_map = scan_onscreen_cooccurrence(assets_root / "1_stories", pair_specs)

    for idx, cand in enumerate(raw_candidates):
        co = cooccur_map.get((cand["sourcePack"], idx)) or {"count": 0, "sampleChapters": []}
        cand["coOccursOnScreen"] = int(co["count"])
        cand["coOccurSampleChapters"] = list(co["sampleChapters"])
        cand["coOccurWarning"] = cand["coOccursOnScreen"] > 0
        cand["riskLevel"] = (
            "HIGH_COOCCUR_BLOCK"
            if cand["coOccurWarning"]
            else ("LOW_SAFE" if cand["confidence"] >= 0.90 else "MEDIUM_REVIEW")
        )
        # 不把臃肿的 targetPacks 列表重复写进最终 JSON（保留数量即可）
        cand["targetPackCount"] = len(cand.pop("targetPacks"))

    # 排序：高置信且无冲突优先，基准项次之，按频次降序
    raw_candidates.sort(
        key=lambda x: (
            0 if (not x["coOccurWarning"] and x["confidence"] >= 0.90) else (1 if not x["coOccurWarning"] else 2),
            -x["confidence"],
            -x["sourceFrequency"],
            x["sourcePack"],
        )
    )

    # 盘点高频多形态干员中仅标 [常规] 的基础包 Top-50
    regular_base_packs: list[dict[str, Any]] = []
    for eid, ent in entities.items():
        packs = list(ent.get("packs") or [])
        if len(packs) <= 1 or ent.get("isGenericNpc"):
            continue
        is_op = any(bool((characters.get(p) or {}).get("charId")) for p in packs)
        if not is_op:
            continue
        for pid in packs:
            c = characters.get(pid) or {}
            st = states_override.get(pid) or {}
            if st.get("visualDuplicateOf"):
                continue
            role = st.get("packRole") or c.get("packRole")
            label = st.get("stateLabel") or c.get("stateLabel")
            vdiff = st.get("visualDiff") or c.get("visualDiff")
            if role in ("operator", "story_default") and (not label or label == "常规") and not vdiff:
                regular_base_packs.append(
                    {
                        "entityId": eid,
                        "canonicalName": ent.get("canonicalName"),
                        "packId": pid,
                        "packRole": role,
                        "stateLabel": label or "常规",
                        "frequency": int(c.get("frequency") or 0),
                        "entityPackCount": len(packs),
                    }
                )
    regular_base_packs.sort(key=lambda r: (-r["frequency"], -r["entityPackCount"], r["packId"]))

    # 验收 4 个已知内测案例（按排序后的最高优先候选命中，不被低置信次佳覆盖）
    by_src: dict[str, dict[str, Any]] = {}
    for cand in raw_candidates:
        by_src.setdefault(cand["sourcePack"], cand)
    question_packs_in_catalog = [
        pid
        for pid, c in sorted(characters.items())
        if any(str(x or "").endswith(("?", "？")) for x in (c.get("name"), c.get("canonicalName")))
        and not c.get("isGenericNpc")
        and clean_name(c.get("name") or c.get("canonicalName")) != "罗德岛近卫干员"
    ]
    benchmark_check = {
        "viviana": {
            "avg_npc_1121_1": by_src.get("avg_npc_1121_1"),
            "avg_npc_215_1": by_src.get("avg_npc_215_1"),
        },
        "reed": {
            "avg_npc_1694_1": by_src.get("avg_npc_1694_1"),
            "avg_npc_1684_1": by_src.get("avg_npc_1684_1"),
        },
        "la_pluma": {
            "avg_421_laplum_1": by_src.get("avg_421_laplum_1"),
        },
        "question_suffix_packs": {
            pid: by_src.get(pid) for pid in question_packs_in_catalog
        },
    }

    summary = {
        "totalCandidates": len(raw_candidates),
        "safeHighConfidence": sum(1 for c in raw_candidates if not c["coOccurWarning"] and c["confidence"] >= 0.90),
        "mediumReview": sum(1 for c in raw_candidates if not c["coOccurWarning"] and c["confidence"] < 0.90),
        "coOccurBlocked": sum(1 for c in raw_candidates if c["coOccurWarning"]),
        "byLayer": {
            "L1": sum(1 for c in raw_candidates if "L1" in c["layers"]),
            "L2": sum(1 for c in raw_candidates if "L2" in c["layers"]),
            "L3": sum(1 for c in raw_candidates if "L3" in c["layers"]),
        },
        "regularBasePacksTotal": len(regular_base_packs),
    }

    return {
        "schemaVersion": 1,
        "summary": summary,
        "benchmarkCheck": benchmark_check,
        "candidates": raw_candidates,
        "regularBasePacksTop50": regular_base_packs[:50],
    }


def _resolve_pack_base_image(
    pack_id: str,
    portrait_layouts: Mapping[str, Any],
    assets_root: Path,
) -> tuple[Path | None, Path | None, list[int] | None]:
    portraits = portrait_layouts.get("portraits") or {}
    pl = portraits.get(pack_id)
    pack_dir = assets_root / "4_visual_assets" / "characters" / pack_id
    if not pack_dir.is_dir():
        return None, None, None
    files_by_low = {f.name.lower(): f for f in pack_dir.iterdir() if f.is_file()}
    body_name = (pl or {}).get("bodySprite") if isinstance(pl, Mapping) else None
    sprites = (pl or {}).get("sprites") or [] if isinstance(pl, Mapping) else []

    chosen_sprite: Mapping[str, Any] | None = None
    if body_name:
        for sp in sprites:
            if sp.get("name") == body_name:
                chosen_sprite = sp
                break
    if chosen_sprite is None and sprites:
        for sp in sprites:
            if sp.get("isBody") or sp.get("isWholeBody"):
                chosen_sprite = sp
                break
    if chosen_sprite is None and sprites:
        chosen_sprite = sprites[0]

    rgb_path: Path | None = None
    alpha_path: Path | None = None
    bbox: list[int] | None = None

    if chosen_sprite:
        nm = str(chosen_sprite.get("name") or "")
        for cand in (f"{nm}.png", f"{pack_id}.png", nm):
            if cand.lower() in files_by_low:
                rgb_path = files_by_low[cand.lower()]
                break
        al = chosen_sprite.get("alpha")
        if isinstance(al, str) and al:
            for cand in (f"{al}.png", al):
                if cand.lower() in files_by_low:
                    alpha_path = files_by_low[cand.lower()]
                    break
        if isinstance(chosen_sprite.get("bbox"), list) and len(chosen_sprite["bbox"]) == 4:
            bbox = chosen_sprite["bbox"]

    if rgb_path is None:
        # 兜底找最大非 alpha PNG
        pngs = [f for f in pack_dir.glob("*.png") if "[alpha]" not in f.name.lower()]
        if pngs:
            pngs.sort(key=lambda p: (-p.stat().st_size, p.name))
            rgb_path = pngs[0]
            a_cand = f"{rgb_path.stem}[alpha].png".lower()
            if a_cand in files_by_low:
                alpha_path = files_by_low[a_cand]

    return rgb_path, alpha_path, bbox


def build_pilot_grid(
    *,
    candidates: Sequence[Mapping[str, Any]],
    portrait_layouts_path: Path = DEFAULT_PORTRAIT_LAYOUTS,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    out_png: Path = DEFAULT_GRID_OUT,
    max_pairs: int = 30,
) -> list[dict[str, Any]]:
    """选出 Top-30（必含 4 基准组 + 全部 coOccursOnScreen>0 预警样本）并调用 _compose_pose_grid.mjs 拼图。"""
    portrait_layouts = _load_json(portrait_layouts_path)
    selected: list[Mapping[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()

    def try_add(cand: Mapping[str, Any]) -> None:
        if len(selected) >= max_pairs:
            return
        k = (str(cand["sourcePack"]), str(cand["targetEntityId"]))
        if k in seen_keys:
            return
        src_rgb, _, _ = _resolve_pack_base_image(cand["sourcePack"], portrait_layouts, assets_root)
        tgt_pack = cand.get("targetPrimaryPack")
        tgt_rgb, _, _ = (
            _resolve_pack_base_image(tgt_pack, portrait_layouts, assets_root)
            if isinstance(tgt_pack, str)
            else (None, None, None)
        )
        if src_rgb is None or tgt_rgb is None:
            return
        seen_keys.add(k)
        selected.append(cand)

    # 1. 必含 4 个基准组
    for cand in candidates:
        if cand.get("isBenchmark"):
            try_add(cand)
    # 2. 必含所有 coOccursOnScreen > 0 预警样例
    for cand in candidates:
        if cand.get("coOccurWarning"):
            try_add(cand)
    # 3. 补齐至 Top-30（高置信优先）
    for cand in candidates:
        try_add(cand)

    if not selected:
        return []

    cells: list[dict[str, Any]] = []
    legend: list[dict[str, Any]] = []
    for idx, cand in enumerate(selected, start=1):
        s_rgb, s_alpha, s_bbox = _resolve_pack_base_image(cand["sourcePack"], portrait_layouts, assets_root)
        t_rgb, t_alpha, t_bbox = _resolve_pack_base_image(str(cand["targetPrimaryPack"]), portrait_layouts, assets_root)
        assert s_rgb is not None and t_rgb is not None
        cells.append(
            {
                "rgbPath": str(s_rgb.resolve()),
                "alphaPath": str(s_alpha.resolve()) if s_alpha else None,
                "bbox": s_bbox,
                "label": f"#{idx}",
            }
        )
        cells.append(
            {
                "rgbPath": str(t_rgb.resolve()),
                "alphaPath": str(t_alpha.resolve()) if t_alpha else None,
                "bbox": t_bbox,
                "label": f"G{idx}",
            }
        )
        legend.append(
            {
                "pairIndex": idx,
                "leftLabel": f"#{idx}",
                "rightLabel": f"G{idx}",
                "sourcePack": cand["sourcePack"],
                "sourceName": cand["sourceName"],
                "targetEntityId": cand["targetEntityId"],
                "targetCanonicalName": cand["targetCanonicalName"],
                "targetPrimaryPack": cand["targetPrimaryPack"],
                "confidence": cand["confidence"],
                "layers": cand["layers"],
                "coOccursOnScreen": cand["coOccursOnScreen"],
                "coOccurWarning": cand["coOccurWarning"],
            }
        )

    cols = 6  # 每行 3 对（左 #N = 源包，右 GN = 目标主包）
    rows = (len(cells) + cols - 1) // cols
    job = [
        {
            "outPath": str(out_png.resolve()),
            "cols": cols,
            "rows": rows,
            "cellW": 320,
            "cellH": 420,
            "cells": cells,
        }
    ]
    out_png.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        ["node", str(COMPOSE_POSE_GRID)],
        input=json.dumps(job, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"跨名候选拼图生成失败：{proc.stderr or proc.stdout}")
    return legend


def render_pilot_report(result: Mapping[str, Any], grid_legend: Sequence[Mapping[str, Any]], grid_path: Path) -> str:
    s = result["summary"]
    lines = [
        "# 跨名/幼名/称号/?尾缀多形态发现试跑报告（`entity_merge_pilot_report`）",
        "",
        "> 本报告为**只读发现试跑结果**，尚未修改 `data/overrides/character_entities.json`；人工验收后方可正式落盘 `merges`。",
        f"> 核验拼图：`{grid_path.as_posix()}`（每对左侧 `#N` 为孤立源包，右侧 `GN` 为目标实体主包，均经 RGB+`[alpha]` 实时去背）。",
        "",
        "## 1. 总览统计",
        "",
        f"- 发现跨名合并候选总数：**{s['totalCandidates']}** 条",
        f"  - 安全高置信（`confidence >= 0.90` 且 `coOccursOnScreen == 0`）：**{s['safeHighConfidence']}** 条",
        f"  - 中置信待人工复核（`coOccursOnScreen == 0`）：**{s['mediumReview']}** 条",
        f"  - **同屏共存高危拦截（`coOccursOnScreen > 0`）**：**{s['coOccurBlocked']}** 条（强制标红防误合并亲属/姐妹/替身）",
        f"- 各层命中覆盖：L1={s['byLayer']['L1']} / L2={s['byLayer']['L2']} / L3={s['byLayer']['L3']}",
        "",
        "## 2. 四大已知内测案例验收",
        "",
        "| 内测案例 | 源包 | 命中状态 | 目标实体 | 层级 | 置信度 | 同屏共存 | 建议 `merges` 规则 | 建议 `extraAliases` |",
        "| --- | --- | --- | --- | --- | ---: | ---: | --- | --- |",
    ]
    bc = result["benchmarkCheck"]
    bench_rows = [
        ("薇薇安娜（幼年）", "avg_npc_1121_1", bc["viviana"].get("avg_npc_1121_1")),
        ("薇薇安娜（烛骑士）", "avg_npc_215_1", bc["viviana"].get("avg_npc_215_1")),
        ("苇草（本名拉芙希妮）", "avg_npc_1694_1", bc["reed"].get("avg_npc_1694_1")),
        ("苇草（幼年）", "avg_npc_1684_1", bc["reed"].get("avg_npc_1684_1")),
        ("羽毛笔（拉菲艾拉）", "avg_421_laplum_1", bc["la_pluma"].get("avg_421_laplum_1")),
    ]
    for pid, cand in sorted((bc.get("question_suffix_packs") or {}).items()):
        bench_rows.append((f"`?` 尾缀包", pid, cand))

    for label, pid, cand in bench_rows:
        if cand:
            rule = f"`{cand['mergeRule']['fromEntityId']} → {cand['mergeRule']['entityId']}`"
            aliases = "、".join(cand.get("suggestedExtraAliases") or []) or "-"
            warn = f"⚠️ {cand['coOccursOnScreen']}" if cand["coOccurWarning"] else "0"
            lines.append(
                f"| {label} | `{pid}` ({cand['sourceName']}) | ✅ 命中 | `{cand['targetEntityId']}` ({cand['targetCanonicalName']}) | "
                f"{'+'.join(cand['layers'])} | {cand['confidence']:.2f} | {warn} | {rule} | {aliases} |"
            )
        else:
            lines.append(f"| {label} | `{pid}` | ❌ 未命中 | - | - | - | - | - | - |")

    lines.extend(["", "## 3. 同屏共存硬防呆拦截清单（`coOccursOnScreen > 0`）", ""])
    blocked = [c for c in result["candidates"] if c["coOccurWarning"]]
    if not blocked:
        lines.append("> 本轮候选无同屏共存冲突。")
    else:
        lines.extend(
            [
                "| 源包 | 源名 | 候选目标实体 | 触发层 | 置信度 | 同屏次数 | 共现样例章节 |",
                "| --- | --- | --- | --- | ---: | ---: | --- |",
            ]
        )
        for c in blocked:
            ch = " / ".join(c.get("coOccurSampleChapters") or [])
            lines.append(
                f"| `{c['sourcePack']}` | {c['sourceName']} | `{c['targetEntityId']}` ({c['targetCanonicalName']}) | "
                f"{'+'.join(c['layers'])} | {c['confidence']:.2f} | **{c['coOccursOnScreen']}** | `{ch}` |"
            )

    lines.extend(["", "## 4. Top-30 并排拼图索引（`entity_merge_pilot_grid.png`）", ""])
    lines.extend(
        [
            "| 编号 | 左图源包 (`#N`) | 右图目标主包 (`GN`) | 层级 | 置信度 | 同屏次数 | 风险标识 |",
            "| ---: | --- | --- | --- | ---: | ---: | --- |",
        ]
    )
    for item in grid_legend:
        risk = "🔴 HIGH_COOCCUR" if item["coOccurWarning"] else ("🟢 SAFE" if item["confidence"] >= 0.90 else "🟡 REVIEW")
        lines.append(
            f"| {item['pairIndex']} | `{item['leftLabel']}` `{item['sourcePack']}` ({item['sourceName']}) | "
            f"`{item['rightLabel']}` `{item['targetPrimaryPack']}` ({item['targetCanonicalName']}) | "
            f"{'+'.join(item['layers'])} | {item['confidence']:.2f} | {item['coOccursOnScreen']} | {risk} |"
        )

    lines.extend(
        [
            "",
            f"## 5. 高频多形态干员仅标 `[常规]` 基础包盘点（共 {s['regularBasePacksTotal']} 个，下附 Top-50）",
            "",
            "> 后续拟为以下基础常规包补充简洁着装/时期锚点与本名 `extraAliases`，消除与换装/异格包的信息不对称。",
            "",
            "| 排名 | 干员实体 | 规范名 | 基础包 ID | `packRole` | 剧本频次 | 实体总包数 |",
            "| ---: | --- | --- | --- | --- | ---: | ---: |",
        ]
    )
    for rank, row in enumerate(result.get("regularBasePacksTop50") or [], start=1):
        lines.append(
            f"| {rank} | `{row['entityId']}` | {row['canonicalName']} | `{row['packId']}` | "
            f"`{row['packRole']}` | {row['frequency']} | {row['entityPackCount']} |"
        )
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="跨名/幼名/称号/?尾缀多形态实体 4 层发现与试跑拼图")
    parser.add_argument("--enable-prts", action="store_true", help="联网只读查询 PRTS redirects/fileusage 元数据")
    parser.add_argument("--refresh-prts", action="store_true", help="忽略本地 PRTS 元数据缓存强制重抓")
    parser.add_argument("--prts-fetch-only", action="store_true", help="仅联网拉取并缓存 PRTS 元数据")
    parser.add_argument("--skip-grid", action="store_true", help="跳过 Top-30 拼图渲染")
    parser.add_argument("--out-json", default=str(DEFAULT_CANDIDATES_OUT))
    parser.add_argument("--out-report", default=str(DEFAULT_REPORT_OUT))
    parser.add_argument("--out-grid", default=str(DEFAULT_GRID_OUT))
    args = parser.parse_args(argv)

    if args.prts_fetch_only:
        discover_cross_name_entities(enable_prts=True, refresh_prts=args.refresh_prts, skip_cooccurrence=True)
        print(f"[discover-entities] PRTS metadata cached -> {DEFAULT_PRTS_CACHE}")
        return 0

    result = discover_cross_name_entities(
        enable_prts=args.enable_prts,
        refresh_prts=args.refresh_prts,
    )
    legend: list[dict[str, Any]] = []
    grid_path = Path(args.out_grid)
    if not args.skip_grid:
        legend = build_pilot_grid(candidates=result["candidates"], out_png=grid_path)
    result["gridLegend"] = legend

    out_json = Path(args.out_json)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    out_report = Path(args.out_report)
    out_report.parent.mkdir(parents=True, exist_ok=True)
    out_report.write_text(render_pilot_report(result, legend, grid_path), encoding="utf-8")

    s = result["summary"]
    print(
        f"[discover-entities] total={s['totalCandidates']} safe={s['safeHighConfidence']} "
        f"review={s['mediumReview']} coOccurBlocked={s['coOccurBlocked']} "
        f"regularBase={s['regularBasePacksTotal']} gridPairs={len(legend)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
