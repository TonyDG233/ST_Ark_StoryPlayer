# 上游模板分析（tavern_helper_template）

本文记录 `reference/tavern_helper_template` 的只读调研结论，用于解释本项目为何弃用 webpack、为何改为 clean-room 自写宿主类型、以及角色卡工具为何自写。

## 一、模板仓库基线

| 项 | 值 |
| --- | --- |
| 仓库 | `StageDog/tavern_helper_template` |
| URL | <https://github.com/StageDog/tavern_helper_template> |
| HEAD | `884ced4` — `[bot] Bump deps`（提交时间 2026-11-22 05:16:36 +0000） |
| 本地形态 | 浅克隆至 `reference/tavern_helper_template/`（克隆日期 2026-11-23） |
| 体量 | 7.21 MB / 186 个文件（含 `.git` 元数据；工作树本身 157 个文件） |
| 协议 | 非商业许可（Noncommercial）；本项目不复制其代码或类型文本 |
| 包管理 | pnpm workspace（`pnpm-workspace.yaml`） |

`reference/` 是本地隔离区，已写入 `.gitignore` 的 `/reference/` 规则（第 2 行），**永不提交**。模板里的 `示例/角色卡示例/角色卡示例.png` 只用于只读验证解包脚本，不得复制。

关键顶层文件：

| 文件 | 作用 |
| --- | --- |
| `webpack.config.ts` | 580 行多入口构建配置 |
| `tavern_sync.mjs` | 约 2.2 MiB（2,307,654 字节）在线同步 / 打包脚本（不能解包） |
| `tavern_sync.yaml` | 同步与打包的映射配置 |
| `global.d.ts` | 全局模块声明（含 vue/yaml/jsdelivr 块） |
| `slash_command.txt` | 275 行 STScript 命令速查 |
| `@types/**` | 33 个 `.d.ts`（`function/` 25 + `iframe/` 8） |
| `示例/`、`初始模板/` | 角色卡 / 脚本 / 流式楼层 / 前端界面四类模板 |

## 二、API 参考与类型声明

- `@types/function/*.d.ts` 共 **25 个**：`audio`、`builtin`、`character`、`chat_message`、`displayed_message`、`extension`、`file`、`generate`、`global`、`import_raw`、`index`、`inject`、`lorebook`、`lorebook_entry`、`macro_like`、`persona`、`preset`、`raw_character`、`script`、`slash`、`tavern_regex`、`util`、`variables`、`version`、`worldbook`。
- `@types/iframe/*.d.ts` 共 **8 个**：`event`、`exported.ejstemplate`、`exported.mvu`、`exported.sillytavern`、`exported.tavernhelper`、`script`、`util`、`variables`。本项目只取其中 6 个，`exported.mvu` 与 `exported.ejstemplate` 与本项目无关。
- `@types/**` 下共 **33 个**（`function/` 25 + `iframe/` 8）；连同仓库根目录的 `global.d.ts`、`auto-imports.zod.d.ts`，全仓共 **35 个** `.d.ts`。
- `@types/` 下 33 个文件均为**全局 script**：没有任何顶层 `import`/`export`，声明直接落在全局作用域，因而不能按 ES module 方式单独引入；根目录 `auto-imports.zod.d.ts` 含顶层 `export {}`，属模块；根目录 `global.d.ts` **仍是全局 script**（`export default` 仅出现在 `declare module '*?raw'` 等 ambient 模块内部）。
- `function/index.d.ts` 通过 `typeof xxx` 把 25 个函数文件聚合进 `interface Window { TavernHelper }`，形成强耦合：**要保留 `index.d.ts` 就必须保留全部 25 个 function 文件**，不能只挑几个。
- 上游类型有五类隐式外部依赖：
  - 自定义工具类型（大量出现于 `character.d.ts` / `worldbook.d.ts`），上游依赖外部包注入全局命名空间，本项目不再引入。
  - `z` 来自 `zod`，上游在 `global.d.ts` 用 `declare const z: typeof import('zod')` 注入。
  - `JQuery` 来自外部 jQuery 类型包，上游需要放宽 UMD 全局访问。
  - lodash / toastr / vue 的类型包：它们只出现在注释里，不影响类型图。
  - 根 `global.d.ts` 的 `*.vue`、`YAML` 与 jsdelivr 模块块与本次移植无关。
