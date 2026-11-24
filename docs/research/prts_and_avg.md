# PRTS 数据源溯源与原版 AVG 演出剖析（RESEARCH）

> 只读调研报告。信息源：`reference/prts-widgets`（HEAD `d8aa400`，MIT）、仓库外本地参照目录 `<本机外部仓库>/src/sandbox_AVG`（不入库，只读）、`docs/ASSET_PIPELINE_SPEC.md`。联网仅做端点可达性/形状探测（HEAD / 前 1–2 KB / 字节数），未落盘任何官方文本、立绘或音频；URL 均以占位符描述，示例 id 取自脚本资源标识符而非正文。
> 采样日期 2026-11-23；本机实测与上游此刻状态绑定，端点语义请以复测为准。

## 1. 结论摘要

1. **三域分工清晰**：`torappu.prts.wiki` 供原始资源/剧本/版本清单/检索 API，`media.prts.wiki` 供 MediaWiki 哈希直链（路径可由 MD5 推算），`static.prts.wiki` 供 widget 产物与字体。前两者实测 `Access-Control-Allow-Origin: *`，浏览器直连可用；`static.prts.wiki` 有 Referer 防盗链，跨源取字体/贴图需同源或代理（上游 `font.ts:50-57` 亦如此处理）。
2. **版本追踪有权威答案**：`/api/v1/version` 返回 368 条 `{id, clientVersion, resVersion, isReady, assetMappingStatus}`；最新 `id=368`（2.7.91 / `resVersion 26-11-13-…`），与本地基线 `26-09-13-…` 相差约两个月。`/api/v1/manifest/{id}/search?q=` 可按版本反查内部资源路径。
3. **最小索引可压到 ~3.6 MB**（`character.json` 1.71 MB + `background.json` 31 KB + `story_variables.json` 173 KB + `version` 45 KB + 四类分页 ~1.6 MB），无需镜像 7 GB；且 **`media.prts.wiki` 不需要索引**——`/{md5[0]}/{md5[0:2]}/Avg_<id>.png`，4/4 抽样与实链完全一致（含 `$`、大写变体）。
4. **可直接 MIT 复用的代码范围**：`prts-widgets/src/widgets/StoryPlayer/engine/**` 的纯逻辑与渲染工具（parser / asset 路由 / commandParams / TweenRunner / DotweenEase / log 语义 / 预加载收集器），保留 MIT 声明与出处即可并入 GPL-3.0 工程。
5. **必须重写的部分**：`sandbox_AVG` 全部代码（它是 `prts_analyze.js` 的 1:1 机械转译，**无明确许可**）、其 `data/datas_*.json`（wiki 派生的 ID→URL 映射）、以及本项目的播放器骨架。
6. **禁止触碰**：`sandbox_AVG/data/datas_txt.txt`、`temp/tmp_analyze*.txt` 是官方剧情原文；`StoryPlayer/assets/ui/*.png` 是 APK 内置贴图；`assets/interlude/clips.json` 与 `interludeTemplates.ts` 的数值来自官方 bundle 的 AnimationClip 曲线——IP 不随 MIT 授权。
7. **两套实现语法同源**：双方解析正则逐字相同（`analyzerCore.ts:174` ≡ `parser.ts:19`），均把 `[Cmd(k=v)]` 折叠为小写命令名；与 45 条官方原语的重叠约 40 条，缺口集中在粒子特效与 `Battle.*`。
8. **渲染分水岭**：`sandbox_AVG` = jQuery + DOM + CSS `matrix()` + 10 ms 定时器；`StoryPlayer` = PixiJS 8 WebGL、1280×720 逻辑画布、`LayerGraph` 排序、自定义 Filter、DOTween 对拍缓动。要做 60 fps 稳定演出，必须走 Canvas/WebGL 单画布路线。

## 2. 许可证与复用边界

### 2.1 上游许可事实

- `reference/prts-widgets/LICENSE`：标准 **MIT**，`Copyright (c) 2023 Mooncell Wiki`。
- `package.json`：`"private": true`、`"name": "mooncell-widget"`，**无 `license` 字段**。二者并不矛盾——MIT 文本是仓库级授权，`private` 只表示不发布到 npm；复用条件仍是「保留版权与许可声明」。
- **MIT 只覆盖代码**。资源（立绘、背景、CG、音频、UI 图集）与游戏 IP 的版权归鹰角，仓库里的派生数据也不因 MIT 变成可自由分发。

**Phase 3 执行项（若引入 `prts-widgets` 代码，必须完成 4 件事）**：

