"""通用 NPC 结构化语义批次与 2×12 去背核验拼图生成器。

从 ``character_catalog.json``（原表通用 NPC）+ ``character_names.json``（人工/初稿 ``generic:true``）
汇总 526 个通用 NPC 池，按高频 + 职业/地域多样性选出试跑样本（默认 24 包 = 2 页 × 12 格），
调用 ``_compose_pose_grid.mjs`` 生成 RGB+``[alpha]`` 去背拼图，并输出结构化上下文清单至
``reference/tagging_tasks/generic_npc/``（绝不写入 ``data/``）。
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys
from typing import Any, Mapping, Sequence

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.discover_cross_name_entities import (  # noqa: E402
    COMPOSE_POSE_GRID,
    DEFAULT_ASSETS_ROOT,
    DEFAULT_CHAR_CATALOG,
    DEFAULT_NAMES_OVERRIDE,
    DEFAULT_PORTRAIT_LAYOUTS,
    _resolve_pack_base_image,
)
from tagging.story_titles import resolve_story_meta  # noqa: E402
from tagging.validate_generic_npc_results import load_generic_npc_pool  # noqa: E402

DEFAULT_OUT_DIR = Path("reference/tagging_tasks/generic_npc/pilot_24")

# 粗粒度身份桶关键词（仅用于确保 24 包试跑覆盖全部主要职业类型，不代替目视定稿）
ROLE_BUCKET_HINTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("士兵", ("士兵", "步兵", "骑士", "军人", "军官", "战", "部队", "游击", "炮兵")),
    ("佣兵", ("佣兵", "萨卡兹", "赏金", "杀手", "雇佣")),
    ("警卫", ("警卫", "守卫", "卫兵", "保安", "警官", "近卫局", "狱警", "门卫")),
    ("平民", ("平民", "市民", "村民", "青年", "少女", "少年", "女孩", "男孩", "路人", "居民", "女人", "男人")),
    ("村长长老", ("村长", "长老", "老者", "老人", "族长", "老妇", "老汉", "爷爷", "奶奶")),
    ("贵族官员", ("贵族", "官员", "议员", "市长", "伯爵", "公爵", "绅士", "夫人", "领主", "秘书", "大臣")),
    ("医生科研", ("医生", "医疗", "研究员", "科学家", "护士", "学者", "莱茵", "博士", "药师")),
    ("商贩工人", ("商人", "工人", "矿工", "店员", "老板", "掌柜", "酒保", "厨师", "搬运", "技工", "铁匠", "水手", "船员")),
    ("帮派匪徒", ("帮派", "黑帮", "匪徒", "暴徒", "海盗", "打手", "强盗", "小混混", "家族成员")),
    ("感染者", ("感染者", "整合运动", "矿石病", "难民", "流民")),
    ("宗教人员", ("修女", "神父", "主教", "教士", "僧", "祭司", "萨满", "圣堂", "信徒", "修士")),
    ("动物非人", ("兽", "犬", "猫", "鸟", "龙", "机", "无人机", "机器人", "自动", "傀儡", "海嗣", "怪物", "生物", "蟹", "狼", "熊", "羊")),
)


def _infer_role_bucket(text: str) -> str:
    for bucket, kws in ROLE_BUCKET_HINTS:
        if any(kw in text for kw in kws):
            return bucket
    return "平民"


def build_generic_npc_records(
    *,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE,
    portrait_layouts_path: Path = DEFAULT_PORTRAIT_LAYOUTS,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
) -> list[dict[str, Any]]:
    cat = json.loads(char_catalog_path.read_text(encoding="utf-8"))
    chars = cat.get("characters") or {}
    names_ov = (
        (json.loads(names_override_path.read_text(encoding="utf-8")).get("names") or {})
        if names_override_path.is_file()
        else {}
    )
    layouts = json.loads(portrait_layouts_path.read_text(encoding="utf-8"))
    pool = load_generic_npc_pool(
        char_catalog_path=char_catalog_path,
        names_override_path=names_override_path,
    )

    records: list[dict[str, Any]] = []
    for pid in sorted(pool):
        c = chars.get(pid) or {}
        ov = names_ov.get(pid) or {}
        rgb, alpha, bbox = _resolve_pack_base_image(pid, layouts, assets_root)
        speakers = [
            f"{o['name']}({o['count']})"
            for o in (c.get("observedSpeakers") or [])[:6]
            if isinstance(o, Mapping) and o.get("name")
        ]
        tags = list(ov.get("archetypeTags") or c.get("archetypeTags") or [])
        chapters = list(c.get("chapters") or [])
        story_titles: Counter[str] = Counter()
        regions: Counter[str] = Counter()
        for ch in chapters[:15]:
            meta = resolve_story_meta(f"{ch}.txt")
            if meta.get("storyTitle"):
                story_titles[meta["storyTitle"]] += 1
            if meta.get("activityRegion"):
                regions[meta["activityRegion"]] += 1
        hint_blob = " ".join(
            [
                str(c.get("name") or ""),
                str(c.get("canonicalName") or ""),
                " ".join(tags),
                " ".join(speakers),
                str(ov.get("note") or ""),
            ]
        )
        records.append(
            {
                "packId": pid,
                "frequency": int(c.get("frequency") or 0),
                "sourceKind": "catalog" if c.get("isGenericNpc") else "override",
                "catalogName": c.get("name") or c.get("canonicalName"),
                "archetypeTags": tags,
                "observedSpeakers": speakers,
                "topStories": [t for t, _cnt in story_titles.most_common(4)],
                "inferredRegions": [r for r, _cnt in regions.most_common(3)],
                "note": ov.get("note"),
                "roleBucketHint": _infer_role_bucket(hint_blob),
                "hasLocalImage": rgb is not None,
                "rgbPath": str(rgb.resolve()) if rgb else None,
                "alphaPath": str(alpha.resolve()) if alpha else None,
                "bbox": bbox,
            }
        )
    records.sort(key=lambda r: (-r["frequency"], r["packId"]))
    return records


def select_diverse_pilot(
    records: Sequence[Mapping[str, Any]],
    *,
    count: int = 24,
) -> list[dict[str, Any]]:
    """按 12 类职业桶均匀覆盖 + 高频优先挑选试跑样本（仅选本地有图的包）。"""
    local_recs = [dict(r) for r in records if r.get("hasLocalImage")]
    by_bucket: dict[str, list[dict[str, Any]]] = {b: [] for b, _ in ROLE_BUCKET_HINTS}
    for r in local_recs:
        by_bucket.setdefault(str(r.get("roleBucketHint") or "平民"), []).append(r)

    selected: list[dict[str, Any]] = []
    seen: set[str] = set()
    # 两轮轮询，确保每个职业桶尽可能各出 2 个代表包
    for _round in range(2):
        for bucket, _ in ROLE_BUCKET_HINTS:
            if len(selected) >= count:
                break
            for cand in by_bucket.get(bucket, []):
                if cand["packId"] not in seen:
                    seen.add(cand["packId"])
                    selected.append(cand)
                    break

    # 若有桶样本不足 2 个，按高频补齐至 count
    for r in local_recs:
        if len(selected) >= count:
            break
        if r["packId"] not in seen:
            seen.add(r["packId"])
            selected.append(r)
    return selected


def build_pilot_grids(
    selected: Sequence[Mapping[str, Any]],
    *,
    out_dir: Path = DEFAULT_OUT_DIR,
    per_page: int = 12,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    jobs: list[dict[str, Any]] = []
    pages_meta: list[dict[str, Any]] = []

    for pi in range(0, len(selected), per_page):
        chunk = selected[pi : pi + per_page]
        pnum = pi // per_page + 1
        out_png = out_dir / f"generic_npc_pilot_p{pnum}.png"
        cells = []
        legend = []
        for idx, rec in enumerate(chunk, start=1):
            cells.append(
                {
                    "rgbPath": rec["rgbPath"],
                    "alphaPath": rec["alphaPath"],
                    "bbox": rec["bbox"],
                    "label": f"N{pi + idx}",
                }
            )
            legend.append(
                {
                    "cellIndex": pi + idx,
                    "label": f"N{pi + idx}",
                    "packId": rec["packId"],
                    "frequency": rec["frequency"],
                    "sourceKind": rec["sourceKind"],
                    "roleBucketHint": rec["roleBucketHint"],
                    "archetypeTags": rec["archetypeTags"],
                    "observedSpeakers": rec["observedSpeakers"],
                    "topStories": rec["topStories"],
                    "inferredRegions": rec["inferredRegions"],
                    "note": rec["note"],
                }
            )
        cols = 4
        rows = (len(cells) + cols - 1) // cols
        jobs.append(
            {
                "outPath": str(out_png.resolve()),
                "cols": cols,
                "rows": rows,
                "cellW": 320,
                "cellH": 420,
                "cells": cells,
            }
        )
        pages_meta.append({"page": pnum, "gridPath": out_png.as_posix(), "items": legend})

    proc = subprocess.run(
        ["node", str(COMPOSE_POSE_GRID)],
        input=json.dumps(jobs, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"通用 NPC 拼图生成失败：{proc.stderr or proc.stdout}")

    manifest = {
        "schemaVersion": 1,
        "pilotCount": len(selected),
        "pages": pages_meta,
    }
    (out_dir / "pilot_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return manifest


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="构建通用 NPC 语义试跑批次与去背核验拼图")
    parser.add_argument("--count", type=int, default=24)
    parser.add_argument("--per-page", type=int, default=12)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CHAR_CATALOG)
    parser.add_argument("--names-override", type=Path, default=DEFAULT_NAMES_OVERRIDE)
    parser.add_argument("--layouts", type=Path, default=DEFAULT_PORTRAIT_LAYOUTS)
    parser.add_argument("--assets-root", type=Path, default=DEFAULT_ASSETS_ROOT)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    records = build_generic_npc_records(
        char_catalog_path=args.catalog,
        names_override_path=args.names_override,
        portrait_layouts_path=args.layouts,
        assets_root=args.assets_root,
    )
    selected = select_diverse_pilot(records, count=args.count)
    manifest = build_pilot_grids(selected, out_dir=args.out_dir, per_page=args.per_page)
    buckets = Counter(r["roleBucketHint"] for r in selected)
    print(
        f"[build-generic-npc] pool={len(records)} selected={len(selected)} "
        f"pages={len(manifest['pages'])} buckets={dict(buckets)} -> {args.out_dir}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
