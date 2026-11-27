# ST_Ark_StoryPlayer

SillyTavern 零侵入《明日方舟》视觉小说剧情播放器插件——**旁路标注驱动**：游戏剧情以「旁路标注」的形式潜藏在普通聊天消息里，播放器只读取、不改写酒馆的任何状态。

## 核心设计原则

1. **100% 零侵入**：不修改酒馆消息、不接管生成、不写入世界书/变量；卸载即复原。
2. **旁路标注**：剧情状态由消息文本中的确定性标注行推导，播放器只消费不生产。
3. **确定性白名单 + 分级回退**：标注必须通过 Zod strict schema 与 slice 单调递增校验；素材缺失时按 `full → partial → static → none` 回退。
4. **TDD 优先**：纯逻辑（卡解码/归一化、标注校验）先有测试，再谈 UI。

## 当前阶段状态

**阶段①–⑤ 初始可行实现（MVP 全闭环）已全部落地并通过真机实测**：

- **演出引擎与画布**：49 原语 IR（`src/core/ir/schema.ts`）、客户端真源 `440/640/840` 站位（导演三人同屏自动外扩 ±100px 至 `340/640/940`）、`m→l→r` 叠放、WebAudio 样本级 `intro→loop` 混音、Canvas 2D 程序化粒子/打击特效、1:1 复刻原版左下角地点跳转报幕动效（`LocationBanner`：宽边扩散菱形波纹 + 哑光银灰中菱 + 中心白点→四格风车→垂直罗盘指针）。
- **SillyTavern / 酒馆助手零侵入运行态**：支持原生扩展（`dist/index.js`）与酒馆助手单体自包含脚本（`dist/tavernhelper/ark-story-player.tavernhelper.json`，同源 iframe 穿透），提供输入栏原生 `Ark播放器` 按钮 + 仅最新 AI 楼底栏高隔离入口（与 `ST_Ark_StatusBar` 零冲突）、三 Tab 设置抽屉（播放设置 / AI 导演配置 / 运行诊断）、双模式聊天记录（方舟记录 / 酒馆原消息）+ 防误触跨楼纵栏、演出终态剧场内回复直发；PC 端默认页面全屏 + 顶栏纯 SVG 图标按需切换浏览器全屏，移动端自动纯黑全屏 + 方向锁 + 90° CSS 横屏兜底，并对 SillyTavern 全局 CSS 做作用域硬隔离。
- **Agentic 导演 Harness v2**：全仓默认提示词统一收口为单一 JSON 真源 [`src/core/director/default-prompts.json`](./src/core/director/default-prompts.json)；默认 `full` 全量索引模式（内置 1,081/1,081 全量背景语义、362 多形态与 130 视觉去重、506 核验人名，支持 `maxAgentTurns=15` 与 `400K` 上下文上限），配备 `vfs_ls/read/grep` 虚拟只读检索、`search_prts_wiki` 在线查证缓存、两段式非破坏区块预标、长文防溢出确定性裁切器与导演记事板（IndexedDB v2）；API Key 经 `obf:v1:` 可逆混淆存储。

```powershell
pnpm install       # 安装依赖
pnpm dev           # esbuild watch（可选 ST_EXT_DIR 直连扩展目录）
pnpm build         # 构建 dist/ 原生扩展 + 酒馆助手单体包，并生成 prompt 预览
pnpm prompt:dump   # 生成完整脱敏导演请求预览至 reference/prompt_preview/
pnpm preview       # 启动本地独立演练台（含本地真实会话只读调试与 AI 导演台）
pnpm typecheck     # tsc 严格类型检查
pnpm test          # Vitest 单元测试（已内建 run）
pnpm check         # Biome + tsc + 资产守卫聚合检查
pnpm guard         # 资产守卫：拦截官方素材 / 真实角色卡 / reference 泄漏
pnpm e2e           # Playwright 15 项全量端到端回归
pnpm st:live:dump  # 从本机酒馆只读导出脱敏测试会话至 reference/local_chats/
pnpm st:live:verify # 零扣费更新本机酒馆脚本并执行全视口实拍与 DOM/CSS 诊断
```

## 技术栈

- **TypeScript** strict（`noUncheckedIndexedAccess`、`noUnusedLocals`），`moduleResolution: Bundler`
- **pnpm** 10.x，`packageManager` 字段固定版本
- **Vitest** + happy-dom + fake-indexeddb（Phase 2 起用）
- **Zod** 4.x（标注 schema 与宽松结构校验）
- **自写最小宿主类型** `src/types/st-host.d.ts`（不引入上游类型资产）
- **Biome** 2.x（格式化 + lint）
- **esbuild**（IIFE + ESM 双产物，零 webpack/vite）
- **Python 3.11+**（`scripts/python/` 预留，Phase 2 离线管线）

## 目录结构

