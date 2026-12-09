# ST_Ark_StoryPlayer 现行架构说明

> 本文档为项目当前真实代码与发布链路的唯一架构说明；历史蓝图与早期调研快照已归档至 `docs/archive/`（见 `docs/archive/MOVED.md`）。

## 1. 项目定位与零侵入边界

`ST_Ark_StoryPlayer` 是面向 SillyTavern 与酒馆助手（JS-Slash-Runner）的**零侵入《明日方舟》视觉小说剧情播放器**。

- **零侵入铁律**：默认静默期对宿主状态 100% 只读——不改写角色卡、开场白、世界书、正则脚本、主模型预设与聊天消息原文，不劫持 `Generate` 链路；卸载或禁用脚本后页面与聊天记录完全复原。
- **旁路演出模型**：播放器读取楼层正文，由独立 AI 导演产出结构化旁路标注（JSONL）并编译为不可变演出 IR（`StageScript`），在独立全屏浮层内驱动原生 DOM/CSS/Canvas/WebAudio 演出。
- **在线按需与资产合规**：仓库仅包含纯文本派生索引元数据（`data/generated/`、`data/overrides/`），严禁包含任何官方美术、音频或剧情原文；运行时默认走 `浏览器缓存 → PRTS 在线按需 → 分级占位` 回退链。

## 2. 四层源码职责

```text
SillyTavern / 酒馆助手宿主（聊天消息 / 世界书元数据 / 原生输入框 / /api/files）
        │
        ▼
src/adapters/   只读宿主适配、COW 独立旁挂持久化、PRTS 解析、在线自更新
        │
        ▼
src/core/       100% 纯逻辑（零 DOM / 零 ST / 零 Node）：IR、编译、AI 导演引擎、目录与校验
        │
        ▼
src/app/        组合根：播放状态机、并发锁、流式边写边播、全屏与生命周期编排
        │
        ▼
src/ui/         分层前端：舞台演出内核（零框架原生 DOM/Canvas/WebAudio）+ 外围交互面板层（src/ui/panels/*.tsx Preact + Signals 挂载岛）
```

| 目录 | 核心模块 | 职责与边界 |
| --- | --- | --- |
| `src/core/` | `director/`（`director-engine.ts`、`compact-index.ts`、`tools.ts`、`vfs-tools.ts`、`draft-store.ts`、`staging-linter.ts`、`worldbook-matcher.ts`、`catalog-adapter.ts`、`default-prompts.json`）、`ir/schema.ts`、`compile/`（`from-annotations.ts`、`staging-presets.ts`、`annotation-normalize.ts`、`from-dsl.ts`）、`data/catalogs.ts`、`stage/stage-at.ts`、`text/` | 100% 纯 TypeScript，Node 可直接单测；官剧原版 DSL 编译路径 `from-dsl.ts` 保持 100% 零干预。 |
| `src/adapters/` | `st-host.ts`（原生/iframe 穿透、事件订阅、轻量设置 `< 8 KB` 与 `obf:v1:` Key 混淆）、`chat-sidecar-storage.ts`（`/api/files` COW 持久化 + IndexedDB 热缓存）、`director-cache.ts`、`browser-director.ts`、`catalog-asset-resolver.ts`、`prts-wiki-search.ts`、`self-updater.ts`、`runtime-logger.ts` | 封装全部宿主与网络副作用；缺失接口一律 feature-detect 优雅降级。 |
| `src/app/` | `mount.ts`（浮层挂载、并发防重入锁、流式推播、双端更新联动）、`player-controller.ts`（交互状态机、4 路限流按序预热、断点续播、分支与回溯） | 仅做装配与状态编排，不承载纯算法，不绕过 adapters 直写宿主。 |
| `src/ui/` | 舞台内核：`stage-renderer.ts`、`sprites.ts`、`stage-layout.ts`、`camera.ts`、`transitions.ts`、`effects.ts`、`audio.ts`、`location-banner.ts`、`screen-wake-lock.ts`、`skin/skin.ts`、`style.css`；外围面板：`panels/*.tsx`（`SettingsDrawer.tsx`、`settings-store.ts` 等） | 舞台内核保持 100% 零框架原生 DOM + Canvas 2D + WebAudio；外围交互面板层采用 Preact + Signals (TSX) 挂载岛，作用域硬隔离防 SillyTavern 全局 CSS 污染。 |
| `src/types/` | `st-host.d.ts`、`domain.ts`、`assets.d.ts`、`embedded-assets.d.ts` | 领域类型与原创最小宿主声明（严禁搬运上游 `.d.ts`）。 |

## 3. AI 导演、语义预设与防穿帮目录体系

- **双模索引与共享引擎**：浏览器端与本地 Playground 共享 `src/core/director/director-engine.ts`；全仓默认提示词统一收口在 `src/core/director/default-prompts.json`。
  - **`d0` 模式（默认）**：零静态资产字典，基于纯行号文本流 `L001..` 与只读虚拟文件系统（`vfs_ls` / `vfs_read` / `vfs_grep`）按需检索；超过阈值自动走同前缀全楼两阶段（Stage 1 检索通告单 → 核验后丢弃工具冗余 → Stage 2 共享前缀保 KV Cache 并通过 `append_beats` / `patch_beats` / `finish_script` 流式写稿推播）。
  - **`full` 模式**：注入全量压缩字典，适合单轮直出或离线对照测试。
