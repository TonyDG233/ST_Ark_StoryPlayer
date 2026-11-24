"""三层合并 → ``reference/tagging_tasks/index/*.json``（契约 + provenance）。"""

from __future__ import annotations

from pathlib import Path

import argparse

from arkpipe.index_build import (
    build_index,
    load_mappings_paths,
    load_stats,
    write_files,
)
from arkpipe.paths import (
    default_batches_dir,
    default_bg_manifest,
    default_index_dir,
    default_mappings_dir,
    default_overrides_dir,
    default_results_dir,
    default_sprite_hubs,
    default_stats_path,
    ensure_dir,
    iso_timestamp,
    sha256_hex,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="构建 data/*.json 契约索引")
    parser.add_argument("--stats", default=str(default_stats_path()))
    parser.add_argument("--mappings", default=str(default_mappings_dir()))
    parser.add_argument("--sprite-hubs", default=str(default_sprite_hubs()))
    parser.add_argument("--bg-manifest", default=str(default_bg_manifest()))
    parser.add_argument("--results", default=str(default_results_dir()), help="AI 批标结果目录")
    parser.add_argument(
        "--tag-results",
        default=None,
        help="AI 批标结果目录（同 --results，优先于 --results）",
    )
    parser.add_argument("--batches", default=str(default_batches_dir()), help="批标拼图批次目录")
    parser.add_argument("--overrides", default=str(default_overrides_dir()))
    parser.add_argument("--out", default=str(default_index_dir()))
    parser.add_argument("--fixed-time", default=None, help="固定 indexBuiltAt（ISO-8601）")
    parser.add_argument("--baseline-res-version", default="26-09-13-15-28-10-30688348")
    args = parser.parse_args(argv)

    stats_path = Path(args.stats)
    if not stats_path.is_file():
        raise SystemExit(f"stats 不存在，请先运行 story_stats.py：{stats_path}")

    variables_path, containers_path = load_mappings_paths(args.mappings)
    sprite_hubs = Path(args.sprite_hubs)
    bg_manifest = Path(args.bg_manifest)
    results_dir = Path(args.tag_results or args.results)
    batches_dir = Path(args.batches)
    overrides_dir = Path(args.overrides)

    files = build_index(
        stats=load_stats(stats_path),
        sprite_hubs_path=sprite_hubs if sprite_hubs.is_file() else None,
        variables_path=variables_path,
        container_index_path=containers_path,
        bg_manifest_path=bg_manifest if bg_manifest.is_file() else None,
        results_dir=results_dir if results_dir.is_dir() else None,
        overrides_dir=overrides_dir if overrides_dir.is_dir() else None,
        batches_dir=batches_dir if batches_dir.is_dir() else None,
        index_built_at=iso_timestamp(args.fixed_time),
        baseline_res_version=args.baseline_res_version,
    )
    out_dir = ensure_dir(args.out)
    written = write_files(out_dir, files)
    print(f"build_index: {out_dir}")
    for path in written:
        payload = path.read_bytes()
        print(f"  {path.name:<22} {len(payload):>9} B  {sha256_hex(payload)[:16]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
