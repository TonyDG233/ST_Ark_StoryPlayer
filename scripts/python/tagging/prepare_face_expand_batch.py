#!/usr/bin/env python3
"""独立具名立绘微表情增量扩包统一备料器（60 包/子批，与 B3 下游链 100% 兼容）。

职责：
1. 动态计算最新剩余独立具名多差分立绘队列：
   - 读取 `data/generated/{portrait_layouts,character_catalog,face_emotions}.json`
     与 `data/overrides/{character_names,character_states,character_entities}.json`；
   - 精确排除：已入库包（face_emotions）、单图无差分包、online-only 包、non_character、
     visualDuplicateOf 冗余包、generic 通用 NPC（按官方规范口径自动纳回刚转具名角色）、
     april_fools 愚人节包；
   - 按 `(-frequency, packId)` 稳定排序，切分为 60 包/子批（`b4_s1`, `b4_s2`, `b5_s1`, `b5_s2`, ...），
     输出总队列清单至 `reference/tagging_tasks/portrait_face/expand_queue_manifest.json`。
2. 对指定批次（如 `--batches b4_s1,b4_s2,b5_s1,b5_s2`）生成与 `b3_s1`/`b3_s2` 100% 兼容的备料目录：
   - 跨组结构继承规划（复用 `apply_group_inheritance.normalize_sprite_key`，自动跳过可由 g0 继承的组，不生成冗余接触表）；
   - 整图无 `faceRect` 组通过 `_face_crop_tools.mjs` (`detect_diff_crop_boxes`) 自动求紧裁 `diffUnion` 人脸框；
   - 通过 `_face_crop_tools.mjs` (`compose_faces` + `fingerprint_faces`) 生成青框 BASE + `#1..#K` 紧裁去背接触表
     （`pages/{pack}__g{gi}__p{pi}.png`）与三分区像素物理指纹；
   - 单次扫描 `reference/game_assets/1_stories` 抽取纯净剧本台词上下文与 per-sprite `scriptHitCount`；
   - 落盘 `plan.json`、`batch_manifest.json`、`pages/*.manifest.json`、`prompts/{pack}__g{gi}.prompt.json`，
     无缝衔接 `validate_face_pages.py`、`aggregate_face_batch.py`、`audit_batch_quality.py`、
     `report_face_wash.py --mode expand` 与 `build_face_emotions.py`。
3. 断点续跑助手 `--next-pending <batch_dir> --limit 5`：
   - 扫描 `<batch_dir>/results/` 并按 `validate_face_pages` 规则实时校验，返回精确进度与下一批待标包接触表和提示词路径。
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import datetime, timezone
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
DEFAULT_STORIES_ROOT = REPO_ROOT / "reference" / "game_assets" / "1_stories"
DEFAULT_LAYOUTS_PATH = REPO_ROOT / "data" / "generated" / "portrait_layouts.json"
DEFAULT_CHAR_CATALOG_PATH = REPO_ROOT / "data" / "generated" / "character_catalog.json"
DEFAULT_FACE_EMOTIONS_PATH = REPO_ROOT / "data" / "generated" / "face_emotions.json"
DEFAULT_NAMES_OVERRIDE_PATH = REPO_ROOT / "data" / "overrides" / "character_names.json"
DEFAULT_STATES_OVERRIDE_PATH = REPO_ROOT / "data" / "overrides" / "character_states.json"
DEFAULT_ENTITIES_OVERRIDE_PATH = REPO_ROOT / "data" / "overrides" / "character_entities.json"
FACE_CROP_TOOL = Path(__file__).resolve().parent / "_face_crop_tools.mjs"

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from arkpipe.normalize import SpriteRef, normalize_id  # noqa: E402
from arkpipe.story_scan import iter_story_files, read_text  # noqa: E402
from tagging.apply_group_inheritance import normalize_sprite_key  # noqa: E402
from tagging.audit_portrait_readiness import (  # noqa: E402
    _find_node_bin,
    _index_char_dir,
    _resolve_png,
)
from tagging.prepare_face_wash_batch import (  # noqa: E402
    _assert_safe_out_dir,
    _build_sprite_cell_spec,
    compute_pixel_fingerprints,
)
from tagging.script_context import _target_refs, parse_story  # noqa: E402
from tagging.validate_face_pages import _check_result, discover_page_manifests, result_file_name  # noqa: E402


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def _now_iso(fixed_time: str | None = None) -> str:
    if fixed_time:
        return fixed_time
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def batch_id_for_index(batch_idx: int, *, start_wave: int = 4, subs_per_wave: int = 2) -> str:
    """0 -> b4_s1, 1 -> b4_s2, 2 -> b5_s1, 3 -> b5_s2, ..."""
    wave = start_wave + (batch_idx // subs_per_wave)
    sub = 1 + (batch_idx % subs_per_wave)
    return f"b{wave}_s{sub}"


def _is_generic_npc(
    catalog_entry: Mapping[str, Any],
    name_override: Mapping[str, Any] | None,
) -> bool:
    """严格对齐 build_coverage_dashboard.py 与 generic_npc_semantics.json 的通用 NPC 判定口径。"""
    has_ov_name = (
        isinstance(name_override, Mapping)
        and isinstance(name_override.get("name"), str)
        and bool(name_override["name"].strip())
    )
    return (
        (isinstance(name_override, Mapping) and name_override.get("generic") is True)
        or (bool(catalog_entry.get("isGenericNpc")) and not has_ov_name)
    )


def _is_april_fools(
    catalog_entry: Mapping[str, Any],
    state_pack_override: Mapping[str, Any] | None,
    entity_pack_override: Mapping[str, Any] | None,
) -> bool:
    tags: set[str] = set()
    for src in (catalog_entry, state_pack_override, entity_pack_override):
        if isinstance(src, Mapping):
            for t in src.get("specialTags") or []:
                if isinstance(t, str):
                    tags.add(t)
            if src.get("packRole") == "april_fools":
                return True
    return "april_fools" in tags


def _non_alpha_sprites(layout: Mapping[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for s in layout.get("sprites") or []:
        if not isinstance(s, Mapping):
            continue
        name = s.get("name")
        if not isinstance(name, str) or not name or "[alpha]" in name.lower():
            continue
        out.append(dict(s))
    return out


def _choose_group_base(
    members: Sequence[Mapping[str, Any]],
    body_sprite: str | None,
) -> Mapping[str, Any]:
    if body_sprite:
        for m in members:
            if m.get("name") == body_sprite:
                return m
    for m in members:
        if m.get("isBody") and isinstance(m.get("face"), list) and len(m.get("face")) == 4:
            return m
    for m in members:
        if isinstance(m.get("face"), list) and len(m.get("face")) == 4:
            return m
    for m in members:
        if m.get("isBody"):
            return m
    return members[0]


def plan_pack_groups_with_inheritance(
    pack_id: str,
    layout: Mapping[str, Any],
    char_idx: Mapping[str, Path],
) -> list[dict[str, Any]]:
    """规划单包全部可用多差分 group，并基于 `normalize_sprite_key` 判定可由 g0 结构继承的组。"""
    sprites = _non_alpha_sprites(layout)
    body_sprite = layout.get("bodySprite")
    body_sprite = body_sprite if isinstance(body_sprite, str) else None

    grouped: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for s in sprites:
        gi = int(s.get("groupIndex", 0))
        if _resolve_png(char_idx, s.get("name")) is not None:
            grouped[gi].append(s)

    groups_info: list[dict[str, Any]] = []
    g0_diff_tokens: set[str] | None = None
    g0_has_dup_tokens = False

    for gi in sorted(grouped):
        members = grouped[gi]
        if len(members) <= 1:
            continue
        base = _choose_group_base(members, body_sprite)
        base_name = str(base["name"])
        diffs = [m for m in members if str(m["name"]) != base_name]
        if not diffs:
            continue

        tokens = [normalize_sprite_key(pack_id, str(d["name"])) for d in diffs]
        has_dup = len(tokens) != len(set(tokens))
        token_set = set(tokens)

        inherit_from: int | None = None
        if gi == 0:
            g0_diff_tokens = token_set
            g0_has_dup_tokens = has_dup
        elif (
            g0_diff_tokens is not None
            and not g0_has_dup_tokens
            and not has_dup
            and token_set == g0_diff_tokens
            and len(token_set) > 0
        ):
            inherit_from = 0

        face_rect = base.get("face")
        has_face_rect = isinstance(face_rect, list) and len(face_rect) == 4
        bw = int(base.get("rawWidth") or 0)
        bh = int(base.get("rawHeight") or 0)

        diff_entries: list[dict[str, Any]] = []
        for idx, d in enumerate(diffs, start=1):
            sp_name = str(d["name"])
            tw = int(d.get("rawWidth") or 0)
            th = int(d.get("rawHeight") or 0)
            is_small_face_patch = (
                has_face_rect
                and bw > 0
                and bh > 0
                and tw > 0
                and th > 0
                and tw <= bw * 0.5
                and th <= bh * 0.5
            )
            diff_entries.append(
                {
                    "id": f"{pack_id}|{gi}|{sp_name}",
                    "sprite": sp_name,
                    "diffIndex": idx,
                    "alias": str(d.get("alias") or ""),
                    "isWholeBody": (not is_small_face_patch)
                    and (bool(d.get("isWholeBody")) or bool(d.get("isBody")) or (not has_face_rect)),
                    "alpha": d.get("alpha"),
                }
            )

        groups_info.append(
            {
                "groupIndex": gi,
                "baseSprite": base_name,
                "baseId": f"{pack_id}|{gi}|{base_name}",
                "baseAlpha": base.get("alpha"),
                "faceRect": face_rect if has_face_rect else None,
                "hasFaceRect": has_face_rect,
                "inheritFrom": inherit_from,
                "diffs": diff_entries,
            }
        )

    return groups_info


def build_expand_queue(
    *,
    layouts_path: Path = DEFAULT_LAYOUTS_PATH,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG_PATH,
    face_emotions_path: Path = DEFAULT_FACE_EMOTIONS_PATH,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE_PATH,
    states_override_path: Path = DEFAULT_STATES_OVERRIDE_PATH,
    entities_override_path: Path = DEFAULT_ENTITIES_OVERRIDE_PATH,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    batch_size: int = 60,
    start_wave: int = 4,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    """动态计算全部剩余独立具名多差分立绘队列，按 `(-frequency, packId)` 排序并切分子批。"""
    if batch_size < 1:
        raise ValueError("batch_size 必须 >= 1")

    portraits = (_read_json(layouts_path).get("portraits") or {}) if layouts_path.is_file() else {}
    chars = (_read_json(char_catalog_path).get("characters") or {}) if char_catalog_path.is_file() else {}
    faces_done = set((_read_json(face_emotions_path).get("faces") or {}).keys()) if face_emotions_path.is_file() else set()
    names_ov = (_read_json(names_override_path).get("names") or {}) if names_override_path.is_file() else {}
    states_doc = _read_json(states_override_path) if states_override_path.is_file() else {}
    states_packs = states_doc.get("packs") or {}
    entities_doc = _read_json(entities_override_path) if entities_override_path.is_file() else {}
    entity_pack_ov = entities_doc.get("packOverrides") or {}

    excluded_counts: dict[str, int] = {
        "done_in_face_emotions": 0,
        "non_character": 0,
        "online_only": 0,
        "single_sprite": 0,
        "visual_duplicate": 0,
        "generic_npc": 0,
        "april_fools": 0,
        "no_usable_diff_group": 0,
    }
    excluded_samples: dict[str, list[str]] = {k: [] for k in excluded_counts}

    def _record_exclude(reason: str, pid: str) -> None:
        excluded_counts[reason] += 1
        if len(excluded_samples[reason]) < 10:
            excluded_samples[reason].append(pid)

    eligible: list[dict[str, Any]] = []

    for pid in sorted(portraits.keys()):
        pl = portraits[pid]
        if not isinstance(pl, Mapping):
            continue
        ce = chars.get(pid) if isinstance(chars.get(pid), Mapping) else {}
        nov = names_ov.get(pid) if isinstance(names_ov.get(pid), Mapping) else {}
        sp_ov = states_packs.get(pid) if isinstance(states_packs.get(pid), Mapping) else {}
        ent_ov = entity_pack_ov.get(pid) if isinstance(entity_pack_ov.get(pid), Mapping) else {}

        if pid in faces_done:
            _record_exclude("done_in_face_emotions", pid)
            continue
        if ce.get("nonCharacter") or nov.get("nonCharacter"):
            _record_exclude("non_character", pid)
            continue

        sprites = _non_alpha_sprites(pl)
        if pl.get("availability") == "online-only" or (
            sprites and all(s.get("availability") == "online-only" for s in sprites)
        ):
            _record_exclude("online_only", pid)
            continue
        if len(sprites) <= 1:
            _record_exclude("single_sprite", pid)
            continue
        if sp_ov.get("visualDuplicateOf"):
            _record_exclude("visual_duplicate", pid)
            continue
        if _is_generic_npc(ce, nov):
            _record_exclude("generic_npc", pid)
            continue
        if _is_april_fools(ce, sp_ov, ent_ov):
            _record_exclude("april_fools", pid)
            continue

        pack_dir, char_idx = _index_char_dir(assets_root, pid)
        if pack_dir is None:
            _record_exclude("online_only", pid)
            continue

        groups_info = plan_pack_groups_with_inheritance(pid, pl, char_idx)
        if not groups_info:
            _record_exclude("no_usable_diff_group", pid)
            continue

        native_diffs = sum(len(g["diffs"]) for g in groups_info if g["inheritFrom"] is None)
        inherited_diffs = sum(len(g["diffs"]) for g in groups_info if g["inheritFrom"] is not None)
        native_groups = sum(1 for g in groups_info if g["inheritFrom"] is None)
        inherited_groups = sum(1 for g in groups_info if g["inheritFrom"] is not None)
        has_face_rect = any(g["hasFaceRect"] for g in groups_info)

        cname = str(
            nov.get("name")
            or ce.get("canonicalName")
            or ce.get("name")
            or pid
        )
        freq = int(ce.get("frequency") or 0)
        pack_role = str(sp_ov.get("packRole") or ent_ov.get("packRole") or ce.get("packRole") or "story_default")
        entity_id = str(sp_ov.get("entityId") or ce.get("entityId") or pid)
        state_label = str(sp_ov.get("stateLabel") or ent_ov.get("stateLabel") or ce.get("stateLabel") or "")

        eligible.append(
            {
                "pack": pid,
                "canonicalName": cname,
                "entityId": entity_id,
                "packRole": pack_role,
                "stateLabel": state_label,
                "frequency": freq,
                "groupCount": len(groups_info),
                "nativeGroupCount": native_groups,
                "inheritedGroupCount": inherited_groups,
                "nativeDiffCount": native_diffs,
                "inheritedDiffCount": inherited_diffs,
                "totalDiffCount": native_diffs + inherited_diffs,
                "hasFaceRect": has_face_rect,
            }
        )

    eligible.sort(key=lambda r: (-r["frequency"], r["pack"]))

    batches_summary: list[dict[str, Any]] = []
    num_batches = math.ceil(len(eligible) / batch_size) if eligible else 0
    for bi in range(num_batches):
        bid = batch_id_for_index(bi, start_wave=start_wave)
        chunk = eligible[bi * batch_size : (bi + 1) * batch_size]
        for offset, rec in enumerate(chunk, start=1):
            rec["rank"] = bi * batch_size + offset
            rec["batchId"] = bid
            rec["orderInBatch"] = offset
        batches_summary.append(
            {
                "batchId": bid,
                "rankStart": bi * batch_size + 1,
                "rankEnd": bi * batch_size + len(chunk),
                "packCount": len(chunk),
                "groupCount": sum(r["groupCount"] for r in chunk),
                "nativeGroupCount": sum(r["nativeGroupCount"] for r in chunk),
                "inheritedGroupCount": sum(r["inheritedGroupCount"] for r in chunk),
                "nativeDiffCount": sum(r["nativeDiffCount"] for r in chunk),
                "inheritedDiffCount": sum(r["inheritedDiffCount"] for r in chunk),
                "totalDiffCount": sum(r["totalDiffCount"] for r in chunk),
                "wholeBodyNoFaceRectPacks": sum(1 for r in chunk if not r["hasFaceRect"]),
                "freqRange": [chunk[0]["frequency"], chunk[-1]["frequency"]] if chunk else [],
            }
        )

    return {
        "schemaVersion": 1,
        "generatedAt": _now_iso(fixed_time),
        "orderedBy": "character_catalog.frequency desc, packId asc",
        "batchSize": batch_size,
        "startWave": start_wave,
        "totalPortraitsInLayouts": len(portraits),
        "totalRemainingPacks": len(eligible),
        "totalRemainingGroups": sum(r["groupCount"] for r in eligible),
        "totalRemainingNativeDiffs": sum(r["nativeDiffCount"] for r in eligible),
        "totalRemainingInheritedDiffs": sum(r["inheritedDiffCount"] for r in eligible),
        "excludedCounts": excluded_counts,
        "excludedSamples": excluded_samples,
        "batches": batches_summary,
        "packs": eligible,
    }


def detect_whole_body_crop_boxes(
    jobs: Sequence[Mapping[str, Any]],
    *,
    node_bin: str | None = None,
    chunk_size: int = 24,
) -> dict[str, dict[str, Any]]:
    """调用 `_face_crop_tools.mjs` (`detect_diff_crop_boxes`) 为无 faceRect 整图组计算紧裁人脸框。"""
    if not jobs:
        return {}
    node = node_bin or _find_node_bin()
    out: dict[str, dict[str, Any]] = {}
    for i in range(0, len(jobs), chunk_size):
        chunk = list(jobs[i : i + chunk_size])
        proc = subprocess.run(
            [node, str(FACE_CROP_TOOL)],
            input=json.dumps({"mode": "detect_diff_crop_boxes", "groups": chunk}, ensure_ascii=False),
            text=True,
            capture_output=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"_face_crop_tools.mjs detect_diff_crop_boxes 失败（rc={proc.returncode}）：{proc.stderr.strip()}"
            )
        payload = json.loads(proc.stdout)
        for rec in payload.get("results") or []:
            key = str(rec.get("key") or "")
            if not key:
                continue
            if "error" in rec:
                raise RuntimeError(f"计算整图人脸裁剪框失败（{key}）：{rec['error']}")
            out[key] = {
                "box": [int(x) for x in rec["box"]],
                "source": str(rec.get("source") or "headFallback"),
                "changedPixels": int(rec.get("changedPixels") or 0),
            }
    return out


def extract_script_contexts_for_packs(
    pack_sprites: Mapping[str, Sequence[str]],
    *,
    stories_root: Path = DEFAULT_STORIES_ROOT,
    max_snippets: int = 3,
) -> tuple[dict[tuple[str, str], int], dict[tuple[str, str], list[dict[str, Any]]]]:
    """单次扫描 1_stories 为多批目标包同步提取 per-sprite `scriptHitCount` 与纯净台词片段。"""
    hit_counts: dict[tuple[str, str], int] = defaultdict(int)
    snippets: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    seen_texts: dict[tuple[str, str], set[str]] = defaultdict(set)

    if not pack_sprites or not stories_root.is_dir():
        return dict(hit_counts), dict(snippets)

    # 建反查索引：SpriteRef -> [(pack_id, sprite_name), ...]
    ref_index: dict[SpriteRef, list[tuple[str, str]]] = defaultdict(list)
    stems: set[str] = set()
    for pack_id, sprites in pack_sprites.items():
        norm_pack = normalize_id(pack_id)
        stems.add(norm_pack)
        if norm_pack.startswith("char_"):
            stem = norm_pack.rsplit("_", 1)[0]
            if stem:
                stems.add(stem)
        for sp in sprites:
            for ref in _target_refs(pack_id, sp):
                ref_index[ref].append((pack_id, sp))

    if not stems:
        return dict(hit_counts), dict(snippets)

    prefilter_re = re.compile("|".join(re.escape(s) for s in sorted(stems, key=len, reverse=True)))

    for story_path in iter_story_files(stories_root):
        try:
            raw_text = read_text(story_path)
        except OSError:
            continue
        if not prefilter_re.search(raw_text.lower()):
            continue

        doc = parse_story(story_path, stories_root)
        lines = doc.lines
        current_bgm = "-"
        for idx, line in enumerate(lines):
            if line.bgms:
                current_bgm = line.bgms[-1]
            if not line.refs:
                continue
            matched_targets: list[tuple[str, str]] = []
            for ref in line.refs:
                hits = ref_index.get(ref)
                if hits:
                    matched_targets.extend(hits)
            if not matched_targets:
                continue

            # 取前 1 句刺激 + 后 1–2 句台词（纯对话文本，不含指令）
            prev_text = ""
            for back in range(idx - 1, max(-1, idx - 4), -1):
                if lines[back].dialogue:
                    spk = f"{lines[back].speaker}: " if lines[back].speaker else ""
                    prev_text = f"{spk}{lines[back].dialogue}"
                    break

            after_texts: list[str] = []
            for fwd in range(idx, min(len(lines), idx + 5)):
                if lines[fwd].dialogue:
                    spk = f"{lines[fwd].speaker}: " if lines[fwd].speaker else ""
                    after_texts.append(f"{spk}{lines[fwd].dialogue}")
                    if len(after_texts) >= 2:
                        break

            block_lines: list[str] = []
            if prev_text:
                block_lines.append(prev_text)
            block_lines.extend(after_texts)
            dedup_sig = " || ".join(block_lines)
            meta_str = f"`{doc.rel_path}`（{doc.chapter} / BGM:{current_bgm}）"

            seen_pair_on_line: set[tuple[str, str]] = set()
            for pair in matched_targets:
                if pair in seen_pair_on_line:
                    continue
                seen_pair_on_line.add(pair)
                hit_counts[pair] += 1
                if block_lines and len(snippets[pair]) < max_snippets and dedup_sig not in seen_texts[pair]:
                    seen_texts[pair].add(dedup_sig)
                    snippets[pair].append({"meta": meta_str, "lines": block_lines})

    return dict(hit_counts), dict(snippets)


def prepare_expand_batches(
    *,
    batch_ids: Sequence[str],
    face_root: Path = DEFAULT_FACE_ROOT,
    assets_root: Path = DEFAULT_ASSETS_ROOT,
    stories_root: Path = DEFAULT_STORIES_ROOT,
    layouts_path: Path = DEFAULT_LAYOUTS_PATH,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG_PATH,
    face_emotions_path: Path = DEFAULT_FACE_EMOTIONS_PATH,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE_PATH,
    states_override_path: Path = DEFAULT_STATES_OVERRIDE_PATH,
    entities_override_path: Path = DEFAULT_ENTITIES_OVERRIDE_PATH,
    repo_root: Path = REPO_ROOT,
    batch_size: int = 60,
    start_wave: int = 4,
    diffs_per_sheet: int = 8,
    cell_size: int = 280,
    fixed_time: str | None = None,
    dry_run: bool = False,
    node_bin: str | None = None,
) -> dict[str, Any]:
    """生成总队列清单并为指定子批（如 b4_s1, b4_s2, b5_s1, b5_s2）一次性备好完整打标包。"""
    if diffs_per_sheet < 1 or diffs_per_sheet > 15:
        raise ValueError("diffs_per_sheet 必须在 1..15 之间")
    _assert_safe_out_dir(face_root, repo_root)

    generated_at = _now_iso(fixed_time)
    queue_manifest = build_expand_queue(
        layouts_path=layouts_path,
        char_catalog_path=char_catalog_path,
        face_emotions_path=face_emotions_path,
        names_override_path=names_override_path,
        states_override_path=states_override_path,
        entities_override_path=entities_override_path,
        assets_root=assets_root,
        batch_size=batch_size,
        start_wave=start_wave,
        fixed_time=generated_at,
    )

    if not dry_run:
        _write_json(face_root / "expand_queue_manifest.json", queue_manifest)

    requested = [b.strip() for b in batch_ids if b and b.strip()]
    if not requested:
        return {"queueManifest": queue_manifest, "preparedBatches": []}

    available_batches = {b["batchId"]: b for b in queue_manifest["batches"]}
    for bid in requested:
        if bid not in available_batches:
            raise ValueError(f"请求的批次 {bid!r} 不在当前剩余队列中（可用：{sorted(available_batches)}）")

    portraits = (_read_json(layouts_path).get("portraits") or {}) if layouts_path.is_file() else {}
    states_doc = _read_json(states_override_path) if states_override_path.is_file() else {}
    states_groups = states_doc.get("groups") or {}
    states_packs = states_doc.get("packs") or {}

    packs_by_batch: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for rec in queue_manifest["packs"]:
        bid = rec.get("batchId")
        if bid in requested:
            packs_by_batch[bid].append(rec)

    # 1) 先为全部请求批次规划 group + 收集整图裁剪框探测任务 + 剧本扫描目标列表
    node = node_bin or _find_node_bin()
    pack_groups_cache: dict[str, list[dict[str, Any]]] = {}
    char_idx_cache: dict[str, Mapping[str, Path]] = {}
    whole_body_crop_jobs: list[dict[str, Any]] = []
    script_target_sprites: dict[str, list[str]] = {}

    for bid in requested:
        for rec in packs_by_batch[bid]:
            pid = rec["pack"]
            layout = portraits.get(pid) or {}
            _, char_idx = _index_char_dir(assets_root, pid)
            char_idx_cache[pid] = char_idx
            groups_info = plan_pack_groups_with_inheritance(pid, layout, char_idx)
            pack_groups_cache[pid] = groups_info

            sp_names: list[str] = []
            for g in groups_info:
                gi = g["groupIndex"]
                sp_names.append(g["baseSprite"])
                for d in g["diffs"]:
                    sp_names.append(d["sprite"])
                if g["inheritFrom"] is None and not g["hasFaceRect"] and not dry_run:
                    base_rgb = _resolve_png(char_idx, g["baseSprite"])
                    base_alpha = _resolve_png(char_idx, g["baseAlpha"])
                    diff_files = []
                    for d in g["diffs"]:
                        drgb = _resolve_png(char_idx, d["sprite"])
                        dalpha = _resolve_png(char_idx, d["alpha"])
                        if drgb:
                            diff_files.append({"rgb": str(drgb), "alpha": str(dalpha) if dalpha else None})
                    if base_rgb and diff_files:
                        whole_body_crop_jobs.append(
                            {
                                "key": f"{pid}|g{gi}",
                                "baseRgb": str(base_rgb),
                                "baseAlpha": str(base_alpha) if base_alpha else None,
                                "diffs": diff_files,
                            }
                        )
            script_target_sprites[pid] = sp_names

    # 2) 单次扫描全部剧本 + 批量探测无 faceRect 整图裁剪框
    hit_counts, script_snippets = extract_script_contexts_for_packs(
        script_target_sprites,
        stories_root=stories_root,
    )
    detected_crops = (
        detect_whole_body_crop_boxes(whole_body_crop_jobs, node_bin=node)
        if not dry_run and whole_body_crop_jobs
        else {}
    )

    prepared_summaries: list[dict[str, Any]] = []

    for bid in requested:
        batch_dir = face_root / bid
        _assert_safe_out_dir(batch_dir, repo_root)
        batch_packs = packs_by_batch[bid]

        sheets_jobs: list[dict[str, Any]] = []
        fp_jobs: list[dict[str, Any]] = []
        prompt_docs: list[tuple[Path, dict[str, Any]]] = []
        page_manifests_to_write: list[tuple[Path, dict[str, Any]]] = []

        plan_packs: list[dict[str, Any]] = []
        manifest_packs: list[dict[str, Any]] = []
        total_groups = 0
        total_native_groups = 0
        total_inherited_groups = 0
        total_pages = 0
        total_native_diffs = 0
        total_inherited_diffs = 0

        for order_idx, rec in enumerate(batch_packs, start=1):
            pid = rec["pack"]
            cname = rec["canonicalName"]
            freq = rec["frequency"]
            layout = portraits.get(pid) or {}
            char_idx = char_idx_cache[pid]
            groups_info = pack_groups_cache[pid]

            pack_plan_groups: list[dict[str, Any]] = []
            pack_manifest_groups: list[dict[str, Any]] = []
            pack_page_keys: list[str] = []
            pack_native_diffs = 0
            pack_inherited_diffs = 0
            pack_pages = 0

            sp_state = states_packs.get(pid) if isinstance(states_packs.get(pid), Mapping) else {}
            pack_state_info = {
                "packRole": rec["packRole"],
                "stateLabel": rec["stateLabel"] or str(sp_state.get("stateLabel") or ""),
                "visualDiff": str(sp_state.get("visualDiff") or ""),
            }

            for g in groups_info:
                gi = g["groupIndex"]
                base_sprite = g["baseSprite"]
                base_id = g["baseId"]
                inherit_from = g["inheritFrom"]
                diffs = g["diffs"]
                all_diff_ids = [d["id"] for d in diffs]

                total_groups += 1
                if inherit_from is not None:
                    total_inherited_groups += 1
                    total_inherited_diffs += len(diffs)
                    pack_inherited_diffs += len(diffs)

                    pack_plan_groups.append(
                        {
                            "groupIndex": gi,
                            "base": base_sprite,
                            "fullGroupDiffCount": len(diffs),
                            "pageCount": 0,
                            "pages": [],
                            "inheritFrom": inherit_from,
                            "status": "inherited",
                        }
                    )
                    pack_manifest_groups.append(
                        {
                            "groupIndex": gi,
                            "inheritFrom": inherit_from,
                            "base": {
                                "id": base_id,
                                "sprite": base_sprite,
                                "role": "base",
                                "labelRequired": False,
                            },
                            "fullGroupDiffCount": len(diffs),
                            "allDiffIds": all_diff_ids,
                            "allDiffs": [
                                {
                                    "id": d["id"],
                                    "sprite": d["sprite"],
                                    "diffIndex": d["diffIndex"],
                                    "alias": d["alias"],
                                    "scriptHitCount": int(hit_counts.get((pid, d["sprite"]), 0)),
                                }
                                for d in diffs
                            ],
                            "pages": [],
                        }
                    )
                    continue

                total_native_groups += 1
                total_native_diffs += len(diffs)
                pack_native_diffs += len(diffs)

                # 确定组级裁剪框信息
                det = detected_crops.get(f"{pid}|g{gi}")
                crop_box: list[int] | None = det["box"] if det else None
                if g["hasFaceRect"]:
                    crop_source = "faceRect"
                    fx0, fy0, fx1, fy1 = [int(round(x)) for x in g["faceRect"]]
                    crop_meta_box = [fx0, fy0, fx1, fy1]
                elif crop_box is not None:
                    crop_source = det["source"] if det else "headFallback"
                    crop_meta_box = crop_box
                else:
                    crop_source = "headFallback"
                    crop_meta_box = [0, 0, 280, 280]

                gstate_raw = states_groups.get(f"{pid}|g{gi}")
                group_state_4d = (
                    {
                        k: gstate_raw.get(k)
                        for k in ("outfit", "prop", "pose", "sceneUsage", "shortLabel")
                        if k in gstate_raw
                    }
                    if isinstance(gstate_raw, Mapping)
                    else None
                )

                num_pages = math.ceil(len(diffs) / diffs_per_sheet)
                prompt_rel = f"prompts/{pid}__g{gi}.prompt.json"
                group_plan_pages: list[dict[str, Any]] = []
                group_manifest_pages: list[dict[str, Any]] = []
                prompt_pages_info: list[dict[str, Any]] = []

                base_spec = _build_sprite_cell_spec(
                    pack_id=pid,
                    group_index=gi,
                    sprite_name=base_sprite,
                    is_base=True,
                    layout=layout,
                    char_idx=char_idx,
                    crop_box=crop_box,
                    label="BASE",
                    border="cyan",
                )
                if base_spec is None and not dry_run:
                    raise FileNotFoundError(f"缺少本地 BASE 贴图：{pid}|g{gi}|{base_sprite}")

                for pi in range(num_pages):
                    page_num = pi + 1
                    chunk = diffs[pi * diffs_per_sheet : (pi + 1) * diffs_per_sheet]
                    page_key = f"{pid}|{gi}|{page_num}"
                    sheet_rel = f"pages/{pid}__g{gi}__p{page_num}.png"
                    pman_rel = f"pages/{pid}__g{gi}__p{page_num}.manifest.json"
                    sheet_abs = batch_dir / sheet_rel

                    cell_count = 1 + len(chunk)
                    cols = min(3, cell_count)
                    rows = math.ceil(cell_count / cols)

                    cells_specs: list[dict[str, Any]] = []
                    if base_spec is not None:
                        cells_specs.append(base_spec)

                    manifest_diffs: list[dict[str, Any]] = []
                    prompt_cells: list[dict[str, Any]] = []
                    page_script_hits = 0

                    for idx_in_page, d in enumerate(chunk, start=1):
                        sp_name = d["sprite"]
                        iid = d["id"]
                        label = f"#{idx_in_page}"
                        shits = int(hit_counts.get((pid, sp_name), 0))
                        page_script_hits += shits

                        diff_spec = _build_sprite_cell_spec(
                            pack_id=pid,
                            group_index=gi,
                            sprite_name=sp_name,
                            is_base=False,
                            layout=layout,
                            char_idx=char_idx,
                            crop_box=crop_box,
                            label=label,
                        )
                        if diff_spec is None and not dry_run:
                            raise FileNotFoundError(f"缺少本地差分贴图：{iid}")
                        if diff_spec is not None:
                            cells_specs.append(diff_spec)
                            if base_spec is not None and not dry_run:
                                fp_jobs.append({"id": iid, "base": base_spec, "diff": diff_spec})

                        manifest_diffs.append(
                            {
                                "id": iid,
                                "sprite": sp_name,
                                "diffIndex": d["diffIndex"],
                                "alias": d["alias"],
                                "scriptHitCount": shits,
                                "cellMode": {
                                    "sprite": sp_name,
                                    "alphaTex": bool(d.get("alpha")),
                                    "alphaVerified": True,
                                    "mode": "wholeBody" if d["isWholeBody"] else "faceRectComposite",
                                    "wholeBody": bool(d["isWholeBody"]),
                                    "composited": True,
                                },
                            }
                        )
                        prompt_cells.append(
                            {
                                "label": label,
                                "id": iid,
                                "sprite": sp_name,
                                "diffIndex": d["diffIndex"],
                                "alias": d["alias"],
                                "scriptHitCount": shits,
                                "scriptSnippets": script_snippets.get((pid, sp_name)) or [],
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

                    expected_ids = [d["id"] for d in chunk]
                    slice_indices = [d["diffIndex"] for d in chunk]
                    pos_str = f"{slice_indices[0]}-{slice_indices[-1]}/{len(diffs)}"

                    page_manifest = {
                        "schemaVersion": 1,
                        "batchId": bid,
                        "pageKey": page_key,
                        "pack": pid,
                        "groupIndex": gi,
                        "page": page_num,
                        "totalPages": num_pages,
                        "image": sheet_rel,
                        "manifest": pman_rel,
                        "prompt": prompt_rel,
                        "refband": None,
                        "crop": {
                            "source": crop_source,
                            "box": crop_meta_box,
                            "minSide": 160,
                        },
                        "cropDecision": {
                            "source": crop_source,
                            "box": crop_meta_box,
                            "blocked": False,
                            "issues": [],
                        },
                        "base": {
                            "id": base_id,
                            "sprite": base_sprite,
                            "role": "base",
                            "labelRequired": False,
                        },
                        "diffs": manifest_diffs,
                        "expectedIds": expected_ids,
                        "fullGroupDiffCount": len(diffs),
                        "spectrum": {
                            "allDiffIds": all_diff_ids,
                            "pageSlice": slice_indices,
                            "position": pos_str,
                            "page": page_num,
                            "totalPages": num_pages,
                        },
                        "scriptContext": {
                            "scriptHitCount": page_script_hits,
                            "promptPath": prompt_rel,
                        },
                        "groupState": {
                            "compareImage": None,
                            "outfit": group_state_4d.get("outfit") if group_state_4d else None,
                            "prop": group_state_4d.get("prop") if group_state_4d else None,
                            "pose": group_state_4d.get("pose") if group_state_4d else None,
                            "sceneUsage": group_state_4d.get("sceneUsage") if group_state_4d else None,
                            "shortLabel": group_state_4d.get("shortLabel") if group_state_4d else None,
                        },
                        "imageIssues": [],
                        "status": "pending",
                    }
                    page_manifests_to_write.append((batch_dir / pman_rel, page_manifest))

                    group_plan_pages.append({"page": page_num, "pageKey": page_key, "status": "pending"})
                    group_manifest_pages.append(
                        {
                            "page": page_num,
                            "pageKey": page_key,
                            "image": sheet_rel,
                            "manifest": pman_rel,
                            "expectedIds": expected_ids,
                        }
                    )
                    prompt_pages_info.append(
                        {
                            "page": page_num,
                            "totalPages": num_pages,
                            "pageKey": page_key,
                            "sheetRelPath": sheet_rel,
                            "manifestRelPath": pman_rel,
                            "resultRelPath": f"results/{pid}__g{gi}__p{page_num}.json",
                            "cols": cols,
                            "rows": rows,
                            "cellSize": cell_size,
                            "diffCount": len(chunk),
                            "expectedIds": expected_ids,
                            "cells": prompt_cells,
                        }
                    )
                    pack_page_keys.append(page_key)
                    pack_pages += 1
                    total_pages += 1

                prompt_payload = {
                    "schemaVersion": 2,
                    "mode": "expand",
                    "batchId": bid,
                    "pack": pid,
                    "canonicalName": cname,
                    "frequency": freq,
                    "groupIndex": gi,
                    "packStateInfo": pack_state_info,
                    "groupState4D": group_state_4d,
                    "crop": {"source": crop_source, "box": crop_meta_box},
                    "baseSprite": base_sprite,
                    "baseScriptHitCount": int(hit_counts.get((pid, base_sprite), 0)),
                    "baseScriptSnippets": script_snippets.get((pid, base_sprite)) or [],
                    "nativeSpriteCount": len(diffs),
                    "expectedIds": all_diff_ids,
                    "pages": prompt_pages_info,
                }
                prompt_docs.append((batch_dir / prompt_rel, prompt_payload))

                pack_plan_groups.append(
                    {
                        "groupIndex": gi,
                        "base": base_sprite,
                        "fullGroupDiffCount": len(diffs),
                        "pageCount": num_pages,
                        "pages": group_plan_pages,
                        "inheritFrom": None,
                        "status": "pending",
                    }
                )
                pack_manifest_groups.append(
                    {
                        "groupIndex": gi,
                        "inheritFrom": None,
                        "base": {
                            "id": base_id,
                            "sprite": base_sprite,
                            "role": "base",
                            "labelRequired": False,
                        },
                        "fullGroupDiffCount": len(diffs),
                        "allDiffIds": all_diff_ids,
                        "allDiffs": [
                            {
                                "id": d["id"],
                                "sprite": d["sprite"],
                                "diffIndex": d["diffIndex"],
                                "alias": d["alias"],
                                "scriptHitCount": int(hit_counts.get((pid, d["sprite"]), 0)),
                            }
                            for d in diffs
                        ],
                        "pages": group_manifest_pages,
                    }
                )

            plan_packs.append(
                {
                    "order": order_idx,
                    "rank": rec["rank"],
                    "pack": pid,
                    "name": cname,
                    "canonicalName": cname,
                    "frequency": freq,
                    "packRole": rec["packRole"],
                    "entityId": rec["entityId"],
                    "status": "pending",
                    "packRoleNote": "增量扩包按包派单：整包结果可独立校验与续跑",
                    "fullGroupDiffCount": pack_native_diffs + pack_inherited_diffs,
                    "nativeSprites": pack_native_diffs,
                    "inheritedSkipped": pack_inherited_diffs,
                    "pageCount": pack_pages,
                    "pageKeys": pack_page_keys,
                    "groups": pack_plan_groups,
                }
            )
            manifest_packs.append(
                {
                    "pack": pid,
                    "displayName": cname,
                    "entityId": rec["entityId"],
                    "frequency": freq,
                    "packRole": rec["packRole"],
                    "order": order_idx,
                    "sourceGroupCount": len(groups_info),
                    "skippedGroups": [],
                    "groups": pack_manifest_groups,
                }
            )

        fp_summary = {
            "totalFingerprinted": 0,
            "nearZeroCount": 0,
            "mouthOnlyCount": 0,
            "blushIncreaseCount": 0,
            "strongEyeChangeCount": 0,
        }

        if not dry_run:
            (batch_dir / "pages").mkdir(parents=True, exist_ok=True)
            (batch_dir / "prompts").mkdir(parents=True, exist_ok=True)
            (batch_dir / "results").mkdir(parents=True, exist_ok=True)

            # 1) 批量计算三分区像素物理指纹并挂载到 prompt JSON
            fp_map = compute_pixel_fingerprints(fp_jobs, node_bin=node)
            for _p_path, p_doc in prompt_docs:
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

            # 2) 分批合成紧裁去背接触表（每批 <= 12 张，控内存峰值）
            for i in range(0, len(sheets_jobs), 12):
                chunk_jobs = sheets_jobs[i : i + 12]
                proc = subprocess.run(
                    [node, str(FACE_CROP_TOOL)],
                    input=json.dumps({"mode": "compose_faces", "sheets": chunk_jobs}, ensure_ascii=False),
                    text=True,
                    capture_output=True,
                    check=False,
                )
                if proc.returncode != 0:
                    raise RuntimeError(
                        f"_face_crop_tools.mjs compose_faces 失败（rc={proc.returncode}）：{proc.stderr.strip()}"
                    )

            for p_path, p_doc in prompt_docs:
                _write_json(p_path, p_doc)
            for m_path, m_doc in page_manifests_to_write:
                _write_json(m_path, m_doc)

        batch_totals = {
            "packs": len(plan_packs),
            "groups": total_groups,
            "generatedGroups": total_native_groups,
            "inheritedGroups": total_inherited_groups,
            "pages": total_pages,
            "nativeDiffCount": total_native_diffs,
            "inheritedDiffCount": total_inherited_diffs,
            "fullGroupDiffCount": total_native_diffs + total_inherited_diffs,
            "expectedTotal": total_native_diffs + total_inherited_diffs,
            "diffsPerSheet": diffs_per_sheet,
            "cellSize": cell_size,
            "fingerprintSummary": fp_summary,
        }
        plan_doc = {
            "schemaVersion": 1,
            "batchId": bid,
            "mode": "expand",
            "generatedAt": generated_at,
            "status": "pending",
            "spec": "docs/specs/portrait_face_tagging_spec.md",
            "selection": {
                "orderedBy": "character_catalog.frequency desc, packId asc",
                "targetPacks": batch_size,
                "selectedPacks": len(plan_packs),
                "rankRange": [batch_packs[0]["rank"], batch_packs[-1]["rank"]] if batch_packs else [],
            },
            "totals": batch_totals,
            "packs": plan_packs,
        }
        batch_manifest_doc = {
            "schemaVersion": 1,
            "batchId": bid,
            "mode": "expand",
            "generatedAt": generated_at,
            "generator": "scripts/python/tagging/prepare_face_expand_batch.py",
            "spec": "docs/specs/portrait_face_tagging_spec.md",
            "status": "pending",
            "selection": plan_doc["selection"],
            "totals": batch_totals,
            "packs": manifest_packs,
        }

        if not dry_run:
            _write_json(batch_dir / "plan.json", plan_doc)
            _write_json(batch_dir / "batch_manifest.json", batch_manifest_doc)

        prepared_summaries.append(
            {
                "batchId": bid,
                "batchDir": str(batch_dir.resolve()),
                "totals": batch_totals,
            }
        )

    return {
        "queueManifest": queue_manifest,
        "preparedBatches": prepared_summaries,
    }


def find_next_pending_expand_packs(batch_dir: Path, *, limit: int = 5) -> dict[str, Any]:
    """扫描扩包目录 results/，按 validate_face_pages 规则校验并返回精确续跑进度与接下来 limit 个待标包。"""
    plan_path = batch_dir / "plan.json"
    if not plan_path.is_file():
        raise FileNotFoundError(f"找不到批次计划文件：{plan_path}")
    plan = _read_json(plan_path)
    manifests = discover_page_manifests(batch_dir)
    manifest_by_key = {str(m.get("pageKey")): m for _p, m in manifests}
    results_dir = batch_dir / "results"

    completed_packs = 0
    invalid_packs = 0
    completed_sprites = 0
    total_sprites = 0
    pending_list: list[dict[str, Any]] = []

    packs = plan.get("packs") or []
    for pack_entry in packs:
        pack_id = str(pack_entry.get("pack") or "")
        native_cnt = int(pack_entry.get("nativeSprites") or 0)
        if native_cnt == 0:
            native_cnt = sum(
                int(g.get("fullGroupDiffCount") or 0)
                for g in (pack_entry.get("groups") or [])
                if g.get("inheritFrom") is None
            )
        total_sprites += native_cnt

        reasons: list[str] = []
        has_any_result = False
        pending_groups: list[dict[str, Any]] = []

        for g in pack_entry.get("groups") or []:
            if g.get("inheritFrom") is not None:
                continue
            gi = int(g.get("groupIndex", 0))
            group_pages_out: list[dict[str, Any]] = []
            for pinfo in g.get("pages") or []:
                pkey = str(pinfo.get("pageKey") or "")
                pman = manifest_by_key.get(pkey)
                if pman is None:
                    reasons.append(f"g{gi}p{pinfo.get('page')}: 缺少 page manifest")
                    continue
                rname = result_file_name(pman)
                rpath = results_dir / rname
                if rpath.is_file():
                    has_any_result = True
                errs, _cnt = _check_result(pman, result_path=rpath)
                if errs:
                    reasons.append(f"g{gi}p{pman['page']}: {errs[0]}")
                group_pages_out.append(
                    {
                        "page": int(pman["page"]),
                        "pageKey": pkey,
                        "sheetPath": str((batch_dir / str(pman["image"])).resolve()),
                        "manifestPath": str((batch_dir / str(pman["manifest"])).resolve()),
                        "resultPath": str(rpath.resolve()),
                        "status": "pass" if not errs else ("invalid" if rpath.is_file() else "pending"),
                    }
                )
            prompt_path = batch_dir / "prompts" / f"{pack_id}__g{gi}.prompt.json"
            pending_groups.append(
                {
                    "groupIndex": gi,
                    "nativeSprites": int(g.get("fullGroupDiffCount") or 0),
                    "promptPath": str(prompt_path.resolve()),
                    "pages": group_pages_out,
                }
            )

        if not reasons:
            completed_packs += 1
            completed_sprites += native_cnt
            continue

        status = "invalid" if has_any_result else "pending"
        if status == "invalid":
            invalid_packs += 1

        pending_list.append(
            {
                "order": int(pack_entry.get("order") or 0),
                "rank": int(pack_entry.get("rank") or 0),
                "pack": pack_id,
                "canonicalName": str(pack_entry.get("canonicalName") or pack_entry.get("name") or pack_id),
                "frequency": int(pack_entry.get("frequency") or 0),
                "nativeSprites": native_cnt,
                "pageCount": int(pack_entry.get("pageCount") or 0),
                "status": status,
                "reason": "; ".join(reasons[:4]),
                "groups": pending_groups,
            }
        )

    total_packs = len(packs)
    return {
        "batchId": str(plan.get("batchId") or batch_dir.name),
        "batchDir": str(batch_dir.resolve()),
        "totalPacks": total_packs,
        "completedPacks": completed_packs,
        "remainingPacks": total_packs - completed_packs,
        "invalidPacks": invalid_packs,
        "totalNativeSprites": total_sprites,
        "completedSprites": completed_sprites,
        "remainingSprites": total_sprites - completed_sprites,
        "nextPending": pending_list[: max(0, limit)],
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="增量扩包独立具名立绘微表情统一备料器与断点续跑查询助手")
    parser.add_argument("--batches", help="逗号分隔的待备料子批名，如 b4_s1,b4_s2,b5_s1,b5_s2")
    parser.add_argument("--queue-only", action="store_true", help="仅刷新 expand_queue_manifest.json，不合成接触表")
    parser.add_argument("--batch-size", type=int, default=60)
    parser.add_argument("--start-wave", type=int, default=4)
    parser.add_argument("--diffs-per-sheet", type=int, default=8)
    parser.add_argument("--cell-size", type=int, default=280)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--next-pending", type=Path, help="断点续跑查询模式：传入批次目录路径")
    parser.add_argument("--limit", type=int, default=5, help="配合 --next-pending 返回的待标包上限")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出完整结果")
    args = parser.parse_args(argv)

    if args.next_pending is not None:
        progress = find_next_pending_expand_packs(args.next_pending, limit=args.limit)
        if args.json:
            print(json.dumps(progress, ensure_ascii=False, indent=2))
        else:
            print(
                f"[expand-progress] {progress['batchId']} "
                f"completed={progress['completedPacks']}/{progress['totalPacks']} packs "
                f"({progress['completedSprites']}/{progress['totalNativeSprites']} native sprites) "
                f"remaining={progress['remainingPacks']} invalid={progress['invalidPacks']}"
            )
            for item in progress["nextPending"]:
                print(
                    f"  - [{item['status'].upper()}] #{item['order']:02d} {item['pack']} "
                    f"({item['canonicalName']}, freq={item['frequency']}, native={item['nativeSprites']}, pages={item['pageCount']})"
                )
                if item["status"] == "invalid":
                    print(f"      reason: {item['reason']}")
                for g in item["groups"]:
                    print(f"      g{g['groupIndex']} prompt: {g['promptPath']}")
                    for p in g["pages"]:
                        print(f"        p{p['page']} [{p['status']}] sheet: {p['sheetPath']} -> result: {p['resultPath']}")
        return 0

    batch_list = [] if args.queue_only else [b.strip() for b in (args.batches or "").split(",") if b.strip()]
    if not args.queue_only and not batch_list:
        parser.error("必须提供 --batches、--queue-only 或 --next-pending")

    res = prepare_expand_batches(
        batch_ids=batch_list,
        batch_size=args.batch_size,
        start_wave=args.start_wave,
        diffs_per_sheet=args.diffs_per_sheet,
        cell_size=args.cell_size,
        dry_run=args.dry_run,
    )
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        qm = res["queueManifest"]
        print(
            f"[prepare-face-expand] remaining={qm['totalRemainingPacks']} packs "
            f"({qm['totalRemainingNativeDiffs']} native + {qm['totalRemainingInheritedDiffs']} inherited diffs) "
            f"excluded={qm['excludedCounts']}"
        )
        for pb in res["preparedBatches"]:
            t = pb["totals"]
            print(
                f"  - {pb['batchId']}: packs={t['packs']} groups={t['groups']} "
                f"(native={t['generatedGroups']}, inherited={t['inheritedGroups']}) "
                f"diffs={t['nativeDiffCount']} native + {t['inheritedDiffCount']} inherited "
                f"pages={t['pages']} fp={t['fingerprintSummary']['totalFingerprinted']}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
