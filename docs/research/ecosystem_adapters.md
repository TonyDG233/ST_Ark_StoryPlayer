# 生态适配调研：外部记忆库只读适配

> Part A：`AlbusKen/shujuku`（龙血玄黄·数据库）外部记忆库只读适配调研
> 克隆：`reference/shujuku`（本地隔离区，永不入库），HEAD `597e1ef3d0d118ff079521eee626a18508096b6a`
> 方法：只读源码与产物，不运行插件、不修改输入仓库。以下结论均可按 `文件:行号` 复验。

## 1. 结论摘要

1. **许可证未声明**：仓库无 `LICENSE*`，`package.json` 无 `license` 且 `private: true`，`manifest.json` 无 `license` 字段；按默认著作权规则视为保留所有权利，**禁止复用代码与类型文本**，只能借鉴数据位置/字段名这类事实并自行实现。
2. 数据不走 MVU、不走酒馆变量（全仓库无 `getVariables`/`setVariables` 调用）。主数据挂在**聊天消息对象顶层**的 `TavernDB_ACU_*` 字段上；聊天级配置挂 `chat[0]` 与 `chatMetadata` 镜像；全局配置挂 `extension_settings` 命名空间，并有 IndexedDB 镜像。
3. 默认模板固定 8 表：地点/时间在**全局数据表**，人物状态在**主角信息表/重要角色表**，人际关系在**重要角色表 `relation_text`**（仅恋爱覆盖模板有），事件摘要在**纪要表/任务与事件表**。模板可改名改列，**不能硬编码 sheetKey 或列下标**。
4. 续写/推演另有三套 message 字段：`_qrf_continuation`（首楼配置）、`_qrf_continuation_agent`（AI 楼层帧）、`_qrf_world_simulation_state`（AI 楼层分桶），与表格数据互不覆盖。
5. 零侵入只读**可行**：`getContext().chat` 直接给消息数组，字段是顶层属性而非 `message.extra`；读取不触发 `saveChat`。但权威状态是 V2 frame 回放结果，只读侧需做「浅读 + 有界回放」并允许降级。
6. 其自身写链路强依赖 ST 核心 `eventSource`，TavernHelper 只是可选；但它会拦截发送、写输入框、触发/中止生成，**我们绝不照搬**。
7. 它对损坏数据是 fail-closed（抛错），我们的适配必须反向：捕获异常、静默 `null`、不写回。

## 2. 许可证与复用边界

核查对象与事实：

| 产物 | 事实 | 证据 |
| --- | --- | --- |
| `LICENSE*` | 不存在（根目录及递归均无） | 目录列举 |
| `package.json` | 无 `license` 字段，`"private": true` | `reference/shujuku/package.json:1-6` |
| `manifest.json` | 无 `license` 字段 | `reference/shujuku/manifest.json:1-10` |
| `index.js` / 安装 JSON | 头部仅有 `@name`/`@version`，无许可声明 | `reference/shujuku/index.js:1-10` |
| 仓库 README | 不存在 | 根目录列举 |

`package.json` 关键字段名：`name`、`version`（`1.3.5`）、`private`、`type`、`description`（上游自述，本文不转录）。
`manifest.json` 的键集合：`display_name`、`loading_order`（`200`）、`requires`、`optional`、`js`、`css`、`author`、`version`（`1.3.8`）、`homePage`（空）、`auto_update`（`false`）。
> 本节**只记录字段名、键集合与版本号**等互操作事实，不复制该仓库任何文件文本（其无许可证）。

**复用判定**：
- **禁止**复制/改编其源代码、类型声明、提示词、模板 JSON、样式与产物文本（无许可即默认保留所有权利）。
- **允许**记录并独立实现「数据放在哪、字段叫什么」这类不受著作权保护的事实与接口思想；字段名/常量名仅作为互操作事实引用，不搬运实现。
- 本项目继续遵循 `AGENTS.md`：宿主类型由 `src/types/st-host.d.ts` 原创覆盖，不引入任何第三方类型文本。
- 版本事实：`manifest.json`/`index.js` 为 `1.3.8`，`package.json` 为 `1.3.5`（不同步），`detect()` 应以 `manifest.json.version` 为准并注明可能滞后。

