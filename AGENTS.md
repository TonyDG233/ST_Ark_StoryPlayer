# AGENTS.md

## 文档导航（开工先读）

| 顺序 | 文档 | 用途 |
| --- | --- | --- |
| 1 | `docs/TASK_BOARD.md` | 总任务看板：双轨当前基线、活跃待办与近期变更 |
| 2 | `docs/architecture/ARCHITECTURE.md` | 现行架构说明：四层职责、导演双模、发布/原地自更新与 ADR 精要 |
| 3 | `docs/CHANGELOGS.md` | 面向用户的版本变更日志（供 `build.mjs` 与 Release 自动抽取） |
| 4 | `docs/DATA_SCHEMAS.md` | `data/generated/` 唯一数据真源与打标字段（含 §16 36+4 种族契约） |
| 5 | `docs/ASSET_PIPELINE_SPEC.md` | 资产管线规格（只读勘探结论） |
| 6 | `docs/specs/ASSET_TAGGING_ROADMAP.md` | 打标批次 B1–B4、背景优先、schema 冻结 |
| 7 | `docs/specs/portrait_face_tagging_spec.md` | 表情打标施工与校验规范 |
| 8 | `docs/specs/ui_canvas_and_hud_spec.md` | 舞台画布视觉与 UI 交互对齐规范（Ranana + 0.3.9 + 真源） |
| 9 | `docs/specs/st_runtime_usability_and_harness_spec.md` | SillyTavern/酒馆助手可用性、双模式 LOG、Agentic Harness v2 与共存规范 |
| 10 | `docs/research/avg_commands_and_runtime_audit.md` | AVG 全指令盘点、客户端二进制真源参数与现有运行时核验 |
| 11 | `docs/research/*.md` | PRTS / 目标卡 / 生态适配 / 模板调研 |
| — | `docs/archive/` | 历史与归档（含 `MOVED.md` 迁移清单）；`docs/reviews/` 为内部审计（已 gitignore） |

## 标准开工指南

1. **阅读顺序**：本文件 → `docs/TASK_BOARD.md` → `docs/architecture/ARCHITECTURE.md` → 所属领域文档（第 4–10 项）→ 对应代码目录。不要只凭文件名猜结构。
2. **认领任务**：先在 `docs/TASK_BOARD.md` 的「下一步勾选清单」勾选并写明会话标识；一个 Worker 只认一条轨道，跨轨需求先提问题或走 `data/overrides/`，不直接改对方文件。
3. **跨会话知识持久化（硬规矩）**：凡跨会话有复用价值的逆向调研、客户端真源参数核实、架构/代码审计结论与设计定稿，**必须脱敏后落盘到仓库 `docs/research/` 或对应 `docs/specs/` 目录**（严守资产零泄露红线：不含官方剧情正文、媒体本体、绝对本机路径或 Agent 私有记忆区路径），**不得仅保留在 Agent 私有记忆区**，确保后续任意会话或新接手 Agent 都能直接复用。
4. **参考真源优先级**：游戏解包实现（`reference/game_assets/0_demo_player/`、`1_stories/`、`3_ui_and_specs/`） > PRTS Widget（`reference/prts-widgets/`） > 目标卡解包与 `reference/baseline_0.3.9/`；发现旧文档与客户端实测口径冲突时，必须同步修正旧文档，禁止继续沿用过时假设。
5. **交接**：完成后更新 `docs/TASK_BOARD.md` §6「变更记录」，附提交哈希/文件路径/门禁结果；不写无证据的「已完成」。
6. **不擅自提交**：未明确要求不执行 `git add` / `git commit` / `git push`；提交前五条门禁全绿。

## 双线并行与写入隔离（硬规则）

