"""PNG → WebP 转码（只读源目录，产物必须落在版本化目录之外）。

安全边界：

- 拒绝把 ``--out`` 指到 ``data/``、``docs/``、``tests/``、``src/``、``scripts/``、
  ``dist/`` 或 ``reference/game_assets/``；
- 拒绝 ``--out`` 等于/位于 ``--src`` 之内（避免覆盖源文件）；
- 永不删除源文件。
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path

import argparse
import sys

from PIL import Image

from arkpipe.paths import repo_root

FORBIDDEN_OUT_DIRS = ("data", "docs", "tests", "src", "scripts", "dist")
FORBIDDEN_ABS_DIRS = (Path("reference") / "game_assets",)


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def validate_out(src: str | Path, out: str | Path) -> str | None:
    """返回错误信息；``None`` 表示允许。"""
    src_path = Path(src).resolve()
    out_path = Path(out).resolve()
    if not src_path.is_dir():
        return f"--src 不是目录：{src_path}"
    if out_path == src_path or _is_within(out_path, src_path):
        return "--out 不能等于或位于 --src 之内（源文件只读）"
    root = repo_root().resolve()
    if _is_within(out_path, root):
        relative = out_path.relative_to(root)
        head = relative.parts[0] if relative.parts else ""
        if head in FORBIDDEN_OUT_DIRS:
            return f"--out 落在受保护的版本化目录：{head}/"
        for forbidden in FORBIDDEN_ABS_DIRS:
            if _is_within(out_path, root / forbidden):
                return f"--out 落在只读素材目录：{forbidden.as_posix()}/"
    return None


def list_pngs(src: str | Path) -> list[Path]:
    base = Path(src)
    files = [p for p in base.rglob("*") if p.is_file() and p.suffix.lower() == ".png"]
    return sorted(files, key=lambda p: p.relative_to(base).as_posix().lower())


def target_path(src: str | Path, out: str | Path, file: Path) -> Path:
    relative = file.relative_to(Path(src))
    return (Path(out) / relative).with_suffix(".webp")


def _convert_one(
    file: Path, src: str | Path, out: str | Path, quality: int, dry_run: bool
) -> dict[str, object]:
    source_bytes = file.stat().st_size
    result: dict[str, object] = {
        "source": file.relative_to(Path(src)).as_posix(),
        "sourceBytes": source_bytes,
        "outBytes": 0,
        "skipped": False,
        "error": None,
    }
    destination = target_path(src, out, file)
    if not dry_run and destination.exists():
        result["skipped"] = True
        result["outBytes"] = destination.stat().st_size
        return result
    try:
        with Image.open(file) as image:
            image.load()
            if dry_run:
                buffer = BytesIO()
                image.save(buffer, format="WEBP", quality=quality, method=4)
                result["outBytes"] = buffer.tell()
            else:
                destination.parent.mkdir(parents=True, exist_ok=True)
                image.save(destination, format="WEBP", quality=quality, method=4)
                result["outBytes"] = destination.stat().st_size
    except Exception as exc:  # noqa: BLE001 - 单文件失败不阻断整批
        result["error"] = f"{type(exc).__name__}: {exc}"
        result["outBytes"] = 0
    return result


def convert(
    *,
    src: str | Path,
    out: str | Path,
    quality: int = 80,
    workers: int = 4,
    dry_run: bool = False,
    limit: int | None = None,
) -> dict[str, object]:
    problem = validate_out(src, out)
    if problem is not None:
        raise ValueError(problem)
    files = list_pngs(src)
    if limit is not None:
        files = files[: max(limit, 0)]
    total = len(files)

    results: list[dict[str, object]] = []
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = [
            pool.submit(_convert_one, file, src, out, quality, dry_run) for file in files
        ]
        for future in futures:
            results.append(future.result())

    source_total = sum(int(item["sourceBytes"]) for item in results)
    out_total = sum(int(item["outBytes"]) for item in results if not item["skipped"])
    skipped = sum(1 for item in results if item["skipped"])
    errors = [item for item in results if item["error"]]
    ratio = (out_total / source_total) if source_total else 0.0

    return {
        "src": str(Path(src).resolve()),
        "out": str(Path(out).resolve()),
        "quality": quality,
        "dryRun": dry_run,
        "workers": workers,
        "files": total,
        "converted": total - skipped - len(errors),
        "skipped": skipped,
        "errors": len(errors),
        "sourceBytes": source_total,
        "outBytes": out_total,
        "ratio": round(ratio, 4),
        "errorSamples": [
            {"source": item["source"], "error": item["error"]} for item in errors[:5]
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PNG → WebP 离线转码")
    parser.add_argument("--src", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--quality", type=int, choices=(80, 90), default=80)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--dry-run", action="store_true", help="只统计体积，不写盘")
    parser.add_argument("--limit", type=int, default=None, help="抽样上限")
    args = parser.parse_args(argv)

    try:
        summary = convert(
            src=args.src,
            out=args.out,
            quality=args.quality,
            workers=args.workers,
            dry_run=args.dry_run,
            limit=args.limit,
        )
    except ValueError as exc:
        print(f"convert_webp: {exc}", file=sys.stderr)
        return 2

    print(
        "convert_webp: "
        f"{summary['files']} png, converted={summary['converted']}, "
        f"skipped={summary['skipped']}, errors={summary['errors']}, "
        f"{summary['sourceBytes']} → {summary['outBytes']} B "
        f"({summary['ratio'] * 100:.1f}%)"
    )
    for sample in summary["errorSamples"]:  # type: ignore[union-attr]
        print(f"  ! {sample['source']}: {sample['error']}")
    return 0 if summary["errors"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