```text
.
├─ src/
│  ├─ index.ts                 # 扩展入口（幂等挂载根容器，顶层不抛错）
│  ├─ core/                    # 纯逻辑：零 DOM / 零 ST / 零 Node API
│  │  ├─ annotation/           # 切片标注白名单校验
│  │  └─ card/                 # 角色卡解码与归一化
│  ├─ adapters/                # 旁路只读适配器接口（Node PNG 读取仅限 CLI）
│  ├─ ui/                      # 根容器挂载 + 命名空间样式（无业务渲染）
│  └─ types/                   # 领域类型与声明
│     ├─ st-host.d.ts          # 自写最小宿主类型（GPL-3.0-only）
│     ├─ domain.ts             # 领域类型
│     └─ vendor/               # 第三方包最小 shim
├─ scripts/
│  ├─ build.mjs                # esbuild 构建（--watch / ST_EXT_DIR）
│  ├─ card-tools/              # 角色卡 inspect / unpack CLI
│  └─ python/                  # Phase 2 离线管线占位
├─ tests/                      # Vitest 测试与自造夹具
├─ docs/                       # 模板分析与酒馆助手 API 速查（CC BY-NC-SA）
├─ data/                       # 索引数据：默认忽略；仅 .gitkeep、README.md 与显式白名单入库
├─ dist/                       # 构建产物（忽略）
└─ reference/                  # 本地隔离区（忽略，永不提交）
```

## 快速开始

```powershell
pnpm install
pnpm build
pnpm test
pnpm guard
```

`pnpm test` 已等价于 `vitest run`；`pnpm test --run` 只是把 `--run` 重复传一次，行为不变。

构建后 `dist/` 产出三件套：`index.js`、`style.css`、`manifest.json`（另有 `dist/tavernhelper/index.js` 给酒馆助手）。

### 安装到 SillyTavern

把 `dist/` 的三件套放到酒馆的第三方扩展目录 `public/scripts/extensions/third-party/ark-story-player/`：

```powershell
# 方式一：复制
New-Item -ItemType Directory -Force "$env:ST_DATA\public\scripts\extensions\third-party\ark-story-player"
Copy-Item "dist\index.js","dist\style.css","dist\manifest.json" "$env:ST_DATA\public\scripts\extensions\third-party\ark-story-player" -Force

# 方式二：开发期 junction（Windows，需管理员或开发者模式）
New-Item -ItemType Junction -Path "$env:ST_DATA\public\scripts\extensions\third-party\ark-story-player" -Target "$PWD\dist"
```

### 开发期直连

```powershell
$env:ST_EXT_DIR = "$env:ST_DATA\public\scripts\extensions\third-party\ark-story-player"
pnpm dev
```

每次构建成功会把 `index.js`、`style.css`、`manifest.json`、`index.js.map` 同步到该目录。

## 角色卡工具

```powershell
pnpm card:inspect "reference/target_cards/card.png"
pnpm card:unpack "reference/target_cards/card.png" --out "$env:TEMP\ark-card" --force
```

完整的用法、产物说明与批量示例见 [`scripts/card-tools/README.md`](./scripts/card-tools/README.md)。工具**只读**，不会修改原始卡。

## `reference/` 本地隔离区

`reference/` 已被 `.gitignore` 排除，永不提交。各类内容各就各位：

| 路径 | 放什么 |
| --- | --- |
| `reference/game_assets/` | 约 7.68 GiB（8,250,224,264 字节）游戏解包素材（美术、音频、剧情、映射表） |
| `reference/baseline_0.3.9/` | 0.3.9 参考源码（模块化底座与持久化思路） |
| `reference/target_cards/` | 待解包角色卡（如 Ranana 魔改卡等第三方卡） |
| `reference/tavern_helper_template/` | 上游模板镜像（已就位，勿提交） |
| `reference/prts-widgets/` | PRTS Widgets 本地克隆（Phase 2 探索用，勿提交） |
| `reference/unpacked/` | 角色卡解包产物（含剧情原文，严禁提交） |

## 双协议

本仓库按内容类型分为两条许可，边界清晰：

| 范围 | 许可证 | 全文 / 说明 |
| --- | --- | --- |
| `src/**`、`scripts/**` | **GNU GPL-3.0-only**（允许商业使用） | [`LICENSE`](./LICENSE) |
| `data/**`、`docs/**` | **CC BY-NC-SA 4.0** | [`LICENSE-DATA`](./LICENSE-DATA) |

- 代码部分（`src/`、`scripts/`）采用 GPL-3.0-only，**允许商业使用**。
- 数据与文档部分（`data/`、`docs/`）采用 CC BY-NC-SA 4.0，转载需署名并以相同方式共享。
- `tests/**` 与根级配置视为代码配套，随 GPL-3.0-only 部分一并提供。
- 仓库不再包含任何目录级例外或第三方许可资产；全部类型声明均为本项目原创。

## 合规与版权声明

本项目为非商用开源工具，仓库不包含任何官方游戏美术、音频或剧情文本资产。《明日方舟》相关知识产权归上海鹰角网络科技有限公司所有。

## 致谢 Acknowledgements

- [Epsilonmeow/arknights-story-player](https://github.com/Epsilonmeow/arknights-story-player) —— 感谢 0.3.9 版本提供的优秀模块化底座、防丢防竞态持久化机制与零侵入设计范式。
- [StageDog/tavern_helper_template](https://github.com/StageDog/tavern_helper_template) —— 感谢提供的酒馆助手开发环境参考、API 类型定义与工具链思路。

## 许可证与第三方声明

详见 [`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md)。