1. **登记**：在 `THIRD-PARTY-NOTICES.md`「汇总」表填写项目名 / MIT / 版权行 `Copyright (c) 2023 Mooncell Wiki` / 被复用文件清单；
2. **附全文**：分发物（`dist/index.js`、`dist/tavernhelper/index.js`）内附 MIT 全文；
3. **逐文件来源表**：`源文件 → 目标文件`，注明上游 commit `d8aa400`；
4. **不改写版权头**：保留上游文件开头的版权与许可声明，不合并、不改写、不删除。

> 上述 4 项已在根目录 `THIRD-PARTY-NOTICES.md` 的「预留：`prts-widgets`（MIT）」小节登记为待办；当前**尚未复制任何代码**。

### 2.2 StoryPlayer 逐项分类（代码 / 数据 / 资产）

| 路径 | 性质 | 判定 | 依据 |
| --- | --- | --- | --- |
| `engine/**`（parser、asset、preload、audio、rendering/core、log） | 代码 | **可复制**（保留 MIT 声明） | 纯 TS 移植逻辑，注释自述对位 Native 类方法 |
| `index.vue`、`components/*.vue`、`context.ts` | 代码 | **可参考，需重写** | 绑定 Vue 3 / Pinia / Wiki 宿主，本项目用原生 TS DOM |
| `assets/ui/*.png`（12 张） | 资产 | **禁止复制** | `assets.ts:5-33` 明示为 APK 内置 UI 贴片（对话框渐变、九宫格相框、邮戳零件） |
| `assets/interlude/clips.json` | 数据 | **禁止复制** | 首行 `_source` 写明来自 PC build 2791 的 AnimationClip 曲线与两个 `.ab` 的 MD5 |
| `engine/rendering/panels/interludeTemplates.ts` | 数据（代码内嵌） | **需重写/自采参数** | 转写自官方 prefab 层级与关键帧数值 |
| `engine/rendering/panels/interludeWave.ts` | 代码 + 调参 | **可参考，参数需自采** | 波形遮罩算法可学，常量属实测值 |
| `assets/interlude/*.png`（10 张） | 资产 | **禁止复制** | unknown_char / wave / frame 均为官方 bundle 拆包产物 |

### 2.3 依赖许可（GPL-3.0-only 兼容性）

| 依赖 | 许可 | 结论 |
| --- | --- | --- |
| `pixi.js` / `@pixi/sound` / `howler` | MIT | 兼容 |
| `vue` / `pinia` / `naive-ui` / `tippy.js` | MIT | 兼容（本项目不引入） |
| `@mooncellwiki/prts-design-css` / `-vue` | MIT（registry 实测 0.1.36） | 兼容（本项目不引入） |
| `workbox-routing` / `workbox-strategies` | MIT | 兼容 |
| `@sentry/browser` / `lodash-es` / `mitt` / `gifenc` / `md5` / `@urlpack/json` / `@zumer/snapdom` | MIT | 兼容 |
| `ali-oss`（仅 scripts） | MIT | 兼容 |
| `typescript` / `eslint` 等 devDeps | Apache-2.0 / MIT | 仅工具链，兼容 |

结论：**无可导致 GPL 冲突的依赖**。真正的许可风险不在 npm 依赖，而在素材与「无许可的 sandbox 代码」。

### 2.4 `sandbox_AVG` 判定

- `MASTER_PLAN.md:23-25`、`COMPLETION_ROADMAP.md:32` 自述：本目录是 `prts_analyze.js`（3707 行）的**机械转译**，原文来自 PRTS wiki sandbox 页面，仓库内**未见任何许可声明**。→ **代码不可复制**（转译产物仍是演绎作品）。
- `data/datas_txt.txt`、`temp/tmp_analyze*.txt` 是官方剧本片段 → **禁止**（仅本地研读）；`datas_char/back/audio/link.json` 是 wiki 侧的「id → CDN URL / 立绘结构」派生映射 → **需重写**（离线管线重建，不搬运）。
- `assets/fonts/NotoSans.ttf`（8.9 MB，OFL）：不复制，改用系统字体或自托管子集。

## 3. `sandbox_AVG` 架构与能力清单

### 3.1 结构（≤2 层）与关键行数

```text
sandbox_AVG/
├─ index.html            jQuery 3.7 + Vue 3 global（CDN）
├─ components/           AVGContainer.vue (224)
├─ store/                avgState.ts (228)
├─ core/                 analyzerCore (273) / systemInitializer (429) / engineActions (237)
│                        uiController (234) / visualEffects (92) / audioController (111)
│                        PreloadService (80) / handlers/*（8 文件，211–524）
├─ utils/                scenario_extend (214) / toolbox (401) / support
└─ data/                 datas_txt.txt + datas_{char,back,audio,link}.json
```

`analyzerCore` 负责正则 + `CommandRegistry` + `dispatch`；`systemInitializer` 做命令→URL 预收集；`handlers/` 是全部演出实现。

