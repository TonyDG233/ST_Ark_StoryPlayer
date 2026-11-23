# 目标角色卡零侵入适配分析（脱敏）

> 分析对象：`reference/target_cards/<target_card>.png`（12.07 MiB，卡名「明日方舟」）解包产物。
> 本文只记录**字段名、数量、结构、命名规律**；不摘录任何世界书正文、开场白正文或剧情文本。示例一律匿名化为 `<角色A>` / `<条目A>` / `<地点X>`。
> 结论均来自 `card.json` / `worldbook/book.json` / `scripts/*.js` 的脚本化统计，可复验。

## 1. 结论摘要

1. 该卡是「把世界书当状态机 + 用两个酒馆助手脚本当运行时」的重型 VN 播放器，**1062 条世界书 + 2 个压缩脚本 + 1 个 7 键私有扩展**，几乎不依赖 ST 变量或 `chatMetadata`。
2. `data.extensions.story_stage` 是卡的核心私有协议（`format: ark-v1`），集中承载开局索引、立绘别名、表情表、立绘坐标与外部 CDN 根，是 Phase 3 最值得只读消费的结构。
3. 异格互斥**不靠 id**，而靠 `extensions.group` + `enabled`：84 个组中 83 个严格「恰好一个 enabled」，组名与 `comment` 里的「与 A、B 选一开」自然语言注解同时存在，可交叉验证。
4. 开局配置 `story_stage.scenarios` 用 **`comment` 字符串**（而非 id/uid）引用条目：62 个开局共 350 条引用，100% 精确命中；其中 13 条是 `[开局]` 自举条目。
5. 世界书 `id` 在卡内稳定（0..1062，仅缺 135，无重复），但导入酒馆后 ST 会重发 `uid`；**稳定引用必须用 `comment`**，`id`/`display_index` 只能做卡内关联。
6. 立绘映射有明显缺口：776 条 `defaults` 中 90 条为空（11.6%）、81 条混入路径；602 个独立立绘 id 中仅 192 个有表情表（**缺失率 68.1%**）；1321 条别名中 162 条为空（12.3%）。
7. 两个脚本都**违反零侵入**：脚本 0 会临时禁用/恢复世界书条目并替换世界书；脚本 1 会改绑角色世界书、把内嵌 `character_book` 转成世界书、创建消息并**自动触发生成**。
8. 卡内自带 5 条正则脚本只做展示与提示词清理（剥离 `<story>`/`<状态>`、展开 `<xuan>`、删 `@` 指令行），是本项目可以直接借鉴的「只读展示层」参考。
9. 消息协议是**行内 XML 标签 + 说话人行**：`<story …>`、`<xuan>`、`<状态>`，以及 `角色【表情】〔…〕: 台词`；只读解析不依赖任何写入即可拿到场景/表情/选项。
10. 现有 `src/core/card/normalize-card.ts` 读取 `regex_scripts[].script_name`，而本卡字段名是 `scriptName`，导致名称恒为 `null`——属于接入前应先修的 P1 缺陷。

## 2. 卡基本画像

| 指标 | 数值 |
| --- | --- |
| 源 PNG | 12.07 MiB，同时含 `chara`(2.9 KB) 与 `ccv3`(约 12.4 MB)，内容不一致，采用 `ccv3` |
| spec | `chara_card_v3` / `3.0` |
| `card.json` | 9.7 MB；`character_book`(8.2 MB) 与 `extensions` 占绝大部分 |
| 世界书 | 名称长度 9 字符（与 `extensions.world` 一致），**1062 条** |
| 开场白 | `first_mes` 1 条（53 字符，含「开局」与 `[`，是启动菜单）；`alternate_greetings` **62 条**，均长 2069 字符（69–8352） |
| 酒馆助手脚本 | 2 个，内容 592,291 / 116,244 字符，均真正启用 |
| 正则脚本 | 5 条，全部 `placement=[2]`（AI 输出） |
| 私有扩展 | `story_stage`（7 键，`format=ark-v1`） |
| 其他字段 | `personality`/`scenario`/`mes_example`/`system_prompt`/`post_history_instructions` 全为空；`description` 234 字符 |
| 卡版本 | `character_version` 5 字符；`create_date` 2026-09 |

