"""背景语义批次聚合器：校验全部页 PASS 后增量合入 data/generated/background_semantics.json。

合并优先级（人工永远最高，批跑永不覆盖）：
  已有 data/generated/background_semantics.json < 本批 results/*.json < data/overrides/bg_semantics.override.json (verified)

输出格式严格对齐主线 src/core/data/catalogs.ts 的 BackgroundSemanticFieldsSchema：
  Record<bgId, { label, region, setting, indoor, timeOfDay, keywords, summary? }>
按键排序、2 空格缩进、末尾换行、无时间戳，字节确定。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any, Mapping, Sequence

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging.validate_background_results import validate_bg_batch  # noqa: E402

DEFAULT_OUT = Path("data/generated/background_semantics.json")
DEFAULT_OVERRIDE = Path("data/overrides/bg_semantics.override.json")


def _clean_entry(raw: Mapping[str, Any]) -> dict[str, Any]:
    """仅保留主线 BackgroundSemanticFieldsSchema 允许的干净字段，绝不带台词或冗余键。"""
    out: dict[str, Any] = {}
    if isinstance(raw.get("label"), str) and raw["label"].strip():
        out["label"] = raw["label"].strip()
    if isinstance(raw.get("summary"), str) and raw["summary"].strip():
        out["summary"] = raw["summary"].strip()
    if isinstance(raw.get("region"), str) and raw["region"].strip():
        out["region"] = raw["region"].strip()
    setting = raw.get("setting")
    if setting in ("indoor", "outdoor"):
        out["setting"] = setting
        out["indoor"] = setting == "indoor"
    elif isinstance(raw.get("indoor"), bool):
        out["indoor"] = raw["indoor"]
        out["setting"] = "indoor" if raw["indoor"] else "outdoor"
    if raw.get("timeOfDay") in ("day", "night", "dusk", "dawn"):
        out["timeOfDay"] = raw["timeOfDay"]
    if isinstance(raw.get("keywords"), list):
        kws = []
        seen: set[str] = set()
        for kw in raw["keywords"]:
            s = str(kw).strip()
            if s and s not in seen:
                seen.add(s)
                kws.append(s)
        if kws:
            out["keywords"] = kws
    return out


def aggregate_bg_batch(
    *,
    batch_dir: str | Path,
    out_path: str | Path = DEFAULT_OUT,
    override_path: str | Path = DEFAULT_OVERRIDE,
) -> dict[str, Any]:
    base = Path(batch_dir)
    validation = validate_bg_batch(base)
    if not validation["ok"]:
        raise ValueError(
            f"背景批次校验未通过（pass={validation['pass']}/{validation['pages']}，"
            f"fail={validation['fail']}）：{validation['failures'][:3]}"
        )

    out_file = Path(out_path)
    merged: dict[str, dict[str, Any]] = {}
    if out_file.is_file():
        existing = json.loads(out_file.read_text(encoding="utf-8"))
        if isinstance(existing, dict):
            for k, v in existing.items():
                if isinstance(v, Mapping):
                    merged[str(k)] = _clean_entry(v)

    batch_added = 0
    results_dir = base / "results"
    for fp in sorted(results_dir.glob("bg_p*.json"), key=lambda p: p.name):
        doc = json.loads(fp.read_text(encoding="utf-8"))
        for it in doc.get("items") or []:
            bg_id = str(it["id"])
            merged[bg_id] = _clean_entry(it)
            batch_added += 1

    # 最后叠加人工 override，永不被批跑覆盖
    ov_applied = 0
    ov_file = Path(override_path)
    if ov_file.is_file():
        ov_doc = json.loads(ov_file.read_text(encoding="utf-8"))
        ov_items = ov_doc.get("items") if isinstance(ov_doc, dict) else None
        if isinstance(ov_items, Mapping):
            for bg_id, ov_entry in ov_items.items():
                if not isinstance(ov_entry, Mapping):
                    continue
                base_item = dict(merged.get(bg_id) or {})
                base_item.update(_clean_entry(ov_entry))
                merged[bg_id] = base_item
                ov_applied += 1

    ordered = {k: merged[k] for k in sorted(merged.keys())}
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(json.dumps(ordered, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    report = {
        "schemaVersion": 1,
        "batchId": base.name,
        "pages": validation["pages"],
        "pass": validation["pass"],
        "fail": validation["fail"],
        "batchItems": batch_added,
        "overridesApplied": ov_applied,
        "totalSemanticsCount": len(ordered),
        "outPath": str(out_file),
        "ok": True,
    }
    report_path = base / "reports" / f"{base.name}_report.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="聚合背景语义批次至 data/generated/background_semantics.json")
    parser.add_argument("--batch", required=True, help="背景批次目录")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="输出路径")
    parser.add_argument("--override", default=str(DEFAULT_OVERRIDE), help="人工覆盖文件路径")
    args = parser.parse_args(argv)
    rep = aggregate_bg_batch(batch_dir=args.batch, out_path=args.out, override_path=args.override)
    print(
        f"[aggregate-bg] {rep['batchId']}: pass={rep['pass']}/{rep['pages']} "
        f"batchItems={rep['batchItems']} total={rep['totalSemanticsCount']} -> {rep['outPath']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
