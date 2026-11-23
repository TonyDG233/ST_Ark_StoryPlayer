"""生成立绘 / 背景批标拼图与 ``batch_manifest.json``。"""

from __future__ import annotations

from pathlib import Path

import argparse
import json

from arkpipe.paths import default_stats_path, default_work_root
from arkpipe.tagging import (
    TaggingError,
    load_json,
    prepare_backgrounds,
    prepare_batches,
)

DEFAULT_ASSETS = Path("reference") / "game_assets"


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="生成立绘/背景情绪批标拼图")
    parser.add_argument("--assets", default=str(DEFAULT_ASSETS), help="game_assets 根目录")
    parser.add_argument("--stats", default=str(default_stats_path()), help="story_stats.json")
    parser.add_argument(
        "--out",
        default=str(default_work_root() / "batches"),
        help="输出目录（禁止 data/docs/tests/src/game_assets）",
    )
    parser.add_argument("--top", type=int, default=5, help="按热度取前 N 包；0 表示全量")
    parser.add_argument("--cell", type=int, default=256, help="单格像素")
    parser.add_argument("--cols", type=int, default=4, help="每行列数")
    parser.add_argument("--backgrounds", action="store_true", help="改为生成 4x4 背景缩略图板")
    parser.add_argument("--fixed-time", default=None, help="固定 generatedAt（ISO-8601）")
    parser.add_argument("--json", action="store_true", help="输出机器可读 JSON 摘要")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    stats_path = Path(args.stats)
    if not stats_path.is_file():
        raise SystemExit(f"stats 不存在，请先运行 story_stats.py：{stats_path}")
    try:
        stats = load_json(stats_path)
        if args.backgrounds:
            summary = prepare_backgrounds(
                assets_root=args.assets,
                stats=stats,
                out=args.out,
                top=args.top,
                cell=args.cell,
                cols=args.cols,
                fixed_time=args.fixed_time,
            )
        else:
            summary = prepare_batches(
                assets_root=args.assets,
                stats=stats,
                out=args.out,
                top=args.top,
                cell=args.cell,
                cols=args.cols,
                fixed_time=args.fixed_time,
            )
    except TaggingError as error:
        raise SystemExit(str(error)) from error

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    elif args.backgrounds:
        print(f"backgrounds: top={summary['top']} boards={len(summary['boards'])}")
        for item in summary["detail"]:
            print(
                f"  board-{item['board']:03d} cells={item['cells']:<2} "
                f"{item['width']}x{item['height']} {item['bytes']} B"
            )
        if summary["missing"]:
            print(f"  missing={summary['missing']}（未找到源图，已跳过）")
    else:
        print(
            f"batches: selected={summary['selected']} "
            f"cell={summary['cellSize']} cols={summary['cols']}"
        )
        for item in summary["packs"]:
            sheet = item["sheet"]
            print(
                f"  {item['packId']:<24} sprites={item['sprites']:<3} "
                f"skip={item['skipped']:<2} {sheet['width']}x{sheet['height']} "
                f"{sheet['bytes']} B"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