## 3. `data.extensions` 结构表

| 键 | 类型/数量 | 内容与性质 | 与项目相关性 |
| --- | --- | --- | --- |
| `talkativeness` | string(3) | 元数据 | 无关 |
| `fav` | boolean | 元数据 | 无关 |
| `world` | string(9) | 绑定世界书名，与 `character_book.name` 相同 | **只读定位世界书** |
| `depth_prompt` | `{prompt:"", depth:number, role:string(6)}` | 空提示词 + 深度/角色配置 | 低（无需消费） |
| `regex_scripts` | array(5) | 展示/提示词清洗规则 | 中（展示层可参考） |
| `tavern_helper` | `{scripts: array(2), variables: {}}` | 脚本树 + **空变量表** | 高（脚本产物/风险） |
| `story_stage` | 7 键对象 | 开局索引/立绘/表情/坐标/CDN 根 | **最高** |

`story_stage` 内部 schema（占位值）：

```
format: "ark-v1"
assetRoot: "<CDN 根 URL>"                     // 立绘/背景外部资源根
scenarios: { "<swipeId>": { enable: string[], disable: string[] } }   // 62 组，值=comment
portraits: {
  defaults: { "<角色名>": "<立绘 id 或路径>" }        // 776
  aliases:  { "<别名>": "<角色名/立绘 id>" }          // 1321
  forms:    { "<角色名（形态）>": "<立绘 id>" }        // 119
}
portraitNamesByOpening: { "<swipeId>": { "<别名>": "<显示名>" } }     // 62 组 / 509 条
figures: { "<资产相对路径>": [x0, y0, x1, y1, scale] }                // 444，归一化坐标
faces: { root: "<CDN 根>", set: { "<立绘 id>": { b: [x,y,w,h], e: { "<表情>": "<编号>" } } } }  // 199
```

性质判断：`scenarios`/`portraitNamesByOpening` = 运行时配置（按 swipe 索引）；`portraits`/`figures`/`faces` = 映射表；`assetRoot`/`format` = 元数据；**不含官方剧情原文**（正文都在 `character_book.entries[].content`）。

## 4. 脚本清单与行为

两个脚本都是**单行压缩**打包产物（`lines=2`，最大行 596 KB / 122 KB），无 source map、无 `window.*` 导出、无 `Mvu`、无 `getVariables`/`replaceVariables`。

### 脚本 0（596,621 B，`name` 13 字符，按钮「📖 控制台开关」）

- 角色：**控制台 + 世界书编辑器/历史快照/备份 + 拦截器 + 状态栏渲染**。
- 内部服务标签（出现次数）：`ARK_Interceptor`(21)、`ARK_EntryService`(14)、`ARK_EditorService`(9)、`ARK_STATUSBAR`(8)、`ARK_Automator`(7)、`ARK_ConfigStore`(7)、`ARK_UI`(6)、`ARK_HistoryService`(6)、`ARK_StatusBar`(5)、`ARK_BackupService`(3)、`ARK_SnapshotService`(2) 等。
- 宿主 API 出现次数（含 `n()?.xxx` 守卫）：`getWorldbook` 31、`updateWorldbookWith` 13、`deleteWorldbook` 13、`createWorldbook` 6、`deleteWorldbookEntries` 3、`createWorldbookEntries` 2、`replaceWorldbook` 1、`getCharWorldbookNames` 5、`eventOn` 18、`SillyTavern.getContext` 2、`toastr` 125。
- 监听事件：`GENERATION_ENDED`、`CHAT_CHANGED`、`WORLDINFO_UPDATED`、`WORLDINFO_ENTRIES_LOADED`、`MESSAGE_UPDATED`、`MESSAGE_SWIPED`、`MESSAGE_RECEIVED`，外加字符串事件 `world_info_activated`、`chat_completion_prompt_ready`。
- 行为推断（来自函数名/日志前缀）：维护世界书编辑日志与快照（`logCommit`），支持撤销/重做、整库备份与 `replaceWorldbook` 还原；`ARK_Interceptor` 在生成前**临时禁用部分条目**、做「双轨 dry-run」token 统计，结束后恢复；状态栏读取世界书状态。
- 不写 `message.extra`、不写 `chatMetadata`、不调用变量 API；状态主要存于**世界书自身** + `extensionSettings`。UI 通过 54 次 `document.dispatchEvent(...)` 走自定义事件总线。

