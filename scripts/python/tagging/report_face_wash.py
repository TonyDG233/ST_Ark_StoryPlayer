#!/usr/bin/env python3
"""旧版表情批次洗牌验收报告与省力核查三件套生成器（洗前 DS vs 洗后 Neon）。

职责：
1. 对比指定批次 `_discarded_ds_wash/merged/*.json`（旧 DS 标注）与现行 `merged/*.json`（新 Neon 标注），
   统计全部原生未继承条目的 `coreEmotion` 翻转率、`eyes`/`mouth` 五官纠偏数、按包翻转率排行与情绪转移矩阵；
2. 结合三分区像素物理指纹（上眉眼 / 中脸颊 / 下嘴部能量比、`deltaBlush`、`eyeEnergy`、`rgbNcc`）自动检测
   视觉标注与像素物理信号之间的潜在冲突（`fingerprintConflicts`）；
3. 默认输出「省力核查三件套」：
   - `{report_stem}_report.{json,md}`：完整统计、像素指纹冲突表与验收拼图索引；
   - `{report_stem}_tier1_triage_p*.png`：Tier-1 高危桶（跨极性反转 + 闭眼错判 + 指纹冲突 + 痛苦/害羞/生气/惊讶高影响项）；
   - `{report_stem}_emotion_cluster_wall_p*.png`：同情绪聚簇墙（13 核心情绪 + `EYES=CLOSED` + `MOUTH=OPEN_WIDE` 物理核查墙）；
   - 可选 `--full-diff`：额外生成 `{report_stem}_diff_compare_p*.png` 全量变更逐条对照图。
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
    compute_pixel_fingerprints,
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
EMOTION_CLUSTER_ORDER: tuple[str | None, ...] = (
    "开心",
    "微笑",
    "害羞",
    "平静",
    "沉思",
    "疑惑",
    "严肃",
    "担忧",
    "无奈",
    "悲伤",
    "痛苦",
    "生气",
    "惊讶",
    None,
)
EMOTION_ACCENT_RGB: dict[str | None, list[int]] = {
    "开心": [255, 214, 92],
    "微笑": [132, 232, 168],
    "害羞": [255, 148, 186],
    "平静": [130, 198, 245],
    "沉思": [146, 174, 235],
    "疑惑": [182, 162, 248],
    "严肃": [180, 192, 212],
    "担忧": [235, 190, 118],
    "无奈": [196, 176, 142],
    "悲伤": [112, 164, 238],
    "痛苦": [248, 92, 108],
    "生气": [248, 126, 84],
    "惊讶": [255, 188, 72],
    None: [158, 164, 176],
}
EYES_SHORT: dict[str, str] = {
    "open": "OP",
    "half": "HF",
    "closed": "CL",
    "narrowed": "NR",
    "wide": "WD",
    "squinting": "SQ",
    "occluded": "OC",
}
MOUTH_SHORT: dict[str, str] = {
    "closed": "CL",
    "slightly_open": "SO",
    "open_wide": "OW",
    "smile": "SM",
    "frown": "FR",
    "gritted": "GR",
    "occluded": "OC",
}
POS_EMOTIONS = frozenset({"微笑", "开心", "害羞"})
NEG_EMOTIONS = frozenset({"生气", "痛苦", "悲伤", "担忧", "无奈"})
HIGH_IMPACT_EMOTIONS = frozenset({"痛苦", "害羞", "生气", "惊讶"})
BLUSH_KEYWORDS = ("脸红", "红晕", "泛红", "微红", "腮红", "潮红", "面红", "羞红")
EYE_CHANGE_CUES = ("睁大", "瞪大", "紧闭双眼", "闭上双眼", "猛地睁")


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _emo_en(val: str | None) -> str:
    if val is None:
        return "OCCLUDED"
    return EMOTION_EN.get(val, str(val))


def _compact_pack_tag(pack: str, sprite: str) -> str:
    # 例如 avg_1012_skadisp_1 + 3$1 -> skadisp_1 3$1（控制在 22 字符内，防 tile 裁字）
    short_pack = pack[4:] if pack.startswith("avg_") else pack
    if len(short_pack) > 14:
        parts = short_pack.split("_")
        short_pack = "_".join(parts[-2:]) if len(parts) >= 2 else short_pack[:14]
    sp = sprite.replace(pack, "").lstrip("_#") or sprite
    if len(sp) > 7:
        sp = sp[-7:]
    return f"{short_pack} {sp}"[:24]


def _load_native_items(
    merged_dir: Path,
    allowed_packs: set[str] | None = None,
) -> tuple[dict[str, dict[str, Any]], int]:
    native: dict[str, dict[str, Any]] = {}
    inherited = 0
    for path in sorted(merged_dir.glob("*.json")):
        doc = _read_json(path)
        pack = str(doc.get("pack") or "")
        if allowed_packs is not None and pack not in allowed_packs:
            continue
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


def _load_cached_fingerprints(wash_dir: Path) -> dict[str, dict[str, Any]]:
    """从 wash_dir/prompts/*.prompt.json 读取已预计算的像素三分区指纹。"""
    prompts_dir = wash_dir / "prompts"
    if not prompts_dir.is_dir():
        return {}
    cached: dict[str, dict[str, Any]] = {}
    for pfile in sorted(prompts_dir.glob("*.prompt.json")):
        try:
            doc = _read_json(pfile)
        except (OSError, ValueError):
            continue
        for page in doc.get("pages") or []:
            for cell in page.get("cells") or []:
                iid = str(cell.get("id") or "")
                fp = cell.get("pixelFingerprint")
                if iid and isinstance(fp, Mapping):
                    cached[iid] = dict(fp)
    return cached


def detect_fingerprint_conflicts(
    new_item: Mapping[str, Any],
    fp: Mapping[str, Any] | None,
    old_item: Mapping[str, Any] | None = None,
) -> list[dict[str, str]]:
    """检测视觉打标结果与像素三分区物理指纹之间的潜在冲突。"""
    if not fp or new_item.get("faceOccluded") is True:
        return []

    conflicts: list[dict[str, str]] = []
    core = new_item.get("coreEmotion")
    eyes = str(new_item.get("eyes") or "")
    cue = str(new_item.get("visualCue") or "")
    flags = set(fp.get("physicalFlags") or [])
    is_near_zero = bool(fp.get("isNearZeroDiff"))
    upper_energy = float(fp.get("upperEnergy") or 0.0)
    eye_energy = float(fp.get("eyeEnergy") or 0.0)
    delta_blush = float(fp.get("deltaBlush") or 0.0)
    rgb_ncc = float(fp.get("rgbNcc") or 0.0)

    if is_near_zero and core in {"生气", "痛苦", "惊讶", "害羞", "开心"}:
        conflicts.append(
            {
                "code": "near_zero_diff_vs_intense",
                "severity": "high",
                "message": f"与 BASE 像素近乎一致(rgbNcc={rgb_ncc:.5f})，却标为高唤醒情绪「{core}」",
            }
        )

    if "mouth_only_change" in flags and core in {"生气", "痛苦", "惊讶"} and upper_energy < 0.010:
        conflicts.append(
            {
                "code": "mouth_only_vs_intense",
                "severity": "high",
                "message": f"仅下区嘴部明显变化(lowerRatio={fp.get('lowerRatio')}, upperE={upper_energy:.4f})，却标为「{core}」",
            }
        )

    mentions_blush = any(kw in cue for kw in BLUSH_KEYWORDS)
    if (core == "害羞" or mentions_blush) and delta_blush < 1.2:
        conflicts.append(
            {
                "code": "blush_missing_on_shy",
                "severity": "soft",
                "message": f"标为害羞/脸红(core={core})，但脸颊红度增量 deltaBlush={delta_blush:+.2f} (<1.2，需核验是否 BASE 自带红晕或误判)",
            }
        )

    if delta_blush >= 5.5 and core in {"平静", "沉思", "严肃", "生气"} and not mentions_blush:
        conflicts.append(
            {
                "code": "blush_unmentioned_strong",
                "severity": "soft",
                "message": f"脸颊红度显著上升(deltaBlush={delta_blush:+.2f})，但标为「{core}」且未提红晕",
            }
        )

    old_eyes = str(old_item.get("eyes") or "") if old_item else ""
    if (not is_near_zero) and eye_energy < 0.006:
        if (old_item is not None and old_eyes != eyes and eyes == "closed") or any(
            kw in cue for kw in EYE_CHANGE_CUES
        ):
            conflicts.append(
                {
                    "code": "eye_static_vs_eye_change_cue",
                    "severity": "soft",
                    "message": f"眼区像素变化极低(eyeE={eye_energy:.4f})，却标为 eyes={eyes} 或含强烈眼部变化描述",
                }
            )

    return conflicts


def _paginate_cluster_sections(
    sections: Sequence[dict[str, Any]],
    *,
    cols: int,
    tile_size: int = 156,
    caption_h: int = 30,
    gap: int = 8,
    sec_header_h: int = 26,
    max_page_height: int = 1750,
) -> list[list[dict[str, Any]]]:
    """按实际像素高度将多个聚簇分区均衡排页，避免出现单行孤页，超大分区自动拆分 `(P1/N)`。"""
    title_h = 36
    row_h = tile_size + caption_h + gap
    hdr_h = sec_header_h + gap * 2
    usable_h = max(row_h + hdr_h, max_page_height - title_h - gap)
    max_rows_single = max(1, (usable_h - hdr_h) // row_h)

    pages: list[list[dict[str, Any]]] = []
    cur_page: list[dict[str, Any]] = []
    cur_h = 0

    for sec in sections:
        tiles = list(sec.get("tiles") or [])
        if not tiles:
            continue
        sec_rows = math.ceil(len(tiles) / cols)
        if sec_rows > max_rows_single:
            per_chunk = cols * max_rows_single
            total_parts = math.ceil(len(tiles) / per_chunk)
            for part_idx in range(total_parts):
                sub_tiles = tiles[part_idx * per_chunk : (part_idx + 1) * per_chunk]
                sub_rows = math.ceil(len(sub_tiles) / cols)
                sub_h = hdr_h + sub_rows * row_h
                if cur_page and cur_h + sub_h > usable_h:
                    pages.append(cur_page)
                    cur_page = []
                    cur_h = 0
                cur_page.append(
                    {
                        "header": f"{sec['header']} (P{part_idx + 1}/{total_parts})",
                        "accentColor": sec["accentColor"],
                        "tiles": sub_tiles,
                    }
                )
                cur_h += sub_h
            continue

        sec_h = hdr_h + sec_rows * row_h
        if cur_page and cur_h + sec_h > usable_h:
            pages.append(cur_page)
            cur_page = []
            cur_h = 0
        cur_page.append(sec)
        cur_h += sec_h

    if cur_page:
        pages.append(cur_page)
    return pages


def _run_crop_tool(node: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    proc = subprocess.run(
        [node, str(FACE_CROP_TOOL)],
        input=json.dumps(payload, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"_face_crop_tools.mjs 失败（rc={proc.returncode}）：{proc.stderr.strip()}")
    return json.loads(proc.stdout)


def _load_expand_pack_meta(
    batches: Sequence[str],
    face_root: Path,
    wash_dir: Path,
) -> dict[str, dict[str, Any]]:
    """无旧标 expand 模式下从各批次 plan.json / batch_manifest.json 汇总包元数据。"""
    pack_meta: dict[str, dict[str, Any]] = {}
    wm = wash_dir / "wash_manifest.json"
    if wm.is_file():
        for p in (_read_json(wm).get("packs") or []):
            if isinstance(p, Mapping) and p.get("pack"):
                pack_meta[str(p["pack"])] = dict(p)
    for batch in batches:
        bdir = face_root / batch
        for fname in ("plan.json", "batch_manifest.json"):
            fpath = bdir / fname
            if not fpath.is_file():
                continue
            doc = _read_json(fpath)
            for p in (doc.get("packs") or []):
                if not isinstance(p, Mapping) or not p.get("pack"):
                    continue
                pid = str(p["pack"])
                if pid not in pack_meta:
                    pack_meta[pid] = {
                        "pack": pid,
                        "canonicalName": str(p.get("canonicalName") or p.get("name") or p.get("displayName") or pid),
                        "sourceBatch": batch,
                        "frequency": int(p.get("frequency") or 0),
                    }
    return pack_meta


def generate_wash_report(
    *,
    batches: Sequence[str],
    wash_dir: Path,
    report_stem: str,
    mode: str = "wash",
    face_root: Path = DEFAULT_FACE_ROOT,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    layouts_path: Path = DEFAULT_LAYOUTS_PATH,
    cards_per_page: int = 18,
    cols: int = 3,
    cell_size: int = 220,
    cluster_cols: int = 8,
    cluster_tile_size: int = 156,
    cluster_max_rows: int = 7,
    full_diff: bool = False,
    node_bin: str | None = None,
) -> dict[str, Any]:
    if mode not in ("wash", "expand"):
        raise ValueError(f"非法 mode={mode!r}，仅支持 'wash' 或 'expand'")
    is_expand = mode == "expand"
    wash_dir.mkdir(parents=True, exist_ok=True)

    if is_expand:
        pack_meta = _load_expand_pack_meta(batches, face_root, wash_dir)
        allowed_packs = None
    else:
        wash_manifest = _read_json(wash_dir / "wash_manifest.json")
        pack_meta = {p["pack"]: p for p in wash_manifest.get("packs") or []}
        allowed_packs = set(pack_meta) or None

    portraits = (_read_json(layouts_path).get("portraits") or {}) if layouts_path.is_file() else {}
    node = node_bin or _find_node_bin()

    old_map: dict[str, tuple[str, dict[str, Any]]] = {}
    new_map: dict[str, tuple[str, dict[str, Any]]] = {}
    page_meta_all: dict[tuple[str, int], dict[str, Any]] = {}
    inherited_counts: dict[str, int] = {}

    for batch in batches:
        bdir = face_root / batch
        new_dir = bdir / "merged"
        if not new_dir.is_dir():
            raise FileNotFoundError(f"缺少新聚合目录：{new_dir}")
        new_native, new_inh = _load_native_items(new_dir, allowed_packs=allowed_packs)
        inherited_counts[batch] = new_inh
        for iid, rec in new_native.items():
            new_map[iid] = (batch, rec)

        if not is_expand:
            old_dir = bdir / "_discarded_ds_wash" / "merged"
            if not old_dir.is_dir():
                raise FileNotFoundError(f"缺少旧 DS 备份目录：{old_dir}")
            old_native, _ = _load_native_items(old_dir, allowed_packs=allowed_packs)
            for iid, rec in old_native.items():
                old_map[iid] = (batch, rec)
        page_meta_all.update(_load_batch_page_metadata(bdir))

    if not is_expand and set(old_map) != set(new_map):
        missing = sorted(set(old_map) - set(new_map))
        extra = sorted(set(new_map) - set(old_map))
        raise ValueError(f"洗前后原生 ID 集合不一致：missing={missing[:5]} extra={extra[:5]}")

    # 为所有原生条目构建 base/diff 渲染规格，并加载或即时补算像素三分区物理指纹
    char_idx_cache: dict[str, Mapping[str, Path]] = {}
    sprite_specs: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    cached_fp = _load_cached_fingerprints(wash_dir)
    for batch in batches:
        for iid, fp in _load_cached_fingerprints(face_root / batch).items():
            cached_fp.setdefault(iid, fp)
    missing_fp_jobs: list[dict[str, Any]] = []

    for iid in sorted(new_map):
        _, nrec = new_map[iid]
        pack = nrec["pack"]
        gi = nrec["groupIndex"]
        sprite = _extract_sprite_from_id(iid)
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
            label="DIFF",
        )
        if base_spec is None or diff_spec is None:
            raise FileNotFoundError(f"无法构建拼图规格：{iid} (base={base_sprite}, sprite={sprite})")
        sprite_specs[iid] = (base_spec, diff_spec)
        if iid not in cached_fp:
            missing_fp_jobs.append({"id": iid, "base": base_spec, "diff": diff_spec})

    if missing_fp_jobs:
        cached_fp.update(compute_pixel_fingerprints(missing_fp_jobs, node_bin=node))

    by_batch: dict[str, dict[str, int]] = {}
    by_pack: dict[str, dict[str, Any]] = {}
    transitions: Counter[tuple[str, str]] = Counter()
    old_dist: Counter[str] = Counter()
    new_dist: Counter[str] = Counter()
    all_entries: list[dict[str, Any]] = []
    changed_entries: list[dict[str, Any]] = []
    severe_examples: list[dict[str, Any]] = []
    fingerprint_conflicts_list: list[dict[str, Any]] = []
    tier1_entries: list[dict[str, Any]] = []

    fp_stats = {
        "totalFingerprinted": 0,
        "nearZeroCount": 0,
        "mouthOnlyCount": 0,
        "blushIncreaseCount": 0,
        "strongEyeChangeCount": 0,
        "conflictItemCount": 0,
        "highSeverityConflictCount": 0,
        "softConflictCount": 0,
    }

    total_native = 0
    total_core_flip = 0
    total_eyes_flip = 0
    total_mouth_flip = 0
    total_em_flip = 0
    total_severe = 0
    total_high_impact = 0

    for iid in sorted(new_map):
        batch, nrec = new_map[iid]
        orec = old_map[iid][1] if (not is_expand and iid in old_map) else None
        pack = nrec["pack"]
        gi = nrec["groupIndex"]
        o: Mapping[str, Any] | None = orec["item"] if orec is not None else None
        n = nrec["item"]
        fp = cached_fp.get(iid)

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
                "fpConflictCount": 0,
                "highImpactCount": 0,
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
                "fpConflictCount": 0,
                "highImpactCount": 0,
            },
        )

        bstat["nativeTotal"] += 1
        pstat["nativeTotal"] += 1
        old_core = o.get("coreEmotion") if o is not None else None
        new_core = n.get("coreEmotion")
        if o is not None:
            old_dist[str(old_core)] += 1
        new_dist[str(new_core)] += 1

        c_flip = (old_core != new_core) if o is not None else False
        e_flip = (o.get("eyes") != n.get("eyes")) if o is not None else False
        m_flip = (o.get("mouth") != n.get("mouth")) if o is not None else False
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

        if fp:
            fp_stats["totalFingerprinted"] += 1
            flags = set(fp.get("physicalFlags") or [])
            if "near_zero_diff" in flags:
                fp_stats["nearZeroCount"] += 1
            if "mouth_only_change" in flags:
                fp_stats["mouthOnlyCount"] += 1
            if "cheek_blush_increase" in flags:
                fp_stats["blushIncreaseCount"] += 1
            if "strong_eye_change" in flags:
                fp_stats["strongEyeChangeCount"] += 1

        fp_conflicts = detect_fingerprint_conflicts(n, fp, o)
        if fp_conflicts:
            fp_stats["conflictItemCount"] += 1
            bstat["fpConflictCount"] += 1
            pstat["fpConflictCount"] += 1
            for cf in fp_conflicts:
                if cf["severity"] == "high":
                    fp_stats["highSeverityConflictCount"] += 1
                else:
                    fp_stats["softConflictCount"] += 1

        is_high_impact = new_core in HIGH_IMPACT_EMOTIONS
        if is_high_impact:
            total_high_impact += 1
            bstat["highImpactCount"] += 1
            pstat["highImpactCount"] += 1

        polarity_flip = (
            (old_core in POS_EMOTIONS and new_core in NEG_EMOTIONS)
            or (old_core in NEG_EMOTIONS and new_core in POS_EMOTIONS)
            if o is not None
            else False
        )
        closed_eye_flip = ((o.get("eyes") == "closed") != (n.get("eyes") == "closed")) if o is not None else False
        is_severe = c_flip and (polarity_flip or closed_eye_flip)

        tier1_reasons: list[str] = []
        if not is_expand:
            if c_flip and polarity_flip:
                tier1_reasons.append("POLARITY")
            if closed_eye_flip:
                tier1_reasons.append("EYE_FLIP")
            if fp_conflicts:
                tier1_reasons.append("FP:" + ",".join(c["code"] for c in fp_conflicts))
            if is_high_impact and (c_flip or fp_conflicts):
                tier1_reasons.append(f"HIGH:{_emo_en(new_core)}")
        else:
            if fp_conflicts:
                tier1_reasons.append("FP:" + ",".join(c["code"] for c in fp_conflicts))
            if is_high_impact:
                tier1_reasons.append(f"HIGH:{_emo_en(new_core)}")

        entry = {
            "id": iid,
            "batch": batch,
            "pack": pack,
            "canonicalName": pstat["canonicalName"],
            "groupIndex": gi,
            "sprite": _extract_sprite_from_id(iid),
            "order": nrec["order"],
            "coreFlipped": c_flip,
            "severe": is_severe,
            "oldCore": old_core,
            "newCore": new_core,
            "oldEyes": o.get("eyes") if o is not None else None,
            "newEyes": n.get("eyes"),
            "oldMouth": o.get("mouth") if o is not None else None,
            "newMouth": n.get("mouth"),
            "oldConfidence": o.get("confidence") if o is not None else None,
            "newConfidence": n.get("confidence"),
            "oldCue": o.get("visualCue") if o is not None else None,
            "newCue": n.get("visualCue"),
            "pixelFingerprint": fp,
            "fingerprintConflicts": fp_conflicts,
            "tier1Reasons": tier1_reasons,
        }
        all_entries.append(entry)

        if fp_conflicts:
            fingerprint_conflicts_list.append(entry)
        if tier1_reasons:
            tier1_entries.append(entry)

        if c_flip:
            total_core_flip += 1
            bstat["coreFlipped"] += 1
            pstat["coreFlipped"] += 1
            transitions[(str(old_core), str(new_core))] += 1
            if is_severe:
                total_severe += 1
                pstat["severeFlipped"] += 1
                severe_examples.append(entry)
            changed_entries.append(entry)

    # Compute rates
    for stat in by_batch.values():
        denom = max(1, stat["nativeTotal"])
        stat["coreFlipRate"] = round(stat["coreFlipped"] / denom, 4)
        stat["eyesOrMouthFlipRate"] = round(stat["eyesOrMouthFlipped"] / denom, 4)

    if is_expand:
        ranked_packs = sorted(
            by_pack.values(),
            key=lambda r: (-r["fpConflictCount"], -r["highImpactCount"], -r["frequency"], r["pack"]),
        )
    else:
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

    # Tier-1 排序：指纹高危冲突 > 极性/闭眼反转 > 软指纹冲突 > 高影响情绪变更
    def _tier1_sort_key(e: Mapping[str, Any]) -> tuple[int, int, int, str]:
        cfs = e["fingerprintConflicts"]
        has_high_fp = any(c["severity"] == "high" for c in cfs)
        prio = 0 if has_high_fp else (1 if e["severe"] else (2 if cfs else 3))
        return (prio, pack_rank_idx[e["pack"]], e["order"], e["id"])

    tier1_entries.sort(key=_tier1_sort_key)
    for idx, entry in enumerate(tier1_entries, start=1):
        entry["tier1Index"] = idx

    def _batch_tag(bname: str) -> str:
        if bname == "b1_verify_3packs":
            return "B1"
        if bname == "b2_top30":
            return "B2"
        return bname.upper()[:6]

    def _fp_line(entry: Mapping[str, Any]) -> str:
        fp_d = entry.get("pixelFingerprint") or {}
        u = int(round(float(fp_d.get("upperRatio") or 0.0) * 100))
        m = int(round(float(fp_d.get("midRatio") or 0.0) * 100))
        lo = int(round(float(fp_d.get("lowerRatio") or 0.0) * 100))
        bl = float(fp_d.get("deltaBlush") or 0.0)
        ncc = float(fp_d.get("rgbNcc") or 0.0)
        return f"U{u:02d}/M{m:02d}/L{lo:02d} BL:{bl:+.1f} NCC:{ncc:.3f}"

    # 1) 生成默认件一：Tier-1 高危桶拼图（*_tier1_triage_p*.png）
    for stale in wash_dir.glob(f"{report_stem}_tier1_triage_p*.png"):
        stale.unlink(missing_ok=True)
    tier1_paths: list[str] = []
    if tier1_entries:
        t1_cards: list[dict[str, Any]] = []
        for entry in tier1_entries:
            base_spec, diff_spec = sprite_specs[entry["id"]]
            is_red = entry["severe"] or any(c["severity"] == "high" for c in entry["fingerprintConflicts"])
            reasons_short = "+".join(
                "FP" if r.startswith("FP:") else r for r in entry["tier1Reasons"][:3]
            )
            t1_cards.append(
                {
                    "severe": is_red,
                    "line1": f"T#{entry['tier1Index']:03d} [{_batch_tag(entry['batch'])}] {entry['pack']} | {entry['sprite']}",
                    "oldText": "BASE" if is_expand else f"DS:{_emo_en(entry['oldCore'])}",
                    "newText": f"TAG:{_emo_en(entry['newCore'])}" if is_expand else f"NEON:{_emo_en(entry['newCore'])}",
                    "line3": f"{_fp_line(entry)} [{reasons_short}]",
                    "diffLabel": f"T#{entry['tier1Index']}",
                    "base": base_spec,
                    "diff": diff_spec,
                }
            )
        t1_num_pages = math.ceil(len(t1_cards) / cards_per_page)
        t1_pages_payload: list[dict[str, Any]] = []
        for pi in range(t1_num_pages):
            chunk = t1_cards[pi * cards_per_page : (pi + 1) * cards_per_page]
            out_png = wash_dir / f"{report_stem}_tier1_triage_p{pi + 1:02d}.png"
            tier1_paths.append(str(out_png.resolve()))
            t1_pages_payload.append(
                {
                    "outPath": str(out_png),
                    "cols": cols,
                    "cellSize": cell_size,
                    "headerH": 54,
                    "gap": 10,
                    "title": (
                        f"{report_stem.upper()} TIER-1 TRIAGE P{pi + 1:02d}/{t1_num_pages:02d} "
                        f"(T#{pi * cards_per_page + 1}-T#{pi * cards_per_page + len(chunk)} / {len(t1_cards)} HIGH-RISK)"
                    ),
                    "cards": chunk,
                }
            )
        for i in range(0, len(t1_pages_payload), 4):
            _run_crop_tool(node, {"mode": "compose_diff_compare", "pages": t1_pages_payload[i : i + 4]})

    # 2) 生成默认件二：同情绪聚簇墙（*_emotion_cluster_wall_p*.png）
    cluster_sections: list[dict[str, Any]] = []
    cluster_summary: dict[str, int] = {}

    def _make_cluster_tile(entry: Mapping[str, Any], *, show_emotion: bool = False) -> dict[str, Any]:
        _, diff_spec = sprite_specs[entry["id"]]
        has_cf = bool(entry["fingerprintConflicts"])
        e_sh = EYES_SHORT.get(str(entry["newEyes"] or ""), str(entry["newEyes"] or "")[:2].upper())
        m_sh = MOUTH_SHORT.get(str(entry["newMouth"] or ""), str(entry["newMouth"] or "")[:2].upper())
        fp_tag = " !FP" if has_cf else ""
        if show_emotion:
            l2 = f"{_emo_en(entry['newCore'])} E:{e_sh} M:{m_sh}{fp_tag}"
        else:
            l2 = f"E:{e_sh} M:{m_sh}{fp_tag}"
        return {
            "spec": diff_spec,
            "line1": _compact_pack_tag(entry["pack"], entry["sprite"]),
            "line2": l2[:24],
            "highlight": has_cf,
            "borderColor": [242, 72, 86] if has_cf else [46, 56, 76],
        }

    for emo in EMOTION_CLUSTER_ORDER:
        bucket = [e for e in all_entries if e["newCore"] == emo]
        if not bucket:
            continue
        bucket.sort(key=lambda e: (0 if e["fingerprintConflicts"] else 1, e["pack"], e["order"], e["id"]))
        emo_label = _emo_en(emo)
        cluster_summary[str(emo) if emo is not None else "OCCLUDED"] = len(bucket)
        cluster_sections.append(
            {
                "header": f"EMOTION: {emo_label} ({len(bucket)})",
                "accentColor": EMOTION_ACCENT_RGB.get(emo, [130, 210, 255]),
                "tiles": [_make_cluster_tile(e) for e in bucket],
            }
        )

    closed_eye_bucket = [e for e in all_entries if e["newEyes"] == "closed"]
    cluster_summary["PHYSICAL:EYES=CLOSED"] = len(closed_eye_bucket)
    if closed_eye_bucket:
        closed_eye_bucket.sort(key=lambda e: (0 if e["fingerprintConflicts"] else 1, e["pack"], e["order"]))
        cluster_sections.append(
            {
                "header": f"PHYSICAL: EYES=CLOSED ({len(closed_eye_bucket)})",
                "accentColor": [96, 224, 248],
                "tiles": [_make_cluster_tile(e, show_emotion=True) for e in closed_eye_bucket],
            }
        )

    open_wide_bucket = [e for e in all_entries if e["newMouth"] == "open_wide"]
    cluster_summary["PHYSICAL:MOUTH=OPEN_WIDE"] = len(open_wide_bucket)
    if open_wide_bucket:
        open_wide_bucket.sort(key=lambda e: (0 if e["fingerprintConflicts"] else 1, e["pack"], e["order"]))
        cluster_sections.append(
            {
                "header": f"PHYSICAL: MOUTH=OPEN_WIDE ({len(open_wide_bucket)})",
                "accentColor": [255, 178, 86],
                "tiles": [_make_cluster_tile(e, show_emotion=True) for e in open_wide_bucket],
            }
        )

    for stale in wash_dir.glob(f"{report_stem}_emotion_cluster_wall_p*.png"):
        stale.unlink(missing_ok=True)
    cluster_paged = _paginate_cluster_sections(
        cluster_sections,
        cols=cluster_cols,
        tile_size=cluster_tile_size,
        caption_h=30,
        gap=8,
        sec_header_h=26,
        max_page_height=max(1200, cluster_max_rows * (cluster_tile_size + 38) + 220),
    )
    cluster_wall_paths: list[str] = []
    cluster_pages_payload: list[dict[str, Any]] = []
    for pi, page_secs in enumerate(cluster_paged):
        out_png = wash_dir / f"{report_stem}_emotion_cluster_wall_p{pi + 1:02d}.png"
        cluster_wall_paths.append(str(out_png.resolve()))
        cluster_pages_payload.append(
            {
                "outPath": str(out_png),
                "title": (
                    f"{report_stem.upper()} EMOTION CLUSTER WALL P{pi + 1:02d}/{len(cluster_paged):02d} "
                    f"(ALL {total_native} NATIVE + EYES=CLOSED / MOUTH=OPEN_WIDE)"
                ),
                "cols": cluster_cols,
                "tileSize": cluster_tile_size,
                "captionH": 30,
                "gap": 8,
                "secHeaderH": 26,
                "sections": page_secs,
            }
        )
    for i in range(0, len(cluster_pages_payload), 4):
        _run_crop_tool(node, {"mode": "compose_cluster_wall", "pages": cluster_pages_payload[i : i + 4]})

    # 3) 可选件：--full-diff 全量变更逐条对照拼图（*_diff_compare_p*.png，仅 wash 模式生效）
    montage_paths: list[str] = []
    if (not is_expand) and full_diff and changed_entries:
        cards_specs: list[dict[str, Any]] = []
        for entry in changed_entries:
            base_spec, diff_spec = sprite_specs[entry["id"]]
            sev_tag = " [SEVERE]" if entry["severe"] else ""
            cards_specs.append(
                {
                    "severe": entry["severe"],
                    "line1": f"#{entry['cardIndex']:03d} [{_batch_tag(entry['batch'])}] {entry['pack']} | {entry['sprite']}{sev_tag}",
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
        num_pages = math.ceil(len(cards_specs) / cards_per_page)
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
                        f"{report_stem.upper()} DIFF COMPARE P{pi + 1:02d}/{num_pages:02d} "
                        f"(#{pi * cards_per_page + 1}-#{pi * cards_per_page + len(chunk)} / {len(cards_specs)} FLIPPED)"
                    ),
                    "cards": chunk,
                }
            )
        for i in range(0, len(pages_payload), 4):
            _run_crop_tool(node, {"mode": "compose_diff_compare", "pages": pages_payload[i : i + 4]})

    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    report_json = {
        "schemaVersion": 2,
        "mode": mode,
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
            "highImpactEmotionCount": total_high_impact,
            "tier1Count": len(tier1_entries),
            "tier1PageCount": len(tier1_paths),
            "clusterWallPageCount": len(cluster_wall_paths),
            "fingerprintConflictCount": len(fingerprint_conflicts_list),
            "fingerprintStats": fp_stats,
            "fullDiffGenerated": bool((not is_expand) and full_diff),
            "montagePageCount": len(montage_paths),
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
        "clusterSummary": cluster_summary,
        "severeExamples": severe_examples,
        "fingerprintConflicts": fingerprint_conflicts_list,
        "tier1Pages": [Path(p).name for p in tier1_paths],
        "clusterWallPages": [Path(p).name for p in cluster_wall_paths],
        "montagePages": [Path(p).name for p in montage_paths],
        "tier1Items": tier1_entries,
        "changedItems": changed_entries,
    }

    json_out = wash_dir / f"{report_stem}_report.json"
    json_out.write_text(json.dumps(report_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    # Render Markdown report
    s = report_json["summary"]
    if is_expand:
        md = [
            f"# `{report_stem}` 增量扩包省力三件套验收报告（Expand Mode）",
            "",
            f"- 生成时间（UTC）：`{generated_at}`",
            f"- 覆盖批次：`{', '.join(batches)}`（共 **{s['totalPacks']} 包 / {s['totalNativeSprites']} 条原生差分**，跨组继承 **{s['totalInheritedRefreshed']} 条**）",
            f"- 省力核查三件套：像素三分区物理指纹（{fp_stats['totalFingerprinted']} 条） + Tier-1 高危桶（**{s['tier1Count']} 条 / {s['tier1PageCount']} 页**） + 同情绪聚簇墙（**{s['clusterWallPageCount']} 页**）",
            "",
            "## 1. 质检总览",
            "",
            "| 维度 | 统计 | 占比 |",
            "| --- | ---: | ---: |",
            f"| 总原生差分 | {s['totalNativeSprites']} | 100.0% |",
            f"| 跨组继承差分 | {s['totalInheritedRefreshed']} | — |",
            f"| 像素三分区指纹潜在冲突 | {s['fingerprintConflictCount']}（高危 {fp_stats['highSeverityConflictCount']} / 软提示 {fp_stats['softConflictCount']}） | {s['fingerprintConflictCount'] / max(1, s['totalNativeSprites']) * 100:.1f}% |",
            f"| 高冲击/低容错情绪（痛苦/害羞/生气/惊讶） | {s['highImpactEmotionCount']} | {s['highImpactEmotionCount'] / max(1, s['totalNativeSprites']) * 100:.1f}% |",
            f"| Tier-1 重点复核桶总计 | {s['tier1Count']}（{s['tier1PageCount']} 页） | {s['tier1Count'] / max(1, s['totalNativeSprites']) * 100:.1f}% |",
            "",
            "### 1.1 像素三分区物理指纹统计与自动冲突检出",
            "",
            f"- 物理信号覆盖：{fp_stats['totalFingerprinted']}/{s['totalNativeSprites']} 条（"
            f"`near_zero_diff`={fp_stats['nearZeroCount']}、"
            f"`mouth_only_change`={fp_stats['mouthOnlyCount']}、"
            f"`cheek_blush_increase`={fp_stats['blushIncreaseCount']}、"
            f"`strong_eye_change`={fp_stats['strongEyeChangeCount']}）",
            "",
        ]
        if fingerprint_conflicts_list:
            md.extend(
                [
                    "| 条目 ID | 角色 | 标注结果 | 物理指纹（U/M/L, ΔBlush, NCC） | 冲突规则与说明 |",
                    "| --- | --- | --- | --- | --- |",
                ]
            )
            for cf_entry in fingerprint_conflicts_list:
                msgs = "; ".join(f"[{c['severity'].upper()}:{c['code']}] {c['message']}" for c in cf_entry["fingerprintConflicts"])
                md.append(
                    f"| `{cf_entry['id']}` | {cf_entry['canonicalName']} | "
                    f"{cf_entry['newCore']}（`{cf_entry['newEyes']}/{cf_entry['newMouth']}`） | "
                    f"`{_fp_line(cf_entry)}` | {msgs} |"
                )
        else:
            md.append("- 本批次未检出任何像素三分区物理指纹冲突（0 条）。")

        md.extend(
            [
                "",
                "## 2. 核心情绪与五官物理核查分布",
                "",
                "| 聚簇桶 | 条数 |",
                "| --- | ---: |",
            ]
        )
        for k_c, v_c in cluster_summary.items():
            md.append(f"| `{k_c}` | {v_c} |")

        md.extend(
            [
                "",
                "## 3. 省力核查可视化验收拼图清单",
                "",
                f"### 3.1 Tier-1 高危桶（共 {len(tier1_paths)} 页 / {len(tier1_entries)} 条：指纹冲突 + 痛苦/害羞/生气/惊讶）",
                "",
            ]
        )
        for pi, ppath in enumerate(tier1_paths, start=1):
            start_idx = (pi - 1) * cards_per_page + 1
            end_idx = min(len(tier1_entries), pi * cards_per_page)
            md.append(f"- Tier-1 Page {pi:02d}（T#{start_idx}–T#{end_idx}）：`{Path(ppath).name}`")
        md.extend(
            [
                "",
                f"### 3.2 同情绪聚簇墙 + 五官物理核查墙（共 {len(cluster_wall_paths)} 页，覆盖全部 {s['totalNativeSprites']} 条原生差分）",
                "",
            ]
        )
        for pi, ppath in enumerate(cluster_wall_paths, start=1):
            md.append(f"- Cluster Wall Page {pi:02d}：`{Path(ppath).name}`")

        md_out = wash_dir / f"{report_stem}_report.md"
        md_out.write_text("\n".join(md) + "\n", encoding="utf-8", newline="\n")
        return report_json

    md = [
        f"# `{report_stem}` 绝对盲审洗牌差异验收报告（DS 旧标 vs Neon 新标）",
        "",
        f"- 生成时间（UTC）：`{generated_at}`",
        f"- 覆盖批次：`{', '.join(batches)}`（共 **{s['totalPacks']} 包 / {s['totalNativeSprites']} 条原生差分**，并自动刷新 **{s['totalInheritedRefreshed']} 条** 跨组继承差分）",
        f"- 省力核查三件套：像素三分区物理指纹（{fp_stats['totalFingerprinted']} 条） + Tier-1 高危桶（**{s['tier1Count']} 条 / {s['tier1PageCount']} 页**） + 同情绪聚簇墙（**{s['clusterWallPageCount']} 页**）",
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
        f"| 像素三分区指纹潜在冲突 | {s['fingerprintConflictCount']}（高危 {fp_stats['highSeverityConflictCount']} / 软提示 {fp_stats['softConflictCount']}） | {s['fingerprintConflictCount'] / max(1, s['totalNativeSprites']) * 100:.1f}% |",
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
            "### 1.2 像素三分区物理指纹统计与自动冲突检出",
            "",
            f"- 物理信号覆盖：{fp_stats['totalFingerprinted']}/{s['totalNativeSprites']} 条（"
            f"`near_zero_diff`={fp_stats['nearZeroCount']}、"
            f"`mouth_only_change`={fp_stats['mouthOnlyCount']}、"
            f"`cheek_blush_increase`={fp_stats['blushIncreaseCount']}、"
            f"`strong_eye_change`={fp_stats['strongEyeChangeCount']}）",
            "",
        ]
    )
    if fingerprint_conflicts_list:
        md.extend(
            [
                "| 条目 ID | 角色 | Neon 新标 | 物理指纹（U/M/L, ΔBlush, NCC） | 冲突规则与说明 |",
                "| --- | --- | --- | --- | --- |",
            ]
        )
        for cf_entry in fingerprint_conflicts_list:
            msgs = "; ".join(f"[{c['severity'].upper()}:{c['code']}] {c['message']}" for c in cf_entry["fingerprintConflicts"])
            md.append(
                f"| `{cf_entry['id']}` | {cf_entry['canonicalName']} | "
                f"{cf_entry['newCore']}（`{cf_entry['newEyes']}/{cf_entry['newMouth']}`） | "
                f"`{_fp_line(cf_entry)}` | {msgs} |"
            )
    else:
        md.append("- 本批次未检出任何像素三分区物理指纹冲突（0 条）。")

    md.extend(
        [
            "",
            f"## 2. 按包翻转率排行（{s['totalPacks']} 包全量）",
            "",
            "| 排名 | 角色包 | 角色名 | 批次 | 原生数 | `coreEmotion` 翻转 | 翻转率 | `eyes` 纠偏 | `mouth` 纠偏 | 严重纠偏 | 指纹冲突 |",
            "| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
    )
    for rank, r in enumerate(ranked_packs, start=1):
        md.append(
            f"| {rank} | `{r['pack']}` | {r['canonicalName']} | `{r['sourceBatch']}` | "
            f"{r['nativeTotal']} | {r['coreFlipped']} | **{r['coreFlipRate'] * 100:.1f}%** | "
            f"{r['eyesFlipped']} | {r['mouthFlipped']} | {r['severeFlipped']} | {r['fpConflictCount']} |"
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
            "## 5. 省力核查可视化验收拼图清单",
            "",
            "> 拼图英文情绪缩写对照：`SMILE`=微笑、`HAPPY`=开心、`SHY`=害羞、`CALM`=平静、`PENSIVE`=沉思、"
            "`CONFUSED`=疑惑、`SERIOUS`=严肃、`ANGRY`=生气、`SURPRISED`=惊讶、`WORRIED`=担忧、`HELPLESS`=无奈、"
            "`SAD`=悲伤、`PAIN`=痛苦。红框与 `!FP` 表示命中像素三分区物理指纹冲突或严重极性反转。",
            "",
            f"### 5.1 Tier-1 高危桶（共 {len(tier1_paths)} 页 / {len(tier1_entries)} 条高危项）",
            "",
        ]
    )
    for pi, ppath in enumerate(tier1_paths, start=1):
        start_idx = (pi - 1) * cards_per_page + 1
        end_idx = min(len(tier1_entries), pi * cards_per_page)
        md.append(f"- Tier-1 Page {pi:02d}（T#{start_idx}–T#{end_idx}）：`{Path(ppath).name}`")

    md.extend(
        [
            "",
            f"### 5.2 同情绪聚簇墙 + 五官物理核查墙（共 {len(cluster_wall_paths)} 页，覆盖全部 {s['totalNativeSprites']} 条原生差分）",
            "",
        ]
    )
    for pi, ppath in enumerate(cluster_wall_paths, start=1):
        md.append(f"- Cluster Wall Page {pi:02d}：`{Path(ppath).name}`")

    if montage_paths:
        md.extend(
            [
                "",
                f"### 5.3 全量变更逐条对照图（`--full-diff`，共 {len(montage_paths)} 页 / {len(changed_entries)} 条）",
                "",
            ]
        )
        for pi, ppath in enumerate(montage_paths, start=1):
            start_idx = (pi - 1) * cards_per_page + 1
            end_idx = min(len(changed_entries), pi * cards_per_page)
            md.append(f"- Full Diff Page {pi:02d}（#{start_idx}–#{end_idx}）：`{Path(ppath).name}`")

    md.extend(
        [
            "",
            f"## 6. 全部 {len(changed_entries)} 条 `coreEmotion` 变更明细",
            "",
            "| 编号 | 角色包 | 角色 | sprite | DS 旧标 | Neon 新标 | 五官变化（旧 → 新） | 像素指纹 |",
            "| ---: | --- | --- | --- | --- | --- | --- | --- |",
        ]
    )
    for e in changed_entries:
        md.append(
            f"| #{e['cardIndex']:03d} | `{e['pack']}` | {e['canonicalName']} | `{e['sprite']}` | "
            f"{e['oldCore']} | **{e['newCore']}** | "
            f"`{e['oldEyes']}/{e['oldMouth']}` → `{e['newEyes']}/{e['newMouth']}` | `{_fp_line(e)}` |"
        )

    md_out = wash_dir / f"{report_stem}_report.md"
    md_out.write_text("\n".join(md) + "\n", encoding="utf-8", newline="\n")
    return report_json


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成洗牌差异报告或增量扩包省力核查三件套拼图")
    parser.add_argument("--batches", required=True, help="逗号分隔批次名，如 b1_verify_3packs,b2_top30 或 b4_s1")
    parser.add_argument("--wash-dir", type=Path, required=True, help="报告与拼图输出目录（expand 模式可指向 <batch>/reports）")
    parser.add_argument("--report-stem", default="wash_b1_b2", help="报告与拼图文件名前缀")
    parser.add_argument(
        "--mode",
        choices=("wash", "expand"),
        default="wash",
        help="wash=对比旧 DS 与新标；expand=无旧标增量扩包三件套（指纹冲突 + Tier-1 高危桶 + 同情绪聚簇墙）",
    )
    parser.add_argument("--cards-per-page", type=int, default=18)
    parser.add_argument("--full-diff", action="store_true", help="wash 模式下额外生成全量变更逐条对照拼图（*_diff_compare_p*.png）")
    args = parser.parse_args(argv)

    batch_list = [b.strip() for b in args.batches.split(",") if b.strip()]
    rep = generate_wash_report(
        batches=batch_list,
        wash_dir=args.wash_dir,
        report_stem=args.report_stem,
        mode=args.mode,
        cards_per_page=args.cards_per_page,
        full_diff=args.full_diff,
    )
    s = rep["summary"]
    fp = s["fingerprintStats"]
    if args.mode == "expand":
        print(
            f"[report-face-expand] DONE: packs={s['totalPacks']} native={s['totalNativeSprites']} "
            f"inherited={s['totalInheritedRefreshed']} highImpact={s['highImpactEmotionCount']} "
            f"fpConflicts={s['fingerprintConflictCount']} (high={fp['highSeverityConflictCount']}, soft={fp['softConflictCount']}) "
            f"tier1={s['tier1Count']} ({s['tier1PageCount']}p) clusterWall={s['clusterWallPageCount']}p"
        )
    else:
        print(
            f"[report-face-wash] DONE: packs={s['totalPacks']} native={s['totalNativeSprites']} "
            f"coreFlip={s['coreFlipped']} ({s['coreFlipRate'] * 100:.1f}%) "
            f"severe={s['severePolarityOrClosedEyeFlips']} "
            f"fpConflicts={s['fingerprintConflictCount']} (high={fp['highSeverityConflictCount']}, soft={fp['softConflictCount']}) "
            f"tier1={s['tier1Count']} ({s['tier1PageCount']}p) "
            f"clusterWall={s['clusterWallPageCount']}p fullDiff={s['montagePageCount']}p"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