- **双 Agent 日常免冲突通信区（硬规矩）**：Windows 主线 Agent 与 WSL2 旁路 Agent 的日常状态互通、交接留言与契约对账，**统一读写已 gitignore 的 `reference/agent_bridge/`**（主线只写 `mainline_status.md`，旁路只写 `sidecar_status.md`，互读对方文件，绝不入库、零 Git 锁冲突）。
- **`docs/TASK_BOARD.md` 单写者制（硬规矩）**：WSL2 旁路只写自己的 `reference/tagging_tasks/reports/pipeline_progress.json` 与 `reference/agent_bridge/sidecar_status.md`，**不得直接改写 `docs/TASK_BOARD.md`**；由 Windows 主线在每个阶段里程碑统一汇总双线进度同步回 `docs/TASK_BOARD.md`。
- **数据打标旁路**只写：`reference/tagging_tasks/<资产域>/<批次>/`（任务包/结果/报告，永不入库）、`reference/agent_bridge/sidecar_status.md`、`data/overrides/*.json`（人工补丁）、`data/checks/*.json`（机器报告）。**严禁**改 `src/`（含 `src/ui/`）、`scripts/` 里的 UI/管线代码与 `dist/`。
- **UI / 剧情演出主线**只**读** `data/generated/*.json` 与 `data/overrides/*.json`，只写 `reference/agent_bridge/mainline_status.md`；**严禁**改打标脚本、任务包与 `data/overrides/`，严禁把打标中间产物塞进 `src/` 或 `dist/`。
- **导演默认提示词唯一真源**：全仓导演规则、效果器手册、工具描述与运行时收敛/自修文案统一收口在 `src/core/director/default-prompts.json`（多行按 `string[]` 存），由 `pnpm prompt:dump` 输出拼装预览 `reference/prompt_preview/director_prompt_preview.txt`。
- **共享契约**（`DATA_SCHEMAS.md` §13、IR schema、`data/generated` 字段）变更必须先在 `docs/TASK_BOARD.md` 记录并升版本；冻结后两侧只按新版本读，不各自改语义。
- 历史批次 `reference/_deprecated_tagging_work_202611/` 只追溯、不再写入。

## 项目定位

SillyTavern 零侵入《明日方舟》视觉小说剧情播放器：剧情以「旁路标注」潜藏在普通聊天消息里，播放器只读取、不改写酒馆状态，卸载即复原。

## 非侵入与无损共处原则

- **核心定义**：反对在默认/初始阶段对原版角色卡造成**不可逆的大量破坏**（从而导致或迫使必须单独分发魔改版角色卡来取代原版）；播放器必须保证对原版角色卡的**开箱兼容、无损共处与卸载即复原**。
- **默认静默期只读**：未获用户显式操作前，**绝不静默修改**角色卡的开场白、正文、世界书、正则脚本或主模型预设，**绝不劫持**酒馆原生生成链路（不替换 `Generate`、不伪造/拦截消息事件）。
- **保留可控扩展空间**：非侵入不等于“永久只读锁死”；后续将并入的**世界书管理**等独立管理能力，只要满足**用户显式触发、可控可逆、不破坏原版卡通用性**，架构上保留清晰的扩展接口。
- 存储分层：`extension_settings` 只存轻量配置（< 8 KB）与 `TavernFileBackend` 的文件指针（`chatHash → filename`）；按聊天/楼层的标注缓存、草稿、人工舞台修正存 IndexedDB（`chatIdentity + storyHash`，热缓存），硬盘真源由 `TavernFileBackend` 通过酒馆原生 `/api/files` 以 COW 落盘（详见 ADR-004 R1），支持导出/导入与一键清除。
- `feature-detect` 优先：宿主接口缺失时降级为只读或静态展示，不允许抛错卡死扩展。

## 目录职责

