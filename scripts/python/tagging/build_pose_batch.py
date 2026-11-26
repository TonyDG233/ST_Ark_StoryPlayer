"""MVP-3 角色多形态 / 4D groupState 视觉拼图批次构建器（零第三方依赖）。

生成三条视觉对比轨道到 reference/tagging_tasks/portrait_pose/mvp3_states/：
  - track_m (multi_group): 153 个已标表情包中的全部 32 个多组包（74 group），同包并排对比 G0/G1/G2/G3；
  - track_s (single_group): 153 个已标表情包中剩余 121 个单组包（3×3 每页 9 包，14 页）；
  - track_p (pack_variants): 多包实体中全部 29 个 outfit_or_state + 高频 Top-79 early_npc（共 108 包，3×3 每页 9 包，12 页）。

全部使用 Node 22 `_compose_pose_grid.mjs` 实时合成 RGB + [alpha] 透明全身像。
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
import math
from pathlib import Path
import subprocess
import sys
from typing import Any

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.story_titles import resolve_story_meta  # noqa: E402

COMPOSER_SCRIPT = Path(__file__).resolve().parent / "_compose_pose_grid.mjs"
FACE_BATCHES = ("b1_verify_3packs", "b2_top30", "b3_s1", "b3_s2")


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _build_char_dir_cache(chars_root: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    if chars_root.is_dir():
        for entry in chars_root.iterdir():
            if entry.is_dir():
                out[entry.name.lower()] = entry
    return out


def _index_pngs(folder: Path) -> dict[str, Path]:
    out: dict[str, Path] = {}
    if folder.is_dir():
        for entry in folder.iterdir():
            if entry.is_file() and entry.suffix.lower() == ".png":
                out[entry.stem.lower()] = entry
    return out


def _find_png(idx: dict[str, Path], name: str) -> Path | None:
    trimmed = name.strip()
    if not trimmed:
        return None
    stem = trimmed[:-4] if trimmed.lower().endswith(".png") else trimmed
    bases = [stem]
    for v in (stem.replace("$", "_"), stem.replace("#", "_"), stem.replace("$", "_").replace("#", "_")):
        if v not in bases:
            bases.append(v)
    for b in bases:
        low = b.lower()
        cands = [low, f"t_{low}"]
        if low.startswith("t_"):
            cands.append(low[2:])
        for c in cands:
            if c in idx:
                return idx[c]
    return None


def _resolve_group_sprite_files(
    pack_id: str,
    group_index: int,
    layout: dict[str, Any] | None,
    char_dirs: dict[str, Path],
    dir_png_cache: dict[str, dict[str, Path]],
) -> dict[str, Any]:
    folder = char_dirs.get(pack_id.lower())
    if folder is None or not isinstance(layout, dict):
        return {"rgbPath": None, "alphaPath": None, "bbox": None, "sprite": None}
    key = pack_id.lower()
    if key not in dir_png_cache:
        dir_png_cache[key] = _index_pngs(folder)
    idx = dir_png_cache[key]

    sprites = layout.get("sprites") or []
    g_sprites = [s for s in sprites if int(s.get("groupIndex", 0)) == group_index]
    if not g_sprites:
        g_sprites = list(sprites)
    base = next((s for s in g_sprites if s.get("isBody")), None)
    if base is None:
        base = next((s for s in g_sprites if s.get("isWholeBody")), None)
    if base is None and g_sprites:
        base = g_sprites[0]
    if not isinstance(base, dict):
        return {"rgbPath": None, "alphaPath": None, "bbox": None, "sprite": None}

    name = str(base.get("name") or "")
    rgb = _find_png(idx, name)
    if rgb is None and base.get("onlineName"):
        rgb = _find_png(idx, str(base["onlineName"]))
    alpha = None
    alpha_name = base.get("alpha")
    if isinstance(alpha_name, str) and alpha_name:
        alpha = _find_png(idx, alpha_name)
    elif rgb is not None:
        alpha = _find_png(idx, f"{rgb.stem}[alpha]")
    return {
        "rgbPath": str(rgb) if rgb else None,
        "alphaPath": str(alpha) if alpha else None,
        "bbox": base.get("bbox") or layout.get("bbox"),
        "sprite": name,
    }


def _top_stories(chapters: list[str], limit: int = 3) -> list[str]:
    c: Counter[str] = Counter()
    for ch in chapters:
        st = resolve_story_meta(ch).get("storyTitle")
        if st:
            c[st] += 1
    return [s for s, _ in c.most_common(limit)]


def build_mvp3_pose_batches(
    *,
    repo_root: Path,
    out_dir: Path,
    node_bin: str = "node",
    variant_limit: int = 108,
) -> dict[str, Any]:
    char_cat = _load_json(repo_root / "data" / "generated" / "character_catalog.json")
    layouts = _load_json(repo_root / "data" / "generated" / "portrait_layouts.json")["portraits"]
    chars = char_cat["characters"]
    entities = char_cat["entities"]
    char_dirs = _build_char_dir_cache(repo_root / "reference" / "game_assets" / "4_visual_assets" / "characters")
    dir_png_cache: dict[str, dict[str, Path]] = {}

    # 1) 收集 153 个已标表情包的全部 group
    pack_groups: dict[str, list[int]] = {}
    for b in FACE_BATCHES:
        mdir = repo_root / "reference" / "tagging_tasks" / "portrait_face" / b / "merged"
        if not mdir.is_dir():
            continue
        for fp in sorted(mdir.glob("*.json")):
            doc = _load_json(fp)
            pack_groups.setdefault(doc["pack"], []).append(int(doc["groupIndex"]))
    for p in pack_groups:
        pack_groups[p] = sorted(set(pack_groups[p]))

    multi_packs = sorted([(p, gs) for p, gs in pack_groups.items() if len(gs) >= 2], key=lambda x: (-int((chars.get(x[0]) or {}).get("frequency") or 0), x[0]))
    single_packs = sorted([(p, gs[0]) for p, gs in pack_groups.items() if len(gs) == 1], key=lambda x: (-int((chars.get(x[0]) or {}).get("frequency") or 0), x[0]))

    # 2) 收集多包实体中非 alter 的 variant 包（outfit_or_state 全部 + 高频 early_npc）
    variant_rows: list[dict[str, Any]] = []
    for eid, ent in entities.items():
        packs = ent.get("packs") or []
        if len(packs) < 2:
            continue
        for pid in packs:
            ce = chars.get(pid) or {}
            role = ce.get("packRole") or "story_default"
            if role in ("operator", "story_default", "alter"):
                continue
            priority = 0 if role == "outfit_or_state" or not ce.get("stateLabel") else 1
            variant_rows.append(
                {
                    "packId": pid,
                    "entityId": eid,
                    "canonicalName": ent.get("canonicalName") or ce.get("canonicalName") or pid,
                    "packRole": role,
                    "catalogStateLabel": ce.get("stateLabel"),
                    "frequency": int(ce.get("frequency") or 0),
                    "topStories": _top_stories(list(ce.get("chapters") or [])),
                    "priority": priority,
                }
            )
    variant_rows.sort(key=lambda r: (r["priority"], -r["frequency"], r["packId"]))
    selected_variants = variant_rows[:variant_limit]

    jobs: list[dict[str, Any]] = []
    manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "tracks": {"track_m": [], "track_s": [], "track_p": []},
        "counts": {
            "multiGroupPacks": len(multi_packs),
            "multiGroupTotal": sum(len(gs) for _, gs in multi_packs),
            "singleGroupPacks": len(single_packs),
            "variantPacksVisual": len(selected_variants),
            "variantPacksTotal": len(variant_rows),
        },
    }

    # --- Track M: 32 多组包（74 group），每页 6 格（3×2），同包连续排布，徽章显示 #1..#6 ---
    m_cells_flat: list[dict[str, Any]] = []
    for pid, gs in multi_packs:
        ce = chars.get(pid) or {}
        cname = ce.get("canonicalName") or ce.get("name") or pid
        stories = _top_stories(list(ce.get("chapters") or []))
        for gi in gs:
            media = _resolve_group_sprite_files(pid, gi, layouts.get(pid), char_dirs, dir_png_cache)
            m_cells_flat.append(
                {
                    "groupKey": f"{pid}|g{gi}",
                    "packId": pid,
                    "groupIndex": gi,
                    "charName": cname,
                    "packRole": ce.get("packRole"),
                    "catalogStateLabel": ce.get("stateLabel"),
                    "topStories": stories,
                    **media,
                }
            )
    # 按同包不拆页尽量打包进 6 格/页
    m_pages: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    idx = 0
    while idx < len(m_cells_flat):
        pid = m_cells_flat[idx]["packId"]
        block = [c for c in m_cells_flat[idx:] if c["packId"] == pid]
        idx += len(block)
        if cur and len(cur) + len(block) > 6:
            m_pages.append(cur)
            cur = []
        cur.extend(block)
    if cur:
        m_pages.append(cur)

    for pi, page_cells in enumerate(m_pages, start=1):
        pkey = f"m_p{pi:02d}"
        out_png = out_dir / "pages" / f"{pkey}.png"
        cols = 3
        rows = 2 if len(page_cells) > 3 else 1
        jobs.append(
            {
                "outPath": str(out_png),
                "cols": cols,
                "rows": rows,
                "cellW": 340,
                "cellH": 460,
                "cells": [
                    {
                        "rgbPath": c["rgbPath"],
                        "alphaPath": c["alphaPath"],
                        "bbox": c["bbox"],
                        "badge": f"#{ci + 1}",
                    }
                    for ci, c in enumerate(page_cells)
                ],
            }
        )
        manifest["tracks"]["track_m"].append(
            {
                "pageKey": pkey,
                "image": f"pages/{pkey}.png",
                "items": [
                    {
                        "cell": ci + 1,
                        "groupKey": c["groupKey"],
                        "packId": c["packId"],
                        "groupIndex": c["groupIndex"],
                        "charName": c["charName"],
                        "packRole": c["packRole"],
                        "catalogStateLabel": c["catalogStateLabel"],
                        "sprite": c["sprite"],
                        "topStories": c["topStories"],
                    }
                    for ci, c in enumerate(page_cells)
                ],
            }
        )

    # --- Track S: 121 单组包（每页 9 包，3×3，共 14 页） ---
    for pi in range(math.ceil(len(single_packs) / 9)):
        chunk = single_packs[pi * 9 : (pi + 1) * 9]
        pkey = f"s_p{pi + 1:02d}"
        out_png = out_dir / "pages" / f"{pkey}.png"
        page_items = []
        job_cells = []
        for ci, (pid, gi) in enumerate(chunk, start=1):
            ce = chars.get(pid) or {}
            cname = ce.get("canonicalName") or ce.get("name") or pid
            stories = _top_stories(list(ce.get("chapters") or []))
            media = _resolve_group_sprite_files(pid, gi, layouts.get(pid), char_dirs, dir_png_cache)
            job_cells.append(
                {
                    "rgbPath": media["rgbPath"],
                    "alphaPath": media["alphaPath"],
                    "bbox": media["bbox"],
                    "badge": f"#{ci}",
                }
            )
            page_items.append(
                {
                    "cell": ci,
                    "groupKey": f"{pid}|g{gi}",
                    "packId": pid,
                    "groupIndex": gi,
                    "charName": cname,
                    "packRole": ce.get("packRole"),
                    "catalogStateLabel": ce.get("stateLabel"),
                    "sprite": media["sprite"],
                    "topStories": stories,
                }
            )
        jobs.append(
            {
                "outPath": str(out_png),
                "cols": 3,
                "rows": math.ceil(len(chunk) / 3),
                "cellW": 320,
                "cellH": 400,
                "cells": job_cells,
            }
        )
        manifest["tracks"]["track_s"].append({"pageKey": pkey, "image": f"pages/{pkey}.png", "items": page_items})

    # --- Track P: 108 非 alter 多形态包（每页 9 包，3×3，共 12 页） ---
    for pi in range(math.ceil(len(selected_variants) / 9)):
        chunk = selected_variants[pi * 9 : (pi + 1) * 9]
        pkey = f"p_p{pi + 1:02d}"
        out_png = out_dir / "pages" / f"{pkey}.png"
        page_items = []
        job_cells = []
        for ci, row in enumerate(chunk, start=1):
            pid = row["packId"]
            media = _resolve_group_sprite_files(pid, 0, layouts.get(pid), char_dirs, dir_png_cache)
            job_cells.append(
                {
                    "rgbPath": media["rgbPath"],
                    "alphaPath": media["alphaPath"],
                    "bbox": media["bbox"],
                    "badge": f"#{ci}",
                }
            )
            page_items.append({"cell": ci, **row, "sprite": media["sprite"]})
        jobs.append(
            {
                "outPath": str(out_png),
                "cols": 3,
                "rows": math.ceil(len(chunk) / 3),
                "cellW": 320,
                "cellH": 400,
                "cells": job_cells,
            }
        )
        manifest["tracks"]["track_p"].append({"pageKey": pkey, "image": f"pages/{pkey}.png", "items": page_items})

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "results").mkdir(parents=True, exist_ok=True)
    _write_json(out_dir / "batch_manifest.json", manifest)

    # 写出简洁文本清单供视觉打标速查
    digest_lines: list[str] = []
    for tname in ("track_m", "track_s", "track_p"):
        digest_lines.append(f"#### {tname} ({len(manifest['tracks'][tname])} pages) ####")
        for pg in manifest["tracks"][tname]:
            digest_lines.append(f"=== {pg['pageKey']} ===")
            for it in pg["items"]:
                if tname == "track_p":
                    digest_lines.append(
                        f"  #{it['cell']} {it['packId']} ({it['canonicalName']}, role={it['packRole']}, cur={it['catalogStateLabel']}, f={it['frequency']}, stories={it['topStories']})"
                    )
                else:
                    digest_lines.append(
                        f"  #{it['cell']} {it['groupKey']} ({it['charName']}, role={it['packRole']}, cur={it['catalogStateLabel']}, stories={it['topStories']})"
                    )
    (out_dir / "_digest.txt").write_text("\n".join(digest_lines) + "\n", encoding="utf-8")

    proc = subprocess.run(
        [node_bin, str(COMPOSER_SCRIPT)],
        input=json.dumps(jobs, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"_compose_pose_grid.mjs failed: {proc.stderr}")

    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建 MVP-3 角色多形态与 4D groupState 视觉拼图批次")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--out-dir", default="reference/tagging_tasks/portrait_pose/mvp3_states")
    parser.add_argument("--node-bin", default="node")
    parser.add_argument("--variant-limit", type=int, default=108)
    args = parser.parse_args(argv)

    m = build_mvp3_pose_batches(
        repo_root=Path(args.repo_root).resolve(),
        out_dir=Path(args.out_dir).resolve(),
        node_bin=args.node_bin,
        variant_limit=args.variant_limit,
    )
    c = m["counts"]
    print(
        f"[build-pose] multi={c['multiGroupPacks']}packs/{c['multiGroupTotal']}groups ({len(m['tracks']['track_m'])}p), "
        f"single={c['singleGroupPacks']} ({len(m['tracks']['track_s'])}p), "
        f"variants={c['variantPacksVisual']}/{c['variantPacksTotal']} ({len(m['tracks']['track_p'])}p)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
