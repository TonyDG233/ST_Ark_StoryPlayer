"""BGM 语义批次聚合器：合并试跑/分批结果、硬校验 295/295 全覆盖并输出 ``data/generated/bgm_semantics.json``。

硬规则：
1. 支持合并多个批次 JSON（按传入顺序覆盖，同时保留已有 ``data/overrides/bgm_semantics.override.json`` 中人工终审字段优先）；
2. 写入前必须通过 ``validate_bgm_results.validate_bgm_payload(..., require_full_coverage=True)``；
3. 按 bgmKey 字典序输出、2 空格缩进、末尾换行、无时间戳，保证字节级确定性。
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

from tagging.validate_bgm_results import (  # noqa: E402
    DEFAULT_BGM_CATALOG,
    REQUIRED_FIELDS,
    validate_bgm_payload,
)

DEFAULT_OUT = Path("data/generated/bgm_semantics.json")
DEFAULT_OVERRIDE = Path("data/overrides/bgm_semantics.override.json")
FIELD_ORDER: tuple[str, ...] = (
    "titleZh",
    "activity",
    "region",
    "moods",
    "scenes",
    "intensity",
    "summary",
    "contrastUse",
    "keywords",
)


def _canonical_entry(raw: Mapping[str, Any]) -> dict[str, Any]:
    ordered: dict[str, Any] = {}
    for field in FIELD_ORDER:
        if field in raw:
            ordered[field] = raw[field]
    for k in sorted(raw.keys()):
        if k not in ordered:
            ordered[k] = raw[k]
    return ordered


def aggregate_bgm_batches(
    input_paths: Sequence[Path],
    *,
    catalog_path: Path = DEFAULT_BGM_CATALOG,
    out_path: Path = DEFAULT_OUT,
    override_path: Path | None = DEFAULT_OVERRIDE,
    require_full_coverage: bool = True,
) -> dict[str, Any]:
    if not input_paths:
        raise ValueError("必须提供至少一个 BGM 批次结果文件")

    catalog_doc = json.loads(catalog_path.read_text(encoding="utf-8"))
    catalog_keys = set((catalog_doc.get("bgm") or {}).keys())

    merged: dict[str, dict[str, Any]] = {}
    for path in input_paths:
        doc = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(doc, Mapping):
            raise ValueError(f"批次结果顶层必须是 JSON 对象：{path}")
        for key, entry in doc.items():
            if not isinstance(entry, Mapping):
                raise ValueError(f"{path}[{key}] 必须是对象")
            merged[str(key)] = _canonical_entry(entry)

    # 若存在人工 override（审查台 Tab 4 保存的修正），字段级合并优先
    human_applied = 0
    if override_path is not None and override_path.is_file():
        ov_doc = json.loads(override_path.read_text(encoding="utf-8"))
        ov_items = ov_doc.get("items") if isinstance(ov_doc, Mapping) and isinstance(ov_doc.get("items"), Mapping) else ov_doc
        if isinstance(ov_items, Mapping):
            for key, patch in ov_items.items():
                if key in merged and isinstance(patch, Mapping):
                    updated = dict(merged[key])
                    for f in REQUIRED_FIELDS:
                        if f in patch:
                            updated[f] = patch[f]
                    merged[key] = _canonical_entry(updated)
                    human_applied += 1

    sorted_merged = {k: merged[k] for k in sorted(merged.keys())}
    errors = validate_bgm_payload(
        sorted_merged,
        catalog_keys=catalog_keys,
        require_full_coverage=require_full_coverage,
    )
    if errors:
        preview = "; ".join(f"{e.key}.{e.field}:{e.message}" for e in errors[:10])
        raise ValueError(f"BGM 聚合校验失败（{len(errors)} 项）：{preview}")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(sorted_merged, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    intensities = {"calm": 0, "mid": 0, "intense": 0}
    with_title = 0
    regions: dict[str, int] = {}
    for entry in sorted_merged.values():
        intensities[entry["intensity"]] = intensities.get(entry["intensity"], 0) + 1
        if entry.get("titleZh"):
            with_title += 1
        reg = entry.get("region") or "通用"
        regions[reg] = regions.get(reg, 0) + 1

    return {
        "total": len(sorted_merged),
        "catalogTotal": len(catalog_keys),
        "humanOverrideApplied": human_applied,
        "withTitleZh": with_title,
        "intensities": intensities,
        "regions": dict(sorted(regions.items(), key=lambda kv: (-kv[1], kv[0]))),
        "outPath": out_path.as_posix(),
    }


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="聚合多个 BGM 语义批次至 data/generated/bgm_semantics.json")
    parser.add_argument("--inputs", nargs="+", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_BGM_CATALOG)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--override", type=Path, default=DEFAULT_OVERRIDE)
    parser.add_argument("--allow-partial", action="store_true")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    stats = aggregate_bgm_batches(
        args.inputs,
        catalog_path=args.catalog,
        out_path=args.out,
        override_path=args.override,
        require_full_coverage=not args.allow_partial,
    )
    print(
        f"[aggregate-bgm] PASS total={stats['total']}/{stats['catalogTotal']} "
        f"titleZh={stats['withTitleZh']} intensities={stats['intensities']} -> {stats['outPath']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
