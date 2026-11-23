"""校验 AI 情绪批标结果，并按 pack 断点续传到 ``validated/``。"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any, Literal

import argparse
import json
import os

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from arkpipe.paths import default_work_root, iso_timestamp

EMOTIONS = ("平静", "开心", "微笑", "沉思", "严肃", "惊讶", "生气", "担忧")
Emotion = Literal["平静", "开心", "微笑", "沉思", "严肃", "惊讶", "生气", "担忧"]


class TagCell(BaseModel):
    model_config = ConfigDict(extra="forbid")

    index: Annotated[int, Field(ge=1)]
    emotion: Emotion
    appearance: Annotated[str, Field(max_length=120)]
    confidence: Annotated[float, Field(ge=0, le=1)]
    notes: Annotated[str, Field(max_length=200)] = ""


class TagResultFile(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schemaVersion: Literal[1]
    packId: Annotated[str, Field(min_length=1)]
    cells: list[TagCell]


class ValidatedTagFile(TagResultFile):
    validatedAt: Annotated[str, Field(min_length=1)]


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def discover_manifests(batches_dir: str | Path) -> dict[str, dict[str, Any]]:
    base = Path(batches_dir)
    out: dict[str, dict[str, Any]] = {}
    if not base.is_dir():
        return out
    for path in sorted(base.glob("*/batch_manifest.json"), key=lambda item: item.as_posix()):
        try:
            payload = read_json(path)
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(payload, dict):
            continue
        pack_id = payload.get("packId")
        if isinstance(pack_id, str) and pack_id:
            out[pack_id] = payload
    return out


def manifest_indices(manifest: dict[str, Any]) -> list[int]:
    cells = manifest.get("cells")
    if not isinstance(cells, list):
        return []
    indices: list[int] = []
    for cell in cells:
        if isinstance(cell, dict):
            index = cell.get("index")
            if isinstance(index, int) and not isinstance(index, bool):
                indices.append(index)
    return indices


def _format_errors(error: ValidationError) -> list[str]:
    out: list[str] = []
    for item in error.errors():
        location = ".".join(str(part) for part in item.get("loc", ())) or "<root>"
        out.append(f"{location}: {item.get('msg', '校验失败')}")
    return out


def validate_payload(
    payload: Any, manifest: dict[str, Any]
) -> tuple[TagResultFile | None, list[str]]:
    try:
        parsed = TagResultFile.model_validate(payload)
    except ValidationError as error:
        return None, _format_errors(error)

    errors: list[str] = []
    expected = set(manifest_indices(manifest))
    actual_list = [cell.index for cell in parsed.cells]
    actual = set(actual_list)
    if len(actual_list) != len(actual):
        duplicates = sorted(
            index for index in actual_list if actual_list.count(index) > 1
        )
        errors.append(f"index 重复：{duplicates}")
    missing = sorted(expected - actual)
    extra = sorted(actual - expected)
    if missing:
        errors.append(f"缺少 index：{missing}")
    if extra:
        errors.append(f"多出 index：{extra}")
    return parsed, errors


def _existing_valid(target: Path, pack_id: str, expected: set[int]) -> bool:
    if not target.is_file():
        return False
    try:
        parsed = ValidatedTagFile.model_validate(read_json(target))
    except (OSError, json.JSONDecodeError, ValidationError):
        return False
    if parsed.packId != pack_id:
        return False
    indices = [cell.index for cell in parsed.cells]
    return len(indices) == len(set(indices)) and set(indices) == expected


def _atomic_write(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(text, encoding="utf-8")
    os.replace(temporary, path)


def validate_tag_results(
    *,
    results_dir: str | Path,
    batches_dir: str | Path,
    out_dir: str | Path,
    force: bool = False,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    results_base = Path(results_dir)
    out_base = Path(out_dir)
    manifests = discover_manifests(batches_dir)
    validated_at = iso_timestamp(fixed_time)

    summary: dict[str, Any] = {
        "ok": True,
        "checked": 0,
        "written": 0,
        "skipped": 0,
        "validatedAt": validated_at,
        "failures": [],
        "outputs": [],
    }
    if not results_base.is_dir():
        summary["note"] = "results 目录不存在，无可校验文件"
        return summary

    files = sorted(results_base.rglob("*.json"), key=lambda item: item.as_posix())
    if not files:
        summary["note"] = "results 目录为空，无可校验文件"
        return summary

    for path in files:
        summary["checked"] += 1
        rel = path.as_posix()
        try:
            payload = read_json(path)
        except (OSError, json.JSONDecodeError) as error:
            summary["failures"].append(
                {"file": rel, "packId": None, "errors": [f"无法读取 JSON：{error}"]}
            )
            continue
        if not isinstance(payload, dict):
            summary["failures"].append(
                {"file": rel, "packId": None, "errors": ["顶层必须是对象"]}
            )
            continue

        raw_pack = payload.get("packId")
        pack_id = raw_pack if isinstance(raw_pack, str) else ""
        if not pack_id or pack_id not in manifests:
            summary["failures"].append(
                {
                    "file": rel,
                    "packId": pack_id or None,
                    "errors": [f"packId 不在 batches 中：{pack_id or '<空>'}"],
                }
            )
            continue

        manifest = manifests[pack_id]
        expected = set(manifest_indices(manifest))
        target = out_base / f"{pack_id}.json"
        if not force and _existing_valid(target, pack_id, expected):
            summary["skipped"] += 1
            continue

        parsed, errors = validate_payload(payload, manifest)
        if parsed is None or errors:
            summary["failures"].append(
                {"file": rel, "packId": pack_id, "errors": errors}
            )
            continue

        assert parsed is not None
        output = ValidatedTagFile(
            schemaVersion=parsed.schemaVersion,
            packId=parsed.packId,
            validatedAt=validated_at,
            cells=parsed.cells,
        )
        _atomic_write(target, output.model_dump(mode="json"))
        summary["written"] += 1
        summary["outputs"].append(target.as_posix())

    if summary["failures"]:
        summary["ok"] = False
    return summary


def main(argv: list[str] | None = None) -> int:
    base = default_work_root()
    parser = argparse.ArgumentParser(description="校验情绪批标结果")
    parser.add_argument("--results", default=str(base / "results"))
    parser.add_argument("--batches", default=str(base / "batches"))
    parser.add_argument("--out", default=str(base / "validated"))
    parser.add_argument("--force", action="store_true", help="忽略已有 validated，重新校验")
    parser.add_argument("--fixed-time", default=None, help="固定 validatedAt（ISO-8601）")
    parser.add_argument("--json", action="store_true", help="只输出机器可读 JSON")
    args = parser.parse_args(argv)

    summary = validate_tag_results(
        results_dir=args.results,
        batches_dir=args.batches,
        out_dir=args.out,
        force=args.force,
        fixed_time=args.fixed_time,
    )

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"validate: checked={summary['checked']} written={summary['written']} "
            f"skipped={summary['skipped']} failed={len(summary['failures'])}"
        )
        for failure in summary["failures"]:
            print(f"  FAIL {failure['file']} [{failure['packId'] or '-'}]")
            for message in failure["errors"]:
                print(f"       - {message}")
        if summary.get("note"):
            print(f"  note: {summary['note']}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
