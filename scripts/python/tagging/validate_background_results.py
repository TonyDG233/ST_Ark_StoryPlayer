"""背景批标结果校验器。"""

from __future__ import annotations

from pathlib import Path

import argparse

try:  # 直接直跑与包导入两种入口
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
    ("region", is_non_empty_string, "非空字符串"),
    ("setting", is_non_empty_string, "非空字符串"),
    ("timeOfDay", is_non_empty_string, "非空字符串"),
    ("locationAliases", is_string_array, "字符串数组"),
    ("keywords", is_string_array, "字符串数组"),
    ("mood", is_string_array, "字符串数组"),
    ("confidence", is_unit_interval, " 0–1 之间的数值"),
)


def validate_cell(item: dict) -> list[str]:
    return missing_required(item, REQUIRED)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验背景批标结果（region/setting/timeOfDay 等）")
    parser.add_argument(
        "--manifest",
        default="reference/tagging_work/background/manifest.json",
        help="背景批次 manifest",
    )
    parser.add_argument(
        "--results",
        default="reference/tagging_work/results_background",
        help="结果 JSON 文件或目录",
    )
    parser.add_argument("--json", action="store_true", help="只输出机器可读 JSON")
    args = parser.parse_args(argv)
    return run_cli(
        description="validate background",
        kind="background",
        manifest_path=Path(args.manifest),
        results_path=Path(args.results),
        validate_cell=validate_cell,
        required_id_label="id",
        json_output=args.json,
    )


if __name__ == "__main__":
    raise SystemExit(main())
