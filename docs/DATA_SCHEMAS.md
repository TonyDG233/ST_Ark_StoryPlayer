# DATA_SCHEMAS：`data/generated/` 正式派生表

本文只描述 `data/generated/` 的 9 个正式文件，以及它们与 `data/checks/`、`data/overrides/` 的边界。
本文不修改任何数据或代码；所有样例均从对应文件逐字读取，未手编。

## 0. 状态速览

| 文件 | 状态 | 条目数 | 当前字节 | 当前行数 | schemaVersion |
| --- | --- | ---: | ---: | ---: | ---: |
| `portrait_layouts.json` | 已生成 | 1,865 个立绘包 / 14,500 个 sprite | 10,787,785 | 468,038 | 2 |
| `character_catalog.json` | 已生成 | 1,808 个角色包 + `missing[]` 6 | 4,376,296 | 182,179 | 3 |
| `alter_groups.json` | 已生成 | 38 组（37 alter + 1 patch） | 44,588 | 2,029 | 3 |
| `face_emotions.json` | **pending，尚未生成** | 0 | 不存在 | — | 计划 1 |
| `background_catalog.json` | 已生成 | 1,085 条 + `missing[]` 69 | 810,222 | 21,971 | 1 |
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
- 当前文件：`portrait_online_check.json`、`portrait_missing_report.json`、`background_online_check.json`、`character_unmapped_report.json`、`bgm_sfx_online_check.json`、`cg_online_check.json`、`sync_queue.json`、`sync_prts_verification.json`。
- 将 `checks/` 的内容提升为正式数据，必须通过对应 builder 重新生成，不能手工复制。

### 1.3 `data/overrides/`

- **人工校对补丁，永远最高优先级。**
- 三层合并顺序是：`自动基准 < AI 初标 < data/overrides`（`scripts/python/arkpipe/index_build.py:3`）。
- 合并按 `kind + identity` 进行；对象深合并，数组只在补丁数组非空时整体替换；补丁缺省的键保留基准值（`scripts/python/arkpipe/index_build.py:187-202`）。
- 只有进入合并流程时才生效，provenance 记为 `human`；`data/generated/` 的 builder 不会读取或改写 `data/overrides/`，也不会把补丁回写进生成表。
- 因此：`generated` 是基准层，`checks` 是证据层，`overrides` 是最高优先级的补丁层。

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

- 舞台坐标使用 720 单位：`width=size.x`、`height=size.y`、`left=pos.x-size.x/2`、`top=720-pos.y-size.y/2`。
- `left` 是**相对槽位中心**的偏移；槽位中心按视口 50%±24% 计算（1280 → 332.8 / 640 / 947.2，间距 307.2），不是每个角色写死同一缩放。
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
| `schemaVersion` | int | 否 | 当前为 `6` |
| `characters` | object | 否 | 键为立绘包 id；值为角色条目 |
| `entities` | object | 否 | 实体归并结果：`entityId → {canonicalName, packs, packRoles}`；未映射具名 NPC 与唯一同名已映射实体自动合并 |
| `missing` | array | 否 | 目录缺失包：`{id, packPath, frequency}` |
| `sourceVersion` | object | 否 | 输入摘要，见 §4.4 |

### 4.2 角色条目字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `name` | string \| null | 是 | 中文名；未映射且共现不足 3 次时为 `null` |
| `nameSource` | enum | 否 | `prts-wiki` / `story-cooccurrence` / `none` |
| `aliases` | array\<string\> | 否 | **只来自 PRTS `forms` 其他形态的名字**；无别名时 `[]` |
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
| `entityId` | string | 否 | 实体 id：已映射优先 `baseCharId`，未映射真名 NPC 为 `npc:<名字>`，泛称/无名为 `pack:<packId>` |
| `canonicalName` | string | 否 | 实体中文名（PRTS 真名或 `npc:<名字>` 的裸名） |
| `isGenericNpc` | bool | 否 | 泛称/无名包为 `true`；泛称永不按名字合并 |
| `packRole` | enum | 否 | `operator` / `story_default` / `outfit_or_state` / `young_or_past` / `battle_damaged` / `disguise` / `alter` / `early_npc` |
| `stateLabel` | string \| null | 是 | 中文短状态标签（`常规`/`夏装`/`升变（医疗）`/`早期NPC立绘`…）；无法由 form/包名/PRTS 职业推出时为 `null` |

