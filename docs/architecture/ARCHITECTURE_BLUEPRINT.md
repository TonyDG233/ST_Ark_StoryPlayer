# ARCHITECTURE_BLUEPRINT — Phase 3 实施蓝图

> 依据：`docs/research/prts_and_avg.md`、`docs/ASSET_PIPELINE_SPEC.md`、`docs/archive/migration_plan_039.md`、`docs/research/target_card.md`，以及审计 `docs/reviews/REV-PHASE2-RESEARCH.md`（R2 修订后）。
> 本文件只定义架构与里程碑，**不含任何官方剧情/世界书正文**。
>
> **当前进度（2026-11-23）**：已提交 `e1cf6f2`（Phase 1 骨架）、`64026d9`（Phase 2 调研/蓝图）、`98ff5c7`（M0 契约 + M1 纯逻辑）、`67f0684`（M2 编译层 + M3 渲染内核）；已完成但未提交 M4 离线管线（`story_stats` / `build_index` / `verify_index` / `convert_webp`）、256px 拼图与本地校对台（`scripts/calibrator/`）、演练台 `scripts/playground/`（含真实案例 阿米娅@切尔诺伯格）。**M5（酒馆装配）、M6（目标卡映射）、M7（在线按需）尚未开始**；下文里程碑中未完成项即待办清单。

---

## 0. 一句话架构

**一个只读的「双模演出引擎」**：内核是一套与来源无关的演出指令 IR；两个前端共用它——① 原版 AVG 脚本回放（用于保真验证），② 酒馆 AI 正文 + 旁路 JSONL 标注实时编译（用于实际播放）；资源侧走「浏览器缓存 → PRTS 在线按需 → 分级占位」三级链路，本地 WebP 包/镜像源仅为可选覆盖层（ADR-002）。

---

## 1. 结论摘要

1. **不镜像 7.68 GiB**：在线侧只需约 3.6 MB 的最小索引（压缩后 < 0.6 MB）即可完成版本比对与增量拉取；本地侧 6.63 GiB 图片经 WebP 实测可压到 **约 0.79 GiB（q80，-88%）**。
2. **剧本已是明文**：`1_stories/` 有 5,614 个 `.txt` / 1,116,115 行方括号 DSL，3,344 个含指令。**Phase 3 不需要 AB 解包器**，只需要解析器 + 统计器。
3. **换脸是「半可用」**：`char_sprite_hubs.json` 覆盖 1,814 包 / 2,088 组 / 14,107 sprite，但有效 `faceSize` 仅 **1,067 组（51.1%）/ 862 包（47.5%）**；剩余必须整身替换或占位，不能承诺「人人可换脸」。
4. **映射表是「寻址」不是「语义」**：`2_mappings` 17,423 条解决「逻辑路径 → 容器 → path_id」，但「角色 ↔ 立绘/背景/BGM」的语义映射要由 Phase 3 的 Python 统计算出来。
5. **原版原语已可对齐**：`sandbox_AVG` 注册 52 键、`prts-widgets/StoryPlayer` 与本地 DSL 同源，合并后得到 **26 条统一原语**，MVP 取 **15 条**。
6. **prts-widgets 可复用（MIT）**：`src/widgets/StoryPlayer/engine/**` 的 parser/路由/缓动/图层语义可并入 GPL-3.0，须保留 MIT 声明；其 `assets/**`、`clips.json`、`interludeTemplates.ts` 属官方素材派生，**禁止复制**。
7. **0.3.9 只能「语义重写」**：基线 20 个文件无任何许可证/版权头，且会写 `message.extra` / `chat_metadata` / `swipe_info`，与本项目零侵入铁律直接冲突。可移植的是**行为不变式**，不是代码。
8. **目标卡可只读适配**：`data.extensions.story_stage` 7 键给出 84 组异格互斥（83 组恰好单开）与 62 套开局配置；稳定键是 `comment`（`uid` 每次导入重发，绝不可持久化）。
9. **目标卡与开局脚本属于用户自己的项目**：卡内 **2 个酒馆助手脚本**与 **5 个正则脚本**（`extensions.regex_scripts`，字段 `scriptName`）由用户维护，分别负责世界书开关、开局配置与提示词清洗。播放器与它们**职责隔离**：只读消费世界书与消息、做状态防抖，不调用也不改写其行为，避免互踩。
10. **先用 DOM/CSS 就够**：15 条 MVP 原语在 60fps 预算内用 CSS transform/opacity + 少量 Canvas 可实现；PixiJS 只在第二阶段 `focusout`/`curtain.grad`/粒子立项后再评估。

---

## 2. 范围与非目标

**Phase 3 范围内**
- 纯逻辑层：解析、IR、编译、状态机、分页、连续性校验。
- 渲染内核：立绘/背景/文本/对话框/镜头/音频/转场的前 15 条原语。
- 数据管线：剧情统计 → `data/*.json`；图片 → WebP 精简包；坐标合并。
- 酒馆适配：只读消息、只读世界书快照、旁路客户端、IndexedDB 分层持久化（`extension_settings` 仅轻量配置）。
- 目标卡只读适配：异格识别、开局映射、场景上下文推断。
- 在线按需：缓存优先 + 版本检查 + 按需取索引/单资源 + 分级回退。

**明确不做（Phase 3）**
- 不做 MVU 变量框架集成；不写角色卡/世界书；不改 swipe/消息；不劫持生成链路。
- 不批量镜像官方素材；不把官方素材提交进仓库。
- 不做完整 45 原语（`effect`/`bgeffect`/`video` 等留到 Phase 4）。
- 不做编辑器/可视化调试台（仅保留回放 harness）。

---

## 3. 决策记录（ADR）

### ADR-001 新增 `src/app/` 组合根
`src/core` 纯逻辑、`src/adapters` 只读适配、`src/ui` 渲染，三者之间需要「装配 + 生命周期 + 状态机编排」，放任何一层都会污染其职责。
**决定**：新增 `src/app/`（会话装配、播放器状态机、生命周期）；禁止在其中写可测纯逻辑，禁止直接读写宿主状态（必须走 adapters）。同步更新 `AGENTS.md` 目录表。

### ADR-002 在线优先 + 可选本地覆盖层（D3/D5 拍板）
**决定**：默认零配置模式的解析顺序为 `浏览器缓存（HTTP 缓存 / Cache Storage） → PRTS 在线按需 → 分级占位`。随插件只分发代码与必要索引，**绝不要求用户先下载 0.79 GiB 离线包**；只拉当前帧需要的单资源，不批量镜像。
本地 WebP 精简包与自定义镜像源是**可选覆盖层**：仅当用户主动配置本地路径或镜像 URL 时，顺序变为 `用户本地/镜像 → 浏览器缓存 → PRTS 在线 → 分级占位`。
在线默认开启，限速 ≤2 req/s、并发 ≤4，并提供一键纯离线开关；关闭后只走本地/缓存/占位。

### ADR-003 MVP 用 DOM/CSS 渲染内核
**决定**：15 条 MVP 原语用「绝对定位容器 + CSS transform/opacity + 单一 Canvas 覆盖层（震屏/闪白）」实现；引入 PixiJS 的门槛是：同屏 sprite > 24 或需要逐帧 shader 效果。届时作为 `RendererBackend` 第二实现接入，不改变 IR。

### ADR-004 零写入 + 分层存储（D2 拍板）
**决定**：Phase 3 对酒馆宿主状态 **100% 只读**。禁止写 `message.extra`、`chat_metadata`、`swipe_info`、角色卡 `extensions`、世界书 `enabled`/`constant`、消息数组。
存储分两层：
1. `extension_settings['ark-story-player']` **只存轻量配置**（开关、自定义资源根、连接的非敏感参数），目标 < 8 KB，防止撑爆酒馆全局 `settings.json`。
2. 所有按聊天/楼层沉淀的数据——演出标注缓存、未确认草稿、人工舞台修正——统一存入**浏览器独立 IndexedDB**，键为 `chatIdentity + storyHash`（`chatIdentity` 由角色/聊天 id 派生，不含正文），支持按聊天清理、全量导出/导入 JSON、一键清除。
IndexedDB 不可用（隐私模式/配额不足）时降级为内存态并提示，**不得**回退到 `extension_settings` 兜底。