### 脚本 1（122,165 B，`name` 5 字符，按钮「剧情播放器」）

- 角色：**开局启动器 + 状态栏/剧情播放 UI + 状态块读取**。
- 宿主 API：`getWorldbook` 6、`updateWorldbookWith` 1、`setChatMessages` 1、`createChatMessages` 1、`convertCharacterBook` 1、`updateWorldInfoList` 1、`rebindCharWorldbooks` 1、`getCharWorldbookNames` 2、`generate` 1（`generate("normal", { automatic_trigger: true })`）、`extensionSettings` 写 4 次。
- 开局流程（据调用序列）：读 `story_stage.scenarios[swipeId]` → 按 `comment` 集合把条目 `enabled` 置真/假 → 若角色未绑定该书则 `rebindCharWorldbooks` / 把内嵌 `character_book` 转成世界书 → 写 `extensionSettings[key].applied = "<书名>#<swipe>"` → `setChatMessages([{message_id:0, swipe_id}])` → 必要时 `createChatMessages` + `generate`。
- 读取协议：`<story>…</story>`、`<xuan>…</xuan>`、`<状态>…</状态>`（状态块按「键：值」逐行解析）；说话人行由三条正则解析（`名字【表情】〔…〕: 文本` 等）。
- 立绘解析：`portraitMap()` 取 `portraitNamesByOpening[chat[0].swipe_id]` 与 `portraits.selected` 合并；解析器按 `forms`/`defaults` 命中、`aliases` 回退的顺序求值，并用正则识别 `avgnew_/avg_/char_/npc_/token_` 前缀；表情图由 `faces.root` + `faces.set[id].b/e` 合成；坐标由 `figures[path]` 换算为 `--art-width/height/left/top`。

### 与零侵入的冲突点（详见第 8 节）

- 脚本 0：`updateWorldbookWith`（临时禁用/恢复）、`deleteWorldbook`/`createWorldbook`（还原备份）、`replaceWorldbook`（整库覆盖）、`chat_completion_prompt_ready` 拦截。
- 脚本 1：改条目的 `enabled`、`rebindCharWorldbooks`、`convertCharacterBook`+`updateWorldInfoList`、`setChatMessages` 改 swipe、`createChatMessages`、自动 `generate`、写 `extensionSettings`。

## 5. 世界书 1062 条的模式分析

### 5.1 `comment` 前缀分组（23 类，`[分类]:标题` 格式）

| 分类 | 条数 | 分类 | 条数 |
| --- | --- | --- | --- |
| `[角色]` | 764 | `[生物]` | 12 |
| `[组织]` | 59 | `[历史]` | 10 |
| `[种族]` | 49 | `[支援机械]` | 8 |
| `[设定]` | 36 | `[变格角色]` | 7 |
| `[联动角色]` | 33 | `[强调]` | 6 |
| `[地点]` | 21 | `[源石]` | 6 |
| `[国家]` | 19 | `[化物]`/`[特殊]`/`[城市]` | 4/3/3 |
| `[开局]` | 14 | `[工业]`/`[剧情]` | 2/2 |
| | | 其余 4 类各 1（含 `[播放器]`） | 4 |

`[角色]` 占 72%，其余是世界观骨架；`[开局]` 是每局自举配置，`[播放器]` 是协议说明。分隔符 100% 是 `:`/`：`，1012 条为 2 字分类、50 条为 3 字分类。