### 3.2 演出原语（注册表 `analyzerCore.ts:66-142` 共 **52** 次 `this.register()` 调用，即 52 键；下表为按族合并的主要项）

| 原语 | 主要参数 | 实现方式 | 位置 |
| --- | --- | --- | --- |
| `dialog`/`multiline`/`dialogsetting`、`name="X"` 简写 | 文本、说话人、打字速度 | DOM `innerHTML` 逐字刷新 | `handlers/textHandlers.ts`、`analyzerCore.ts:245-266` |
| `charslot`/`character` | `slot=l/m/r`、`name`、`focus`、`duration` | 绝对定位 `<img>` + jQuery 类切换 | `handlers/characterHandlers.ts:229-333` |
| `characteraction`（move/zoom/rotate/shake/jump/exit） | `type/pos/power/times` | CSS `matrix(a,0,0,d,e,f)` + `transition` | `characterHandlers.ts:105-107, 355-358, 402-518` |
| `background`/`backgroundtween` | `image`、`fadetime` | 双层 `<img>` 交叉淡变 | `handlers/backgroundHandlers.ts` |
| `image`/`imagetween`/`imagerotate` | `image`、`x/y`、`xScale` | 同上 + transform | `handlers/imageHandlers.ts` |
| `blocker` / `curtain` | `a/r/g/b`、`direction/fillfrom/fillto` | 全屏 div；幕布用 `linear-gradient` 每 **10 ms** 重写 | `handlers/blockerHandlers.ts`、`visualEffects.ts:15-92` |
| `camerashake` | `xstrength/ystrength/vibrato/randomness/duration` | 容器 `left/top` + `transition-duration`，`1000/vibrato` 间隔 | `cameraHandlers.ts:51-104` |
| `cameraeffect` | `effect=grayscale`、`amount` | `filter: grayscale()` | `cameraHandlers.ts:9-49` |
| `playmusic`/`stopmusic`、`playsound`/`stopsound`/`*volume` | `key/intro/volume/crossfade/channel/loop` | `<audio>` 元素 + 手写 fade，多实例挂 `#sys_audio` | `audioController.ts:30-111` |
| `delay`/`decision`/`predicate` | 秒；`optionN/valueN`、`references` | 全局 Timer；模态选项 + 条件求值 | `handlers/logicAndItemHandlers.ts` |
| `subtitle`/`sticker`/`stickerclear` | `text/x/y/size` | 绝对定位 DOM | `textHandlers.ts` |
| `showitem`/`cgitem`/`hide*` | `image`、槽位 | 前景 `<img>` | `logicAndItemHandlers.ts`、`imageHandlers.ts` |
| `animtext`/`animtextclean` | 印章组 | DOM 组合 + 定时器 | `textHandlers.ts` |
| `interlude`/`charactercutin` | `type/name/style/fadestyle` | 手写展开/收拢动画 | `blockerHandlers.ts`、`characterCutinHandlers.ts` |
| `video` | `url/res` | `<video>` | `videoHandlers.ts` |
| `theater`/`skipnode`/`skiptoend` | — | 状态位 + 游标跳转 | `logicAndItemHandlers.ts` |
| `bgeffect`/`effect` | — | **显式放弃**，仅日志放行 | `analyzerCore.ts:103-104` |

### 3.3 工程问题（作为反例）

- 依赖 jQuery（`$`）与全局 Timer，无统一渲染时钟；`curtain` 以 10 ms 周期写 `backgroundImage`，强制样式重算，长动画必掉帧；预加载 `Image()`/`Audio()` 无并发上限（`PreloadService.ts:41-72`）。
- 音轨挂在 DOM 里、音量硬编码 `*0.5`（`audioController.ts:41`），无通道混音与真正的 crossfade；无合成层策略、无 DPR 管理，1024² PNG 直接缩放。

## 4. `prts-widgets/StoryPlayer` 架构与能力清单

### 4.1 分层与关键行数

```text
StoryPlayer/
├─ index.vue (1149)          Vue 外壳：播放/自动/跳过/Log All/跳行
├─ context.ts (362)          取数：script、character.json、background.json、story_variables
├─ engine/  runtime (1513) / parser (390) / asset (123) / preload (483)
│           audio (583) / types (1046) / panels(~20) / rendering(~30) + core
└─ ARCHITECTURE.md (125)     命令 ↔ Native 类 ↔ Web 模块 三列对照
```

`rendering/core/` 是全部复用价值所在：`LayerGraph`、`TweenRunner`、`Sequence`、`DotweenEase`、`ShakePath`、`ColorEffectMatrix`、`SceneFocusFilter`、`SlideMaskFilter`。

