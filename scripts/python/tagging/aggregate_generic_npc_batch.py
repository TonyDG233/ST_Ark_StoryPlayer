"""通用 NPC 语义批次结果聚合器：合并试跑 + 全量批次 JSON 并产出 ``data/generated/generic_npc_semantics.json``。

规则：
- 支持传入多个批次结果文件或目录（自动按文件名排序扫描 ``batch_*.json``）；
- 严禁同一批次集合内出现同一 ``packId`` 冲突重复定义（除非显式走 ``--override`` 人工覆写补丁）；
- 输出前调用 ``validate_generic_npc_payload(..., require_full_coverage=True)`` 强制门禁；
- 最终输出按 ``packId`` 字典序排序、2 空格缩进、UTF-8 末尾换行、无时间戳（确定性可复现）。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any, Mapping, Sequence

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.validate_generic_npc_results import (  # noqa: E402
    DEFAULT_CHAR_CATALOG,
    DEFAULT_NAMES_OVERRIDE,
    load_generic_npc_pool,
    validate_generic_npc_payload,
)

DEFAULT_PILOT_FILE = Path("reference/tagging_tasks/generic_npc/pilot_24/generic_npc_pilot_24.json")
DEFAULT_BATCH_DIR = Path("reference/tagging_tasks/generic_npc/full_526")
DEFAULT_OVERRIDE_FILE = Path("data/overrides/generic_npc_semantics.override.json")
DEFAULT_OUT_FILE = Path("data/generated/generic_npc_semantics.json")

_FIELD_ORDER: tuple[str, ...] = (
    "region",
    "role",
    "gender",
    "ageGroup",
    "race",
    "visualBrief",
    "keywords",
)


def _normalize_entry(entry: Mapping[str, Any]) -> dict[str, Any]:
    return {k: entry[k] for k in _FIELD_ORDER if k in entry}


def _collect_input_files(inputs: Sequence[Path]) -> list[Path]:
    files: list[Path] = []
    for p in inputs:
        if p.is_dir():
            files.extend(sorted(p.glob("batch_*.json")))
        elif p.is_file():
            files.append(p)
        else:
            raise FileNotFoundError(f"输入路径不存在：{p}")
    return files


def aggregate_generic_npc_batches(
    *,
    input_paths: Sequence[Path],
    out_path: Path = DEFAULT_OUT_FILE,
    override_path: Path | None = DEFAULT_OVERRIDE_FILE,
    char_catalog_path: Path = DEFAULT_CHAR_CATALOG,
    names_override_path: Path = DEFAULT_NAMES_OVERRIDE,
    require_full_coverage: bool = True,
    require_race: bool = False,
) -> dict[str, dict[str, Any]]:
    files = _collect_input_files(input_paths)
    if not files:
        raise ValueError("未找到任何通用 NPC 批次结果 JSON 文件")

    merged: dict[str, dict[str, Any]] = {}
    sources: dict[str, str] = {}
    for fp in files:
        raw = json.loads(fp.read_text(encoding="utf-8"))
        if not isinstance(raw, Mapping):
            raise ValueError(f"批次文件顶层必须为 JSON 对象：{fp}")
        for pid, entry in raw.items():
            if pid in merged:
                raise ValueError(
                    f"检测到重复 packId={pid!r}：先前来自 {sources[pid]}，重复出现在 {fp}"
                )
            if not isinstance(entry, Mapping):
                raise ValueError(f"{fp} 中的 {pid!r} 条目必须为 JSON 对象")
            merged[str(pid)] = _normalize_entry(entry)
            sources[str(pid)] = str(fp)

    # 可选人工覆写层（审查台保存的补丁优先覆盖）
    if override_path is not None and override_path.is_file():
        ov_raw = json.loads(override_path.read_text(encoding="utf-8"))
        ov_items = ov_raw.get("items") if isinstance(ov_raw, Mapping) and "items" in ov_raw else ov_raw
        if isinstance(ov_items, Mapping):
            for pid, patch in ov_items.items():
                if not isinstance(patch, Mapping):
                    continue
                base = dict(merged.get(str(pid), {}))
                for k in _FIELD_ORDER:
                    if k in patch:
                        base[k] = patch[k]
                if base:
                    merged[str(pid)] = _normalize_entry(base)

    pool = load_generic_npc_pool(
        char_catalog_path=char_catalog_path,
        names_override_path=names_override_path,
    )
    errs = validate_generic_npc_payload(
        merged,
        allowed_packs=pool if pool else None,
        require_full_coverage=require_full_coverage,
        require_race=require_race,
    )
    if errs:
        preview = "\n".join(f"  - {e.pack_id}.{e.field}: {e.message}" for e in errs[:40])
        raise ValueError(f"通用 NPC 聚合校验失败（共 {len(errs)} 处错误）：\n{preview}")

    ordered = {pid: merged[pid] for pid in sorted(merged.keys())}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(ordered, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return ordered


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="聚合通用 NPC 语义批次并生成正式表")
    parser.add_argument(
        "--inputs",
        nargs="+",
        type=Path,
        default=[DEFAULT_PILOT_FILE, DEFAULT_BATCH_DIR],
        help="输入 JSON 文件或批次目录列表",
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_FILE)
    parser.add_argument("--override", type=Path, default=DEFAULT_OVERRIDE_FILE)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CHAR_CATALOG)
    parser.add_argument("--names-override", type=Path, default=DEFAULT_NAMES_OVERRIDE)
    parser.add_argument("--allow-partial", action="store_true")
    parser.add_argument("--require-race", action="store_true")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        ordered = aggregate_generic_npc_batches(
            input_paths=args.inputs,
            out_path=args.out,
            override_path=args.override,
            char_catalog_path=args.catalog,
            names_override_path=args.names_override,
            require_full_coverage=not args.allow_partial,
            require_race=args.require_race,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"[aggregate-generic-npc] FAIL: {exc}", file=sys.stderr)
        return 1
    print(f"[aggregate-generic-npc] PASS: wrote {len(ordered)} entries -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
