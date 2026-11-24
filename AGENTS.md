# AGENTS.md

## 项目定位

SillyTavern 零侵入《明日方舟》视觉小说剧情播放器：剧情以「旁路标注」潜藏在普通聊天消息里，播放器只读取、不改写酒馆状态，卸载即复原。

## 零侵入铁律

- **绝不修改**角色卡的开场白、正文、世界书、正则脚本或主模型预设。
- **绝不劫持**酒馆原生生成链路：不替换 `Generate` 行为，不拦截消息事件，不伪造事件。
- 播放器只消费消息文本里的确定性标注；对宿主状态 **100% 只读**。
- 存储分层：`extension_settings` 只存轻量配置（< 8 KB）与 `TavernFileBackend` 的文件指针（`chatHash → filename`）；按聊天/楼层的标注缓存、草稿、人工舞台修正存 IndexedDB（`chatIdentity + storyHash`，热缓存），硬盘真源由 `TavernFileBackend` 通过酒馆原生 `/api/files` 以 COW 落盘（详见 ADR-004 R1），支持导出/导入与一键清除。
- `feature-detect` 优先：宿主接口缺失时降级为只读或静态展示，不允许抛错卡死扩展。

## 目录职责

| 目录 | 职责 | 禁止事项 |
| --- | --- | --- |
| `src/core/` | 纯逻辑：卡解码、归一化、标注校验 | 禁止 DOM / SillyTavern / Node API |
| `src/adapters/` | 旁路只读适配（宿主消息、资源、PNG 读取） | 禁止写回宿主状态 |
| `src/ui/` | 原生 TS DOM 渲染与样式 | 禁止引入 React/Vue/jQuery |
| `src/app/` | 组合根：会话装配、播放器状态机、生命周期编排（ADR-001） | 禁止承载可测纯逻辑；禁止直接读写宿主状态（须经 adapters） |
| `src/types/` | 领域类型、自写宿主类型 `st-host.d.ts`、vendor shim | 禁止搬运第三方类型文本 |
| `scripts/card-tools/` | 角色卡 inspect / unpack CLI（只读原始卡） | 禁止修改输入卡 |
| `scripts/python/` | Phase 2 离线管线（占位） | 禁止提交官方素材产物 |
| `docs/` | 原创分析与 API 导读（CC BY-NC-SA 4.0） | 禁止逐字摘录上游文档 |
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

- `pnpm check` 内部顺序为 Biome → `tsc --noEmit` → 资产守卫；CI 与本地都以它为准。
- 修改构建脚本后额外确认 `dist/index.js`、`dist/style.css`、`dist/manifest.json`、`dist/tavernhelper/index.js` 均生成。
- 任何门禁失败先修根因，不要用跳过检查、放宽 `tsconfig` 或注释测试的方式过关。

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
- 提交前用 `git status --porcelain -uall` 自检：`reference/`、`dist/`、媒体文件必须为 0 条。

## 许可

- `src/**` 与 `scripts/**`：**GNU GPL-3.0-only**，允许商业使用。
- `data/**` 与 `docs/**`：**CC BY-NC-SA 4.0**。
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
- UI 用原生 DOM 与命名空间样式，不引入前端框架或 jQuery。
- 不写无意义注释；只在「为什么这样做」不明显时补一行中文说明。
- 新增逻辑优先补测试（TDD），测试数据必须可重复生成。