### 4.2 渲染技术

- **PixiJS 8（WebGL/WebGPU 后端）单画布**，逻辑画布 **1280×720**，`autoDensity: true` + 按宿主尺寸与 DPR 计算 `resolution`（`PixiStoryRenderer.ts:109-132, 330-470`）。
- **`LayerGraph`** 复刻 Unity `SceneCanvas/CgItemCanvas/UICanvas` 的 `overrideSorting`：`canvasOrderForLayer(base, layer) = base + 10*(layer-1)`（`LayerGraph.ts:30-32`）。
- **自定义 Filter**：`SceneFocusFilter`（聚焦压暗，逐 sprite 着色矩阵）、`SlideMaskFilter`（滑擦蒙版）、`ColorEffectMatrix`、`NativeSceneAlpha`——这些是 Canvas 2D 做不到或成本过高的。
- **补间体系**：`TweenRunner` + `Sequence.insert/append/join` + `DotweenEase`（对拍 DOTween），帧内推进，与运行时等待槽配合（`commandRegistry.ts:26-37`，`ARCHITECTURE.md:106-112`）。
- **字体**：`FontFace` 显式注册 WOFF2（`font.ts:60-65`，`static.prts.wiki/<PostScript>.woff2`），避免 canvas 测量时伪粗体。
- **视频**走 DOM `<video>` 叠在画布上（`rendering/panels/VideoPanel.ts`），非 Pixi 纹理。

### 4.3 能力清单（命令族）

| 能力 | 命令 | 备注 |
| --- | --- | --- |
| 对话/旁白/多行/结语 + 打字机 | `dialog`、`aside`、`multiline`、`endtip` | `TYPE_WRITER_ORIGIN_DELAY_MS = 40`（`commandParams.ts:12`），`beginText/tryFinish` 可续接 |
| 立绘（含表情叠图） | `character`、`characteraction`、`charslot` | 槽位 + `faceRect` 合成 + 淡变身份 |
| 背景 / 大背景拼图 | `background`、`backgroundtween`、`largebg`、`verticalbg`、`gridbg`、`*tween` | ppu 由 `background.json` 还原原生尺寸 |
| 前景图 / CG / 道具 | `image`、`imagetween`、`imagerotate`、`cgitem`、`showitem`、`hide*`、`cgitemshake` | 前景双槽；CG 走 photo/cutin 槽 |
| 切入 / 过场 | `charactercutin`、`interlude` | 8 种 `fadestyle` 方向展开，`CutinChannel` |
| 遮罩 / 幕布 | `blocker`、`curtain` | 含 slider 蒙版与羽化 |
| 镜头 | `cameraeffect`、`camerashake`、`focusout`、`focusparam` | `ShakePath`；失焦走 `SceneFocusOut` |
| 音频 | `playmusic`、`stopmusic`、`musicvolume`、`playsound`、`stopsound`、`soundvolume` | intro→loop、通道淡变 |
| 分支 | `decision`、`predicate` | 与 Log All 共用语义 |
| 字幕 / 贴纸 / 计时 / 动效文本 | `subtitle`、`sticker`、`stickertween`、`timersticker`、`timerclear`、`animtext` | `animtext` 为邮戳零件（本地上采样百分比贴图），另有 `avgdisplay` 通用显示对象 |
| 视频 | `video` | `url` 优先，`res` 走 HEAD 预检 |
| 流程 | `delay`、`label`、`warp`、`skipnode`、`skiptoend`、`theater`、`gotostage` | 游标/跳段 |
| 播放器功能 | 自动、快速播放、跳过、Log All 全文、按行跳转、画布录制 | `index.vue`、`components/storyRecorder.ts` |
| 明确未实现 | `bgeffect`、`effect`（`imgeffect` 走未注册路径） | 发 `unsupported_command` 后放行 |

## 5. 数据源与资源寻址

### 5.1 端点总表

