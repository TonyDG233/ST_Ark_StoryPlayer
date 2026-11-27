# SillyTavern / 酒馆助手真实运行可用性与导演 Harness 改造规范（v2）

> 文档状态：v2.1 已全部落地并完成真机验收（Batch 1–3、Prompt 单一 JSON 真源、1:1 原版地点动效、PC/移动端全屏与样式隔离、导演三人自动外扩均已实现）  
> 最新基线：从 `2a0f2d8`（Batch 1）连续推进至 `b823035`、`ebd18ed`  
> 适用范围：SillyTavern 原生扩展（`dist/index.js`）与酒馆助手 / JS-Slash-Runner 单体脚本（`dist/tavernhelper/ark-story-player.tavernhelper.json`）  
> 脱敏声明：本文仅记录接口契约、结构标签类型、共存边界与统计口径，**不含**任何角色卡世界书/设定正文、旧插件私有内容、官方剧情原文或本机绝对路径。

---

## 0. 根因取证与共存体检

### 0.1 导入真实酒馆后「无日志、看不到按钮」的 5 处真实根因

对照 `reference/tavern_helper_template/@types/`、JS-Slash-Runner 运行机制、SillyTavern `#message_template` 真实 DOM 结构，以及 `src/tavernhelper-entry.ts`、`src/app/mount.ts`、`src/adapters/st-host.ts` 基线源码：

| 编号 | 现象 | 源码位置（基线 `9390c9c`） | 真实根因 |
| --- | --- | --- | --- |
| **F1** | 酒馆助手「脚本日志」与 DevTools **完全空白** | `src/tavernhelper-entry.ts`、`src/app/mount.ts:517-530` | JS-Slash-Runner 向脚本 iframe 注入 `log.js` 采集 `console.log/info/warn/error`；但旧版入口零 `console.*` 输出，且 `bootstrapSelfContained` 用空 `catch { return null; }` 静默吞掉了所有异常。 |
| **F2** | 聊天消息楼层**肉眼看不到播放按钮** | `src/adapters/st-host.ts:354-357` | SillyTavern 真实 `#message_template` 中 `.extraMesButtons` 默认隐藏（需点 `...` 才展开），旧代码优先将按钮塞进 `.extraMesButtons` 导致物理不可见。 |
| **F3** | 酒馆助手输入栏无常驻入口按钮 | `scripts/build.mjs:311-314` | `.tavernhelper.json` 中 `button: { enabled: false, buttons: [] }`，既未注册原生脚本按钮，也未调用 `appendInexistentScriptButtons` 或 `toastr`。 |
| **F4** | 宿主事件解绑与事件覆面存在差异 | `src/adapters/st-host.ts:397-430`、`src/types/st-host.d.ts:13` | 真实 `SillyTavern.eventSource` 提供 `on`/`once`/`makeLast`/`removeListener` 而**无 `off`**；且遗漏 `MORE_MESSAGES_LOADED`、`MESSAGE_RECEIVED`、`GENERATION_STARTED/ENDED/STOPPED`、`MESSAGE_UPDATED`、`MESSAGE_DELETED`。 |
| **F5** | 异步 `#chat` 挂载与 `chatId` 读取滞后 | `src/adapters/st-host.ts:215-230, 381-390` | `<script type="module">` 早于 `#chat` 填充时单次同步查 `#chat` 会丢失观察器；权威聊天 ID 应优先读 `SillyTavern.getCurrentChatId()`。 |

### 0.2 与旧项目 `ST_Ark_StatusBar`（`Ark_UI` 插件）只读共存体检表

经对同生态旧项目 `ST_Ark_StatusBar`（`Ark_UI`）的只读体检，盘点其全局挂载面与防冲突约束如下（**100% 和平共融、零冲突 Bug**）：