## 3. 数据落盘位置表

| 数据项 | 存储位置 | 字段路径 | 写入者 | 证据 |
| --- | --- | --- | --- | --- |
| 当前地点/时间 | AI 消息顶层的隔离数据帧 | `message.TavernDB_ACU_IsolatedData[slot].storageFrame.checkpoint.data[sheetKey].content`（旧版为 `TavernDB_ACU_Data`）；默认表 `全局数据表`/`global_state` 列 `current_location`、`cur_time`、`prev_scene_time`、`elapsed_time` | 填表提交（最新 AI 楼层） | `data/models/chat-message-data.ts:18-47`、`service/table/storage-frame-v2-types.ts:665-677`、`shared/table-defaults/global-state.js:5-19` |
| 人物状态 | 同上，默认 `主角信息表`/`protagonist_info` 与 `重要角色表`/`important_characters` | `char_name`、`gender_age`/`gender`+`age`、`appearance`、`occupation`/`identity_text`、`personality`/`current_condition`；`name`、`brief_intro`、`presence_status`/`is_absent`（离场） | 填表提交 | `shared/table-defaults/protagonist-info.js:5-20`、`shared/table-defaults/important-chars.js:5-20`、`shared/table-defaults/romance-overrides.js:85,153` |
| 人际关系 | 恋爱覆盖模板的 `重要角色表` 列；默认 8 表无独立关系表 | `relation_text`，格式 `角色名:关系描述`，`,`/`;` 分隔；旧默认表无此列 | 填表提交 | `shared/table-defaults/romance-overrides.js:148,153` |
| 事件摘要 | `纪要表`/`chronicle` 与 `任务与事件表`/`quests_events` | `time_span`、`location`、`chronicle_text`、`summary`、`code_index`（AM0001）；任务侧 `quest_name`、`detail_desc`、`current_progress`、`time_limit` | 每轮填表 | `shared/table-defaults/chronicle.js:5-19`、`shared/table-defaults/quests-events.js:5-19` |
| 聊天级作用域配置 | `chat[0]` 与 `chatMetadata` 双写 | `chat[0].TavernDB_ACU_ScopedConfig`、`TavernDB_ACU_InternalSheetGuide`；同名 metadata 字段 + `__chatId` 属主字段 | 设置/模板保存 | `data/storage/chat-history.ts:16,22,99-121,169` |
| 续写账本（伏笔/信息差/年代学/总纲） | AI 楼层独立字段（checkpoint + delta，schema 4） | `message._qrf_continuation_agent`；快照键 `hooks`、`infoGap`、`chronology`、`storyArc`、`constraints`、`webRefs` | 续写 Agent 提交 | `service/continuation/agent/agent-model.ts:20,27,527-537` |
| 续写任务配置/大纲 | `chat[0]` 独占字段 | `chat[0]._qrf_continuation`（`schemaVersion: 1`） | 续写运行时 | `service/continuation/model.ts:1-3`、`continuation-store.ts:1355-1371` |
| 世界推演账本 | AI 楼层独立字段，按 swipe 分桶 | `message._qrf_world_simulation_state`：`{schemaVersion:1, entries:{...}}`；账本含 `clock`、`actors`、`chronicle`、`player.location`、`rumors` | 推演运行时 | `service/simulation/simulation-store.ts:65,995-1020`、`service/simulation/model.ts:150-166` |
| 全局配置 | `extension_settings` 命名空间 | `extensionSettings.__userscripts['<prefix>__userscript_settings_v1']` | 设置保存 | `data/storage/tavern-storage.ts:18,279-280` |
| 配置本地镜像 | 浏览器 IndexedDB | DB `<prefix>_config_v1`，store `kv`（仅镜像，非权威） | 配置写入时同步 | `data/storage/tavern-storage.ts:345` |
| 世界书副本（可选） | 宿主世界书条目 | 通过 TavernHelper `setLorebookEntries`/`createLorebookEntries` 导出或回填 | 导出/绑定流程 | `data/gateways/worldbook-gateway.ts:177-210` |
| SQLite 数据库 | **仅内存**，不落独立文件 | 由消息 JSON 载入 `sql.js`，保存时反向写回消息 | 运行时重建 | `data/sqlite/sync-bridge.ts:1-10` |


