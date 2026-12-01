"""旧版表情批次（B1/B2/B3_s1 等）盲审洗牌备料脚本。

职责：
1. 读取指定旧批次（如 b1_verify_3packs,b2_top30）的 merged/*.json 与 pages/*.manifest.json；
2. 仅保留原生未继承条目（inheritedFromGroup is None），彻底剥离旧版 DeepSeek 预测字段
   （coreEmotion/nuanceTags/eyes/mouth/visualCue/usageContexts/confidence/evidenceSource/faceOccluded/reviewStatus），
   确保严格零先验盲审；
3. 调用零依赖 Node 22 工具 `_face_crop_tools.mjs` 生成干净、无文字、紧裁人脸去底联系表
   （每张联系表左上角附同组 BASE 缩略图与醒目青框 `BASE` 徽章，后续格位仅标 `#1..#N`）；
4. 提取纯净剧本上下文（来自旧 prompts/*.prompt.md 的 `## 剧本溯源证据` 段）落盘为盲审 prompt 清单，
   并汇总 `wash_manifest.json`（含待洗总包数、原生未继承 sprite 数、跳过继承数与页映射）。
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import subprocess
import sys
from typing import Any, Mapping, Sequence

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_FACE_ROOT = REPO_ROOT / "reference" / "tagging_tasks" / "portrait_face"
DEFAULT_ASSETS_ROOT = REPO_ROOT / "reference" / "game_assets" / "4_visual_assets" / "characters"
DEFAULT_LAYOUTS_PATH = REPO_ROOT / "data" / "generated" / "portrait_layouts.json"
DEFAULT_CHAR_CATALOG_PATH = REPO_ROOT / "data" / "generated" / "character_catalog.json"
DEFAULT_NAMES_OVERRIDE_PATH = REPO_ROOT / "data" / "overrides" / "character_names.json"
DEFAULT_STATES_OVERRIDE_PATH = REPO_ROOT / "data" / "overrides" / "character_states.json"
FACE_CROP_TOOL = Path(__file__).resolve().parent / "_face_crop_tools.mjs"

# 盲审红线：严禁任何旧版预测/情绪字段渗入洗牌备料产物
FORBIDDEN_LEGACY_KEYS: frozenset[str] = frozenset(
    {
        "coreEmotion",
        "nuanceTags",
        "eyes",
        "mouth",
        "visualCue",
        "usageContexts",
        "confidence",
        "evidenceSource",
        "faceOccluded",
        "reviewStatus",
    }
)

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.audit_portrait_readiness import (  # noqa: E402
    _find_node_bin,
    _index_char_dir,
    _resolve_png,
)
from tagging.validate_face_results import _check_item  # noqa: E402


def compute_pixel_fingerprints(
    jobs: Sequence[Mapping[str, Any]],
    *,
    node_bin: str | None = None,
    chunk_size: int = 120,
) -> dict[str, dict[str, Any]]:
    """调用 `_face_crop_tools.mjs` (`fingerprint_faces`) 批量计算差分相对同组 BASE 的三分区像素物理指纹。"""
    if not jobs:
        return {}
    node = node_bin or _find_node_bin()
    fp_map: dict[str, dict[str, Any]] = {}
    for i in range(0, len(jobs), chunk_size):
        chunk = list(jobs[i : i + chunk_size])
        proc = subprocess.run(
            [node, str(FACE_CROP_TOOL)],
            input=json.dumps({"mode": "fingerprint_faces", "items": chunk}, ensure_ascii=False),
            text=True,
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"_face_crop_tools.mjs fingerprint_faces 失败（rc={proc.returncode}）：{proc.stderr.strip()}"
            )
        payload = json.loads(proc.stdout)
        for rec in payload.get("results") or []:
            iid = str(rec.get("id") or "")
            if not iid:
                continue
            if "error" in rec:
                raise RuntimeError(f"计算像素指纹失败（{iid}）：{rec['error']}")
            cleaned = {k: v for k, v in rec.items() if k != "id"}
            fp_map[iid] = cleaned
    return fp_map


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _assert_no_legacy_leakage(obj: Any, path: str = "$") -> None:
    """递归断言产物中绝不包含任何旧版 DS 表情预测键名。"""
    if isinstance(obj, Mapping):
        for k, v in obj.items():
            if k in FORBIDDEN_LEGACY_KEYS:
                raise ValueError(f"盲审隔离违规：在 {path} 检测到旧版预测字段 {k!r}")
            _assert_no_legacy_leakage(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            _assert_no_legacy_leakage(item, f"{path}[{idx}]")


def _assert_safe_out_dir(out_dir: Path, repo_root: Path) -> None:
    """防止把含剧本文本的洗牌备料误写入 data/ 或 src/。"""
    try:
        rel = out_dir.resolve().relative_to(repo_root.resolve())
    except ValueError:
        return
    if rel.parts and rel.parts[0] in ("data", "src", "dist"):
        raise ValueError(f"隔离红线：禁止把洗牌备料写入 {rel.parts[0]}/（当前：{out_dir}）")


def _parse_prompt_script_snippets(prompt_md_path: Path, max_blocks: int = 3) -> dict[str, list[dict[str, Any]]]:
    """从旧 prompts/*.prompt.md 仅解析 `## 剧本溯源证据` 段落中的纯净台词上下文。"""
    if not prompt_md_path.is_file():
        return {}
    text = prompt_md_path.read_text(encoding="utf-8", errors="ignore")
    marker = "## 剧本溯源证据"
    pos = text.find(marker)
    if pos < 0:
        return {}
    body = text[pos + len(marker) :]
    result: dict[str, list[dict[str, Any]]] = {}
    current_sprite: str | None = None
    current_block: dict[str, Any] | None = None

    for raw_line in body.splitlines():
        line = raw_line.strip()
        if line.startswith("### "):
            # 例如：### BASE avg_1012_skadisp_1（hit=439） 或 ### avg_1012_skadisp_2（diffIndex=1, hit=51）
            head = line[4:].strip()
            head = re.sub(r"^BASE\s+", "", head)
            sp = re.split(r"[（(\s]", head, maxsplit=1)[0].strip()
            current_sprite = sp or None
            current_block = None
            if current_sprite and current_sprite not in result:
                result[current_sprite] = []
        elif current_sprite and line.startswith("- `"):
            if len(result[current_sprite]) >= max_blocks:
                current_block = None
                continue
            current_block = {"meta": line[2:].strip(), "lines": []}
            result[current_sprite].append(current_block)
        elif current_sprite and current_block is not None and line.startswith(">"):
            txt = line[1:].strip()
            if txt and txt != "（无可用台词）":
                current_block["lines"].append(txt)

    # 过滤掉纯空块
    cleaned: dict[str, list[dict[str, Any]]] = {}
    for sp, blocks in result.items():
        non_empty = [b for b in blocks if b["lines"]]
        if non_empty:
            cleaned[sp] = non_empty
    return cleaned


def _extract_sprite_from_id(item_id: str) -> str:
    parts = item_id.split("|")
    return parts[2] if len(parts) >= 3 else item_id


def _load_batch_page_metadata(batch_dir: Path) -> dict[tuple[str, int], dict[str, Any]]:
    """聚合批次 pages/*.manifest.json 与 prompts/*.prompt.md 中的裁剪框与台词上下文。"""
    pages_dir = batch_dir / "pages"
    meta_by_group: dict[tuple[str, int], dict[str, Any]] = {}
    if not pages_dir.is_dir():
        return meta_by_group

    for mf in sorted(pages_dir.glob("*.manifest.json")):
        doc = _read_json(mf)
        pack = str(doc.get("pack") or "").strip()
        gi = int(doc.get("groupIndex", 0))
        if not pack:
            continue
        key = (pack, gi)
        entry = meta_by_group.setdefault(
            key,
            {
                "cropBox": None,
                "baseSprite": None,
                "diffs": {},
                "scriptSnippets": {},
            },
        )
        crop_box = (doc.get("cropDecision") or {}).get("box") or (doc.get("crop") or {}).get("box")
        if entry["cropBox"] is None and isinstance(crop_box, list) and len(crop_box) == 4:
            entry["cropBox"] = [int(x) for x in crop_box]
        base_obj = doc.get("base") or {}
        if entry["baseSprite"] is None and isinstance(base_obj, Mapping) and base_obj.get("sprite"):
            entry["baseSprite"] = str(base_obj["sprite"])

        for d in doc.get("diffs") or []:
            if not isinstance(d, Mapping):
                continue
            did = str(d.get("id") or "")
            if not did:
                continue
            entry["diffs"][did] = {
                "sprite": str(d.get("sprite") or _extract_sprite_from_id(did)),
                "diffIndex": d.get("diffIndex"),
                "alias": str(d.get("alias") or ""),
                "scriptHitCount": int(d.get("scriptHitCount") or 0),
            }

        prompt_rel = (doc.get("scriptContext") or {}).get("promptPath") or doc.get("prompt")
        if isinstance(prompt_rel, str) and prompt_rel:
            p_path = batch_dir / prompt_rel
            parsed = _parse_prompt_script_snippets(p_path)
            for sp, blocks in parsed.items():
                if sp not in entry["scriptSnippets"]:
                    entry["scriptSnippets"][sp] = blocks
    return meta_by_group


def _build_sprite_cell_spec(
    *,
    pack_id: str,
    group_index: int,
    sprite_name: str,
    is_base: bool,
    layout: Mapping[str, Any],
    char_idx: Mapping[str, Path],
    crop_box: list[int] | None,
    label: str,
    border: str | None = None,
) -> dict[str, Any] | None:
    sprites = layout.get("sprites") or []
    gsprites = [s for s in sprites if int(s.get("groupIndex", 0)) == group_index]
    # 优先选带有效 faceRect 的真底图（防止同组混装整图差分被误当成无 faceRect 的 body）
    body = (
        next(
            (s for s in gsprites if s.get("isBody") and isinstance(s.get("face"), list) and len(s.get("face")) == 4),
            None,
        )
        or next((s for s in gsprites if isinstance(s.get("face"), list) and len(s.get("face")) == 4), None)
        or next((s for s in gsprites if s.get("isBody")), None)
        or (gsprites[0] if gsprites else None)
    )
    if not body:
        return None

    target = next(
        (s for s in gsprites if str(s.get("name") or "").lower() == sprite_name.lower()),
        None,
    )
    if target is None and is_base:
        target = body
    if target is None:
        return None

    base_rgb = _resolve_png(char_idx, body.get("name"))
    if not base_rgb:
        return None
    base_alpha = _resolve_png(char_idx, body.get("alpha"))
    face_rect = body.get("face")

    spec: dict[str, Any] = {
        "label": label,
        "baseRgb": str(base_rgb),
        "baseAlpha": str(base_alpha) if base_alpha else None,
        "faceRect": face_rect if isinstance(face_rect, list) and len(face_rect) == 4 else None,
        "cropScale": 1.7,
    }
    if border:
        spec["border"] = border

    # 若无 faceRect（整图差分）且存在经像素验证的 cropDecision.box，则直接使用该人脸裁剪框
    if spec["faceRect"] is None and isinstance(crop_box, list) and len(crop_box) == 4:
        spec["cropBox"] = crop_box
        spec["cropBoxScale"] = 1.12

    if is_base:
        spec["isWholeBody"] = True
        return spec

    patch_rgb = _resolve_png(char_idx, target.get("name"))
    if not patch_rgb:
        return None
    patch_alpha = _resolve_png(char_idx, target.get("alpha"))
    bw = int(body.get("rawWidth") or 0)
    bh = int(body.get("rawHeight") or 0)
    tw = int(target.get("rawWidth") or 0)
    th = int(target.get("rawHeight") or 0)
    is_small_face_patch = (
        spec["faceRect"] is not None
        and bw > 0
        and bh > 0
        and tw > 0
        and th > 0
        and tw <= bw * 0.5
        and th <= bh * 0.5
    )
    is_whole = (not is_small_face_patch) and (
        bool(target.get("isWholeBody")) or bool(target.get("isBody")) or spec["faceRect"] is None
    )
    spec["isWholeBody"] = is_whole
    spec["patchRgb"] = str(patch_rgb)
    spec["patchAlpha"] = str(patch_alpha) if patch_alpha else None
    return spec


def prepare_face_wash_batch(
    *,
    batches: Sequence[str],
    out_dir: Path,
    exclude_packs: Sequence[str] = (),
    face_root: Path = DEFAULT_FACE_ROOT,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    layouts_path: Path = DEFAULT_LAYOUTS_PATH,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG_PATH,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE_PATH,
    states_override_path: Path = DEFAULT_STATES_OVERRIDE_PATH,
    repo_root: Path = REPO_ROOT,
    diffs_per_sheet: int = 8,
    cell_size: int = 280,
    dry_run: bool = False,
    node_bin: str | None = None,
) -> dict[str, Any]:
    if not batches:
        raise ValueError("必须至少指定一个 --batches 名称")
    if diffs_per_sheet < 1 or diffs_per_sheet > 15:
        raise ValueError("diffs_per_sheet 必须在 1..15 之间")
    _assert_safe_out_dir(out_dir, repo_root)

    exclude_set = {p.strip() for p in exclude_packs if p and p.strip()}
    excluded_found: set[str] = set()
    excluded_native_skipped = 0
    excluded_inherited_skipped = 0

    portraits = (_read_json(layouts_path).get("portraits") or {}) if layouts_path.is_file() else {}
    chars = (_read_json(char_catalog_path).get("characters") or {}) if char_catalog_path.is_file() else {}
    names_ov = (_read_json(names_override_path).get("names") or {}) if names_override_path.is_file() else {}
    states_groups = (_read_json(states_override_path).get("groups") or {}) if states_override_path.is_file() else {}

    sheets_jobs: list[dict[str, Any]] = []
    fp_jobs: list[dict[str, Any]] = []
    pack_records: dict[str, dict[str, Any]] = {}
    prompt_docs: list[tuple[Path, dict[str, Any]]] = []
    total_native = 0
    total_inherited_skipped = 0
    total_groups = 0
    missing_assets: list[str] = []

    for batch_name in batches:
        batch_dir = face_root / batch_name
        merged_dir = batch_dir / "merged"
        if not merged_dir.is_dir():
            raise FileNotFoundError(f"找不到批次 merged 目录：{merged_dir}")
        page_meta = _load_batch_page_metadata(batch_dir)

        for mf in sorted(merged_dir.glob("*.json")):
            doc = _read_json(mf)
            pack_id = str(doc.get("pack") or "").strip()
            gi = int(doc.get("groupIndex", 0))
            if not pack_id:
                continue

            raw_items = doc.get("items") or []
            native_ids: list[str] = []
            inherited_cnt = 0
            for it in raw_items:
                if not isinstance(it, Mapping):
                    continue
                if it.get("inheritedFromGroup") is not None:
                    inherited_cnt += 1
                    continue
                iid = str(it.get("id") or "").strip()
                if iid:
                    native_ids.append(iid)

            if pack_id in exclude_set:
                excluded_found.add(pack_id)
                excluded_native_skipped += len(native_ids)
                excluded_inherited_skipped += inherited_cnt
                continue

            total_inherited_skipped += inherited_cnt
            if not native_ids:
                continue

            total_groups += 1
            total_native += len(native_ids)

            gmeta = page_meta.get((pack_id, gi)) or {}
            crop_box = gmeta.get("cropBox")
            diff_meta = gmeta.get("diffs") or {}
            snippets_map = gmeta.get("scriptSnippets") or {}

            layout = portraits.get(pack_id) or {}
            sprites = layout.get("sprites") or []
            gsprites = [s for s in sprites if int(s.get("groupIndex", 0)) == gi]
            body = next((s for s in gsprites if s.get("isBody")), None) or (gsprites[0] if gsprites else None)
            base_sprite = str(gmeta.get("baseSprite") or (body.get("name") if body else f"{pack_id}_g{gi}"))

            cname = str(
                (names_ov.get(pack_id) or {}).get("name")
                or (chars.get(pack_id) or {}).get("canonicalName")
                or (chars.get(pack_id) or {}).get("name")
                or pack_id
            )
            freq = int((chars.get(pack_id) or {}).get("frequency") or 0)

            gstate_raw = states_groups.get(f"{pack_id}|g{gi}")
            group_state_4d = (
                {
                    k: gstate_raw.get(k)
                    for k in ("outfit", "prop", "pose", "sceneUsage", "shortLabel")
                    if k in gstate_raw
                }
                if isinstance(gstate_raw, Mapping)
                else None
            )

            _, char_idx = _index_char_dir(assets_root, pack_id)

            # 按 diffs_per_sheet 分页：每页含 1 张同组 BASE 缩略图（青框 BASE）+ ≤ diffs_per_sheet 差分（#1..#K）
            pages_info: list[dict[str, Any]] = []
            num_pages = math.ceil(len(native_ids) / diffs_per_sheet)
            for pi in range(num_pages):
                chunk_ids = native_ids[pi * diffs_per_sheet : (pi + 1) * diffs_per_sheet]
                sheet_rel = f"sheets/{pack_id}__g{gi}__p{pi + 1}.png"
                sheet_abs = out_dir / sheet_rel
                cell_count = 1 + len(chunk_ids)
                cols = min(3, cell_count)
                rows = math.ceil(cell_count / cols)

                cells_specs: list[dict[str, Any]] = []
                base_spec = _build_sprite_cell_spec(
                    pack_id=pack_id,
                    group_index=gi,
                    sprite_name=base_sprite,
                    is_base=True,
                    layout=layout,
                    char_idx=char_idx,
                    crop_box=crop_box,
                    label="BASE",
                    border="cyan",
                )
                if base_spec is not None:
                    cells_specs.append(base_spec)
                elif not dry_run:
                    missing_assets.append(f"{pack_id}|g{gi}|BASE:{base_sprite}")

                prompt_cells: list[dict[str, Any]] = []
                for idx_in_page, iid in enumerate(chunk_ids, start=1):
                    dm = diff_meta.get(iid) or {}
                    sp_name = str(dm.get("sprite") or _extract_sprite_from_id(iid))
                    label = f"#{idx_in_page}"
                    diff_spec = _build_sprite_cell_spec(
                        pack_id=pack_id,
                        group_index=gi,
                        sprite_name=sp_name,
                        is_base=False,
                        layout=layout,
                        char_idx=char_idx,
                        crop_box=crop_box,
                        label=label,
                    )
                    if diff_spec is not None:
                        cells_specs.append(diff_spec)
                        if base_spec is not None and not dry_run:
                            fp_jobs.append({"id": iid, "base": base_spec, "diff": diff_spec})
                    elif not dry_run:
                        missing_assets.append(f"{iid}:{sp_name}")

                    prompt_cells.append(
                        {
                            "label": label,
                            "id": iid,
                            "sprite": sp_name,
                            "diffIndex": dm.get("diffIndex"),
                            "alias": dm.get("alias", ""),
                            "scriptHitCount": int(dm.get("scriptHitCount") or 0),
                            "scriptSnippets": snippets_map.get(sp_name) or [],
                        }
                    )

                if cells_specs and not dry_run:
                    sheets_jobs.append(
                        {
                            "outPath": str(sheet_abs),
                            "cols": cols,
                            "rows": rows,
                            "cellSize": cell_size,
                            "cells": cells_specs,
                        }
                    )

                pages_info.append(
                    {
                        "page": pi + 1,
                        "totalPages": num_pages,
                        "sheetRelPath": sheet_rel,
                        "cols": cols,
                        "rows": rows,
                        "cellSize": cell_size,
                        "diffCount": len(chunk_ids),
                        "expectedIds": list(chunk_ids),
                        "cells": prompt_cells,
                    }
                )

            prompt_rel = f"prompts/{pack_id}__g{gi}.prompt.json"
            prompt_payload: dict[str, Any] = {
                "schemaVersion": 2,
                "mode": "blind_wash",
                "sourceBatch": batch_name,
                "pack": pack_id,
                "canonicalName": cname,
                "frequency": freq,
                "groupIndex": gi,
                "groupState4D": group_state_4d,
                "baseSprite": base_sprite,
                "baseScriptSnippets": snippets_map.get(base_sprite) or [],
                "nativeSpriteCount": len(native_ids),
                "inheritedSkipped": inherited_cnt,
                "expectedIds": list(native_ids),
                "pages": pages_info,
            }
            _assert_no_legacy_leakage(prompt_payload, path=prompt_rel)
            prompt_docs.append((out_dir / prompt_rel, prompt_payload))

            prec = pack_records.setdefault(
                pack_id,
                {
                    "pack": pack_id,
                    "canonicalName": cname,
                    "sourceBatch": batch_name,
                    "frequency": freq,
                    "nativeSprites": 0,
                    "inheritedSkipped": 0,
                    "sheetCount": 0,
                    "groups": [],
                },
            )
            prec["nativeSprites"] += len(native_ids)
            prec["inheritedSkipped"] += inherited_cnt
            prec["sheetCount"] += num_pages
            prec["groups"].append(
                {
                    "groupIndex": gi,
                    "baseSprite": base_sprite,
                    "nativeSprites": len(native_ids),
                    "inheritedSkipped": inherited_cnt,
                    "promptRelPath": prompt_rel,
                    "pages": [
                        {
                            "page": p["page"],
                            "sheetRelPath": p["sheetRelPath"],
                            "diffCount": p["diffCount"],
                            "expectedIds": p["expectedIds"],
                        }
                        for p in pages_info
                    ],
                }
            )

    if not dry_run and missing_assets:
        raise FileNotFoundError(
            f"检测到 {len(missing_assets)} 张本地立绘素材缺失，无法生成盲审联系表：{missing_assets[:8]}"
        )

    ordered_packs = sorted(pack_records.values(), key=lambda r: (-r["frequency"], r["pack"]))
    total_sheets = sum(p["sheetCount"] for p in ordered_packs)
    missing_excludes = sorted(exclude_set - excluded_found)

    fp_summary: dict[str, int] = {
        "totalFingerprinted": 0,
        "nearZeroCount": 0,
        "mouthOnlyCount": 0,
        "blushIncreaseCount": 0,
        "strongEyeChangeCount": 0,
    }

    if not dry_run:
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "prompts").mkdir(parents=True, exist_ok=True)
        (out_dir / "sheets").mkdir(parents=True, exist_ok=True)

        node = node_bin or _find_node_bin()
        # 1) 批量计算三分区像素物理指纹并挂载到纯净盲审 prompt（零旧标签泄漏）
        fp_map = compute_pixel_fingerprints(fp_jobs, node_bin=node)
        for p_path, p_doc in prompt_docs:
            for page in p_doc.get("pages") or []:
                for cell in page.get("cells") or []:
                    fp = fp_map.get(cell["id"])
                    if fp is not None:
                        cell["pixelFingerprint"] = fp
                        fp_summary["totalFingerprinted"] += 1
                        flags = fp.get("physicalFlags") or []
                        if "near_zero_diff" in flags:
                            fp_summary["nearZeroCount"] += 1
                        if "mouth_only_change" in flags:
                            fp_summary["mouthOnlyCount"] += 1
                        if "cheek_blush_increase" in flags:
                            fp_summary["blushIncreaseCount"] += 1
                        if "strong_eye_change" in flags:
                            fp_summary["strongEyeChangeCount"] += 1
            _assert_no_legacy_leakage(p_doc, path=p_path.name)

        # 2) 分批调用 Node 22 合成（每批 <= 12 张，控制 WSL2 /mnt/d/ 内存与并发峰值）
        chunk_size = 12
        for i in range(0, len(sheets_jobs), chunk_size):
            batch_jobs = sheets_jobs[i : i + chunk_size]
            proc = subprocess.run(
                [node, str(FACE_CROP_TOOL)],
                input=json.dumps({"mode": "compose_faces", "sheets": batch_jobs}, ensure_ascii=False),
                text=True,
                capture_output=True,
                check=False,
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"_face_crop_tools.mjs 失败（rc={proc.returncode}）：{proc.stderr.strip()}"
                )

        for p_path, p_doc in prompt_docs:
            p_path.write_text(json.dumps(p_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    manifest: dict[str, Any] = {
        "schemaVersion": 2,
        "mode": "blind_wash",
        "sourceBatches": list(batches),
        "excludedPacks": sorted(excluded_found),
        "missingExcludePacks": missing_excludes,
        "blindPolicy": {
            "legacyLabelsStripped": True,
            "forbiddenKeys": sorted(FORBIDDEN_LEGACY_KEYS),
            "baseThumbIncludedOnEverySheet": True,
            "pixelFingerprintAttached": not dry_run,
        },
        "summary": {
            "totalPacks": len(ordered_packs),
            "totalGroups": total_groups,
            "totalNativeSprites": total_native,
            "totalInheritedSkipped": total_inherited_skipped,
            "excludedPackCount": len(excluded_found),
            "excludedNativeSkipped": excluded_native_skipped,
            "excludedInheritedSkipped": excluded_inherited_skipped,
            "totalSheets": total_sheets,
            "diffsPerSheet": diffs_per_sheet,
            "cellSize": cell_size,
            "fingerprintSummary": fp_summary,
        },
        "packs": ordered_packs,
    }
    _assert_no_legacy_leakage(manifest, path="wash_manifest.json")

    if not dry_run:
        (out_dir / "wash_manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    return manifest


def _validate_wash_group_result(
    wash_dir: Path,
    pack_id: str,
    group_info: Mapping[str, Any],
) -> tuple[bool, str]:
    """检查某 pack/group 在 new_results/ 中是否已完成且通过 §13 单条目硬校验。"""
    gi = int(group_info.get("groupIndex", 0))
    expected_ids: list[str] = []
    for page in group_info.get("pages") or []:
        expected_ids.extend(str(x) for x in (page.get("expectedIds") or []))
    expected_set = set(expected_ids)

    results_dir = wash_dir / "new_results"
    primary = results_dir / f"{pack_id}__g{gi}.json"
    candidate_files: list[Path] = []
    if primary.is_file():
        candidate_files = [primary]
    elif results_dir.is_dir():
        candidate_files = sorted(results_dir.glob(f"{pack_id}__g{gi}__p*.json"))

    if not candidate_files:
        return False, f"g{gi}: 尚未产出结果文件"

    found_items: dict[str, Mapping[str, Any]] = {}
    for fp in candidate_files:
        try:
            doc = _read_json(fp)
        except (OSError, ValueError) as exc:
            return False, f"g{gi}: JSON 解析失败 ({fp.name}: {exc})"
        items = doc.get("items")
        if not isinstance(items, list):
            return False, f"g{gi}: {fp.name} 缺少 items 列表"
        for it in items:
            if not isinstance(it, Mapping):
                return False, f"g{gi}: {fp.name} 存在非对象条目"
            iid = str(it.get("id") or "").strip()
            if not iid:
                return False, f"g{gi}: {fp.name} 存在空 id 条目"
            if iid in found_items:
                return False, f"g{gi}: 重复条目 id={iid}"
            found_items[iid] = it

    missing = sorted(expected_set - set(found_items))
    extra = sorted(set(found_items) - expected_set)
    if missing:
        return False, f"g{gi}: 缺失 {len(missing)} 条（如 {missing[0]}）"
    if extra:
        return False, f"g{gi}: 多出 {len(extra)} 条未预期 id（如 {extra[0]}）"

    for iid in expected_ids:
        errs = _check_item(found_items[iid])
        if errs:
            return False, f"g{gi}: {iid} 校验未过（{errs[0]}）"
    return True, "ok"


def find_next_pending_packs(wash_dir: Path, *, limit: int = 10) -> dict[str, Any]:
    """扫描洗牌目录 new_results/，返回断点续跑进度与接下来 limit 个待洗包的接触表和纯净提示词路径。"""
    manifest_path = wash_dir / "wash_manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"找不到洗牌清单：{manifest_path}")
    manifest = _read_json(manifest_path)
    packs = manifest.get("packs") or []

    completed_packs = 0
    invalid_packs = 0
    completed_sprites = 0
    total_sprites = 0
    pending_list: list[dict[str, Any]] = []

    for pack_entry in packs:
        pack_id = str(pack_entry.get("pack") or "")
        native_cnt = int(pack_entry.get("nativeSprites") or 0)
        total_sprites += native_cnt
        groups = pack_entry.get("groups") or []

        group_reasons: list[str] = []
        has_existing_file = False
        results_dir = wash_dir / "new_results"
        for g in groups:
            gi = int(g.get("groupIndex", 0))
            if (results_dir / f"{pack_id}__g{gi}.json").is_file() or (
                results_dir.is_dir() and any(results_dir.glob(f"{pack_id}__g{gi}__p*.json"))
            ):
                has_existing_file = True
            ok, reason = _validate_wash_group_result(wash_dir, pack_id, g)
            if not ok:
                group_reasons.append(reason)

        if not group_reasons:
            completed_packs += 1
            completed_sprites += native_cnt
            continue

        status = "invalid" if has_existing_file else "pending"
        if status == "invalid":
            invalid_packs += 1

        pending_groups: list[dict[str, Any]] = []
        for g in groups:
            gi = int(g.get("groupIndex", 0))
            prompt_rel = str(g.get("promptRelPath") or f"prompts/{pack_id}__g{gi}.prompt.json")
            sheet_paths = [
                str((wash_dir / str(p.get("sheetRelPath") or "")).resolve())
                for p in (g.get("pages") or [])
            ]
            pending_groups.append(
                {
                    "groupIndex": gi,
                    "nativeSprites": int(g.get("nativeSprites") or 0),
                    "promptPath": str((wash_dir / prompt_rel).resolve()),
                    "sheetPaths": sheet_paths,
                    "resultPath": str((wash_dir / "new_results" / f"{pack_id}__g{gi}.json").resolve()),
                }
            )

        pending_list.append(
            {
                "pack": pack_id,
                "canonicalName": str(pack_entry.get("canonicalName") or pack_id),
                "sourceBatch": str(pack_entry.get("sourceBatch") or ""),
                "frequency": int(pack_entry.get("frequency") or 0),
                "nativeSprites": native_cnt,
                "sheetCount": int(pack_entry.get("sheetCount") or 0),
                "status": status,
                "reason": "; ".join(group_reasons),
                "groups": pending_groups,
            }
        )

    total_packs = len(packs)
    remaining_packs = total_packs - completed_packs
    return {
        "washDir": str(wash_dir.resolve()),
        "totalPacks": total_packs,
        "completedPacks": completed_packs,
        "remainingPacks": remaining_packs,
        "invalidPacks": invalid_packs,
        "totalNativeSprites": total_sprites,
        "completedSprites": completed_sprites,
        "remainingSprites": total_sprites - completed_sprites,
        "nextPending": pending_list[: max(0, limit)],
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成旧表情批次盲审洗牌联系表与纯净脚本提示清单，或查询长跑断点续跑进度")
    parser.add_argument(
        "--batches",
        help="逗号分隔的批次目录名，如 b1_verify_3packs,b2_top30（后续可复用于 b3_s1/b3_s2）",
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        help="输出目录（必须位于 reference/tagging_tasks/ 等非入库隔离区）",
    )
    parser.add_argument(
        "--exclude-packs",
        default="",
        help="逗号分隔的跳过包 ID（如已精修完成的 packId）",
    )
    parser.add_argument("--diffs-per-sheet", type=int, default=8, help="每张联系表最多包含的差分格数（默认 8 + 1 BASE）")
    parser.add_argument("--cell-size", type=int, default=280, help="单格人脸正方形像素尺寸（默认 280）")
    parser.add_argument("--dry-run", action="store_true", help="仅统计与校检，不写磁盘图片与清单")
    parser.add_argument(
        "--next-pending",
        type=Path,
        help="断点续跑查询模式：扫描指定 wash 目录的 new_results/，列出已完成/剩余包数及接下来 N 个待洗包",
    )
    parser.add_argument("--limit", type=int, default=10, help="配合 --next-pending 使用，最多输出的待洗包数（默认 10）")
    parser.add_argument("--json", action="store_true", help="配合 --next-pending 使用，输出机器可读 JSON")
    args = parser.parse_args(argv)

    if args.next_pending is not None:
        info = find_next_pending_packs(args.next_pending, limit=args.limit)
        if args.json:
            print(json.dumps(info, ensure_ascii=False, indent=2))
            return 0
        print(
            f"[wash-resume] dir={info['washDir']}\n"
            f"  packs: {info['completedPacks']}/{info['totalPacks']} done "
            f"(remaining={info['remainingPacks']}, invalid={info['invalidPacks']})\n"
            f"  sprites: {info['completedSprites']}/{info['totalNativeSprites']} done "
            f"(remaining={info['remainingSprites']})"
        )
        if not info["nextPending"]:
            print("  ALL PACKS COMPLETED AND VALIDATED!")
            return 0
        print(f"  next {len(info['nextPending'])} pending packs:")
        for idx, p in enumerate(info["nextPending"], start=1):
            tag = "[INVALID] " if p["status"] == "invalid" else ""
            print(
                f"  {idx:02d}. {tag}{p['pack']} ({p['canonicalName']}) "
                f"native={p['nativeSprites']} sheets={p['sheetCount']} freq={p['frequency']}"
            )
            if p["status"] == "invalid":
                print(f"      reason: {p['reason']}")
            for g in p["groups"]:
                print(f"      g{g['groupIndex']} prompt: {g['promptPath']}")
                for sp in g["sheetPaths"]:
                    print(f"      g{g['groupIndex']} sheet : {sp}")
                print(f"      g{g['groupIndex']} target: {g['resultPath']}")
        return 0

    if not args.batches or args.out_dir is None:
        parser.error("备料模式必须同时提供 --batches 与 --out-dir（或使用 --next-pending <wash_dir>）")

    batch_list = [b.strip() for b in args.batches.split(",") if b.strip()]
    exclude_list = [p.strip() for p in args.exclude_packs.split(",") if p.strip()]
    manifest = prepare_face_wash_batch(
        batches=batch_list,
        out_dir=args.out_dir,
        exclude_packs=exclude_list,
        diffs_per_sheet=args.diffs_per_sheet,
        cell_size=args.cell_size,
        dry_run=args.dry_run,
    )
    if manifest["missingExcludePacks"]:
        print(
            f"[prepare-face-wash] WARN: --exclude-packs 中有未命中包：{manifest['missingExcludePacks']}",
            file=sys.stderr,
        )
    s = manifest["summary"]
    fp = s["fingerprintSummary"]
    mode = "DRY-RUN" if args.dry_run else "DONE"
    print(
        f"[prepare-face-wash] {mode}: batches={','.join(batch_list)} "
        f"packs={s['totalPacks']} (excluded={s['excludedPackCount']}) groups={s['totalGroups']} "
        f"native={s['totalNativeSprites']} inheritedSkipped={s['totalInheritedSkipped']} "
        f"sheets={s['totalSheets']} fp={fp['totalFingerprinted']} "
        f"(nearZero={fp['nearZeroCount']}, mouthOnly={fp['mouthOnlyCount']}, blush+={fp['blushIncreaseCount']}) "
        f"-> {args.out_dir}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
