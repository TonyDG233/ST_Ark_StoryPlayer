"""背景批标结果校验器（严格对齐主线 src/core/data/catalogs.ts BackgroundSemanticFieldsSchema）。"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
from typing import Any, Mapping, Sequence

SETTINGS_ENUM = frozenset({"indoor", "outdoor"})
TIME_OF_DAY_ENUM = frozenset({"day", "night", "dusk", "dawn"})
# 禁止把剧本文本对话直接抄进语义字段
DIALOGUE_QUOTE_RE = re.compile(r"[「」『』“”]")


def validate_bg_item(item: Mapping[str, Any]) -> list[str]:
    errors: list[str] = []
    bg_id = item.get("id")
    if not isinstance(bg_id, str) or not bg_id.strip():
        errors.append("id 必须是非空字符串")

    label = item.get("label")
    if not isinstance(label, str) or not (3 <= len(label.strip()) <= 32):
        errors.append("label 必须是 3–32 字中文短标签")
    elif DIALOGUE_QUOTE_RE.search(label):
        errors.append("label 禁止包含剧情对话引号")

    region = item.get("region")
    if not isinstance(region, str) or not region.strip():
        errors.append("region 必须是非空字符串（无明确地域写 通用）")

    setting = item.get("setting")
    if setting not in SETTINGS_ENUM:
        errors.append(f"setting 必须是 indoor 或 outdoor，当前={setting!r}")

    indoor = item.get("indoor")
    if not isinstance(indoor, bool):
        errors.append("indoor 必须是布尔值")
    elif setting in SETTINGS_ENUM and indoor != (setting == "indoor"):
        errors.append(f"indoor({indoor}) 与 setting({setting}) 矛盾")

    tod = item.get("timeOfDay")
    if tod not in TIME_OF_DAY_ENUM:
        errors.append(f"timeOfDay 必须是 {sorted(TIME_OF_DAY_ENUM)}，当前={tod!r}")

    kws = item.get("keywords")
    if not isinstance(kws, list) or not (3 <= len(kws) <= 12):
        errors.append("keywords 必须是 3–12 个非空字符串数组")
    else:
        seen: set[str] = set()
        for kw in kws:
            if not isinstance(kw, str) or not kw.strip():
                errors.append("keywords 含空项或非字符串")
                break
            k = kw.strip()
            if k in seen:
                errors.append(f"keywords 含重复项：{k}")
                break
            if DIALOGUE_QUOTE_RE.search(k):
                errors.append(f"keywords 含剧情对话引号：{k}")
                break
            seen.add(k)

    summary = item.get("summary")
    if summary is not None:
        if not isinstance(summary, str) or not summary.strip():
            errors.append("summary 若提供必须是非空字符串")
        elif DIALOGUE_QUOTE_RE.search(summary):
            errors.append("summary 禁止包含剧情对话引号")

    conf = item.get("confidence")
    if isinstance(conf, bool) or not isinstance(conf, (int, float)) or not (0.70 <= float(conf) <= 1.0):
        errors.append(f"confidence 必须在 [0.70, 1.0] 之间，当前={conf!r}")

    return errors


def validate_bg_page(manifest: Mapping[str, Any], result: Mapping[str, Any]) -> list[str]:
    errors: list[str] = []
    if result.get("pageKey") != manifest.get("pageKey"):
        errors.append(f"pageKey 不一致：{result.get('pageKey')} != {manifest.get('pageKey')}")
    expected = list(manifest.get("expectedIds") or [])
    items = result.get("items")
    if not isinstance(items, list):
        return [*errors, "items 必须是数组"]

    actual_ids: list[str] = []
    seen: set[str] = set()
    for idx, it in enumerate(items):
        if not isinstance(it, Mapping):
            errors.append(f"items[{idx}] 不是对象")
            continue
        item_id = str(it.get("id") or "")
        if item_id in seen:
            errors.append(f"重复 id：{item_id}")
        seen.add(item_id)
        actual_ids.append(item_id)
        for err in validate_bg_item(it):
            errors.append(f"{item_id or f'items[{idx}]'}: {err}")

    missing = [i for i in expected if i not in seen]
    extra = [i for i in actual_ids if i not in set(expected)]
    if missing:
        errors.append(f"缺失 expectedIds：{missing}")
    if extra:
        errors.append(f"多余非预期 id：{extra}")
    return errors


def validate_bg_batch(batch_dir: str | Path) -> dict[str, Any]:
    base = Path(batch_dir)
    pages_dir = base / "pages"
    results_dir = base / "results"
    manifests = sorted(pages_dir.glob("*.manifest.json"), key=lambda p: p.name)
    passed = 0
    failed = 0
    failures: list[dict[str, Any]] = []
    total_items = 0

    for mf in manifests:
        manifest = json.loads(mf.read_text(encoding="utf-8"))
        page_name = mf.name.replace(".manifest.json", ".json")
        res_path = results_dir / page_name
        if not res_path.is_file():
            failed += 1
            failures.append({"pageKey": manifest.get("pageKey"), "errors": [f"缺少结果文件：{res_path.name}"]})
            continue
        try:
            result = json.loads(res_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            failed += 1
            failures.append({"pageKey": manifest.get("pageKey"), "errors": [f"JSON 解析失败：{exc}"]})
            continue
        errs = validate_bg_page(manifest, result)
        if errs:
            failed += 1
            failures.append({"pageKey": manifest.get("pageKey"), "errors": errs})
        else:
            passed += 1
            total_items += len(result.get("items") or [])

    return {
        "batchDir": str(base),
        "pages": len(manifests),
        "pass": passed,
        "fail": failed,
        "items": total_items,
        "ok": len(manifests) > 0 and failed == 0,
        "failures": failures,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验背景语义打标批次页面结果")
    parser.add_argument("--batch", required=True, help="背景批次目录，如 reference/tagging_tasks/bg/bg_b1_top150")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args(argv)
    summary = validate_bg_batch(args.batch)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(
            f"validate bg pages: pages={summary['pages']} pass={summary['pass']} "
            f"fail={summary['fail']} items={summary['items']} ok={summary['ok']}"
        )
        for f in summary["failures"]:
            print(f"  FAIL {f['pageKey']}: {'; '.join(f['errors'][:4])}")
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
