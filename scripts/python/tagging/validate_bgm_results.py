"""BGM 批标结果校验器。"""

from __future__ import annotations

from pathlib import Path

import argparse

try:  # 直接直跑与包导入两种入口
    from .validate_common import (
        is_int_in_range,
        is_string_array,
        missing_required,
        run_cli,
    )
except ImportError:  # pragma: no cover - 脚本直跑
    from validate_common import (  # type: ignore[no-redef]
        is_int_in_range,
        is_string_array,
        missing_required,
        run_cli,
    )

REQUIRED = (
    ("mood", is_string_array, "字符串数组"),
    ("region", is_string_array, "字符串数组"),
    ("aliases", is_string_array, "字符串数组"),
    ("intensity", lambda value: is_int_in_range(value, 1, 5), " 1–5 的整数"),
)


def validate_cell(item: dict) -> list[str]:
    errors = missing_required(item, REQUIRED)
    if "key" not in item and "id" not in item:
        errors.append("缺少 key")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验 BGM 批标结果（mood/region/aliases/intensity）")
    parser.add_argument(
        "--manifest",
        default="reference/tagging_tasks/bgm/manifest.json",
        help="BGM 批次 manifest",
    )
    parser.add_argument(
        "--results",
        default="reference/tagging_tasks/bgm/results",
        help="结果 JSON 文件或目录",
    )
    parser.add_argument("--json", action="store_true", help="只输出机器可读 JSON")
    args = parser.parse_args(argv)
    return run_cli(
        description="validate bgm",
        kind="bgm",
        manifest_path=Path(args.manifest),
        results_path=Path(args.results),
        validate_cell=validate_cell,
        required_id_label="key",
        json_output=args.json,
    )


if __name__ == "__main__":
    raise SystemExit(main())
