# DATA_SCHEMAS：`data/generated/` 正式派生表

本文只描述 `data/generated/` 的 9 个正式文件，以及它们与 `data/checks/`、`data/overrides/` 的边界。
本文不修改任何数据或代码；所有样例均从对应文件逐字读取，未手编。

## 0. 状态速览

| 文件 | 状态 | 条目数 | 当前字节 | 当前行数 | schemaVersion |
| --- | --- | ---: | ---: | ---: | ---: |
| `portrait_layouts.json` | 已生成 | 1,865 个立绘包 / 14,500 个 sprite | 10,787,785 | 468,038 | 2 |
| `character_catalog.json` | 已生成 | 1,808 个角色包 + `missing[]` 6 | 5,136,280 | 210,938 | 8 |
| `alter_groups.json` | 已生成 | 38 组（37 alter + 1 patch） | 44,571 | 2,028 | 3 |
| `face_emotions.json` | 已生成（首批 153 包） | 153 包 / 195 组 / 2,100 差分 + `missing[]` 1,712 | 1,676,526 | — | 3 |
| `background_catalog.json` | 已生成 | 1,085 条 + `missing[]` 69 | 810,222 | 21,971 | 1 |
| `background_semantics.json` | 已生成（全量 100% 覆盖） | 1,081 / 1,081 非纯色背景（含 100 online-only） | — | — | 1 |
| `bgm_catalog.json` | 已生成 | 295 个基名 | 180,769 | 5,201 | 1 |
| `sfx_catalog.json` | 已生成 | 1,338 条 + `missing[]` 248 | 1,628,011 | 59,050 | 1 |
| `cg_catalog.json` | 已生成 | 1,888 条 + `missing[]` 11 | 861,585 | 33,000 | 1 |
| `source-version.json` | 已生成 | 1 个状态对象 | 455 | 19 | 1 |

## 1. `data/generated/`、`data/checks/`、`data/overrides/` 的边界

### 1.1 `data/generated/`

- 正式派生索引，由构建脚本全量重建后写入；人工不直接编辑。
- 用于播放器/后续管线的稳定输入；除 `source-version.json` 的状态字段外不带时间戳。
- 不写剧情正文、角色卡字段、绝对路径、图片/音频本体。
- 默认多行 JSON（`indent=2`、UTF-8、末尾换行）；同一输入与同一缓存下重复运行应字节一致。
- 生成表允许超过 5 MB，不为体积裁剪字段。

### 1.2 `data/checks/`

- 在线寻址实测、缺包清单、清洗基线、同步队列与验收证据，只用于追溯和回归。
- **不进入正式索引**，不能被播放器当成数据源，也不参与 `generated/` 的构建输入。
- 允许包含 `status`、`bytes`、`checkedAt` 等随时间变化的证据字段，因此不保证字节幂等。
- 当前文件：`portrait_online_check.json`、`portrait_missing_report.json`、`background_online_check.json`、`character_unmapped_report.json`、`bgm_sfx_online_check.json`、`cg_online_check.json`、`sync_queue.json`、`sync_prts_verification.json`、`needs_review.json`。
- 将 `checks/` 的内容提升为正式数据，必须通过对应 builder 重新生成，不能手工复制。

### 1.3 `data/overrides/`

- **人工校对补丁，永远最高优先级。**
- 三层合并顺序是：`自动基准 < AI 初标 < data/overrides`（`scripts/python/arkpipe/index_build.py:3`）。
- 合并按 `kind + identity` 进行；对象深合并，数组只在补丁数组非空时整体替换；补丁缺省的键保留基准值（`scripts/python/arkpipe/index_build.py:187-202`）。
- 只有进入合并流程时才生效，provenance 记为 `human`；`data/generated/` 的 builder 默认不读取或改写 `data/overrides/`，也不会把补丁回写进生成表。唯一例外是 `character_names.json`：`build_character_catalog.py` 在生成阶段显式读取它，并在所有确定性底座（PRTS 映射、剧本命名、实体归并）算完之后最后应用，把 `manual_override` 结果写进 `character_catalog.json`（见 §4.6）；补丁不参与也不反向修改底座推导。
- 因此：`generated` 是基准层，`checks` 是证据层，`overrides` 是最高优先级的补丁层。
- `data/overrides/character_names.json` 与三层合并产物支持**可选** `extraAliases: string[]` 与 `archetypeTags: string[]`：前者补充 PRTS 之外的已核验别称，后者写角色/ NPC 的语义原型标签；两者都是增量补充，缺省时保留 `character_catalog.json` 底座值。`manual_override` 作为显式最高层会覆盖 `name`，并可写 `nonCharacter:true` + `assetKind` 把误放进立绘目录的 CG/背景标为 `nameStatus:"non_character"`；但底座（PRTS `aliases`、`entityId`、`isGenericNpc` 等）仍每次从确定性输入重建，补丁文件不反向修改管线，重复构建字节一致，不破坏确定性底座。
- BG/CG/BGM/SFX 的 AI 语义表与物理目录表**物理分表**：语义字段只进入 `background_semantics.json` / `cg_semantics.json` / `bgm_semantics.json` / `sfx_semantics.json`，由同一三层合并流程生成；不得把语义字段混入 `background_catalog.json` / `cg_catalog.json` / `bgm_catalog.json` / `sfx_catalog.json` 的物理条目。

## 2. 公共字段与在线规则

### 2.1 `availability` 与 `online`

契约上的三态是：

| `availability` | 含义 | `online` |
| --- | --- | --- |
| `local+online` | 本地有资产，且 PRTS 可寻址 | 必填 |
| `online-only` | 本地无资产，仅 PRTS 可寻址 | 必填 |
| `local-only` | 本地有资产，但无法推导在线地址 | 必须为 `null`/缺省 |

**当前序列化实现使用 `local` 而不是 `local-only`。** 这是已知的命名差异，见 §10.1。当前快照中：
- 立绘/背景/CG/BGM 只出现 `local+online` 与 `online-only`；
- SFX 出现 1 条 `local`（`sfx_catalog.json:51136`）。

`online` 规则：

- 所有在线地址只能是 `https://torappu.prts.wiki/...`，不引入第二 CDN。
- 背景、CG 的 `online` 是字符串直链；BGM、SFX 的 `online` 是对象；立绘是 `onlineBase` 目录 + `onlineName` 文件名。
- `online` 只表示“可寻址”，不代表构建时已下载。生成表不下载素材本体；只有可选的 `--online-check` 会对少量 URL 做 HEAD/GET 探测并把结果写进 `data/checks/`。
- 在线清单默认来自 `reference/prts_cache/` 缓存；`--refresh` 才会重抓，`--offline` 禁止联网。

### 2.2 `sourceVersion` 与 `missing[]`

- `sourceVersion` 是各表的输入快照摘要，不是播放器版本号；字段因文件而异（见各节）。
- `missing[]` 是诊断数组：只记录 id 与频次等最小信息，**不伪造 `path`、宽高或时长**。
- 背景/CG 的 `missing[]` 表示“本地缺图”，其中部分 id 仍可能在主 map 中以 `online-only` 存在；不要把 `missing[]` 当成“完全不可达”。
- SFX 的 `missing[]` 表示“仅有在线引用的 SFX”，与本地 `sfx` map 不重叠。

## 3. `portrait_layouts.json`

路径：`data/generated/portrait_layouts.json`
生成脚本：`scripts/python/build_portrait_layouts.py`

### 3.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前为 `2` |
| `layoutScaleK` | number | 否 | bbox 兜底尺度；当前 `0.666014`（`680 / median(主体 bbox 高度)`） |
| `onlineRules` | object | 是 | `{portraitTemplate, alphaTemplate, source}`；`alphaTemplate` 当前为 `null` |
| `sourceVersion` | object | 否 | `{charactersDirCount, hubsSha256, online?}` |
| `portraits` | object | 否 | 键为立绘包 id；每个值见 §3.2 |

`sourceVersion.online`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `characterJsonKeys` | int | PRTS `character.json` 的键数 |
| `onlineOnlyPacks` | int | 仅线上包数，当前 58 |
| `latestId` | int | PRTS 最新版本 id |
| `resVersion` | string | PRTS 资源版本 |

### 3.2 立绘包字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `bodySprite` | string | 是 | 选中的基体 sprite 名；1807/1865 个包有 |
| `geometrySource` | enum | 否 | 立绘包级当前全部为 `prts-pos-size`；无 `pos/size` 时为 `bbox-k` |
| `width` / `height` | number | 是 | 舞台尺寸（720 单位） |
| `left` / `top` | number | 是 | 相对槽位中心的左上角 |
| `pos` | object | 是 | PRTS 原始 `{x,y}`（720 单位） |
| `size` | object | 是 | PRTS 原始 `{x,y}`（720 单位） |
| `onlineBase` | string | 否 | 形如 `https://torappu.prts.wiki/assets/avg/characters/<pack>/` |
| `sprites` | array | 否 | sprite 列表，见 §3.3 |
| `availability` | enum | 是 | 仅线上包有：`online-only` |
| `bbox` | `null` | 是 | 仅线上包：未扫描，固定 `null` |
| `bboxSource` | string | 是 | 仅线上包：`online-unscanned` |
| `groups` | array | 是 | 仅线上包：`{base?, mode?, faceRect?, sprites[]}` |
| `id` | string | 是 | 仅线上包：包 id |
| `source` | string | 是 | 仅线上包：`prts-online` |

### 3.3 sprite 字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 否 | 原始 sprite 名，如 `1$1`、`avg_x_1$1` |
| `onlineName` | string | 否 | URL 用文件名，`$` 编码为 `%24` |
| `alias` | string | 否 | hub 里的原始别名；无别名时为空串 |
| `availability` | enum | 否 | `local+online` 或 `online-only` |
| `alpha` | string \| null | 是 | alpha 遮罩文件名；`null` 表示无独立遮罩 |
| `bbox` | `[int,int,int,int]` \| null | 是 | 原图像素诊断框；仅线上 sprite 无此字段 |
| `bboxNorm` | `[number,number,number,number]` \| null | 是 | `bbox` 归一化诊断值 |
| `face` | `[number,number,number,number]` \| null | 是 | 基体贴图像素换脸框；仅 group base 有 |
| `geometrySource` | enum | 是 | `face-rect`、`prts-pos-size`、`bbox-k`；仅线上 sprite 无此字段 |
| `groupIndex` | int | 是 | hub group 下标 |
| `rawWidth` / `rawHeight` | int | 是 | 贴图原始像素宽高 |
| `width` / `height` | number | 是 | 舞台尺寸 |
| `left` / `top` | number | 是 | 相对槽位中心的舞台坐标 |
| `isBody` | bool | 是 | 主体立绘判定 |
| `isWholeBody` | bool | 是 | hub 显式整身标记 |

当前统计：本地 1,807 包 / 14,059 sprite；线上 58 包 / 441 sprite；`face != null` 的 sprite 1,063 个；`alpha != null` 的 sprite 6,517 个；`isBody=true` 3,341 个；`isWholeBody=true` 490 个。

> `sourceVersion.charactersDirCount=1808` 是本地立绘目录数；其中 1,807 个有可写 sprite，另有 1 个目录未产出有效 sprite。`portraits` 的 1,865 = 1,807 本地 + 58 仅线上，不是 1,808 + 58。

### 3.4 几何与换脸口径

