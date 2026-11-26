"""背景语义批次构建器：按频次切片、抽取剧本情景、生成 3×2 拼图与隔离区 prompt。

只读：
  - data/generated/{background_catalog,character_catalog,bgm_catalog}.json
  - reference/game_assets/{1_stories,4_visual_assets}
只写：
  - reference/tagging_tasks/bg/<batch_name>/{batch_manifest.json,pages/,prompts/,results/}
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
from typing import Any

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.script_context import ScriptContext  # noqa: E402

DEFAULT_BG_CATALOG = Path("data/generated/background_catalog.json")
DEFAULT_CHAR_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_BGM_CATALOG = Path("data/generated/bgm_catalog.json")
DEFAULT_ASSETS_ROOT = Path("reference/game_assets")
DEFAULT_OUT_ROOT = Path("reference/tagging_tasks/bg")
COMPOSER_SCRIPT = Path(__file__).resolve().parent / "_compose_bg_grid.mjs"
PER_PAGE = 6


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _select_backgrounds(
    bg_catalog: dict[str, Any],
    *,
    start: int,
    count: int,
    assets_root: Path,
    local_only: bool = True,
) -> list[dict[str, Any]]:
    missing_freq = {
        m["id"]: int(m.get("frequency") or 0) for m in (bg_catalog.get("missing") or [])
    }
    rows: list[dict[str, Any]] = []
    for bid, entry in (bg_catalog.get("backgrounds") or {}).items():
        if entry.get("kind") == "solid":
            continue
        freq = entry.get("frequency")
        if freq is None:
            freq = missing_freq.get(bid, 0)
        rel_path = entry.get("path")
        on_disk = bool(rel_path and (assets_root / rel_path).is_file())
        if local_only and not on_disk:
            continue
        rows.append(
            {
                "id": bid,
                "frequency": int(freq or 0),
                "availability": entry.get("availability"),
                "group": entry.get("group"),
                "path": rel_path,
                "chapters": list(entry.get("chapters") or []),
                "online": entry.get("online"),
                "onDisk": on_disk,
            }
        )
    rows.sort(key=lambda r: (-r["frequency"], r["id"]))
    return rows[start : start + count]


def _render_prompt_md(
    page_key: str,
    page_num: int,
    total_pages: int,
    page_image_rel: str,
    items_with_ctx: list[tuple[dict[str, Any], dict[str, Any]]],
) -> str:
    lines = [
        f"# 背景语义打标 Prompt｜{page_key}（第 {page_num}/{total_pages} 页）",
        "",
        f"- 3×2 拼图：`{page_image_rel}`（格位 `#1`–`#6` 从左到右、从上到下）",
        "- 目标表：`data/generated/background_semantics.json`（严格对齐 `BackgroundSemanticFieldsSchema`）",
        "- 硬规则：只输出结构化 JSON，**严禁把官方剧情台词原句写入任何输出字段**。",
        "",
        "## 本页待标背景清单（6 格）",
        "",
        "| cell | bgId | 频次 | 活动地域先验 | 高频剧情标题 |",
        "| ---: | --- | ---: | --- | --- |",
    ]
    for idx, (row, ctx) in enumerate(items_with_ctx, start=1):
        regions = " / ".join(ctx.get("inferredRegions") or []) or "-"
        stories = "；".join(s["title"] for s in (ctx.get("topStories") or [])[:2]) or "-"
        lines.append(f"| #{idx} | `{row['id']}` | {row['frequency']} | {regions} | {stories} |")

    lines.extend(["", "## 剧本上下文证据（隔离区，仅用于推理，禁写入结果 JSON）", ""])
    for idx, (row, ctx) in enumerate(items_with_ctx, start=1):
        lines.append(f"### #{idx} `{row['id']}`（频次 {row['frequency']}，group={row.get('group') or '-'}）")
        chars_str = ", ".join(f"{c['name']}({c['count']})" for c in (ctx.get("topCharacters") or [])[:6]) or "-"
        bgms_str = ", ".join(
            f"{b['key']}" + (f"({b['displayName']})" if b.get("displayName") else "")
            for b in (ctx.get("topBgms") or [])[:4]
        ) or "-"
        regions_str = ", ".join(ctx.get("inferredRegions") or []) or "-"
        lines.append(f"- 推断地域先验：{regions_str}｜共现角色：{chars_str}｜高频 BGM：{bgms_str}")
        entries = ctx.get("entries") or []
        if not entries:
            lines.append("> （本地剧本未命中 `[Background]` 切换行，请以画面视觉为准）")
        for ent in entries[:3]:
            st_title = ent.get("storyTitle") or ent.get("chapter")
            stg_title = ent.get("stageTitle") or ent.get("story")
            reg = ent.get("activityRegion") or "-"
            bgm = ent.get("bgm") or "-"
            bgm_dn = f"({ent['bgmDisplayName']})" if ent.get("bgmDisplayName") else ""
            lines.append(f"- 《{st_title}》{stg_title}｜地域={reg}｜BGM={bgm}{bgm_dn}")
            if ent.get("brief"):
                lines.append(f"  - 关卡梗概：{ent['brief']}")
            for sl in (ent.get("followingSceneLines") or [])[:6]:
                lines.append(f"  > {sl}")
        lines.append("")

    return "\n".join(lines)


def build_bg_batch(
    *,
    batch_name: str,
    start: int = 0,
    count: int = 150,
    bg_catalog_path: Path = DEFAULT_BG_CATALOG,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG,
    bgm_catalog_path: Path = DEFAULT_BGM_CATALOG,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    out_root: Path = DEFAULT_OUT_ROOT,
) -> dict[str, Any]:
    bg_catalog = _load_json(bg_catalog_path)
    char_catalog = _load_json(char_catalog_path)
    char_names: dict[str, str] = {}
    char_token_names: dict[str, str] = {}
    for pid, ce in (char_catalog.get("characters") or {}).items():
        cname = ce.get("canonicalName") or ce.get("name")
        if isinstance(cname, str) and cname:
            char_names[pid.lower()] = cname
            parts = pid.lower().split("_")
            if len(parts) >= 3:
                char_token_names.setdefault(parts[2], cname)

    selected = _select_backgrounds(
        bg_catalog, start=start, count=count, assets_root=assets_root, local_only=True
    )
    batch_dir = out_root / batch_name
    pages_dir = batch_dir / "pages"
    prompts_dir = batch_dir / "prompts"
    results_dir = batch_dir / "results"
    for d in (pages_dir, prompts_dir, results_dir):
        d.mkdir(parents=True, exist_ok=True)

    stories_root = assets_root / "1_stories"
    ctx_engine = ScriptContext(
        stories_root=stories_root,
        bgm_catalog_path=bgm_catalog_path,
    )

    total_pages = math.ceil(len(selected) / PER_PAGE)
    grid_tasks: list[dict[str, Any]] = []
    manifest_pages: list[dict[str, Any]] = []

    for p_idx in range(total_pages):
        page_num = p_idx + 1
        chunk = selected[p_idx * PER_PAGE : (p_idx + 1) * PER_PAGE]
        page_stem = f"bg_p{page_num:02d}"
        page_key = f"{batch_name}|{page_stem}"
        png_rel = f"pages/{page_stem}.png"
        prompt_rel = f"prompts/{page_stem}.prompt.md"

        items_with_ctx: list[tuple[dict[str, Any], dict[str, Any]]] = []
        cells_for_grid: list[dict[str, Any]] = []
        for c_idx, row in enumerate(chunk, start=1):
            # 仅定点读取 background_catalog 中该背景命中的前 8 个章节，速度极快
            cand_files = [
                stories_root / ch
                for ch in (row.get("chapters") or [])[:8]
                if (stories_root / ch).is_file()
            ]
            if cand_files:
                ctx = ctx_engine.background_context(
                    row["id"],
                    max_entries=4,
                    candidate_files=cand_files,
                    char_names=char_names,
                    char_token_names=char_token_names,
                )
            else:
                ctx = {
                    "inferredRegions": [],
                    "topStories": [],
                    "topCharacters": [],
                    "topBgms": [],
                    "entries": [],
                }
            items_with_ctx.append((row, ctx))
            cells_for_grid.append(
                {"index": c_idx, "path": str((assets_root / row["path"]).resolve())}
            )

        grid_tasks.append({"outPng": str((batch_dir / png_rel).resolve()), "cells": cells_for_grid})

        page_manifest = {
            "schemaVersion": 1,
            "batchId": batch_name,
            "pageKey": page_key,
            "page": page_num,
            "totalPages": total_pages,
            "image": png_rel,
            "prompt": prompt_rel,
            "expectedIds": [r["id"] for r in chunk],
            "items": [
                {
                    "cell": idx,
                    "id": row["id"],
                    "frequency": row["frequency"],
                    "path": row["path"],
                    "group": row.get("group"),
                    "inferredRegions": ctx.get("inferredRegions") or [],
                    "topStories": (ctx.get("topStories") or [])[:3],
                }
                for idx, (row, ctx) in enumerate(items_with_ctx, start=1)
            ],
        }
        _write_json(pages_dir / f"{page_stem}.manifest.json", page_manifest)

        prompt_md = _render_prompt_md(
            page_key, page_num, total_pages, f"{batch_dir.as_posix()}/{png_rel}", items_with_ctx
        )
        (prompts_dir / f"{page_stem}.prompt.md").write_text(prompt_md, encoding="utf-8", newline="\n")
        manifest_pages.append({"pageKey": page_key, "page": page_num, "count": len(chunk), "image": png_rel})

    # 调用零依赖纯 Node.js 拼图合成器生成 3×2 高清 PNG
    tasks_file = batch_dir / "_grid_tasks.json"
    _write_json(tasks_file, grid_tasks)
    proc = subprocess.run(
        ["node", str(COMPOSER_SCRIPT), str(tasks_file)],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"背景拼图合成失败：{proc.stderr or proc.stdout}")
    tasks_file.unlink(missing_ok=True)

    batch_manifest = {
        "schemaVersion": 1,
        "batchId": batch_name,
        "start": start,
        "count": len(selected),
        "totalPages": total_pages,
        "perPage": PER_PAGE,
        "pages": manifest_pages,
    }
    _write_json(batch_dir / "batch_manifest.json", batch_manifest)
    return batch_manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建背景语义打标任务包（3×2 拼图 + 剧本上下文 prompt）")
    parser.add_argument("--batch-name", required=True, help="批次名，如 bg_b1_top150")
    parser.add_argument("--start", type=int, default=0, help="按频次排序起始偏移")
    parser.add_argument("--count", type=int, default=150, help="本批背景数（25 页 = 150 张）")
    args = parser.parse_args(argv)
    summary = build_bg_batch(batch_name=args.batch_name, start=args.start, count=args.count)
    print(
        f"[build-bg] {summary['batchId']}: count={summary['count']} "
        f"pages={summary['totalPages']} -> reference/tagging_tasks/bg/{summary['batchId']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
