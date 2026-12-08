# ST_Ark_StoryPlayer — SillyTavern 零侵入《明日方舟》视觉小说剧情播放器

> 作者：[TonyDG233](https://github.com/TonyDG233) · 仓库：[TonyDG233/ST_Ark_StoryPlayer](https://github.com/TonyDG233/ST_Ark_StoryPlayer)

`ST_Ark_StoryPlayer` 是一个面向 **SillyTavern** 与 **酒馆助手（JS-Slash-Runner）** 的零侵入《明日方舟》视觉小说演出播放器。剧情调度以独立「旁路标注」方式运行，**不改写角色卡、开场白、世界书、正则脚本、主模型预设或聊天正文**，卸载或停用即可完全复原。

---

## 核心特性

- **原味《明日方舟》全屏舞台**：1280×720 设计基准等比自适应，支持四槽位立绘、三人同框宽距外扩、局部脸部贴片合成、同包多组子形态（`@gN`）与 `bodyNote` 体态提示、左下角地点报幕动效、Canvas 2D 程序化粒子特效（雨/雪/火星/灰烬/光尘等）。
- **双轨无缝音频引擎**：WebAudio / `<audio>` 双链路支持 `intro → loop` 样本级无缝贴拍 BGM、环境音效跨通道溶解交融循环与切场自动淡出。
- **AI 导演双模调度**：
  - **`d0` 模式（默认）**：零静态字典两阶段只读 VFS 检索，共享前缀保 KV Cache，支持流式边写边播；
  - **`full` 模式**：注入全量压缩索引字典，适合大上下文模型直出；
  - 内置 10 族 56 项语义预设层与世界书三模立绘联动（`annotate` / `lock` / `off`）。
- **全量非 CG 语义资产索引（在线按需拉取，仓库零官方素材）**：
  - `1,866` 角色立绘包 / `1,472` 角色实体、`1,096` 包 `12,244` 条微表情差分；
  - `529` 泛化路人 NPC（覆盖 PRTS Wiki 36 个官方泰拉人类种族 + 4 工程安全兜底值，支持显性异族硬过滤防穿帮）；
  - `1,081` 场景背景、`295` 首 BGM、`1,586` 条 SFX、`813` 条世界书形态映射。
- **独立旁挂持久化（零污染主聊天）**：基于 SillyTavern 原生 `/api/files` 实现 COW 独立存档与 IndexedDB 热缓存，支持同楼断点续播、主角/角色立绘可视化绑定、方舟记录/酒馆原文双模式 LOG 与历史楼层按需补导。
- **移动端深度适配**：自动横屏兜底、双保险防息屏（原生 Screen Wake Lock + 零音频轨静默保活）、息屏/切后台退全屏后轻点舞台一键无缝恢复全屏与 `visualViewport` 排版校准。
- **内置多源检查更新与一键原地更新**：支持国内多源 CDN 自动回退、12 小时静默冷却检测、SHA-256 完整性校验，点击即可原地更新并自动刷新页面。

---

## 安装方式

### 方式一：SillyTavern 原生扩展（推荐 PC / 长期使用）

**在线 URL 安装（推荐，支持插件内一键原地更新）**：

1. 打开 SillyTavern → 顶部 **扩展（Extensions）** → **安装扩展（Install extension）**。
2. 仓库 URL 填写：
   ```text
   https://github.com/TonyDG233/ST_Ark_StoryPlayer
   ```
3. **分支（Branch）**填写：**`release`**（由酒馆后端直接拉取精简产物分支，下载快且支持一键更新）。
4. 安装完成后刷新页面，即可在输入栏或最新 AI 回复底部入口启动剧场。

**离线 ZIP 手动安装（酒馆所在机器无法直连 GitHub 时）**：

1. 前往 [Releases 页面](https://github.com/TonyDG233/ST_Ark_StoryPlayer/releases/latest) 下载 `ark-story-player-extension-v*.zip`。
2. 解压到 SillyTavern 第三方扩展目录（如 `data/default-user/extensions/ST_Ark_StoryPlayer/` 或 `public/scripts/extensions/third-party/ST_Ark_StoryPlayer/`），重启或刷新页面即可生效（注意：手动解压安装不含 `.git` 目录，后续需手动覆盖升级，无法使用原生 Git 一键拉取更新）。

### 方式二：酒馆助手（TavernHelper / JS-Slash-Runner）单体脚本

1. 前往本仓库 [Releases 页面](https://github.com/TonyDG233/ST_Ark_StoryPlayer/releases/latest) 下载 `ark-story-player.tavernhelper.json`。
2. 在 SillyTavern 中打开 **酒馆助手 → 脚本库 → 导入脚本**，选择下载的 JSON 文件并启用。
3. 启用后在输入栏点击 **「Ark播放器」** 按钮或最新 AI 回复底部快捷入口即可进入全屏剧场（后续可直接在插件设置里一键原地更新）。

---

## 检查更新与一键原地更新

- 插件默认开启「启动时静默检查更新」（12 小时冷却缓存，仅读取 `< 1 KB` 的 `version.json`，走 `cdn.jsdelivr.net` → `fastly.jsdelivr.net` → `gcore.jsdelivr.net` → `raw.githubusercontent.com` 多源回退，可在设置中随时关闭）。
- 发现新版本时，顶栏设置图标会亮起提示点（不弹窗打断阅读）；打开 **设置 → 运行诊断 → 版本与更新** 可查看精简更新要点，点击 **「一键更新并刷新」**：
  - **酒馆助手模式**：自动多源下载新版脚本并通过 SHA-256 校验，递归原地替换当前脚本内容（完整保留你的开关、按钮、变量与文件夹位置），存盘后自动刷新页面；
  - **SillyTavern 原生扩展模式**：自动调用宿主扩展更新接口拉取 `release` 分支并刷新页面。

---

## 快速上手（AI 导演配置）

1. 点击入口打开剧场，点右上角齿轮进入 **设置 → AI 导演**。
2. 填入任意兼容 OpenAI Chat Completions 协议的 `API Base`、`API Key` 与 `Model`（推荐使用长上下文推理/对话模型；模式默认 `d0` 即可）。
3. 返回剧场点击 **「开始渲染」** 即可体验视觉小说演出；点击右上角 **LOG** 可在「方舟演出记录」与「酒馆原消息」之间切换。

---

## 开发与构建命令

环境要求：Node.js `>= 20`、pnpm `10.x`。

```powershell
pnpm install          # 安装依赖
pnpm check            # 一键运行 Biome + TypeScript 严格检查 + 资产守卫
pnpm test --run       # 运行全量 Vitest 单元测试
pnpm build            # esbuild 双形态构建（dist/ + dist/tavernhelper/ + dist/version.json）
pnpm playground       # 启动本地演练台与实机回归评估
pnpm release:bump patch|minor|major|<x.y.z> [--dry-run]  # 同步更新版本号并预置更新日志模板
```

## 文档索引

- 现行系统架构：[docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md)
- 版本变更日志：[docs/CHANGELOGS.md](docs/CHANGELOGS.md)
- 双轨任务看板：[docs/TASK_BOARD.md](docs/TASK_BOARD.md)
- 数据真源契约：[docs/DATA_SCHEMAS.md](docs/DATA_SCHEMAS.md)
- 协作者指南：[AGENTS.md](AGENTS.md)

---

## 致谢 Acknowledgements

- [Epsilonmeow/arknights-story-player](https://github.com/Epsilonmeow/arknights-story-player) —— 感谢 0.3.9 版本提供的优秀模块化底座、防丢防竞态持久化机制与零侵入设计范式。
- [StageDog/tavern_helper_template](https://github.com/StageDog/tavern_helper_template) —— 感谢提供的酒馆助手开发环境参考、API 类型定义与工具链思路。

---

## 许可与声明

- **源代码**（`src/**`、`scripts/**`）：遵循 **GNU GPL-3.0-only**（见 [LICENSE](LICENSE)），使用、修改或二次分发须保留原作者署名与许可声明，并以相同协议开源。
- **派生索引元数据与文档**（`data/**`、`docs/**`）：遵循 **CC BY-NC-SA 4.0**（见 [LICENSE-DATA](LICENSE-DATA)）。
- **第三方依赖与素材声明**：详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。本项目为开源同人工具，仓库内不含任何官方游戏美术、音频或剧情原文；所有《明日方舟》相关美术、音频与世界观版权均归鹰角网络（Hypergryph）所有。
