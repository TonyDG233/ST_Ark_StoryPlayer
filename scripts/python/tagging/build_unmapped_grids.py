"""Step B：全量 484 个未映射角色包 12 包/页高清拼图构建器（全身 + 紧裁人脸双格对照）。

输出至 reference/tagging_tasks/portrait_names/mvp2_auto_drafts/：
  - pages/un_p01.png .. un_p41.png（每页 12 包 × 2 格 = 24 格，6 列 × 4 行，每包左格 #n 全身 + 右格紧裁面部）；
  - batch_manifest.json 与 _digest.txt（含 Top 说话人、出场剧情、贴图数、PRTS 强候选线索）。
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

from tagging.build_pose_batch import (  # noqa: E402
    COMPOSER_SCRIPT,
    _build_char_dir_cache,
    _load_json,
    _resolve_group_sprite_files,
    _write_json,
)


def _compute_face_crop_box(layout: dict[str, Any] | None, body_bbox: list[int] | None) -> list[int] | None:
    """优先使用 portrait_layouts 的 face 框扩展 2.2×，否则取身体 bbox 上部 42% 居中头部区。"""
    if isinstance(layout, dict):
        sprites = layout.get("sprites") or []
        for s in sprites:
            face = s.get("face")
            if isinstance(face, list) and len(face) == 4:
                x0, y0, x1, y1 = [int(v) for v in face]
                cx = (x0 + x1) / 2
                cy = (y0 + y1) / 2
                side = max(180, int(max(x1 - x0, y1 - y0) * 2.2))
                return [
                    max(0, int(cx - side / 2)),
                    max(0, int(cy - side / 2)),
                    int(cx + side / 2),
                    int(cy + side / 2),
                ]
    if isinstance(body_bbox, list) and len(body_bbox) == 4:
        bx0, by0, bx1, by1 = [int(v) for v in body_bbox]
        bw = max(1, bx1 - bx0)
        bh = max(1, by1 - by0)
        side = max(160, int(min(bw, bh) * 0.48))
        cx = bx0 + bw * 0.5
        return [
            max(0, int(cx - side / 2)),
            max(0, int(by0 + bh * 0.02)),
            int(cx + side / 2),
            int(by0 + bh * 0.02 + side),
        ]
    return None


def build_unmapped_grids(
    *,
    repo_root: Path,
    out_dir: Path,
    node_bin: str = "/home/tonydg/.nvm/versions/node/v22.23.5/bin/node",
    per_page: int = 12,
) -> dict[str, Any]:
    queue = _load_json(repo_root / "data" / "checks" / "unmapped_review_queue.json")
    char_cat = _load_json(repo_root / "data" / "generated" / "character_catalog.json")
    layouts = _load_json(repo_root / "data" / "generated" / "portrait_layouts.json")["portraits"]
    ov_names = (_load_json(repo_root / "data" / "overrides" / "character_names.json")).get("names") or {}

    chars = char_cat["characters"]
    q_items: dict[str, Any] = queue.get("items") or {}

    # 跳过已在 character_names.json 中有人工 verified 覆盖的包（2 条），保留全部 484 条待产出初稿
    pending: list[dict[str, Any]] = []
    for pid, q in q_items.items():
        if pid in ov_names and not str((ov_names[pid] or {}).get("source") or "").startswith("ai-visual-auto"):
            continue
        ce = chars.get(pid) or {}
        obs = ce.get("observedSpeakers") or []
        pending.append(
            {
                "packId": pid,
                "rank": int(q.get("rank") or 999999),
                "frequency": int(ce.get("frequency") or 0),
                "candidateClass": q.get("candidateClass"),
                "suggestedDecision": q.get("suggestedDecision"),
                "suggestedName": q.get("suggestedName"),
                "suggestedAliases": q.get("suggestedAliases") or [],
                "suggestedAssetKind": q.get("suggestedAssetKind"),
                "prtsUrl": q.get("prtsUrl"),
                "topStories": q.get("topStories") or [],
                "chaptersCount": len(ce.get("chapters") or []),
                "spriteCount": len(ce.get("sprites") or []),
                "observedSpeakers": obs[:8],
            }
        )
    pending.sort(key=lambda r: (r["rank"], -r["frequency"], r["packId"]))

    char_dirs = _build_char_dir_cache(repo_root / "reference" / "game_assets" / "4_visual_assets" / "characters")
    dir_cache: dict[str, dict[str, Path]] = {}

    pages_dir = out_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "results").mkdir(parents=True, exist_ok=True)

    jobs = []
    manifest_pages = []
    digest_lines = []

    for pi in range(math.ceil(len(pending) / per_page)):
        chunk = pending[pi * per_page : (pi + 1) * per_page]
        pkey = f"un_p{pi + 1:02d}"
        cells = []
        items = []
        digest_lines.append(f"=== {pkey} ===")
        for ci, row in enumerate(chunk, start=1):
            pid = row["packId"]
            layout = layouts.get(pid)
            media = _resolve_group_sprite_files(pid, 0, layout, char_dirs, dir_cache)
            face_box = _compute_face_crop_box(layout, media["bbox"])
            # 每包两格：左格 #ci 全身，右格无编号紧裁脸
            cells.append(
                {
                    "rgbPath": media["rgbPath"],
                    "alphaPath": media["alphaPath"],
                    "bbox": media["bbox"],
                    "badge": f"#{ci}",
                }
            )
            cells.append(
                {
                    "rgbPath": media["rgbPath"],
                    "alphaPath": media["alphaPath"],
                    "bbox": face_box or media["bbox"],
                    "badge": f"#{ci}",
                }
            )
            items.append({"cell": ci, **row, "hasLocal": bool(media["rgbPath"])})
            spks = ", ".join(f"{o['name']}({o['count']})" for o in row["observedSpeakers"][:5]) or "无"
            hint = f" | PRTS={row['suggestedName']}" if row.get("suggestedName") else ""
            digest_lines.append(
                f"  #{ci:02d} {pid} [r#{row['rank']} f={row['frequency']} sp={row['spriteCount']} ch={row['chaptersCount']} cls={row['candidateClass']}{hint}] "
                f"stories={row['topStories'][:3]} | spk=[{spks}]"
            )
        cols = 6  # 每行 3 包 × 2 格（全身+脸）
        rows = math.ceil(len(cells) / cols)
        jobs.append(
            {
                "outPath": str(pages_dir / f"{pkey}.png"),
                "cols": cols,
                "rows": rows,
                "cellW": 230,
                "cellH": 280,
                "cells": cells,
            }
        )
        manifest_pages.append({"pageKey": pkey, "image": f"pages/{pkey}.png", "items": items})

    manifest = {
        "schemaVersion": 1,
        "totalPacks": len(pending),
        "perPage": per_page,
        "totalPages": len(manifest_pages),
        "pages": manifest_pages,
    }
    _write_json(out_dir / "batch_manifest.json", manifest)
    (out_dir / "_digest.txt").write_text("\n".join(digest_lines) + "\n", encoding="utf-8")

    node_exec = node_bin if Path(node_bin).exists() else "node"
    proc = subprocess.run(
        [node_exec, str(COMPOSER_SCRIPT)],
        input=json.dumps(jobs, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"_compose_pose_grid.mjs failed: {proc.stderr}")

    return manifest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建全量 484 未映射角色 12 包/页全身+紧裁脸拼图")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--out-dir", default="reference/tagging_tasks/portrait_names/mvp2_auto_drafts")
    parser.add_argument("--per-page", type=int, default=12)
    args = parser.parse_args(argv)

    m = build_unmapped_grids(
        repo_root=Path(args.repo_root).resolve(),
        out_dir=Path(args.out_dir).resolve(),
        per_page=args.per_page,
    )
    print(f"[build-unmapped-grids] packs={m['totalPacks']} pages={m['totalPages']} -> {args.out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