- 舞台坐标使用 720 单位：`width=size.x`、`height=size.y`、`left=pos.x-size.x/2`、`top=720-pos.y-size.y/2`；脚本位移偏移 `dy` 与 Unity 一致采用 **Y 向上**（`top = stageH - height/2 - pos.y - dy`）。
- `left` 是**相对槽位中心**的偏移；按客户端 `global-metadata.dat`（`CharacterPanel.LEFT_CHAR_HORIZONAL_DELTA = 200.0`）与 PC 2.7.91 `AVGCharacterSlot` 二进制实测，槽位中心采用参数化 **`stageCenterX ± slotDelta`**（1280 基准下 `640 ± 200` → **`440 / 640 / 840`**，即 `50%±15.625%`，左右间距 400px），单人/双人/三人共用同一基准，三人场景由剧本 `posfrom`/`posto` 显式外扩；默认固定叠放序自底向上为 **`m → l → r`**（`focus` 仅改亮度至 `0.5`，不改叠放序）。
- `face` 是**基体贴图自身像素坐标**，左上原点、y 向下，1:1 写入，不做 1024 容器换算；格式 `[x0,y0,x1,y1]`，`x1=x0+w`、`y1=y0+h`。
- `face` 只挂在每个 group 的基体上；`1$1` 等表情贴片一律 `face:null`。
- `bbox`/`bboxNorm` **仅作诊断**，不参与渲染定位；缺 `pos/size` 时才用 `bbox×layoutScaleK` 兜底。
- `alpha` 是遮罩文件名；构建时用于把 RGB+遮罩合成为 RGBA，不改变几何。PRTS 静态目录不发布 `[alpha]`，线上 alpha 不可用，`onlineRules.alphaTemplate` 保持 `null`。

### 3.5 真实样例（`portrait_layouts.json:341394-341442`）

```json
    "avg_npc_2326_1": {
      "bodySprite": "avg_npc_2326_1$1",
      "geometrySource": "prts-pos-size",
      "height": 450.0,
      "left": -225.0,
      "onlineBase": "https://torappu.prts.wiki/assets/avg/characters/avg_npc_2326_1/",
      "pos": {
        "x": 0.0,
        "y": 200.0
      },
      "size": {
        "x": 450.0,
        "y": 450.0
      },
      "sprites": [
        {
          "alias": "",
          "alpha": null,
          "availability": "local+online",
          "bbox": [
            0,
            65,
            1300,
            1235
          ],
          "bboxNorm": [
            0.0,
            0.05,
            1.0,
            0.95
          ],
          "face": null,
          "geometrySource": "prts-pos-size",
          "groupIndex": 0,
          "height": 450.0,
          "isBody": true,
          "isWholeBody": false,
          "left": -225.0,
          "name": "avg_npc_2326_1$1",
          "onlineName": "avg_npc_2326_1%241",
          "rawHeight": 1300,
          "rawWidth": 1300,
          "top": 295.0,
          "width": 450.0
        }
      ],
      "top": 295.0,
      "width": 450.0
    },
```

> 样例保留了文件中的尾逗号。线上包样例见 `avg_1029_Yato2_1`（`portrait_layouts.json:11052`），带 `groups[].faceRect` 与 `source:"prts-online"`。

### 3.6 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/build_portrait_layouts.py --online --offline
```

- 输出：`data/generated/portrait_layouts.json` + `data/checks/portrait_missing_report.json`（`--online-check` 时再写 `portrait_online_check.json`）。
- 序列化：`sort_keys=True`、`indent=2`、末尾换行、无时间戳；同一 hub、同一本地素材、同一 PRTS 缓存下重复运行字节一致。
- 每次运行直接覆盖 `--out`；`--offline` 只读缓存，`--refresh` 才会改变输入快照。
- `--previews-only` 只生成预览图，不重建或改写数据表。

## 4. `character_catalog.json`

路径：`data/generated/character_catalog.json`
生成脚本：`scripts/python/fetch_prts_character_meta.py` → `scripts/python/build_character_catalog.py`

### 4.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前为 `8` |
| `characters` | object | 否 | 键为立绘包 id；值为角色条目 |
| `entities` | object | 否 | 实体归并结果：`entityId → {canonicalName, packs, packRoles}`；未映射具名 NPC 与唯一同名已映射实体自动合并 |
| `missing` | array | 否 | 目录缺失包：`{id, packPath, frequency}` |
| `sourceVersion` | object | 否 | 输入摘要，见 §4.4 |

### 4.2 角色条目字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `name` | string \| null | 是 | 中文名；未映射且无严格同屏独白/焦点证据时为 `null` |
| `nameSource` | enum | 否 | `prts-wiki` / `script_solo_focus` / `manual_override` / `none` |
| `nameStatus` | enum | 否 | `mapped`（PRTS、严格单人聚焦或人工核名）/ `unmapped`（`name:null`）/ `generic`（泛称/通用立绘，配 `isGenericNpc:true`）/ `non_character`（人工标记的非立绘素材，配 `nonCharacter:true`） |
| `nonCharacter` | bool | 是 | **仅**人工补丁标记的非立绘素材（CG/背景误放进立绘目录）为 `true`；普通角色条目不带该字段 |
| `assetKind` | string | 是 | 仅 `nonCharacter:true` 时出现；当前取值 `cg_or_bg` |
| `aliases` | array\<string\> | 否 | **只来自 PRTS `forms` 其他形态的名字**；无别名时 `[]` |
| `extraAliases` | array\<string\> | 否 | 人工核名补丁追加的真名/代号/常用别称（排序去重）；无补丁时 `[]` |
| `archetypeTags` | array\<string\> | 否 | 通用立绘的原型标签（如 `罗德岛医疗干员` / `萨卡兹佣兵`）；具名角色为 `[]` |
| `observedSpeakers` | array | 否 | 剧本文本旁证，`[{name, count}]`，top 8；可为 `[]` |
| `charId` | string \| null | 是 | PRTS 唯一命中时写入 |
| `baseCharId` | string \| null | 是 | 异格组基体 charId |
| `alterGroupId` | string \| null | 是 | 异格组 id；无组为 `null` |
| `alterGroup` | array\<string\> | 否 | 组内 charId 列表；无组为 `[]` |
| `form` | enum | 否 | 当前观测：`base` / `alter` / `outfit` / `npc` |
| `isAlter` | bool \| null | 是 | **仅官方 alter 组的非基体成员为 `true`**；未映射为 `null`；Amiya patch 组成员即使 `form=alter` 也为 `false` |
| `forms` | array | 否 | `[{charId, kind, name, profession, source}]`；未映射为 `[]` |
| `defaultPack` | string | 否 | 该角色默认立绘包 |
| `packPath` | string | 否 | 仓库相对目录 |
| `frequency` | int | 否 | 剧本引用次数 |
| `chapters` | array\<string\> | 否 | 章节文件 stem（无 `.txt`） |
| `sortIndex` | int \| null | 是 | PRTS 干员排序；NPC/未映射为 `null` |
| `mappingReason` | enum | 否 | 见 §4.3 |
| `sprites` | array | 否 | `[{name, alias, alpha, isWholeBody}]` |
| `entityId` | string | 否 | 实体 id：已映射优先 `baseCharId`，未映射真名 NPC 为 `npc:<名字>`，泛称/无名回退 `pack:<packId>` |
| `canonicalName` | string | 否 | 实体中文名（PRTS 真名或 `npc:<名字>` 的裸名） |
| `isGenericNpc` | bool | 否 | **仅泛称名**为 `true`；`name:null` 的未映射包为 `false`，不得显示为「通用NPC」；泛称永不按名字合并 |
| `packRole` | enum | 否 | `operator` / `story_default` / `outfit_or_state` / `young_or_past` / `battle_damaged` / `disguise` / `alter` / `early_npc` |
| `stateLabel` | string \| null | 是 | 中文短状态标签（`常规`/`夏装`/`升变（医疗）`/`早期NPC立绘`…）；无法由 form/包名/PRTS 职业推出时为 `null` |

`forms[].kind`：`base` / `alter` / `patch`；`forms[].source` 当前为 `prts-wiki`。

**可选增量字段**：`data/overrides/character_names.json` 与三层合并产物支持在角色条目上增加 `extraAliases: string[]` 与 `archetypeTags: string[]`。未应用补丁时底座可写空数组；应用补丁或三层合并后只做增量补充（数组非空才整体替换），不得删除或改写底座已有的 `name` / `aliases` / `entityId` / `isGenericNpc` / `packRole` 等字段，也不得改变角色归并结果。`nonCharacter:true` 条目例外：它们保留在 `characters` 中供追溯，但没有 `entityId` / `canonicalName`，不进入 `entities`、未映射池或后续立绘打标队列。

### 4.3 `nameSource`、`nameStatus`、`aliases`、`observedSpeakers`

- `nameSource:"prts-wiki"`：537 个包，PRTS `character_table`/`patchChars` 唯一命中，名字以 PRTS 为真源。
- `nameSource:"script_solo_focus"`：765 个包，未映射，但满足严格同屏独白/焦点规则后写入剧本称呼。
- `nameSource:"manual_override"`：当前 20 个包，来自 `data/overrides/character_names.json`（6 具名 + 13 `generic:true` + 1 `nonCharacter:true`）；人工核名永远最后覆盖 PRTS 与剧本推断。
- `nameSource:"none"`：486 个包，未映射且无严格命名证据，`name:null`。
- `nameStatus` 是独立于 PRTS `charId` 的四态口径：`mapped` 1215（537 PRTS + 672 严格剧本名 + 6 人工核名）、`unmapped` 486、`generic` 106（93 剧本泛称 + 13 人工 `generic:true`）、`non_character` 1（人工标记的非立绘素材）。`name:null` 一律 `unmapped`，绝不因缺名而标成「通用NPC」；只有命中泛称词表或人工 `generic:true` 的通用立绘才是 `generic`。
- `nonCharacter:true` + `assetKind` 的条目保留在 `characters` 与 `nameStatus` 计数中，但不计入 `mapped` / `unmapped` / `unmappedNonNpc` / `nameNull`，不进入 `entities`、未映射候选或后续立绘打标队列；当前仅 `avg_6d5_1`（`assetKind:"cg_or_bg"`，误放进立绘目录）。
- `extraAliases` 只由人工核名补丁写入，承接真名/代号/常用别称（如 `埃内斯托`、`主播U`、`林舸瑞`）；`archetypeTags` 只用于 `generic:true` 的高频复用立绘，不塞龙套名。
- 人工补丁可把未映射包明确标成通用立绘（`generic:true` + `archetypeTags`），此时 `name:null`、`isGenericNpc:true`、`nameStatus:"generic"`，不会并入任何具名实体。
- 老剧本 `[Character]` 兼容写法参与同一套严格规则：支持 `name=` / `name2=` / `slot=` / `focus=`（`focus="l/r/m"` 指向舞台槽，`focus=1/2` 指向浮层第一/第二位）与 `#N$k` 引用；仍要求同屏仅该包 1 人，或 `focus` 明确指向该包。
- `aliases` **不是**剧本说话人列表；它只保留同组 `forms` 中除自身外的其他名字（例如异格/升变名）。
- `observedSpeakers` 是剧本 `[Character]`/`[charslot]` 行及其后 ≤2 行内出现的 `[name="..."]` 统计，top 8；它只作旁证，不进入 `aliases`。
- 未映射包不会借用 PRTS 干员名；`charId`、`isAlter`、`sortIndex` 等保持 `null`。

`mappingReason` 当前取值：`prts:exact`、`prts:base-affix`、`prts:appellation`、`prts:token-suffix`、`prts:name-numbering`、`prts:alter-group-numbering`、`prts:name-similarity`、`prts:patch`、`npc-pack`、`no-unique-match`。

### 4.4 `sourceVersion`

```text
counts: {
  packs, characters, named, idOnly, npc, missing,
  mapped, unmapped, ambiguous, nonCharacter, alters, sortIndexed,
  nameSources: { "prts-wiki", "script_solo_focus", "manual_override", "none" },
  nameStatus: { "mapped", "unmapped", "generic", "non_character" },
  nameOverrides
}
hubs: "sha256:..."
prts: { latestId, clientVersion, resVersion }
stories: { fileCount, sha256, totalBytes }
```