## 4. 数据结构摘录（只列字段名/类型）

- `MessageTableFields_ACU`：`TavernDB_ACU_IsolatedData?: object | string`、`TavernDB_ACU_Data?: LegacyTableContainer`、`TavernDB_ACU_SummaryData?`、`TavernDB_ACU_IndependentData?`、`TavernDB_ACU_Identity?`、`TavernDB_ACU_ModifiedKeys?: string[]`、`TavernDB_ACU_UpdateGroupKeys?: string[]`（`chat-message-data.ts:100-125`）。
- `IsolatedDataContainer_ACU = { [isolationKey: string]: IsolationTagData_ACU }`。
- `IsolationTagData_ACU`：`storageFrame?: TableStorageFrameV2_ACU`、`independentData?: Record<string, Sheet_ACU>`、`incrementalData?: Record<string, TableIncrementalUpdate_ACU>`、`modifiedKeys: string[]`、`updateGroupKeys: string[]`、`_acu_storage_mode?: 'checkpoint'|'delta'|'legacy'`、`_acu_storage_version?: number`。
- `TableStorageFrameV2_ACU`：`version: 2`、`headRevision?: string|null`、`checkpoint?: TableCheckpointV2_ACU`、`perSheetCheckpoints?: Record<string, TableSheetCheckpointV2_ACU>`、`sheetTimelineEvents?: Array<{ordinal, checkpoint}>`、`logEntries: TableMutationLogEntryV2_ACU[]`。
- `Sheet_ACU`：`uid: string`、`name: string`、`sourceData: {note, initNode, deleteNode, updateNode, insertNode, ddl?, tableAliases?, columnAliases?}`、`content: (string|null)[][]`（第 0 行是表头）、`updateConfig`、`exportConfig`、`orderNo: number`、`seedRows?`（`shared/models/table-data.ts`）。
- `AgentModuleSnapshot_ACU`：`schemaVersion: 4`、`settledThroughIndex: number`、`updatedAt: number`、`revisions`、`hooks[]`、`infoGap[]`、`constraints[]`、`storyArc[]`、`chronology[]`、`webRefs[]`、`userRequirements[]`、`materialCompletion`、`pendingFixes[]`。
- `WorldSimulationLedger_ACU`：`schemaVersion`、`revision`、`clock{day,slot,storyTime,precision}`、`dimensions[]`、`seeds[]`、`actors[]`（`name`,`location`,`currentAction`,`knownFacts`…）、`chronicle[]`（`at`,`summary`）、`rumors[]`、`player{location}`、`guidance`。
- 版本/时间/标识：`schemaVersion`、`_acu_storage_version`、`headRevision`、`updatedAt`、`revision`、`expected_revision`、`sheetKey`、`uid`、`code_index`（`AMxxxx`）；活跃 swipe 身份取 `message.swipe_id`（`data/gateways/chat-message-snapshot.ts:21-24`）。

## 5. 写入时机与依赖