`forms[].kind`：`base` / `alter` / `patch`；`forms[].source` 当前为 `prts-wiki`。

### 4.3 `nameSource`、`aliases`、`observedSpeakers`

- `nameSource:"prts-wiki"`：537 个包，PRTS `character_table`/`patchChars` 唯一命中，名字以 PRTS 为真源。
- `nameSource:"story-cooccurrence"`：1,177 个包，未映射，但紧凑窗口内最高频称呼出现 ≥3 次，保留该称呼。
- `nameSource:"none"`：94 个包，未映射且共现不足，`name:null`。
- `aliases` **不是**剧本说话人列表；它只保留同组 `forms` 中除自身外的其他名字（例如异格/升变名）。
- `observedSpeakers` 是剧本 `[Character]`/`[charslot]` 行及其后 ≤2 行内出现的 `[name="..."]` 统计，top 8；它只作旁证，不进入 `aliases`。
- 未映射包不会借用 PRTS 干员名；`charId`、`isAlter`、`sortIndex` 等保持 `null`。

`mappingReason` 当前取值：`prts:exact`、`prts:base-affix`、`prts:appellation`、`prts:token-suffix`、`prts:name-numbering`、`prts:alter-group-numbering`、`prts:name-similarity`、`prts:patch`、`npc-pack`、`no-unique-match`。

### 4.4 `sourceVersion`

```text
counts: {
  packs, characters, named, idOnly, npc, missing,
  mapped, unmapped, ambiguous, alters, sortIndexed,
  nameSources: { "prts-wiki", "story-cooccurrence", "none" }
}
hubs: "sha256:..."
prts: { latestId, clientVersion, resVersion }
stories: { fileCount, sha256, totalBytes }
```

`counts.characters` 是角色条目数，不是剧本角色数；`counts.mapped` 是 PRTS 唯一命中包数。`counts.packs=1814` = 1,808 个 `characters` 条目 + 6 个 `missing[]` 包。

### 4.5 真实样例（`character_catalog.json:180255-180283`）

```json
    "avg_npc_2326_1": {
      "aliases": [],
      "alterGroup": [],
      "alterGroupId": null,
      "baseCharId": null,
      "chapters": [
        "activities/level_act21mini_st06"
      ],
      "charId": null,
      "defaultPack": "avg_npc_2326_1",
      "form": "npc",
      "forms": [],
      "frequency": 14,
      "isAlter": null,
      "mappingReason": "npc-pack",
      "name": null,
      "nameSource": "none",
      "observedSpeakers": [],
      "packPath": "4_visual_assets/characters/avg_npc_2326_1",
      "sortIndex": null,
      "sprites": [
        {
          "alias": "",
          "alpha": null,
          "isWholeBody": false,
          "name": "avg_npc_2326_1$1"
        }
      ]
    },
```

> 已映射角色样例见 `avg_225_haak_1`（`character_catalog.json:3`）；多形态样例见 `avg_1037_amiya3_1`（`alterGroupId="char_002_amiya"`，3 个 forms）。

### 4.6 生成、幂等与覆盖

```powershell
uv run --project scripts/python python scripts/python/fetch_prts_character_meta.py
uv run --project scripts/python python scripts/python/build_character_catalog.py
```

- 输出：`data/generated/character_catalog.json` + `data/generated/alter_groups.json`；`--audit-only` 只写 `data/checks/character_unmapped_report.json`。
- `characters` 按“干员 `sortIndex` → 名字 → id；NPC/未映射在后按名字 → id”固定排序；其余键递归排序。
- 序列化 `indent=2`、末尾换行、无时间戳；同一输入与同一 PRTS 缓存下重复运行字节一致。
- 每次运行覆盖 `--out` 与 `--alter-out`；缺 PRTS 缓存时必须显式 `--skip-prts`，否则直接报错，不会静默降级。
- 实体归并：未映射且 `nameSource:"script_solo_focus"` 的非泛称 NPC，若与唯一已映射具名实体同名则自动并入；人工补丁写在 `data/overrides/character_entities.json`，`merges` 支持 `{"entityId":"...","fromEntityId":"npc:阿米娅"}` 整实体并入，已有文件不会被模板覆盖。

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