`counts.characters` 是角色条目数，不是剧本角色数；`counts.mapped` 是 PRTS 唯一命中包数；`counts.nonCharacter` 是人工标记的非立绘素材数，不计入 `mapped` / `unmapped`，因此 `mapped + unmapped + nonCharacter = characters`。`counts.packs=1814` = 1,808 个 `characters` 条目 + 6 个 `missing[]` 包。

### 4.5 真实样例（`character_catalog.json` 的 `avg_npc_2326_1`）

```json
    "avg_npc_2326_1": {
      "aliases": [],
      "alterGroup": [],
      "alterGroupId": null,
      "archetypeTags": [],
      "baseCharId": null,
      "canonicalName": "avg_npc_2326_1",
      "chapters": [
        "activities/level_act21mini_st06"
      ],
      "charId": null,
      "defaultPack": "avg_npc_2326_1",
      "entityId": "pack:avg_npc_2326_1",
      "extraAliases": [],
      "form": "npc",
      "forms": [],
      "frequency": 14,
      "isAlter": null,
      "isGenericNpc": false,
      "mappingReason": "npc-pack",
      "name": null,
      "nameSource": "none",
      "nameStatus": "unmapped",
      "observedSpeakers": [],
      "packPath": "4_visual_assets/characters/avg_npc_2326_1",
      "packRole": "early_npc",
      "sortIndex": null,
      "sprites": [
        {
          "alias": "",
          "alpha": null,
          "isWholeBody": false,
          "name": "avg_npc_2326_1$1"
        }
      ],
      "stateLabel": "早期NPC立绘"
    },
```

> 已映射角色样例见 `avg_225_haak_1`（`character_catalog.json:3`）；多形态样例见 `avg_1037_amiya3_1`（`alterGroupId="char_002_amiya"`，3 个 forms）。

### 4.6 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/fetch_prts_character_meta.py
uv run --project scripts/python python scripts/python/build_character_catalog.py
```

- 输出：`data/generated/character_catalog.json` + `data/generated/alter_groups.json` + `data/checks/character_unmapped_report.json` + `data/checks/unmapped_names_candidates.json`；`--audit-only` 只写 `data/checks/character_unmapped_report.json`。
- `characters` 按“干员 `sortIndex` → 名字 → id；NPC/未映射在后按名字 → id”固定排序；其余键递归排序。
- 序列化 `indent=2`、末尾换行、无时间戳；同一输入与同一 PRTS 缓存下重复运行字节一致。
- 每次运行覆盖 `--out` 与 `--alter-out`；缺 PRTS 缓存时必须显式 `--skip-prts`，否则直接报错，不会静默降级。
- 实体归并：未映射且 `nameSource:"script_solo_focus"` / `"manual_override"` 的非泛称 NPC，若与唯一已映射具名实体同名则自动并入；人工实体补丁写在 `data/overrides/character_entities.json`，`merges` 支持 `{"entityId":"...","fromEntityId":"npc:阿米娅"}` 整实体并入，已有文件不会被模板覆盖。
- 人工核名补丁写在 `data/overrides/character_names.json`（`schemaVersion:1`、`names[pack]`、`uncertain[]`），可给 `name`/`extraAliases`/`archetypeTags`/`generic`/`nonCharacter`/`assetKind`/`note`/`source`/`confidence`/`url`；生成时通过 `--name-overrides` 读取并最后覆盖，`generic:true` 必须带非空 `archetypeTags`，`nonCharacter:true` 必须带非空 `assetKind` 且不得同时给 `name`/`generic`。无法确认的包只进 `uncertain[]`，不写 `name`。
- 非立绘标记（当前 `avg_6d5_1`）：`nonCharacter:true` + `assetKind:"cg_or_bg"` 的包仍保留在 `characters` 供追溯，`nameStatus:"non_character"`，但不进 `entities`、`character_unmapped_report.json` 的未映射/`nameNull`/错名统计、`unmapped_names_candidates.json`、`alter_groups.json` 的未匹配列表，也不再进入后续立绘打标队列。

## 5. `alter_groups.json`

路径：`data/generated/alter_groups.json`
生成脚本：`scripts/python/build_character_catalog.py`（同一次运行写出）

### 5.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前为 `3` |
| `groups` | array | 否 | 38 组 |
| `unmatchedPacks` | int | 否 | 未映射包数，当前 1271 |
| `unmatchedPackIds` | array\<string\> | 否 | 与 `unmatchedPacks` 等长的 id 列表，已排序 |
| `sourceVersion` | object | 否 | `{counts, prts}`，见 §5.3 |

### 5.2 组与成员字段

组：

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `baseCharId` | string | 否 | 基体 charId |
| `groupId` | string | 否 | 组 id；通常等于 `baseCharId` |
| `kind` | enum | 否 | `alter` 或 `patch`（Amiya 升变组） |
| `members` | array | 否 | 基体在首位，随后是 alter/patch 成员 |

成员：

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `charId` | string | 否 | PRTS charId |
| `kind` | enum | 否 | `base` / `alter` / `patch` |
| `name` | string | 实现允许 null | PRTS 名；当前 78/78 非空 |
| `profession` | string | 实现允许 null | PRTS 职业；当前 78/78 非空 |

当前 38 组 = 37 个 `kind:"alter"` + 1 个 `kind:"patch"`；成员 78 个（38 base + 38 alter + 2 patch）。

### 5.3 `sourceVersion`

```text
counts: {
  totalGroups, spCharGroups, patchGroups, packs,
  mappedPacks, unmatchedPacks, ambiguousPacks
}
prts: { latestId, clientVersion, resVersion }
```

`counts.packs` 是角色目录条目数；`counts.spCharGroups` 是 alter 组数；`patchGroups` 是 patch 组数。

### 5.4 真实样例（`alter_groups.json:3-21`）

```json
    {
      "baseCharId": "char_003_kalts",
      "groupId": "char_003_kalts",
      "kind": "alter",
      "members": [
        {
          "charId": "char_003_kalts",
          "kind": "base",
          "name": "凯尔希",
          "profession": "MEDIC"
        },
        {
          "charId": "char_1052_kalts2",
          "kind": "alter",
          "name": "凯尔希·思衡托",
          "profession": "MEDIC"
        }
      ]
    },
```

### 5.5 生成、幂等与覆盖

- 与 `character_catalog.json` 同一次运行写出，不存在单独的命令。
- 顶层键排序、`indent=2`、末尾换行、无时间戳；同一 PRTS 缓存下重复运行字节一致。
- 每次运行覆盖 `--alter-out`；未映射列表与角色目录保持同一输入快照。

## 6. `face_emotions.json`（pending，计划 schema）

> **打标字段与枚举以 §13「最终打标规范」为唯一真源。** 本节只描述
> `face_emotions.json` 的计划容器结构，不再保留旧的 alias/expression 占位骨架。
> 条目字段直接复用 §13.2，组级四维状态直接复用 §13.4。

**当前状态：文件不存在，条目数 0，字节数不适用。本节是计划契约，不是已生成数据；禁止伪造样例。**

计划生成脚本：`scripts/python/build_face_emotions.py`（尚未创建）。
计划输入：`data/generated/portrait_layouts.json`、`reference/game_assets/3_ui_and_specs/char_sprite_hubs.json`、`reference/prts_cache/avg_character.json`、三层合并后的 `data/overrides/`。
计划输出：`data/generated/face_emotions.json`。

### 6.1 计划 schema

```json
{
  "schemaVersion": 3,
  "sourceVersion": {
    "portraitLayoutsSchema": 2,
    "hubsSha256": "sha256:<hex>",
    "prts": { "latestId": 0, "resVersion": "<string>" }
  },
  "faces": {
    "<portraitId>": {
      "groups": [
        {
          "groupIndex": 0,
          "items": [
            {
              "id": "<portraitId>|0|<sprite>",
              "coreEmotion": "平静",
              "faceOccluded": false,
              "nuanceTags": ["克制无奈", "礼貌疏离"],
              "eyes": "open",
              "mouth": "closed",
              "usageContexts": ["面对沉重真相或棘手妥协时", "评估局势、审慎追问时"],
              "evidenceSource": "visual+ref+script",
              "confidence": 0.88,
              "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低。",
              "reviewStatus": "auto"
            }
          ],
          "state": {
            "outfit": "常规制服",
            "prop": "法杖",
            "pose": "持杖侧身站立",
            "sceneUsage": "战斗施术",
            "shortLabel": "常规持杖"
          }
        }
      ]
    }
  },
  "missing": [
    { "id": "<portraitId>", "reason": "no-labelable-diff" }
  ]
}
```

字段约定：

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 计划 `3` |
| `sourceVersion` | object | 否 | 输入快照；不写时间戳 |
| `faces` | object | 否 | 键为立绘包 id |
| `faces[].groups` | array | 否 | 与 `portrait_layouts.groups[]` 对齐 |
| `groups[].groupIndex` | int | 否 | group 下标 |
| `groups[].items` | array | 否 | 每条严格符合 §13.2 的 10 个标注字段 + 可选 `reviewStatus` / `inheritedFromGroup` |
| `groups[].state` | object | 否 | 严格符合 §13.4：`outfit` / `prop` / `pose` / `sceneUsage` / `shortLabel`，`outfit` 首位 |
| `missing` | array | 否 | `{id, reason}`，不写假数据 |

### 6.2 计划规则

- `items[]` 的字段、枚举、置信度分段、`faceOccluded` 互斥与证据下限全部以 §13.2 / §13.3 / §13.7 为准；不得另立字段。
- 证据下限按**当前 sprite 单条目**判定（§13.7）：仅该 sprite 有 alias 才要求 `alias`，仅该 sprite `scriptHitCount>0` 才要求 `script`，仅该 sprite 有 `imageIssues` 才允许 `faceOccluded:true` 豁免；`refband` 仍为组/页级共享。
- `state` 与 `items` 物理分离：服装/道具/姿态不得写入 `nuanceTags`，情绪字段也不得写进 `state`。
- 组结构同号对齐并已由 `group 0` 继承时，`items[]` 写 `inheritedFromGroup: 0`；`state` 仍按本组独立标注。
- 没有任何可标差分或无法判读的包写入 `missing[]`，不伪造 `items`。

### 6.3 幂等与覆盖

- **当前已生成首批 153 包**（`047613c`，`schemaVersion: 3`，195 组 / 2,100 条差分 / 1,712 missing，1,676,526 字节，两次构建 sha256 一致）；剩余 950 个可标包后续按高频分批渐进补齐。
- 沿用其他 builder 的确定性规则：键排序、`indent=2`、末尾换行、无时间戳；同一输入重复运行字节一致；全量覆盖目标文件。
- **旁路人工补丁只读叠加（构建期消费）**：主线 `scripts/build.mjs` 在构建运行时压缩目录时只读叠加 `data/overrides/character_states.json`（362 包覆盖、130 `visualDuplicateOf` 视觉去重、195 组 `shortLabel`）与 `data/overrides/character_names.json`（506 条核验人名/别称），绝不回写 `data/overrides/`；同时全量嵌入 `data/generated/background_semantics.json`（1,081 / 1,081 非纯色背景中文语义）。

## 7. `background_catalog.json`

路径：`data/generated/background_catalog.json`
生成脚本：`scripts/python/build_background_catalog.py`

### 7.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前 `1` |
| `backgrounds` | object | 否 | 键为背景 id；1,085 条 |
| `missing` | array | 否 | `{id, frequency}`，69 条 |
| `onlineRules` | object | 是 | `{template, source}`；仅联网合并时写入 |
| `sourceVersion` | object | 否 | `{bgDirCount, prts?}` |

### 7.2 条目字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `path` | string | 是 | 本地相对路径；仅线上条目没有 |
| `group` | string | 是 | bundle 目录名；仅线上条目没有 |
| `width` / `height` | int \| null | 是 | 原图宽高；仅线上条目为 `null` |
| `kind` | enum | 否 | `scene` / `solid` / `unknown`（仅线上） |
| `frequency` | int | 是 | 剧本引用次数；仅线上条目没有 |
| `chapters` | array\<string\> | 是 | 含 `.txt` 的剧本相对路径；仅本地条目有 |
| `online` | string | 否 | PRTS 直链 |
| `availability` | enum | 否 | 当前 `local+online`（985）/ `online-only`（100） |
| `source` | string | 是 | 仅线上：`prts-online` |

`missing[]` 是“本地缺图”诊断；其中 68/69 同时在 `backgrounds` 里以 `online-only` 存在，不能据此判断完全不可达。

### 7.3 真实样例（`background_catalog.json:12528-12535`）

```json
    "71_g10_bottomruins": {
      "availability": "online-only",
      "height": null,
      "kind": "unknown",
      "online": "https://torappu.prts.wiki/assets/avg/background/71_g10_bottomruins.png",
      "source": "prts-online",
      "width": null
    },