| 维度 | `ST_Ark_StatusBar`（`Ark_UI`）现状 | 本项目（`ST_Ark_StoryPlayer`）防冲突规范 | 冲突结论 |
| --- | --- | --- | --- |
| 全局窗口锁 / 句柄 | `window.parent.__ARK_STATUSBAR_ACTIVE_LOCK__` | `window.parent.__ARK_STORY_PLAYER_RUNTIME__`、`ArkStoryPlayerTavernHelper` | 零冲突 |
| `<body>` 根挂载点与层级 | `.ark-global-statusbar-mount-point` + `#ark-ui-root`，`position: fixed; z-index: 9999` | `#ark-story-player-root`（`.ark-player`），`position: fixed; z-index: 99990`，默认 `hidden` | 零冲突：剧场全屏时位于 `Ark_UI` 之上，关闭后 100% 让出视野与交互 |
| 楼层内 DOM 挂载位置 | **关键发现**：每 500ms 轮询 `#chat > .mes[mesid="0"] .mes_text`，在 `swipeId === 0` 时会执行 **`containerEl.innerHTML = ''`** 挂载 `.ark-startup-mount-point`，在 `swipeId > 0` 时向 `.mes_text` 末尾追加 `.ark-return-btn-mount-point` | **严禁向 `.mes_text` 内部插节点！** 最新 AI 楼层底栏按钮必须挂载在 `.mes_block` 内 `.mes_text` 之后的独立兄弟容器（或 `.mes` 末尾独立容器）`.ark-sp-latest-floor-dock`，并加 `isolation: isolate; clear: both;` | 零冲突：即便第 0 楼为最新楼且触发了开局 UI 重写 `.mes_text`，本项目按钮绝不被清空或重叠 |
| 酒馆助手脚本按钮名 | `📖 控制台开关`（`appendInexistentScriptButtons` + `getButtonEvent`） | **`Ark播放器`**（`.tavernhelper.json` 原生声明 + `appendInexistentScriptButtons` 幂等兜底） | 零冲突 |
| 自定义 DOM 事件名 | `ark:identity-updated`、`ark:chat-mount-startup`、`ark:chat-mount-return`、`ark:chat-unmount-all`、`ark:system-toggle`、`ark-interceptor-triggered` | 全部自定义事件严格使用 **`ark-sp:*`** 前缀，绝不占用裸 `ark:` 命名空间 | 零冲突 |
| CSS 作用域与类名前缀 | Tailwind v4 作用域限定在 `.ark-global-statusbar-mount-point`；组件类名使用 `.ark-panel` / `.ark-button` / `.ark-progress` 等 `.ark-*` | 全部样式严格限定在 **`.ark-sp-*`**（及 `.ark-player`）；样式标签固定 `#ark-story-player-style`（与 `teleportStyle` 的 `<div script_id>` 独立） | 零冲突 |
| 宿主事件与发送链路 | 使用 `SendInterceptor` 拦截发送、自动维护世界书条目、`CHAT_CHANGED` | 本项目默认零修改世界书、绝不拦截发送、仅只读监听消息与生成事件 | 零冲突 |
| 未来吸收/演进预留 | 具备世界书管理、MVU 变量、状态栏等独立能力 | 本项目 `src/adapters/` 与设置抽屉保留显式用户触发扩展口，未来可按需吸纳能力而不破坏默认零侵入 | 架构就绪 |

---

## 1. 模块一：启动可观测性、结构化日志与运行诊断面板（Batch 1 落地）

### 1.1 结构化日志与脱敏环形缓冲（`src/adapters/runtime-logger.ts`）

- 统一日志格式：`[ArkStoryPlayer vX.Y.Z][stage] <message> | key=val ...`
- 输出通道：
  1. 向 `scriptWindow.console` 输出（直通 JS-Slash-Runner `log.js` 的「脚本日志」面板）；
  2. 严重错误或开启 `debugLogs` 时同步向 `hostWindow.console` 报错，彻底消除空 `catch` 静默吞错；
  3. 维护最近 **200 条** 脱敏内存环形缓冲（自动脱敏 `sk-*` / `apiKey` / `Bearer` 凭证，绝不写入聊天原文），供设置抽屉「运行诊断」Tab 实时展示与一键复制。
- 8 个必打点阶段：`[boot]`、`[host]`、`[ui]`、`[catalog]`、`[event]`、`[director]`、`[cache]`、`[teardown]`。

### 1.2 新触发入口改造（修订项 #3：彻底放弃全楼层 `.mes_buttons` 依赖）

1. **主入口：酒馆助手输入栏原生脚本按钮 `Ark播放器`**
   - `.tavernhelper.json` 默认配置 `button: { enabled: true, buttons: [{ name: 'Ark播放器', visible: true }] }`；
   - 运行时优先通过 `eventOn(getButtonEvent('Ark播放器'), ...)` 绑定点击事件，并用 `appendInexistentScriptButtons([{ name: 'Ark播放器', visible: true }])` 兜底（手动粘贴脚本同样生效）；
   - 点击 **`Ark播放器`** 行为：
     - 若当前存在 AI 回复楼层：直接打开全屏剧场并播放最新一条 AI 楼层（已缓存秒开，未缓存按配置调用导演；若尚未填 API Key 则平滑展示顶部引导条一键直达 `AI 导演配置`）；
     - 若当前聊天尚无 AI 楼层：直接打开剧场设置/诊断面板，方便先填 Key 与检视启动状态。
