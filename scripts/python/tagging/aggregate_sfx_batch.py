"""SFX 语义批次结果聚合器：合并试点与全量批次 JSON 并产出 ``data/generated/sfx_semantics.json``（§17）。

规则：
- 支持传入多个批次结果文件或目录（自动按文件名排序扫描 ``batch_*.json``）；
- 严禁同一批次集合内出现同一 ``sfxKey`` 冲突重复定义（除非显式走 ``--override`` 人工覆写补丁）；
- 输出前调用 ``validate_sfx_payload(..., require_full_coverage=True)`` 强制 1,586/1,586 门禁；
- 最终输出按 ``sfxKey`` 字典序排序、2 空格缩进、UTF-8 末尾换行、无时间戳（确定性可复现）。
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

from tagging.validate_sfx_results import (  # noqa: E402
    DEFAULT_SFX_CATALOG,
    load_sfx_key_pool,
    validate_sfx_payload,
)

DEFAULT_BATCH_DIR = Path("reference/tagging_tasks/sfx/full_1586")
DEFAULT_OVERRIDE_FILE = Path("data/overrides/sfx_semantics.override.json")
DEFAULT_OUT_FILE = Path("data/generated/sfx_semantics.json")

_FIELD_ORDER: tuple[str, ...] = (
    "category",
    "nameZh",
    "scenes",
    "intensity",
    "isLoopable",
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


def aggregate_sfx_batches(
    *,
    input_paths: Sequence[Path],
    out_path: Path = DEFAULT_OUT_FILE,
    override_path: Path | None = DEFAULT_OVERRIDE_FILE,
    sfx_catalog_path: Path = DEFAULT_SFX_CATALOG,
    require_full_coverage: bool = True,
) -> dict[str, dict[str, Any]]:
    files = _collect_input_files(input_paths)
    if not files:
        raise ValueError("未找到任何 SFX 批次结果 JSON 文件")

    merged: dict[str, dict[str, Any]] = {}
    sources: dict[str, str] = {}
    for fp in files:
        raw = json.loads(fp.read_text(encoding="utf-8"))
        if not isinstance(raw, Mapping):
            raise ValueError(f"批次文件顶层必须为 JSON 对象：{fp}")
        for skey, entry in raw.items():
            if skey in merged:
                raise ValueError(
                    f"检测到重复 sfxKey={skey!r}：先前来自 {sources[skey]}，重复出现在 {fp}"
                )
            if not isinstance(entry, Mapping):
                raise ValueError(f"{fp} 中的 {skey!r} 条目必须为 JSON 对象")
            merged[str(skey)] = _normalize_entry(entry)
            sources[str(skey)] = str(fp)

    # 可选人工覆写层（审查台保存的补丁优先覆盖）
    if override_path is not None and override_path.is_file():
        ov_raw = json.loads(override_path.read_text(encoding="utf-8"))
        ov_items = ov_raw.get("items") if isinstance(ov_raw, Mapping) and "items" in ov_raw else ov_raw
        if isinstance(ov_items, Mapping):
            for skey, patch in ov_items.items():
                if not isinstance(patch, Mapping):
                    continue
                base = dict(merged.get(str(skey), {}))
                for k in _FIELD_ORDER:
                    if k in patch:
                        base[k] = patch[k]
                if base:
                    merged[str(skey)] = _normalize_entry(base)

    pool = load_sfx_key_pool(sfx_catalog_path)
    errs = validate_sfx_payload(
        merged,
        allowed_keys=pool if pool else None,
        require_full_coverage=require_full_coverage,
    )
    if errs:
        preview = "\n".join(f"  - {e.sfx_key}.{e.field}: {e.message}" for e in errs[:40])
        raise ValueError(f"SFX 聚合校验失败（共 {len(errs)} 处错误）：\n{preview}")

    ordered = {skey: merged[skey] for skey in sorted(merged.keys())}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(ordered, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return ordered


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="聚合 SFX 语义批次并生成正式表（§17）")
    parser.add_argument(
        "--inputs",
        nargs="+",
        type=Path,
        default=[DEFAULT_BATCH_DIR],
        help="输入 JSON 文件或批次目录列表",
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_FILE)
    parser.add_argument("--override", type=Path, default=DEFAULT_OVERRIDE_FILE)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_SFX_CATALOG)
    parser.add_argument("--allow-partial", action="store_true")
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        ordered = aggregate_sfx_batches(
            input_paths=args.inputs,
            out_path=args.out,
            override_path=args.override,
            sfx_catalog_path=args.catalog,
            require_full_coverage=not args.allow_partial,
        )
    except Exception as exc:  # noqa: BLE001
        print(f"[aggregate-sfx] FAIL: {exc}", file=sys.stderr)
        return 1
    print(f"[aggregate-sfx] PASS: wrote {len(ordered)} entries -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