### 5.2 异格互斥机制

三层证据同时存在，可互为校验：

1. **显式组**：198 条带 `extensions.group`（84 个组，全部 `group_override=true`）；组大小 2(66)/3(11)/4(4)/5(1)/6(2)。
   - **83 组恰好一个 `enabled`**，1 组为 0，**0 组多开** → 天然的互斥状态机。
2. **命名注解**：204 条 `comment` 含「选一开」，格式为 `[分类]:<名字>(<标签>,与<候选1>、<候选2>选一开)`；198 条属组内，6 条无组。标签分布（按括号内首标签）：本格 85、其他 63、异格 38、幼年 18；153 个「去括号同名家族」，42 个家族有 ≥2 个形态。
3. **开局清单**：`scenarios[N].enable/disable` 直接列出互斥双方的 `comment`，e.g. 启用 `<角色A>(本格,…选一开)` 同时禁用 `<角色A>(异格,…选一开)`。

「异格」相关：89 条 `comment` 含「异格」，其中 85 条在组内、35 条当前 `enabled`；35 个组含异格条目，**33 个组当前开启的正是异格形态**。「变格角色」分类 7 条是较早的同类机制。

### 5.3 `keys` 统计

| 指标 | 数值 |
| --- | --- |
| 总关键词 | 3531；平均 3.32/条，最大 63，0 关键词 31 条 |
| 含中文 | 3428（97.1%）；含英文 199；中英混合 97 |
| `/…/flags` 正则形式 | 48（另有 48 条含 `|`/括号/`?`，即这批） |
| `use_regex` | **1061 条为 true**（仅 1 条 false） |
| `selective` | 1031 true |

含义：匹配层几乎全走正则；除 48 条显式 `/…/` 外，普通关键词按正则子串处理。只读观察者应用「正则安全」方式匹配（转义或用 `includes` 兜底），不能假定是字面量。

### 5.4 `position` / `depth` / `order` 分布

| 字段 | 分布 |
| --- | --- |
| `position` | 0（角色前）854；1（角色后）203；4（@D 深度）5 |
| `depth` | 仅 5 条有值，且均为 `0`；其余 1057 条为 `null` |
| `insertion_order` | 仅 13 个不同值：150(505)、60(213)、140(192)、151(106)、20(29)、100/141/… 少量、1/1000/10001 各 1 |

结论：**不需要按深度大范围扫描**；深度注入只有 5 条（id 9/131/134/257/1062，前缀 `[特殊]`/`[开局]`/`[播放器]`）。`insertion_order` 是粗粒度分桶，无法做唯一定序；条目顺序应以 `display_index`/`id` 为准。

### 5.5 `id` 稳定性

- `id`：0..1062，共 1062 条，**仅缺 135**，无重复；卡内可作稳定引用。
- `display_index`：0..1061，**1 个重复**（id 93 与 1062 同为 0）；914 条 `display_index == id`，其余偏移多为小整数，个别偏移极端（-1062）。
- 卡内**没有 `uid`**；酒馆导入时 ST 会自行分配 `uid`，每次导入可能不同。
- 脚本自身：`scenarios` 用 `comment` 引用，编辑器按 `uid`+`name` 双键匹配。

→ **工程结论：跨导入的稳定键 = `comment`（NFKC + trim 后）；`id` 仅用于卡内版本内关联；`uid` 绝不可持久化。**

### 5.6 开局配置绑定

| 特征 | 数值 |
| --- | --- |
| `scenarios` 键 | 1..62（= `chat[0].swipe_id`，swipe 0 是 53 字符启动菜单） |
| 引用方式 | `comment` 字符串；`enable` 227 条 + `disable` 123 条 = 350，100% 命中 |
| 每局规模 | enable 0–16、disable 0–11；2 个开局（61/62）为空 |
| 去重后 | 195 个不同 `comment`；104 个属组；覆盖 49/84 组 |
| 引用分类 | 角色 267、组织 23、强调 19、国家 18、开局 14、城市 3、种族/生物 2、联动角色/剧情 1 |
| 未被任何开局引用且无组 | 773 条（常驻世界观池） |
| `[开局]` 条目 | 14 条，12 条 `constant`，默认全部 `enabled=false`，靠开局 enable 打开 |