2. **辅入口：仅最新一条 AI 楼层底部的独立快捷栏（`.ark-sp-latest-floor-dock`）**
   - **不再向全部历史楼层的 `.mes_buttons` / `.extraMesButtons` 批量塞按钮**；
   - 仅定位当前聊天**最新一条非用户、非系统 AI 楼层（`.mes[mesid]`）**，在其 `.mes_block` 底部（`.mes_text` 之后的独立兄弟节点，绝不进入 `.mes_text` 内部）挂载高隔离底栏容器 `.ark-sp-latest-floor-dock`（`display: flex; clear: both; isolation: isolate; position: relative; z-index: 2;`），彻底隔离楼层内正则状态栏、折叠面板与 `ST_Ark_StatusBar` 开局 UI；
   - 按钮随最新 AI 楼层动态迁移（旧楼层自动卸载），呈现三态：
     - 未缓存：`▶ 方舟剧场 · 导演并播放`
     - 导演中：`⏳ 正在导演本楼…`（带并发锁防重复点击）
     - 已缓存：`▶ 方舟剧场 · 已缓存` + 旁侧轻量 `↻ 重演` 按钮
3. **启动 Toast（`D3` 已拍板）**
   - 默认开启（`showBootToast: true`）：启动就绪时若检测到 `toastr.info`，弹出 3 秒轻量通知 `方舟剧情播放器 vX.Y.Z 已就绪`，可在设置抽屉关闭。

### 1.3 设置抽屉三 Tab 收敛：新增「运行诊断」Tab

在设置抽屉顶部 Tab 栏收敛为 **`播放设置`** / **`AI 导演配置`** / **`运行诊断`**（沿用深炭黑 + `#ffcf28` 视觉）：
- **环境体检**：运行形态（原生扩展 / 酒馆助手 iframe 穿透）、版本、宿主上下文、`chatIdentity`、AI 楼层数、最新楼按钮挂载状态、IndexedDB 后端与已缓存楼层数；
- **目录与资产覆盖**：目录来源（`embedded` / `fetch`）、角色实体/立绘包、背景语义覆盖、BGM 数、表情覆盖；
- **最近导演指标**：模型、`indexMode`、耗时、Prompt/Cache Hit Token；
- **实时脱敏日志流** + 快捷按钮「重新同步最新楼按钮」「复制脱敏诊断报告」。

---

## 2. 模块二：真实事件触发时机、Swipe 隔离与重演流（Batch 1 落地）

### 2.1 三种触发模式（`D1` 已拍板：默认 `manual`）

- **`manual`（默认）**：完全由用户点击 `Ark播放器` 或最新楼底部按钮按需触发，后台零自动 API 请求；
- **`auto_prefetch`**：AI 新回复稳定落地后后台静默导演写入缓存，不弹全屏遮挡聊天，按钮变为「已缓存」随时秒开；
- **`auto_play`**：AI 新回复稳定落地后自动导演并弹出全屏剧场。

### 2.2 真实事件修复与防抖并发控制

1. **事件桥接与干净解绑**：优先使用酒馆助手全局 `eventOn(tavern_events.XXX, fn)`，原生扩展回退 `ctx.eventSource.on` + `removeListener ?? off`（彻底修复 `off` 不存在导致的泄漏）。
2. **动态读取权威事件与聊天 ID**：从 `tavern_events` / `ctx.eventTypes` 动态读取 `CHAT_CHANGED`、`GENERATION_STARTED`、`GENERATION_ENDED`、`GENERATION_STOPPED`、`CHARACTER_MESSAGE_RENDERED`、`MESSAGE_RECEIVED`、`MORE_MESSAGES_LOADED`、`MESSAGE_SWIPED`、`MESSAGE_EDITED`、`MESSAGE_UPDATED`、`MESSAGE_DELETED`；chatId 优先调用 `SillyTavern.getCurrentChatId()`。
3. **异步 `#chat` 挂载兜底**：若启动瞬间 `#chat` 尚未存在，挂载浅层 `body` 观察器待 `#chat` 出现后立即切换为 `#chat` 观察器。
4. **流式防半截与中止保护**：`GENERATION_STARTED` 置生成中标志；`GENERATION_STOPPED` 仅刷新按钮不触发自动导演；`GENERATION_ENDED` / 稳定 `CHARACTER_MESSAGE_RENDERED` 经 350ms 防抖后再判定自动触发。
5. **四元组并发锁与失效清理**：
   - 键：`${chatIdentity}::${mesId}::${swipeId}::${contentHash}`；
   - `inFlightRuns` Map 确保同一楼层正在预导演时用户点击直接复用同一个 Promise，绝不重复计费；
   - `MESSAGE_SWIPED` / `MESSAGE_EDITED` 自动切换缓存键并刷新底栏按钮；
   - `MESSAGE_DELETED` 自动清理该聊天 `mesId >= deletedMesId` 的过期缓存记录，防止楼层号前移错位。

---

## 3. 模块三：持久化历史与「双模式聊天记录 + 防误触纵栏」（Batch 1 落地）

