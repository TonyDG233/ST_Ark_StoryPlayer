# Python 管线（Phase 2 预留）

本目录仅占位，Phase 1 不包含任何实际脚本。

计划用途：离线读取 `reference/game_assets/` 约 7.68 GiB（8,250,224,264 字节）的解包素材，生成资产清单、剧情索引与映射表。

```powershell
uv sync
uv run pytest
```

约束：

- 严禁把产出数据写进仓库；中间产物放 `data/`（默认被忽略；仅 `.gitkeep`、`README.md` 与显式白名单文件入库）或 `reference/`。
- 不得复制官方美术/音频/剧情文本进 `data/` 以外的版本化目录。
- 项目使用 `uv` 管理虚拟环境，`.venv/` 与 `.uv/` 已在 `.gitignore` 中。
