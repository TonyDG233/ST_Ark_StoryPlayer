# baseline_0.3.9 审计与 TS 迁移计划

> 审计对象：`reference/baseline_0.3.9/`（20 文件 / 1,898,752 B / 1.81 MiB）。只读审计，未修改基线，未复制源码入仓库。
> 行数口径：`Get-Content | Measure-Object -Line`（末行无换行不计入，故 `app.mjs` 实测 654 行）。

---
## 1. 结论摘要
**基线可复用度：4 / 5（指“机制与行为模型可复用”；逐字搬运代码则不成立，见 §2）。**

三条关键判断：

1. **这套代码的价值在“不变式”而非“结构”。** 原文全覆盖校验（`core.mjs:131,134`）、双哈希血统锁（`continuity.mjs:17-18,31-36`）、写入后服务端回读核验（`persistence.mjs:37-56`）、单飞+快照断言（`assets/annotation-runner.mjs:18,36`）四组机制质量高、边界清晰，值得原样保真并补 TDD。但模块耦合是“数据格式耦合”（pack/asset 形状），拆解成本集中在 `core.mjs` 与 `app.mjs`。
2. **`app.mjs` 不是"渲染层"，而是"装配层 + 业务编排层 + UI 层"三合一。** 654 行里混有 6 类职责：资源加载（60-69）、分页测量（88-89,144-164）、舞台渲染（178-219）、标注编排（448-490）、事件生命周期（607-618,634-636）、世界书写回（643-653）。迁移必须拆成 `app/session` + `ui/stage` + `adapters/st/*`，不能整文件翻译。
3. **基线与本仓库"100% 零侵入"承诺存在实质冲突。** 基线会写 `message.extra`、`swipe_info`、`chatMetadata` 并调用 `saveChat()`（`assets/catalog.mjs:20-22`、`assets/player-avatar.mjs:33-39`、`app.mjs:433,530,537`）。这是**产品决策点**，必须在迁移第 1 步前定案，否则后续 TDD 的断言方向会反复。

---
## 2. 许可与出处状态

| 检查项 | 结果 |
| --- | --- |
| `LICENSE` / `COPYING` / `NOTICE` | **无**（`Get-ChildItem -Include *LICENSE*,*COPYING*,*NOTICE*` 命中 0） |
| 文件头版权声明 | **无**（对 `*.mjs`/`*.json`/`*.css` 全量匹配 `copyright|license|author|版权所有|作者|@license`，唯一命中是 `app.mjs:615` 的英文注释 "third-party edits"，非声明） |
| `package.json` 及 `author` 字段 | **不存在**（基线目录无 package.json） |
| 版本自述 | 代码内 `RELEASE='0.3.9'`（`app.mjs:13`）、`REVISION='0.2.1'`（`core.mjs:4`） |
| 数据内容 | `pack.json` / `assets/*.json` 含《明日方舟》角色名、关卡 id、素材哈希与中文提示词；**属游戏衍生数据**，非代码许可范围 |

**结论：不能直接搬代码。** 依据有三：① 无任何许可证文本或作者署名，默认适用"保留所有权利"，逐字复制进 GPL-3.0 仓库会产生许可冲突；② 基线与本仓库的关系（是否为同一作者早期产物）在仓库内**无书面证据**；③ 数据部分即使代码可用，也受 `LICENSE-DATA`（CC BY-NC-SA 4.0）与 `THIRD-PARTY-NOTICES.md`「不含官方素材、`reference/` 永不提交」约束。

**行动口径：**
- 迁移一律按 **"行为规格移植 / 独立重写实现"** 执行，不复制基线源码文本；本计划后续所有"保真移植"均指**语义保真**，实现由我们新写。
- 若用户书面确认基线为其本人作品，可升级为"可复制但需保留出处说明"，并在 `THIRD-PARTY-NOTICES.md` 增列条目；在此之前保持重写。
- `data/` 仅允许机器派生的结构化索引入库，原始 `library.json` 继续留在 `reference/`。

---
## 3. 模块清单表