### 3.1 IndexedDB v2 Schema（含 `directorScratchpad` 预留字段）

升级 `ark-story-player-director-cache` 至 **`DB_VERSION = 2`**（`onupgradeneeded` 补索引，`upgradeEntry` 无损兼容 v1 记录）：

```ts
export interface UsedAssetsSummary {
  readonly backgrounds: readonly string[];
  readonly bgms: readonly string[];
  readonly portraitPacks: readonly string[];
  readonly lastSpeaker?: string;
  readonly lastLineExcerpt?: string;
}

export interface FloorDirectorCacheEntry {
  readonly schemaVersion: 2;
  readonly key: string;
  readonly chatIdentity: string;
  readonly mesId: number;
  readonly swipeId: number;
  readonly contentHash: string;
  readonly mode: CompactIndexMode;
  readonly jsonl: string;
  readonly startSnapshot: CompressedStageSnapshot | null;
  readonly endSnapshot: CompressedStageSnapshot;
  /** 兼容 v1 读取方的别名，始终与 endSnapshot 一致。 */
  readonly nextStageSnapshot: CompressedStageSnapshot;
  readonly usedAssetsSummary: UsedAssetsSummary;
  /** 预留给 Batch 2 导演专属可编辑记事板（按楼层演进存储）。 */
  readonly directorScratchpad?: string | null;
  readonly warnings: readonly string[];
  readonly infos: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastAccessedAt: string;
  readonly approxBytes: number;
}
```

- 新增复合索引 `by_chat_mes`（`['chatIdentity', 'mesId']`）与 `by_last_accessed`（`lastAccessedAt`）；
- 新增 `listByChat(chatIdentity)`、`deleteFromMesId(chatIdentity, fromMesId)`、`clearChat(chatIdentity)` 与 LRU 自动裁剪（总条目 ≤ 500 或估算体积 ≤ 20 MB，优先保护当前活跃聊天的最近 50 楼）。

### 3.2 播放器内置聊天记录（LOG）双模式视图与防误触跳转纵栏（修订项 #4）

将跨楼层浏览与回溯能力深度整合进播放器内置 `LOG` 抽屉，**无需退出剧场回到酒馆**：

1. **顶部双视图一键切换**：
   - **模式 A：`方舟记录`**（默认，展示当前楼层已演绎的对话节拍，点击单句立即跳回该帧；后续迭代中将逐步精修为真方舟原版视觉）；
   - **模式 B：`酒馆原消息`**（只读拉取当前聊天的全部原消息列表，按楼层展示发言人、楼层号 `#N`、用户/角色区分、原始纯文本排版与「已渲染/未渲染」徽标，方便用户在剧场内直接通读完整原消息而不反复退出剧场）。
2. **侧边已渲染楼层快速跳转纵栏（`.ark-sp-floor-rail`）**：
   - 在 LOG 抽屉右侧常驻一条清晰紧凑的纵向导航栏，动态列出当前聊天中**所有已经导演/缓存过的楼层快捷按钮**（显示 `#N`、角色简名、当前所在楼层金色高亮）；
   - **强制防误触二次确认机制**：
     - 首次点击纵栏中任意非当前楼层按钮时，**绝不立刻切楼打断当前演出**，而是弹出清晰的内联确认浮条（并让该按钮进入待确认高亮态）：
       `确认跳转至第 #N 楼（<角色名>）？` + **`[确认跳转]`** + **`[取消]`**（同时再次点击同一待确认按钮亦可确认，或点取消/其他处自动复位）；
     - 用户显式确认后，立即基于该楼缓存的 `jsonl` + `startSnapshot` 无损重构开场舞台并切换播放，零 API 消耗；
     - 在纵栏或 LOG 顶部同时保留当前楼层的 `↻ 重新导演本楼` 快捷按钮（同样带二次确认防误烧 Token）。

---

## 4. 模块四：Agentic 导演 Harness v2（修订项 #1、#2、#6 — Batch 2 落地）

> 本章节为 **Batch 2** 完整架构蓝图（Batch 1 已在 IndexedDB v2 预留 `directorScratchpad` 字段，待用户审阅 Batch 1 验收与本方案后启动实现）。

### 4.1 两段式非破坏区块预标与 AI 最终定音（修订项 #1）

**严禁强行限定从 `<content>` 提取正文！** 不同玩家的酒馆预设/正则格式五花八门，强筛选极易误杀正文。改为**只标注、不粗暴删光**的两段式协作管线：

