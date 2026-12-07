#!/usr/bin/env python3
"""正式表情语义表构建器：汇总已锁库表情批次 + 4D groupState + 人工覆盖 → data/generated/face_emotions.json (schemaVersion 3)。

严格对齐 src/core/data/catalogs.ts 中的 FaceEmotionsFileSchema（全部 .strict() 校验）：
- 确定性输出（按 packId / groupIndex / item.id / missing.id 排序，不含易变时间戳）；
- 严禁写入任何官方台词正文；
- 合并优先级：data/overrides/face_emotions.override.json (人工 verified) > 批次 merged/*.json；
- 4D groupState 取自 data/overrides/character_states.json["groups"]（outfit/prop/pose/sceneUsage/shortLabel 必填非空）。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
from typing import Any, Mapping

CORE_EMOTIONS: frozenset[str] = frozenset(
    {
        "微笑",
        "开心",
        "害羞",
        "平静",
        "沉思",
        "疑惑",
        "严肃",
        "生气",
        "惊讶",
        "担忧",
        "无奈",
        "悲伤",
        "痛苦",
    }
)
EYE_STATES: frozenset[str] = frozenset({"open", "closed", "narrowed", "wide", "occluded"})
MOUTH_STATES: frozenset[str] = frozenset({"closed", "talking", "smile", "frown", "open_wide", "occluded"})
# 精简 5 分类：normal | injured | armed_or_prop | silhouette | special_form；
# battle_damaged | severe_injury | dying 仅作历史兼容别名保留（对齐主线 fad2f51）。
BODY_CONDITIONS: frozenset[str] = frozenset(
    {
        "normal",
        "injured",
        "armed_or_prop",
        "silhouette",
        "special_form",
        "battle_damaged",
        "severe_injury",
        "dying",
    }
)
EVIDENCE_SOURCES: frozenset[str] = frozenset(
    {
        "visual",
        "script",
        "alias",
        "ref",
        "visual+script",
        "visual+alias",
        "visual+ref",
        "visual+ref+script",
        "visual+script+alias",
        "visual+ref+script+alias",
        "human",
    }
)
FOUR_D_FIELDS: tuple[str, ...] = ("outfit", "prop", "pose", "sceneUsage", "shortLabel")
DEFAULT_FACE_BATCHES: tuple[str, ...] = ("b1_verify_3packs", "b2_top30", "b3_s1", "b3_s2")
_EXPAND_BATCH_RE = re.compile(r"^b(\d+)_s(\d+)$")
_PACK_ROLE_USAGE: dict[str, str] = {
    "operator": "干员标准作战或常规对话场合",
    "story_default": "主线或活动常规剧情对话场合",
    "outfit_or_state": "特定装束或限定情境剧情场合",
    "alter": "异格或升变形态专属剧情场合",
    "battle_damaged": "战损或激战后紧迫剧情场合",
    "young_or_past": "回忆或幼年过往剧情场合",
    "early_npc": "早期剧情或特定章节登场场合",
}


def discover_face_batches(tagging_root: Path) -> tuple[str, ...]:
    """按固定基线 + 扩包顺序自动发现所有已完成（merged/*.json 非空）的表情批次。"""
    ordered: list[str] = list(DEFAULT_FACE_BATCHES)
    seen = set(ordered)
    extras: list[tuple[int, int, str]] = []
    if tagging_root.is_dir():
        for child in tagging_root.iterdir():
            if not child.is_dir() or child.name in seen:
                continue
            if child.name.startswith(("wash_", "_")):
                continue
            mdir = child / "merged"
            if not mdir.is_dir() or not any(mdir.glob("*.json")):
                continue
            m = _EXPAND_BATCH_RE.match(child.name)
            if m:
                extras.append((int(m.group(1)), int(m.group(2)), child.name))
            elif child.name.startswith("b") and len(child.name) >= 2 and child.name[1].isdigit():
                extras.append((999, 999, child.name))
    extras.sort()
    ordered.extend(name for _, _, name in extras)
    return tuple(ordered)


def _fallback_group_state(
    pack_id: str,
    group_index: int,
    *,
    states_packs: Mapping[str, Any],
    chars: Mapping[str, Any],
) -> dict[str, str]:
    """当新扩包尚未写入 character_states.json['groups'] 时，基于包级元数据派生确定性 4D state。"""
    sp = states_packs.get(pack_id) if isinstance(states_packs.get(pack_id), Mapping) else {}
    ce = chars.get(pack_id) if isinstance(chars.get(pack_id), Mapping) else {}
    if not sp and not ce:
        return {}
    state_label = str(sp.get("stateLabel") or ce.get("stateLabel") or "").strip()
    pack_role = str(sp.get("packRole") or ce.get("packRole") or "").strip()
    if not state_label and not pack_role:
        return {}
    short_label = state_label or "常规"
    if group_index > 0:
        short_label = f"{short_label}(形态{group_index})"
    outfit = state_label or "常规服饰"
    scene_usage = _PACK_ROLE_USAGE.get(pack_role, "剧情常规对话场合")
    return {
        "outfit": outfit,
        "prop": "无",
        "pose": "正面立绘",
        "sceneUsage": scene_usage,
        "shortLabel": short_label,
    }


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _clean_item(raw: Mapping[str, Any], override: Mapping[str, Any] | None = None) -> dict[str, Any]:
    merged: dict[str, Any] = dict(raw)
    if isinstance(override, Mapping):
        merged.update(override)

    item_id = str(merged.get("id") or "").strip()
    face_occluded = bool(merged.get("faceOccluded", False))
    core_emotion = None if face_occluded else merged.get("coreEmotion")
    if isinstance(core_emotion, str):
        core_emotion = core_emotion.strip()

    nuance_tags = [str(t).strip() for t in (merged.get("nuanceTags") or []) if str(t).strip()][:4]
    usage_contexts = [str(u).strip() for u in (merged.get("usageContexts") or []) if str(u).strip()][:2]
    eyes = str(merged.get("eyes") or "").strip()
    mouth = str(merged.get("mouth") or "").strip()
    evidence = str(merged.get("evidenceSource") or "").strip()
    confidence = round(float(merged.get("confidence", 0.0)), 4)
    visual_cue = str(merged.get("visualCue") or "").strip()

    out: dict[str, Any] = {
        "id": item_id,
        "coreEmotion": core_emotion,
        "faceOccluded": face_occluded,
        "nuanceTags": nuance_tags,
        "eyes": eyes,
        "mouth": mouth,
        "usageContexts": usage_contexts,
        "evidenceSource": evidence,
        "confidence": confidence,
        "visualCue": visual_cue,
    }
    rev = merged.get("reviewStatus")
    if rev in ("auto", "verified"):
        out["reviewStatus"] = rev
    inh = merged.get("inheritedFromGroup")
    if isinstance(inh, int) and not isinstance(inh, bool) and inh >= 0:
        out["inheritedFromGroup"] = inh
    body_cond = merged.get("bodyCondition")
    if isinstance(body_cond, str):
        body_cond = body_cond.strip()
        if body_cond and body_cond != "normal":
            out["bodyCondition"] = body_cond
    body_note = merged.get("bodyNote")
    if isinstance(body_note, str):
        body_note = body_note.strip()
        if body_note:
            out["bodyNote"] = body_note
    return out


def _clean_group_state(raw_state: Mapping[str, Any] | None) -> dict[str, str]:
    if not isinstance(raw_state, Mapping):
        return {}
    return {field: str(raw_state.get(field) or "").strip() for field in FOUR_D_FIELDS}


def validate_face_emotions_doc(doc: Mapping[str, Any]) -> list[str]:
    """逐字段执行与 src/core/data/catalogs.ts FaceEmotionsFileSchema (v3) 等价的严格校验。"""
    errors: list[str] = []
    allowed_root = {"schemaVersion", "sourceVersion", "faces", "missing"}
    extra_root = set(doc.keys()) - allowed_root
    if extra_root:
        errors.append(f"root 存在多余字段: {sorted(extra_root)}")
    if doc.get("schemaVersion") != 3:
        errors.append(f"schemaVersion 必须为 3，当前={doc.get('schemaVersion')}")

    sv = doc.get("sourceVersion")
    if not isinstance(sv, Mapping):
        errors.append("缺少 sourceVersion 对象")
    else:
        if not isinstance(sv.get("portraitLayoutsSchema"), int) or sv["portraitLayoutsSchema"] <= 0:
            errors.append("sourceVersion.portraitLayoutsSchema 必须为正整数")
        if not isinstance(sv.get("hubsSha256"), str) or not sv["hubsSha256"]:
            errors.append("sourceVersion.hubsSha256 必须为非空字符串")
        extra_sv = set(sv.keys()) - {"portraitLayoutsSchema", "hubsSha256", "prts"}
        if extra_sv:
            errors.append(f"sourceVersion 存在多余字段: {sorted(extra_sv)}")
        if "prts" in sv:
            prts = sv["prts"]
            if not isinstance(prts, Mapping):
                errors.append("sourceVersion.prts 必须为对象")
            else:
                extra_p = set(prts.keys()) - {"latestId", "clientVersion", "resVersion"}
                if extra_p:
                    errors.append(f"sourceVersion.prts 多余字段: {sorted(extra_p)}")
                if not isinstance(prts.get("latestId"), int) or prts["latestId"] < 0:
                    errors.append("sourceVersion.prts.latestId 必须为非负整数")
                if not isinstance(prts.get("resVersion"), str) or not prts["resVersion"]:
                    errors.append("sourceVersion.prts.resVersion 必须为非空字符串")

    faces = doc.get("faces")
    if not isinstance(faces, Mapping):
        errors.append("faces 必须为字典")
        return errors

    for pack_id, pack_obj in faces.items():
        if not isinstance(pack_obj, Mapping) or set(pack_obj.keys()) != {"groups"}:
            errors.append(f"{pack_id}: pack 对象必须仅包含 groups 字段")
            continue
        groups = pack_obj.get("groups")
        if not isinstance(groups, list) or not groups:
            errors.append(f"{pack_id}: groups 必须为非空数组")
            continue
        for g in groups:
            if not isinstance(g, Mapping) or set(g.keys()) != {"groupIndex", "items", "state"}:
                errors.append(f"{pack_id}: group 必须仅包含 groupIndex/items/state")
                continue
            gi = g.get("groupIndex")
            if not isinstance(gi, int) or isinstance(gi, bool) or gi < 0:
                errors.append(f"{pack_id}: 非法 groupIndex={gi}")
            st = g.get("state")
            if not isinstance(st, Mapping) or set(st.keys()) != set(FOUR_D_FIELDS):
                errors.append(f"{pack_id}|g{gi}: state 必须严格包含 {FOUR_D_FIELDS}")
            else:
                for f in FOUR_D_FIELDS:
                    if not isinstance(st.get(f), str) or not st[f].strip():
                        errors.append(f"{pack_id}|g{gi}: state.{f} 不能为空")
            items = g.get("items")
            if not isinstance(items, list):
                errors.append(f"{pack_id}|g{gi}: items 必须为数组")
                continue
            for it in items:
                if not isinstance(it, Mapping):
                    errors.append(f"{pack_id}|g{gi}: item 非对象")
                    continue
                extra_it = set(it.keys()) - {
                    "id",
                    "coreEmotion",
                    "faceOccluded",
                    "nuanceTags",
                    "eyes",
                    "mouth",
                    "usageContexts",
                    "evidenceSource",
                    "confidence",
                    "visualCue",
                    "reviewStatus",
                    "inheritedFromGroup",
                    "bodyCondition",
                    "bodyNote",
                }
                if extra_it:
                    errors.append(f"{it.get('id')}: 存在多余字段 {sorted(extra_it)}")
                iid = it.get("id")
                if not isinstance(iid, str) or not iid:
                    errors.append(f"{pack_id}|g{gi}: 缺少 id")
                occ = it.get("faceOccluded")
                ce = it.get("coreEmotion")
                if not isinstance(occ, bool):
                    errors.append(f"{iid}: faceOccluded 必须为布尔值")
                elif occ and ce is not None:
                    errors.append(f"{iid}: faceOccluded=true 时 coreEmotion 必须为 null")
                elif not occ and ce not in CORE_EMOTIONS:
                    errors.append(f"{iid}: 非法 coreEmotion={ce}")
                nt = it.get("nuanceTags")
                if not isinstance(nt, list) or not (2 <= len(nt) <= 4) or any(not isinstance(x, str) or not x for x in nt):
                    errors.append(f"{iid}: nuanceTags 需 2..4 个非空字符串")
                if it.get("eyes") not in EYE_STATES:
                    errors.append(f"{iid}: 非法 eyes={it.get('eyes')}")
                if it.get("mouth") not in MOUTH_STATES:
                    errors.append(f"{iid}: 非法 mouth={it.get('mouth')}")
                uc = it.get("usageContexts")
                if not isinstance(uc, list) or not (1 <= len(uc) <= 2) or any(not isinstance(x, str) or not x for x in uc):
                    errors.append(f"{iid}: usageContexts 需 1..2 个非空字符串")
                if it.get("evidenceSource") not in EVIDENCE_SOURCES:
                    errors.append(f"{iid}: 非法 evidenceSource={it.get('evidenceSource')}")
                conf = it.get("confidence")
                if not isinstance(conf, (int, float)) or isinstance(conf, bool) or not (0.7 <= float(conf) <= 1.0):
                    errors.append(f"{iid}: confidence 必须在 [0.7, 1.0]，当前={conf}")
                if not isinstance(it.get("visualCue"), str) or not it["visualCue"].strip():
                    errors.append(f"{iid}: visualCue 不能为空")
                if "reviewStatus" in it and it["reviewStatus"] not in ("auto", "verified"):
                    errors.append(f"{iid}: 非法 reviewStatus={it['reviewStatus']}")
                if "inheritedFromGroup" in it:
                    inh = it["inheritedFromGroup"]
                    if not isinstance(inh, int) or isinstance(inh, bool) or inh < 0:
                        errors.append(f"{iid}: 非法 inheritedFromGroup={inh}")
                if "bodyCondition" in it and it["bodyCondition"] not in BODY_CONDITIONS:
                    errors.append(f"{iid}: 非法 bodyCondition={it['bodyCondition']}")
                if "bodyNote" in it:
                    bn = it["bodyNote"]
                    if not isinstance(bn, str) or not bn.strip():
                        errors.append(f"{iid}: bodyNote 必须为非空字符串")

    missing = doc.get("missing")
    if not isinstance(missing, list):
        errors.append("missing 必须为数组")
    else:
        for m in missing:
            if not isinstance(m, Mapping) or set(m.keys()) != {"id", "reason"}:
                errors.append(f"missing 条目字段非法: {m}")
            elif not m.get("id") or not m.get("reason"):
                errors.append(f"missing 条目 id/reason 不能为空: {m}")

    return errors


def build_face_emotions_document(
    *,
    repo_root: Path,
    batches: tuple[str, ...] | None = None,
    tagging_root: Path | None = None,
) -> tuple[dict[str, Any], dict[str, int]]:
    layouts_doc = _load_json(repo_root / "data" / "generated" / "portrait_layouts.json")
    char_cat_path = repo_root / "data" / "generated" / "character_catalog.json"
    char_cat = _load_json(char_cat_path) if char_cat_path.is_file() else {"characters": {}, "sourceVersion": {}}
    states_path = repo_root / "data" / "overrides" / "character_states.json"
    states_doc = _load_json(states_path) if states_path.is_file() else {"groups": {}, "packs": {}}
    face_ov_path = repo_root / "data" / "overrides" / "face_emotions.override.json"
    face_ov_items: dict[str, Any] = (
        (_load_json(face_ov_path) or {}).get("items", {}) if face_ov_path.is_file() else {}
    )

    t_root = tagging_root if tagging_root is not None else (repo_root / "reference" / "tagging_tasks" / "portrait_face")
    # 机器视觉全身异态补充基线（优先级：原始批次 < 机器基线补充(reviewStatus=auto) < 人类 face_emotions.override.json）
    body_supp_path = t_root / "_body_state_machine_supplement.json"
    body_supp_items: dict[str, Any] = (
        (_load_json(body_supp_path) or {}).get("items", {}) if body_supp_path.is_file() else {}
    )
    resolved_batches = batches if batches is not None else discover_face_batches(t_root)
    group_states: dict[str, Any] = states_doc.get("groups") or {}
    states_packs: dict[str, Any] = states_doc.get("packs") or {}
    chars_map: dict[str, Any] = char_cat.get("characters") or {}

    # 按批次顺序汇总全部 merged/*.json（同 pack+group 后续批次覆盖前序，保持确定性）
    packs_map: dict[str, dict[int, list[dict[str, Any]]]] = {}
    merged_states: dict[tuple[str, int], Mapping[str, Any]] = {}
    for bname in resolved_batches:
        mdir = t_root / bname / "merged"
        if not mdir.is_dir():
            continue
        for fp in sorted(mdir.glob("*.json"), key=lambda p: p.name):
            raw_doc = _load_json(fp)
            pack_id = str(raw_doc.get("pack") or "").strip()
            gi = int(raw_doc.get("groupIndex", 0))
            if not pack_id:
                continue
            cleaned_items = []
            for it in (raw_doc.get("items") or []):
                iid = str(it.get("id") or "")
                base_it = dict(it)
                supp = body_supp_items.get(iid)
                if isinstance(supp, Mapping):
                    if isinstance(supp.get("bodyCondition"), str) and supp["bodyCondition"].strip() not in ("", "normal"):
                        base_it["bodyCondition"] = supp["bodyCondition"].strip()
                    if isinstance(supp.get("bodyNote"), str) and supp["bodyNote"].strip():
                        base_it["bodyNote"] = supp["bodyNote"].strip()
                    if base_it.get("reviewStatus") != "verified":
                        base_it["reviewStatus"] = "auto"
                cleaned_items.append(_clean_item(base_it, face_ov_items.get(iid)))
            cleaned_items.sort(key=lambda x: x["id"])
            packs_map.setdefault(pack_id, {})[gi] = cleaned_items
            if isinstance(raw_doc.get("state"), Mapping):
                merged_states[(pack_id, gi)] = raw_doc["state"]

    # 合并人工通过审查台在 face_emotions.override.json 中新补录的完整条目
    # 支持：(1) 已有包内漏标的整身 BASE / 差分精灵；(2) 原本未入表的通用 NPC 多差分包（须存在于 portrait_layouts.json）
    portraits_all = layouts_doc.get("portraits") or {}
    for ov_id in sorted(face_ov_items.keys()):
        ov_obj = face_ov_items.get(ov_id)
        if not isinstance(ov_obj, Mapping) or ov_id.count("|") != 2:
            continue
        ov_pack, ov_gi_s, _ = ov_id.split("|", 2)
        if not ov_gi_s.isdigit():
            continue
        ov_gi = int(ov_gi_s)
        if ov_pack not in portraits_all:
            continue
        existing_groups = packs_map.setdefault(ov_pack, {})
        group_items = existing_groups.setdefault(ov_gi, [])
        if any(it["id"] == ov_id for it in group_items):
            continue
        # 严格按完整条目清洗，随后交由 validate_face_emotions_doc 全字段严格校验（残缺条目将被拦截，绝不改崩终表）
        new_item = _clean_item({"id": ov_id}, ov_obj)
        group_items.append(new_item)
        group_items.sort(key=lambda x: x["id"])

    faces: dict[str, dict[str, Any]] = {}
    total_groups = 0
    total_items = 0
    overridden_items = 0
    for pack_id in sorted(packs_map.keys()):
        groups_list: list[dict[str, Any]] = []
        for gi in sorted(packs_map[pack_id].keys()):
            gkey = f"{pack_id}|g{gi}"
            st = _clean_group_state(group_states.get(gkey))
            if not st and (pack_id, gi) in merged_states:
                st = _clean_group_state(merged_states[(pack_id, gi)])
            if not st:
                st = _fallback_group_state(
                    pack_id, gi, states_packs=states_packs, chars=chars_map
                )
            items = packs_map[pack_id][gi]
            for it in items:
                if it["id"] in face_ov_items:
                    overridden_items += 1
            groups_list.append({"groupIndex": gi, "items": items, "state": st})
            total_groups += 1
            total_items += len(items)
        faces[pack_id] = {"groups": groups_list}

    # 构建 missing 清单（portrait_layouts 中尚未进入 faces 的包）
    portraits = layouts_doc.get("portraits") or {}
    chars = char_cat.get("characters") or {}
    missing: list[dict[str, str]] = []
    for pid in sorted(portraits.keys()):
        if pid in faces:
            continue
        ce = chars.get(pid) or {}
        pl = portraits[pid] or {}
        sprites = pl.get("sprites") or []
        if ce.get("nonCharacter"):
            reason = "non_character"
        elif pl.get("availability") == "online-only" or (
            sprites and all(s.get("availability") == "online-only" for s in sprites)
        ):
            reason = "online_only_not_downloaded"
        elif len(sprites) <= 1:
            reason = "single_sprite_no_face_diff"
        else:
            reason = "pending_long_tail_batch"
        missing.append({"id": pid, "reason": reason})

    # 组装严格 sourceVersion
    pl_sv = layouts_doc.get("sourceVersion") or {}
    source_version: dict[str, Any] = {
        "portraitLayoutsSchema": int(layouts_doc.get("schemaVersion") or 2),
        "hubsSha256": str(pl_sv.get("hubsSha256") or ""),
    }
    prts_raw = (char_cat.get("sourceVersion") or {}).get("prts") or pl_sv.get("online")
    if isinstance(prts_raw, Mapping) and prts_raw.get("resVersion") is not None and prts_raw.get("latestId") is not None:
        prts_obj: dict[str, Any] = {
            "latestId": int(prts_raw["latestId"]),
            "resVersion": str(prts_raw["resVersion"]),
        }
        if isinstance(prts_raw.get("clientVersion"), str) and prts_raw["clientVersion"]:
            prts_obj["clientVersion"] = prts_raw["clientVersion"]
        source_version["prts"] = prts_obj

    doc: dict[str, Any] = {
        "schemaVersion": 3,
        "sourceVersion": source_version,
        "faces": faces,
        "missing": missing,
    }
    errors = validate_face_emotions_doc(doc)
    if errors:
        raise ValueError(
            f"face_emotions.json v3 严格校验失败（共 {len(errors)} 处）：\n"
            + "\n".join(errors[:25])
        )
    return doc, {
        "packs": len(faces),
        "groups": total_groups,
        "items": total_items,
        "missing": len(missing),
        "overriddenItems": overridden_items,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建正式表情语义表 data/generated/face_emotions.json (schemaVersion 3)")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--batches", nargs="+", default=None, help="显式指定批次名；省略时自动发现已完成批次（b1–b3 + b4_s* 等）")
    parser.add_argument("--out", default="data/generated/face_emotions.json")
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    batches_arg = tuple(args.batches) if args.batches else None
    doc, stats = build_face_emotions_document(repo_root=repo_root, batches=batches_arg)
    out_path = Path(args.out)
    if not out_path.is_absolute():
        out_path = repo_root / out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    out_path.write_text(text, encoding="utf-8")
    print(
        f"[build-face-emotions] schemaVersion=3 packs={stats['packs']} groups={stats['groups']} "
        f"items={stats['items']} missing={stats['missing']} overridden={stats['overriddenItems']} "
        f"bytes={len(text.encode('utf-8'))} -> {out_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
