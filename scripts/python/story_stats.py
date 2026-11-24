"""剧本全库统计 → ``reference/tagging_tasks/stats/story_stats.json``。

只读剧本与映射表；输出仅含计数、id、词频与字符长度，不含任何正文句子。
"""

from __future__ import annotations

from pathlib import Path

import argparse
import json

from arkpipe.index_build import canonical_json
from arkpipe.paths import (
    default_mappings_dir,
    default_sprite_hubs,
    default_stats_path,
    default_stories_dir,
    ensure_dir,
    iso_timestamp,
)
from arkpipe.story_scan import (
    build_stats,
    load_audio_container_keys,
    load_sprite_index,
    load_story_variables,
)


def collect(
    *,
    stories: str | Path,
    mappings: str | Path,
    sprite_hubs: str | Path | None,
    generated_at: str,
    limit: int | None = None,
    top_speakers: int = 50,
    top_chapters: int = 50,
    top_per_chapter: int = 10,
) -> dict[str, object]:
    mappings_dir = Path(mappings)
    return build_stats(
        stories_root=stories,
        sprite_index=load_sprite_index(sprite_hubs),
        variables=load_story_variables(mappings_dir / "story_variables.json"),
        container_keys=load_audio_container_keys(
            mappings_dir / "audio_container_index.json"
        ),
        generated_at=generated_at,
        limit=limit,
        top_speakers=top_speakers,
        top_chapters=top_chapters,
        top_per_chapter=top_per_chapter,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="扫描剧本文本并输出统计")
    parser.add_argument("--stories", default=str(default_stories_dir()))
    parser.add_argument("--mappings", default=str(default_mappings_dir()))
    parser.add_argument("--sprite-hubs", default=str(default_sprite_hubs()))
    parser.add_argument("--out", default=str(default_stats_path()))
    parser.add_argument("--fixed-time", default=None, help="固定时间戳（ISO-8601 或 epoch）")
    parser.add_argument("--limit", type=int, default=None, help="只扫描前 N 个文件")
    parser.add_argument("--top-speakers", type=int, default=50)
    parser.add_argument("--top-chapters", type=int, default=50)
    parser.add_argument("--top-per-chapter", type=int, default=10)
    args = parser.parse_args(argv)

    sprite_hubs = Path(args.sprite_hubs) if Path(args.sprite_hubs).is_file() else None
    stats = collect(
        stories=args.stories,
        mappings=args.mappings,
        sprite_hubs=sprite_hubs,
        generated_at=iso_timestamp(args.fixed_time),
        limit=args.limit,
        top_speakers=args.top_speakers,
        top_chapters=args.top_chapters,
        top_per_chapter=args.top_per_chapter,
    )

    out_path = Path(args.out)
    ensure_dir(out_path.parent)
    payload = canonical_json(stats)
    out_path.write_bytes(payload)

    counts = stats["counts"]
    print(f"story_stats: {out_path} ({len(payload)} B)")
    print(json.dumps(counts, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