```mermaid
flowchart LR
    Raw["原始楼层只读文本\n+ message.variables[swipeId]"] --> PreTag["轻量脚本预分类器\nblock-pretagger.ts（纯函数）"]
    PreTag -->|"仅剥离明确无误的 CSS/JS/注释"| Tagged["结构化区块标注稿\n[BLOCK id=b1 hint=疑似思考链]\n[BLOCK id=b2 hint=高文本密度/主叙事候选]\n[BLOCK id=b3 hint=强结构化/低密度·疑似状态栏]\n[BLOCK id=b4 hint=疑似玩家选项块]"]
    Tagged --> AI["导演 AI 最终裁定\n决定哪些演成对白/旁白\n哪些仅作场景线索参考\n哪些选项转为 Decision"]
    AI --> Decision["可选：原生 Decision 选项 UI\n支持玩家剧场内点选复用"]
```

1. **脚本预分类器（`src/core/director/block-pretagger.ts`）**：
   - 仅安全剔除绝对非叙事的 `<style>...</style>`、`<script>...</script>`、`<!-- ... -->`；
   - 对其余 XML/HTML/Markdown 区块按启发式特征（标签名语义、标点与中文句子密度、KV 键值对占比、列表项格式、数值/进度条占比）打上轻量**辅助判断提示**，不删除正文：
     - `hint="probable_cot"`：`<think>`/`<thinking>`/`<thought>`/`<silu>` 等思考链块（默认折叠摘要或标为「疑似思考链，通常不朗读」）；
     - `hint="probable_status"`：强结构化/低自然语言密度区块（如 `<StatusPlaceHolderImpl/>`、`<UpdateVariable>`、状态表格/HTML 卡片，外加 `message.variables[swipeId]` 提炼的 MVU 线索摘要）；
     - `hint="probable_choices"`：疑似玩家对话选项区块（如 `<options>`/`<choices>`、编号选项列表、带选项标记的末尾区块）；
     - `hint="probable_prose"`：高自然语言密度正文候选（**绝不假设必须在 `<content>` 内**，裸文本、任意自定义标签包裹的正文均平等保留）。
2. **AI 最终定音**：由导演综合区块提示与上下文裁定演出边界——即使某预设把正文放在非常见标签里也能准确演出；若存在状态栏/元信息块则只吸收其地点/时间/人物状态作为选图参考，绝不把状态栏朗读成旁白。
3. **对话选项复用为播放器原生 `Decision`**：
   - 扩展导演 JSONL 协议支持可选终拍 `decision: { options: string[], values?: string[] }`（通过编译层映射为 `flow.decision` IR）；
   - 当原消息末段包含玩家对话选项时，导演可将其原意保留为剧场 `Decision` 选项面板。

#### 4.1.1 过长叙述 / 对话防滚动条双保险裁切

- **第一道保险（Harness 提示词约束）**：在 100% 静态 System Prompt 中明确约束每拍 `text` 舒适长度为 **40–90 字**（上限 ≤ 100 字），要求导演遇到大段环境描写、心理独白或长发言时主动按语义/句读拆成多条连续节拍，严禁把整段数百字塞进单个对话框。
- **第二道保险（TypeScript 确定性兜底裁切器 `src/core/text/beat-splitter.ts`）**：
  - 在 `compileFromAnnotations` 编译 `text.say` / `text.narrate` 时，对可见纯文本超过安全阈值（默认 `100` 字）的节拍执行纯函数自动切片；
  - 切点优先级：句末标点（`。！？…!?\n`，自动吸收紧随右引号/右括号 `”」』）`） → 次优分句标点（`；，、—：`） → 安全字数边界；
  - 完整维护富文本标签栈（`<color=...>` / `<b>` / `<i>` 等），在切点处逆序闭合、在下段开头正序重开，绝不撕裂富文本标签，同时完整保留 `speaker` 与当前舞台立绘/背景状态，确保**哪怕模型偷懒输出超长段，对话框也永远不会被迫出现滚动条**。

### 4.2 全效果器提示词指导手册（Effector Playbook，修订项 #2）

引擎侧维护一份机器可校验、与 `src/core/ir/schema.ts` 同步的**效果器提示词手册**（`src/core/director/effector-playbook.ts`），清晰告知导演每个已实装效果器的**视觉表现、适用时机、推荐参数、组合套路与禁止边界**：