- `slash_command.txt` 共 275 行，按「生成 / 事件 / 注入 / 音频 / 扩展 / 变量 / 消息」分组，是 STScript 的实用速查表；本项目只保留命令名与我们自写的用途备注（见 `docs/tavern-helper-api/slash-commands.md`）。
- `auto-imports.zod.d.ts` 让 `z` 全局可用；`dump_schema.ts` 用于导出 MVU schema；`示例/角色卡示例/schema.json` 是 MVU 变量 schema，**不是**角色卡结构定义。
- `.agents/skills/` 含 4 个 SKILL：`mvu-character-card`、`mvu-variable-framework`、`tavern-helper-frontend`、`tavern-helper-script`。本项目只借鉴 `tavern-helper-script` / `frontend` 的接口用法，不引入 MVU 变量框架。
- **结论**：上游类型目录不可直接搬入（许可不兼容，且强耦合），本项目改为 clean-room 自写最小声明 `src/types/st-host.d.ts`（已弃用：因上游为非商业许可 NC，改为 clean-room 自写）。

## 三、打包与构建逻辑

- 构建入口是 580 行的 `webpack.config.ts`，多入口，入口靠**目录内 `index.ts` 自动发现**（`src/` 下按文件夹扫描）。
- 产物统一为 `dist/<去掉首段目录>/index.js`；目录里存在 `index.html` 时即视为 iframe 界面产物。
- 强制单 chunk（运行时依赖由外部提供），不做代码分割。
- 使用 `ts-loader` 且 **`transpileOnly: true`**：webpack 构建**从不做类型检查**，类型错误只能靠单独的 `tsc` 兜底。
- `externals` 把 jquery / lodash / vue / yaml / zod 映射到全局，其余包改写成 jsDelivr `+esm` URL（`webpack.config.ts:522-576`）。这对 ST 扩展是**致命问题**：
  - 扩展运行在酒馆页面，没有这些全局变量；
  - 运行时从 CDN 拉模块意味着离线不可用、版本不可控、隐私与审查风险；
  - ST 扩展的加载顺序与 CSP 也不保证外部 ESM 可用。
- 热重载靠 webpack watch + socket.io `6621` + 酒馆助手实时监听；这套链路需要酒馆助手与在线页面配合。
- 模板**没有 `manifest.json`**（酒馆扩展清单缺失）、**没有测试框架**、**没有 `pnpm dev`**（只有 `watch`）。

**结论：弃 webpack，改 esbuild 双产物**——IIFE 给 ST 扩展、ESM 给酒馆助手，本地打包、零 CDN、零全局依赖、构建期可做类型检查。

本项目的对应实现：

| 上游能力 | 本项目替代 |
| --- | --- |
| 多入口自动发现 | 固定入口 `src/index.ts` + 显式两份产物 |
| `dist/<x>/index.js` | `dist/index.js`（IIFE）+ `dist/tavernhelper/index.js`（ESM） |
| webpack watch + socket.io | `esbuild.context().watch()` + `fs.watch` 资源复制 |
| 无 manifest | `manifest.json` → 构建时注入 `version` |
| 无测试 | Vitest + happy-dom |
| 无类型检查 | `pnpm check` 内联 `tsc --noEmit` |

## 四、角色卡解包/打包

`tavern_sync.mjs`（约 2.2 MiB / 2,307,654 字节）的真实能力边界：

- `pull` 必须连接酒馆 socket（6620），属于在线同步；
- `bundle` 是本地 YAML → PNG，属于**打包**；
- **没有解包能力**；`to_character` 函数不存在；`png_chunks_extract` 只是 npm 包调用。
- 因此「把 PNG 卡拆成可编辑目录」只能自写。

PNG 卡事实：

- `chara` 与 `ccv3` 都是 PNG `tEXt` chunk，值为 **UTF-8 JSON 的 base64**。
- 模板生成的 `chara` 其实也是 V3（`ignored_fields` 注入了 `spec: chara_card_v3`），**不能假设 chara 是 V2**。
- 解包优先级：先 `ccv3`，失败/缺失回退 `chara`；两者不同则采用 `ccv3` 并在 warnings 记录。