| 文件 | 行数 | 职责 | 对外导出 | 顶层副作用 | 迁移策略 |
| --- | ---: | --- | --- | --- | --- |
| `annotation-client.mjs` | 79 | 标注模型连接校验 + 经 ST 中继请求模型/生成 | `CONNECTION_KEY`,`SESSION_KEY`,`DEFAULT_CONNECTION`,`validateConnection`,`requestModelList`,`connectionStore`,`requestBody`,`parseModelJSON`,`requestAnnotation` | 无（纯函数 + 注入 `fetcher`） | 重构（拆 core 校验 / adapter 传输） |
| `app.mjs` | 654 | 入口装配、舞台渲染、分页测量、标注编排、事件生命周期、世界书写回 | `RELEASE`,`backgroundFor`,`mergePortraitLayout`,`portraitStyle`,`mount`,`saveWorldbookToggles` | **有**：fetch×5、注入 `<style>`/DOM、`window.__arkPlayer`、`setInterval(700)`、storage/IDB、事件订阅 | 重写（拆四层） |
| `assets/annotation-runner.mjs` | 40 | 单飞异步标注作业状态机 + 质量统计 | `annotationQuality`,`restoreFallbackRows`,`failureDetail`,`annotationWarning`,`createAnnotationRunner` | 无 | 保真移植 |
| `assets/catalog.mjs` | 27 | 剧情节点身份（写 `extra`）+ 章节主题注册表 | `NODE_KEY`,`THEMES`,`validReply`,`collectNodes`,`ensureNodeIds`,`resolveNode` | 无（但调用方写聊天） | 重构 |
| `assets/chapter-library.mjs` | 70 | 章节素材库合并进 pack，生成候选/签名 | `variantKey`,`mergeChapter`,`referencedAssets`,`assetRecordMatches` | 无 | 重构 |
| `assets/player-avatar.mjs` | 68 | 玩家头像数据源、绑定、舞台注入、构图 | `PLAYER_ID`,`PLAYER_BINDING`,`AVATAR_DEFAULTS`,`avatarPreferences`,`avatarPreferenceKey`,`personaSnapshot`,`replyPlayerBinding`,`saveReplyBinding`,`annotationPlayer`,`sanitizeAnnotationPlayer`,`playerStagePack`,`recordPlayerMatches`,`playerAvatarActive`,`playerStage`,`avatarPose` | 无 | 重构 |
| `background-policy.mjs` | 34 | 室内外判定、背景白名单/评分、候选地点抽取 | `placeSetting`,`backgroundAllowed`,`backgroundScore`,`candidatePlaces` | 无 | 保真移植 |
| `continuity.mjs` | 44 | 血统指纹、祖先记录回溯、修正叠加 | `annotationSource`,`contextFor`,`recordMatches`,`applyCorrection`,`correctedTracks`,`normalizedMessages` | 无（`hash` 注入） | 保真移植 |
| `core.mjs` | 204 | 原文解析切片、pack 校验、提示词、标注校验、舞台推导 | `REVISION`,`storyParserRevision`,`resolvePlayerIdentity`,`isStoryReply`,`preferredReply`,`dialogueDisplayText`,`parseStory`,`validatePack`,`annotationPrompt`,`validateAnnotations`,`stageAt` | 无 | 重构（拆 5 文件） |
| `npc.mjs` | 82 | 通用 NPC 目录、声明归一化、白名单校验 | `NPC_CATALOG`,`npcActorsFrom`,`collectNPCDeclarations`,`withNPCActors`,`validateNPCActors`,`npcCandidates` | 无 | 重构（目录外置） |
| `pagination.mjs` | 48 | 字素/句子边界二分分页（显示层） | `paginatePresentation`,`pageAtOffset`,`readableFragmentIndex` | 仅 `Intl.Segmenter` 实例 | 保真移植 |
| `persistence.mjs` | 81 | 偏好存储降级、记录读写、保存回读核验、IDB 草稿 | `preferenceStore`,`readAnnotationRecord`,`UnconfirmedSaveError`,`saveAnnotationRecord`,`chatSaveVerifier`,`annotationDraftStore` | 无（存储句柄注入） | 重构（拆 ST 核验） |
| `staging.mjs` | 90 | 候选筛选评分、舞台诊断、行继承展开、协议校验 | `selectCandidates`,`portraitDiagnostics`,`environmentScore`,`canUseIllustration`,`expandRows`,`validateStage` | 无 | 重构 |
| `style.css` | 123 | 全屏舞台布局、通讯窗、目录/面板、动画 | — | 无（被注入） | 重构（命名空间化） |
| `pack.json` | 1130 | 单节点素材包（7 角色 / 3 背景 / 26 素材 / 别名） | 数据 | 无 | 重写（Zod schema） |
| `assets/background-library.json` | 179 | 通用背景目录（6 条 + 默认 id） | 数据 | 无 | 数据管线 |
| `assets/chapter09/library.json` | 49144 | 章节素材库（162 素材 / 54 角色 / 54 校准） | 数据 | 无 | 数据管线（不入库） |
| `assets/mostima/library.json` | 4682 | 补充素材库（7 素材 / 1 角色） | 数据 | 无 | 数据管线（不入库） |
| `assets/portrait-layout.json` | 363 | 立绘构图参数（通行/眼睛线） | 数据 | 无 | 数据管线 |
| `assets/supplement-20261106/manifest.json` | 1533 | 补充素材清单（1533 行） | 数据 | 无 | 数据管线 |

---
## 4. 模块依赖图
```text
                          ┌──────────────── app.mjs (入口/装配 654) ────────────────┐
                          │  同时 import 下方形全部 12 个模块 + fetch JSON/CSS      │
                          └───┬───────┬────────┬────────┬────────┬────────┬─────────┘
                              │       │        │        │        │        │
        ┌─────────────────────┘       │        │        │        │        └──────────────┐
        ▼                             ▼        ▼        ▼        ▼                       ▼
  core.mjs(204)  ◄──────────── continuity(44)  staging(90)  catalog(27)  player-avatar(68)  persistence(81)
    │      │                                   │     │         │              │            pagination(48)
    │      │                                   │     └─────────┼──────────────┘            annotation-runner(40)
    ▼      ▼                                   ▼               │
  staging  npc(82) ◄──────────────────── background-policy(34) │
    │        ▲                                  ▲               │
    │        └────────── chapter-library(70) ───┘               │
    ▼                                                          ▼
  (core→staging→background-policy                                core.mjs
   /npc；continuity→core；annotation-client(79)→core)
```

分层与标注：

| 层 | 模块 | 性质 |
| --- | --- | --- |
| L0 纯工具 | `pagination`,`persistence`(纯存储部分),`background-policy`,`player-avatar`,`annotation-runner` | 无 import、可全单测 |
| L1 数据/规则 | `npc`(目录+校验),`style.css`,`pack.json` 等 | 数据 + 规则 |
| L2 领域派生 | `staging` → `background-policy`,`npc` | 纯逻辑，输入 pack+parsed |
| L3 主模型 | `core` → `staging`,`npc` | 状态机/解析核心 |
| L4 一致性/网络 | `continuity` → `core`；`catalog` → `core`；`annotation-client` → `core` | 注入 `hash`/`fetcher` |
| L5 数据合并 | `chapter-library` → `npc` | 数据整形 |
| L6 装配 | `app.mjs` | 唯一有顶层副作用的模块 |