| 效果器 | 视觉表现与真实行为 | 适用叙事场景 | 推荐参数与组合套路 | 禁止 / 避坑边界 |
| --- | --- | --- | --- | --- |
| `background` / `largeBg` | 全屏 16:9 场景底图，支持切场淡入；大背景支持缓慢平移滚屏 | 开场定场、明确转场、回忆切入 | 转场配 `fade(out→in)`；未换场则省略沿用 | 禁止同一对话内每句乱换背景 |
| `actors` (`enter`/`pose`/`exit`) + `focus` | 左(0)/中(1)/右(2) 三槽位立绘，`focus` 槽位高亮、非焦点自动压暗 | 角色登场、换表情/形态、离场、对话轮换 | 单人用 `slot=1`，双人 `0/2`，三人 `0/1/2`；发言人同步切 `focus` | 禁止无剧情理由频繁退场再入场；未换装/战损时保持同 `packId` |
| `cameraShake` | 镜头高频抖动后回稳 | 爆炸、近身斩击、剧烈撞击、惊雷 | 轻震 `amplitude: 8-14, 180-250ms`；重击 `20-32, 300-450ms`；常配 `flash` + 打击 `sfx` | **严禁**普通吵架/每句对话滥用震屏（单楼建议 ≤ 2 次） |
| `flash` | 短瞬全屏叠色闪光（白/红/青等） | 刀光、炮火、闪电、痛觉冲击、记忆闪回 | 闪白 `#ffffff 120-200ms`；受创闪红 `#cc2222 150-220ms` | 禁止连续两拍全屏强闪造成光敏不适 |
| `fade` (`in`/`out`) | 全屏黑/白幕渐变遮罩 | 场景切换、时间跳跃、昏迷、回忆开闭 | 转场 `250-450ms`；时间大跨度 `500-600ms` | 禁止 `fade out` 后忘记切景或 `fade in` 导致长时间黑屏 |
| `bgeffect` / `effect`（粒子与屏幕特效） | 持续环境粒子（雨/雪/火星/尘埃/雾/光斑）与瞬时战斗/故障特效（`slash`/`spark`/`glitch`） | 雨夜、雪原、火场、源石尘埃、信号干扰、交锋瞬间 | 环境粒子开场设一次、转场显式关闭；打击特效配 `cameraShake` | 禁止同时叠加多种矛盾天气粒子（如雨+雪+火星）；室内场景慎用室外降水粒子 |
| `curtain` / `blocker` / `backgroundTween` | 局部压暗幕布、黑边压迫、镜头推拉缩放 | 心理独白、紧张逼近、特写强调 | 心理活动轻压幕布 `alpha 0.3-0.45` | 结束后务必恢复清晰度 |
| `sticker` / `subtitle` / `interlude` | 屏幕中央无框浮字 / 章节过场字幕 | 章节标题、时间地点报幕、极短心理独白 | 报幕 1–2 行短句，随后恢复正常对话框 | 禁止把长段正常对话塞进 `subtitle` 造成遮挡 |
| `decision` | 居中多选项交互条 | 原消息末段包含玩家对话选项时 | 保留原选项措辞，2–4 项为宜 | 仅当原文确有选项时使用，严禁无中生有编造选项 |

### 4.3 导演专属可编辑记事板（Director Scratchpad，修订项 #6.2）

- **定位**：每条聊天在 IndexedDB v2 维护一块随楼层演进的轻量跨轮记事板（上限 **≤ 300 字**），让导演自己记录“演到现在是什么局势”，彻底减少反复翻查历史聊天记录的轮次。
- **极简结构约束（留足 AI 自主发挥空间）**：
  - 仅约定 3 个轻量推荐锚点：`【当前场景与时间】`、`【在场与近期角色状态】`、`【导演备忘/氛围与伏笔】`；
  - 导演可在单楼 JSONL 末行输出可选控制帧：`{"slice": <n>, "op": "director.scratchpad", "payload": {"note": "..."}}`（纯控制帧，不进入播放器 `StageScript`，编译层剥离后回写 IndexedDB v2 的 `directorScratchpad` 字段）；
  - 若导演未更新记事板，自动沿用上一楼的 `directorScratchpad`。

### 4.4 Agent 原生类文件只读检索工具（`ls` / `read` / `grep`，修订项 #6.3）

将宿主内存中的增量聊天数据、资产目录与效果器手册抽象为 **Agent 最擅长的虚拟只读文件系统**（纯内存、零磁盘 IO、不依赖重型数据库查询 API），通过 3 个通用工具统一服务：

| 虚拟路径 | 内容来源（纯只读内存） | 典型用途 |
| --- | --- | --- |
| `/chat/index` | 当前聊天楼层清单（`#mesId \| role \| speaker \| chars \| cached`） | `ls /chat` 快速了解前文楼层分布 |
| `/chat/floor_<N>.txt` | 第 `N` 楼经预分类后的轻量文本（自动硬截断每楼 ≤ 260 字，单次 `read` 最多返回 3–5 楼窗口 / 总计 ≤ 900 字） | `read` 精准回看前 1–3 楼上下文 |
| `/catalog/characters.tsv` | 全量角色实体/立绘包/形态/别名表（已过滤 `visualDuplicateOf` 冗余包） | `grep` 按角色名/别称检索真实 `packId` |
| `/catalog/backgrounds.tsv` | 全量 1,081 场景背景语义表（`id \| region \| setting \| time \| label \| keywords`） | `grep` 按地域/氛围/室内外查背景 |
| `/catalog/bgm.tsv` | 全量 BGM 曲目氛围与强度表 | `grep` 按情绪/强度查曲目 |
| `/docs/effectors.md` | 详细效果器参数手册（未来扩展更多效果器时可按需 `read`） | 按需查阅复杂效果器组合 |

