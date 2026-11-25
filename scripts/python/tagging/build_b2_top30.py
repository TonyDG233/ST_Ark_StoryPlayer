"""b2_top30 兼容薄包装：实现已迁移到通用 ``build_face_batch``。

保留原有 ``B2Options`` / ``build_b2`` / ``select_packs`` / ``build_coverage`` /
``selfcheck_batch`` 接口与 B2 报告文件名（``reports/b2_*.json``），现有测试与
历史产物读取路径不变；新批次请直接使用 ``build_face_batch.py``。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence

import sys

_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))

from tagging import build_face_batch as generic  # noqa: E402
from tagging import face_batches as fb  # noqa: E402
from tagging import script_context as sc  # noqa: E402

SCHEMA_VERSION = generic.SCHEMA_VERSION
BATCH_ID = "b2_top30"
DEFAULT_OUT = Path("reference/tagging_tasks/portrait_face/b2_top30")
B1_PACKS = ("char_010_chen_1", "avg_003_kalts_1", "char_002_amiya_1")
TARGET_PACKS = 30
GENERATOR = "scripts/python/tagging/build_b2_top30.py"

PER_PAGE_DIFFS = generic.PER_PAGE_DIFFS
MIN_CROP_SIDE = generic.MIN_CROP_SIDE
REF_BAND_NOTE = generic.REF_BAND_NOTE
STATE_FIELDS = generic.STATE_FIELDS
PAGE_THUMB_WIDTH = generic.PAGE_THUMB_WIDTH
PAGE_WIDTH = generic.PAGE_WIDTH
PAGE_HEIGHT = generic.PAGE_HEIGHT
CELL_SIZE = generic.CELL_SIZE
COMPARE_ROW = generic.COMPARE_ROW
COMPARE_HEADER = generic.COMPARE_HEADER
COMPARE_FOOTER = generic.COMPARE_FOOTER

B2Error = generic.FaceBatchError
validate_refband_sprites = generic.validate_refband_sprites
_refband_sprite_allowed = generic._refband_sprite_allowed  # noqa: SLF001


@dataclass(frozen=True)
class B2Options:
    layout_path: Path = fb.DEFAULT_LAYOUT
    catalog_path: Path = fb.DEFAULT_CATALOG
    assets_dir: Path = fb.DEFAULT_ASSETS
    out_dir: Path = DEFAULT_OUT
    stories_root: Path = sc.DEFAULT_STORIES
    bgm_catalog_path: Path = sc.DEFAULT_BGM_CATALOG
    target_packs: int = TARGET_PACKS
    exclude_packs: tuple[str, ...] = B1_PACKS
    fixed_time: str | None = None
    render: bool = True
    write_prompts: bool = True


def to_generic_options(options: B2Options | None = None) -> generic.FaceBatchOptions:
    resolved = options or B2Options()
    return generic.FaceBatchOptions(
        batch_name=BATCH_ID,
        layout_path=resolved.layout_path,
        catalog_path=resolved.catalog_path,
        assets_dir=resolved.assets_dir,
        out_dir=resolved.out_dir,
        stories_root=resolved.stories_root,
        bgm_catalog_path=resolved.bgm_catalog_path,
        limit=resolved.target_packs,
        exclude_packs=resolved.exclude_packs,
        exclude_reasons={pack: "b1_done" for pack in resolved.exclude_packs},
        auto_skip_completed=True,
        batch_root=DEFAULT_OUT.parent,
        report_prefix="b2",
        generator=GENERATOR,
        require_full=True,
        fixed_time=resolved.fixed_time,
        render=resolved.render,
        write_prompts=resolved.write_prompts,
    )


def select_packs(
    *,
    options: B2Options,
    catalog: Mapping[str, Any],
    portraits: Mapping[str, Any],
    completed: Mapping[str, str] | None = None,
):
    return generic.select_packs(
        options=to_generic_options(options),
        catalog=catalog,
        portraits=portraits,
        completed=completed,
    )


def build_coverage(entries: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    return generic.build_coverage(entries, batch_id=BATCH_ID)


def build_plan(
    *,
    entries: Sequence[Mapping[str, Any]],
    options: B2Options,
    generated_at: str,
) -> dict[str, Any]:
    return generic.build_plan(
        entries=entries,
        options=to_generic_options(options),
        generated_at=generated_at,
    )


def selfcheck_batch(
    batch_dir: str | Path, *, require_files: bool = True
) -> dict[str, Any]:
    return generic.selfcheck_batch(batch_dir, require_files=require_files)


def build_b2(options: B2Options | None = None) -> dict[str, Any]:
    return generic.build_batch(to_generic_options(options))


def _build_parser():
    import argparse

    parser = argparse.ArgumentParser(
        description="生成 b2_top30 任务包（兼容入口，实现在 build_face_batch）"
    )
    parser.add_argument("--layout", type=Path, default=fb.DEFAULT_LAYOUT)
    parser.add_argument("--catalog", type=Path, default=fb.DEFAULT_CATALOG)
    parser.add_argument("--assets", type=Path, default=fb.DEFAULT_ASSETS)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--stories", type=Path, default=sc.DEFAULT_STORIES)
    parser.add_argument("--bgm-catalog", type=Path, default=sc.DEFAULT_BGM_CATALOG)
    parser.add_argument("--target-packs", type=int, default=TARGET_PACKS)
    parser.add_argument("--fixed-time", default=None)
    parser.add_argument("--no-render", action="store_true")
    parser.add_argument("--no-prompts", action="store_true")
    parser.add_argument("--selfcheck-only", action="store_true")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    import json

    args = _build_parser().parse_args(argv)
    if args.selfcheck_only:
        report = selfcheck_batch(args.out_dir)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1
    options = B2Options(
        layout_path=args.layout,
        catalog_path=args.catalog,
        assets_dir=args.assets,
        out_dir=args.out_dir,
        stories_root=args.stories,
        bgm_catalog_path=args.bgm_catalog,
        target_packs=args.target_packs,
        fixed_time=args.fixed_time,
        render=not args.no_render,
        write_prompts=not args.no_prompts,
    )
    try:
        manifest = build_b2(options)
    except (B2Error, fb.FaceBatchError) as exc:
        print(f"b2 failed: {exc}", file=sys.stderr)
        return 1
    print(
        json.dumps(
            {
                "batchId": manifest["batchId"],
                "packs": manifest["totals"]["packs"],
                "groups": manifest["totals"]["groups"],
                "generatedGroups": manifest["totals"]["generatedGroups"],
                "inheritedGroups": manifest["totals"]["inheritedGroups"],
                "pages": manifest["totals"]["pages"],
                "fullGroupDiffCount": manifest["totals"]["fullGroupDiffCount"],
                "expectedTotal": manifest["totals"]["expectedTotal"],
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