| 目录 | 职责 | 禁止事项 |
| --- | --- | --- |
| `src/core/` | 纯逻辑：AI 导演引擎、只读检索/VFS、IR、语义预设编译、卡解码、目录校验 | 禁止 DOM / SillyTavern / Node API |
| `src/adapters/` | 旁路只读适配、COW `/api/files` 旁挂持久化、PRTS 解析、多源检查更新与双端原地更新 | 禁止静默改写聊天正文或破坏原版角色卡 |
| `src/ui/` | 分层 UI：**舞台演出内核**（`stage-renderer` / `sprites` / `audio` / `effects` / `motion` / `camera` 等）保持 100% 零框架原生 TS DOM+Canvas+WebAudio；**外围交互面板层**（`src/ui/panels/*.tsx`：设置抽屉、立绘编辑、LOG、未来世界书管理等）采用 Preact + Signals (TSX) 挂载岛 | 舞台内核禁止引入前端框架或 jQuery；禁止引入 React/Vue/jQuery |
| `src/app/` | 组合根：会话装配、播放器状态机、并发锁、生命周期与更新编排（ADR-001） | 禁止承载可测纯逻辑；禁止绕过 adapters 直写宿主状态 |
| `src/types/` | 领域类型、原创最小宿主声明 `st-host.d.ts`、vendor shim | 禁止搬运第三方类型文本 |
| `scripts/card-tools/` | 角色卡 inspect / unpack CLI（只读原始卡） | 禁止修改输入卡 |
| `scripts/python/` | 离线数据管线与打标脚本（只读 `reference/`，产物只落 `data/` 与 `reference/tagging_tasks/`） | 禁止提交官方素材产物；禁止改写 UI/宿主状态 |
| `docs/` | 原创分析、现行架构说明、版本变更日志与 API 导读（CC BY-NC-SA 4.0） | 禁止逐字摘录上游文档 |
| `docs/architecture/` | 现行架构说明 `ARCHITECTURE.md` 与 ADR 精要 | 禁止写剧情正文 |
| `docs/research/` | PRTS / 目标卡 / 生态 / 模板调研 | 禁止逐字搬运上游文档或代码 |
| `docs/specs/` | 各资产域施工规范与打标路线 | 禁止写素材产物或绝对本机路径 |
| `docs/archive/` | 历史与过期文档（含 `MOVED.md` 迁移清单） | 禁止把活动文档归档后继续引用旧语义 |
| `data/` | 机器派生索引（默认忽略，白名单入库） | 禁止官方剧情原文 |
| `reference/` | 本地隔离区（素材、参考源码、角色卡、克隆仓库） | 永不提交 |

## 门禁命令

提交前必须全部通过：

```powershell
pnpm typecheck    # tsc 严格类型检查
pnpm test --run   # Vitest 全量运行
pnpm check        # 已含 biome check + tsc + guard，一条顶三条
pnpm guard        # 资产守卫（单独复查时用）
pnpm build        # esbuild 双产物，应出现 [ark] verify ok
```

- `pnpm check` 内部顺序为 Biome（已通过 `biome.json` 排除旁路 `scripts/python` 与 `scripts/calibrator`）→ `tsc --noEmit` → 资产守卫；CI 与本地都以它为准。
- 修改构建脚本后额外确认 `dist/index.js`、`dist/style.css`、`dist/manifest.json`、`dist/version.json`、`dist/tavernhelper/index.js` 与 `dist/tavernhelper/ark-story-player.tavernhelper.json` 均生成。
- 任何门禁失败先修根因，不要用跳过检查、放宽 `tsconfig` 或注释测试的方式过关。

## 版本号与发布规范（硬规则）

- **版本号唯一真源**：根目录 `package.json`（与根 `manifest.json` 必须保持一致，当前基线保持 `0.1.0`）。**严禁擅自递增版本号**，仅在用户显式指示需要更新版本时通过 `pnpm release:bump <patch|minor|major|x.y.z>` 同步更新：
  - Bug 修复或对用户不可见的后端/构建/性能优化：`+0.0.1`（`patch`）；
  - 面向用户的新增功能或资产域能力扩展：`+0.1.0`（`minor`）；
  - 涉及整体架构重构或合并旧项目的重大变更：`+1.0.0`（`major`，**必须获得用户明确许可**）。
- 每次发版前必须在 `docs/CHANGELOGS.md` 对应版本段落填写面向用户的精简更新要点（不直接塞原始 commit 流水），由 `scripts/build.mjs` 自动写入 `dist/version.json` 并由 `.github/workflows/release.yml` 自动同步至 `release` 分支与 GitHub Release。

## 浏览器与端到端测试红线（硬约束）

