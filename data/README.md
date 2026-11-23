# data/（机器派生索引目录）

本目录只存放 Phase 2 离线管线与人工校对台产出的**纯文本派生数据**。

## 许可

本目录内容适用 **CC BY-NC-SA 4.0**（全文见仓库根目录 [`LICENSE-DATA`](../LICENSE-DATA)）。

## 允许内容

- 剧情节点 ID、素材引用路径、映射关系、统计量、坐标、情绪标签等可复现的派生 JSON。
- `data/overrides/`：人工校对补丁（例如 `characters.override.json`），在索引合并中优先级最高。
- `data/generated/`：管线自动生成的派生索引（默认由脚本写入，人工不直接编辑）。

## 强制红线

- **单文件 ≤ 5 MB**；超限必须拆分或改存 `reference/tagging_work/`（不入库）。
- **零正文**：不得出现剧情台词、旁白、角色卡字段（`first_mes`、`character_book`、`alternate_greetings` 等）。
- **零图片 / 零音频 / 零视频 / 零打包二进制**：本目录只允许 `.json`（以及 `.gitkeep`、说明用 `.md`）。
- **零绝对路径**：不得写入 `C:\...`、`/home/...`、`file://` 等本机路径。
- 不得写入任何官方美术、音频、剧情原文或第三方角色卡/解包产物。

## 白名单与登记

`.gitignore` 仅放行以下路径，其余 `data/**` 一律忽略：

```
/data/**
!/data/.gitkeep
!/data/README.md
!/data/overrides/
!/data/overrides/**
!/data/generated/
!/data/generated/**
```

新增可入库文件时，必须：

1. 在 `.gitignore` 中为该文件或目录补充 `!` 放行规则；
2. 在本文件登记文件名、用途、生成脚本与复现命令；
3. 运行 `pnpm guard`，确认 `data/**` 扩展名、体积、角色卡字段三项检查通过。

## 已登记文件

| 路径 | 用途 | 生成方式 |
| --- | --- | --- |
| `overrides/characters.override.json` | 校对台人工情绪标签补丁 | `node scripts/calibrator/serve.mjs` 页面保存 |
| `generated/*.json` | 后续索引管线派生产物 | `scripts/python/build_index.py` 等脚本 |

> 注：索引产物默认写入 `reference/tagging_work/index/`，只有确认可公开的派生文件才复制到 `data/generated/` 并登记。