字段映射（本项目 `normalizeCard` 的读取路径）：

| 归一化字段 | 上游路径 | 备注 |
| --- | --- | --- |
| `name` | `data.name` | V1 时直接在根 |
| `description` | `data.description` | 字符串守卫 |
| `firstMessage` | `data.first_mes` | |
| `alternateGreetings` | `data.alternate_greetings[]` | 去空、去重、剔除与 first 相同项 |
| `creatorNotes` | `data.creator_notes` | |
| `creator` | `data.creator` | |
| `characterVersion` | `data.character_version` | |
| `worldbookName` | `data.extensions.world` | 绑定世界书名 |
| `regexScripts` | `data.extensions.regex_scripts[]` | 数组守卫 |
| `helperScripts` | `data.extensions.tavern_helper.scripts[]` | ScriptTree，folder 递归展平（深度 ≤ 8） |
| `helperScripts`（回退） | `data.extensions.TavernHelper_scripts` | 仅旧卡防御 |
| `characterBook` | `data.character_book` | `entries` 数组/对象双形态 |

自研 CLI 算法（`scripts/card-tools/unpack-card.ts`）：

1. `readFile` → `Uint8Array` → `png-chunks-extract`；
2. 过滤 `tEXt` → `png-chunk-text.decode` 得 `{keyword, text}`；
3. `decodeCardFromTextChunks`：base64 → UTF-8（`TextDecoder`）→ `JSON.parse`，按 ccv3 → chara 优先；
4. `normalizeCard` 做类型守卫，坏字段给空值、绝不抛异常；
5. 输出 `card.json` / `meta.json` / `avatar.png` / `first_message/` / `worldbook/` / `scripts/` / `SUMMARY.md`。

**结论：自写 `png-chunks-extract@1` + `png-chunk-text@1` 的解包 CLI**，无在线依赖、无官方素材写入、PNG 与 JSON 双输入、只读原始卡。

## 五、取舍建议表

| 项 | 保留 | 改造 | 丢弃 | 对应本仓库路径 |
| --- | --- | --- | --- | --- |
| 类型声明 | — | **不复制**；已改为自写 `src/types/st-host.d.ts` | 上游全部 `.d.ts` | `src/types/st-host.d.ts`（已弃用：因上游为非商业许可 NC，改为 clean-room 自写） |
| 全局声明 | — | 不引入上游全局声明 | 上游 `global.d.ts` 全块 | `src/types/st-host.d.ts`（已弃用：因上游为非商业许可 NC，改为 clean-room 自写） |
| 上游工具类型 | — | 不引入 | 上游外部依赖类型 | 无（已弃用：因上游为非商业许可 NC，改为 clean-room 自写） |
| 构建 | 自动多入口思路 | esbuild 双产物（IIFE + ESM） | webpack / ts-loader / jsDelivr externals | `scripts/build.mjs` |
| 热重载 | — | esbuild `context().watch()` | socket.io 6621 | `scripts/build.mjs --watch` |
| 清单 | — | 自建 `manifest.json` 并由构建注入版本 | 无 | `manifest.json` → `dist/manifest.json` |
| 测试 | — | Vitest + happy-dom + fake-indexeddb | 无测试框架 | `vitest.config.ts`、`tests/**` |
| 角色卡 | chunk 优先级规则 | 自写 inspect/unpack CLI | `tavern_sync pull/bundle` | `scripts/card-tools/**` |
| 产物命名 | `dist/<name>/index.js` 直觉 | `dist/index.js` + `dist/tavernhelper/index.js` | 复杂去首段映射 | `scripts/build.mjs` |
| 技能文档 | STScript 速查 | 只保留命令名 + 原创备注 | MVU 变量框架技能 | `docs/tavern-helper-api/slash-commands.md` |
| 协议处理 | — | clean-room 重写，不保留上游文本 | 与 GPL 混写 | `src/types/st-host.d.ts`、`THIRD-PARTY-NOTICES.md` |
