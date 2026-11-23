from __future__ import annotations

from pathlib import Path

import pytest
from PIL import Image

from arkpipe.paths import repo_root
from convert_webp import convert, validate_out


def _make_png(path: Path, size: tuple[int, int] = (64, 64), color=(10, 120, 200, 255)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    image = Image.new("RGBA", size, color)
    image.save(path, format="PNG")
    return path


def test_dry_run_reports_bytes_without_writing(tmp_path):
    src = tmp_path / "src"
    _make_png(src / "a.png")
    _make_png(src / "nested" / "b.png", color=(200, 30, 30, 255))
    out = tmp_path / "out"
    summary = convert(src=src, out=out, quality=80, workers=2, dry_run=True)
    assert summary["files"] == 2
    assert summary["outBytes"] > 0
    assert summary["sourceBytes"] > 0
    assert not out.exists()


def test_out_under_protected_dirs_is_rejected(tmp_path):
    src = tmp_path / "src"
    _make_png(src / "a.png")
    assert validate_out(src, repo_root() / "data" / "webp") is not None
    assert validate_out(src, repo_root() / "src" / "webp") is not None
    assert validate_out(src, src / "inside") is not None
    with pytest.raises(ValueError):
        convert(src=src, out=repo_root() / "data" / "webp", dry_run=True)


def test_real_conversion_keeps_sources_and_skips_existing(tmp_path):
    src = tmp_path / "src"
    first = _make_png(src / "a.png")
    second = _make_png(src / "b" / "b.png", color=(220, 220, 220, 255))
    before = {path: path.read_bytes() for path in (first, second)}
    out = tmp_path / "out"

    summary = convert(src=src, out=out, quality=90, workers=2)
    assert summary["converted"] == 2
    assert summary["errors"] == 0
    produced = sorted(path.suffix for path in out.rglob("*.webp"))
    assert produced == [".webp", ".webp"]
    for path, payload in before.items():
        assert path.read_bytes() == payload
        assert path.exists()

    again = convert(src=src, out=out, quality=90, workers=2)
    assert again["skipped"] == 2
    assert again["converted"] == 0


def test_limit_samples_files(tmp_path):
    src = tmp_path / "src"
    for index in range(4):
        _make_png(src / f"{index}.png", color=(index * 20, 10, 10, 255))
    summary = convert(src=src, out=tmp_path / "out", dry_run=True, limit=2)
    assert summary["files"] == 2