即：**开局 = 一组 comment 的 enabled 开关**，没有独立变量；「当前开局」可由多信号推断（见第 7 节），也可直接读 `chat[0].swipe_id`（只读）与 `#chat` 首条 `swipe_id`。

## 6. 映射覆盖与缺陷

### 6.1 `portraits` / 别名

| 表 | 数量 | 缺陷 |
| --- | --- | --- |
| `defaults` | 776 | 605 条裸 id（`avg_`268 / `avg_npc_`234 / `char_`103），**81 条是路径、90 条是空串（11.6%）**；独立 id 602 |
| `aliases` | 1321 | **162 条空值（12.3%）**；其余 1159 条 100% 可解析（无悬空、无链式、无大小写问题） |
| `forms` | 119 | 键为「名字（形态）」，97 条值直接等于 `defaults` 值；其余为独立 id |
| `portraitNamesByOpening` | 62 组 / 509 名 | 15 个开局 0 别名；509 条 **100%** 可经 `defaults`(182) 或 `aliases`(327) 解析 |

### 6.2 `faces`（表情/局部换脸）

- 199 条（`avg_`112 / `avg_npc_`50 / `char_`37），**199/199 都在本地 `avg_container_index` 中存在**。
- 每条都有 `b:[x,y,w,h]` 归一化框 + `e` 表情→编号表（1–8 个，平均 4.9）。
- 覆盖：602 个独立立绘 id 中仅 **192 个有表情表 → 410 个缺失（68.1%）**；缺失集中在 `avg_npc_*` 与部分 `avg_*`。

### 6.3 `figures`（舞台坐标）

- 444 条：`干员立绘` 442、`剧情人物` 2；每条均为 5 个数字 `[x0,y0,x1,y1,scale]`，`scale` 恒为 1。
- 框宽 0.266–0.992、框高 0.735–1.000；换算公式（脚本内）：`a=1000/(y1-y0)`，`w=a*scale`，`left=-(x0+x1)/2*w`，`top=720-(75-y0*a)`。
- 交叉检查：442 个 `char_*` 码仅 **141 个**能在 `avg_container_index` 命中（68.1% 不在 AVG 池，属预期——干员立绘与 AVG 立绘是两套资源）；2 个 `avg_*` 码 2/2 命中。

### 6.4 已验证的不一致（每条含数量证据）

1. `defaults` 值**类型不一致**：81 条写成 `<目录>/<文件>` 路径、90 条空串，其余是裸 id；600+ 条正常可解析 → 解析器必须做「id/路径/空」三分支。
2. `aliases` **空值 162 条**，脚本以 `Object.hasOwn` 命中后返回空串，属于静默失败点。
3. 表情表**未覆盖 68.1%** 立绘 id：`avg_npc_*` 基本无表情，剧情 NPC 走「无表情裁切」分支。
4. `display_index` **重复 1 处**（id 93 与 1062 均为 0），若按 index 排序会出现同序歧义。
5. 卡片正常但 `use_regex=true` 覆盖 1061/1062 条：若观察者按字面量匹配会漏命中，若按正则匹配又可能被 `|`/`(` 误伤。
6. 资源域**双 CDN**：`story_stage.assetRoot`（立绘/舞台）与 `faces.root`（表情）不同根，且与本地 `reference/game_assets` 无直接 id 对表关系。

对项目的价值：局部换脸所需字段**齐全**（框 + 表情编号 + 根 URL），但要额外处理「无表情 → 原图裁切」「空值 → 别名回退」「路径值 → 直接当 URL」。不需要自建坐标表，`figures` 已够用，但只覆盖 444 个资产。

