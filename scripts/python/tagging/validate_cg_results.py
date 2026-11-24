"""CG 批标结果校验器。"""

from __future__ import annotations

from pathlib import Path

import argparse

try:  # 直接 `python tagging/validate_cg_results.py` 与 pytest 导入两种入口
    from .validate_common import (
        is_non_empty_string,
        is_string_array,
        is_unit_interval,
        missing_required,
        run_cli,
    )
except ImportError:  # pragma: no cover - 脚本直跑
    from validate_common import (  # type: ignore[no-redef]
        is_non_empty_string,
        is_string_array,
        is_unit_interval,
        missing_required,
        run_cli,
    )

REQUIRED = (
    ("id", is_non_empty_string, "非空字符串"),
    ("characters", is_string_array, "字符串数组"),
    ("keywords", is_string_array, "字符串数组"),
    ("visualTags", is_string_array, "字符串数组"),
)


def validate_cell(item: dict) -> list[str]:
    errors = missing_required(item, REQUIRED)
    if "confidence" in item and not is_unit_interval(item["confidence"]):
        errors.append("confidence 必须是 0–1 之间的数值")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验 CG 批标结果（characters/keywords/visualTags）")
    parser.add_argument(
        "--manifest",
        default="reference/tagging_tasks/cg/manifest.json",
        help="CG 批次 manifest",
    )
    parser.add_argument(
        "--results",
        default="reference/tagging_tasks/cg/results",
        help="结果 JSON 文件或目录",
    )
    parser.add_argument("--json", action="store_true", help="只输出机器可读 JSON")
    args = parser.parse_args(argv)
    return run_cli(
        description="validate cg",
        kind="cg",
        manifest_path=Path(args.manifest),
        results_path=Path(args.results),
        validate_cell=validate_cell,
        required_id_label="id",
        json_output=args.json,
    )


if __name__ == "__main__":
    raise SystemExit(main())
