"""在线专属（online-only）背景拉取与 3×2 拼图批次构建器。

用法：
  1. 下载临时图片至隔离目录（需联网）：
     python3 scripts/python/tagging/build_online_bg_batch.py --download-only
  2. 离线合成 3×2 拼图与批次清单（无需联网）：
     python3 scripts/python/tagging/build_online_bg_batch.py --build-only
  3. 打标聚合完成后清理临时图片：
     python3 scripts/python/tagging/build_online_bg_batch.py --cleanup
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.build_bg_batch import (  # noqa: E402
    COMPOSER_SCRIPT,
    DEFAULT_ASSETS_ROOT,
    DEFAULT_BG_CATALOG,
    DEFAULT_BGM_CATALOG,
    DEFAULT_CHAR_CATALOG,
    DEFAULT_OUT_ROOT,
    PER_PAGE,
    _load_json,
    _render_prompt_md,
    _write_json,
)
from tagging.script_context import ScriptContext  # noqa: E402

DEFAULT_TMP_DIR = Path("reference/tagging_tasks/_tmp/online/bg")
DEFAULT_BATCH_NAME = "bg_b7_online_100"
USER_AGENT = "ST-Ark-StoryPlayer-Tagging/1.0 (+local-visual-tagging)"


def select_online_only_backgrounds(
    bg_catalog: dict[str, Any],
    assets_root: Path = DEFAULT_ASSETS_ROOT,
) -> list[dict[str, Any]]:
    missing_freq = {
        m["id"]: int(m.get("frequency") or 0) for m in (bg_catalog.get("missing") or [])
    }
    rows: list[dict[str, Any]] = []
    for bid, entry in (bg_catalog.get("backgrounds") or {}).items():
        if entry.get("kind") == "solid":
            continue
        rel_path = entry.get("path")
        on_disk = bool(rel_path and (assets_root / rel_path).is_file())
        if on_disk:
            continue
        freq = entry.get("frequency")
        if freq is None:
            freq = missing_freq.get(bid, 0)
        rows.append(
            {
                "id": bid,
                "frequency": int(freq or 0),
                "availability": entry.get("availability"),
                "group": entry.get("group"),
                "path": rel_path,
                "chapters": list(entry.get("chapters") or []),
                "online": entry.get("online"),
                "onDisk": False,
            }
        )
    rows.sort(key=lambda r: (-r["frequency"], r["id"]))
    return rows


def _encode_url(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    encoded_path = urllib.parse.quote(urllib.parse.unquote(parts.path), safe="/:@")
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, encoded_path, parts.query, parts.fragment))


def _download_one(row: dict[str, Any], tmp_dir: Path) -> tuple[str, bool, str]:
    bid = row["id"]
    url = row.get("online")
    if not url:
        return bid, False, "missing online url"
    dest = tmp_dir / f"{bid}.png"
    if dest.is_file() and dest.stat().st_size > 256:
        return bid, True, "cached"
    safe_url = _encode_url(str(url))
    last_err = ""
    for _ in range(3):
        try:
            req = urllib.request.Request(safe_url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
            if len(data) < 256:
                last_err = f"tiny payload ({len(data)}B)"
                continue
            dest.write_bytes(data)
            return bid, True, f"ok ({len(data)}B)"
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_err = str(exc)
    return bid, False, last_err


def download_online_backgrounds(
    *,
    bg_catalog_path: Path = DEFAULT_BG_CATALOG,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    tmp_dir: Path = DEFAULT_TMP_DIR,
    workers: int = 8,
) -> dict[str, Any]:
    bg_catalog = _load_json(bg_catalog_path)
    rows = select_online_only_backgrounds(bg_catalog, assets_root=assets_root)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    ok_count = 0
    failed: list[dict[str, str]] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(_download_one, r, tmp_dir) for r in rows]
        for fut in as_completed(futs):
            bid, ok, msg = fut.result()
            if ok:
                ok_count += 1
            else:
                failed.append({"id": bid, "error": msg})
    print(f"[online-bg] downloaded={ok_count}/{len(rows)} failed={len(failed)} -> {tmp_dir}")
    for f in failed:
        print(f"  FAIL {f['id']}: {f['error']}")
    return {"total": len(rows), "ok": ok_count, "failed": failed}


def build_online_bg_batch(
    *,
    batch_name: str = DEFAULT_BATCH_NAME,
    bg_catalog_path: Path = DEFAULT_BG_CATALOG,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG,
    bgm_catalog_path: Path = DEFAULT_BGM_CATALOG,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    tmp_dir: Path = DEFAULT_TMP_DIR,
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

    selected = select_online_only_backgrounds(bg_catalog, assets_root=assets_root)
    missing_imgs = [r["id"] for r in selected if not (tmp_dir / f"{r['id']}.png").is_file()]
    if missing_imgs:
        raise FileNotFoundError(f"缺少 {len(missing_imgs)} 张在线背景临时图，如: {missing_imgs[:5]}")

    batch_dir = out_root / batch_name
    pages_dir = batch_dir / "pages"
    prompts_dir = batch_dir / "prompts"
    results_dir = batch_dir / "results"
    for d in (pages_dir, prompts_dir, results_dir):
        d.mkdir(parents=True, exist_ok=True)

    stories_root = assets_root / "1_stories"
    ctx_engine = ScriptContext(stories_root=stories_root, bgm_catalog_path=bgm_catalog_path)

    total_pages = math.ceil(len(selected) / PER_PAGE)
    grid_tasks: list[dict[str, Any]] = []
    manifest_pages: list[dict[str, Any]] = []
    digest_lines: list[str] = []

    for p_idx in range(total_pages):
        page_num = p_idx + 1
        chunk = selected[p_idx * PER_PAGE : (p_idx + 1) * PER_PAGE]
        page_stem = f"bg_p{page_num:02d}"
        page_key = f"{batch_name}|{page_stem}"
        png_rel = f"pages/{page_stem}.png"
        prompt_rel = f"prompts/{page_stem}.prompt.md"

        items_with_ctx: list[tuple[dict[str, Any], dict[str, Any]]] = []
        cells_for_grid: list[dict[str, Any]] = []
        digest_lines.append(f"=== {page_stem} ===")
        for c_idx, row in enumerate(chunk, start=1):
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
            img_path = (tmp_dir / f"{row['id']}.png").resolve()
            cells_for_grid.append({"index": c_idx, "path": str(img_path)})
            st_short = (ctx.get("topStories") or [])[:2]
            digest_lines.append(
                f"  #{c_idx} {row['id']} [f={row['frequency']} grp={row.get('group')} st={st_short}]"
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
                    "path": row.get("path"),
                    "online": row.get("online"),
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

    tasks_file = batch_dir / "_grid_tasks.json"
    _write_json(tasks_file, grid_tasks)
    proc = subprocess.run(
        ["node", str(COMPOSER_SCRIPT), str(tasks_file)],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"在线背景拼图合成失败：{proc.stderr or proc.stdout}")
    tasks_file.unlink(missing_ok=True)

    (batch_dir / "_digest.txt").write_text("\n".join(digest_lines) + "\n", encoding="utf-8")
    batch_manifest = {
        "schemaVersion": 1,
        "batchId": batch_name,
        "onlineOnly": True,
        "count": len(selected),
        "totalPages": total_pages,
        "perPage": PER_PAGE,
        "pages": manifest_pages,
    }
    _write_json(batch_dir / "batch_manifest.json", batch_manifest)
    print(f"[build-online-bg] {batch_name}: count={len(selected)} pages={total_pages} -> {batch_dir}")
    return batch_manifest


def cleanup_tmp(tmp_dir: Path = DEFAULT_TMP_DIR) -> None:
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
        print(f"[online-bg] cleaned tmp dir: {tmp_dir}")
    else:
        print(f"[online-bg] tmp dir already clean: {tmp_dir}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="在线专属背景临时拉取、3×2 拼图构建与清理")
    parser.add_argument("--download-only", action="store_true", help="仅下载 100 张在线背景到隔离临时目录")
    parser.add_argument("--build-only", action="store_true", help="仅用已下载临时图合成 3×2 拼图与批次清单")
    parser.add_argument("--cleanup", action="store_true", help="清理临时下载目录")
    parser.add_argument("--batch-name", default=DEFAULT_BATCH_NAME)
    parser.add_argument("--tmp-dir", default=str(DEFAULT_TMP_DIR))
    args = parser.parse_args(argv)
    tmp_dir = Path(args.tmp_dir)

    if args.cleanup:
        cleanup_tmp(tmp_dir)
        return 0
    if args.download_only:
        res = download_online_backgrounds(tmp_dir=tmp_dir)
        return 0 if not res["failed"] else 1
    if args.build_only:
        build_online_bg_batch(batch_name=args.batch_name, tmp_dir=tmp_dir)
        return 0
    parser.error("请指定 --download-only / --build-only / --cleanup 之一")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