**唯一入口**：`app.mjs` 的 `mount(host)`（`app.mjs:53`）。`host` 由外部 iframe 桥提供 `parent` window、`core()`、`helper`、`eventOn`、`tavern_events`（`app.mjs:53-54,81,306,608-613`）。

---
## 5. 机制深度分析（8 组；每组含行为 / 关键行号 / 失效模式 / 单测）
### M1 持久化：服务端回读 + IDB 草稿（`persistence.mjs`）
- **行为**：三级存储。① 权威：`message.extra[RECORD]`；② 只读回退：localStorage 旧副本（`readAnnotationRecord` 12-17）；③ 未确认草稿：IndexedDB（`annotationDraftStore` 60-86）。保存流程先改内存再 `saveChat()`，随后用 `/api/chats/get`（群聊走 `/api/chats/group/get`）回读**逐字段比对** `mes`/`swipe_id`/`extra[recordKey]`（37-56）。
- **关键不变式**：失败必须**回滚内存**（24-31 快照 `hadExtra`/`hadRecord`/`previous`，28-30 恢复或删除），并抛 `UnconfirmedSaveError`（19-21），从而与"模型失败"区分，UI 可只提示"重试保存"。
- **注意**：基线**没有版本号/最后写入者/乐观锁**。并发安全靠 ① `await saveChat()` 串行化 + ② 回读核验 + ③ 调用方 `assertCurrent` 快照断言（`app.mjs:451-455`）。ILM 式"版本号"是任务假设，需在设计中补上，否则多标签页仍会互相覆盖。
- **失效模式**：IDB `open`/`transaction` 各 2s 超时降级为内存（64-69,74-77）→ 刷新即丢，仅靠 `temporary` 标记提示（81-83）；回读按 `data[id + (hasHeader?1:0)]` 处理头部偏移（52），若 ST 版本改变数组形状会误判失败（安全方向失败，可接受）。
- **单测（9）**：extra 优先/缓存回退/两者皆坏返回 undefined；保存成功后不再写 localStorage；saveChat reject 时 extra 恢复原值且无残留 key；verify=false 时跳过回读；verify=false 返回 false 时抛 UnconfirmedSaveError；群聊 body 形状；单聊 body 形状；头部偏移 ±1；IDB 打开超时降级（fake-indexeddb + 假时钟）。
### M2 连续性：双哈希血统锁（`continuity.mjs` + `app.mjs:642`）
- **行为**：哈希算法为 **SHA-256（WebCrypto `crypto.subtle.digest`，`app.mjs:642`）**，以依赖注入形式传入（`contextFor(..., hash, ...)`，`continuity.mjs:8`）。每目标消息计算 4 个值：`hash`（正文原文）、`lineageHash`（`{packHash, revision, player, upstream 全部前序消息 [id,role,swipe,format,text,parserRevision], 活跃 corrections}` 指纹，17）、`storyHash`（`annotationSource` = fragments 的 `[track,kind,speakerHint,text,original]` 元组串，5-7,11）、`storyLineageHash`（同上但正文换成 storyHash，18）。
- **比较时机**：`loadMessage` 先取 `context(id)`（`app.mjs:436`），再 `readRecord(id, hash)`（440），`recordMatches(draft/cached, expected)` 判等（442,444）。祖先回溯从 `target-1` 反向找第一条**全部匹配**且带 `finalTracks` 的记录作为 `initial`（`continuity.mjs:24-27`），其后叠加 `anchor<target` 的修正（28）。
- **失配降级路径**：`recordMatches` 要求 `(exact || story)` 且其余期望字段**全等**（33-35）；不匹配即 `initial={}`（保守未知），标注整体失效重算；不抛错、不猜测、不回退到"近似文本"。
- **失效模式**：`parserRevision` 使用硬编码版本串（`core.mjs:17-18`），预设格式变化会让**全历史**失效（设计如此，但代价高）；`player`/`persona` 变化也进指纹，切人设即失效；大聊天每次全量重算 O(n) 哈希（无增量缓存）。
- **单测（8）**：四值稳定（同输入同输出）；改前序消息 → 后代 lineage 变；改 packHash → 全变；改玩家名 → 变；`swipe` 变 → 变；exact 命中 / 仅 story 命中 / 双失配三态；祖先选取"最近有效"；corrections 锚点过滤（`m.id<=target` 且 swipe/parserRevision/sourceHash 匹配，15）。
### M3 动态测高分页（`pagination.mjs` + `app.mjs:88-89,144-164`）
- **行为**：**不切原文**，只在显示层切页；返回 `{text,start,end}` 偏移（27-37），因此 fragment 身份/哈希不受影响。切点策略：字素二分（7-8）→ 字素边界保护（10）→ 句子边界回退（11-18，处理 ICU 把下一句开引号算进上句，14）→ 子句标点/空格回退（20-24）。对话框永不被切（`core.mjs:88`）。
- **测量时机**：隐藏测量 div `.ark-page-measure`（`app.mjs:88-89`），`fits` 同时判 `<= lineHeight*3+0.5` 且容器高度（152）；缓存键 = `[text,width,height,font,lineHeight]`（148）；页面偏移 `pageOffset` 用于跨重排后锚定原页（155-156）；原语区高度按剩余空间计算（162）。
- **触发点**：`window resize` 去抖 100ms（630-631）、`doc.fonts.ready` 后清缓存重排（633）。**基线没有 `ResizeObserver`，也没有滚动锚点 API**；面板/iframe 尺寸变化若不经 window resize 不会重排——这是明确的迁移改进点。
- **失效模式**：字体晚加载导致首批分页偏移（已由 fonts.ready 兜底）；`maxHeight` 为 `none` 时 `parseFloat` 得 NaN（CSS 118-124 已改为变量，规避）；`Intl.Segmenter` 在旧 Chromium 缺失会直接抛错（无 feature-detect）。
- **单测（6）**：空串/纯空白 → 0 页；单页放得下 → 1 页且偏移 0；恰好边界；不可分长句按标点切且不切字素（emoji/组合字符）；`pageAtOffset` 命中/越界；`readableFragmentIndex` 跳过空白 fragment 的双向查找。
### M4 零丢失切片与合并（`core.mjs`）
- **切片不变式（硬断言）**：所有 `spans` 拼回必须**逐字符等于原文**（131）；所有 `fragments.raw` 去空白后必须等于 story 区文本去空白（134）；代理对不劈开（86）；`dialogue` 整段不切（88）；空片段并入上一片段而非丢弃（75-79）。
- **边界规则**：先剔除已知非正文包裹（`auxiliary` 61-62、`content/now_plot` 63-64、`details` 切轨 125-126），未知标签保留为只读 `markup`（119-124），保证"未知标记不吞字"。
- **增量合并**：不是 diff 合并，而是**状态继承**——`expandRows` 对未出现的 `present/display/variants/communication/remote` 从上一行轨道状态继承（`staging.mjs:63`），`stageAt` 逐片段重放轨道状态（`core.mjs:196-206`）。
- **幂等/乱序**：幂等靠内容哈希与 `parserRevision`；**乱序不修复**——行 id 与 fragment 必须逐位一致，否则整条回退原文分页（166-168），这是"绝不半信任"的取舍。
- **失效模式**：`pageSize` 默认 180（50）与显示分页是两套切分，字符级偏移在两套之间需换算；提示词只送 `f.raw`（155 末段），因此 `original` 轨不参与标注。
- **单测（10）**：全覆盖不变式（随机中文/emoji/CRLF/未闭合标签，fuzz 100 例）；空回复；纯对白；`speaker-lines` 模式；`details` 平行轨编号；`<summary>` 归 markup；floorMarker 归 offstage；未知标签保留；行序错位 → 全回退；`stageAt` 跨轨隔离与 `fallback` 清场（200）。
### M5 标注作业状态机（`assets/annotation-runner.mjs`）
- **状态**：无显式枚举，用 `pending` + 返回 `kind` 表达：`idle → running → {cached|success|partial|kept|invalid|busy|error} → idle`（15-38）。
- **转移守卫**：已有 `pending` 时新请求直接 `{kind:'busy'}`（18）；`AbortController` + `timeoutMs=180000`（19-21）；`Promise.race(work, aborted)`（36）；`finally` 清 timer 且仅当 `pending===controller` 复位（38），避免旧请求清掉新请求。
- **回退分级**（26,29-34）：全可用缓存 → `useCached`；`keptPrevious` → 有可用段才 commit；`q.usable===0` → `invalid`；部分回退且旧结果可用 → `kept`；否则 commit 并报 `partial`/`success`。
- **非法转移处理**：不抛异常外泄，全部转为用户可读 `report(...)`（37 按 `UnconfirmedSaveError`/`TimeoutError`/`AbortError` 分流）。
- **失效模式**：`job.capture()` 内部若阻塞则超时计时从进入即开始（21 在 capture 之前），慢索引会误杀；`annotationQuality` 用字符串包含 `'整条使用原文分页'` 判全回退（2），文案改动会静默降级。
- **单测（6）**：并发第二请求返回 busy；超时映射 TimeoutError 且旧结果保留；cancel 后不 commit；全回退 → invalid 不写；部分回退 + 旧可用 → kept；`finally` 后 `busy=false` 且可再次 run。
### M6 玩家头像（`assets/player-avatar.mjs`）
- **数据来源**：`helper.getCurrentPersonaId/getCurrentPersonaName/getPersonaAvatarPath` 三方法齐备才算 capable（11-12）；URL 必须同源且路径为 `/User Avatars/<id>`（17），否则丢弃。
- **缓存**：偏好按人设分键 `ark_story_player_v1:persona-avatar:<id>`（8），`{enabled,size 70-220vh,top -40~40vh}` 夹取（5-7）。
- **绑定**：优先 `message.extra[PLAYER_BINDING]`/`swipe_info`（22-23），历史消息回退解析 `force_avatar`（25-31）；写入时同时覆盖 `message` 与全部 `swipe_info`（33-39）。
- **失败降级**：`personaSnapshot` catch 返回 `capable:true,url:null`（19）；图片 `onerror` 移除并记入 `failedAvatars`（`app.mjs:288-291,398`），**不借用他人图**；`playerStage` 在非 active 时把 `PLAYER_ID` 从 display/communication/focus/front 全摘除（55-67）。
- **失效模式**：`decodeURIComponent` 对畸形百分号编码会抛（16,29 已 try 包裹）；人设切换后旧绑定不套用（392-393），需重开设置。
- **单测（7）**：API 缺失 → not capable；默认头像识别；跨源 URL 拒绝；thumbnail 形式解析；extra 优先于历史推断；saveReplyBinding 幂等（同值 changed=false）；playerStage 五分支（active×present×remote×speaker）。
### M7 边界模块：`staging` / `background-policy` / `npc` / `annotation-client`
- **`background-policy`**：`placeSetting` 取**最后一次**命中的室内/室外词（3-9，`last()` 用 `/g` 全量匹配），冲突时取靠后者；`backgroundAllowed` 先验 `requiredPlaceTerms`/`excludedPlaceTerms`（12-13）再验室内外（14-15）；`backgroundScore` 用词长加权（21）；`candidatePlaces` 先剥离引号再抽"来到/走进/进入…"正句（30-31）。
- **`npc`**：声明表优先取根，也接受行内 `npcActors`（24-26）；同 id 冲突即置 `null` 拒绝（31-33）；`withNPCActors` 生成 `npcBinding` 虚拟角色（43-51）；`validateNPCActors` 上限 64 人（55）、evidence 必须是正文逐字子串（69）、有阵营图必须正文出现阵营词或 `storyNames` 命中（71）。**强制"不静默改身份"**（62-66）。
- **`staging`**：候选人打分 100/90/20（9），候选**不做数量截断**（10-12 注释明确"不是单场景出场名单"）；背景只取前 6（23）、插图前 2（24）；`expandRows` 做轨道继承与别名归一（63-66）；`validateStage` 是协议级硬约束（74-90：display 必须 present、communication 必须 remote、黑底不能当地点、通讯不能有 focus）。
- **`annotation-client`**：拒绝 URL 内嵌凭据/查询/锚（11）；http 仅允许本机（12）；OpenAI 不能填 `/chat/completions`、Gemini 不能填 `/v1beta`（14-15）；Key 只进 `sessionStorage`（49,52），永不入 localStorage；错误体**绝不回显**（82-83）以防网关回吐 Key；`finish_reason==='length'` 单独报错（84）。
- **失效模式**：`placeSetting` 词表是中文硬编码（6-7），英文场景会全返回 null；`npcCandidates` 术语匹配用 `&&`/`||` 混排（80），无括号但依赖优先级，属易错点；中继端点依赖 ST 版本（`/api/backends/chat-completions/*`）。
- **单测（12）**：室内外取最后命中/双向冲突；required/excluded 组合；score 权重与 priority；引号剥离；候选地点最短 2 字；NPC 冲突置 null；evidence 非子串拒绝；阵营无依据拒绝；64 人上限；display∉present 拒绝；communication 无 remote 拒绝；URL 校验 6 种非法输入 + Key 不进 localStorage。
### M8 装配与生命周期（`app.mjs`）+ `catalog`/`chapter-library`/`style.css`
- **装配顺序**（53-78）：单例检查 `win.__arkPlayer`（59）→ 串行 `fetch` pack/portrait-layout/background-library/chapter09/mostima（60-65）→ `mergeChapter` + 二次 `validatePack`（66）→ 注入 `style`（69）→ 建 `#ark-entry` 与 `#ark-player`（70-77）→ 绑 `$` 作用域查询（78）。任一素材 fetch 失败即整机不可用（64-65 throw），**无降级**。
- **生命周期钩子**（607-618）：`CHAT_CHANGED` 全量重置；`MESSAGE_UPDATED/EDITED/SWIPED/DELETED/CHARACTER_MESSAGE_RENDERED/GENERATION_ENDED/PERSONA_CHANGED` → `syncMessage`；**另加 700ms 轮询**兜底第三方直改 DOM（616）；`pagehide` → `destroy`（636）；`destroy` 逐一执行 `disposers`、移除 root/entry/style、删全局（634）。
- **`catalog`**：节点身份写 `message.extra[NODE_KEY]` 并同步所有 `swipe_info`（20-22）→ **修改酒馆聊天**；`THEMES` 是硬编码章节注册表（3-6）。
- **`chapter-library`**：只读合并，产出 `pack`/`poses`/`backgroundEntries`/`counts` 与 `assetSignatures`（11-61）；`mergeChapter` 用 `structuredClone(base)` 保证不改入参（14）。
- **`style.css`**：布局=固定全屏 + `display:grid` 三行（5）；立绘定位用 `--size/--height/--x/--y` 自定义属性（27），分页高度用 `--ark-page-height`（118,124）；动画仅 `ark-reveal` 淡出（62-64）并尊重 `prefers-reduced-motion`；断点 650px/480px/700px。**颜色/字体全是字面量，无 token 层**。
- **单测（12）**：mount 幂等返回同一 controller；资源缺失时的失败边界；destroy 后无监听器/无 DOM 残留；CHAT_CHANGED 重置会话；syncMessage 在三类变化下重载；ensureNodeIds 不重复分配且同步 swipe_info；mergeChapter 不改 base；assetSignatures 对 sha 变化敏感；`backgroundFor` 显式背景/近似/兜底/室内默认四分支；`portraitStyle` 校准/非人/回退三态；style 命名空间快照（无裸 `#ark-player` 外泄）。