## 7. 零侵入只读观察者设计（Phase 3）

### 7.1 异格识别（只读快照 + 关键词，置信度分级）

```
输入：bookName(=extensions.world)；snap = getWorldbook(bookName)   // 只读，不写回
     msgs = getChatMessages(<最近 N 条>, {role:'all'})            // 只读
1) 建组：for e in snap: g = e.extensions?.group；跳过无组条目
2) 对每个组 G：
     on = [e for e in G if e.enabled]
     if |on| == 1:  active[G] = on[0]; confidence = HIGH
     elif |on| == 0: candidate = 文本证据; confidence = MEDIUM
     else:           confidence = LOW（保留全部，UI 降级为静态）
3) 形态标签：解析 active.comment 的 "(<标签>,与…选一开)" → tag
     tag == 异格/幼年/本格/其他
4) 文本佐证（仅当 confidence <= MEDIUM）：
     speaker = 最近消息中匹配 `名字【表情】…: …` 的名字
     若 speaker 命中某组非启用成员 comment 前缀 → 提升该组为候选
5) 冲突消解：组状态(HIGH) > 开局 swipe 的 scenarios[N].enable 集合(MEDIUM) > 文本关键词(LOW)
输出：{ groupId → activeComment, tag, confidence, source }
```

- 置信度：**高** = 组内唯一 enabled（83/84 组，覆盖率 98.8%）；**中** = 该组 0 enabled 但有唯一文本候选（1 组）；**低** = 多 enabled / 无组 / 文本冲突 → 不切换异格 UI，仅展示「形态未知」。
- 只读成本：一次 `getWorldbook` 全量快照（1062 条）即可，无需逐条查询；快照可在 `WORLDINFO_UPDATED` 时懒刷新（只读监听）。

### 7.2 场景上下文识别

```
特征源（按优先级）：
 A. 消息内 `<状态>` 块逐行 "键：值"（地点/时间/姓名/章节/场景…）   ← 强
 B. 最近 N 条消息的说话人行 `名字【表情】…: …` → 在场角色集合    ← 中
 C. 当前激活条目集合中 `[地点]/[城市]/[国家]` 前缀（enabled=true）← 中
 D. 全量条目 comment 关键词扫描（地点/地点别名表）                ← 弱
冲突消解：A 显式状态 > B 最近 2 条消息 > C 激活集合（tie 时取 insertion_order 更大者）
时间衰减：B/D 只看最近 10 条；超过 10 条的说话人不计入「在场」
输出：{ placeId, timeOfDay?, cast[], confidence, sources[] }
```

- `<状态>` 块是卡自己的状态写回面，但**我们只解析、不回写**；缺失时完全依赖 B/C。
- 在场角色用 `portraitNamesByOpening[swipe]` + `aliases` 归一，避免同名/别名导致重复。

### 7.3 外部状态地点适配器

```
readPlace(ctx):
 1) 若 ctx.placeId 直接命中本地映射 → 返回
 2) 遍历激活的 [地点]/[城市]/[国家] 条目 comment → 去掉前缀归一化 → 查映射
 3) 失败：用最近消息关键词（地点别名表，NFKC、去括号）最长匹配
 4) 再失败：返回 { placeId: null, background: <通用背景 id>, confidence: LOW }
```

- 无结构化场景字段是酒馆的客观限制；本卡已经把「地点」放进世界书分类与 `<状态>` 块，属于可利用的结构化信号。
- 回退必须是**无副作用**的：不激活/禁用任何条目，不改提示词，只在播放器自有命名空间里选一张通用背景。

### 7.4 破坏性雷区清单