| 资源类别 | URL 模板 | 索引文件 | 版本/变更字段 | 已验证 |
| --- | --- | --- | --- | --- |
| 剧本正文 | `https://torappu.prts.wiki/gamedata/latest/story/{path}.txt` | 无（文件名即 id） | `ETag`、`Last-Modified` | ✅ 200 / 206 |
| 变量表 | `…/gamedata/latest/story/story_variables.json` | 自身（**远端** 173,352 B；本机基线 `26-09-13` 导出 183,704 B，两份不对表） | `ETag`、`Last-Modified` | ✅ |
| 立绘结构 | `…/assets/avg/character.json` | 自身（1,711,087 B，**远端** 1,872 keys；本机 `char_sprite_hubs.json` 1,814 键 / `characters/` 1,808 包，三套口径不对表） | `ETag`、`Last-Modified`（2026-11-01） | ✅ |
| 背景 ppu | `…/assets/avg/background.json` | 自身（31,222 B） | `ETag`、`Last-Modified` | ✅ |
| 立绘整身 | `…/assets/avg/characters/{base}/{base}${k}.png` | character.json 的 `array[].image` | 随版本目录整体替换 | ✅ 200（211,892 B 样本） |
| 立绘表情（叠图） | `…/assets/avg/characters/{base}/{n}${k}.png` | `array[].face` + `groups[].faceRect{x,y,w,h}` | 同上 | ✅（URL 与结构双证） |
| 背景 | `…/assets/avg/background/{id}.png` | 无（id 即文件名） | 同上 | ✅（555,877 B 样本） |
| CG/插图 | `…/assets/avg/images/{id}.png` | 无 | 同上 | ✅（840,094 B 样本） |
| 切入头像 | `…/assets/avg/cutin/{key}.png` | 仅 `interlude(type=1 或 uichar)` | 同上 | ⚠️ 模板已确认，样本 key 404 |
| 音频 | `…/assets/audio/{path}.mp3`（`Sound_Beta_2`→`audio`，全小写） | `story_variables.json` 的 `d_*/m_*` | 同上 | ✅（music + dialog 各 1） |
| 视频 | `…/assets/video/{key}.mp4` | 剧本 `[Video(res=…)]` | 运行时 HEAD 判 404/410 | ⚠️ 模板已确认，样本 404 |
| 字体 | `https://static.prts.wiki/{PostScript}.woff2` | 代码常量（5 款） | 随 widget 产物 | ✅ |
| 版本清单 | `…/api/v1/version` | 自身（44,725 B，368 条） | `id/clientVersion/resVersion` | ✅ |
| 版本内资源树 | `…/api/v1/manifest/{id}/search?q=` | 无 | `{id}` 即版本 | ✅（单次上限 200 条） |
| 资源目录 | `…/api/v1/story-resources/explore?type=…` | 自身（`total/counts/updatedAt`） | `updatedAt`（实测 2026-11-16） | ✅ |
| 资源用量反查 | `…/api/v1/story-resource-usages?type=&id=&cursor=` | 自身（`nextCursor`） | 无版本字段 | ✅ |
| 文件检索 | `…/api/v1/files?path=&prefix=&limit=` | — | — | ⚠️ 恒返回空，语义未解 |
| Wiki 哈希直链 | `https://media.prts.wiki/{md5[0]}/{md5[0:2]}/Avg_{id}.png` | 无（MD5 可算） | 文件名即版本无关 | ✅ 4/4 |
| Wiki cargo | `https://prts.wiki/api.php?action=cargoquery&tables=story…` | — | — | ⚠️ 直连 403（浏览器同源可用） |

> 计数：共 **19 条**数据源/模板，**15 条已验证可达**，3 条「形状确认但样本未命中/直连被拒」，1 条语义未解。

### 5.2 寻址规则要点

- **立绘是两级命名树**：`base = avg_<号>_<缩写>_<形态>`，`image = "<base>/<base>$<k>"`，`face = "<base>/<n>$<k>"`；`$` 原样保留即可（`%24` 亦可用）。键与 URL 路径均须折叠小写（`context.ts:168-186` 记录 27 个原生大写键）。
- **表情合成**：`groups[].mode === "face_overlay"` 给 `base` 与 `faceRect`，坐标系与整身图一致（样本 `avg_npc_2202_1`：`faceRect{459,159,130,110}`）；无 `groups` 的条目是「换整图差分」。
- **音频与版本**：逻辑 key → `story_variables` 值（`Sound_Beta_2/…`）→ 小写替换前缀 → `.mp3`，`@` 前缀表示站内相对路径直取。`gamedata/latest/` 只是别名，`/api/v1/version` 才给出可比较的 `resVersion`；静态图无 `ETag`，**不要**用图片响应头做变更检测。

## 6. 增量同步方案

### 6.1 最小索引清单

最小集：`version` 快照 45 KB（判定新版本/新干员）、`character.json` 1.71 MB（base→整身/表情/faceRect）、`background.json` 31 KB（ppu）、`story_variables.json` 173 KB（`m_*/d_*`→音频）、四类 `explore` 分页 ~1.6 MB（id 全集 + `scriptCount` + `updatedAt`）、本地生成的 `stories.json`（只存 id/体积/指令直方图，不含正文）。合计 ≈ **3.6 MB**，压缩后 < 0.6 MB；**不下载立绘/音频本体**，只按需取单资源。

### 6.2 变更检测