---
## 6. 硬编码清单

统计口径：仅代码文件（`*.mjs`/`*.css`）中的**内容/身份/路径/环境**常量；JSON 数据不计入代码硬编码，单列。

| # | file:line | 命中内容 | 分类 | 处置 |
| --- | --- | --- | --- | --- |
| 1 | `app.mjs:18,499` | `BOOK='<章节名>'`（1 处章节标题字面量） | 可配置化 | 移入内容包配置，按章节注入 |
| 2 | `app.mjs:64,65` | `assets/chapter09/library.json`、`assets/mostima/library.json` | 可配置化 | 改为内容包 manifest 列表驱动 |
| 3 | `app.mjs:14-15` | `BASE`/`ASSET_BASE` 相对 `import.meta.url` 推导 | 可配置化 | 构建期注入 base URL |
| 4 | `app.mjs:114,616` | `#mes_stop` 选择器、700ms 轮询 | 可配置化 | 迁入 adapter 常量 + 事件驱动 |
| 5 | `core.mjs:50` | `pageSize=180` 默认值 | 可配置化 | 播放器配置项 |
| 6 | `core.mjs:5-6,61-62` | 预设标记/包裹标签名单（含 `konatan_planning`、`IzumiEdit` 等） | 可配置化 | 抽为 parser profile（预设适配层） |
| 7 | `staging.mjs:46` | 26 个中文环境词表 | 可配置化 | 外置 `environment-terms.json` |
| 8 | `style.css:1,4` | 字体栈、配色、`z-index:2147483647` | 可配置化 | 抽 CSS token / 层级变量 |
| 9 | `npc.mjs:2-15` | `NPC_CATALOG` 12 条（阵营词与 NPC 名略） | 映射查表 | 外置 `npc-catalog.json` |
| 10 | `chapter-library.mjs:3-9` | `backgroundTerms` 约 24 条 asset→中文同义词 | 映射查表 | 外置背景同义词表 |
| 11 | `chapter-library.mjs:35` | `source.id==='21_I14'` 特判 | 映射查表 | 并入 illustration policy |
| 12 | `staging.mjs:23` | 兜底背景白名单 4 个资产 id（`<背景 id>` 等） | 映射查表 | 内容包配置 |
| 13 | `staging.mjs:55` | `21_I14` + 若干角色名/物件关键词（略） | 映射查表 | 改数据驱动 `canUseIllustration` |
| 14 | `core.mjs:155` | 提示词内 `<角色>3/<角色>4` 表情语义短语 | 映射查表 | 移入 `variantInfo`，prompt 只引用 |
| 15 | `assets/catalog.mjs:3-6` | `THEMES` 内 `'9'` 章节名/前缀/3 张图，`'10'` 占位 | 映射查表 | 外置章节注册表 |
| 16 | `app.mjs:237` | 文案含章节名与角色名（略） | 应删除 | 由注册表/计数生成 |
| 17 | `app.mjs:304` | 标题后缀"· <章节名>" | 应删除 | 同上 |
| 18 | `app.mjs:241` | 预览默认立绘 id 与背景 id 各 1 个（`<立绘 id>`、`<背景 id>`） | 应删除 | 取 registry 首项 |
| 19 | `app.mjs:64,65` | 错误文案含章节名（略） | 应删除 | 泛化为资源 id |
| 20 | `core.mjs:4` / `app.mjs:13` | `REVISION='0.2.1'` 与 `RELEASE='0.3.9'` 双版本源 | 应删除 | 统一为构建期单一注入 |
| 21 | `npc.mjs:1` | 注释"(2026-11-07/08)" | 应删除 | 移除时间戳注释 |
| 22 | `assets/catalog.mjs:8` | `collectNodes(chat,prefix='9')` 默认值 | 应删除 | 改为必填参数 |