**修订 R1（Checkpoint 3 增补：双层持久化，免服务端插件）**
- **热缓存层**：IndexedDB + `navigator.storage.persist()`，毫秒级读取、离线兜底。
- **硬盘真源层 `TavernFileBackend`**：按聊天独立文件落盘，统一前缀 `ark_stage_`；采用 Copy-on-Write：上传新文件 → 校验字节/schema/hash → 更新 `extension_settings['ark-story-player'].filePointers[chatHash]` 指针 → 删除旧文件。文件名必须版本化：`ark_stage_<chatHash>_<seq>_<ts>.json`（同名上传是**覆盖**，服务端不重命名）。
- **接口事实（实测）**：酒馆助手 `uploadTavernFile/getTavernFile/deleteTavernFile` 仅 **JS-Slash-Runner ≥ 4.12.0** 提供；其 `deleteTavernFile` 使用 `users/files/` 前缀，与 SillyTavern 真实目录 `user/files` 不一致（疑似上游 bug）；本地 4.11.3 **无该组 API**。因此实现必须 feature-detect，不可用时直调原生：`POST /api/files/upload`（JSON `{name,data}`，`data` 为纯 base64）、`POST /api/files/delete`（`{path:'/user/files/<name>'}`）、`GET /user/files/<name>`；均需会话与 `X-CSRF-Token`。扩展名黑名单不含 `.json`/`.txt`。
- **一致性**：IDB 为主读缓存，文件为跨端真源；启动/切聊天先读 IDB，缺失或 `storyHash` 不匹配才按指针回读并校验，校验失败只丢弃指针、**不删文件**。
- **指针表体积**：`chatHash → 文件名` 单条约 60–80 字节；设置项总量仍须 < 8 KB，超出时只保留最近 N 个指针，旧指针按需重建。

### ADR-005 0.3.9 按行为规格重写
**决定**：不复用其代码；以 5 条不变式作为验收 oracle（见 §7.2），用 TDD 重建。若之后取得作者书面授权，可在 `THIRD-PARTY-NOTICES.md` 升级为「可复制 + 出处」。

### ADR-006 分级回退是硬要求
**决定**：任何资源/解析失败都不得抛到 UI 层。统一回退矩阵（§6.6）：`full → partial → static → none`，且每级都有可测断言。

### ADR-007 `data/` 为派生数据、无正文
**决定**：`data/*.json` 只含 id、路径、统计值与坐标，**不含任何剧情文本**；Schema 带 `schemaVersion` 与 `sourceVersion`，可重建、可对比。

---

## 4. 总体架构

```
                    ┌───────────────────────────── 酒馆 (SillyTavern) ─────────────────────────────┐
                    │  聊天消息(只读)   世界书快照(只读)   生成事件(只监听不改)   settings(轻量)+IDB │
                    └───────────────┬──────────────────┬──────────────────────┬───────────────────┘
                                    │                  │                      │
┌───────────────────────────────────▼──────────────────▼──────────────────────▼───────────────────┐
│ src/adapters/  （只读适配 + 轻量配置 / IndexedDB 写入）                                           │
│  st/chat-messages.ts   st/worldbook-snapshot.ts   st/events.ts   st/settings.ts   sidecar-client.ts │
│  assets/local-pack.ts  assets/prts-online.ts      assets/cache.ts                                   │
└───────────────────────────────────┬──────────────────────────────────────────────────────────────┘
                                    │ 纯数据（无 DOM/ST 依赖）
┌───────────────────────────────────▼──────────────────────────────────────────────────────────────┐
│ src/core/  （100% 纯逻辑，Node 可测）                                                              │
│  story/parse-story.ts（原版 DSL）”  ir/schema.ts（演出 IR + zod）  compile/from-dsl.ts              │
│  compile/from-annotations.ts   stage/stage-at.ts   stage/background-policy.ts   stage/select-candidates │
│  continuity/lineage.ts   text/paginate.ts   annotation/slice-annotation.ts   pack/validate-pack.ts   │
│  catalog/node-identity.ts   player/avatar.ts   persist/record.ts                                    │
└───────────────────────────────────┬──────────────────────────────────────────────────────────────┘
                                    │ IR（不可变、版本化）
┌───────────────────────────────────▼──────────────────────────────────────────────────────────────┐
│ src/app/  （组合根：会话装配 / 状态机 / 生命周期）                                                 │
│  session.ts   annotation-runner.ts   replay-session.ts（本地回放）                                 │
└───────────────────────────────────┬──────────────────────────────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼──────────────────────────────────────────────────────────────┐
│ src/ui/  （原生 DOM/CSS 渲染内核）                                                                 │
│  stage-renderer.ts   sprites.ts   camera.ts   transitions.ts   audio.ts   dialogue-pager.ts         │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

关键数据流（Live 模式）：
```
聊天消息正文 ──► core/parse-story(旁路区块) ──► 正文流
旁路 JSONL  ──► core/annotation(白名单/顺序) ──► compile/from-annotations ──► IR ──► app/session ──► ui
                                                                                  ▲