- 本机已设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`。**严禁**任何子 Agent、脚本或任务命令执行 `playwright install`，或下载任何浏览器内核/驱动。
- 后续引入 `@playwright/test` 时，统一跟随**单版本最新 Chromium**；**严禁安装 Firefox/WebKit**；升级后清理 0 引用的旧目录；**禁止硬编码本机绝对路径**；当前阶段禁止自动下载内核。
- 本机 `ms-playwright` 下的历史内核不归本仓库管理：不得自动删除，也不得新增。
- 本地 UI 验收优先用现有 MCP 会话或演练台截图，不为此引入仓库级浏览器依赖。

## 资产零泄露红线

- `reference/` 与 `data/` 默认忽略：`reference/` 永不入库；`data/` 只有显式白名单文件可提交。
- `data/generated/` 生成表不设 5 MB 上限；其余 `data/` 仍 ≤5 MB。
- **禁止提交**任何官方美术、音频、剧情原文、视频、第三方角色卡或解包产物。
- 入库夹具仅允许 `tests/fixtures/synthetic/` 下的**代码生成**数据；真实剧本/真实卡只能用于**本地一次性回归**（不落仓库、不进 CI、产物写临时目录）。对应 `docs/ASSET_PIPELINE_SPEC.md` §4.5 的「本地 runner 双轨」：`synthetic`（入库/CI）与 `local-only`（不提交）。
- 角色卡解包输出必须落在 `reference/unpacked/` 或系统临时目录，且在用完后清理。
- 资源默认**在线按需**（浏览器缓存 → PRTS → 逐级占位）；本地 WebP 包/镜像源是可选覆盖层；绝不批量镜像官方素材。
- 名称、别称、NPC 身份、BGM 曲名等**元数据**允许并鼓励联网搜索（PRTS Wiki / 公开资料）核验；只允许把核验后的结构化元数据写入 `data/overrides/` 或经 builder 落表，**严禁**抓取媒体本体或剧情原文进 `data/`。
- 提交前用 `git status --porcelain -uall` 自检：`reference/`、`dist/`、媒体文件必须为 0 条。

## 许可

- `src/**` 与 `scripts/**`：**GNU GPL-3.0-only**（使用、修改或二次分发须保留原作者署名与许可声明，并以相同协议开源）。
- `data/**` 与 `docs/**`：**CC BY-NC-SA 4.0**。
- 本项目为开源同人工具，不含任何官方游戏素材；所有《明日方舟》相关美术、音频与世界观版权均归鹰角网络所有。
- 禁止重新引入任何非兼容许可的第三方类型文本；宿主类型统一由 `src/types/st-host.d.ts` 原创覆盖。
- 上游模板只作开发环境与思路参考，不复制、不分发其代码或类型声明。

## 提交规范

- 使用中文、信息量充足的 commit message：说明「改了什么、为什么、影响面」。
- 一次提交只做一件事；格式化与逻辑改动尽量分开。
- 提交前确认五条门禁全绿，并检查 `git diff` 不含素材、密钥、临时文件。
- 未经明确要求不得执行 `git add` / `git commit` / `git push`。

## 代码风格

- TypeScript strict + `noUncheckedIndexedAccess`；不使用 `any` 兜底，未知形状用 `unknown` 再收窄。
- 核心逻辑保持纯函数与可测试；副作用集中在适配层与 UI 挂载点。
- UI 分层遵守 ADR-003：**舞台演出内核**坚持零框架原生 DOM+Canvas+WebAudio 与命名空间样式；**外围交互面板层**（`src/ui/panels/*.tsx`）采用 Preact + Signals (TSX) 挂载岛。
- 不写无意义注释；只在「为什么这样做」不明显时补一行中文说明。
- **务实测试与验收规范**：
  - Vitest 自动化单测聚焦纯算法、状态机、缓存/COW 持久化、XSS 安全、更新源契约与真实线上 Bug 回归（测试数据必须可重复生成）。
  - **禁止再为新建 UI 文件或内部 helper 机械补“验证节点存在/Mock 回调”的形式主义冒泡试验**。
  - UI 排版、CSS 显隐与视觉比例统一走 Playground + 本机 Chromium 真实截图验收（严守 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 零下载红线）。