```text
fetch /api/v1/version
  latest = max(id);  if latest.resVersion == state.resVersion: stop
  diff = versions(id > state.id and assetMappingStatus == "ready")

newChars = ∪ manifest_search(v.id, "avg/characters/") - state.charKeys   # for v in diff
newChars = manifest_search(v.id, "avg/characters/") - state.charKeys

# 新活动/剧本：资源列表 updatedAt 变更 → 拉 4 类分页 → 新 id 反查 usages
if explore.updatedAt != state.updatedAt:
  newIds = explore(4 类) - state.ids
  newScripts = ∪ usages(type, id).scriptPath for id in newIds

# 索引本体：条件请求（仅 character.json / story_variables.json 有 ETag）
GET …/avg/character.json  If-None-Match: state.etags.character  → 304 则跳过
```

要点：`character.json`/`story_variables.json` 有 `ETag`+`Last-Modified`，可用条件请求；**静态图与 `explore` 没有版本字段**，变更信号只能来自 `version.resVersion` 与 `explore.updatedAt`。`explore` 的 `Cache-Control: max-age=60, private`，不要当强缓存。

### 6.3 增量拉取范围

- 按 **角色 id**：只拉新增/变更 base 的整身 + 用到的表情，不重下已存在的 `base`。
- 按 **活动 id / 资源类别**：剧本文件名前缀（`act<N>side`、`obt/main`）聚合，新增活动只拉该前缀；`character / background / image / item` 各走独立游标，任一类别失败不影响其他。

### 6.4 本地缓存与回退

1. 一级：`Cache Storage`（索引 + 已看过的图），键 = URL；`ETag` 由浏览器自动重验证。
2. 二级：本地 WebP 包（离线管线产出，`data/` 白名单索引 + 用户自备资源目录），CDN 404/超时时按「无 `$k` 的整身 → 同 base 任意差分 → 占位剪影」三级降级；再不行进**纯占位模式**（灰底 + 角色名），保证剧情可读且不抛错。
3. 音频失败不阻断：`playmusic` 记 warning 后 `continue`（对齐上游 `AudioExecutors.ts:112-134` 的行为语义）。

### 6.5 落盘格式与合规边界

沿用 `ASSET_PIPELINE_SPEC.md:206-243` 的 `characters/backgrounds/audio/stories.json`，追加 `sourceVersion: "26-11-13-06-37-23-89286612"` 与 `generatedAt`；另加 `data/source-version.json` 存 `{id, clientVersion, resVersion, etags:{…}, updatedAt}` 作为增量状态机。在线兜底只允许**索引 JSON + 按需单个资源**：禁止批量镜像、禁止把官方素材提交进仓库或转存为仓库文件；离线包由用户本机管线从自有素材生成。

## 7. 演出指令对比表 + 统一原语草案

### 7.1 三方对照

难度 1（易）–5（难）；性能风险按「同屏 6 立绘 + 全屏滤镜」估。

| 能力项 | sandbox_AVG | prts-widgets | 官方脚本指令 | 难度 | 性能风险 |
| --- | --- | --- | --- | :-: | --- |
| 对话 + 打字机 | DOM `innerHTML` 逐字 | Canvas `Text` + 帧推进 | `name`/`Dialog` | 2 | 低 |
| 立绘入槽 / 表情差分 | 绝对定位 `<img>`；整图替换 | Pixi Sprite + 槽位；叠图 + `faceRect` | `charslot`、`#N$k` | 4 | 中（1024² 贴图） |
| 立绘动作 | CSS matrix | Tween + Sprite 变换 | `characteraction` | 3 | 低 |
| 聚焦/压暗 | `filter` 近似 | 逐 sprite 矩阵 Filter | `focusout`/`focusparam` | 5 | **高**（需换色管线） |
| 镜头震动 / 相机滤镜 | 容器 `left/top`；`grayscale()` | 场景容器位姿；`SceneEffectManager` | `CameraShake`/`CameraEffect` | 3 | 中（全屏 pass） |
| 遮罩 / 黑场 | 全屏 div | `BlockerView` | `Blocker` | 1 | 低 |
| 幕布擦除 | 10 ms 渐变重写 | `CurtainView` + 羽化 | `curtain` | 4 | 中 |
| 背景切换 | 双层 `<img>` | 双槽交叉 + ppu | `Background` | 2 | 低 |
| 前景图 / CG / 道具 | `<img>` + transform | `ImageView` 双槽；九宫格槽 | `Image`/`cgitem`/`showitem` | 4 | 中（九宫格） |
| 切入 / 过场 | 手写展开 | `CutinChannel` 8 方向 | `charactercutin`/`interlude` | 5 | 高（多层遮罩） |
| 贴纸 / 动效文本 | DOM 组合 | Pixi Sprite；零件拼装 | `Sticker`/`animtext` | 5 | 中 |
| 音频（BGM intro→loop / 音效多通道） | `<audio>` + fade | `@pixi/sound` 通道 + 淡变 | `playMusic`/`playSound` | 2 | 低 |
| 分支/条件 | DOM 模态 + 求值 | `DecisionView` + 共享语义 | `Decision`/`Predicate` | 3 | 低 |
| 视频 / 剧场自动段 | `<video>`；状态位 | DOM 叠层；`theater` + 自动模式 | `video`/`theater` | 2 | 中（解码） |
| 粒子特效 | **放弃** | **放弃** | `Effect`/`bgeffect` | 5 | 极高（不实现） |