- 监听事件：`CHAT_CHANGED`（`init.ts:282`）、`MESSAGE_SENT`（`init.ts:580`）、`GENERATION_STARTED`（`init.ts:637`）、`GENERATION_STOPPED`（`init.ts:680`）、`GENERATION_ENDED`（`makeFirst` 抢首位，`init.ts:772-774`）、`CHAT_DELETED`/世界书加载等。
- 另有时钟型自动更新：`setInterval` + `TavernHelper.triggerSlash('/trigger await=true')`（`presentation/triggers/auto-loop.ts:40-89`）。
- 写入目标默认是**最新 AI 楼层**（显式 target 时校验非 user），见 `service/table/table-write-transaction.ts:259-271`、`storage-frame-v2-persist.ts:372-383`；全量 checkpoint 周期化 + 每楼 delta，旧 checkpoint 会被压缩/清理。
- 持久化是**宿主全量 `saveChat`**；代码注释明示「90MB 级大聊天每次数十秒」（`data/gateways/chat-gateway.ts:85-86`）。
- 依赖：ST 核心 `SillyTavern.getContext()`、`eventSource`、`saveChat` 必需；TavernHelper 为可选（`entry-extension.ts:8-12,122-160`）；**不依赖 MVU**，无酒馆变量读写。
- 侵入点（仅记录，不作为我们的实现）：捕获发送按钮/回车并改写发送流程（`init.ts:155-157`）、写输入框并触发宿主生成、必要时 `stopGeneration()`/`controller.abort()`（`init.ts:868-924`、`service/continuation/host-turn-adapter.ts:21-60`）。

## 6. 只读探测契约草案
```ts
export type MemoryProvenance = 'tavern_table' | 'continuation_module' | 'world_simulation';

export interface MemoryCharacter {
  id: string;
  name?: string;
  status?: string;        // 在场/离场、近况等，原文只在内存
}

export interface MemorySnapshot {
  provenance: MemoryProvenance;
  location?: string;
  time?: string;          // 当前世界时间（文本，不解析为 Date）
  characters: MemoryCharacter[];
  relations?: string;     // 关系描述原文（运行时不落盘）
  eventSummaries?: string[]; // 纪要/概要原文，绝不写入 data/
  sourceMessageIndex?: number;
  partial: boolean;       // 回放不完整或仅读到 checkpoint
}

export interface MemoryAdapter {
  detect(): Promise<{ installed: boolean; version?: string }>;
  readSnapshot(): Promise<MemorySnapshot | null>; // 只读；缺失/损坏一律 null
}
```
伪代码（只读、脱敏、绝不写入）：
```ts
async function readSnapshot(): Promise<MemorySnapshot | null> {
  const ctx = safeGetContext();                    // feature-detect，异常 → null
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  if (chat.length === 0) return null;

  const idx = findLatestNonUserMessage(chat);      // 只读，不 saveChat
  if (idx < 0) return null;
  const msg = chat[idx];

  const container = parseMaybeJson(msg.TavernDB_ACU_IsolatedData);
  const slot = container?.[''] ?? container?.[firstKey(container)]; // 默认槽 ''
  const frame = slot?.storageFrame;
  const data = frame?.checkpoint?.data            // V2 权威快照
            ?? parseMaybeJson(msg.TavernDB_ACU_Data); // 旧版兼容
  if (!data) return null;

  const tables = indexSheetsByCanonicalName(data); // sheetKey/中文名/DDL 表名 → Sheet

  const global = pickSheet(tables, ['全局数据表', 'global_state']);
  const protagonist = pickSheet(tables, ['主角信息表', 'protagonist_info']);
  const important = pickSheet(tables, ['重要角色表', 'important_characters']);
  const chronicle = pickSheet(tables, ['纪要表', 'chronicle']);

  return {
    provenance: 'tavern_table',
    partial: !frame?.checkpoint,
    sourceMessageIndex: idx,
    location: cellByHeader(global, ['主角当前所在地点', 'current_location', '当前详细地点']),
    time: cellByHeader(global, ['当前时间', 'cur_time']),
    characters: rowsByHeader(important, ['姓名', 'name']).map(rowToCharacter)
      .concat(rowsByHeader(protagonist, ['人物名称', 'name']).map(rowToCharacter)),
    relations: cellByHeader(important, ['人际关系', 'relation_text']) || undefined,
    eventSummaries: rowsByHeader(chronicle, ['概要', 'summary']).map(v => String(v)),
  };
}
```
契约红线：
- `detect()` 只看 `manifest.json`/脚本版本与消息字段存在性；读不到即 `installed:false`，不抛错。
- `readSnapshot()` 只读：不调用 `saveChat`、不写 `extension_settings`、不写 `chat_metadata`、不碰世界书。
- 列名优先按 `content[0]` 表头或 DDL 列名匹配，**不按列下标**；sheetKey 与中文名都可能被用户改。
- 结构缺失、JSON 损坏、回放失败、字段类型不符 → 静默 `null`（或 `partial:true` 的子集），绝不抛错。
- 有界读取：最多扫描最近 N 个 AI 楼层、单次解析上限与超时；结果仅驻留内存。
- `eventSummaries` 与 `relations` 文本绝不进入 `data/`、日志或仓库；如需缓存只放内存/IndexedDB 运行时缓存并脱敏。

