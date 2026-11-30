#!/usr/bin/env python3
"""生成世界书低置信度多形态争议可视化拍板拼图（RGB + [alpha] 严格去背）。

输出：
  - reference/tagging_tasks/worldbook/worldbook_low_conf_review.png
  - reference/tagging_tasks/worldbook/worldbook_low_conf_review_legend.md（编号与中文详表对照）
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_pose_batch import _build_char_dir_cache, _resolve_group_sprite_files  # noqa: E402
from parse_worldbook_meta import ROOT_DIR  # noqa: E402

COMPOSER_MJS = Path(__file__).resolve().parent / "_compose_worldbook_review.mjs"
DEFAULT_CHARS_ROOT = ROOT_DIR / "reference" / "game_assets" / "4_visual_assets" / "characters"
DEFAULT_LAYOUTS_PATH = ROOT_DIR / "data" / "generated" / "portrait_layouts.json"
DEFAULT_STATES_PATH = ROOT_DIR / "data" / "overrides" / "character_states.json"
DEFAULT_OUT_PNG = ROOT_DIR / "reference" / "tagging_tasks" / "worldbook" / "worldbook_low_conf_review.png"
DEFAULT_OUT_LEGEND = (
    ROOT_DIR / "reference" / "tagging_tasks" / "worldbook" / "worldbook_low_conf_review_legend.md"
)

# 全部低置信度多包争议与视觉待拍板分组（同组连续排列、同色顶栏便于 2 分钟目视拍板）
DISPUTE_GROUPS: list[dict[str, Any]] = [
    {
        "title": "塔露拉多形态（wb:39 斗士 / wb:270 黑蛇 / wb:855 新整合运动）",
        "wbShort": "WB39/270/855 TALULAH",
        "barBg": [48, 26, 36],
        "packs": [
            ("avg_npc_078", "DOUSHI? 初期黑红披风"),
            ("char_011_talula_1", "HEISHE? 常规黑金长裙"),
            ("avg_npc_2247_1", "XINZH? 十七章战裙"),
            ("avg_npc_1968_1", "辞岁行灰黑便装长裙"),
        ],
    },
    {
        "title": "阿米娅幼年 & 炉芯终曲（wb:368 幼年 / wb:369 炉芯终曲）",
        "wbShort": "WB368/369 AMIYA",
        "barBg": [24, 42, 56],
        "packs": [
            ("avg_npc_1295_1", "YOUNIAN? 巴别塔幼年白裙"),
            ("avg_npc_051", "YOUNIAN? 幼年白吊带短裙"),
            ("avg_npc_394_1", "FB 主线常服第十章"),
            ("avg_npc_1980_1", "白裙持黑剑升变装"),
            ("avg_npc_6666_1", "白纱长裙异象态"),
        ],
    },
    {
        "title": "费德里科幼年（wb:393）+ 爱布拉娜领袖（wb:1011）",
        "wbShort": "WB393 EXCU / WB1011 EBLANA",
        "barBg": [30, 44, 34],
        "packs": [
            ("avg_npc_1118_1", "WB393? 幼年黑衣短裤"),
            ("avg_npc_1119_1", "WB393? 少年黑大衣"),
            ("avg_npc_722_1", "WB1011 爱布拉娜领袖"),
            ("avg_450_necras_1", "死芒常规对比"),
        ],
    },
    {
        "title": "特雷西斯内战（wb:390）+ 孽茨雷/食腐者之王（wb:314 / wb:424）",
        "wbShort": "WB390 THERESIS / WB314+424",
        "barBg": [52, 34, 24],
        "packs": [
            ("avg_npc_1297_1", "WB390? 黑银重甲战装"),
            ("avg_npc_1724_1", "WB390? 十五章战损甲"),
            ("avg_npc_1339_1", "WB314? 孽茨雷"),
            ("avg_npc_420_1", "WB424? 食腐者之王老者"),
        ],
    },
    {
        "title": "克莱门莎执政官（wb:1020）+ 真理成年（wb:858）+ 霜星雪原（wb:934）",
        "wbShort": "WB1020 / WB858 / WB934",
        "barBg": [38, 30, 56],
        "packs": [
            ("avg_npc_1382_1", "WB1020? 生路礼服"),
            ("avg_4231_clemnt_1", "WB1020 干员常规"),
            ("avg_npc_2156_1", "WB858? 真理成年深蓝裙"),
            ("char_195_glassb_2", "WB858 真理换装对比"),
            ("char_1505_frstar_1", "WB934 霜星常服"),
            ("avg_1505_frstar_1", "WB934 十四章制服幻想"),
        ],
    },
    {
        "title": "米格鲁无畏（wb:964）+ 玛恩纳远路（wb:617）",
        "wbShort": "WB964 BEAGLE / WB617 MLYNAR",
        "barBg": [28, 46, 52],
        "packs": [
            ("avg_npc_2321_1", "WB964? 红黑重装护盾"),
            ("avg_122_beagle_1", "WB964 米格鲁常规"),
            ("avg_4064_mlynar_1", "WB617 玛恩纳常规"),
            ("avg_npc_108", "WB617? 早期黑大衣"),
        ],
    },
    {
        "title": "博士（wb:50/172）+ “歧法”（wb:742）+ 罗德岛隐秘队（wb:940）",
        "wbShort": "WB50 DOC / WB742 / WB940",
        "barBg": [44, 42, 24],
        "packs": [
            ("avg_npc_048", "WB50/172 博士兜帽"),
            ("avg_npc_1360_1", "WB50/172 预言家"),
            ("avg_npc_1777_1", "WB742? 牧首"),
            ("avg_npc_1778_1", "WB742? 圣徒"),
            ("avg_4215_buddyc_1", "WB940? 政宗"),
            ("avg_4215_buddyd_1", "WB940? 义经"),
        ],
    },
    {
        "title": "大女妖（wb:422）+ 通用池待审（wb:209 可萝尔 / wb:635 加西亚 / wb:857 战争术师）+ 费奥多尔（wb:838）",
        "wbShort": "WB422/209/635/857/838",
        "barBg": [34, 34, 46],
        "packs": [
            ("avg_npc_1071_1", "WB422 大女妖/菈玛莲"),
            ("avg_npc_003", "WB209 可萝尔"),
            ("avg_npc_452_1", "WB635 加西亚/大副"),
            ("avg_npc_2237_1", "WB857 战争术师"),
            ("avg_npc_2155_1", "WB838 费奥多尔皇帝"),
        ],
    },
]


def build_review_sheet(
    chars_root: Path = DEFAULT_CHARS_ROOT,
    layouts_path: Path = DEFAULT_LAYOUTS_PATH,
    states_path: Path = DEFAULT_STATES_PATH,
    out_png: Path = DEFAULT_OUT_PNG,
    out_legend: Path = DEFAULT_OUT_LEGEND,
) -> dict[str, Any]:
    layouts_doc = json.loads(layouts_path.read_text(encoding="utf-8"))
    portraits = layouts_doc.get("portraits") or {}
    portraits_lower = {k.lower(): v for k, v in portraits.items()}
    states_packs = (json.loads(states_path.read_text(encoding="utf-8"))).get("packs") or {}
    char_dirs = _build_char_dir_cache(chars_root)
    dir_png_cache: dict[str, dict[str, Path]] = {}

    cols = 6
    cells: list[dict[str, Any] | None] = []
    legend_rows: list[dict[str, Any]] = []
    cell_no = 0

    for group in DISPUTE_GROUPS:
        row_cells: list[dict[str, Any] | None] = []
        for pack_id, short_desc in group["packs"]:
            cell_no += 1
            layout = portraits.get(pack_id) or portraits_lower.get(pack_id.lower())
            resolved = _resolve_group_sprite_files(
                pack_id=pack_id,
                group_index=0,
                layout=layout,
                char_dirs=char_dirs,
                dir_png_cache=dir_png_cache,
            )
            state_label = (states_packs.get(pack_id) or {}).get("stateLabel") or "—"
            line1 = f"#{cell_no:02d} {group['wbShort'][:24]}"
            line2 = pack_id[:28]
            row_cells.append(
                {
                    "rgbPath": resolved["rgbPath"],
                    "alphaPath": resolved["alphaPath"],
                    "bbox": resolved["bbox"],
                    "line1": line1,
                    "line2": line2,
                    "barBg": group["barBg"],
                    "placeholderText": None if resolved["rgbPath"] else "ONLINE-ONLY",
                }
            )
            legend_rows.append(
                {
                    "num": f"#{cell_no:02d}",
                    "group": group["title"],
                    "packId": pack_id,
                    "stateLabel": state_label,
                    "note": short_desc,
                    "hasLocalPng": bool(resolved["rgbPath"]),
                    "hasAlpha": bool(resolved["alphaPath"]),
                }
            )
        # 每组独占一行（不足 6 列补空格，视觉分组一目了然）
        while len(row_cells) < cols:
            row_cells.append(None)
        cells.extend(row_cells[:cols])

    rows = len(DISPUTE_GROUPS)
    job = {
        "outPath": str(out_png.resolve()),
        "cols": cols,
        "rows": rows,
        "cellW": 360,
        "cellH": 430,
        "headerH": 52,
        "cells": cells,
    }
    proc = subprocess.run(
        ["node", str(COMPOSER_MJS)],
        input=json.dumps(job, ensure_ascii=False),
        text=True,
        capture_output=True,
        check=True,
    )
    res = json.loads(proc.stdout.strip())

    # 同步生成中文编号对照表（供快速对照编号与中文 stateLabel）
    legend_lines = [
        "# 低置信度多形态争议可视化拍板拼图编号对照表",
        "",
        f"- 拼图路径：`{out_png.relative_to(ROOT_DIR)}`（{res['width']}×{res['height']} px，共 {cell_no} 个候选格位，每行对应 1 组争议）",
        "- 补充说明：塔露拉另有线上干员包 `avg_4247_oxi_1`（`portrait_layouts.json` online-only，本地无 PNG 未入图）。",
        "",
        "| 编号 | 争议分组 | 候选 `packId` | 仓库 `stateLabel` | 拍板提示 | 合成通道 |",
        "| :---: | --- | --- | --- | --- | :---: |",
    ]
    for r in legend_rows:
        ch = "RGB+alpha" if r["hasAlpha"] else ("RGBA" if r["hasLocalPng"] else "online-only")
        legend_lines.append(
            f"| `{r['num']}` | {r['group']} | `{r['packId']}` | {r['stateLabel']} | {r['note']} | {ch} |"
        )
    out_legend.parent.mkdir(parents=True, exist_ok=True)
    out_legend.write_text("\n".join(legend_lines) + "\n", encoding="utf-8")
    return {"image": res, "cellCount": cell_no, "legendPath": str(out_legend)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成世界书低置信度多形态争议可视化拍板拼图。")
    parser.add_argument("--out-png", type=Path, default=DEFAULT_OUT_PNG)
    parser.add_argument("--out-legend", type=Path, default=DEFAULT_OUT_LEGEND)
    args = parser.parse_args(argv)
    info = build_review_sheet(out_png=args.out_png, out_legend=args.out_legend)
    print(
        f"[build_worldbook_review_sheet] ok: {info['cellCount']} cells -> "
        f"{info['image']['outPath']} ({info['image']['width']}x{info['image']['height']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
