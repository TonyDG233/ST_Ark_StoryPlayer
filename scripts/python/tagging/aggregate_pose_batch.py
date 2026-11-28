"""MVP-3 角色多形态与 4D groupState 聚合器与校验器（写入 data/overrides/character_states.json）。

硬规则（Step A 防呆版）：
1. 严格遵循 DATA_SCHEMAS.md §13.4 4D 顺序：outfit → prop → pose → sceneUsage → shortLabel，全部 5 字段非空；
2. 永不覆盖 data/overrides/character_states.json 中已由人工标记 reviewStatus="verified" 的条目；
3. 视觉同图去重（visualDuplicateOf）：
   - 自动读取 visual_duplicates.json 与人工/视觉并排复核结果（compare_results/*.json）；
   - 标有 visualDuplicateOf 的包统一写 stateLabel="常规"，严禁 packRole="outfit_or_state"；
4. 实体级防呆校验（validate_character_states）：
   - (a) 任何标有 visualDuplicateOf 的包禁止 packRole == "outfit_or_state"；
   - (b) 同一实体至多允许 1 个有效 story_default（合并 character_catalog + character_states 后）；
   - (c) 全部多包实体的所有 pack 均有非空合法 packRole 与 stateLabel。
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import sys
from typing import Any

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.story_titles import resolve_story_meta  # noqa: E402

PACK_ROLES = frozenset(
    {
        "operator",
        "story_default",
        "outfit_or_state",
        "young_or_past",
        "battle_damaged",
        "disguise",
        "alter",
        "early_npc",
    }
)
SPECIAL_TAGS = frozenset(
    {
        "april_fools",
        "hologram",
        "beast_form",
        "monster_form",
        "spectral_form",
        "shadow_mask",
        "masked_identity",
    }
)
VISUAL_EFFECTS = frozenset({"none", "hologram", "spectral", "shadow_mask"})
FOUR_D_FIELDS = ("outfit", "prop", "pose", "sceneUsage", "shortLabel")


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _dup_safe_role(pack_id: str, catalog_role: str | None) -> str:
    """为视觉同图冗余包挑选不触发 outfit_or_state / 重复 story_default 的合法 packRole。"""
    if catalog_role == "alter":
        return "alter"
    if catalog_role == "operator" or pack_id.startswith("char_"):
        return "operator"
    return "early_npc"


def validate_pose_batch(batch_dir: Path) -> tuple[bool, list[str], dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    manifest = _load_json(batch_dir / "batch_manifest.json")
    rdir = batch_dir / "results"
    errors: list[str] = []
    groups_out: dict[str, dict[str, Any]] = {}
    packs_out: dict[str, dict[str, Any]] = {}

    for track in ("track_m", "track_s"):
        for pg in manifest["tracks"][track]:
            pkey = pg["pageKey"]
            rfp = rdir / f"{pkey}.json"
            if not rfp.is_file():
                errors.append(f"{pkey}: 缺少结果文件 {rfp.name}")
                continue
            doc = _load_json(rfp)
            expected_keys = [it["groupKey"] for it in pg["items"]]
            items = doc.get("items") or []
            seen: set[str] = set()
            for it in items:
                gk = str(it.get("groupKey") or "")
                if not gk or "|" not in gk:
                    errors.append(f"{pkey}: 非法 groupKey={gk}")
                    continue
                seen.add(gk)
                state = {}
                for f in FOUR_D_FIELDS:
                    val = str(it.get(f) or "").strip()
                    if not val:
                        errors.append(f"{pkey}/{gk}: 缺少必填 4D 字段 {f}")
                    state[f] = val
                groups_out[gk] = state
            missing = [k for k in expected_keys if k not in seen]
            if missing:
                errors.append(f"{pkey}: 遗漏 groupKey={missing}")

    for pg in manifest["tracks"]["track_p"]:
        pkey = pg["pageKey"]
        rfp = rdir / f"{pkey}.json"
        if not rfp.is_file():
            errors.append(f"{pkey}: 缺少结果文件 {rfp.name}")
            continue
        doc = _load_json(rfp)
        expected_ids = [it["packId"] for it in pg["items"]]
        meta_by_id = {it["packId"]: it for it in pg["items"]}
        items = doc.get("items") or []
        seen_p: set[str] = set()
        for it in items:
            pid = str(it.get("packId") or "")
            if pid not in meta_by_id:
                errors.append(f"{pkey}: 未知 packId={pid}")
                continue
            seen_p.add(pid)
            role = str(it.get("packRole") or "").strip()
            label = str(it.get("stateLabel") or "").strip()
            if role not in PACK_ROLES:
                errors.append(f"{pkey}/{pid}: 非法 packRole={role}")
            if not label:
                errors.append(f"{pkey}/{pid}: stateLabel 不能为空")
            packs_out[pid] = {
                "entityId": meta_by_id[pid]["entityId"],
                "packRole": role,
                "stateLabel": label,
            }
        missing = [k for k in expected_ids if k not in seen_p]
        if missing:
            errors.append(f"{pkey}: 遗漏 packId={missing}")

    return len(errors) == 0, errors, packs_out, groups_out


def validate_character_states(
    doc: dict[str, Any],
    char_cat: dict[str, Any],
) -> tuple[bool, list[str]]:
    """三项硬防呆校验（可独立用于单测与聚合门禁）。"""
    errors: list[str] = []
    packs_ov: dict[str, Any] = doc.get("packs") or {}
    groups_ov: dict[str, Any] = doc.get("groups") or {}
    chars: dict[str, Any] = char_cat.get("characters") or {}
    entities: dict[str, Any] = char_cat.get("entities") or {}

    # 校验 (a): visualDuplicateOf 禁止 outfit_or_state，且 stateLabel 应为常规
    for pid, entry in packs_ov.items():
        if not isinstance(entry, dict):
            errors.append(f"packs[{pid}]: 必须是对象")
            continue
        role = str(entry.get("packRole") or "")
        if role not in PACK_ROLES:
            errors.append(f"packs[{pid}]: 非法 packRole={role}")
        dup_of = entry.get("visualDuplicateOf")
        if dup_of:
            if role == "outfit_or_state":
                errors.append(f"packs[{pid}]: 标有 visualDuplicateOf={dup_of} 禁止 packRole=outfit_or_state")
            if str(entry.get("stateLabel") or "").strip() != "常规":
                errors.append(f"packs[{pid}]: 标有 visualDuplicateOf={dup_of} 时 stateLabel 必须为 '常规'")
            if dup_of == pid:
                errors.append(f"packs[{pid}]: visualDuplicateOf 不能指向自身")
        else:
            if not str(entry.get("stateLabel") or "").strip():
                errors.append(f"packs[{pid}]: stateLabel 不能为空")
        stags = entry.get("specialTags")
        if stags is not None:
            if not isinstance(stags, list) or not all(isinstance(t, str) and t in SPECIAL_TAGS for t in stags):
                errors.append(f"packs[{pid}]: specialTags 含非法标签 {stags!r}")
            elif len(stags) != len(set(stags)):
                errors.append(f"packs[{pid}]: specialTags 存在重复标签 {stags!r}")
        veff = entry.get("visualEffect")
        if veff is not None:
            if not isinstance(veff, str) or veff not in VISUAL_EFFECTS:
                errors.append(f"packs[{pid}]: visualEffect 非法 {veff!r}")

    # 校验 (b): 同一实体至多允许 1 个有效 story_default
    for eid, ent in entities.items():
        p_ids = ent.get("packs") or []
        if len(p_ids) < 2:
            continue
        sdefs: list[str] = []
        for pid in p_ids:
            ov = packs_ov.get(pid) or {}
            ce = chars.get(pid) or {}
            eff_role = str(ov.get("packRole") or ce.get("packRole") or "story_default")
            if eff_role == "story_default":
                sdefs.append(pid)
            eff_label = ov.get("stateLabel") or ce.get("stateLabel")
            if not str(eff_label or "").strip():
                errors.append(f"entity[{eid}]/{pid}: 合并后仍缺少 stateLabel")
        if len(sdefs) > 1:
            errors.append(f"entity[{eid}]({ent.get('canonicalName')}): 存在多个 story_default={sdefs}")

    # 校验 4D groupState 字段顺序与非空
    for gk, g in groups_ov.items():
        if not isinstance(g, dict):
            errors.append(f"groups[{gk}]: 必须是对象")
            continue
        if list(g.keys())[:5] != list(FOUR_D_FIELDS):
            errors.append(f"groups[{gk}]: 4D 字段顺序不符 §13.4: {list(g.keys())[:5]}")
        for f in FOUR_D_FIELDS:
            if not str(g.get(f) or "").strip():
                errors.append(f"groups[{gk}]: 缺少 4D 字段 {f}")

    return len(errors) == 0, errors


def _load_compare_rework(rework_dir: Path | None) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """加载 Step A 并排目视复核结果（compare_results/cmp_p*.json）与主包角色翻转项。"""
    if rework_dir is None or not (rework_dir / "compare_manifest.json").is_file():
        return {}, {}
    manifest = _load_json(rework_dir / "compare_manifest.json")
    rdir = rework_dir / "compare_results"
    by_pack: dict[str, dict[str, Any]] = {}
    primary_flips: dict[str, dict[str, Any]] = {}
    for pg in manifest.get("pages") or []:
        pkey = pg["pageKey"]
        rfp = rdir / f"{pkey}.json"
        if not rfp.is_file():
            raise FileNotFoundError(f"缺少并排复核结果文件：{rfp}")
        doc = _load_json(rfp)
        meta_by_var = {it["variantPack"]: it for it in pg["items"]}
        seen: set[str] = set()
        for it in doc.get("items") or []:
            pid = str(it.get("packId") or "")
            if pid not in meta_by_var:
                raise ValueError(f"{pkey}: 未知 variantPack={pid}")
            seen.add(pid)
            meta = meta_by_var[pid]
            by_pack[pid] = {
                "entityId": meta["entityId"],
                "packRole": str(it["packRole"]).strip(),
                "stateLabel": str(it["stateLabel"]).strip(),
                "visualDuplicateOf": it.get("visualDuplicateOf"),
                "primaryPack": meta["primaryPack"],
            }
            ov_p = it.get("overridePrimary")
            if isinstance(ov_p, dict) and ov_p.get("packId"):
                primary_flips[str(ov_p["packId"])] = {
                    "entityId": meta["entityId"],
                    "packRole": str(ov_p["packRole"]).strip(),
                    "stateLabel": str(ov_p["stateLabel"]).strip(),
                }
        missing = [k for k in meta_by_var if k not in seen]
        if missing:
            raise ValueError(f"{pkey}: 遗漏 variantPack={missing}")
    return by_pack, primary_flips


def aggregate_character_states(
    *,
    repo_root: Path,
    batch_dir: Path,
    out_path: Path,
    duplicates_path: Path | None = None,
    rework_dir: Path | None = None,
) -> dict[str, Any]:
    ok, errors, vis_packs, vis_groups = validate_pose_batch(batch_dir)
    if not ok:
        raise ValueError("MVP-3 校验未通过:\n" + "\n".join(errors[:30]))

    char_cat = _load_json(repo_root / "data" / "generated" / "character_catalog.json")
    alter_groups = _load_json(repo_root / "data" / "generated" / "alter_groups.json")
    chars = char_cat["characters"]
    entities = char_cat["entities"]

    auto_dups: dict[str, Any] = {}
    if duplicates_path is not None and duplicates_path.is_file():
        auto_dups = _load_json(duplicates_path).get("duplicates") or {}

    compare_packs, primary_flips = _load_compare_rework(rework_dir)

    charid_to_alter_name: dict[str, str] = {}
    for g in alter_groups.get("groups") or []:
        for m in g.get("members") or []:
            if m.get("charId") and m.get("name"):
                charid_to_alter_name[m["charId"]] = m["name"]

    existing = _load_json(out_path) if out_path.is_file() else {"schemaVersion": 1, "packs": {}, "groups": {}}
    existing_packs: dict[str, Any] = existing.get("packs") or {}
    existing_groups: dict[str, Any] = existing.get("groups") or {}

    merged_packs: dict[str, Any] = {}

    # 1) 保留所有人工 verified 条目（最高优先级，绝不覆盖）
    for pid, entry in existing_packs.items():
        if isinstance(entry, dict) and entry.get("reviewStatus") == "verified":
            merged_packs[pid] = entry

    # 2) 写入主包角色翻转项（如林雨霞/杰斯顿/Dan/解真/九：真正常服归位 story_default，泳装/黑影/面具改相应形态）
    for pid, entry in primary_flips.items():
        if pid in merged_packs:
            continue
        merged_packs[pid] = {
            "entityId": entry["entityId"],
            "packRole": entry["packRole"],
            "stateLabel": entry["stateLabel"],
            "reviewStatus": "auto",
            "source": "mvp3-side-by-side",
        }

    # 3) 写入自动检测出的视觉同图冗余包（严禁 outfit_or_state，统一 stateLabel="常规"）
    for pid, dinfo in auto_dups.items():
        if pid in merged_packs:
            continue
        ce = chars.get(pid) or {}
        merged_packs[pid] = {
            "entityId": dinfo["entityId"],
            "packRole": _dup_safe_role(pid, ce.get("packRole")),
            "stateLabel": "常规",
            "visualDuplicateOf": dinfo["duplicateOf"],
            "reviewStatus": "auto",
            "source": "auto-visual-dedup",
        }

    # 4) 写入 Step A 并排目视复核结果（覆盖旧单图 track_p 结论）
    for pid, entry in compare_packs.items():
        if pid in merged_packs:
            continue
        ce = chars.get(pid) or {}
        dup_of = entry.get("visualDuplicateOf")
        if dup_of:
            merged_packs[pid] = {
                "entityId": entry["entityId"],
                "packRole": _dup_safe_role(pid, entry.get("packRole") or ce.get("packRole")),
                "stateLabel": "常规",
                "visualDuplicateOf": dup_of,
                "reviewStatus": "auto",
                "source": "mvp3-side-by-side-dedup",
            }
        else:
            merged_packs[pid] = {
                "entityId": entry["entityId"],
                "packRole": entry["packRole"],
                "stateLabel": entry["stateLabel"],
                "reviewStatus": "auto",
                "source": "mvp3-side-by-side",
            }

    # 5) 仅在没有 rework 并排复核时回落到旧 track_p 视觉核验结果
    if not compare_packs:
        for pid, entry in vis_packs.items():
            if pid in merged_packs:
                continue
            merged_packs[pid] = {
                "entityId": entry["entityId"],
                "packRole": entry["packRole"],
                "stateLabel": entry["stateLabel"],
                "reviewStatus": "auto",
                "source": "mvp3-visual",
            }

    # 6) 补齐所有多包实体的 alter 规范名、主包默认标签与长尾兜底（严守同实体至多 1 个 story_default）
    for eid, ent in entities.items():
        packs = ent.get("packs") or []
        if len(packs) < 2:
            continue
        # 统计该实体已存在的 story_default（含目录原生未被覆盖的）
        existing_sdefs = []
        for pid in packs:
            ov = merged_packs.get(pid)
            ce = chars.get(pid) or {}
            eff_role = (ov.get("packRole") if ov else None) or ce.get("packRole") or "story_default"
            if eff_role == "story_default":
                existing_sdefs.append(pid)

        for pid in packs:
            if pid in merged_packs:
                continue
            ce = chars.get(pid) or {}
            role = ce.get("packRole") or "story_default"
            cur_label = ce.get("stateLabel")
            if role == "alter":
                alter_name = charid_to_alter_name.get(ce.get("charId") or "")
                label = alter_name or cur_label or "异格形态"
                src = "alter_groups"
            elif role == "early_npc":
                # 若该实体完全没有 story_default 且该包是未去重主包，升为唯一 story_default
                if not existing_sdefs:
                    role = "story_default"
                    existing_sdefs.append(pid)
                    label = vis_packs.get(pid, {}).get("stateLabel") or "常服"
                    src = "entity-primary"
                else:
                    chs = list(ce.get("chapters") or [])
                    c: Counter[str] = Counter()
                    for ch in chs:
                        st = resolve_story_meta(ch).get("storyTitle")
                        if st:
                            c[st] += 1
                    top_st = c.most_common(1)[0][0] if c else None
                    label = f"剧情早期立绘（{top_st}）" if top_st else (cur_label or "早期剧情立绘")
                    src = "story-debut"
            elif role in ("operator", "story_default"):
                if cur_label:
                    continue
                label = "干员默认" if role == "operator" else "常规"
                src = "catalog-default"
            else:
                label = cur_label or "特殊形态"
                src = "catalog-default"
            merged_packs[pid] = {
                "entityId": eid,
                "packRole": role,
                "stateLabel": label,
                "reviewStatus": "auto",
                "source": src,
            }

    # 7) 写入 195 个 4D groupState（保留人工 verified，严格 outfit 首位顺序）
    merged_groups: dict[str, Any] = {}
    for gk, entry in existing_groups.items():
        if isinstance(entry, dict) and entry.get("reviewStatus") == "verified":
            merged_groups[gk] = entry
    for gk, st in vis_groups.items():
        if gk in merged_groups:
            continue
        merged_groups[gk] = {
            "outfit": st["outfit"],
            "prop": st["prop"],
            "pose": st["pose"],
            "sceneUsage": st["sceneUsage"],
            "shortLabel": st["shortLabel"],
            "reviewStatus": "auto",
            "source": "mvp3-visual",
        }

    doc = {
        "schemaVersion": 1,
        "packs": dict(sorted(merged_packs.items())),
        "groups": dict(sorted(merged_groups.items())),
    }

    ok_state, state_errors = validate_character_states(doc, char_cat)
    if not ok_state:
        raise ValueError("character_states 防呆校验未通过:\n" + "\n".join(state_errors[:30]))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    dup_count = sum(1 for v in doc["packs"].values() if v.get("visualDuplicateOf"))
    return {
        "packsTotal": len(doc["packs"]),
        "groupsTotal": len(doc["groups"]),
        "visualDuplicates": dup_count,
        "sideBySideAudited": len(compare_packs),
        "visualGroups": len(vis_groups),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验并聚合 MVP-3 角色多形态与 4D groupState")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--batch-dir", default="reference/tagging_tasks/portrait_pose/mvp3_states")
    parser.add_argument("--duplicates", default="reference/tagging_tasks/portrait_pose/mvp3_states/visual_duplicates.json")
    parser.add_argument("--rework-dir", default="reference/tagging_tasks/portrait_pose/mvp3_rework")
    parser.add_argument("--out", default="data/overrides/character_states.json")
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    batch_dir = Path(args.batch_dir).resolve()
    if args.validate_only:
        ok, errors, vp, vg = validate_pose_batch(batch_dir)
        print(f"[validate-pose] ok={ok} packs={len(vp)} groups={len(vg)} errors={len(errors)}")
        for e in errors[:20]:
            print("  FAIL:", e)
        return 0 if ok else 1

    dup_path = Path(args.duplicates).resolve() if args.duplicates else None
    rework_dir = Path(args.rework_dir).resolve() if args.rework_dir else None
    stats = aggregate_character_states(
        repo_root=repo_root,
        batch_dir=batch_dir,
        out_path=Path(args.out).resolve(),
        duplicates_path=dup_path,
        rework_dir=rework_dir,
    )
    print(
        f"[aggregate-pose] ok packs={stats['packsTotal']} (visualDup={stats['visualDuplicates']}, "
        f"sideBySide={stats['sideBySideAudited']}), groups={stats['groupsTotal']} -> {args.out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