```

> 本地样例见 `21_g1_interrogat_room`（`background_catalog.json:3`），含 `path/group/width/height/kind/frequency/chapters/online/availability`。

### 7.4 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/build_background_catalog.py
```

- 输出：`data/generated/background_catalog.json`；联网且未跳过时再写 `data/checks/background_online_check.json`。
- 输出按 id 排序、无时间戳；同一本地素材与同一线上缓存下重复运行字节一致。
- 每次运行覆盖 `--out`；`--offline` 只生成本地部分（无 `online`、`onlineRules`、`availability` 在线合并），`--refresh` 才重抓线上清单。
- `--skip-online-check` 只跳过证据报告，不改变主表。

## 8. `bgm_catalog.json`

路径：`data/generated/bgm_catalog.json`
生成脚本：`scripts/python/build_audio_catalog.py`

### 8.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前 `1` |
| `bgm` | object | 否 | 键为 BGM 基名；295 条 |
| `onlineRules` | object | 否 | `{bgm, sfx, source}` 模板 |
| `sourceVersion` | object | 否 | 音频输入摘要，见 §8.4 |

### 8.2 条目字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 仅 `online-only` 条目有；本地条目用 map 键 |
| `kind` | string | 否 | 固定 `bgm` |
| `availability` | enum | 否 | `local+online`（13）/ `online-only`（282） |
| `online` | object | 否 | `{intro?,loop?}` 或 `{single}` |
| `container` | string \| null | 是 | bundle 容器路径 |
| `pathId` | string \| null | 是 | Unity path id |
| `bank` | string | 是 | 音频 bank 名 |
| `bankVerified` | bool | 是 | bank 元数据是否已核对 |
| `displayName` | string | 是 | PRTS 展示名 |
| `frequency` | int \| object | 否 | 仅线上为总次数；本地为 `{key,intro,loop}` |
| `path` | string | 是 | 本地相对路径；仅本地条目 |
| `bytes` | int | 是 | 本地文件字节；仅本地条目 |
| `durationMs` | int | 是 | 本地时长；仅本地条目 |
| `durationSource` | string | 是 | 如 `wave`；仅本地条目 |
| `intro` / `loop` | string | 是 | 本地 intro/loop 资源名；仅本地条目 |
| `key` | string | 是 | 基名；仅本地条目 |
| `chapters` | array\<string\> | 是 | 引用章节；仅本地条目 |
| `variants` | array | 是 | 本地 variant 列表：`{role,path,container,pathId,bytes,durationMs,durationSource}` |

### 8.3 295 基名与 299 剧本 key 的口径

- **299** 是早期全量扫描得到的剧本 `playMusic` 去重 key 数（含 `_intro`/`_loop` 后缀）；其中 297/299（99.3%）能解析到容器索引，见 `docs/ASSET_PIPELINE_SPEC.md:147`、`:164`、`:170`。
- **295** 是本目录的“基名”数：`music_base()` 去掉 `$` 前缀、折叠大小写、剥掉 `_intro`/`_loop` 后缀，把同一曲目的 intro/loop 合并成一条 `variants`。
- 因此 299 是“剧本引用 key 覆盖率”指标，295 是“曲目条目数”指标；两者不能互相替代。当前 13 个本地 BGM 是有真实 WAV 的曲目，282 个是仅线上曲目。

intro/loop 在线规则：

- 同一曲目若存在 intro 与 loop 两个资源，写 `online:{intro,loop}`；当前 210 条。
- 只有 loop 资源时写 `online:{loop}`；当前 82 条。
- 没有 intro/loop 拆分、只有单资源时写 `online:{single}`；当前 3 条（`empty`、`m_bat_wang`、`midautumn`）。

### 8.4 `sourceVersion`

```text
audioBytes, audioFileCount, avgMaterialsEntries, containerIndexEntries,
duplicateStemCount, storyFileCount,
audioMeta: { bgmBankCount, musicCount },
commands: { playMusic, playSound, stopMusic, stopSound },
online: {
  bgmLocal, bgmLocalWithoutOnline, bgmOnlineOnly, bgmUnresolved,
  sfxLocal, sfxLocalWithoutOnline, sfxOnlineOnly, sfxUnresolved
},
prts: { latestId, resVersion }
```

### 8.5 真实样例（`bgm_catalog.json:14-27`）

```json
    "act15": {
      "availability": "online-only",
      "bank": "sys.ON_ACTIVITY_LOADED.act15d0",
      "bankVerified": true,
      "container": "audio/sound_beta_2/music/act15d0d0/m_sys_act15.ab",
      "frequency": 7,
      "id": "act15",
      "kind": "bgm",
      "online": {
        "intro": "https://torappu.prts.wiki/assets/audio/music/act15d0d0/m_sys_act15_intro.mp3",
        "loop": "https://torappu.prts.wiki/assets/audio/music/act15d0d0/m_sys_act15_loop.mp3"
      },
      "pathId": "-5957400904597476173"
    },
```

### 8.6 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/build_audio_catalog.py
```

- 同时写出 `bgm_catalog.json` 与 `sfx_catalog.json`；联网且未跳过时再写 `data/checks/bgm_sfx_online_check.json`。
- 输出按 key 排序、无时间戳；同一素材与同一缓存下重复运行字节一致。
- 每次运行覆盖 `--bgm-out`/`--sfx-out`；`--offline` 不加载 bank/audio 元数据，但仍从本地索引推导在线路径；`--refresh` 才重抓线上元数据。
- 同 stem 多份文件只保留一份并计入 `duplicateStemCount`，选择规则优先 `5_audio/`。

## 9. `sfx_catalog.json`

路径：`data/generated/sfx_catalog.json`
生成脚本：`scripts/python/build_audio_catalog.py`

### 9.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前 `1` |
| `sfx` | object | 否 | 键为 SFX key；1,338 条 |
| `missing` | array | 否 | 仅在线引用；248 条 |
| `onlineRules` | object | 否 | `{bgm, sfx, source}` |
| `sourceVersion` | object | 否 | 与 `bgm_catalog.json` 同一份摘要 |

### 9.2 条目字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `key` | string | 否 | SFX key |
| `kind` | string | 否 | 固定 `sfx` |
| `availability` | enum | 否 | `local+online`（1337）/ `local`（1） |
| `online` | object \| null | 是 | `{single}`；无法推导时为 `null` |
| `bytes` | int | 否 | 本地文件字节 |
| `path` | string | 否 | 本地相对路径 |
| `container` | string \| null | 是 | bundle 容器 |
| `pathId` | string \| null | 是 | Unity path id |
| `durationMs` | int | 否 | 时长 |
| `durationSource` | string | 否 | 如 `wave` |
| `frequency` | object | 否 | `{key,intro,loop}`；SFX 的 `intro`/`loop` 当前恒为 0 |
| `intro` / `loop` | `null` | 是 | SFX 不用 intro/loop 拆分，固定 `null` |
| `variants` | array | 否 | `[{role:"single",path,container,pathId,bytes,durationMs,durationSource}]` |
| `chapters` | array\<string\> | 否 | 引用章节 |
| `storyKeys` | array\<string\> | 是 | 剧本里指向该音效的别名 key，当前 54 条有 |
| `reason` | string | 是 | 仅无法推导在线路径的 1 条有 |

`missing[]` 条目字段：`id`、`kind:"sfx"`、`availability:"online-only"`、`frequency`（int）、`container`、`pathId`、`online:{single}`；不含 `path/bytes/durationMs`。

### 9.3 真实样例（`sfx_catalog.json:51135-51166`）

```json
    "d_avg_walk_kal_tsit_loop": {
      "availability": "local",
      "bytes": 672044,
      "chapters": [],
      "container": null,
      "durationMs": 7000,
      "durationSource": "wave",
      "frequency": {
        "intro": 0,
        "key": 0,
        "loop": 0
      },
      "intro": null,
      "key": "d_avg_walk_kal_tsit_loop",
      "kind": "sfx",
      "loop": null,
      "online": null,
      "path": "5_audio/avg_sfx/avg_se_56/d_avg_walk_Kal_tsit_loop.wav",
      "pathId": null,
      "reason": "无法从 pathId/variables/container 推导在线音效路径",
      "variants": [
        {
          "bytes": 672044,
          "container": null,
          "durationMs": 7000,
          "durationSource": "wave",
          "path": "5_audio/avg_sfx/avg_se_56/d_avg_walk_Kal_tsit_loop.wav",
          "pathId": null,
          "role": "single"
        }
      ]
    },
```

> 常规 `local+online` 样例见 `d_amb_beach`（`sfx_catalog.json:2739`），含 `storyKeys:["beach"]` 与 `online:{single}`。

### 9.4 生成、幂等与覆盖

- 与 `bgm_catalog.json` 同一次运行写出，命令见 §8.6。
- 输出按 key 排序、无时间戳；同一素材与同一缓存下重复运行字节一致。
- 每次运行覆盖 `--sfx-out`；`missing[]` 重新从剧本引用与可用资源计算，不从旧文件继承。

## 10. `cg_catalog.json`

路径：`data/generated/cg_catalog.json`
生成脚本：`scripts/python/build_cg_catalog.py`

### 10.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前 `1` |
| `cgs` | object | 否 | 键为 CG id；1,888 条 |
| `missing` | array | 否 | `{id, frequency}`；11 条 |
| `onlineRules` | object | 是 | `{template, cutinTemplate, source}`；仅联网合并时写入 |
| `sourceVersion` | object | 否 | 见 §10.4 |

### 10.2 条目字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 仅本地条目有；线上条目用 map 键 |
| `path` | string | 是 | 本地相对路径；仅本地条目 |
| `group` | string | 是 | `images` / `imgs` / `items`；仅本地条目 |
| `width` / `height` | int \| null | 是 | 原图宽高；仅线上条目为 `null` |
| `frequency` | int | 是 | 引用次数；仅本地条目 |
| `chapters` | array | 是 | `[{chapter, count}]`；仅本地条目 |
| `nearbyCharacters` | array\<string\> | 是 | 同场景近邻角色 id，最多 24 个；仅本地条目 |
| `nearbyCharactersTruncated` | bool | 是 | 近邻超过 24 时出现；当前快照无该键 |
| `online` | string | 否 | PRTS 直链 |
| `availability` | enum | 否 | `local+online`（1786）/ `online-only`（102） |
| `source` | string | 是 | 仅线上：`prts-online` |

`missing[]` 的 11 条中，10 条同时在 `cgs` 里以 `online-only` 存在；只有 `lungmen` 在两侧都不存在。`missing[]` 是本地缺图诊断，不是最终不可达清单。

### 10.3 真实样例（`cg_catalog.json:13434-13440`）

```json
    "61_i11": {
      "availability": "online-only",
      "height": null,
      "online": "https://torappu.prts.wiki/assets/avg/images/61_i11.png",
      "source": "prts-online",
      "width": null
    },
