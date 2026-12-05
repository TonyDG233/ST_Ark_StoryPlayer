#!/usr/bin/env python3
"""从官方公开游戏元数据表确定性同步全仓剧情/活动/主线/密录/集成战略中文标题 → data/generated/story_titles.json。

特点：
- 仅提取官方活动名、主线章节名、集成战略主题名与关卡/密录标题元数据，绝不写入任何剧情对话正文；
- 按本仓库 5 张目录表实际引用过的章节路径做覆盖率对账，彻底淘汰手写硬编码与靠印象猜测；
- 支持 --local-dir 读取本地 excel 目录，默认从公开 ArknightsGamedata 镜像拉取；
- 输出确定性排序、不含易变时间戳以外的非必要字段，供 scripts/calibrator/server.py 与 story_titles.py 统一读取。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
import time
from typing import Any, Mapping
from urllib.error import URLError
from urllib.request import Request, urlopen

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = DEFAULT_ROOT / "data" / "generated" / "story_titles.json"

# 仅使用 PRTS 官方 Torappu 元数据接口（与 sync_prts_updates.py 同源，CC BY-NC-SA 4.0），严禁引入无协议第三方仓库
PRTS_EXCEL_BASE = "https://torappu.prts.wiki/gamedata/latest/excel"
MIN_INTERVAL_SEC = 0.4

TABLES_TO_FETCH: tuple[str, ...] = (
    "story_review_table.json",
    "zone_table.json",
    "activity_table.json",
    "roguelike_topic_table.json",
)

_ACT_CODE_RE = re.compile(r"(?:^|/|_)((?:act\d+[a-z0-9]*)|(?:a001))(?=$|_|\.)", re.IGNORECASE)
_MAIN_ZONE_RE = re.compile(r"^main_(\d+)$", re.IGNORECASE)
_ROGUE_ID_RE = re.compile(r"rogue_?(\d+)", re.IGNORECASE)


def _fetch_json(table_name: str, *, local_dir: Path | None = None, timeout: int = 30) -> tuple[Any, str]:
    if local_dir is not None:
        fp = local_dir / table_name
        if fp.is_file():
            return json.loads(fp.read_text(encoding="utf-8")), f"local:{fp.name}"
    url = f"{PRTS_EXCEL_BASE}/{table_name}"
    req = Request(url, headers={"User-Agent": "ST_Ark_StoryPlayer-PRTSMetadataSync/1.0"})
    try:
        with urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw), url
    except (URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"无法从 PRTS 获取元数据表 {table_name}：{exc}") from exc


def _collect_repo_chapter_refs(repo_root: Path) -> tuple[set[str], set[str]]:
    """扫描全仓 5 张目录表，收集实际引用的全部章节 stem 与活动代号。"""
    stems: set[str] = set()
    act_codes: set[str] = set()
    catalogs = (
        ("data/generated/character_catalog.json", "characters"),
        ("data/generated/background_catalog.json", "backgrounds"),
        ("data/generated/bgm_catalog.json", "bgm"),
        ("data/generated/sfx_catalog.json", "sfx"),
        ("data/generated/cg_catalog.json", "cgs"),
    )
    for rel, root_key in catalogs:
        fp = repo_root / rel
        if not fp.is_file():
            continue
        doc = json.loads(fp.read_text(encoding="utf-8"))
        for entry in (doc.get(root_key) or {}).values():
            if not isinstance(entry, Mapping):
                continue
            for ch in entry.get("chapters") or []:
                s = ch.get("chapter") if isinstance(ch, Mapping) else str(ch)
                s = str(s or "").strip()
                if not s:
                    continue
                stem = Path(s).stem.lower()
                if stem:
                    stems.add(stem)
                for m in _ACT_CODE_RE.finditer(s.lower()):
                    act_codes.add(m.group(1).lower())
    return stems, act_codes


def build_story_titles_doc(
    *,
    review_table: Mapping[str, Any],
    zone_table: Mapping[str, Any],
    activity_table: Mapping[str, Any],
    roguelike_table: Mapping[str, Any],
    referenced_stems: set[str],
    sources: Mapping[str, str],
) -> dict[str, Any]:
    activities: dict[str, str] = {}
    main_chapters: dict[str, str] = {}
    rogue_themes: dict[str, str] = {}
    stories: dict[str, dict[str, str]] = {}

    # 1. 主线章节标题（zone_table.json -> zones.main_XX）
    zones = zone_table.get("zones") if isinstance(zone_table, Mapping) else {}
    if isinstance(zones, Mapping):
        for zid, z in zones.items():
            if not isinstance(z, Mapping):
                continue
            m = _MAIN_ZONE_RE.match(str(zid))
            if not m:
                continue
            ep = int(m.group(1))
            key = f"main_{ep:02d}"
            first = str(z.get("zoneNameFirst") or "").strip()
            second = str(z.get("zoneNameSecond") or "").strip()
            if first and second:
                title = f"{first}·{second}"
            else:
                title = second or first
            if title:
                main_chapters[key] = title

    # 2. 活动表（activity_table.json -> basicInfo）
    basic_info = activity_table.get("basicInfo") if isinstance(activity_table, Mapping) else {}
    if isinstance(basic_info, Mapping):
        for aid, info in basic_info.items():
            if not isinstance(info, Mapping):
                continue
            name = str(info.get("name") or "").strip()
            if not name:
                continue
            low_id = str(aid).strip().lower()
            activities[low_id] = name
            # 兼容复刻后缀 _perm / _rep 映射基名（仅在基名尚无记录时补齐）
            base_m = re.match(r"^(act\d+[a-z0-9]*?)(?:_rep|_perm|_r\d+)$", low_id)
            if base_m and base_m.group(1) not in activities:
                activities[base_m.group(1)] = name

    # 3. 剧情回想表（story_review_table.json：权威覆盖活动名 + 精确关卡/密录 stem 映射）
    if isinstance(review_table, Mapping):
        for gid, grp in review_table.items():
            if not isinstance(grp, Mapping):
                continue
            low_gid = str(gid).strip().lower()
            gname = str(grp.get("name") or "").strip()
            entry_type = str(grp.get("entryType") or "").strip()
            if gname:
                if low_gid.startswith(("act", "a00")):
                    activities[low_gid] = gname
                elif low_gid.startswith("main_"):
                    m = _MAIN_ZONE_RE.match(low_gid)
                    if m:
                        main_chapters[f"main_{int(m.group(1)):02d}"] = gname
            for info in grp.get("infoUnlockDatas") or []:
                if not isinstance(info, Mapping):
                    continue
                stxt = str(info.get("storyTxt") or "").strip()
                if not stxt:
                    continue
                stem = Path(stxt).stem.lower()
                if referenced_stems and stem not in referenced_stems:
                    continue
                scode = str(info.get("storyCode") or "").strip()
                sname = str(info.get("storyName") or "").strip()
                avg_tag = str(info.get("avgTag") or "").strip()
                rec: dict[str, str] = {}
                if gname:
                    rec["group"] = f"干员密录·{gname}" if entry_type == "NONE" and low_gid.startswith("story_") else gname
                if scode:
                    rec["code"] = scode
                if sname:
                    rec["name"] = sname
                if avg_tag:
                    rec["tag"] = avg_tag
                if rec:
                    stories[stem] = rec

    # 4. 集成战略主题（roguelike_topic_table.json -> topics）
    topics = roguelike_table.get("topics") if isinstance(roguelike_table, Mapping) else {}
    if isinstance(topics, Mapping):
        for tid, t in topics.items():
            if not isinstance(t, Mapping):
                continue
            name = str(t.get("name") or "").strip()
            m = _ROGUE_ID_RE.search(str(tid))
            if name and m:
                rogue_themes[f"rogue{int(m.group(1))}"] = name

    return {
        "schemaVersion": 1,
        "license": "CC BY-NC-SA 4.0",
        "sources": dict(sorted(sources.items())),
        "mainChapters": dict(sorted(main_chapters.items())),
        "activities": dict(sorted(activities.items())),
        "rogueThemes": dict(sorted(rogue_themes.items())),
        "stories": dict(sorted(stories.items())),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="从 PRTS (torappu.prts.wiki) 或本地 excel 目录同步主线/活动/关卡中文标题元数据")
    parser.add_argument("--repo-root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--local-dir", type=Path, default=None, help="可选：本地 excel JSON 目录")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args(argv)

    repo_root = args.repo_root.resolve()
    ref_stems, ref_acts = _collect_repo_chapter_refs(repo_root)

    fetched: dict[str, Any] = {}
    sources: dict[str, str] = {}
    for idx, tbl in enumerate(TABLES_TO_FETCH):
        if idx > 0 and args.local_dir is None:
            time.sleep(MIN_INTERVAL_SEC)
        data, src = _fetch_json(tbl, local_dir=args.local_dir)
        fetched[tbl] = data
        sources[tbl] = src

    doc = build_story_titles_doc(
        review_table=fetched["story_review_table.json"],
        zone_table=fetched["zone_table.json"],
        activity_table=fetched["activity_table.json"],
        roguelike_table=fetched["roguelike_topic_table.json"],
        referenced_stems=ref_stems,
        sources=sources,
    )

    out_path = args.out.resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    out_path.write_text(text, encoding="utf-8")

    # 覆盖率与差异核验汇报
    matched_acts = [c for c in sorted(ref_acts) if c in doc["activities"]]
    missing_acts = [c for c in sorted(ref_acts) if c not in doc["activities"]]
    print(
        f"[sync-story-titles] main={len(doc['mainChapters'])} activities={len(doc['activities'])} "
        f"rogue={len(doc['rogueThemes'])} stories={len(doc['stories'])} bytes={len(text.encode('utf-8'))} -> {out_path}"
    )
    print(f"[sync-story-titles] repo act* coverage: {len(matched_acts)}/{len(ref_acts)}")
    if missing_acts:
        print(f"[sync-story-titles] missing act* ({len(missing_acts)}): {', '.join(missing_acts)}")
    for k in ("main_15", "main_16", "main_17"):
        print(f"  {k} -> {doc['mainChapters'].get(k)}")
    for k in ("act15d0", "act17mini", "act18mini", "act19mini", "act20mini", "act21mini", "act50side", "act51side", "act52side", "act53side", "act54side"):
        print(f"  {k} -> {doc['activities'].get(k)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