### 7.2 统一原语草案（26 条）

「首批」= MVP 必须；「后续」按阶段排。参数只列语义必需项。

| # | 原语 | 参数 | 语义 | 首批 |
| --: | --- | --- | --- | :-: |
| 1 | `header` | `key`, `is_skippable`, `fit_mode` | 剧本头/能力声明 | ✅ |
| 2 | `text` | 说话人、正文、`hidelog` | 对白/旁白（含 `[name="X"]` 简写） | ✅ |
| 3 | `dialog` | `show/hide`, 位置 | 对话框显隐 | ✅ |
| 4 | `background` | `image`, `fadetime`, `screenadapt` | 背景切换 | ✅ |
| 5 | `character` | `slot`, `name`, `focus`, `fadetime` | 立绘入槽/换装 | ✅ |
| 6 | `characterAction` | `type`(move/zoom/rotate/exit), `xpos/ypos/power/times` | 立绘位姿 | ✅ |
| 7 | `delay` | 秒 | 等待 | ✅ |
| 8 | `blocker` | `a/r/g/b`, `fadetime`, `block` | 全屏色块 | ✅ |
| 9 | `cameraShake` | `xstrength/ystrength/vibrato/randomness/duration/stop` | 震屏 | ✅ |
| 10 | `playMusic` | `key`, `intro`, `volume`, `crossfade` | BGM（intro→loop） | ✅ |
| 11 | `stopMusic` / `musicVolume` | `fadetime`, `volume` | BGM 停/调 | ✅ |
| 12 | `playSound` / `stopSound` / `soundVolume` | `key`, `channel`, `loop`, `volume` | 音效通道 | ✅ |
| 13 | `image` | `image`, `fadetime`, `screenadapt` | 全屏插图 | ✅ |
| 14 | `decision` / `predicate` | `optionN/valueN`, `references` | 分支 | ✅ |
| 15 | `label` / `warp` / `skipnode` / `skiptoend` | 标签名/条件 | 流程控制 | ✅ |
| 16 | `curtain` | `direction`, `fillfrom/fillto`, `fadetime`, `grad` | 幕布擦除 | 后续 |
| 17 | `cameraEffect` | `effect`, `amount`, `fadetime` | 滤镜/灰度 | 后续 |
| 18 | `focusOut` / `focusParam` | 目标、强度、时长 | 聚焦压暗 | 后续 |
| 19 | `subtitle` | `text/x/y/size/width/alignment` | 自由字幕 | 后续 |
| 20 | `sticker` / `stickerClear` / `stickerTween` | `id`, `text`, `x/y`, `pfrom/pto` | 贴纸 | 后续 |
| 21 | `multiline` / `endtip` | 分段文本 | 多行/结语 | 后续 |
| 22 | `theater` | 起止 | 自动演片段 | 后续 |
| 23 | `video` | `url` 或 `res` | 视频 | 后续 |
| 24 | `cgItem` / `showItem` / `hide*` | `image`, `style`, 槽位 | CG/道具槽 | 后续 |
| 25 | `characterCutin` / `interlude` | `name`, `style`, `fadestyle`, `type` | 切入/过场 | 后续 |
| 26 | `effect` / `bgeffect` | — | 粒子特效（降级为日志 + 音效） | 不做 |

**规模**：26 条原语；**首批 15 条**（表格 ✅），覆盖本地语料中按调用量计约 55–60% 的指令（`Dialog`+`name`+`charslot`+`Character`+`delay`+`Blocker`+`PlaySound`+`Background` 等已占绝大多数）。

## 8. 性能与渲染技术建议

**必须 Canvas/WebGL 的**：聚焦压暗（逐 sprite 着色矩阵）、羽化幕布、滑擦蒙版、过场多层遮罩溶解、动效文本零件合成、任何全屏后处理——CSS `filter` 只能做「整层一个效果」，做不了「某几个立绘变暗而背景不变」。

**CSS transform/opacity 就够的**：对话框、文字、色块淡变、背景交叉淡变、立绘 move/zoom/rotate、整体震屏（对**一个**容器做 transform）、贴纸、插图淡变。