**当前状态：文件不存在，条目数 0，字节数不适用。本节是计划契约，不是已生成数据；禁止伪造样例。**

计划生成脚本：`scripts/python/build_face_emotions.py`（尚未创建）。
计划输入：`data/generated/portrait_layouts.json`、`reference/game_assets/3_ui_and_specs/char_sprite_hubs.json`、`reference/prts_cache/avg_character.json`。
计划输出：`data/generated/face_emotions.json`。

### 6.1 计划 schema

```json
{
  "schemaVersion": 1,
  "sourceVersion": {
    "portraitLayoutsSchema": 2,
    "hubsSha256": "sha256:<hex>",
    "prts": { "latestId": 0, "resVersion": "<string>" }
  },
  "faces": {
    "<portraitId>": {
      "baseSprite": "<sprite name>",
      "groups": [
        {
          "groupIndex": 0,
          "faceRect": [0, 0, 0, 0],
          "expressions": [
            {
              "key": "<official alias or expression token>",
              "sprite": "<sprite name>",
              "source": "prts-alias",
              "provisional": true
            }
          ]
        }
      ]
    }
  },
  "missing": [
    { "id": "<portraitId>", "reason": "no-alias" }
  ]
}
```

字段约定（计划，未定稿）：

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `schemaVersion` | int | 否 | 计划 `1` |
| `sourceVersion` | object | 否 | 输入快照；不写时间戳 |
| `faces` | object | 否 | 键为立绘包 id |
| `faces[].baseSprite` | string | 是 | 与 `portrait_layouts.bodySprite` 对齐 |
| `faces[].groups` | array | 否 | 与 `portrait_layouts.groups[]` 对齐 |
| `groups[].groupIndex` | int | 否 | group 下标 |
| `groups[].faceRect` | `[number,number,number,number]` | 是 | 与 `portrait_layouts.groups[].faceRect` 同口径 |
| `groups[].expressions` | array | 否 | 表情 token → sprite 的确定性映射 |
| `expressions[].key` | string | 否 | **原始 alias/expression token**，不猜中文情绪 |
| `expressions[].sprite` | string | 否 | 对应 sprite 名 |
| `expressions[].source` | enum | 否 | 计划 `prts-alias` / `hub-alias` / `story-prior` |
| `expressions[].provisional` | bool | 否 | 非官方确认的映射必须为 `true` |
| `missing` | array | 否 | `{id, reason}`，不写假数据 |

### 6.2 计划规则

- 只使用可复核的官方/半官方标识：PRTS `array[].alias`、hub `sprites[].alias`；不把没有来源的语义猜测写成正式值。
- 若要接入 8 项中文情绪枚举（`平静/开心/微笑/沉思/严肃/惊讶/生气/担忧`），必须另建显式映射并保留 `provisional`/`source`；不能直接假设 `1$1` 等编号对应某个情绪。
- 没有任何 alias/expression 的包写入 `missing[]`，不伪造 `expressions`。
- 生成后应与 `portrait_layouts.groups[]` 做一致性校验：`portraitId/groupIndex/sprite` 必须存在，`faceRect` 必须与布局表同值。

### 6.3 幂等与覆盖

- 尚未生成，因此没有当前字节/条目数，也没有覆盖行为。
- 计划沿用其他 builder 的确定性规则：键排序、`indent=2`、末尾换行、无时间戳；同一输入重复运行字节一致；全量覆盖目标文件。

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
   - `docs/ARCHITECTURE_BLUEPRINT.md:690` 写“BGM 唯一 key 299”，`data/README.md:64` 写“295 个基名”；两者分别指剧本引用 key 与合并 intro/loop 后的曲目基名，不是同一计数。本文 §8.3 已固定该口径。

## 13. 复验清单

```powershell
pnpm guard        # 确认 data/** 扩展名、体积、角色卡字段
pnpm check        # Biome + tsc + guard
```

- `data/generated/*.json` 只允许 JSON；`reference/`、`dist/`、媒体文件不得进入提交。
- 重新生成后检查：条目数、字节数、`schemaVersion`、`availability` 是否与本文一致。
- 若上游 PRTS 清单或本地素材变化，`--refresh` 后的字节变化是预期行为；不要为了保持字节一致而跳过刷新。