```

> 本地样例见 `071_mini01`（`cg_catalog.json:3`），含 `path/group/id/width/height/frequency/chapters/nearbyCharacters/online/availability`。

### 10.4 `sourceVersion`

```text
imageFileCount, imageBytes, storyFileCount,
cgDirs: ["images","imgs","items"],
commands: { image, character },
online: { localOnly, localWithOnline, onlineOnly },
prts: { latestId, resVersion }
```

### 10.5 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/build_cg_catalog.py
```

- 输出：`data/generated/cg_catalog.json`；联网且未跳过时再写 `data/checks/cg_online_check.json`。
- 输出按 id 排序、无时间戳；同一素材与同一线上缓存下重复运行字节一致。
- 每次运行覆盖 `--out`；`--offline` 只生成本地部分（无 `online`、`onlineRules`、`availability` 在线合并），`--refresh` 才重抓线上清单。
- `--skip-online-check` 只跳过证据报告，不改变主表。

## 11. `source-version.json`

路径：`data/generated/source-version.json`
生成脚本：`scripts/python/sync_prts_updates.py`

### 11.1 顶层结构

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 当前 `1` |
| `indexBuiltAt` | string | 否 | ISO-8601 UTC；**仅成功同步时更新** |
| `prts` | object | 否 | `{latestId, clientVersion, resVersion}` |
| `local` | object | 否 | `{baselineResVersion, assetsDigest}` |
| `counts` | object | 否 | `{characters, backgrounds, audio, images}` |
| `lastError` | string | 是 | 失败时保留的错误摘要；当前快照没有该键 |

`counts` 是当前 `resVersion` 下**四类相关 bundle 的数量**，不是索引条目数：当前 `characters=1859`、`backgrounds=100`、`audio=2824`、`images=204`。它也不等同于 `src/core/data/schema.ts` 的编译期 `source-version.json` 契约。

### 11.2 `lastError` 保留语义

- 同步失败（`SyncError`）时，读取旧状态文件，只追加 `lastError`，其余字段保持原值；本地基线不推进（`scripts/python/sync_prts_updates.py:607-615`、`:917-929`）。
- 状态文件不存在时，失败不会创建新文件；`--dry-run` 不写任何状态。
- 同版本零下载成功时，若旧状态里有 `lastError`，会删除该键并回写，`indexBuiltAt` 不变（`scripts/python/sync_prts_updates.py:760-764`）。
- 成功写入新版本时，`_source_version_payload` 重新生成对象，因此 `lastError` 不会带入新状态；`indexBuiltAt` 更新为本次成功时间（`scripts/python/sync_prts_updates.py:706-729`、`:886-889`）。
- 需要可复现时间戳时用 `--fixed-time`；否则 `indexBuiltAt` 会随成功同步变化，不应把该文件当字节幂等表。

### 11.3 真实样例（`source-version.json:1-19` 全文）

```json
{
  "schemaVersion": 1,
  "indexBuiltAt": "2026-11-24T05:57:12Z",
  "prts": {
    "latestId": 368,
    "clientVersion": "2.7.91",
    "resVersion": "26-11-13-06-37-23-89286612"
  },
  "local": {
    "baselineResVersion": "26-11-13-06-37-23-89286612",
    "assetsDigest": "sha256:15b3c017afc090deeec05e3cf06678a2aa1dfc76782e74900ff8a224bfda42de"
  },
  "counts": {
    "characters": 1859,
    "backgrounds": 100,
    "audio": 2824,
    "images": 204
  }
}
```

### 11.4 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/sync_prts_updates.py
```

- 在线只访问 `torappu.prts.wiki`；默认只写 `source-version.json` + `data/checks/sync_queue.json`，不改写任何大表。
- `--merge` 才按受影响类别调用现有 builder（builder 本身是全量重建）。
- 原子写入；失败保留旧状态并写 `lastError`；同版本零下载不清空基线；`--fixed-time` 可固定 `indexBuiltAt` 以便复算。
- 该文件不是纯确定性表；其状态字段的变化是预期行为。

## 12. 已发现的 schema 与文档不符

以下按“当前文件/契约”与“现有文档/类型声明”的差异列出，供后续修正；本文不擅自改代码或数据。

1. **`availability` 的 `local` 与 `local-only` 命名不一致。**
   - 契约与任务口径写作 `local-only`，但当前生成器写 `local`：`scripts/python/build_audio_catalog.py:975`、`:1156`；背景/CG 同样可写 `local`：`scripts/python/build_background_catalog.py:393`、`scripts/python/build_cg_catalog.py:422`。
   - 实际数据证据：`data/generated/sfx_catalog.json:51136`（`"availability": "local"`）。
   - 现有文档未说明该别名：`data/README.md:65` 只写 1,338 条 SFX，未提到 1 条 `local`。

2. **`source-version.json` 的 `counts` 键与 TS 契约不一致。**
   - `src/core/data/schema.ts:136-143` 的 `SourceVersionFileSchema.counts` 要求 `stories` 字段并以 `.strict()` 结尾；实际文件 `data/generated/source-version.json:13-18` 是 `characters/backgrounds/audio/images`，没有 `stories`。
   - 因此 `parseSourceVersionFile()`（`src/core/data/schema.ts:285-287`）无法接受当前正式文件；`data/README.md:74` 只解释了 `counts` 语义，没有说明键名差异。

3. **`lastError` 未进入 TS 契约。**
   - `data/README.md:69` 明确保留 `lastError`；`scripts/python/sync_prts_updates.py:607-615` 会写入该键。
   - 但 `src/core/data/schema.ts:119-145` 的 `SourceVersionFileSchema` 是 `.strict()` 且没有 `lastError`，一旦失败状态落盘，严格解析会拒绝。

4. **`character_geometry.json` 契约已过期。**
   - `src/core/data/geometry.ts:2` 仍声明契约目标为 `data/generated/character_geometry.json`，`geometry.ts:53-56` 要求 `schemaVersion:1` 且 `characters` map。
   - 当前 `data/generated/` 没有 `character_geometry.json`；立绘几何由 `portrait_layouts.json`（`schemaVersion:2`）承载。该文件是历史契约残留，不是当前正式表。

5. **旧 `schema.ts` 的数组契约与当前 catalog map 不是同一层。**
   - `src/core/data/schema.ts:57-62`（`characters` 数组）、`:74-79`（`backgrounds` 数组）、`:92-97`（单一 `audio` 数组）描述的是早期 `data/characters.json` 等契约。
   - 当前 `data/generated/character_catalog.json:2`、`background_catalog.json:2`、`bgm_catalog.json:2`、`sfx_catalog.json:2`、`cg_catalog.json:2` 都是 map 形态，且音频拆成 BGM/SFX 两张表。
   - `data/README.md:74` 只提醒了 `counts` 语义，未明确这两套契约的层级关系；建议后续在类型层标注“generated catalog 契约”与“Phase-1 data 契约”互不替代。

6. **BGM 299 与 295 的文档口径容易被误读。**
   - `docs/architecture/ARCHITECTURE_BLUEPRINT.md:690` 写“BGM 唯一 key 299”，`data/README.md:64` 写“295 个基名”；两者分别指剧本引用 key 与合并 intro/loop 后的曲目基名，不是同一计数。本文 §8.3 已固定该口径。

## 13. 最终打标规范（锁定）

> 规范版本：**v5（2026-11-25）**。v4 → v5：证据下限与 `imageIssues` 豁免改为
> **按当前 sprite 单条目**判定，仅 `refband` 保持页级共享；v3 → v4 曾收紧半遮面判定、
> 禁止 eyes/mouth 为 null、增加证据下限与 diffUnion 裁切防护（§13.7）。规则真源仍是本节，
> 校验器与任务包必须同步。

本节是表情与状态打标的**唯一真源**。`scripts/python/tagging/validate_face_results.py`、
`validate_pose_results.py`、批次清单与后续 `face_emotions.json` 落库都必须按本节校验；
与其他章节冲突时以本节为准。

### 13.1 核心情绪 13 词（不得增删、不得重排）

```text
微笑 / 开心 / 害羞 / 平静 / 沉思 / 疑惑 / 严肃 / 生气 / 惊讶 / 担忧 / 无奈 / 悲伤 / 痛苦
```

- 顺序固定，供确定性输出与回归比对；新增/删除/改名一律视为破坏性变更。
- 旧 17 情绪（`得意/冷酷/慌张/遮面不可辨` 等）全部废弃；`遮面不可辨` 不再作为情绪值。
- 面部完全被遮挡（双眼与嘴同时 `occluded`，或**当前 sprite**有 `imageIssues`）时只写 `faceOccluded: true` 与 `coreEmotion: null`，不得用情绪词兜底；仅遮眼/仅遮嘴按 §13.7 判 `false` 并正常给出情绪。

### 13.2 `face_emotions` 条目字段

每次表情结果与最终 `face_emotions` 条目允许下面 10 个标注字段与可选 `reviewStatus`（推荐顺序如下）：

| 字段 | 类型 | 可空 | 规则 |
| --- | --- | --- | --- |
| `id` | string | 否 | 批次内唯一；必须命中 manifest 的 `items[].id` |
| `coreEmotion` | string \| null | 是 | `faceOccluded=false` 时必须是 13 词之一；`true` 时必须为 `null` |
| `faceOccluded` | boolean | 否 | 面部是否被面具/手/头发/画框等遮挡到无法判读核心情绪；`true` 仅当 `eyes` 与 `mouth` **同时**为 `occluded`，或**当前 sprite**有 `imageIssues`；仅遮眼/仅遮嘴必须为 `false` 并给出 13 词之一 |
| `nuanceTags` | array\<string\> | 否 | 恰好 **2–4** 个非空、去重标签；不得与 `coreEmotion` 重复；只写**情绪/神态/语气微调词**（如 `神色复杂`、`克制无奈`、`挑眉审视`、`礼貌疏离`、`闭目沉吟`、`浅淡自嘲`）；**禁止纯五官解剖**（眉/眼/睑/唇/嘴角/下颌/瞳孔/睫毛/鼻/脸等），五官物理变化只进 `visualCue` |
| `eyes` | enum | 否 | `open` / `closed` / `narrowed` / `wide` / `occluded`；**禁止 null**；`faceOccluded=false` 时允许单侧 `occluded`（半遮面），但不得与 `mouth` 同时为 `occluded` |
| `mouth` | enum | 否 | `closed` / `talking` / `smile` / `frown` / `open_wide` / `occluded`；**禁止 null**；规则同 `eyes` |
| `usageContexts` | array\<string\> | 否 | 恰好 **1–2** 个非空、去重标签；必须是抽象后的**可复用 RP 触发情景**（如 `面对沉重真相或棘手妥协时`、`评估局势、审慎追问时`）；每个至少 4 个字符；禁止 `剧情对话`/`常规对话`/`战斗指挥` 等废话，禁止照抄单次事件（如 `审阅申请`） |
| `evidenceSource` | enum | 否 | `visual` / `script` / `alias` / `ref` / `visual+script` / `visual+alias` / `visual+ref` / `visual+ref+script` / `visual+script+alias` / `visual+ref+script+alias` / `human` |
| `confidence` | number | 否 | 见 §13.3 分段；`<0.70` 视为缺证据，禁止提交 |
| `visualCue` | string | 否 | 非空中文视觉描述，**专职五官物理变化**（如 `眉峰微蹙、嘴角轻抿`）；只描述可复核差异，不得抄写台词 |
| `reviewStatus` | string | 是 | 可选；`auto` / `verified`，默认 `auto`。`verified` 表示人工已复核，批跑与组继承不得覆盖；`data/overrides/` 补丁始终最后覆盖并默认写 `verified` |

`nuanceTags` 与 `visualCue` 的分工固定：前者回答“这是什么情绪/神态/语气”，后者回答“五官具体怎么变”。

例如 `nuanceTags: ["克制无奈", "礼貌疏离"]` + `visualCue: "眉峰微蹙、嘴角轻抿"` 合规；
`nuanceTags: ["眉眼放松", "唇线平直"]` 不合规（纯解剖，应移入 `visualCue`）。

结果文件外壳只允许 `pack`、`groupIndex`、`items`（可选 `schemaVersion`）。条目除上述字段外，还允许以下可选字段：

| 可选字段 | 类型 | 规则 |
| --- | --- | --- |
| `inheritedFromGroup` | int | 仅由 `scripts/python/tagging/apply_group_inheritance.py` 生成；标记该条目复制自 `group 0`（≥0），普通视觉结果不得携带 |
| `reviewStatus` | string | `auto` / `verified`，默认 `auto`；`verified` 条目不得被批跑或组继承覆盖，`data/overrides/` 补丁可最后覆盖并默认置为 `verified` |
| `bodyNote` | string | 可选；**体态主生效字段**（主线 `fad2f51` 冻结）。自由编辑的简短客观中文全身视觉体态描述（如 `焦黑血衣濒死`、`背武器箱`、`暗影遮面`）；新标数据允许**只填 `bodyNote`、完全省略 `bodyCondition`**。非空时视为非正常体态：同组同情绪优先选用常规图，若某情绪仅有异态图则绝不封杀，向导演透出 `情绪(bodyNote)` 且编译器自动剥括号命中 |
| `bodyCondition` | enum | 可选辅助/兜底分类（仅在未填 `bodyNote` 时提供默认中文兜底，主线 `fad2f51` 冻结）。推荐精简 5 分类：`normal` / `injured` / `armed_or_prop` / `silhouette` / `special_form`；旧值 `battle_damaged` / `severe_injury` / `dying` 仅作历史兼容别名保留 |

组继承不再依赖 manifest 的 `inheritFaceFromGroup` 标记，而是按差分序号结构自动判定；四维状态仍按从组独立标注。

```json
{
  "pack": "char_003_kalts_1",
  "groupIndex": 0,
  "items": [
    {
      "id": "char_003_kalts_1|0|char_003_kalts_1",
      "coreEmotion": "平静",
      "faceOccluded": false,
      "nuanceTags": ["克制无奈", "礼貌疏离"],
      "eyes": "open",
      "mouth": "closed",
      "usageContexts": ["面对沉重真相或棘手妥协时", "评估局势、审慎追问时"],
      "evidenceSource": "visual+script",
      "confidence": 0.86,
      "visualCue": "眉峰微蹙、嘴角轻抿，上眼睑略压低，绿瞳平视。"
    }
  ]
}
```

**禁止 `cells`、禁止旧字段 `emotion` / `secondaryEmotion`、禁止多余顶层字段。**

### 13.3 `evidenceSource` 与置信度分段

| `evidenceSource` | 含义 | `confidence` |
| --- | --- | --- |
| `visual` | 仅视觉可复核差异 | `0.70–0.84` |
| `script` | 仅剧本溯源强信号 | `0.70–0.84` |
| `alias` | 仅官方 alias/expression 命名信号 | `0.70–0.84` |
| `ref` | 仅参考带/同角色基准对照 | `0.70–0.84` |
| `visual+script` | 视觉与剧本双信号一致 | `0.85–0.95` |
| `visual+alias` | 视觉与官方 alias 双信号一致 | `0.85–0.95` |
| `visual+ref` | 视觉与参考带双信号一致 | `0.85–0.95` |
| `visual+ref+script` | 视觉 + 参考带 + 剧本三信号一致（无 alias） | `0.85–0.95` |
| `visual+script+alias` | 视觉 + 剧本 + alias 三信号一致 | `0.85–0.95` |
| `visual+ref+script+alias` | 视觉 + 参考带 + 剧本 + alias 四信号一致 | `0.85–0.95` |
| `human` | 人工复核 | `0.70–0.95` |

- 双/多信号（含 `visual+` 前缀的组合）不得低报成单信号来规避门线；单信号也不得虚报 ≥0.85。
- `alias` / `ref` 不再默认视为强信号：只有与 `visual` 组成双/多信号时才进入 `0.85–0.95`。
- `confidence < 0.70` 一律拒绝，必须补证据或标记 `faceOccluded` 后重标。

### 13.4 四维状态（`outfit` 首位）

多包/多 group 的对比图与状态结果必须按固定 5 项输出，`outfit` 必须位于首位：

```text
outfit → prop → pose → sceneUsage → shortLabel
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `outfit` | string | 服装/制服/披风等外观状态；首位 |
| `prop` | string | 手持或随身道具；无则写 `无` |
| `pose` | string | 站姿/手势/朝向 |
| `sceneUsage` | string | 典型使用场景（战斗/汇报/安抚/日常…） |
| `shortLabel` | string | 中文短标签，供 UI 下拉直接显示 |