## 7. 风险与降级

1. **正文体积与性能**：纪要单条 240–480 字（`romance-overrides.js:225`），默认提示要求 300–400 字（`defaults-json.js:802`）；聊天可达 90MB（`chat-gateway.ts:85-86`）。全量扫描/回放可能卡顿 → 只读侧限定最新楼层 + 最近 checkpoint + 超时，失败降级。
2. **回放语义**：权威状态不是单个 JSON，而是 V2 checkpoint + 逐楼 log 回放；严格回放可能因历史兼容修复失败。 → 读不到完整回放时返回 `partial:true` 或 `null`，不猜。
3. **模板漂移**：恋爱覆盖模板把 `纪要表` 列顺序改为 `code_index,time_span,summary,chronicle_text,key_dialogue`（`romance-overrides.js:230`），默认表是 `time_span,location,chronicle_text,summary,code_index`（`chronicle.js:15-19`）；按列下标必错 → 必须按表头名/DDL 名匹配，且允许字段缺失。
4. **字段来源分散**：同一语义可能出现在表格、`_qrf_continuation_agent.chronology`、`_qrf_world_simulation_state.clock/actors`。 → 明确优先级（默认表格优先，缺失再读账本）并标记 `provenance`，不做静默拼接。
5. **隐私**：纪要/关系/角色近况含大量剧情原文；只读运行时可用，**不得**写入 `data/`、测试夹具或提交物。
6. **配置体积**：`extension_settings` 命名空间含模板与提示词（`settings-model.ts:43-121`），可能远超 8 KB；`detect()` 只做键存在性判断，不整包解析。
7. **活跃 swipe**：字段按 `swipe_id` 分桶，切换 swipe 后旧桶不可当当前状态；读取必须校验 `swipe_id`，不匹配即丢弃。

## 8. M5 集成要点

1. **独立实现**：适配器只放 `src/adapters/`，不 import 上游任何代码；`feature-detect` 以消息字段存在性为准，缺失即 `installed:false`。
2. **快照流水线**：最新 AI 楼层 → `TavernDB_ACU_IsolatedData['']` → V2 `checkpoint.data`（失败回退旧 `TavernDB_ACU_Data`）→ 按表名/表头映射到 `MemorySnapshot`；全程 try/catch，异常返回 `null`。
3. **零写入校验**：单测断言适配器路径内无 `saveChat`/`saveSettings`/`updateChatMetadata`/`setLorebookEntries` 调用，也不读写酒馆变量。
4. **隐私与性能基线**：摘要文本仅内存使用；设置扫描楼层上限与超时；`eventSummaries` 不写 `data/`、不写日志。
5. **可选增强**：表格缺失时再尝试 `_qrf_continuation_agent.chronology` 与 `_qrf_world_simulation_state`（提供 `clock/actors/chronicle`），但需显式 `provenance` 与 `partial` 标记，绝不与表格数据混合成无来源字段。

---

# Part B：`lena13144/lorecodex` 纯前端工具循环解剖（只读参考）

> 本部分为事实转述与架构提炼，**不含上游代码**。上游：`reference/lorecodex`（MIT，`LICENSE:1-3`，`package.json` license 字段 `MIT`；`manifest.json` 无 license 字段）。MIT 与 GPL-3.0-only 单向兼容：可并入，须保留版权与许可；如逐字移植，需在文件头注明来源并登记 `THIRD-PARTY-NOTICES.md`。本项目建议**只移植结构、按 strict TS 重写**。

## B.1 架构概览