**分布：可配置化 8 / 映射查表 7 / 应删除 7，合计 22 处。**

补充统计（不在上表）：
- **数据层章节名命中 453 处**：`assets/chapter09/library.json` 343、`pack.json` 79、`assets/mostima/library.json` 27、`assets/background-library.json` 4。它们属内容数据，应整体走内容包管线，**不得**进入 `src/`。
- **远端 URL / CDN：0**。唯一 URL 字面量是 `app.mjs:276` 的 SVG 命名空间与 `app.mjs:342` 的输入框 placeholder；`annotation-client.mjs:12` 的 localhost 是校验白名单，不是端点。
- **端口号：0**；一律使用 `win.location.origin`。
- **本地 API 路径 5 条**：`/api/backends/chat-completions/status`、`/api/backends/chat-completions/generate`、`/api/chats/get`、`/api/chats/group/get`、`/api/worldinfo/get`（分别 `annotation-client.mjs:38,77`、`persistence.mjs:46`、`app.mjs:644,650`）。

**酒馆全局依赖 → 适配层替换：**

| 基线用法 | 位置 | 我们的替换 |
| --- | --- | --- |
| `host.core()` 返回 ST context（`chat`/`chatMetadata`/`characters`/`name1`/`groupId`/`characterId`/`getCurrentChatId`/`getRequestHeaders`/`saveChat`/`loadWorldInfo`/`saveWorldInfo`/`streamingProcessor`） | `app.mjs:81,99,103,105,115,433,497-500` | `src/adapters/st/chat.ts` + `worldbook.ts`，只读优先，写操作单列 `mutations.ts` 并需用户开关 |
| `host.helper.getTavernHelperVersion/getTavernVersion/getChatMessages/getGlobalWorldbookNames/getCharWorldbookNames/getChatWorldbookName/rebindChatWorldbook` | `app.mjs:306,315,500-507` | `src/adapters/st/helper.ts` |
| `host.eventOn` + `host.tavern_events.*` | `app.mjs:608-613` | `src/adapters/st/events.ts`（封装事件名常量与 disposer） |
| `helper.getCurrentPersonaId/getCurrentPersonaName/getPersonaAvatarPath` | `app.mjs:106` → `player-avatar.mjs:11` | `src/adapters/st/persona.ts` |
| `win.fetch` / `getRequestHeaders()` | `app.mjs:362,470,484,520,590` | `src/adapters/st/http.ts`（注入 `fetcher`，兼容 `originalFetch` 直通断言 `app.mjs:639`） |
| `win.localStorage` / `sessionStorage` / `indexedDB` | `app.mjs:55,57,82` | `src/adapters/browser/storage.ts`（保留 temporary 降级语义） |
| 裸 DOM（`doc.querySelector`、`#mes_stop`） | 全 UI 区 | `src/ui/*` 内部持有，不出现在 core |
| `$` / `toastr` / 全局 `SillyTavern` / 全局 `TavernHelper` | — | **基线未使用**，无迁移负担 |

