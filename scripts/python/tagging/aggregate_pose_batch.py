"""MVP-3 角色多形态与 4D groupState 聚合器与校验器（写入 data/overrides/character_states.json）。

硬规则：
1. 严格遵循 DATA_SCHEMAS.md §13.4 4D 顺序：outfit → prop → pose → sceneUsage → shortLabel，全部 5 字段非空；
2. 永不覆盖 data/overrides/character_states.json 中已由人工标记 reviewStatus="verified" 的条目；
3. 自动聚合：
   - 全部 195 个已标表情 group（track_m 74 组 + track_s 121 组）的视觉 4D state；
   - 全部 38 个 alter 包（从 alter_groups.json 取精准官方异格中文名作为 stateLabel）；
   - 全部 108 个视觉核验的多形态变体包（track_p：精确 packRole + stateLabel）；
   - 剩余多包实体常规/长尾 early_npc 包的结构化默认 stateLabel（全部标 reviewStatus="auto"，供 Tab 2 人工随时审阅升级为 verified）。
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
FOUR_D_FIELDS = ("outfit", "prop", "pose", "sceneUsage", "shortLabel")


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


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


def aggregate_character_states(
    *,
    repo_root: Path,
    batch_dir: Path,
    out_path: Path,
) -> dict[str, Any]:
    ok, errors, vis_packs, vis_groups = validate_pose_batch(batch_dir)
    if not ok:
        raise ValueError("MVP-3 校验未通过:\n" + "\n".join(errors[:30]))

    char_cat = _load_json(repo_root / "data" / "generated" / "character_catalog.json")
    alter_groups = _load_json(repo_root / "data" / "generated" / "alter_groups.json")
    chars = char_cat["characters"]
    entities = char_cat["entities"]

    charid_to_alter_name: dict[str, str] = {}
    for g in alter_groups.get("groups") or []:
        for m in g.get("members") or []:
            if m.get("charId") and m.get("name"):
                charid_to_alter_name[m["charId"]] = m["name"]

    existing = _load_json(out_path) if out_path.is_file() else {"schemaVersion": 1, "updatedAt": None, "packs": {}, "groups": {}}
    existing_packs: dict[str, Any] = existing.get("packs") or {}
    existing_groups: dict[str, Any] = existing.get("groups") or {}

    merged_packs: dict[str, Any] = {}
    # 1) 保留所有人工 verified 条目
    for pid, entry in existing_packs.items():
        if isinstance(entry, dict) and entry.get("reviewStatus") == "verified":
            merged_packs[pid] = entry

    # 2) 写入视觉核验的 track_p 变体包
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

    # 3) 补齐所有多包实体的 alter 规范名 + 其余未覆盖变体/常规包标签
    for eid, ent in entities.items():
        packs = ent.get("packs") or []
        if len(packs) < 2:
            continue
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
                # 仅当实体内存在变体包且缺少 stateLabel 时补写默认常规标签
                if cur_label:
                    continue
                label = "干员默认" if role == "operator" else "主线常服"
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

    # 4) 写入 195 个 4D groupState（保留人工 verified，严格 outfit 首位顺序）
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
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {
        "packsTotal": len(doc["packs"]),
        "groupsTotal": len(doc["groups"]),
        "visualPacks": len(vis_packs),
        "visualGroups": len(vis_groups),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验并聚合 MVP-3 角色多形态与 4D groupState")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--batch-dir", default="reference/tagging_tasks/portrait_pose/mvp3_states")
    parser.add_argument("--out", default="data/overrides/character_states.json")
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args(argv)

    batch_dir = Path(args.batch_dir).resolve()
    if args.validate_only:
        ok, errors, vp, vg = validate_pose_batch(batch_dir)
        print(f"[validate-pose] ok={ok} packs={len(vp)} groups={len(vg)} errors={len(errors)}")
        for e in errors[:20]:
            print("  FAIL:", e)
        return 0 if ok else 1

    stats = aggregate_character_states(
        repo_root=Path(args.repo_root).resolve(),
        batch_dir=batch_dir,
        out_path=Path(args.out).resolve(),
    )
    print(f"[aggregate-pose] ok packs={stats['packsTotal']} (visual={stats['visualPacks']}), groups={stats['groupsTotal']} (visual={stats['visualGroups']}) -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