状态结果文件：

```json
{
  "pack": "avg_4046_ebnhlz_1",
  "groups": [
    {
      "groupIndex": 0,
      "outfit": "深色斗篷与紫灰内衬",
      "prop": "发光晶体法杖",
      "pose": "持杖侧身站立",
      "sceneUsage": "战斗施术",
      "shortLabel": "常规持杖",
      "items": []
    }
  ]
}
```

- **废弃旧写法「道具|姿态」**；状态结果禁止 `poseState`、`packRole`、`stateLabel`、
  `visualDiff`（这些仍是 `character_catalog.json` 的实体字段，不进入状态结果）。
- `items` 可选；一旦出现，条目必须符合 §13.2。

### 13.5 剧本溯源与产物边界

- 6 类溯源（立绘表情、角色多包/多 group、BG、BGM、CG、SFX）由
  `scripts/python/tagging/script_context.py` 生成，输入只读
  `reference/game_assets/1_stories`。
- 产物（含官方台词摘录）**只能**落在 `reference/tagging_tasks/**/prompts/`；该目录在
  `reference/` 隔离区内，永不入库。历史批次仅保留在
  `reference/_deprecated_tagging_work_202611/`，不再写入。
- 严禁把台词、剧本正文、第三方图床打标写入 `data/`；`data/` 只接收去文本化的
  情绪/状态标签与置信度。
- 跨组继承按**差分序号结构对齐**判定，不再使用像素 `MAE` 门槛：同一 `pack` 下把
  sprite 归一为 `base` 与 `N`（`base$1` / `base$2` → `base`；`1$1` / `1$2` → `1`），
  集合完全一致即结构对齐。对齐时由 `group 0` 继承全部表情字段（`coreEmotion` /
  `faceOccluded` / `nuanceTags` / `eyes` / `mouth` / `usageContexts` /
  `evidenceSource` / `confidence` / `visualCue`），写 `inheritedFromGroup: 0`，
  保留目标 `groupIndex`；四维状态（outfit / prop / pose / sceneUsage / shortLabel）
  仍按从组独立标注，不随面部继承。序号不对齐才回退独立打标。
- 目标结果中 `reviewStatus=verified` 或 `evidenceSource=human` 的人工条目不得被继承或
  批跑覆盖；`data/overrides/` 的面部补丁在继承后最后应用，并默认标记
  `reviewStatus=verified`。
- SFX 溯源：以 `[PlaySound]` 命中的行为锚点，抽取前后 3–5 行内的伴随演出指令
  （如 `[CameraShake]`、`[Blocker]`、`[Character]` 动作、背景/特效切换），并汇总高频
  共现模式，辅助判别武器、爆炸与环境音。
- BGM 溯源：合并 PRTS 官方曲名与归属活动（`bgm_catalog.json` 的 `displayName`、
  `bank` 中的活动标识）与剧本高频使用环境（章节 / 背景 / 特效），作为联合上下文；
  不得只凭曲名臆断用途。

### 13.6 迁移与复验

- 旧 17 情绪 schema 的结果文件不兼容，统一移入
  `reference/_deprecated_tagging_work_202611/_discarded_face_b1/`，等待按本节重标。
- 复验命令：

```powershell
$env:PYTHONNOUSERSITE='1'; python scripts/python/tagging/validate_face_results.py
$env:PYTHONNOUSERSITE='1'; python scripts/python/tagging/validate_pose_results.py
$env:PYTHONNOUSERSITE='1'; python scripts/python/tagging/apply_group_inheritance.py
$env:PYTHONNOUSERSITE='1'; python scripts/python/tagging/build_needs_review.py
```

`build_needs_review.py` 只读表情结果，输出 `data/checks/needs_review.json`：
`confidence < 0.78` 或 `evidenceSource` 为单信号（visual / script / alias / ref）
的条目入列，`reviewStatus=verified` 与 `evidenceSource=human` 的人工条目除外。

### 13.7 半遮面、证据下限与裁切防护（v5：per-sprite 判定）

**半遮面判定（`validate_face_pages.py` / `validate_face_results.py` 硬校验）：**

- `faceOccluded=true` 仅允许两种情形，且 `coreEmotion=null`：
  1. `eyes=occluded` 且 `mouth=occluded`；
  2. **当前 sprite 单条目**确有 `imageIssues`（确实无法判读的异常格）。
- 仅遮眼（眼罩/墨镜/刘海）或仅遮嘴（口罩/围巾/手）：`faceOccluded=false`，必须结合可见半脸给出 13 词之一，并把被遮部位如实记为 `occluded`。
- `eyes` / `mouth` 一律不得为 `null`；`faceOccluded=false` 时禁止两者同时为 `occluded`。
- 校验器同时核对 `coreEmotion` 与 `faceOccluded` 的互斥关系，禁止用情绪词兜底全遮面。
- **禁止整页连坐/整页豁免**：同一页内 A 格有 `imageIssues` 只豁免 A 格，B 格仍按自身 eyes/mouth 与可见性判定。

**证据下限（按当前 sprite 单条目判定）：**

- `faceOccluded=false` 且**当前 sprite**无 `imageIssues` 时，`evidenceSource` 必须覆盖该 sprite 的可用信号：
  - manifest 有有效 `refband` → 必含 `ref`（`refband` 是页/组级共享信号，仍按整页提供）；
  - **当前 sprite** 的 `scriptHitCount > 0` → 必含 `script`；
  - **当前 sprite** 的 `alias` 非空 → 必含 `alias`。
- 同页 A 有 alias/script 而 B 无时，只对 A 施加对应证据要求，B 不因 A 的信号被连坐。
- 存在上述信号却降级成 `visual` 会被校验器拒绝；`imageIssues` 仅豁免**上报该问题的 sprite**，不豁免同页其它条目。

**diffUnion 裁切防护：**

- 差分掩膜：最小连通域 ≥40px；ROI 外用粗阈值 `t=24–32` + 5×5 开运算，头部 ROI（主体顶部 0–45%）内用细阈值 `t=10–12` + 3×3 开运算；只保留与头部 ROI 相交的连通域。
- 单边上限 `min(360, 0.45×主体高)`；超限按 `diffUnion → faceRect → 伴生 AVG faceRect → 头部 ROI` 回退，禁止把裁切 clamp 成全图。
- 页面硬阻断：单边 >360、>0.45×主体高、或格内脸短边 <48px 时写 `cropIssues`、页面 `blocked`，不生成页、不送 VLM、批次 FAIL。
- 清单必须记录 `cropDecision`：`source` / `box` / `threshold` / `cc` / `blocked`（可选 `limit`、`subjectBox`、`faceShort`、`faceShortInCell`、`fallbackFrom`）。
- 合成器静态断言：整身差分（`isWholeBody` 或 `raw≈base>512`）只允许整身裁脸，绝不 resize 贴进 `faceRect`；hub `alphaTex` 必须传入，alpha 文件缺失或尺寸不符直接报错，不得静默无掩膜。