| 禁止操作 | 后果 |
| --- | --- |
| `updateWorldbookWith` / 直接改条目 `enabled` | 破坏卡的互斥状态机（84 组），异格错乱；与脚本 0 的临时禁用互相打架 |
| `deleteWorldbook` / `createWorldbook` / `replaceWorldbook` | 覆盖或删除用户 1062 条世界书；脚本 0 的备份还原逻辑会被打断 |
| `rebindCharWorldbooks` / `convertCharacterBook` + `updateWorldInfoList` | 改写角色卡绑定与全局世界书列表，卸载后无法自动复原 |
| 写 `message.extra` / `chat_metadata` / `extensionSettings[卡键].applied` | 与脚本 1 的开局标记冲突，导致重复应用开局或跳过开局 |
| `setChatMessages` 改 `swipe_id` / `createChatMessages` / `generate(...)` | 改写聊天记录、触发真实生成（耗 API、可能死锁），直接违反「不劫持生成」 |
| 监听 `chat_completion_prompt_ready` 并改 prompt / 临时禁用条目 | 脚本 0 已占用该钩子；再介入会双重改写提示词，且用户无感知 |
| `replaceVariables` / `insertOrAssignVariables` 写卡命名空间 | 本卡不用变量，写入会污染其他扩展的变量面板，且无清除约定 |
| 调 `triggerSlash`/`/world`/`/swipe` 等命令 | 等价于用户手动操作，属于状态写入 |

## 8. 对 Phase 3 的接口建议（`src/adapters/` 只读面）

现有 `WorldbookReader.readEntries` 的快照缺少 Phase 3 必需字段，建议扩展为：

```ts
// 扩展已有 WorldbookEntrySnapshot（uid 仅会话内用，不持久化）
{ cardId, displayIndex, comment /* ★稳定键 */, group /* ★互斥组 */,
  constant, keys, content, enabled, position, depth, raw }

interface CardExtensionReader {           // 新增：只读卡私有扩展
  readStoryStage(): Promise<StoryStageSnapshot | null>;  // scenarios/portraits/faces/figures/assetRoot
}
interface WorldbookActivationReader {     // 新增：纯推导，无写入
  readActiveGroups(book: string): Promise<readonly GroupActivation[]>;
  readActiveOpening(book: string, swipeId: number): Promise<OpeningProfile | null>;
}
interface MessageObserver {               // 新增：只读消息窗口（只订阅，不写）
  readRecent(count: number): Promise<readonly ReadonlyMessage[]>;
}
interface AssetResolver {                 // 已有，扩展
  resolvePortrait(logicalId: string): Promise<string | null>;   // defaults→aliases→forms
  resolveFace(portraitId: string, emotion: string): Promise<FaceCrop | null>;
  resolveFigure(path: string): Promise<FigureBox | null>;
}
```

约束：`readEntries` 必须在 `getWorldbook` 的深拷贝上工作（脚本 0 会原地修改同一对象）；所有适配器方法只返回快照，不暴露可写句柄；`ExternalPlaceProvider` 继续只读。

## 9. 未解问题

1. `swipe 0` 的 53 字符 `first_mes` 是启动菜单，但 `scenarios` 没有 `"0"` 键；用户手动切到 swipe 0 时，卡自身如何处理「无开局」状态，脚本内未找到显式分支（可能只靠 UI 隐藏）。
2. 1 个组当前 0 enabled（互斥组空转），无法判断是作者漏开还是剧情需要；只读方案只能给「中/低置信」，需要人工确认该组是否应视为「无形态」。
3. 90 条空立绘值 + 162 条空别名在脚本里的静默分支（返回空串）是否等价于「沿用上一帧」，需运行时验证；静态分析无法确认渲染表现。
4. `[联动角色]` 33 条是否与 `[角色]` 共用同一立绘/别名表，还是独立 CDN 资源，未逐一比对（只做了聚合统计）。
5. 5 条深度 0 的 `position=4` 条目（含 `[播放器]`）在提示词中的实际插入位置依赖 ST 的 @D 语义，未在真实酒馆里复现验证。

> 许可：CC BY-NC-SA 4.0（`docs/` 统一）；本文不含任何官方剧情/世界书正文、真实条目名或绝对本机路径。
> 修订：R2（2026-11-23），依据 REV-PHASE2-RESEARCH.md
