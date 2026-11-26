"""多包实体立绘视觉同图冗余自动检测器（零第三方依赖，调用 Node 22 `_compare_portraits.mjs`）。

对 character_catalog.json 中全部 220 个多包实体的本地包进行 RGB+[alpha] 去背紧裁相似度计算，
自动识别视觉同图冗余包（visualDuplicateOf），并输出报告供 MVP-3 重标与 aggregate_pose_batch.py 使用。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys
from typing import Any

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.build_pose_batch import (  # noqa: E402
    _build_char_dir_cache,
    _load_json,
    _resolve_group_sprite_files,
    _write_json,
)

COMPARE_SCRIPT = Path(__file__).resolve().parent / "_compare_portraits.mjs"

# 经苦艾/贝娜/黑/雪雉 4 组基准及 35 对临界实拍校准后的同图阈值：
# 1) 强同图（无曝光差）：rgbNcc >= 0.96, rgbaNcc >= 0.96, rgbMae <= 0.05, alphaIoU >= 0.90, aspectDiff <= 0.08；
# 2) 曝光/色偏同图（如 avg_* vs avg_npc_* 整体变暗但底稿完全一致，如贝娜/阿兰娜/红云/锏）：
#    rgbaNcc >= 0.955, rgbNcc >= 0.87, normRgbMae <= 0.045, alphaIoU >= 0.88, aspectDiff <= 0.03（且严格排除临光去盾/可露希尔/凯尔希/特雷西斯等真变体）。
DEFAULT_THRESHOLDS = {
    "minRgbNcc": 0.955,
    "minRgbaNcc": 0.96,
    "maxRgbMae": 0.055,
    "maxNormRgbMae": 0.045,
    "minAlphaIoU": 0.90,
    "maxAspectDiff": 0.08,
}


def is_visual_duplicate(metrics: dict[str, Any], thresholds: dict[str, float] | None = None) -> bool:
    th = thresholds or DEFAULT_THRESHOLDS
    rgb_ncc = float(metrics.get("rgbNcc", 0.0))
    rgba_ncc = float(metrics.get("rgbaNcc", 0.0))
    rgb_mae = float(metrics.get("rgbMae", 1.0))
    norm_mae = float(metrics.get("normRgbMae", rgb_mae))
    iou = float(metrics.get("alphaIoU", 0.0))
    asp = float(metrics.get("aspectDiff", 1.0))

    if asp > th["maxAspectDiff"] or iou < th["minAlphaIoU"]:
        return False
    # 主规则：像素直接高度一致
    if rgb_ncc >= th["minRgbNcc"] and rgba_ncc >= th["minRgbaNcc"] and rgb_mae <= th["maxRgbMae"]:
        return True
    # 抗全局明暗偏移规则（要求归一化残差极低且轮廓近乎重合）
    if (
        rgb_ncc >= 0.92
        and rgba_ncc >= 0.975
        and norm_mae <= th["maxNormRgbMae"]
        and iou >= 0.94
        and asp <= 0.03
    ):
        return True
    return False


def _pack_primary_rank(pack_id: str, char_entry: dict[str, Any]) -> tuple[int, int, int, int, int, str]:
    """同一视觉冗余簇内主包优先级（越大越优先作为主包）。"""
    role = str(char_entry.get("packRole") or "story_default")
    is_op_or_def = 1 if role in ("operator", "story_default") else 0
    is_alter = 1 if role == "alter" else 0
    is_not_npc = 0 if pack_id.startswith(("avg_npc_", "npc_")) else 1
    is_avg_modern = 1 if pack_id.startswith(("avg_", "avgnew_")) and not pack_id.startswith("avg_npc_") else 0
    freq = int(char_entry.get("frequency") or 0)
    sprites = len(char_entry.get("sprites") or [])
    return (is_op_or_def + is_alter, is_avg_modern, is_not_npc, freq, sprites, pack_id)


def detect_duplicates_for_repo(
    *,
    repo_root: Path,
    node_bin: str = "node",
    thresholds: dict[str, float] | None = None,
) -> dict[str, Any]:
    th = thresholds or dict(DEFAULT_THRESHOLDS)
    char_cat = _load_json(repo_root / "data" / "generated" / "character_catalog.json")
    layouts = _load_json(repo_root / "data" / "generated" / "portrait_layouts.json")["portraits"]
    chars = char_cat["characters"]
    entities = char_cat["entities"]

    char_dirs = _build_char_dir_cache(repo_root / "reference" / "game_assets" / "4_visual_assets" / "characters")
    dir_png_cache: dict[str, dict[str, Path]] = {}

    jobs = []
    for eid, ent in sorted(entities.items()):
        packs = ent.get("packs") or []
        if len(packs) < 2:
            continue
        pack_inputs = []
        for pid in packs:
            media = _resolve_group_sprite_files(pid, 0, layouts.get(pid), char_dirs, dir_png_cache)
            pack_inputs.append(
                {
                    "packId": pid,
                    "rgbPath": media["rgbPath"],
                    "alphaPath": media["alphaPath"],
                }
            )
        jobs.append(
            {
                "entityId": eid,
                "canonicalName": ent.get("canonicalName") or eid,
                "packs": pack_inputs,
            }
        )

    proc = subprocess.run(
        [node_bin, str(COMPARE_SCRIPT)],
        input=json.dumps({"entities": jobs}, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"_compare_portraits.mjs failed: {proc.stderr}")
    raw = json.loads(proc.stdout)

    # 并查集将同实体视觉相同包聚簇，每簇选主包作为 visualDuplicateOf 目标
    duplicates: dict[str, dict[str, Any]] = {}
    borderline: list[dict[str, Any]] = []
    entity_pairs: dict[str, list[dict[str, Any]]] = {}

    for ent_res in raw["entities"]:
        eid = ent_res["entityId"]
        cname = ent_res["canonicalName"]
        pairs = ent_res["pairs"]
        entity_pairs[eid] = pairs

        parent: dict[str, str] = {}

        def find(x: str) -> str:
            while parent.get(x, x) != x:
                parent[x] = parent.get(parent[x], parent[x])
                x = parent[x]
            return x

        def union(a: str, b: str) -> None:
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[rb] = ra

        pair_metrics: dict[tuple[str, str], dict[str, Any]] = {}
        for pr in pairs:
            pa, pb = pr["packA"], pr["packB"]
            pair_metrics[(pa, pb)] = pr
            pair_metrics[(pb, pa)] = pr
            if is_visual_duplicate(pr, th):
                union(pa, pb)
            elif pr["rgbaNcc"] >= 0.88 or pr["rgbNcc"] >= 0.88:
                borderline.append({"entityId": eid, "canonicalName": cname, **pr})

        clusters: dict[str, list[str]] = {}
        for pid in ent_res["comparedPacks"]:
            clusters.setdefault(find(pid), []).append(pid)

        for members in clusters.values():
            if len(members) < 2:
                continue
            members_sorted = sorted(
                members,
                key=lambda p: _pack_primary_rank(p, chars.get(p) or {}),
                reverse=True,
            )
            primary = members_sorted[0]
            for dup in members_sorted[1:]:
                m = pair_metrics.get((dup, primary)) or {}
                duplicates[dup] = {
                    "entityId": eid,
                    "canonicalName": cname,
                    "duplicateOf": primary,
                    "duplicatePackRole": (chars.get(dup) or {}).get("packRole"),
                    "primaryPackRole": (chars.get(primary) or {}).get("packRole"),
                    "rgbNcc": m.get("rgbNcc"),
                    "rgbaNcc": m.get("rgbaNcc"),
                    "rgbMae": m.get("rgbMae"),
                    "alphaIoU": m.get("alphaIoU"),
                    "aspectDiff": m.get("aspectDiff"),
                }

    borderline.sort(key=lambda r: (-float(r["rgbaNcc"]), float(r["rgbMae"])))
    return {
        "schemaVersion": 1,
        "thresholds": th,
        "summary": {
            "multiPackEntities": len(jobs),
            "duplicatesDetected": len(duplicates),
            "borderlinePairs": len(borderline),
        },
        "duplicates": dict(sorted(duplicates.items())),
        "borderline": borderline[:80],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="检测多包实体中的视觉同图冗余立绘")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--node-bin", default="/home/tonydg/.nvm/versions/node/v22.23.5/bin/node")
    parser.add_argument("--out", default="reference/tagging_tasks/portrait_pose/mvp3_states/visual_duplicates.json")
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    node_bin = args.node_bin if Path(args.node_bin).exists() else "node"
    report = detect_duplicates_for_repo(repo_root=repo_root, node_bin=node_bin)
    out_path = Path(args.out)
    if not out_path.is_absolute():
        out_path = repo_root / out_path
    _write_json(out_path, report)
    s = report["summary"]
    print(
        f"[detect-dup] entities={s['multiPackEntities']} duplicates={s['duplicatesDetected']} "
        f"borderline={s['borderlinePairs']} -> {out_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