## 14. 复验清单

```powershell
pnpm guard        # 确认 data/** 扩展名、体积、角色卡字段
pnpm check        # Biome + tsc + guard
```

- `data/generated/*.json` 只允许 JSON；`reference/`、`dist/`、媒体文件不得进入提交。
- 重新生成后检查：条目数、字节数、`schemaVersion`、`availability` 是否与本文一致。
- 若上游 PRTS 清单或本地素材变化，`--refresh` 后的字节变化是预期行为；不要为了保持字节一致而跳过刷新。

## 15. `bgm_semantics.json`（旁路语义表，已冻结）

> 契约状态：**已获主线确认冻结（2026-11-29）**。
> 路径：`data/generated/bgm_semantics.json`
> 校验脚本：`scripts/python/tagging/validate_bgm_results.py`
> 上下文生成：`scripts/python/tagging/build_bgm_context.py`（上下文只落 `reference/tagging_tasks/bgm/prompts/`，永不入库）

### 15.1 顶层结构

与 `background_semantics.json` 一致，顶层为纯映射表 `Record<bgmKey, BgmSemanticEntry>`（键严格对齐 `data/generated/bgm_catalog.json` 的 `bgm` 键集；按键排序、2 空格缩进、末尾换行、无时间戳）。

### 15.2 条目字段（`BgmSemanticEntry`）

| 字段 | 类型 | 可空 | 规则与说明 |
| --- | --- | --- | --- |
| `titleZh` | string \| null | 是 | 官方中文曲名；早期无官方中文名的通用基础曲允许为 `null` |
| `activity` | string \| null | 是 | 所属活动或主线章节中文名；通用基础曲允许为 `null` |
| `region` | string \| null | 是 | 泰拉地域/阵营，复用 `background_semantics.json` 规范地域词表（`维多利亚 / 乌萨斯 / 炎国 / 哥伦比亚 / 罗德岛 / 拉特兰 / 伊比利亚 / 萨尔贡 / 谢拉格 / 莱塔尼亚 / 龙门 / 叙拉古 / 雷姆必拓 / 东国 / 汐斯塔 / 卡西米尔 / 卡兹戴尔 / 米诺斯 / 玻利瓦尔 / 萨米 / 阿戈尔 / 巴别塔 / 通用`）；无特定地域写 `"通用"` 或 `null` |
| `moods` | array\<string\> | 否 | 恰好 **2–4** 个非空、去重核心氛围情绪词（如 `舒缓`、`温情`、`悲凉`、`压抑`、`紧迫`、`热血`） |
| `scenes` | array\<string\> | 否 | 恰好 **2–4** 个非空、去重适用演出场景标签（如 `疗伤独处`、`日常闲谈`、`战前对峙`、`火场危机`） |
| `intensity` | enum | 否 | `"calm"` / `"mid"` / `"intense"`；1:1 对应主线数字强度 `1` / `2` / `3` |
| `summary` | string | 否 | 一句话中文配乐适用与忌用简述（12–90 字）；**严禁包含剧情对话引号或剧本台词原句** |
| `contrastUse` | string \| null | 是 | 可选，反差配乐适用提示（如“欢快旋律配残酷真相时的心理反差”）；不适用时写 `null` |
| `keywords` | array\<string\> | 否 | 恰好 **3–8** 个非空、去重检索关键词（可含曲名、活动、地域、乐器/风格与典型场景词） |

### 15.3 样例

```json
{
  "ponder": {
    "titleZh": null,
    "activity": null,
    "region": "通用",
    "moods": ["沉思", "克制", "略带忧虑"],
    "scenes": ["密室复盘", "情报分析", "战后反思"],
    "intensity": "calm",
    "summary": "低回克制的通用思考铺垫曲，适合冷静推理、战略复盘与沉重谈话；忌用于轻松搞笑或激烈交火场景。",
    "contrastUse": null,
    "keywords": ["思考", "复盘", "调查", "低沉", "克制", "通用"]
  }
}
```

## 16. `generic_npc_semantics.json`（旁路语义表，已冻结）

> 契约状态：**已获主线确认冻结（2026-11-29；2026-12-08 增补可选 `race` 维度并对齐 PRTS Wiki 36 官方泰拉种族真源）**，供主线编入 `/catalog/generic_npcs.tsv`。
> 路径：`data/generated/generic_npc_semantics.json`

### 16.1 顶层结构

顶层为纯映射表 `Record<packId, GenericNpcSemanticEntry>`（键为通用 NPC 立绘包 id，覆盖原版 `generic` 及经核验的通用原型包；按键排序、2 空格缩进、末尾换行、无时间戳）。

### 16.2 条目字段（`GenericNpcSemanticEntry`）

| 字段 | 类型 | 可空 | 规则与说明 |
| --- | --- | --- | --- |
| `region` | string | 否 | 复用 `background_semantics.json` 规范地域词表；无法归属或跨地域通用统一写 `"通用"`，**严禁空串、`"无"` 或 `"其他"`** |
| `role` | enum | 否 | 18 项受控职业/身份枚举之一（15 项人类身份：`士兵` / `佣兵` / `警卫` / `骑士武人` / `平民` / `学生` / `村长长老` / `贵族官员` / `医生科研` / `商贩工人` / `演艺文媒` / `帮派匪徒` / `囚犯` / `感染者` / `宗教人员`；3 项可行动非人角色：`动物生物` / `机械无人机` / `灵体异类`） |
| `gender` | enum | 否 | `"male"` / `"female"` / `"unknown"`；非人三类（`动物生物` / `机械无人机` / `灵体异类`）或完全蒙面无法判别性别时统一记 `"unknown"`；所有可行动/可交互的非人角色（动物、羽兽、源石虫、海嗣、无人机、机械体、墨魉、精怪等）均须保留在本表内，不得当作异常剔除 |
| `ageGroup` | enum | 否 | `"child"` / `"youth"` / `"adult"` / `"elder"` / `"unknown"` |
| `race` | string | 可选 | **2026-12-08 增补**（运行时 Schema 宽容放行 `NonEmptyStringSchema.optional()`，向后兼容旧数据）。标准值以 PRTS Wiki《泰拉大典:泰拉生态调查报告》与干员 SMW 真源为准，共 **36 个官方泰拉人类种族** + **4 个工程安全兜底值**（详见 §16.3）；新标条目须同时将外貌种族特征写入 `visualBrief` 并将标准 `race` 写入 `keywords` |
| `visualBrief` | string | 否 | **15–30 字**中文核心外观锚点（须包含辨识度服饰、装备或耳/角/尾/光环等体态特征，如 `维多利亚灰甲步兵、持长枪、戴半面罩`），严禁空泛词与台词 |
| `keywords` | array\<string\> | 否 | 恰好 **3–6** 个非空、去重剧本高频称呼与检索词 |

### 16.3 种族词表（PRTS 真源 36 + 4）与防穿帮兼容规则

1. **36 个官方泰拉人类种族**（`GENERIC_NPC_TERRA_RACES`，汉字严格对齐 PRTS 官标，注意 **`札拉克`** 与 **`阿纳缇`**）：
   `阿达克利斯`（鳄/恐龙）、`阿戈尔`（海洋生物）、`阿斯兰`（狮）、`阿纳缇`（鼬/水獭/浣熊）、`阿纳萨`（东行萨卡兹分支）、`埃拉菲亚`（鹿）、`安努拉`（蛙）、`德拉克`（西方火龙）、`杜林`（矮人）、`斐迪亚`（蛇）、`菲林`（猫科）、`丰蹄`（牛/骆驼）、`鬼`（日本鬼族）、`精灵`（精灵）、`卡普里尼`（羊）、`卡特斯`（兔）、`库兰塔`（马/斑马）、`黎博利`（鸟/飞禽）、`龙`（东方龙）、`鲁珀`（狼）、`曼提柯`（蝎狮）、`佩洛`（犬/狗）、`皮洛萨`（树懒）、`匹特拉姆`（龟鳖）、`麒麟`（麒麟）、`奇美拉`（嵌合体）、`瑞柏巴`（鬣狗）、`萨弗拉`（蜥蜴）、`萨卡兹`（恶魔/魔族）、`萨科塔`（天使/光环）、`塞拉托`（犀牛）、`瓦伊凡`（双足飞龙）、`沃尔珀`（狐）、`乌萨斯`（熊）、`依特拉`（麝鹿/獐）、`札拉克`（鼠/啮齿类）。
2. **4 个工程安全兜底值**（`GENERIC_NPC_RACE_FALLBACKS`）：
   - `无显著特征`：露脸但无可见兽耳/角/翼/光环（人耳形或帽/发完全遮耳）；对上半身通常无显眼兽耳/角种族（`黎博利`/`阿戈尔`/`杜林`/`萨弗拉`/`阿达克利斯`/`斐迪亚`/`安努拉`/`阿纳萨`/`匹特拉姆`/`依特拉`/`皮洛萨`/`奇美拉`）高安全兼容，对强显性特征种族作低优先级次选；
   - `蒙面遮挡`：头盔/面罩/防毒面具/兜帽/黑影全遮；对全部人形种族安全兜底；
   - `兽耳未细分`：明显露兽耳但画风+剧情均无法笃定具体犬/猫/狼/狐；**仅兼容短/中兽耳系**（`菲林`/`佩洛`/`鲁珀`/`沃尔珀`/`阿斯兰`/`札拉克`/`库兰塔`/`乌萨斯`/`阿纳缇`/`瑞柏巴`），对无兽耳/角翼/光环种族及长兔耳 `卡特斯` 视为硬冲突排除；
   - `非人形`：动物生物/机械无人机/海嗣/灵体异类；与全部人形种族双向硬隔离。
3. **打标红线**：宁标 `兽耳未细分` 绝不把明显兽耳误标为 `无显著特征`；显眼长兔耳（`卡特斯`）、光环（`萨科塔`）、恶魔角（`萨卡兹`）、牛/鹿/羊角尽量直标精确族名。

### 16.4 样例

```json
{
  "avg_npc_228_1": {
    "region": "维多利亚",
    "role": "士兵",
    "gender": "male",
    "ageGroup": "adult",
    "race": "蒙面遮挡",
    "visualBrief": "维多利亚灰甲步兵、持长枪、戴半面罩",
    "keywords": ["维多利亚士兵", "城防兵", "步兵", "长枪兵", "守卫", "蒙面遮挡"]
  }
}
```

## 17. `sfx_semantics.json`（旁路语义表，已冻结）

> 契约状态：**已获主线确认冻结（2026-11-30）**，供主线 Wave 6B-2 热插拔消费。
> 路径：`data/generated/sfx_semantics.json`
> 校验脚本：`scripts/python/tagging/validate_sfx_results.py`
> 上下文与声学指纹生成：`scripts/python/tagging/build_sfx_context.py`（上下文与声学特征仅落 `reference/tagging_tasks/sfx/` 隔离区，永不入库）

### 17.1 顶层结构

与 `background_semantics.json` / `bgm_semantics.json` / `generic_npc_semantics.json` 一致，顶层为纯映射表 `Record<sfxKey, SfxSemanticEntry>`（键集合严格覆盖 `data/generated/sfx_catalog.json` 的 `sfx` 与 `missing` 全部 1,586 条；按键排序、2 空格缩进、末尾换行、无时间戳）。

### 17.2 条目字段（`SfxSemanticEntry`）