- **10 族 56 项语义预设层**：`src/core/compile/staging-presets.ts` 将高频官剧演出文法抽象为可被 AI 显式覆盖的温和语义预设（转场、镜头、动作、通讯、特写、环境特效、音频淡变等），配合 `annotation-normalize.ts` 做参数钳位与非循环音效门禁。
- **全量非 CG 防穿帮目录体系**：
  - 覆盖 1,866 角色立绘包 / 1,472 实体、1,096 包 12,244 条微表情差分、1,081 场景背景、295 BGM、1,586 SFX、813 世界书立绘映射；
  - 529 通用 NPC 全部完成 **PRTS 真源 36 泰拉人类种族 + 4 工程安全兜底值**标注，`search_generic_npcs` 在指定种族时执行显性异族硬过滤防穿帮；
  - 支持同包多组子形态 `@gN` 与 `bodyNote` 视觉体态备注透出，并支持世界书三模联动（`annotate` / `lock` / `off`）。

## 4. 构建、CI 与双渠道发布架构

- **单一构建入口（`scripts/build.mjs`）**：从根 `package.json` 读取 `version` 注入 `__ARK_VERSION__` 与 `dist/manifest.json`，零依赖 `reference/`，产出两套分发形态：
  1. **SillyTavern 原生扩展**：`dist/index.js`（IIFE）+ `dist/style.css` + `dist/manifest.json` + `dist/runtime-catalogs.json` + 各语义表 JSON + `dist/version.json`；
  2. **酒馆助手单体自包含脚本**：`dist/tavernhelper/ark-story-player.tavernhelper.json`（内嵌压缩 CSS 与 7 份 gzip+Base64 目录，零外部文件依赖）。
- **自动化 CI 与 Release 流水线**：
  - `.github/workflows/ci.yml`：在 `master`/`main` push 与 PR 上执行 `pnpm check` → `pnpm test --run` → `pnpm build`。
  - `.github/workflows/release.yml`：响应 `v*` tag 或手动触发，校验版本一致性与全门禁后，将干净 `dist/` 产物以单提交 orphan 方式强推至 `release` 分支（供 SillyTavern 原生安装与国内 CDN 直连），同时打包 GitHub Release 附件（扩展 zip、带版本与无版本 `.tavernhelper.json`、`version.json`）并从 `docs/CHANGELOGS.md` 自动提取发布说明。
- **内置检查更新与双端原地更新（`src/adapters/self-updater.ts`）**：
  - 按 `cdn.jsdelivr.net` → `fastly.jsdelivr.net` → `raw.githubusercontent.com` 顺序拉取 `@release/version.json`（12h 冷却缓存）；
  - 酒馆助手模式下载 `.tavernhelper.json` 后校验 SHA-256 与结构，递归穿透 `ScriptFolder` 原地替换 `content`/`name`/`info` 并保留用户 `enabled`/`button`/`data`；无脚本树 API 时优雅降级为本地下载；
  - SillyTavern 原生模式解析当前扩展目录名，优先走 `TavernHelper.updateExtension`，否则直调 `POST /api/extensions/update`（附 CSRF Token，404 自动切换 `global` 重试）。

## 5. 双线并行与核心决策（ADR 精要）

- **双线写入隔离**：Windows 主线只读 `data/`、只写 `src/` / `tests/` / `docs/` / `scripts/`（不含 `scripts/python/` 与 `scripts/calibrator/`）；WSL2 打标旁路只写 `scripts/python/` / `scripts/calibrator/` / `data/overrides/` / `data/checks/` / `reference/tagging_tasks/`；日常状态通过已 gitignore 的 `reference/agent_bridge/` 互通。

| ADR | 决策摘要 | 现行落位 |
| --- | --- | --- |
| ADR-001 | 引入 `src/app/` 组合根，分离纯逻辑、宿主适配与 DOM 渲染 | `src/app/mount.ts`、`src/app/player-controller.ts` |
| ADR-002 | 在线按需优先（浏览器缓存 → PRTS → 占位），不要求下载离线大包 | `src/adapters/catalog-asset-resolver.ts` |
| ADR-003 | 前端严格分层：**舞台演出内核**（`stage-renderer`/`sprites`/`audio`/`effects`/`motion`/`camera` 等）保持 100% 零框架原生 DOM/CSS + Canvas 2D + WebAudio；**外围交互面板层**（`src/ui/panels/*.tsx`：设置抽屉、立绘编辑、LOG、未来世界书管理等）采用 Preact + Signals (TSX) 挂载岛 | `src/ui/`、`src/ui/panels/` |
| ADR-004 R1 | 零侵入主聊天；`extension_settings` 仅存 `< 8 KB` 配置与轻量指针，硬盘真源走 `/api/files` COW，IndexedDB 作热缓存 | `src/adapters/st-host.ts`、`src/adapters/chat-sidecar-storage.ts` |
| ADR-005 | 仅移植行为不变式，不搬运第三方无许可或非兼容许可源码/类型 | `src/types/st-host.d.ts`、`THIRD-PARTY-NOTICES.md` |
| ADR-006 | 全链路分级回退与单行容错，任何资源或标注异常绝不阻塞阅读 | `src/core/compile/`、`src/ui/asset-loader.ts` |
| ADR-007 | `data/` 仅存可复现、零正文的机器派生元数据与人工覆写表 | `data/generated/`、`data/overrides/`、`scripts/guard/check-assets.mjs` |
