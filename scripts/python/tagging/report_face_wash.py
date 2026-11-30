#!/usr/bin/env python3
"""旧版表情批次洗牌验收报告与可视化差异拼图生成器（洗前 DS vs 洗后 Neon）。

职责：
1. 对比指定批次 `_discarded_ds_wash/merged/*.json`（旧 DS 标注）与现行 `merged/*.json`（新 Neon 标注），
   统计全部原生未继承条目的 `coreEmotion` 翻转率、`eyes`/`mouth` 五官纠偏数、按包翻转率排行与情绪转移矩阵；
2. 输出结构化 JSON 报告与完整中文 Markdown 报告（含典型恶性幻觉纠偏样例对照表）；
3. 调用 `_face_crop_tools.mjs` (`compose_diff_compare` 模式) 为所有 `coreEmotion` 发生改变的条目生成分页并排验收拼图
   （左侧青框同组 BASE，右侧红/橙框目标差分，顶部高对比标题栏清晰展示 `DS旧标 -> NEON新标` 及五官枚举变化）。
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import subprocess
import sys
from typing import Any, Mapping, Sequence

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_FACE_ROOT = REPO_ROOT / "reference" / "tagging_tasks" / "portrait_face"
DEFAULT_ASSETS_ROOT = REPO_ROOT / "reference" / "game_assets" / "4_visual_assets" / "characters"
DEFAULT_LAYOUTS_PATH = REPO_ROOT / "data" / "generated" / "portrait_layouts.json"
FACE_CROP_TOOL = Path(__file__).resolve().parent / "_face_crop_tools.mjs"

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.audit_portrait_readiness import _find_node_bin, _index_char_dir  # noqa: E402
from tagging.prepare_face_wash_batch import (  # noqa: E402
    _build_sprite_cell_spec,
    _extract_sprite_from_id,
    _load_batch_page_metadata,
)

EMOTION_EN: dict[str, str] = {
    "微笑": "SMILE",
    "开心": "HAPPY",
    "害羞": "SHY",
    "平静": "CALM",
    "沉思": "PENSIVE",
    "疑惑": "CONFUSED",
    "严肃": "SERIOUS",
    "生气": "ANGRY",
    "惊讶": "SURPRISED",
    "担忧": "WORRIED",
    "无奈": "HELPLESS",
    "悲伤": "SAD",
    "痛苦": "PAIN",
}
POS_EMOTIONS = frozenset({"微笑", "开心", "害羞"})
NEG_EMOTIONS = frozenset({"生气", "痛苦", "悲伤", "担忧", "无奈"})


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _emo_en(val: str | None) -> str:
    if val is None:
        return "OCCLUDED"
    return EMOTION_EN.get(val, str(val))


def _load_native_items(merged_dir: Path) -> tuple[dict[str, dict[str, Any]], int]:
    native: dict[str, dict[str, Any]] = {}
    inherited = 0
    for path in sorted(merged_dir.glob("*.json")):
        doc = _read_json(path)
        pack = str(doc.get("pack") or "")
        gi = int(doc.get("groupIndex", 0))
        for idx, item in enumerate(doc.get("items") or [], start=1):
            if not isinstance(item, Mapping):
                continue
            if item.get("inheritedFromGroup") is not None:
                inherited += 1
                continue
            iid = str(item.get("id") or "")
            if not iid:
                continue
            native[iid] = {
                "pack": pack,
                "groupIndex": gi,
                "order": idx,
                "item": dict(item),
            }
    return native, inherited


def generate_wash_report(
    *,
    batches: Sequence[str],
    wash_dir: Path,
    report_stem: str,
    face_root: Path = DEFAULT_FACE_ROOT,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    layouts_path: Path = DEFAULT_LAYOUTS_PATH,
    cards_per_page: int = 18,
    cols: int = 3,
    cell_size: int = 220,
    node_bin: str | None = None,
) -> dict[str, Any]:
    wash_manifest = _read_json(wash_dir / "wash_manifest.json")
    pack_meta = {p["pack"]: p for p in wash_manifest.get("packs") or []}
    portraits = (_read_json(layouts_path).get("portraits") or {}) if layouts_path.is_file() else {}

    old_map: dict[str, tuple[str, dict[str, Any]]] = {}
    new_map: dict[str, tuple[str, dict[str, Any]]] = {}
    page_meta_all: dict[tuple[str, int], dict[str, Any]] = {}
    inherited_counts: dict[str, int] = {}

    for batch in batches:
        bdir = face_root / batch
        old_dir = bdir / "_discarded_ds_wash" / "merged"
        new_dir = bdir / "merged"
        if not old_dir.is_dir():
            raise FileNotFoundError(f"缺少旧 DS 备份目录：{old_dir}")
        if not new_dir.is_dir():
            raise FileNotFoundError(f"缺少新聚合目录：{new_dir}")
        old_native, _ = _load_native_items(old_dir)
        new_native, new_inh = _load_native_items(new_dir)
        inherited_counts[batch] = new_inh
        for iid, rec in old_native.items():
            old_map[iid] = (batch, rec)
        for iid, rec in new_native.items():
            new_map[iid] = (batch, rec)
        page_meta_all.update(_load_batch_page_metadata(bdir))

    if set(old_map) != set(new_map):
        missing = sorted(set(old_map) - set(new_map))
        extra = sorted(set(new_map) - set(old_map))
        raise ValueError(f"洗前后原生 ID 集合不一致：missing={missing[:5]} extra={extra[:5]}")

    by_batch: dict[str, dict[str, int]] = {}
    by_pack: dict[str, dict[str, Any]] = {}
    transitions: Counter[tuple[str, str]] = Counter()
    old_dist: Counter[str] = Counter()
    new_dist: Counter[str] = Counter()
    changed_entries: list[dict[str, Any]] = []
    severe_examples: list[dict[str, Any]] = []

    total_native = 0
    total_core_flip = 0
    total_eyes_flip = 0
    total_mouth_flip = 0
    total_em_flip = 0
    total_severe = 0

    for iid in sorted(new_map):
        batch, orec = old_map[iid]
        _, nrec = new_map[iid]
        pack = nrec["pack"]
        gi = nrec["groupIndex"]
        o = orec["item"]
        n = nrec["item"]

        total_native += 1
        bstat = by_batch.setdefault(
            batch,
            {
                "nativeTotal": 0,
                "coreFlipped": 0,
                "eyesFlipped": 0,
                "mouthFlipped": 0,
                "eyesOrMouthFlipped": 0,
                "inheritedRefreshed": inherited_counts.get(batch, 0),
            },
        )
        pmeta = pack_meta.get(pack) or {}
        pstat = by_pack.setdefault(
            pack,
            {
                "pack": pack,
                "canonicalName": pmeta.get("canonicalName") or pack,
                "sourceBatch": batch,
                "frequency": int(pmeta.get("frequency") or 0),
                "nativeTotal": 0,
                "coreFlipped": 0,
                "eyesFlipped": 0,
                "mouthFlipped": 0,
                "eyesOrMouthFlipped": 0,
                "severeFlipped": 0,
            },
        )

        bstat["nativeTotal"] += 1
        pstat["nativeTotal"] += 1
        old_core = o.get("coreEmotion")
        new_core = n.get("coreEmotion")
        old_dist[str(old_core)] += 1
        new_dist[str(new_core)] += 1

        c_flip = old_core != new_core
        e_flip = o.get("eyes") != n.get("eyes")
        m_flip = o.get("mouth") != n.get("mouth")
        em_flip = e_flip or m_flip

        if e_flip:
            total_eyes_flip += 1
            bstat["eyesFlipped"] += 1
            pstat["eyesFlipped"] += 1
        if m_flip:
            total_mouth_flip += 1
            bstat["mouthFlipped"] += 1
            pstat["mouthFlipped"] += 1
        if em_flip:
            total_em_flip += 1
            bstat["eyesOrMouthFlipped"] += 1
            pstat["eyesOrMouthFlipped"] += 1

        if c_flip:
            total_core_flip += 1
            bstat["coreFlipped"] += 1
            pstat["coreFlipped"] += 1
            transitions[(str(old_core), str(new_core))] += 1
            is_severe = (
                (old_core in POS_EMOTIONS and new_core in NEG_EMOTIONS)
                or (old_core in NEG_EMOTIONS and new_core in POS_EMOTIONS)
                or ((o.get("eyes") == "closed") != (n.get("eyes") == "closed"))
            )
            if is_severe:
                total_severe += 1
                pstat["severeFlipped"] += 1
            entry = {
                "id": iid,
                "batch": batch,
                "pack": pack,
                "canonicalName": pstat["canonicalName"],
                "groupIndex": gi,
                "sprite": _extract_sprite_from_id(iid),
                "order": nrec["order"],
                "severe": is_severe,
                "oldCore": old_core,
                "newCore": new_core,
                "oldEyes": o.get("eyes"),
                "newEyes": n.get("eyes"),
                "oldMouth": o.get("mouth"),
                "newMouth": n.get("mouth"),
                "oldConfidence": o.get("confidence"),
                "newConfidence": n.get("confidence"),
                "oldCue": o.get("visualCue"),
                "newCue": n.get("visualCue"),
            }
            changed_entries.append(entry)
            if is_severe:
                severe_examples.append(entry)

    # Compute rates
    for stat in by_batch.values():
        denom = max(1, stat["nativeTotal"])
        stat["coreFlipRate"] = round(stat["coreFlipped"] / denom, 4)
        stat["eyesOrMouthFlipRate"] = round(stat["eyesOrMouthFlipped"] / denom, 4)

    ranked_packs = sorted(
        by_pack.values(),
        key=lambda r: (-r["coreFlipped"] / max(1, r["nativeTotal"]), -r["coreFlipped"], -r["frequency"], r["pack"]),
    )
    for r in ranked_packs:
        denom = max(1, r["nativeTotal"])
        r["coreFlipRate"] = round(r["coreFlipped"] / denom, 4)
        r["eyesOrMouthFlipRate"] = round(r["eyesOrMouthFlipped"] / denom, 4)

    pack_rank_idx = {r["pack"]: i for i, r in enumerate(ranked_packs)}
    changed_entries.sort(key=lambda e: (pack_rank_idx[e["pack"]], e["order"], e["id"]))
    for idx, entry in enumerate(changed_entries, start=1):
        entry["cardIndex"] = idx

    # Build paginated visual diff compare montages
    char_idx_cache: dict[str, Mapping[str, Path]] = {}
    cards_specs: list[dict[str, Any]] = []
    for entry in changed_entries:
        pack = entry["pack"]
        gi = entry["groupIndex"]
        sprite = entry["sprite"]
        layout = portraits.get(pack) or {}
        if pack not in char_idx_cache:
            _, char_idx_cache[pack] = _index_char_dir(assets_root, pack)
        char_idx = char_idx_cache[pack]
        gmeta = page_meta_all.get((pack, gi)) or {}
        crop_box = gmeta.get("cropBox")
        sprites = layout.get("sprites") or []
        gsprites = [s for s in sprites if int(s.get("groupIndex", 0)) == gi]
        body = next((s for s in gsprites if s.get("isBody")), None) or (gsprites[0] if gsprites else None)
        base_sprite = str(gmeta.get("baseSprite") or (body.get("name") if body else f"{pack}_g{gi}"))

        base_spec = _build_sprite_cell_spec(
            pack_id=pack,
            group_index=gi,
            sprite_name=base_sprite,
            is_base=True,
            layout=layout,
            char_idx=char_idx,
            crop_box=crop_box,
            label="BASE",
            border="cyan",
        )
        diff_spec = _build_sprite_cell_spec(
            pack_id=pack,
            group_index=gi,
            sprite_name=sprite,
            is_base=False,
            layout=layout,
            char_idx=char_idx,
            crop_box=crop_box,
            label=f"#{entry['cardIndex']}",
        )
        if base_spec is None or diff_spec is None:
            raise FileNotFoundError(f"无法构建拼图规格：{entry['id']} (base={base_sprite}, sprite={sprite})")

        b_short = "B1" if entry["batch"] == "b1_verify_3packs" else "B2"
        sev_tag = " [SEVERE]" if entry["severe"] else ""
        cards_specs.append(
            {
                "severe": entry["severe"],
                "line1": f"#{entry['cardIndex']:03d} [{b_short}] {pack} | {sprite}{sev_tag}",
                "oldText": f"DS:{_emo_en(entry['oldCore'])}",
                "newText": f"NEON:{_emo_en(entry['newCore'])}",
                "line3": (
                    f"EYE:{entry['oldEyes']}->{entry['newEyes']} | "
                    f"MTH:{entry['oldMouth']}->{entry['newMouth']}"
                ),
                "diffLabel": f"#{entry['cardIndex']}",
                "base": base_spec,
                "diff": diff_spec,
            }
        )

    num_pages = max(1, math.ceil(len(cards_specs) / cards_per_page))
    montage_paths: list[str] = []
    node = node_bin or _find_node_bin()
    pages_payload: list[dict[str, Any]] = []
    for pi in range(num_pages):
        chunk = cards_specs[pi * cards_per_page : (pi + 1) * cards_per_page]
        out_png = wash_dir / f"{report_stem}_diff_compare_p{pi + 1:02d}.png"
        montage_paths.append(str(out_png.resolve()))
        pages_payload.append(
            {
                "outPath": str(out_png),
                "cols": cols,
                "cellSize": cell_size,
                "headerH": 54,
                "gap": 10,
                "title": (
                    f"WASH B1+B2 DIFF COMPARE P{pi + 1:02d}/{num_pages:02d} "
                    f"(#{pi * cards_per_page + 1}-#{pi * cards_per_page + len(chunk)} / {len(cards_specs)} FLIPPED)"
                ),
                "cards": chunk,
            }
        )

    # Render in chunks of 4 pages to keep memory low on WSL2
    for i in range(0, len(pages_payload), 4):
        batch_pages = pages_payload[i : i + 4]
        proc = subprocess.run(
            [node, str(FACE_CROP_TOOL)],
            input=json.dumps({"mode": "compose_diff_compare", "pages": batch_pages}, ensure_ascii=False),
            text=True,
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"_face_crop_tools.mjs 失败（rc={proc.returncode}）：{proc.stderr.strip()}")

    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    report_json = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "batches": list(batches),
        "summary": {
            "totalPacks": len(ranked_packs),
            "totalNativeSprites": total_native,
            "totalInheritedRefreshed": sum(inherited_counts.values()),
            "coreFlipped": total_core_flip,
            "coreFlipRate": round(total_core_flip / max(1, total_native), 4),
            "eyesFlipped": total_eyes_flip,
            "eyesFlipRate": round(total_eyes_flip / max(1, total_native), 4),
            "mouthFlipped": total_mouth_flip,
            "mouthFlipRate": round(total_mouth_flip / max(1, total_native), 4),
            "eyesOrMouthFlipped": total_em_flip,
            "eyesOrMouthFlipRate": round(total_em_flip / max(1, total_native), 4),
            "severePolarityOrClosedEyeFlips": total_severe,
            "montagePageCount": num_pages,
        },
        "byBatch": by_batch,
        "packRanking": ranked_packs,
        "topTransitions": [
            {"from": a, "to": b, "count": c} for (a, b), c in transitions.most_common(25)
        ],
        "emotionDistribution": {
            "dsOld": dict(sorted(old_dist.items())),
            "neonNew": dict(sorted(new_dist.items())),
        },
        "severeExamples": severe_examples,
        "montagePages": [Path(p).name for p in montage_paths],
        "changedItems": changed_entries,
    }

    json_out = wash_dir / f"{report_stem}_report.json"
    json_out.write_text(json.dumps(report_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    # Render Markdown report
    s = report_json["summary"]
    md: list[str] = [
        f"# `{report_stem}` 绝对盲审洗牌差异验收报告（DS 旧标 vs Neon 新标）",
        "",
        f"- 生成时间（UTC）：`{generated_at}`",
        f"- 覆盖批次：`{', '.join(batches)}`（共 **{s['totalPacks']} 包 / {s['totalNativeSprites']} 条原生差分**，并自动刷新 **{s['totalInheritedRefreshed']} 条** 跨组继承差分）",
        f"- 盲审策略：零旧标先验，全量直看 57 张 280px 去背紧裁接触表（含青框同组 BASE）+ 纯净剧本上下文",
        "",
        "## 1. 核心翻转总览",
        "",
        "| 维度 | 统计 | 占比 |",
        "| --- | ---: | ---: |",
        f"| 总原生差分 | {s['totalNativeSprites']} | 100.0% |",
        f"| **`coreEmotion` 改变数** | **{s['coreFlipped']}** | **{s['coreFlipRate'] * 100:.1f}%** |",
        f"| `eyes` 纠偏数 | {s['eyesFlipped']} | {s['eyesFlipRate'] * 100:.1f}% |",
        f"| `mouth` 纠偏数 | {s['mouthFlipped']} | {s['mouthFlipRate'] * 100:.1f}% |",
        f"| `eyes` 或 `mouth` 五官纠偏数 | {s['eyesOrMouthFlipped']} | {s['eyesOrMouthFlipRate'] * 100:.1f}% |",
        f"| 极性反转 / 闭眼错判等严重纠偏 | {s['severePolarityOrClosedEyeFlips']} | {s['severePolarityOrClosedEyeFlips'] / max(1, s['totalNativeSprites']) * 100:.1f}% |",
        f"| 自动刷新跨组继承差分 | {s['totalInheritedRefreshed']} | — |",
        "",
        "### 1.1 分批次对比",
        "",
        "| 批次 | 原生差分 | `coreEmotion` 翻转 | 翻转率 | 五官(`eyes`/`mouth`)纠偏 | 继承刷新 |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for bname in batches:
        bs = by_batch[bname]
        md.append(
            f"| `{bname}` | {bs['nativeTotal']} | {bs['coreFlipped']} | "
            f"{bs['coreFlipRate'] * 100:.1f}% | {bs['eyesOrMouthFlipped']} ({bs['eyesOrMouthFlipRate'] * 100:.1f}%) | "
            f"{bs['inheritedRefreshed']} |"
        )

    md.extend(
        [
            "",
            "## 2. 按包翻转率排行（33 包全量）",
            "",
            "| 排名 | 角色包 | 角色名 | 批次 | 原生数 | `coreEmotion` 翻转 | 翻转率 | `eyes` 纠偏 | `mouth` 纠偏 | 严重纠偏 |",
            "| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for rank, r in enumerate(ranked_packs, start=1):
        md.append(
            f"| {rank} | `{r['pack']}` | {r['canonicalName']} | `{r['sourceBatch']}` | "
            f"{r['nativeTotal']} | {r['coreFlipped']} | **{r['coreFlipRate'] * 100:.1f}%** | "
            f"{r['eyesFlipped']} | {r['mouthFlipped']} | {r['severeFlipped']} |"
        )

    md.extend(
        [
            "",
            "## 3. 典型恶性纠偏样例（极性反转 / 闭眼睁眼倒置 / 圆谎式视觉幻觉）",
            "",
            "| 拼图编号 | 条目 ID | 角色 | DS 旧标（eyes/mouth） | Neon 新标（eyes/mouth） | DS 旧 visualCue（幻觉/偏误） | Neon 新 visualCue（肉眼实测） |",
            "| ---: | --- | --- | --- | --- | --- | --- |",
        ]
    )
    for ex in severe_examples:
        md.append(
            f"| #{ex['cardIndex']} | `{ex['id']}` | {ex['canonicalName']} | "
            f"{ex['oldCore']}（`{ex['oldEyes']}/{ex['oldMouth']}`） | "
            f"**{ex['newCore']}**（`{ex['newEyes']}/{ex['newMouth']}`） | "
            f"{ex['oldCue']} | {ex['newCue']} |"
        )

    md.extend(
        [
            "",
            "## 4. 高频情绪迁移 Top-15（DS 旧标 → Neon 新标）",
            "",
            "| DS 旧标 | → | Neon 新标 | 条数 |",
            "| --- | :---: | --- | ---: |",
        ]
    )
    for row in report_json["topTransitions"][:15]:
        md.append(f"| {row['from']} | → | {row['to']} | {row['count']} |")

    md.extend(
        [
            "",
            f"## 5. 可视化验收拼图清单（共 {num_pages} 页，收录全部 {len(changed_entries)} 条 `coreEmotion` 变更项）",
            "",
            "> 拼图英文情绪缩写对照：`SMILE`=微笑、`HAPPY`=开心、`SHY`=害羞、`CALM`=平静、`PENSIVE`=沉思、"
            "`CONFUSED`=疑惑、`SERIOUS`=严肃、`ANGRY`=生气、`SURPRISED`=惊讶、`WORRIED`=担忧、`HELPLESS`=无奈、"
            "`SAD`=悲伤、`PAIN`=痛苦。暗红顶栏与红框表示极性反转或闭眼错判严重纠偏。",
            "",
        ]
    )
    for pi, ppath in enumerate(montage_paths, start=1):
        start_idx = (pi - 1) * cards_per_page + 1
        end_idx = min(len(changed_entries), pi * cards_per_page)
        md.append(f"- Page {pi:02d}（#{start_idx}–#{end_idx}）：`{Path(ppath).name}`")

    md.extend(
        [
            "",
            "## 6. 全部 186 条 `coreEmotion` 变更明细（与拼图编号 `#001`–`#186` 一一对应）",
            "",
            "| 编号 | 角色包 | 角色 | sprite | DS 旧标 | Neon 新标 | 五官变化（旧 → 新） |",
            "| ---: | --- | --- | --- | --- | --- | --- |",
        ]
    )
    for e in changed_entries:
        md.append(
            f"| #{e['cardIndex']:03d} | `{e['pack']}` | {e['canonicalName']} | `{e['sprite']}` | "
            f"{e['oldCore']} | **{e['newCore']}** | "
            f"`{e['oldEyes']}/{e['oldMouth']}` → `{e['newEyes']}/{e['newMouth']}` |"
        )

    md_out = wash_dir / f"{report_stem}_report.md"
    md_out.write_text("\n".join(md) + "\n", encoding="utf-8", newline="\n")
    return report_json


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成洗牌前后 DS vs Neon 差异报告与可视化验收拼图")
    parser.add_argument("--batches", required=True, help="逗号分隔批次名，如 b1_verify_3packs,b2_top30")
    parser.add_argument("--wash-dir", type=Path, required=True, help="洗牌输出目录")
    parser.add_argument("--report-stem", default="wash_b1_b2", help="报告与拼图文件名前缀")
    parser.add_argument("--cards-per-page", type=int, default=18)
    args = parser.parse_args(argv)

    batch_list = [b.strip() for b in args.batches.split(",") if b.strip()]
    rep = generate_wash_report(
        batches=batch_list,
        wash_dir=args.wash_dir,
        report_stem=args.report_stem,
        cards_per_page=args.cards_per_page,
    )
    s = rep["summary"]
    print(
        f"[report-face-wash] DONE: packs={s['totalPacks']} native={s['totalNativeSprites']} "
        f"coreFlip={s['coreFlipped']} ({s['coreFlipRate'] * 100:.1f}%) "
        f"eyesFlip={s['eyesFlipped']} mouthFlip={s['mouthFlipped']} "
        f"severe={s['severePolarityOrClosedEyeFlips']} pages={s['montagePageCount']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