| 字段 | 类型 | 可空 | 规则与说明 |
| --- | --- | --- | --- |
| `category` | enum | 否 | 8 类受控英文大类之一：`combat` / `arts_magic` / `movement` / `object` / `environment` / `comm_ui` / `body_voice` / `stinger` |
| `nameZh` | string | 否 | **3–10 字**简明中文声效名（如 `"重型金属门液压开启"`、`"源石法术蓄力爆鸣"`）；严禁包含对话引号 |
| `scenes` | array\<string\> | 否 | 恰好 **2–4** 个非空去重典型触发动作或演出情境；严禁包含对话引号 |
| `intensity` | enum | 否 | `"calm"` / `"mid"` / `"intense"`（与 BGM 三档强度枚举完全一致） |
| `isLoopable` | boolean | 否 | 是否适合作为循环环境/持续铺底音使用（`true` = 循环铺底，`false` = 单发瞬态） |
| `keywords` | array\<string\> | 否 | 恰好 **3–6** 个非空去重检索同义词与拟声词（如 `["爆炸", "轰鸣", "炮击"]`）；严禁包含对话引号 |

### 17.3 归类与循环边界说明（30 条试点定稿）

1. **`body_voice` 边界**：除人体生理/发声（心跳、呼吸、咳嗽、惨叫、叹气、笑声）外，明确涵盖**非人/异兽嘶鸣**（如 `mon3tr_n`）与**掌掴类肢体情绪碰撞**（如 `d_avg_slap`）；正规冷热兵器交锋与拳脚格斗（`fightgeneral` / `d_gen_sheildimpact`）归 `combat`。
2. **`arts_magic` 与 `combat` 切分**：凡涉及源石技艺施法、护盾强化、超自然元素能量释放与爆发（如 `b_char_defboost`、`p_skill_chimera`、`e_atk_magic_*`）归 `arts_magic`；物理冷热兵器、箭矢、枪械与常规爆破归 `combat`。
3. **`isLoopable` 判定**：严格按「声学与用法上是否可循环铺底」综合判定（结合 `_loop`/`_amb` 命名、剧本 `[PlaySound(..., loop=true)]` 占比及 WAV 尾段能量比 `tailEnergyRatio`），不唯时长论（例如 10.6s 自然衰减的仪式钟鸣 `d_avg_bigbell` 为 `false`，而风雪 `d_avg_snowstormflp`、心跳 `d_gen_heartbeat`、警报 `alarmenter` 为 `true`）。

### 17.4 样例

```json
{
  "d_gen_explo_n": {
    "category": "combat",
    "nameZh": "剧烈爆炸冲击轰鸣",
    "scenes": ["炸药炮弹猛烈引爆", "战场炮火轰塌防线", "白闪震屏高危爆破"],
    "intensity": "intense",
    "isLoopable": false,
    "keywords": ["爆炸", "轰鸣", "炮击", "爆破", "巨响"]
  }
}
```

## 18. `worldbook_portrait_map.json`（多版本世界书 ↔ 角色立绘映射表，已冻结）

> 契约状态：**已冻结（2026-11-30）**，供主线 Wave 6C-1B（开播前依据激活世界书自动锁定多形态立绘）与后续世界书形态切换面板消费。
> 路径：`data/generated/worldbook_portrait_map.json`
> 解析脚本：`scripts/python/tagging/parse_worldbook_meta.py`
> 生成脚本：`scripts/python/tagging/build_worldbook_portrait_map.py`
> 校验脚本：`scripts/python/tagging/validate_worldbook_portrait_map.py`
> 零正文红线：**严禁包含任何世界书条目 `content` 正文、正文摘要或触发词 `key`/`keysecondary`**；仅保存条目元数据（`uid`、`comment`、版本号）及关联的 `entityId` / `packId` / `fallbackPackId` / `formTag`。

### 18.1 顶层结构

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | :---: | --- |
| `schemaVersion` | `1` | 是 | 契约版本号（固定整型 `1`） |
| `versions` | `string[]` | 是 | 覆盖的世界书版本号有序数组，当前为 `["v0.1","v0.2","v0.3","v0.4","v0.5"]` |
| `controlledFormTags` | `string[]` | 是 | 受控形态标签全集（11 枚举）：`常规` / `异格` / `升变` / `幼年` / `早年` / `巴别塔` / `898年` / `换装` / `战损` / `变格` / `异态` |
| `uidReuseGuards` | `UidReuseGuard[]` | 是 | 跨版本非角色 UID 复用为角色的护栏列表（`uid=465`/`839` 在 `v0.1` 为非角色条目，在 `v0.2+` 复用为角色条目）；运行时按 UID 命中前须先校验 `comment` 前缀或版本号 |
| `stats` | `object` | 是 | 汇总计数（`totalEntries` / `exactMatched` / `fallbackOnly` / `unmatched` / `lowConfidenceCount`），须与 `entries` 严格对账 |
| `entries` | `WorldbookPortraitMapEntry[]` | 是 | 按 `(uids[0], id)` 升序排列的语义角色形态映射数组（2 空格缩进、末尾换行、无时间戳、确定性输出） |

### 18.2 条目字段（`WorldbookPortraitMapEntry`）

| 字段 | 类型 | 可空 | 规则与说明 |
| --- | --- | :---: | --- |
| `id` | `string` | 否 | 稳定条目主键，格式 `wb:<canonicalUid>`，全表唯一 |
| `entityId` | `string \| null` | 是 | 已合流后的最终实体 ID（严格对齐 `character_catalog.json` + `character_entities.json` 合并结果，含 `portrait_layouts.json` 已核验 `online-only` 干员/NPC 实体）；严禁出现未合流的 `fromEntityId`；物理无 AVG 对话立绘时为 `null` |
| `packId` | `string \| null` | 是 | 该形态最匹配的**非冗余**立绘包 ID；**明确允许指向 `data/generated/portrait_layouts.json` 中已核验的 `online-only` 非冗余包（如 `avg_1029_Yato2_1`、`avg_1030_noirc2_1`、`avg_4244_tocka_1`、`avg_4246_dminon_1`、`avg_npc_2421_1`–`avg_npc_2430_1`，保留原始大小写）**；**强约束：严禁指向 `character_states.json` 中带 `visualDuplicateOf` 的冗余包**；缺专属形态包或无实体时为 `null` |
| `fallbackPackId` | `string \| null` | 是 | 当 `entityId != null && packId == null`（`matchStatus == "fallback_only"`）时必填，指向该实体最佳非冗余回退包（常规主包或对应异格包）；其余状态固定为 `null` |
| `formTag` | `enum` | 否 | 11 项受控简短形态标签之一：`常规` / `异格` / `升变` / `幼年` / `早年` / `巴别塔` / `898年` / `换装` / `战损` / `变格` / `异态` |
| `formDetail` | `string \| null` | 是 | 细分形态词（如 `医疗` / `近卫` / `二异` / `斗士` / `黑蛇` / `新整合运动` / `雪原` / `简略本格` / `详细本格`）；无细分时为 `null` |
| `familyName` | `string` | 否 | 归并后的角色家族中文名（供世界书形态切换面板将同一角色的本体/异格/幼年/变格聚拢展示；已消歧 `Frost（彩六）` 与 `Frost（日落即逝）`） |
| `coreName` | `string` | 否 | 清洗括号互斥说明后的核心角色名 |
| `prefix` | `enum` | 否 | 最新版本世界书前缀：`[角色]` / `[联动角色]` / `[变格角色]` / `[支援机械]` |
| `versions` | `string[]` | 否 | 该条目出现过的版本号有序数组（非空，元素均属于顶层 `versions`） |
| `uidsByVersion` | `Record<string, number[]>` | 否 | 按版本号映射的 UID 数组，键集与 `versions` 完全一致 |
| `uids` | `number[]` | 否 | 跨版本去重升序的历史 UID 集合 |
| `comments` | `string[]` | 否 | 跨版本去重保留演进顺序的历史 `comment` 集合（确保任意版本与微调版均可按 `comment` 或 `uid` 稳定命中） |
| `matchStatus` | `enum` | 否 | `"exact"`（`entityId!=null && packId!=null && fallbackPackId==null`） / `"fallback_only"`（`entityId!=null && packId==null && fallbackPackId!=null`） / `"unmatched"`（三者全 `null`） |
| `matchReason` | `string` | 否 | 机器可读的匹配、回退或人工终审原因码 |
| `confidence` | `number` | 否 | `0.0`–`1.0` 匹配置信度（正式落盘表 813 条全部 `>= 0.85`） |
| `reviewStatus` | `enum` | 否 | `"auto"`（规则/高置信度自动匹配） / `"verified"`（人工终审裁决锁定） |

### 18.3 运行时三级匹配约定（Wave 6C-1B）

1. 仅扫描当前激活世界书中 `disable === false` 且 `comment` 具备角色前缀（`[角色]` / `[联动角色]` / `[变格角色]` / `[支援机械]`）的条目；
2. 匹配优先级：**① 完整 `comment` 精确命中 `entries[].comments` → ② 清洗后的 `(coreName, formTag)` 命中 → ③ `uid` 命中**（命中 `uidReuseGuards` 中 UID 时必须校验 `comment` 前缀或版本号，防止 `v0.1` 误锁非角色条目）；
3. 锁定规则：`packId != null` 直接锁定 `entityId → packId`；`packId == null && fallbackPackId != null` 回退锁定 `entityId → fallbackPackId`；`entityId == null` 跳过不锁定。

### 18.4 样例（仅含元数据，零正文）

```json
{
  "schemaVersion": 1,
  "versions": ["v0.1", "v0.2", "v0.3", "v0.4", "v0.5"],
  "controlledFormTags": ["常规", "异格", "升变", "幼年", "早年", "巴别塔", "898年", "换装", "战损", "变格", "异态"],
  "uidReuseGuards": [
    {
      "uid": 465,
      "entryId": "wb:465",
      "nonCharVersions": ["v0.1"],
      "charVersions": ["v0.2", "v0.3", "v0.4", "v0.5"],
      "expectedPrefix": "[角色]",
      "note": "在 v0.1 中 uid=465 为非角色条目（[设定]:泰拉经济体系），运行时须按 comment 前缀或版本号二次校验。"
    }
  ],
  "stats": {
    "totalEntries": 813,
    "exactMatched": 715,
    "fallbackOnly": 46,
    "unmatched": 52,
    "lowConfidenceCount": 0
  },
  "entries": [
    {
      "id": "wb:286",
      "entityId": "char_502_nblade",
      "packId": "avg_1029_Yato2_1",
      "fallbackPackId": null,
      "formTag": "异格",
      "formDetail": "异格",
      "familyName": "夜刀",
      "coreName": "麒麟R夜刀",
      "prefix": "[联动角色]",
      "versions": ["v0.1", "v0.2", "v0.3", "v0.4", "v0.5"],
      "uidsByVersion": { "v0.1": [286], "v0.2": [286], "v0.3": [286], "v0.4": [286], "v0.5": [286] },
      "uids": [286],
      "comments": [
        "[角色]:麒麟R夜刀(异格,与本格选一开)",
        "[联动角色]:麒麟R夜刀(异格,与本格选一开)"
      ],
      "matchStatus": "exact",
      "matchReason": "exact_online_only_alter_pack",
      "confidence": 0.98,
      "reviewStatus": "auto"
    },
    {
      "id": "wb:1011",
      "entityId": "char_450_necras",
      "packId": "avg_npc_722_1",
      "fallbackPackId": null,
      "formTag": "异态",
      "formDetail": "领袖",
      "familyName": "死芒",
      "coreName": "爱布拉娜",
      "prefix": "[角色]",
      "versions": ["v0.3", "v0.4", "v0.5"],
      "uidsByVersion": { "v0.3": [1011], "v0.4": [1011], "v0.5": [1011] },
      "uids": [1011],
      "comments": ["[角色]:爱布拉娜(领袖,与幼龙、本格选一开)"],
      "matchStatus": "exact",
      "matchReason": "human_verified_early_npc_form",
      "confidence": 0.98,
      "reviewStatus": "verified"
    }
  ]
}
```
