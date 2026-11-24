# 立绘情绪校对台（Calibrator）

本地只读校对台：把历史批次的拼图与 AI 初标放在同一屏，
人工确认后把情绪补丁原子写入 `data/overrides/characters.override.json`。

> 迁移说明：旧批次默认位于 `reference/_deprecated_tagging_work_202611/batches/`（只读历史），
> 活动任务包在 `reference/tagging_tasks/`。可用环境变量
> `ARK_TAGGING_TASKS_ROOT=reference/tagging_tasks` 覆盖工作根。

## 启动

```powershell
pnpm calibrator
# 等价于
node scripts/calibrator/serve.mjs
# 默认 http://127.0.0.1:4174/（硬编码仅绑定 127.0.0.1）
# CI / 无头：只打印 ready 后保持监听
node scripts/calibrator/serve.mjs --port 4174 --ci
```

## 键位

| 键        | 行为                                                                             |
| --------- | -------------------------------------------------------------------------------- |
| `1`–`8`   | 把当前格情绪设为 `emotionEnum` 对应项（平静/开心/微笑/沉思/严肃/惊讶/生气/担忧） |
| `↑` / `↓` | 上/下一行（按 `cols` 移动当前格）                                                |
| `S`       | 保存当前角色包到 `data/overrides/characters.override.json`                       |
| `D`       | 下载当前角色包的 `{schemaVersion,packId,cells}` JSON                             |

焦点在搜索框/滑块内时快捷键不生效。左侧两个复选框分别是「仅低置信度」「仅未校对」，
另有文本搜索。保存成功后页面会提示重跑 `verify_index`。

## 数据流

```
prepare_tagging_batches.py
        │  batches/<packId>/batch_manifest.json + sheet.png
        ▼
scripts/calibrator/serve.mjs
        │  GET /api/state       合并 batches + results/*.json + data/overrides
        │  GET /api/sheet/<id> 只读 sheet.png
        ▼
浏览器（index.html + app.js）
        │  POST /api/override  { packId, cells:[{index,emotion,confidence?}] }
        ▼
data/overrides/characters.override.json   ← 临时文件 + rename 原子写
        │
        ▼
build_index.py / verify_index.py 按「自动基准 < AI 初标 < 人工 override」合并
```

- `results/` 由多模态 Agent 产出；`validated/` 是 `validate_tag_results.py` 的校验结果。
- `data/overrides/` 的文档结构固定为
  `{schemaVersion, updatedAt, overrides:[{packId,cells:[{index,emotion,confidence?,source:"human"}]}]}`；
  写入时保留其他 `packId`。
- **override 仅存情绪与置信度，不存 AI 外观描述**：`appearance` / `notes` 只在
  `GET /api/state` 里从 `results/` 读取用于展示，`POST` 会被静默剥离（响应 `stripped`
  列出被丢弃的字段名），绝不落盘进 `data/`。
- 单文件上限 5 MB；`Content-Type` 不是 `application/json` 时直接拒绝。

## 安全边界

- 服务器硬编码绑定 `127.0.0.1`，不提供 `--host`，不接受外部连接。
- 所有路由响应 `Cache-Control: no-store`。
- `GET /api/sheet/:packId` 只允许 `[A-Za-z0-9._-]`，并用 `path.relative` 校验必须落在
  当前 `WORK_ROOT/batches/` 前缀内，防路径穿越。
- 写盘只发生在 `data/overrides/characters.override.json`；临时文件与目标同目录，
  `rename` 原子替换。绝不写 `reference/game_assets/`、`src/`、`docs/`、`tests/`。
- 不启动浏览器、不下载内核、不依赖 Playwright；纯 Node 内置模块 + 原生 DOM。
- 本目录只用于本地开发，不进入 `dist/`，也不参与扩展构建。