| 60 fps 预算项 | 建议值 | 理由 |
| --- | --- | --- |
| 逻辑画布 / DPR | 1280×720，`resolution = min(devicePixelRatio, 2)` | 与上游一致；DPR 上限控像素数 |
| 同屏立绘 | ≤6（常规 3） | 本地 5,614 剧本单文件最多 6 个槽位名（`level_act22side_st01`） |
| 贴图与显存 | 立绘 1024² WebP q90（≈130 KB），背景/CG q80；GPU 纹理 ≤150 MB | 见 `ASSET_PIPELINE_SPEC.md:179-193`；仅保留当前章节 ±1 屏 |
| 合成层 | 单 WebGL 画布 + 一个 DOM 覆盖层（视频/输入） | 避免 20+ CSS 层各自合成 |
| 时钟与写入 | 唯一 `requestAnimationFrame`；每帧只写 transform/opacity/uniform | 杜绝 `setInterval(…, 10)` 式重排；不写 `backgroundImage`、不读布局 |
| 解码与预加载 | `createImageBitmap` 预解码；按「未来 20 行 + 当前章节」窗口，并发 ≤6 | 上游是全剧本一次性 `Assets.load`（`preload.ts:457`） |

**技术选型**：若首批 15 条原语不含聚焦压暗/羽化幕布，可用「单 canvas + 离屏图层」自研 ~1.5k 行渲染器；一旦要做 `focusout`、`curtain.grad`、`interlude` 溶解，PixiJS（MIT）能省掉整套 Filter/批渲染，代价是包体（Pixi 8 为重型依赖）与 300+ KB 的运行时。建议：**MVP 自研轻量渲染器，第一阶段结束后按 `focusout` 需求决定是否引入 Pixi**。

## 9. 风险与未解问题

1. **在线兜底的授权**：`torappu.prts.wiki` 未提供使用条款；大批量抓取可能触发限流/封禁，必须限速（≤2 req/s、并发 ≤4）并声明来源。**素材是否允许落本地缓存**也需用户拍板（浏览器 Cache Storage vs. 用户自备目录）。
2. **`cutin` / 视频的 key 形态未命中**：`avg/cutin/<key>.png` 与 `assets/video/{key}.mp4` 的模板已确认、样本 404，需从 `interlude(type=1)` 与真实 `[Video(res=…)]` 实例采样。
3. **`/api/v1/files` 语义未解**：`path`+`prefix` 恒返回空，可能是内部索引未就绪或需要别的参数，暂不作为同步依赖。
4. **需实测的参数**：`$k` 的二级语义、`focus` 变暗色值、打字机节奏（sandbox 30/50 ms vs 上游 40 ms 常量）、`CameraShake` 强度基准。
5. **`prts.wiki/api.php` 直连 403**：cargo 剧情表只能在同源页面内用，服务端同步不要依赖它。
6. **`explore` 的 `total` 是资源计数**（character 1818 / background 1075 / image 1888 / item 27），不是剧本数；剧本枚举仍需本地语料 + usages 反查。
7. **上游代码随版本漂移**：`ARCHITECTURE.md` 绑定 2791 build 的反编译地址，我们只复用其**行为语义**，不复用版本断言。

## 10. 附：检索命令与取样清单

```powershell
Invoke-WebRequest -Uri <URL> -Method Head -TimeoutSec 15                  # 可达性
$r=[Net.HttpWebRequest]::Create(<URL>); $r.AddRange(0,1); $r.GetResponse().Headers   # ETag/Content-Range
[Security.Cryptography.MD5]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes("Avg_<id>.png"))  # wiki 哈希
Select-String -LiteralPath <files> -Pattern 'https?://|\.json|cdn|api|prts|mooncell|registry\.register\('
```

`%TEMP%\kilo\` 曾放 `torappu-fe.js`（前端口令包，用于枚举 `/api/v1/*` 路由名）与 `char.json`（结构探针），用后已删除，未进仓库。

- `sandbox_AVG`：目录树 + 8 个 handler 全量 + `analyzerCore` 全文；`StoryPlayer`：目录树 + `ARCHITECTURE.md` 全文 + 关键模块 12 文件。
- 端点：HEAD 11 + Range 4 + JSON 形状 6 = 21 次请求；立绘结构仅解析键名/`groups`/`array`；哈希直链 MD5 比对 4 次；语料扫 `slot=` 覆盖 5,614 文件；前端 bundle 1 份（104 KB）。

> 许可：CC BY-NC-SA 4.0（`docs/` 统一）；本文不含任何官方剧情/世界书正文、真实条目名或绝对本机路径。
> 修订：R2（2026-11-23），依据 REV-PHASE2-RESEARCH.md