---
## 7. TS 目标落位表

策略定义：**保真移植**=行为与边界逐条对齐、实现新写；**重构**=保持语义但重划接口/拆文件；**重写**=只保留规格，结构重新设计。

| baseline | 行数 | 目标 | 策略 | 单测 |
| --- | ---: | --- | --- | ---: |
| `core.mjs` 解析部分 | ~90 | `src/core/story/parse-story.ts` | 重构 | 10 |
| `core.mjs` 版本/识别 | ~35 | `src/core/story/story-revision.ts` | 保真移植 | 4 |
| `core.mjs` pack 校验 | ~12 | `src/core/pack/validate-pack.ts`（Zod strict） | 重写 | 5 |
| `core.mjs` prompt+校验 | ~45 | `src/core/annotation/{prompt,validate-rows}.ts` | 重构 | 8 |
| `core.mjs` stageAt | ~15 | `src/core/stage/stage-at.ts` | 保真移植 | 4 |
| `continuity.mjs` | 44 | `src/core/continuity/lineage.ts` | 保真移植 | 8 |
| `pagination.mjs` | 48 | `src/core/text/paginate.ts` | 保真移植 | 6 |
| `background-policy.mjs` | 34 | `src/core/stage/background-policy.ts` | 保真移植 | 5 |
| `staging.mjs` | 90 | `src/core/stage/{select-candidates,validate-stage,expand-rows}.ts` | 重构 | 7 |
| `npc.mjs` | 82 | `src/core/stage/npc.ts` + `data/npc-catalog.json` | 重构 | 7 |
| `assets/chapter-library.mjs` | 70 | `src/core/pack/merge-chapter.ts` | 重构 | 8 |
| `persistence.mjs`（存储部分） | ~40 | `src/core/persist/{record,draft}.ts` | 重构 | 6 |
| `persistence.mjs`（回读核验） | ~25 | `src/adapters/st/chat-save-verifier.ts` | 重构 | 3 |
| `assets/annotation-runner.mjs` | 40 | `src/app/annotation-runner.ts` | 保真移植 | 6 |
| `assets/catalog.mjs` | 27 | `src/core/catalog/node-identity.ts` + `src/adapters/st/chat-nodes.ts` | 重构 | 6 |
| `assets/player-avatar.mjs` | 68 | `src/core/player/avatar.ts` + `src/adapters/st/persona.ts` | 重构 | 7 |
| `annotation-client.mjs` | 79 | `src/core/net/connection.ts` + `src/adapters/st/chat-completions.ts` | 重构 | 8 |
| `app.mjs`（装配/渲染） | 654 | `src/app/mount.ts` + `src/ui/{stage,dialogue-pager,panels}.ts` + `src/app/session.ts` | 重写 | 12 |
| `style.css` | 123 | `src/ui/style.css`（`#ark-story-player-root` 命名空间 + token） | 重构 | 2 |
| `pack.json` + 4 个 library + manifest | 57031 | `data/pack/*.json`、`data/catalog/*.json`（派生索引，白名单）+ `scripts/pack/build-index.mjs` | 数据管线 | 8 |