data/*.json 索引 ──► adapters/assets(缓存 → PRTS 在线 → 占位；本地包为可选覆盖层) ─┘
```

**持久化后端**：`TavernFileBackend` 直连酒馆原生 `/api/files`，作为跨端硬盘真源（COW 写入，详见 ADR-004 R1）；IndexedDB 只做本机热缓存。二者关系见 §7.2 的「持久化双后端」。

关键数据流（Replay 模式，仅本地）：
```
reference/game_assets/1_stories/xx.txt ──► core/story/parse-story ──► compile/from-dsl ──► IR ──► ui
```

---

## 5. 双数据源与版本增量

### 5.1 本地资源包（可选覆盖层，D3 拍板）
- 定位：**不是安装前置**。默认零配置下不要求本地包；用户主动配置路径/镜像后才启用。
- 形态：WebP 精简包（按类别分卷）+ 索引 JSON（`data/` 派生）。
- 质量档：立绘 q90、背景/CG q80（实测 6.63 GiB → 0.79 GiB；q90 约 1.11 GiB）。
- 音频：`5_audio` 为 PCM WAV（1,325 文件 / 724 MiB），浏览器可直接播放，离线阶段不转码；仅在打包体积超标时转 Opus（预估 55–60 MiB）。
- 缺失资源一律走 §6.6 回退，不阻塞渲染。

### 5.2 PRTS 在线（默认主路径 + 版本追踪）
默认路径下，立绘/背景/BGM 在渲染到该帧时才按需请求并写入缓存；索引只用于 id 解析与版本判断。
三个域分工（详见 RESEARCH §5）：
| 域 | 用途 | 备注 |
| --- | --- | --- |
| `torappu.prts.wiki` | gamedata / assets / api | 版本与资源清单主入口 |
| `media.prts.wiki` | 图片 MD5 直链 | 路径可算，无需索引 |
| `static.prts.wiki` | widget 产物/字体 | 有 Referer 防盗链，需同源或代理 |

最小索引（约 3.6 MB，压缩后 < 0.6 MB）：`version`(45KB) + `character.json`(1.71MB) + `background.json`(31KB) + `story_variables.json`(173KB) + 四类 explore 分页(~1.6MB)。

### 5.3 版本模型
```jsonc
// data/source-version.json
{
  "schemaVersion": 1,
  "indexBuiltAt": "2026-11-23T00:00:00Z",
  "prts": { "latestId": 368, "clientVersion": "2.7.91", "resVersion": "26-11-13-06-37-23-89286612" },
  "local": { "baselineResVersion": "26-09-13-...", "assetsDigest": "sha256:..." },
  "counts": { "characters": 1680, "backgrounds": 993, "audio": 299, "stories": 5614 }
}
```

### 5.4 增量流程（在线追踪）
```text
1) GET /api/v1/version            → 取最新 id / resVersion
2) 若 resVersion == 本地记录 → 结束（零下载）
3) GET /api/v1/manifest/{id}/search?q=  → 对比资源树，得到新增/变更 id 集合
4) 仅对新增 id 拉 4 类分页（updatedAt 变化）
5) 用 usages 反查新剧本 → 更新 stories 索引
6) 条件请求（仅 character.json / story_variables.json 有 ETag）→ 304 则跳过
7) 静态图不做变更检测（无版本字段），只在本地缺图时按 MD5 路径按需取
8) 写回 data/*.json + 更新 source-version.json
```
失败处理：任一步失败保留旧索引并记录 `lastError`；在线整体不可用时静默退化为本地模式。

### 5.5 合规边界
- 在线只取「索引 JSON + 用户当前场景实际需要的单张图/单段音效」。
- 不批量镜像、不打包分发官方素材；`data/` 只存路径与统计，不存二进制与正文。
- 用户自备的本地包由用户自行放置，仓库不分发。

### 5.6 在线加载实证（编译产物反推，CORS 边界）
对 `<本机外部仓库>/dist/sandbox_AVG`（用户已在 `file://` 下实测可拉线上立绘/BGM 并运行效果器）做只读分析，结论：
- **加载方式**：全部为元素直连 —— `new Image()` + `ctx.drawImage`（立绘/背景）、`new Audio()`（BGM/音效）、`<video>`（视频）。产物中 **0 处 `fetch(` / `XMLHttpRequest` / `AudioContext` / `decodeAudioData`**。
- **CORS 属性**：图片与音频均**未设置** `crossOrigin` / `referrerPolicy`。canvas 只做 `drawImage` 合成，从不 `getImageData` / `toDataURL` —— 跨域会污染画布，但「只显示不读像素」不受影响。
- **BGM 循环**：原生 `el.loop = true`；带前奏时先播 intro，`onended` 后**换 `src`** 再 `loop`，存在可感知缝隙；无 `loopStart/loopEnd`。
- **失败行为**：图片 `onerror` 多被静默吞掉（画布留白/保留上一张），无占位、无重试；预加载失败仅 warn。
- **实测边界（如实标注）**：本轮终端与抓取工具均不暴露响应头，**ACAO / ETag / Referer 防盗链差异未实测**；仅确认三域可达（`torappu` 200、`media` 403 目录索引、`static` 403 目录根）。
- **工程结论**：
  1. 不假设 CORS 可用 → 默认 `<img>` / `<audio>` / CSS background 元素直连，**永不因 CORS 失败而整图挂掉**。
  2. 需要像素级合成或样本级无缝循环时，**按资源**做一次 CORS 探测（`fetch(url, { mode: 'cors' })` 或 `crossorigin="anonymous"` 试载）；**禁止全局加 `crossorigin`**（CDN 无 ACAO 会让整批图片加载失败，是最常见翻车点）。
  3. 探测结果按 URL 缓存为 `capability: 'ok' | 'blocked' | 'unknown'`，只升级不降级已显示资源。

---

## 6. 双模演出引擎

### 6.1 三层结构
| 层 | 职责 | 约束 |
| --- | --- | --- |
| IR（`src/core/ir`） | 与来源无关的演出指令序列，纯数据、可序列化、版本化 | 无 DOM、无宿主依赖；zod 校验 |
| 编译器（`src/core/compile`） | `原版 DSL → IR`、`AI 正文 + JSONL → IR` | 确定性、纯函数、可快照测试 |
| 渲染内核（`src/ui`） | IR → 视觉/音频 | 幂等、可中断、可回退；不解析文本语义 |

### 6.2 IR Schema 草案
```ts
export type StageOp =
  | { op: 'stage.background'; id: string; fadeMs?: number }
  | { op: 'actor.enter'; slot: 0 | 1 | 2 | 3; portraitId: string; expr?: string; x?: number; y?: number; scale?: number }
  | { op: 'actor.pose'; slot: number; portraitId?: string; expr?: string }
  | { op: 'actor.exit'; slot: number; fadeMs?: number }
  | { op: 'actor.focus'; slots: number[]; dimOthers?: boolean }
  | { op: 'camera.shake'; amplitude: number; durationMs: number }
  | { op: 'camera.zoom'; scale: number; durationMs: number }
  | { op: 'screen.fade'; direction: 'in' | 'out'; color?: string; durationMs: number }
  | { op: 'screen.flash'; color: string; durationMs: number }
  | { op: 'text.say'; speaker: string; text: string; expr?: string }
  | { op: 'text.narrate'; text: string }
  | { op: 'ui.dialog'; variant: 'normal' | 'comm' | 'banner'; visible: boolean }
  | { op: 'audio.bgm'; key: string; fadeMs?: number }
  | { op: 'audio.stopBgm'; fadeMs?: number }
  | { op: 'audio.sfx'; key: string }
  | { op: 'ctrl.delay'; ms: number }
  | { op: 'ctrl.block'; until: 'click' | 'timer'; ms?: number };

export interface StageScript {
  readonly irVersion: 1;
  readonly source: 'dsl' | 'annotations';
  readonly ops: readonly StageOp[];
}
```
规则：IR 只描述「要发生什么」，不含资源绝对路径与 URL；资源解析在渲染层由 `AssetResolver` 完成。

**舞台与寻址边界**
- **站位**：按方舟真实站位，`position/charPos/x/y/scale` 映射到 **1280×720** 舞台（单人居中 `x=640`；双人 `400/880`；三人 `320/640/960`），立绘**底边锚定**同一基线；焦点压暗用 `brightness`。四等分槽位**不是布局约束**，仅作为无坐标输入时的兜底落位。
- **寻址**：IR 只带逻辑 ID（角色包 / 背景 / BGM / 表情键）；`AssetResolver` 负责逻辑 ID → 本地文件路径或在线 URL；解析失败按 §6.6 四级回退（`full → partial → static → none`）。

### 6.3 编译管线 A：原版 DSL → IR（保真验证）
- 输入：`1_stories/*.txt`（方括号 DSL，`[Cmd(arg=value)]` + 同行对白）。
- 步骤：词法切分 → 指令名大小写折叠 → 官方笔误修正（`blok`→`block`、`nameage`→`name`）→ 语义映射到 26 条原语 → IR。
- 用途：**golden 测试**（本地-only）。枚举 3,344 个含指令剧本，取「无分支/无跳转」子集做快照回归。
- 覆盖度量：对每个剧本输出「已映射指令 / 未映射指令 / 近似映射」三计数，未映射率作为发布门槛（MVP 目标 ≤ 5%）。

### 6.4 编译管线 B：AI 正文 + 旁路 JSONL → IR（实际播放）
- 输入：聊天消息文本（只读）+ 旁路模型输出的 JSONL 标注（已有 `core/annotation` 白名单与顺序校验）。
- 步骤：`parseAnnotationLines` → 语义合并（`stage.set/patch/clear`）→ 与正文分段对齐 → 生成 IR。
- 不变式：
  1. 任意非法行只拒绝该行，**不中断整楼**（已有测试）。
  2. IR 生成必须幂等：同一输入重复编译得到逐字节相同的 IR。
  3. 缺字段一律走默认值，不抛错。
- 与 A 的共享点：同一 `StageOp` 集合、同一渲染内核、同一资源解析器。

### 6.5 渲染内核 MVP（15 原语）

> **三个数字，别混用**：
> - **DSL 原语 26 条**（官方 AVG 合并后的全集，见 RESEARCH §7.2）；
> - **MVP 先做 15 条**（DSL 侧优先覆盖，见下表「MVP」列）；
> - **IR `StageOp` 17 条**（实现侧完整支持，M3 实测 **17/17**；其中 `text.say/text.narrate` 与 `ui.dialog` 等拆分更细）。

| 原语族 | DSL MVP | IR `StageOp` | M3 状态 |
| --- | --- | --- | --- |
| header | ✅ | —（由 `ui.dialog`/外部容器承载） | 由渲染器容器实现 |
| text / dialog | ✅ | `text.say`、`text.narrate`、`ui.dialog` | ✅ |
| background | ✅ | `stage.background` | ✅ |
| character / action | ✅ | `actor.enter`、`actor.pose`、`actor.exit`、`actor.focus` | ✅ |
| delay / blocker | ✅ | `ctrl.delay`、`ctrl.block` | ✅ |
| camera | ✅ | `camera.shake`、`camera.zoom` | ✅ |
| screen（黑场/闪白） | ✅（approx） | `screen.fade`、`screen.flash`（含 `color`+`durationMs`） | ✅ |
| audio | ✅ | `audio.bgm`、`audio.stopBgm`、`audio.sfx` | ✅ |
| image / CG | ✅（MVP 映射为未映射） | —（Phase 4 增 `image` op） | 预留 |
| decision / predicate | ✅ | —（流程控制，Phase 4） | 预留 |
| label / warp / skip* | ✅ | —（流程控制，Phase 4） | 预留 |

扩展位（Phase 4）：`curtain` / `cameraEffect` / `focusOut` / `subtitle` / `sticker` / `multiline` / `theater` / `video` / `cgItem` / `cutin`。

实现要点：
- 立绘容器固定 1024×1024 逻辑坐标，`transform: translate3d/scale` 合成到独立层。
- 落位按真实站位映射（见 §6.2）：`position/charPos/x/y/scale` → 1280×720，底边锚定；四等分槽位只作无坐标兜底，避免位移跳动。
- 震屏作用于容器父层，单 Canvas 覆盖层叠加闪白/滤镜，避免全树重排。
- 转场用双层 crossfade，禁止 `display:none` 抖动。

### 6.6 分级回退矩阵
| 失败点 | L1 full | L2 partial | L3 static | L4 none |
| --- | --- | --- | --- | --- |
| 立绘缺失 | 精细差分 | 整身默认 | 剪影/灰底+角色名 | 隐藏该槽位 |
| 表情缺失（68.1% 立绘无表情表） | 表情贴片 | 整身原图 | 剪影 | 槽位留空 |
| 背景缺失 | 精确背景 | 同场景近似 | 通用背景 | 纯色底 |
| BGM 缺失 | 在线兜底 | 本地近似 | 静音（保留音量状态） | 静音 |
| 标注行非法 | — | 跳过该行，保留上一状态 | 整段静态文本 | 原文显示 |
| 世界书读取失败 | 缓存快照 | 关键词推断 | 通用场景 | 不渲染舞台 |
| 图片 CORS 受限（canvas 被污染） | `<img>`/background 显示 | canvas 仅 `drawImage`，禁读像素 | CSS `filter` 压暗 | 纯占位 |
| 音频 CORS 受限（无法 `decodeAudioData`） | 原生 `<audio>` | 双元素尾部交叉切换缩短缝隙 | 无前奏时 `loop` | 静音 |

**CORS 能力分流（§5.6）**
- **CORS 允许**：`<img crossorigin="anonymous">` 或 `fetch → createImageBitmap` → 可读像素，支持局部换脸贴片合成、缩略图与滤镜；音频 `fetch → decodeAudioData` → `AudioBufferSourceNode.loop + loopStart/loopEnd` 实现样本级无缝，`GainNode` 淡入淡出。
- **CORS 受限（编译产物实际路线）**：`<img>` 整图 + CSS `filter` 压暗 + canvas 仅 `drawImage`（**禁止 `getImageData`/`toDataURL`**）；音频用原生 `<audio loop>`，有前奏时预载 loop 文件并在尾部约 0.2s 交叉切换，接受残余缝隙。
- **探测与回退顺序**：元素直连先行 → 异步探测 CORS → 成功后才升级到 canvas 合成 / Web Audio；任何一步失败都**不重载已显示资源**，只影响后续能力。

### 6.7 性能预算（60fps）
- 同屏立绘 ≤ 4，贴图单边 ≤ 2048，纹理内存 ≤ 128MB。
- 每帧只改 `transform`/`opacity`；禁止在动画循环里读布局。
- 音频并发 ≤ 3（BGM 1 + SFX 2），失败仅 warning。

### 6.8 两档渐进式旁路导演（Two-Gear Sidecar Director）

**目标**：绝大多数楼层不花额外 token，只在「本楼可能引用设定」时才进入工具循环；纯前端、无 Agent 框架。

**状态机（硬上限 `MAX_TOOL_TURNS = 2`）**
```
idle ──cue──▶ planning ──有 tool_calls──▶ tool_calls(并发≤5) ──▶ observe ──▶ (turn<2 ? planning : final)
                 │ 无 tool_calls                                                        ▲
                 └──────────────────────────────▶ final ◀───────────────────────────────┘
final：extractJsonObject → 白名单裁剪 → 空则 skip（不注入、纯文本降级）
```
- 每轮单次 LLM 调用；第 2 轮**不传 tools**，并追加 `repairHint` 强制 JSON。
- 超时：单轮 20s、总 45s（`AbortSignal.timeout`）；超时直接 `final(skip, reason='timeout')`，不重试。

**Gear 切换判据（确定性，零 token）**
| 进 Gear 1 的条件（任一） | 说明 |
| --- | --- |
| 本楼文本命中引用类表达（原话/台词/原文/说过…） | 正则，可配置 |
| 别名表/设定术语出现在本楼正文 | 内存 `indexOf`，O(别名数) |
| 上一层标注存在 unresolved 引用 | 来自 annotation 状态 |
| 用户显式请求（UI 开关/按钮） | — |

以上都不满足 → **Gear 0**：直接出静态旁路，零额外调用；Gear 0 一旦判定不检索，不回补升级。

**5 个内存检索工具（`src/core/director/tools.ts`）**
| 工具 | 入参 | 返回 | 硬约束 |
| --- | --- | --- | --- |
| `search_characters(query)` | 别名/代号 | Top 5：`{id, name, form, emotions[]}` | 别名展开 + 去重 |
| `search_backgrounds(region?, setting?, keywords?)` | 地域/室内外/关键词 | Top 10 | 过滤纯黑；确定性排序 |
| `search_bgm(mood, region?, intensity?)` | 氛围/地域/强度 | Top 6 | 未命中返回空 |
| `search_cg(keywords, characters?)` | 关键词/角色 | Top 5 | — |
| `query_context(scope, query)` | `history|memory|all` | 只读快照片段（**不含正文**） | 硬上限字符数 |

并发：`Promise.allSettled(calls.slice(0,5))`，每工具 `withTimeout(1500ms)`；单个失败以 `{"error":"..."}` 回填，不重试；全部失败直接 `final(skip)`。

**白名单与自修复**
- 唯一出口 `assemble()`：`parse → 白名单 ∩ allowedAssets/检索结果 → 长度裁剪`；模型编造的 `bg_id/portraitId/bgm_key` 静默丢弃并记 warning。
- `repairHint` 仅在「JSON 解析失败」或「有效引用为 0 且存在工具结果」时触发，**最多 1 次**；再失败即 `final(skip)`。
- 与 M2 编译层的关系：工具只产出「候选 id 集合」，真正的 IR 由 `compile/from-annotations` 生成；导演层不得直接改 IR。

---

## 7. 最小工作量复用策略

### 7.1 可直接转换的既有资产
| 来源 | 内容 | Phase 3 用法 | 省掉的工 |
| --- | --- | --- | --- |
| `2_mappings/audio_container_index` 9,311 条 | 逻辑路径 → 容器 → path_id | Python 直接转 `data/audio.json` 的 `container` 字段 | 自建音频寻址 |
| `2_mappings/avg_container_index` 5,142 条 | avg 资源寻址 | 同上（视觉资源） | 自建图片寻址 |
| `2_mappings/story_variables` 2,820 条 | `d_*`/`m_*`/`avatar_*` 变量 | 目标卡/剧本参数解析的别名表 | 手工整理 |
| `2_mappings/anon_bundles_map` 150 条 | 匿名包映射 | 缺失兜底 | 人工排查 |
| `3_ui_and_specs/char_sprite_hubs.json` | 1,814 包 / 2,088 组 / 14,107 sprite；1,067 组有效 face 框 | 换脸坐标直接入库（无需标定） | 坐标标定（最大节省） |
| `3_ui_and_specs` 其余 7 张规格表 | 379/402 组 UI 参数 | 对话框/幕布/特效参数 | 参数试错 |
| `0_demo_player/demo/avg-player.js` 377 行 | Hermite 求值、指令解析、双段 BGM、实测常量 | 作为**行为参照**重写缓动与 BGM 切换 | 参数逆向 |
| `1_stories` 5,614 剧本 | 指令语料 | 生成 IR golden 用例 + 统计映射 | 语料采集 |
| `-alpha` 独立通道 1,049 包 | 透明遮罩 | 仅在 Python 生成**可选 WebP 包**时离线合成为 RGBA；在线直连主干不依赖它 | 抠图 |

### 7.2 0.3.9 模块落位（行为保真）
| 基线 | 目标 | 策略 | 单测 |
| --- | --- | --- | --- |
| `core.mjs` parseStory | `src/core/story/parse-story.ts` | 重构 | 10 |
| `core.mjs` stageAt/revision | `src/core/stage/stage-at.ts`、`story/story-revision.ts` | 保真 | 4 |
| `core.mjs` pack 校验 | `src/core/pack/validate-pack.ts` | 重写（zod strict） | 5 |
| `continuity.mjs` | `src/core/continuity/lineage.ts` | 保真 | 8 |
| `pagination.mjs` | `src/core/text/paginate.ts` | 保真 | 6 |
| `background-policy.mjs` | `src/core/stage/background-policy.ts` | 保真 | 5 |
| `staging.mjs` | `src/core/stage/{select-candidates,validate-stage,expand-rows}.ts` | 重构 | 7 |
| `npc.mjs` | `src/core/stage/npc.ts` + `data/npc-catalog.json` | 重构 | 7 |
| `chapter-library.mjs` | `src/core/pack/merge-chapter.ts` | 重构 | 8 |
| `persistence.mjs` | `src/core/persist/{record,draft}.ts` + `adapters/st/chat-save-verifier.ts` | 重构 | 6+3 |
| `annotation-runner.mjs` | `src/app/annotation-runner.ts` | 保真 | 6 |
| `catalog.mjs` | `src/core/catalog/node-identity.ts` + `adapters/st/chat-nodes.ts` | 重构 | 6 |
| `player-avatar.mjs` | `src/core/player/avatar.ts` + `adapters/st/persona.ts` | 重构 | 7 |
| `annotation-client.mjs` | `src/core/net/connection.ts` + `adapters/st/chat-completions.ts` | 重构 | 8 |
| `app.mjs` | `src/app/{mount,session}.ts` + `src/ui/{stage,dialogue-pager,panels}.ts` | 重写 | 12 |
| `style.css` | `src/ui/style.css`（命名空间 + token） | 重写 | 2 |

**持久化双后端（ADR-004 R1）**
- **热缓存层**：IndexedDB + `navigator.storage.persist()`，毫秒级读取、离线兜底。
- **硬盘真源层 `TavernFileBackend`**：直连酒馆原生 `/api/files`，按聊天一键落盘，跨端可读。
- **写入走 COW**：上传新文件 → 校验字节/schema/hash → 更新 `extension_settings['ark-story-player'].filePointers[chatHash]` 指针 → 删除旧文件；文件名版本化 `ark_stage_<chatHash>_<seq>_<ts>.json`。
- **指针体积**：`chatHash → filename` 单条约 60–80 字节，设置项总量 **< 8 KB**，超出只保留最近 N 个指针。
- **一致性**：启动/切聊天先读 IDB；缺失或 `storyHash` 不匹配才按指针回读文件并校验；校验失败只丢指针、**不删文件**。

**5 条不可让步的不变式**
1. `spans` 拼回必须逐字符等于原文（跨所有轨道）。
2. 双哈希血统锁：`hash/lineageHash/storyHash/storyLineageHash` 任一前序消息变更 → 后代全部失效，保守重算。
3. 写后回读：任何持久化写入必须服务端回读逐字段比对，失败回滚内存并抛 `UnconfirmedSaveError`。
4. 标注作业单飞：同一时刻仅一个 pending，第二请求返回 busy；超时/取消不污染旧结果。
5. 显示层分页只产出偏移，不切原文；行序/片段失配即整条回退原文。

> ADR-004 说明：不变式 3 的「写入」在 Phase 3 只作用于 IndexedDB（标注缓存 / 草稿 / 舞台修正，键为 `chatIdentity + storyHash`）与 `extension_settings` 的轻量配置；不触碰消息、`message.extra`、`chat_metadata` 或世界书。

### 7.3 prts-widgets（MIT）复用边界
| 类别 | 判定 |
| --- | --- |
| `engine/**` 的 parser、资源路由、`commandParams`、`TweenRunner`/`Sequence`/缓动、`LayerGraph`、日志语义 | **可复用**（保留 MIT 声明 + 逐文件来源表） |
| `assets/ui/*.png`、`assets/interlude/*`、`clips.json`、`interludeTemplates.ts` 的数值 | **禁止复制**（官方素材派生） |
| `story` 数据与硬编码台本 | **禁止复制** |

引入时的 4 个动作：`THIRD-PARTY-NOTICES.md` 登记、分发物附 MIT 全文、逐文件来源表、保留版权头。

### 7.4 明确不做的（省工）
- 不做 AB/Texture 解包器（素材已明文）。
- 不做 MonoBehaviour 结构逆向（379/402 参数已给）。
- 不做 MVU 变量框架。
- 不做 45 原语全集（先 15）。
- 不做在线批量镜像。

### 7.5 生态适配（只读，源仓库不入库）

| 生态 | 许可实测 | 我们怎么用 | 边界 |
| --- | --- | --- | --- |
| `AlbusKen/shujuku` | **无 LICENSE、无 license 字段** → 默认保留所有权利 | 只借「数据位置与字段名」等事实，**零代码复用**；运行时只读探测，未安装返回 `null` | 绝不写入其表；绝不把纪要/关系文本写入 `data/`、日志或仓库 |
| `lena13144/lorecodex` | **MIT**（LICENSE + package.json 一致） | 只移植**结构**（双段检索、末轮剥夺 tools、白名单裁剪、`extractJsonObject` 容错），代码按本项目 strict 风格重写；如逐字移植须加 MIT 头注与 `THIRD-PARTY-NOTICES.md` 登记 | 不复用其 jQuery 设置面板、`setExtensionPrompt` 注入与 `generate_interceptor`（违反零侵入）；不抄其文案 |
| `prts-widgets` | MIT | 见 §7.3 | 素材禁止复制 |

**shujuku 只读契约要点**：数据在其 `message` 顶层属性（并非 `message.extra`），可通过 `getContext().chat` 只读；权威状态需 V2 checkpoint + 逐楼 log 回放，失败降级 `partial/null`；按表头/DDL 名匹配，禁止按列下标；聊天可达 90 MB，必须限楼层数 + 超时 + 内存缓存。

### 7.6 M4 三层打标与补丁隔离（Clean-room）

**铁律**：严禁抓取或复用任何第三方个人图床的打标数据；全部来源限于本地 `reference/game_assets` 与自建 VLM 批标。

1. **第 1 层：零成本剧情统计**（`scripts/python/story_stats.py`）
   - 从 5,614 个剧本统计：角色高频默认图、异格归属、差分台词的情绪先验、背景/BGM 与章节/关键词共现。
   - 输出仅统计值（计数、频率、Top-K），**不含正文**。
2. **第 2 层：VLM 高分辨率粗筛旁路（不产出情绪结论）**
   - **已停用**：`256px` 全身拼图 + VLM 8 情绪试标（试标 80 格平均置信度 **0.457**，45/80 低于 0.5）在方舟表情差分素材上不成立；相关产物仅保留为管线测试数据，**不进入正式索引**。
   - 表情映射主干改为「官方 `expression` 标识 + 剧本文本先验」两条确定性路径，可脚本统计复现。
   - VLM 仅作**高分辨率**粗筛旁路（外观 / 遮挡 / 非人脸判定），用于挑样本与剔除坏图，**不产出情绪标签**。
   - 需要批标时仍走**高分辨率**单包请求与断点续传；拼图、清单与结果只写 `reference/tagging_work/`（可重建、可删、不入库）。
   - **`-alpha` 蒙版**：本地 1,049 个 `-alpha` 独立通道仅在 Python 生成**可选 WebP 包**时离线合成为 RGBA；**在线直连主干不依赖它**。
3. **第 3 层：补丁隔离 + 本地校对**（`data/overrides/*.json` + `scripts/calibrator/`）
   - 合并顺序恒为 `自动生成基准 + overrides 覆盖`；重跑脚本**绝不覆盖**人工成果。
   - 情绪落点：AI 初标按 `batch_manifest.json` 的 `index → sprite` 映射写入 `characters.json` 的 `emotionTags`，人工 overrides 在同一 `packId + sprite` 上逐键覆盖并标 `source: 'human'`。
   - 校对页仅本地开发用（`scripts/calibrator/serve.mjs`，Node 内置 `http` 静态服务，非 Vite），**绝不打进 `dist/`**；按剧情出场热度倒序，支持键盘快捷键。
   - `overrides` 只存情绪与置信度（带 `source: 'human'` 与时间戳，便于审计），不存 AI 外观描述。

---

## 8. 数据契约

### 8.1 `data/` 文件
| 文件 | 内容 | 关键字段 |
| --- | --- | --- |
| `characters.json` | 角色 → 立绘包/差分/表情表 | `id, aliases?, packs[{packId, items[]}], faces{b?, e?}?, emotionTags{sprite: {emotion, confidence?, source?}}?, source?` |
| `backgrounds.json` | 背景 → 文件/尺寸 | `id, path, width?, height?, source?` |
| `audio.json` | BGM/SFX → 容器与循环点 | `key, container?, pathId?, intro?, loop?, durationMs?` |
| `stories.json` | 剧本 → 章节/活动/角色出场统计 | `id, title?, chapter?, actors[], backgrounds[], bgms[], unmappedOps?` |
| `source-version.json` | 版本与计数（见 §5.3） | — |

约束：`schemaVersion` 必填；所有 `text` 字段禁止出现；单文件 ≤ 5 MB；生成脚本可重跑且幂等（输出稳定排序）。
可选性以 `src/core/data/schema.ts` 为准：只有标 `?` 的字段可省略；`id`/`key`/`path`、`packs[{packId, items[]}]` 与各数组字段必填。

### 8.2 IR 版本
`irVersion: 1`。新增字段必须可选；删除/改语义必须升版本并在 `src/core/ir/migrations.ts` 提供迁移。

### 8.3 旁路 JSONL 协议 v1
```jsonc
{"v":1,"slice":12,"op":"stage.set","target":"bg","payload":{"id":"<bg-id>"}}
{"v":1,"slice":12,"op":"actor.enter","target":"slot0","payload":{"portraitId":"<id>","expr":"<n>"}}
{"v":1,"slice":13,"op":"text.say","target":"speaker","payload":{"speaker":"<name>","expr":"<n>"}}
```
规则：`v` **可选**（缺省视为 1；`v:2` 拒绝）；`slice` 严格递增；`op` 白名单；未知字段拒绝；单行 ≤ 4 KB（4096 个 UTF-16 单元）；任何非法行只丢弃该行。

---

## 9. 目标卡与自有开局脚本的职责隔离

**归属**：目标卡、约 **1,062 条世界书**与**开局界面脚本**都是**用户自己的项目**（用户自行维护的卡与脚本），不是第三方黑盒，也不在「必须规避」之列。

**定位**：**职责隔离**——播放器只读消费世界书与消息，做状态防抖；开局脚本继续负责开局/世界书开关/提示词清洗。双方各自工作，不互踩。

- **结构**：`data.extensions.story_stage`（`format: "ark-v1"`，7 键：`assetRoot`、`scenarios`、`portraits`、`portraitNamesByOpening`、`figures`、`faces`、`format`）。
- **异格识别**（只读）：读世界书快照 `entries[].extensions.group`（198 条 / 84 组）→ 恰好 1 个 `enabled` = HIGH；0 个 → 文本佐证 = MEDIUM；多开/无组 → LOW（UI 显示「形态未知」）。
- **稳定键**：`comment`（NFKC + trim）；`id` 仅卡内；`uid` 不可持久化。
- **开局映射**：`scenarios` 以 `swipe_id` 1..62 为键，350 条引用 100% 命中；swipe 0 视为启动菜单。
- **缺陷接受度**：`faces` 仅 192/602 立绘有表情表（缺失 68.1%）、`defaults` 11.6% 空值 → 一律走 §6.6。
- **写入边界（由用户脚本负责，播放器不主动调用）**：`updateWorldbookWith`、`deleteWorldbook`/`createWorldbook`/`replaceWorldbook`、`rebindCharWorldbooks`、`convertCharacterBook`、`setChatMessages`、`createChatMessages`、`generate`、改写 `chat_completion_prompt_ready`、写变量面板。播放器只读取这些动作产生的结果，不回写、不覆盖。
- **接口草案**（`src/adapters`）：`WorldbookSnapshotReader.read(name)`、`StageExtensionReader.read(character)`、`ScenarioResolver.resolve(swipeId)`、`FormResolver.resolve(snapshot)`（返回 `{formId, confidence}`）。

---

## 10. Phase 3 目标目录树

### 10.1 目录树

```
src/
├─ app/            # 组合根（ADR-001）：session / annotation-runner / replay-session / mount（宿主挂载壳）
├─ core/
│  ├─ story/       # parse-story（原版 DSL）
│  ├─ ir/          # schema + validate + migrations
│  ├─ compile/     # from-dsl / from-annotations
│  ├─ stage/       # stage-at / background-policy / select-candidates / npc
│  ├─ continuity/  # lineage（双哈希）
│  ├─ text/        # paginate
│  ├─ pack/        # validate-pack / merge-chapter
│  ├─ catalog/     # node-identity
│  ├─ player/      # avatar
│  ├─ persist/     # record / draft
│  ├─ net/         # connection（旁路客户端契约）
│  ├─ assets/      # 资源解析决策（缓存 → 在线 → 占位；本地包为可选覆盖层）
│  └─ annotation/  # 已有切片校验
├─ adapters/
│  ├─ st/          # chat-messages / worldbook-snapshot / events / settings / persona / chat-nodes
│  ├─ assets/      # local-pack / prts-online / cache
│  └─ card/        # png-card-reader（已有）
├─ ui/             # 正式 AVG 皮肤：stage-renderer / sprites / camera / transitions / audio / dialogue-pager
│  ├─ panels/      # Backlog / 人工舞台修正浮层 / 扩展设置抽屉
│  └─ mount.ts     # 当前挂载点；前端阶段迁至 src/app/mount.ts
├─ types/          # domain / st-host / vendor
└─ index.ts
scripts/python/    # build-index / convert-webp / story-stats / verify-index
scripts/playground/ # 本地开发薄壳（无正式皮肤实现）
```

> 注：当前 `src/ui/mount.ts` 将在前端阶段迁至 `src/app/mount.ts`（组合根职责，ADR-001）。

### 10.2 正式产品 UI 架构与 `playground` 边界

**正式 UI 全部在 `src/ui/` + `src/app/mount.ts` + `src/index.ts`**，构建进 `dist/index.js` 与 `dist/style.css`。`scripts/playground/` 只是本地开发薄壳，**严禁**持有私有 AVG 皮肤 / HUD / 对白栏实现；后续必须把演练台已复刻的皮肤回收到 `src/ui/`。

三层交付：
1. **AVG 演出皮肤层**（`src/ui/`）：酒馆与演练台共用同一套舞台、HUD、对白栏与转场。
2. **酒馆宿主挂载壳**（`src/app/mount.ts`）：独立命名空间根容器，一键展开/收起沉浸舞台，**零侵入不改聊天 DOM**。
3. **控制与配置面板层**（`src/ui/panels/`）：Backlog、人工舞台修正浮层、扩展设置抽屉。

边界：演练台只做「装配最小 IR → 渲染」的验证脚手架，不得演化为第二套产品实现；皮肤一旦在演练台验证通过，即回收进 `src/ui/` 并由 `pnpm playground` 复用同一模块。

---

## 11. Phase 3 里程碑（TDD）

> 每个里程碑的「完成」定义：必须交出一条**可验收竖切**（真实输入 → 真实输出 → 可点 / 可看），前端以**真实浏览器 + 真实素材实拍截图**为唯一验收线，**不得以单测数量替代画面**；同时五条门禁全绿（typecheck / test / check / guard / build）+ 对应文档更新。不写业务代码的里程碑也要有可执行断言。

**跨层欠账落位（来自 `docs/reviews/` 反思报告）**

| 欠账 | 落位 |
| --- | --- |
| 站位映射（`position/charPos/x/y/scale` → 1280×720，底边锚定） | M3 补齐渲染契约；M5a 真实舞台实拍验收 |
| RGB 与 `[alpha]` 配对 | M5a 立绘落位；M7 可选 WebP 包离线合成 RGBA |
| 地点词 → 背景 id | M6 场景上下文推断 |
| 官方 `expression` → 差分 id | M4 已产出表达式索引；M6 表情映射接入渲染 |
| 真实素材解析（真实剧本 / 1,814 包） | M5a 实拍验收；M5 宿主资源适配 |
| AI 标签真正影响渲染 | M5a（索引 → 渲染链路）；M6 |
| 酒馆装配从未开始 | M5 |

### M0 契约与骨架（1–2 天）
- ADR-001 落地：建 `src/app/`、更新 `AGENTS.md` 目录表。
- `src/core/ir/schema.ts` + zod 校验 + 快照测试（IR 序列化稳定）。
- `data/*.json` 的 TS 类型 + zod schema + 空样例。
- 新增夹具生成器（synthetic IR / synthetic story DSL）。
- 验收：≥ 8 个测试；`pnpm check` 绿。

### M1 纯逻辑层（3–4 天）
- `parse-story`（DSL 词法/折叠/笔误修正）、`stage-at`、`validate-pack`、`lineage`、`paginate`、`background-policy`。
- 验收：≥ 40 个测试；`spans` 逐字符还原 fuzz 100 例；双哈希失配用例 8 条。

### M2 编译层 + 导演纯逻辑（4–5 天）
- `compile/from-dsl`：45→26 原语映射 + `mapped/approx/unmapped` 统计与 `unmappedOps[]`（M8 用未映射率 ≤5% 做门禁）。
- `compile/from-annotations`：正文 + JSONL → IR；输出 `sliceToOpRange`；8 情绪本地查表（未命中静默降级）；`allowedAssets` 动态白名单拦幻觉；单行非法隔离；0 有效行产出 `repairHint`。
- `director/tools`：5 个纯内存检索工具 + zod 入参；`director/prompt`：Gear 0/Gear 1 提示词与工具定义生成（`MAX_TOOL_TURNS=2`）。
- 持久化契约扩展：`StageStorageBackend`（IDB + 文件双后端抽象）、账本 `memoryDelta?` 预留。
- 验收：≥ 45 个测试；两次编译序列化逐字节相同；`sliceToOpRange` 对齐；白名单拦截与 `repairHint` 各有用例。

### M3 渲染内核 MVP（6–7 天）
- 15 原语 + 四通道回退 + 音频双模式 + 震屏/缩放/淡入淡出/`screen.flash`（含 `color` 与 `durationMs`）+ CSS 氛围层（尊重 `prefers-reduced-motion`）。
- 立绘：按方舟真实站位（`position/charPos/x/y/scale` → 1280×720，底边锚定）+ 槽位记忆防瞬移 + 焦点压暗（`brightness`）；有坐标走可见 Canvas 合成（**禁 `getImageData`/`toDataURL`/`toBlob`**），无坐标走 `<img>` 整图。
- happy-dom 结构测试 + 手动 60fps 预算记录。
- 验收：≥ 30 个测试；四级回退每行至少 1 例；`src/ui` 不直接引用宿主全局；资源全部经 `AssetResolver` 注入。

### M4 离线数据管线（Python，5–6 天）
- 第 1 层：`story-stats`（角色高频图/异格/情绪先验/背景与 BGM 共现，口径固定）。
- 第 2 层：`build-index`（4 个 `data/` 文件）+ `verify_index`（schema/计数校验）+ `convert-webp`（q80/q90，**可选**：离线合成 `-alpha` 为 RGBA）；表情主干为「官方 `expression` + 剧本文本先验」。
- 第 3 层：`data/overrides/*.json` 补丁隔离（自动基准 + overrides 覆盖）+ `scripts/calibrator/` 本地校对页（不打进 `dist/`）。
- 验收：pytest 72 passed；输出幂等（二次运行哈希一致）；重跑不覆盖 overrides；256px VLM 拼图仅保留为管线测试数据。

### M5a 完整 AVG 前端皮肤与酒馆 UI（主干交付，3–5 天）
- ① `src/ui/` 的 AVG 皮肤：无边框舞台、顶部极简 HUD、底部黑渐变对白栏。
- ② 酒馆宿主挂载壳 `src/app/mount.ts`：独立命名空间根容器、一键展开/收起沉浸舞台、不改聊天 DOM。
- ③ `src/ui/panels/`：Backlog / 人工舞台修正浮层 / 扩展设置抽屉。
- 把演练台已复刻的皮肤回收到 `src/ui/`，演练台只保留装配薄壳。
- 验收：真实浏览器 + 真实素材实拍截图（阿米娅@切尔诺伯格 等真实案例）为唯一验收线；站位、底边基线、HUD 与对白栏均以截图比对。

### M5 酒馆适配 + 双层持久化（5–6 天）
- 只读消息、世界书快照、事件订阅（只监听）；`extension_settings` 仅轻量配置（含 `filePointers`）。
- 持久化：IndexedDB 热缓存 + `TavernFileBackend` 硬盘真源（COW：写→校验→指针→删旧；按聊天串行队列；指针 404/校验失败只丢指针不删文件）。
- 酒馆助手文件 API feature-detect（≥4.12）；不可用时直调原生 `/api/files/upload|delete` 与 `GET /user/files/<name>`，带 `X-CSRF-Token`。
- 生态只读适配：shujuku 探测器（未安装 `null`）、外部记忆快照并入 `query_context`；严格不写其数据。
- 补齐欠账：酒馆装配（宿主挂载壳接入真实酒馆）、真实素材解析、AI 标签经索引进入渲染。
- 验收：≥ 25 个测试；宿主接口缺失/IndexedDB 不可用/文件后端失败均降级且不写宿主状态；真实酒馆内截图可点可看。

### M6 目标卡适配（3–4 天）
- `story_stage` 读取、异格解析（HIGH/MEDIUM/LOW）、开局 swipe 映射、场景上下文推断。
- 补齐欠账：地点词 → 背景 id；官方 `expression` → 差分 id（接入渲染）。
- 验收：≥ 15 个测试；1062 条快照解析 < 50ms（缓存）；84 组判定与卡内注解一致；真实卡截图验收。

### M7 在线按需（3–4 天，默认主路径）
- 默认在线：版本检查、条件请求、按需取图/音频、Cache Storage、**逐资源 CORS 能力探测**、速率限制（≤2 req/s、并发 ≤4）、一键纯离线开关。
- 可选覆盖层：用户配置本地 WebP 包/镜像源时优先；配置失效时静默回落在线；`-alpha` 仅在生成可选 WebP 包时离线合成，在线主干不依赖。
- 补齐欠账：`-alpha` 配对产物可用、真实在线素材实拍。
- 验收：≥ 10 个测试（全部打桩，不真联网）；断网时 0 报错；CORS 受限时自动走元素直连且不重载已显示资源。

### M8 回归与发布（3–4 天）
- local-only 回放 harness（不提交用例，只提交 harness 与报告格式）。
- 黄金回归：20 个短剧本 IR 快照（synthetic 或脱敏后）。
- 打包：`dist/` 三件套 + 体积预算；README/AGENTS 更新；版本号 0.2.0。
- 验收：≥ 15 个测试（harness 与打包断言，含 20 个黄金 IR 快照）+ 五门禁 + 端到端手动清单。

**浏览器与 e2e 红线（硬约束）**
- 本机已设 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`；**严禁**任何子 Agent、脚本或 CI 步骤执行 `playwright install` 或下载浏览器内核。
- M5 之后引入 `@playwright/test` 时，统一跟随**单版本最新 Chromium**；**严禁安装 Firefox/WebKit**；升级后清理 0 引用的旧目录；**禁止硬编码本机绝对路径**；当前阶段禁止自动下载内核。
- 本机 `ms-playwright` 历史内核由用户自行清理；工具链不得自动删除或新增。
- 当前阶段（Checkpoint 5 之前）只做 MCP 人工验收，`pnpm test:e2e` 推迟到 M5 装配稳定后。

**总计约 33–47 个工作日；M0–M8 测试下限合计 208（M0 8 / M1 40 / M2 45 / M3 30 / M4 20 / M5 25 / M6 15 / M7 10 / M8 15），另 Python pytest 当前 72 passed。**

---

## 12. 测试矩阵与夹具策略

| 层 | 测试类型 | 夹具来源 |
| --- | --- | --- |
| core | 单元 + 属性/fuzz | 代码生成（`tests/fixtures/synthetic`） |
| compile | 快照（IR 序列化） | synthetic DSL + synthetic JSONL |
| ui | happy-dom 结构断言 | 固定 IR |
| adapters | 打桩宿主接口 | 内存 fake |
| python | pytest + 幂等哈希 | 极小样本（≤ 20 行，自造） |
| 回归 | local-only | 真实剧本，仅本地跑，产物写 `%TEMP%` |

铁律：真实剧本/真实卡永不入库、不进 CI；`tests/fixtures/synthetic/**` 是唯一允许入库的夹具目录。

---

## 13. 风险登记

| 风险 | 等级 | 缓解 |
| --- | --- | --- |
| 0.3.9 无许可 → 只能重写，工期上浮 | 高 | 以 5 条不变式为 oracle，先写测试再实现；争取作者授权可省约 30% |
| 目标卡 68.1% 立绘无表情表 | 高 | 回退矩阵 + 「形态未知」显式提示，不猜测 |
| 换脸坐标仅 51.1% | 高 | 整身替换降级；Phase 4 再用 `faces.b` 补建 |
| BGM 本体不在资产包 | 高 | 在线按需取；缺失时静音但保留状态；require 用户自备 |
| 在线接口/防盗链变化 | 中 | 端点集中配置 + 失效探测 + 缓存 + 纯离线模式 |
| 官方更新导致 id 漂移 | 中 | `source-version.json` + 增量流程 + 大小写折叠 + 未命中统计 |
| 渲染性能不足 | 中 | 15 原语 CSS 路线；超阈值再引入 PixiJS |
| 世界书 1062 条读取开销 | 中 | 快照缓存 + 订阅 `WORLDINFO_UPDATED` 只读刷新 |
| 宿主接口差异 | 中 | `st-host.d.ts` 全 `unknown` + feature-detect |
| 许可误用（prts-widgets 资产） | 中 | 代码/资产分类清单 + 守卫脚本 + 来源表 |
| CORS 受限导致 canvas 污染 / 无法解码音频 | 高 | 元素直连默认 + 逐资源能力探测 + 能力分流（§5.6 / §6.6） |
| IndexedDB 隐私模式或配额不足 | 中 | 内存态降级 + 显式提示；绝不回退写 `extension_settings` |
| 酒馆助手文件 API 版本/前缀不一致 | 高 | feature-detect + 原生 `/api/files` fallback；COW 版本化文件名 + per-chat 串行 |
| 文件指针与真源不一致 | 中 | 读前校验字节/schema/hash；失败只丢指针不删文件 |
| shujuku 无许可证 + 结构漂移 | 高 | 零代码复用、只借事实；按表头名匹配；未安装/失配返回 `null` |
| 90 MB 聊天全量扫描卡顿 | 中 | 限楼层 + 超时 + 内存缓存 + 只读快照 |
| 工具循环失控/成本 | 中 | `MAX_TOOL_TURNS=2`、单轮 20s/总 45s、末轮剥夺 tools、`repairHint` 最多 1 次 |
| VLM 批标污染人工校对 | 中 | `data/overrides` 补丁隔离，合并顺序固定，重跑不覆盖 |

---

## 14. 关键决策（Checkpoint 2 已拍板）

| # | 问题 | 最终决议 |
| --- | --- | --- |
| D1 | 0.3.9 归属与授权 | **按「无许可」处理**：Clean-room 语义重写，5 条不变式作为验收基准；不复制任何源码 |
| D2 | 零写入与持久化 | **宿主 100% 只读**；`extension_settings` 仅轻量配置（< 8 KB）；标注缓存/草稿/舞台修正入 **IndexedDB**（`chatIdentity + storyHash`），支持导出/导入/清除（ADR-004） |
| D3 | 资产分发形态 | **在线优先**：缓存 → PRTS 按需 → 占位；本地 WebP 包/镜像源为**可选覆盖层**（ADR-002） |
| D4 | MVP 精度 | 15 原语原生 DOM/CSS + 单 Canvas 覆盖层；PixiJS 设阈值后再评估（ADR-003） |
| D5 | 在线授权与限速 | 默认开启在线按需（≤2 req/s、并发 ≤4）；一键纯离线；绝不批量镜像 |

---

## 15. 关键数字速查

| 指标 | 值 | 来源 |
| --- | --- | --- |
| 剧情脚本 | 5,614 个 txt / 62.78 MiB / 1,116,115 行 | ASSET §4 |
| 含指令脚本 | 3,344 | ASSET §4 |
| 说话人标记 | 364,879 次 / 去重 6,972（折叠） | ASSET §4.5 |
| 立绘引用 | 274,696 次 / 去重包 1,680 | ASSET §4.5 |
| `(包,#N$k)` | 8,875（有 sprite 7,493，84.4%） | ASSET §4.5 |
| BGM 唯一 key | 299（解析 297，99.3%） | ASSET §4.5 |
| 背景 id | 993（有图 990） | ASSET §4.5 |
| 映射表条目 | 17,423（4 张） | ASSET §3 |
| sprite 规模 | 1,814 包 / 2,088 组 / 14,107 | ASSET §5 |
| 有效换脸坐标 | 1,067 组（51.1%）/ 862 包（47.5%） | ASSET §5 |
| WebP 精简 | 6.63 GiB → 0.79 GiB（-88%，q80） | ASSET §5.3 |
| 音频 | 1,325 文件 / 724 MiB WAV；intro 99 / loop 154 | ASSET §6 |
| PRTS 最小索引 | ≈3.6 MB（压缩 <0.6 MB） | RESEARCH §6 |
| 统一原语 | 26 条（MVP 15） | RESEARCH §7 |
| 用户目标卡（自有项目） | 1062 条目 / 84 异格组 / 62 开局 / 2 酒馆助手脚本 + 5 正则脚本 | TARGET §2-§5 |
| 目标卡表情缺失 | 410/602（68.1%） | TARGET §6 |
| 0.3.9 模块 | 20 文件 / 22 处硬编码 / 5 条不变式 | MIGRATION §3-§6 |
