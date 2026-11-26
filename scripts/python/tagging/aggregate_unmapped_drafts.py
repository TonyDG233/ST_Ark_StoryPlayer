"""Step B：全量 484 未映射角色 AI 可用初稿校验与聚合器。

硬约束：
1. 100% 覆盖 batch_manifest.json 中的全部 484 个待标 unmapped 包，0 留白、0 遗漏；
2. 永不覆盖 data/overrides/character_names.json 中已由人工确认的条目（source 不以 "ai-visual-auto" 开头者一律视为 verified 锁死）；
3. 写入 data/overrides/character_names.json 严格遵守 build_character_catalog._load_name_overrides() 白名单字段与校验规则，
   确保不破坏现有目录构建与 test_character_catalog.py；
4. 同步把精确数值 confidenceScore（0.60–0.96）、confidenceTier（high/medium/low）与 reviewStatus（auto/verified）
   写入 data/checks/unmapped_review_queue.json，供审查台 Tab 1 按「置信度从低到高」渐进复核。
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import sys
from typing import Any

_SCRIPTS_PY = Path(__file__).resolve().parents[1]
if str(_SCRIPTS_PY) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_PY))

from build_character_catalog import _load_name_overrides  # noqa: E402

ALLOWED_DECISIONS = frozenset({"named", "generic", "non_character"})
ALLOWED_ASSET_KINDS = frozenset({"cg_or_bg", "item_or_prop", "effect_or_ui", "other"})


def score_to_tier(score: float) -> str:
    if score >= 0.85:
        return "high"
    if score >= 0.75:
        return "medium"
    return "low"


def score_to_band(score: float) -> str:
    if score < 0.75:
        return "lt_0_75"
    if score < 0.85:
        return "0_75_to_0_84"
    return "ge_0_85"


def _clean_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for x in raw:
        s = str(x or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def validate_unmapped_drafts(batch_dir: Path) -> tuple[bool, list[str], dict[str, dict[str, Any]]]:
    manifest = json.loads((batch_dir / "batch_manifest.json").read_text(encoding="utf-8"))
    rdir = batch_dir / "results"
    errors: list[str] = []
    drafts: dict[str, dict[str, Any]] = {}

    for pg in manifest.get("pages") or []:
        pkey = pg["pageKey"]
        rfp = rdir / f"{pkey}.json"
        if not rfp.is_file():
            errors.append(f"{pkey}: 缺少结果文件 {rfp.name}")
            continue
        doc = json.loads(rfp.read_text(encoding="utf-8"))
        expected = {it["packId"]: it for it in pg["items"]}
        seen: set[str] = set()
        for it in doc.get("items") or []:
            pid = str(it.get("packId") or "").strip()
            if pid not in expected:
                errors.append(f"{pkey}: 未知 packId={pid}")
                continue
            if pid in seen:
                errors.append(f"{pkey}: 重复 packId={pid}")
                continue
            seen.add(pid)
            dec = str(it.get("decision") or "").strip()
            if dec not in ALLOWED_DECISIONS:
                errors.append(f"{pkey}/{pid}: 非法 decision={dec}")
                continue
            try:
                score = float(it.get("confidenceScore"))
            except (TypeError, ValueError):
                errors.append(f"{pkey}/{pid}: confidenceScore 必须是数字")
                continue
            if not (0.50 <= score <= 0.99):
                errors.append(f"{pkey}/{pid}: confidenceScore={score} 超出 [0.50, 0.99]")
                continue

            name = str(it.get("name") or "").strip() or None
            aliases = _clean_list(it.get("extraAliases"))
            tags = _clean_list(it.get("archetypeTags"))
            asset_kind = str(it.get("assetKind") or "").strip() or None
            note = str(it.get("note") or "").strip()
            url = str(it.get("url") or expected[pid].get("prtsUrl") or "").strip() or None

            if dec == "named":
                if not name:
                    errors.append(f"{pkey}/{pid}: named 缺少 name")
                    continue
                aliases = [a for a in aliases if a != name]
            elif dec == "generic":
                if not tags:
                    errors.append(f"{pkey}/{pid}: generic 至少需要 1 个 archetypeTags")
                    continue
                name = None
            else:
                if asset_kind not in ALLOWED_ASSET_KINDS:
                    errors.append(f"{pkey}/{pid}: non_character 非法 assetKind={asset_kind}")
                    continue
                name = None
                tags = []
                aliases = []

            drafts[pid] = {
                "packId": pid,
                "decision": dec,
                "name": name,
                "extraAliases": aliases[:6],
                "archetypeTags": tags[:6],
                "assetKind": asset_kind if dec == "non_character" else None,
                "confidenceScore": round(score, 2),
                "confidenceTier": score_to_tier(score),
                "note": note[:180],
                "url": url if dec == "named" else None,
            }
        missing = [k for k in expected if k not in seen]
        if missing:
            errors.append(f"{pkey}: 遗漏 packId={missing}")

    return len(errors) == 0, errors, drafts


def _is_human_verified(entry: Any) -> bool:
    if not isinstance(entry, dict):
        return False
    src = str(entry.get("source") or "").strip()
    return bool(src) and not src.startswith("ai-visual-auto")


def aggregate_unmapped_drafts(
    *,
    repo_root: Path,
    batch_dir: Path,
    names_override_path: Path | None = None,
    queue_path: Path | None = None,
) -> dict[str, Any]:
    ok, errors, drafts = validate_unmapped_drafts(batch_dir)
    if not ok:
        raise ValueError("Step B 未映射初稿校验失败:\n" + "\n".join(errors[:30]))

    ov_path = names_override_path or (repo_root / "data" / "overrides" / "character_names.json")
    q_path = queue_path or (repo_root / "data" / "checks" / "unmapped_review_queue.json")

    ov_doc = (
        json.loads(ov_path.read_text(encoding="utf-8"))
        if ov_path.is_file()
        else {"schemaVersion": 1, "names": {}, "uncertain": []}
    )
    existing_names: dict[str, Any] = ov_doc.get("names") or {}
    merged_names: dict[str, Any] = {}

    preserved_human = 0
    for pid, entry in existing_names.items():
        if _is_human_verified(entry):
            merged_names[pid] = entry
            preserved_human += 1

    written_auto = 0
    by_decision: Counter[str] = Counter()
    by_band: Counter[str] = Counter()

    for pid, d in sorted(drafts.items()):
        by_decision[d["decision"]] += 1
        by_band[score_to_band(d["confidenceScore"])] += 1
        if pid in merged_names:
            continue

        note_text = f"[auto {d['confidenceScore']:.2f}] {d['note']}" if d["note"] else f"[auto {d['confidenceScore']:.2f}]"
        if d["decision"] == "named":
            entry_out: dict[str, Any] = {
                "name": d["name"],
                "extraAliases": d["extraAliases"],
                "archetypeTags": [],
                "source": "ai-visual-auto+prts" if d["url"] else "ai-visual-auto",
                "confidence": d["confidenceTier"],
                "note": note_text,
            }
            if d["url"]:
                entry_out["url"] = d["url"]
        elif d["decision"] == "generic":
            entry_out = {
                "generic": True,
                "archetypeTags": d["archetypeTags"],
                "extraAliases": d["extraAliases"],
                "source": "ai-visual-auto",
                "confidence": d["confidenceTier"],
                "note": note_text,
            }
        else:
            entry_out = {
                "nonCharacter": True,
                "assetKind": d["assetKind"],
                "source": "ai-visual-auto",
                "confidence": d["confidenceTier"],
                "note": note_text,
            }
        merged_names[pid] = entry_out
        written_auto += 1

    new_ov_doc = {
        "schemaVersion": 1,
        "names": dict(sorted(merged_names.items())),
        "uncertain": [],
    }
    ov_path.parent.mkdir(parents=True, exist_ok=True)
    ov_path.write_text(json.dumps(new_ov_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # 强制经 build_character_catalog._load_name_overrides 实测验契约（0 未知字段、0 类型越界）
    _load_name_overrides(ov_path)

    # 同步写入 unmapped_review_queue.json 供 Tab 1 精确数值分值排序与 auto/verified 状态展示
    if q_path.is_file():
        q_doc = json.loads(q_path.read_text(encoding="utf-8"))
        q_items = q_doc.get("items") or {}
        for pid, item in q_items.items():
            ov_entry = merged_names.get(pid)
            is_ver = _is_human_verified(ov_entry)
            if pid in drafts:
                d = drafts[pid]
                item["reviewStatus"] = "verified" if is_ver else "auto"
                item["confidenceScore"] = 1.0 if is_ver else d["confidenceScore"]
                item["confidenceTier"] = "high" if is_ver else d["confidenceTier"]
                item["draftDecision"] = d["decision"]
                item["draftName"] = d["name"]
                item["draftAliases"] = d["extraAliases"]
                item["draftArchetypeTags"] = d["archetypeTags"]
                item["draftAssetKind"] = d["assetKind"]
                item["draftNote"] = d["note"]
            elif is_ver:
                item["reviewStatus"] = "verified"
                item["confidenceScore"] = 1.0
                item["confidenceTier"] = "high"
        q_doc.setdefault("summary", {})
        q_doc["summary"]["autoDraftTotal"] = len(drafts)
        q_doc["summary"]["byDecision"] = dict(by_decision)
        q_doc["summary"]["byConfidenceBand"] = {
            "lt_0_75": by_band["lt_0_75"],
            "0_75_to_0_84": by_band["0_75_to_0_84"],
            "ge_0_85": by_band["ge_0_85"],
        }
        q_path.write_text(json.dumps(q_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return {
        "draftsTotal": len(drafts),
        "preservedHuman": preserved_human,
        "writtenAuto": written_auto,
        "byDecision": dict(by_decision),
        "byConfidenceBand": {
            "lt_0_75": by_band["lt_0_75"],
            "0_75_to_0_84": by_band["0_75_to_0_84"],
            "ge_0_85": by_band["ge_0_85"],
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验并聚合 Step B 484 未映射角色 AI 初稿")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--batch-dir", default="reference/tagging_tasks/portrait_names/mvp2_auto_drafts")
    parser.add_argument("--validate-only", action="store_true")
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    batch_dir = Path(args.batch_dir).resolve()
    if args.validate_only:
        ok, errors, drafts = validate_unmapped_drafts(batch_dir)
        print(f"[validate-unmapped] ok={ok} drafts={len(drafts)} errors={len(errors)}")
        for e in errors[:20]:
            print("  FAIL:", e)
        return 0 if ok else 1

    stats = aggregate_unmapped_drafts(repo_root=repo_root, batch_dir=batch_dir)
    print(
        f"[aggregate-unmapped] ok drafts={stats['draftsTotal']} preservedHuman={stats['preservedHuman']} "
        f"writtenAuto={stats['writtenAuto']} dec={stats['byDecision']} bands={stats['byConfidenceBand']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
