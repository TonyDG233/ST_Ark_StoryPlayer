"""``bg_location_stats`` 的合成数据测试（不读取 ``reference/``）。"""

from __future__ import annotations

from pathlib import Path

import json

from arkpipe.paths import iso_timestamp
from bg_location_stats import (
    MAX_TOKEN_CHARS,
    collect,
    describe_query,
    load_background_paths,
    load_container_basenames,
    query_alias,
)

FIXED_TIME = "2026-11-23T00:00:00Z"


def _stories(tmp_path: Path, files: dict[str, str]) -> Path:
    root = tmp_path / "stories"
    for rel, text in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    return root


def _collect(tmp_path: Path, files: dict[str, str], **kwargs: object) -> dict:
    return collect(
        stories=_stories(tmp_path, files),
        generated_at=iso_timestamp(FIXED_TIME),
        **kwargs,
    )


def _background(data: dict, bg_id: str) -> dict:
    return next(item for item in data["backgrounds"] if item["bgId"] == bg_id)


def test_window_hit_and_story_count(tmp_path: Path) -> None:
    data = _collect(
        tmp_path,
        {
            "act1/st01.txt": (
                '[Background(image="bg_a")]\n'
                + "旁白一行。\n" * 5
                + "切城正在燃烧。\n"
            )
        },
    )
    entry = _background(data, "bg_a")
    tokens = {item["token"]: item["count"] for item in entry["tokens"]}
    assert entry["stories"] == 1
    assert tokens["切城"] >= 1
    assert data["aliasIndex"]["切城"][0]["bgId"] == "bg_a"


def test_window_includes_exactly_twelve_lines(tmp_path: Path) -> None:
    lines = ["切城在远方。"]
    lines += ["无意义的旁白内容。"] * 11
    lines.append('[Background(image="bg_a")]')
    lines += ["无意义的旁白内容。"] * 11
    lines.append("切尔诺伯格的天际线。")
    lines.append("龙门在更远处。")
    data = _collect(tmp_path, {"act1/st01.txt": "\n".join(lines) + "\n"})
    entry = _background(data, "bg_a")
    tokens = {item["token"] for item in entry["tokens"]}
    # 指令位于第 12 行：上下各 12 行命中，第 13 行之后不命中。
    assert "切城" in tokens
    assert "切尔诺伯格" in tokens
    assert "龙门" not in tokens


def test_alias_case_insensitive(tmp_path: Path) -> None:
    data = _collect(
        tmp_path,
        {"act1/st01.txt": '[Background(image="bg_a")]\nCHERN 附近。\n'},
        aliases=("Chern", "切城"),
    )
    tokens = {item["token"]: item["count"] for item in _background(data, "bg_a")["tokens"]}
    assert tokens["chern"] == 1


def test_stable_ordering(tmp_path: Path) -> None:
    files = {
        "act1/st01.txt": (
            '[Background(image="bg_b")]\n切城 切城 切城\n' + "旁白。\n" * 3
        ),
        "act1/st02.txt": '[Background(image="bg_a")]\n切城\n',
    }
    first = _collect(tmp_path, files)
    second = _collect(tmp_path, files)
    assert first == second
    ids = [item["bgId"] for item in first["backgrounds"]]
    assert ids == sorted(ids)
    for entry in first["backgrounds"]:
        keys = [(-item["count"], item["token"]) for item in entry["tokens"]]
        assert keys == sorted(keys)


def test_no_match_returns_nearest(tmp_path: Path) -> None:
    data = _collect(
        tmp_path,
        {"act1/st01.txt": '[Background(image="bg_a")]\n切城正在燃烧。\n'},
    )
    result = query_alias(data["aliasIndex"], "切成")
    assert result["matched"] is False
    assert result["matches"] == []
    assert 0 < len(result["nearest"]) <= 3
    assert "切城" in result["nearest"]


def test_output_contains_no_sentences(tmp_path: Path) -> None:
    long_line = "这是一整句非常漫长的旁白，用来确认输出里不会出现句子原文。"
    data = _collect(
        tmp_path,
        {"act1/st01.txt": f'[Background(image="bg_a")]\n{long_line}\n切城。\n'},
    )
    for entry in data["backgrounds"]:
        for item in entry["tokens"]:
            token = item["token"]
            assert 0 < len(token) <= MAX_TOKEN_CHARS
            assert not any(char.isspace() for char in token)
    for token in data["aliasIndex"]:
        assert 0 < len(token) <= MAX_TOKEN_CHARS
        assert not any(char.isspace() for char in token)


def test_query_resolves_path_and_existence(tmp_path: Path) -> None:
    assets = tmp_path / "game_assets"
    target = assets / "4_visual_assets" / "bg" / "x" / "S_bg_a.png"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"png")
    index_path = tmp_path / "backgrounds.json"
    index_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "backgrounds": [
                    {
                        "id": "bg_a",
                        "path": "4_visual_assets/bg/x/S_bg_a.png",
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    containers_path = tmp_path / "avg_container_index.json"
    containers_path.write_text(
        json.dumps({"dyn/avg/x/S_bg_a.png": {"bundle": "x.ab", "path_id": 1}}),
        encoding="utf-8",
    )
    result = query_alias({"bg_a": [{"bgId": "bg_a", "count": 2}]}, "bg_a")
    described = describe_query(
        result,
        load_background_paths(index_path),
        load_container_basenames(containers_path),
        assets,
    )
    row = described["matches"][0]
    assert row["path"] == "4_visual_assets/bg/x/S_bg_a.png"
    assert row["exists"] is True
    assert row["inContainer"] is True