> 合计建议单测 **130 条**左右；表中"单测"为最小必测数，与 §5 各机制清单去重后约 92 条。

**与 Explore-1/2 原版演出引擎的融合点：**

| 基元 | 归属 | 理由 |
| --- | --- | --- |
| `parseStory` 全覆盖 + 字符偏移 | **通用原语**（新引擎复用） | 与剧情无关，只依赖"原文→可寻址切片" |
| `paginatePresentation(fits)` | **通用原语** | 注入式测量回调，天然适配我们的 pager |
| `lineageHash` / `storyHash` / `recordMatches` | **通用原语**（哈希注入） | 缓存完整性模型，不绑定故事 |
| `saveAnnotationRecord` 回滚 + 回读核验 | **通用原语** | 写后确认范式可复用于任何宿主写入 |
| `createAnnotationRunner` 单飞 | **通用原语** | 纯异步编排 |
| `backgroundScore` / `selectCandidates` | **领域层**（引擎调接口） | 词表是《明日方舟》场景语义 |
| `app.mjs` 渲染/打字/预加载/面板 | **必须由新引擎接管** | 与 Explore-1/2 的舞台生命周期冲突，不可并存 |
| `catalog.ensureNodeIds` 写 `extra` | **不得进入引擎** | 与零侵入原则直接冲突，见 §9 |

---
## 8. 迁移顺序与里程碑

拓扑序（依赖先行 + 风险递增），每步以"可测断言"收口：