`extension/st-tree-lore/browser_engine.js` 约 3.5k 行、**零 ES import**，全部依赖浏览器原生能力（`fetch` / `IndexedDB` / `AbortController`）。按职责分区（以函数名与行号定位，不含代码）：

| 区段 | 关键函数 | 作用 |
| --- | --- | --- |
| 存储层 | `idbSaveCorpus` / `idbRecordRun` | IndexedDB 存语料、运行记录 |
| 配置归一 | `normalizeCorpusConfig` | 别名、词表、剧透门、跳过条件 |
| 文本清洗 | 小说/世界书 → pack | 分幕、分块、元数据 |
| 检索 Agent | `createBrowserTreeAgent(pack)` | 唯一核心：建内存索引 + 工具循环 |
| 索引 | `aliasMap` / `searchableScenes` / `metaHay` | 常驻内存的线性检索结构 |
| 工具 | `grepScenes` | 关键词/别名检索 |
| 模型调用 | `callChat` / `postChatCompletion` | 兼容 SSE 与非流式，带空闲超时 |
| 容错解析 | `extractJsonObject` | 围栏 → 直接 parse → 花括号切片 三段降级 |
| 离线建库 | worker 池 + `Promise.allSettled` | 唯一值得借鉴的并发模型 |

## B.2 多轮工具循环（实测行为）

1. 初始消息：system（检索策略 + 别名表） + user。
2. 循环上限 **8 轮**（硬编码）；**最后一轮不再传 `tools`**，促使模型自然收敛。
3. 每轮：调用模型 → 追加 assistant 消息 → 若无 `tool_calls` 则取 `content` 并退出。
4. 有 `tool_calls` 时**串行**逐个执行，结果以 `role:'tool'` 回填。
5. 参数 JSON 解析失败静默降级为 `{}`（不报错、不重试）。
6. 循环耗尽后仍尝试从最后一次回答里提取 JSON。

**缺陷（我们要避免）**：
- 只有「单请求空闲超时（90s）」，**无总超时**，最坏 8×90s。
- `search()` **不接受 `AbortSignal`**，旧请求无法真正取消（只丢弃结果，成本照付）。
- 任一工具抛错即整轮失败；无 per-tool 容错。
- 引用了未读 id 时**静默丢弃**，模型无从得知被拒，质量不可控。

## B.3 别名检索与 Top-K

- 无倒排、无向量：每个 scene 的小写全文 + 分行 + 元数据串常驻内存。
- 查询按空白/中英文逗号/顿号切 token；每个 token 经 `aliasMap` 展开为别名组。
- **两段式**：先要求所有 token 组命中（AND）；结果为空且 token>1 时退化为 OR，并标记「非全匹配」。
- 打分：`cameo` 优先（别名只出现在正文、不在元数据）→ 命中组数 → 出现次数。
- Top-K：`limit` clamp 1..60（工具默认 20），排序后切片；返回每幕最多 2 条短上下文（≤260 字符）。
- 去重以 scene 为单位，天然无重复。

**对我们的启示**：语料 ≤3 万行时线性扫描可接受；超过则改「token → posting list」倒排，并把扫描放进可中断分片。

## B.4「读过才能引用」机制

- 只有 `read_scene` 分支写入已读集合；`grep`/`list` 只写「已展开」集合，**不算已读**。
- 拦截发生在**返回前的纯逻辑裁剪**（不在提示词里硬校验）：
  1. 只保留「已读 ∩ 模型引用」的 id；
  2. 若全部非法且已读集合非空，回退到最早 3 个已读；
  3. 未读 id 静默丢弃。
- 剧透门：所有输出按最大章节顺序过滤。
- id 归一容忍 `node:` 前缀与 `|` 尾注（我们的 id 若含 `|` 需先确认规范）。

**对我们的启示**：静默裁剪 + 软约束不够；必须加一次 `repairHint`（见 B.6）。

## B.5 三类清单