**4 个 Agent 原生工具签名**（均按默认 `full` 索引模式开放，设置项支持自定义 `maxAgentTurns` 默认 15 轮与 `maxContextTokens` 默认 400K；不再硬锁“每楼仅读 1 次”，改由单次输出字符硬上限与流程结束主动清空 VFS 快照防内存累积）：
1. `vfs_ls({ path })` — 列出虚拟目录项（`/chat`、`/docs`；`tiered` 模式额外挂载 `/catalog`）；
2. `vfs_read({ path, startLine?, lineCount? })` — 分页读取 `/chat/schema`、`/chat/index`、`/chat/floor_<N>.txt`、`/docs/effectors.md` 等虚拟文件；
3. `vfs_grep({ path, pattern, limit? })` — 按关键词/正则跨楼或检索目录命中片段与上下文；
4. `search_prts_wiki({ query, assetKey? })` — 在线只读查证未打标 BGM 曲风/干员别称/背景语义，自动写内存+本地缓存二次零耗时复用。

> **全仓提示词唯一真源**：所有系统提示词、效果器手册、工具描述、运行时收敛与格式自修复模板均已统一收口至 `src/core/director/default-prompts.json`（多行按 `string[]` 存，附 `_map` 消费映射），并移除所有“省轮次”抑制措辞、显式注入 `maxAgentTurns`、取消一刀切配乐禁令改为鼓励查证后的反差配乐。`pnpm prompt:dump` 预览头部同步标注该真源路径。

### 4.8 演出与宿主交互收口增强（Batch 3 实测后落地）

- **舞台状态机确定性护栏**：`stage.set` 硬切场自动清退未声明旧立绘/暗幕/环境粒子/地点卡；在场发言人防变黑自动纠偏 `focus="none"`；导演三人同屏（`slot 0/1/2`）自动水平外扩 `±100px`（`340/640/940`）并于退出三人态平滑收回 `440/840`；带 `speaker` 对白确定性剥离首尾匹配成对引号。
- **1:1 原版地点/时间跳转报幕（`LocationBanner` / `ui.location`）**：左下角无硬框四层结构（宽边扩散菱形波纹 + 外框白线 + 哑光银灰实心菱形 + 中心三段微动效白点→2×2四格风车→垂直罗盘指针），支持 `location: { title, subtitle? }` 与旧版地点型 `subtitle` 自动升级。
- **PC/移动端差异化全屏与宿主 CSS 硬隔离**：PC 端打开剧场默认铺满页面并由顶栏纯 SVG 图标 `.ark-sp-fullscreen` 按需切换浏览器全屏；移动端纯黑防透底（`#000000`）+ 静默尝试原生全屏/方向锁 + `.ark-player-viewport` 90° 自动横屏兜底（`播放设置` 可关）；`.ark-player` / `.ark-sp-skin` 采用 `(0,1,0)` 作用域重置与 `fonts.loli.net` 字体镜像阻断 SillyTavern 全局 CSS 污染。
- **实机验证与会话调试工具链**：受追踪脱敏脚本收敛至 `scripts/st-live/`，通过 `pnpm st:live:dump` 导出会话供 Playground 本地反复调试、通过 `pnpm st:live:verify` 默认硬拦截外发 LLM 请求实现严格零扣费实机热更新与全视口复拍。

### 4.5 渐进式披露的条件触发策略（遵循用户补充拍板）

- **当前阶段（Batch 2 早期实现）不强行过度拆分**：当前 `tiered` 静态索引仅 ~6K tokens（`full` ~22K tokens），完全在 DeepSeek KV Cache 甜蜜区内，**早期优先把静态前缀、预分类、效果器手册、记事板与 `vfs_*` 跑顺跑稳**；
- **条件触发时机**：当未来全量素材（全角色多形态 + 13 情绪表情矩阵 + 全背景语义 + 全 SFX/特效 + 道具/CG）合并体量**接近 100K+ tokens**，或完整素材库落齐后实测 AI 选图/演出精度出现上下文退化时，再依据当时稳定的 `data/` 真实 Schema 启用 **Skill 化分层渐进式披露**（常驻极薄能力地图 + `vfs_read` 按需加载子域字典）；
- 架构上通过 `vfs_*` 虚拟路径天然兼容：早期直接内联紧凑索引，未来无需推翻工具协议即可无缝切换为按需披露。

### 4.6 构建期 & 独立命令生成完整审查用 Prompt（`pnpm prompt:dump`，修订项 #6.4）