| 步 | 内容 | 依赖 | 风险 | 验收标准（可测断言） |
| ---: | --- | --- | --- | --- |
| 1 | **产品决策 + 许可澄清**：确认 A) 基线归属，B) 是否允许写 `message.extra` | — | 高 | 书面结论入 `docs/DECISIONS.md`；§9 的 R1/R2 关闭 |
| 2 | 纯工具层：`paginate`、`background-policy`、`record/draft` | — | 低 | 23 条单测全绿；`core/` 零 DOM/零 ST import（脚本断言） |
| 3 | 解析层：`parse-story`、`story-revision`、`validate-pack` | 2 | 中 | 覆盖不变式 fuzz 100 例全绿；`pnpm typecheck`/`check` exit 0 |
| 4 | 一致性层：`lineage`（SHA-256 由 adapter 注入） | 3 | 中 | 8 条单测；改前序消息必使后代失配；exact/story/双失配三态稳定 |
| 5 | 领域层：`npc` + `select-candidates` + `validate-stage` + `expand-rows` | 3,4 | 中 | 7+7 条单测；非法协议样例 100% 落到 fallback 且不抛错 |
| 6 | 数据管线：pack/library → 派生索引 + Zod 校验 | 3 | 中 | 20 个基线文件可被脚本解析；派生 JSON 通过 schema；无原始素材入库 |
| 7 | 适配层：`st/chat`、`helper`、`events`、`http`、`persona`、`chat-save-verifier` | 1 | 高 | mock host 下事件/回读/写回滚全绿；无 `host` 时纯降级不抛 |
| 8 | 编排层：`annotation-runner` + `annotation-client` + `session` | 4,5,7 | 高 | 14 条单测；并发/超时/取消/部分回退四态；Key 边界断言 |
| 9 | UI 层：`stage` + `dialogue-pager` + `panels` + `style.css` 命名空间 | 3,5 | 中 | happy-dom 渲染快照；resize/fonts.ready 触发重排；无 `#ark-player` 泄漏 |
| 10 | 装配：`src/app/mount.ts` 替换 Phase 1 占位 `src/ui/mount.ts` | 全 | 高 | 幂等 mount、destroy 零残留、`pnpm check` 全绿；手动回归 3 场景 |

**里程碑**：M1=步 2-4（纯逻辑可测，无宿主）；M2=步 5-6（领域完整，可离线跑通"原文→舞台"）；M3=步 7-8（接入 ST，旁路可读）；M4=步 9-10（可交互播放）。

---
## 9. 风险与未解问题
1. **R1 零侵入 vs 基线写聊天（阻塞级）**：`assets/catalog.mjs:20-22` 写节点 id 到 `extra` 与全部 `swipe_info`；`assets/player-avatar.mjs:33-39` 写玩家绑定；`app.mjs:433,530,537` 写 `chatMetadata`。这与 README「100% 零侵入」直接矛盾。需在步 1 定案：改为"播放器自有命名空间 + 只读游标"，或显式承认"轻量旁路写"并更新 README。
2. **R2 许可未定**：见 §2。若确认为本人作品，可缩短工期约 30%；否则全部按规格重写（本计划已按重写估算）。
3. **R3 版本双源**：`core.mjs:4` 的 `REVISION` 已进入哈希指纹，误改会让全部缓存失效。迁移时必须把它变成**显式的协议版本常量**（与构建版本分离），并在 CI 中锁定变更需审批。
4. **R4 无增量哈希**：`continuity.contextFor` 每次对全部前序消息重算 SHA-256（17-18），聊天长到数百楼时每次翻页/轮询都全量重算，配合 700ms 轮询会明显发热。建议迁移时加"前序指纹前缀缓存"，但需证明与全量结果等价（新增 3 条等价性测试）。
5. **R5 分页无 ResizeObserver**：基线仅 `window.resize` + `fonts.ready`（`app.mjs:630-633`）。在我们的 iframe/面板场景里，父容器变化不触发 window resize，会出现"页码正确但文本溢出"。迁移必须补 `ResizeObserver`，并用 happy-dom 不可靠 → 需真实浏览器 smoke。
6. **R6 `Intl.Segmenter` 无降级**：`pagination.mjs:2-3` 顶层实例化，旧内核直接崩。需 feature-detect + 字素回退（`Array.from` + 组合字符正则）。
7. **R7 提示词硬编码语义**：`core.mjs:155` 把"<角色>3/4"表情规则写进提示词，与 `pack.json` 的 `variantInfo` 重复，二者漂移会导致模型与校验不一致。迁出到数据后需一条"prompt 与 variantInfo 一致性"测试。
8. **R8 候选提示词膨胀**：`selectCandidates` 不截断人物，`annotationPrompt` 全量序列化 candidates + fragments（155），长回复可能触发上下文超限；基线仅靠 `finish_reason==='length'` 事后报错（`annotation-client.mjs:84`），无预算预估。
9. **R9 `recordMatches` 的严格全等**：`continuity.mjs:35` 要求除 4 个哈希外**所有期望键**全等，任何新增字段都会使旧记录失效。迁移新增字段时必须走"可选字段 + 默认值"策略，否则老缓存集体作废。
10. **R10 素材体积与首屏**：`chapter09/library.json` 1.39 MiB 在 `mount` 时同步 `await`（`app.mjs:64`），首开白屏。数据管线应产出按需索引，`mount` 只拉 manifest。
11. **R11 无基线测试**：0.3.9 无任何测试文件，所有不变式靠注释表达。§5 的 92 条单测是**重建**而非移植，需接受"测试本身可能有理解偏差"，建议对 4 个硬断言机制先做小规模 spike 对齐真实行为。
12. **R12 `crypto.subtle`/`randomUUID` 环境**：`app.mjs:642`、`app.mjs:575` 依赖安全上下文；ST 在 `http://127.0.0.1` 可用，但若被反向代理到非 localhost 的 http 域名会静默不可用。适配层需显式检测并给出降级（如 node 侧 SHA-256，仅 CLI）。
13. **R13 `src/app/` 目录归属未定（需拍板）**：§7 落位表把编排层放在 `src/app/mount.ts`、`src/app/session.ts`、`src/app/annotation-runner.ts`，但 `AGENTS.md` 目录职责表只有 `core/adapters/ui/types`。两条候选：① 新增 `src/app/` 并同步 AGENTS；② 全部折叠进 `src/ui/`。**本计划不自行拍板**，须在蓝图 ADR 中定案后再落代码与目录表。

> 许可：CC BY-NC-SA 4.0（`docs/` 统一）；本文不含任何官方剧情/世界书正文、真实条目名或绝对本机路径。
> 修订：R2（2026-11-23），依据 REV-PHASE2-RESEARCH.md