**可借鉴（结构/算法）**
1. 两段式 AND→OR 检索 + cameo 排序信号。
2. 末轮剥夺 `tools` 的收敛技巧。
3. 三段式 JSON 提取容错（围栏 → parse → 花括号切片）。
4. worker 池 + `allSettled` + `firstFatalErr`（离线建库）。
5. SSE 失败后重发非流式的降级思路。

**需重写**
1. 主循环（要 `AbortSignal`、per-tool 超时、并发上限、`repairHint`）。
2. 检索（倒排或可中断分片）。
3. IDB schema（我们按 `chatIdentity + storyHash` 分片）。
4. 设置读取（zod 校验 + `< 8 KB` 约束）。

**禁止复制**
1. 其设置面板（jQuery）与 `setExtensionPrompt(IN_CHAT)` 注入（违反零侵入）。
2. `generate_interceptor` 抢占生成链路。
3. 任何官方剧情/素材产物、其提示词文案。

## B.6 Two-Gear Sidecar Director 规格（落地版）

> 与蓝图 §6.8 一致；本节给出实现口径。

**状态机**
```
idle ──cue──▶ planning ──tools?──▶ tool_calls(≤5 并发) ──▶ observe ──▶ (turn<2 ? planning : final)
                 │无工具                                                      ▲
                 └──────────────────────────▶ final ◀──────────────────────────┘
```
- `MAX_TOOL_TURNS = 2`；第 2 轮不传 `tools` 并追加 `repairHint` 用户消息，强制 JSON。
- 单轮 `idleMs = 20s`；总预算 `45s`（`AbortSignal.timeout`）；超时 → `final(skip, reason='timeout')`，**不重试**。

**Gear 判据（确定性）**
| 条件 | 动作 |
| --- | --- |
| 命中引用类表达（原话/台词/原文/说过…） | Gear 1 |
| 别名/设定术语出现在本楼正文 | Gear 1 |
| 上一层标注含 unresolved 引用 | Gear 1 |
| 用户显式请求 | Gear 1 |
| 以上皆否 | Gear 0（零额外调用） |

**5 个工具（纯内存、可中断）**
| 工具 | 入参 | 返回 | 约束 |
| --- | --- | --- | --- |
| `search_characters` | `query` | Top 5 `{id,name,form,emotions[]}` | 别名展开、去重 |
| `search_backgrounds` | `region? setting? keywords?` | Top 10 | 过滤纯黑、确定性排序 |
| `search_bgm` | `mood region? intensity?` | Top 6 | 未命中返回空 |
| `search_cg` | `keywords characters?` | Top 5 | — |
| `query_context` | `scope query` | 只读快照片段 | 字符上限、**不含正文** |

并发 `Promise.allSettled(slice(0,5))`，每工具 `withTimeout(1500ms)`；失败项回填 `{"error":"..."}`，不重试；全部失败直接 `final(skip)`。

**白名单与自修复**
- 唯一出口 `assemble()`：`parse → 白名单 ∩ allowedAssets/检索结果 → 长度裁剪`。
- `repairHint` 触发：JSON 解析失败，或「有效引用为 0 且存在工具结果」；**最多 1 次**。
- 第二次仍失败 → `final(skip)`：本楼退化为纯文本 + 背景策略兜底，绝不阻塞阅读。

**实现约束**：无框架、无后台、无 Worker 依赖；索引在 `src/app` 装配期构建（内存 Map，逐聊天上限）；`extension_settings` 只存开关与 ≤8 KB 配置；全部工具调用写 `trace`（可导出），不写宿主状态。

## B.7 风险与不确定项

1. **取消语义**：必须自带 `AbortSignal`，否则慢 API 会双跑；我们以总预算硬切断。
2. **质量**：静默裁剪会导致「模型以为成功」；`repairHint` 是必要补丁。
3. **检索复杂度**：线性扫描在 5 万行以上会抖；预留倒排升级位。
4. **id 规范**：若我们的 id 含 `|`，不能沿用其截断式归一。
5. **manifest 无 license 字段**：不影响 ST 加载，但分发时仍需在 NOTICE 中声明 MIT 来源（若我们移植任何结构代码）。

