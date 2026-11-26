# ARK 全资产本地 Web 人工审查台（Calibrator v2）

纯 Python 3 标准库零依赖启动、零前端构建的统一本地 Web 人工终审台。兼容角色人名、多形态/4D 状态、立绘表情差分以及背景/CG/BGM/SFX 全资产语义人工抽检与纠偏。

## 一键启动

```bash
# Linux / WSL2 / macOS（纯 Python 标准库，零依赖）
python3 scripts/calibrator/server.py

# Windows PowerShell
python scripts/calibrator/server.py

# 或兼容旧命令
pnpm calibrator
```

默认监听：`http://127.0.0.1:4174/`（硬编码仅绑定回环地址 `127.0.0.1`）。
支持参数：
- `--port 4174`：自定义端口（`--port 0` 随机端口用于自动化测试）
- `--root <path>`：覆盖仓库根目录
- `--tagging-root <path>`：覆盖 `reference/tagging_tasks` 目录
- `--ci`：无头/CI 模式（只打印 `[calibrator] ready http://127.0.0.1:<port>`）

## 四大审阅 Tab

1. **Tab 1 — 人名与初始立绘终审（spec §1.6）**
   - 浏览器 `<canvas>` 实时合成 RGB + `[alpha]` 去背全身图与紧裁放大面部图；
   - 展示剧本频次、出场章节、全部 `observedSpeakers` 频次标签（点击可一键填入）；
   - 支持人工三选一：**具名入表** / **通用原型 (`generic` + `archetypeTags`)** / **非立绘 (`nonCharacter` + `assetKind`)**；
   - 原子写入 `data/overrides/character_names.json`（保留所有既有条目，自动标 `reviewStatus: "verified"`）。
2. **Tab 2 — 角色多形态 / 4D 状态审阅**
   - 支持切换「**多包实体**（220 实体 / 跨 pack 异格·换装·早年·战损）」与「**同包多组**（206 包 / 同 pack `$1/$2/$3` 4D 状态）」；
   - 并排展示全部形态去背全身图，直观编辑 `packRole` / `stateLabel` 或 §13.4 四维状态（`outfit` 首位 → `prop` → `pose` → `sceneUsage` → `shortLabel`）；
   - 原子写入 `data/overrides/character_states.json`。
3. **Tab 3 — 表情差分抽检与纠偏**
   - 自动发现 `reference/tagging_tasks/portrait_face/*/merged/`（B1 / B2 / B3_s1 / B3_s2 及后续批次）；
   - 并排显示目标差分脸与同组 `BASE` 锚点，支持按批次、仅未审、仅弱证据（`visual+ref`）筛选；
   - 支持 13 锁死核心情绪一键选择、`eyes`/`mouth`/`nuanceTags`/`usageContexts`/`visualCue` 纠偏、或按 `V` 一键确认并标 `verified`；
   - 原子写入 `data/overrides/face_emotions.override.json`（`evidenceSource: "human"`，`reviewStatus: "verified"`，批跑永不覆盖）。
4. **Tab 4 — 背景 / CG / BGM / SFX 语义审阅**
   - 支持 4 域切换（`BG` / `CG` / `BGM` / `SFX`）与「仅看未审 / 仅看已标」筛选；
   - BG/CG 展示本地高清原图（缺失时回退 PRTS 直链），BGM/SFX 支持浏览器原生 `<audio controls>` 试听；
   - 原子写入 `data/overrides/{bg,cg,bgm,sfx}_semantics.override.json`。

## 进度持久化与安全边界

- 人工审阅进度持久化在 `data/overrides/review_progress.json`，刷新/重启自动断点续审；
- 所有写盘严格限定在 `data/overrides/` 内白名单 JSON（临时文件 + `os.replace` 原子写，单文件 ≤ 5 MB，`Content-Type: application/json` 强校验）；
- 静态资产代理使用 `Path.resolve().is_relative_to(...)` 严防路径穿越，所有响应带 `Cache-Control: no-store`；
- 严禁写入官方剧情原文、严禁修改 `src/` / `data/generated/` / `reference/game_assets/`。