- 在 Batch 2 新增独立脚本 `scripts/dump-director-prompt.mjs` 与 `package.json` 命令 **`pnpm prompt:dump`**，并挂入 `pnpm build` 末尾（失败不破坏主包产物但输出明确警告）；
- 使用**纯合成脱敏样例**（样例聊天楼层 + 含状态栏/思考链/选项的样例楼层 + 样例记事板 + 真实构建目录）拼装出一份**100% 等价于发给模型的完整请求快照**，落盘至 gitignored 目录：`reference/prompt_preview/director_prompt_preview.txt`；
- 包含分段统计头（估算 System Tokens、User Tokens、Tools Tokens）与完整展开的 System Prompt、Effector Playbook、Tools JSON Schema、User Prompt，让人类与 Agent 一眼审阅提示词合理性，无需翻阅源码。

### 4.7 未来「导入 / 导出」扩展口预留（修订项 #6.5 — 仅留架构钩子，当前严禁实现）

在运行时目录装载层（`src/core/director/runtime-catalog.ts`）与导演提示词构建层（`src/core/director/compact-index.ts`）仅预留可选只读注入槽位与类型声明，**当前阶段明确不实现任何 UI 或文件解析逻辑**：
- `customPortraitOverrides?: CustomPortraitPackExtension[]`（预留：用户自定义角色立绘导入/导出）；
- `customDirectorPromptProfile?: CustomDirectorPromptProfile`（预留：用户自定义导演提示词导入/导出）。

---

## 5. 模块五：旁路新成果最小只读接入清单（Batch 2 落地，严守双线隔离）

| 旁路文件 | 当前规模与 Schema | 主线只读接入改动（Batch 2） |
| --- | --- | --- |
| `data/generated/background_semantics.json` | **1,081 / 1,081** 全量覆盖（`{ [bgId]: { label, summary, region, setting, indoor, timeOfDay, keywords } }`） | 重新打包嵌入 `dist/` 与 `.tavernhelper.json`；检索命中结果直接附带 `label`/`summary`；验证 `tiered`/`full` Token 预算。 |
| `data/overrides/character_states.json` | `packs`: **362**（含 **130** 个 `visualDuplicateOf` 重复包）；`groups`: **195**（含 `shortLabel`） | `scripts/build.mjs` 只读 overlay：合并 `entityId`/`packRole`/`stateLabel`；**从导演紧凑字典过滤 130 个 `visualDuplicateOf` 冗余包**，同时在 `resolvePortraitRef` 保留 alias 映射兼容旧剧本；将 `groups[].shortLabel` 并入形态标签。 |
| `data/overrides/character_names.json` | `names`: **506** 条已核验人名/别称（排除 `uncertain`） | `scripts/build.mjs` 只读 overlay 已核验人名与别称，绝不修改原文件。 |

---

## 6. 分批交付路线与验收门槛

| 批次 | 核心范围 | 验收与测试门槛 |
| --- | --- | --- |
| **Batch 1（本轮落地）** | `RuntimeLogger` + 3 Tab 设置抽屉（运行诊断）+ `Ark播放器` 脚本按钮 + 最新 AI 楼底栏高隔离按钮 + 真实 ST/TH 事件与并发锁 + IndexedDB v2（含 `directorScratchpad` 预留）+ LOG 双模式视图（方舟记录 / 酒馆原消息）+ 已渲染楼层防误触跳转纵栏 + `ST_Ark_StatusBar` 零冲突约束 | 主线 Biome、`pnpm typecheck`、`pnpm guard`、`pnpm test --run`、`pnpm build`、`pnpm e2e`（含最新楼底栏隔离、双模式 LOG、纵栏防误触确认、iframe 穿透重载与卸载清理），精准本地 commit |
| **Batch 2（下一轮）** | 非破坏区块预标器 + AI 最终定音 + 选项复用 `Decision` + 全效果器提示词手册 + 导演可编辑记事板 + `vfs_ls/read/grep` 工具 + `pnpm prompt:dump` + 旁路 1,081 背景 / 130 去重 / 506 人名只读合流（渐进式披露仅留接口，待大资产触发） | 全门禁 + 导演单测 + 生成脱敏 `director_prompt_preview.txt` 审阅 + 本地实测验证 |
| **Batch 3（收尾验真）** | 真实本机 SillyTavern + 真实方舟角色卡 Playwright 自动化实测：**桌面视口 + 移动端竖屏/横屏翻转**完整 UI 与触控验收 + 与 **`ST_Ark_StatusBar`（`Ark_UI`）同场启用共存验真**；**必须实拍并交付「演出完成后等待用户输入/交互的停靠态界面」截图** | 零 JS 报错、零 DOM 覆盖/遮挡冲突、零按钮失踪、横竖屏布局完整、演出结束等待用户输入停靠态实拍验收 |
