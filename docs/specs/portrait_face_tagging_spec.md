# 立绘表情打标施工规范（Portrait Face Tagging Spec）

- 版本：v1.2（调整 §1.6 口径为「全量 AI 可用初稿 + 置信度分级 + 渐进式低分优先人工校对」）
- 状态：现行生效（已按双线隔离投入运行）
- 适用范围：`portrait_face` 资产域；`portrait_pose`、`bg`、`cg`、`bgm`、`sfx` 复用同一套隔离与原子分包原则
- 关联规范：`docs/DATA_SCHEMAS.md §13`（13 核心情绪、faceOccluded、nuanceTags、usageContexts、evidenceSource、四维状态）

---

## 0. 三条不可违背的总原则

1. **数据零截断**：任何“每页格数”限制只决定**分多少页**，绝不决定“每个角色保留几个差分”。每包每组 100% 有效差分必须进入任务队列。
2. **真正的表情上下文**：Agent 不得只看孤立 4 格。必须拿到该组完整差分索引、当前页在谱系中的位置、01 BASE 常态锚点、参考带，以及剧本触发上下文。
3. **分页即分包**：最小任务单元是 `pack|group|page`，每页独立 manifest / prompt / result / validator；整组所有页 PASS 才允许合并。

---

## 1. 核心理念与上下文原则

### 1.1 数据零截断

- 设某组有效差分总数为 `D`（不含 base、不含 `[alpha]` 遮罩、不含无脸贴片），则：
  - 页数 `P = ceil(D / 3)`；
  - 第 `i` 页包含 `01 BASE` + 第 `3*(i-1)+1` 至 `min(3*i, D)` 个差分；
  - 所有页的差分并集必须**恰好等于**该组全部有效差分集合，不允许重复、遗漏、截断。
- 若 `D = 0`（单 sprite 组），不生成表情页，记录为 `singleSprite: true`；这是“无差分可标”，不是“抽样跳过”。
- 禁止任何形式的“每角色最多 N 个差分”“每包只取前 N 张”“Top N 差分”规则。

### 1.2 每页清晰度约束

- 每页固定：**1 个 BASE 锚点 + 最多 3 个待标差分 = 最多 4 格**。
- 该约束只影响分页数量；不得用于削减数据。
- 单格最小边 ≥ 320px（输出画布），源裁切不足时按 §4 兜底放大；不得用低分辨率凑格。

### 1.3 真正的表情上下文

每个页面的 prompt 与随附材料必须包含：

1. **完整差分索引**：该组全部差分的 `sprite / alias / diffIndex`，标明当前页覆盖的切片与总页数。
2. **常态锚点**：`01 BASE` 是该角色/该组的常态 0 点；冷脸角色默认标 `平静`；其余差分按“相对 BASE 的五官变化 + 组内谱系位置 + 剧本 + alias”判定。
3. **表情谱系位置**：当前差分在整组中的序号、相邻差分（前一/后一）的 alias 与已确认标签（若有），避免把“渐变中间态”误判为极端情绪。
4. **参考带**：仅按 §4 规则生成，标注 `REFERENCE ONLY - DO NOT LABEL`；参考带只用于幅度校准，不计入 expected。
5. **剧本触发上下文**：
   - 该 `(pack, sprite)` 切换行前 1 句刺激、后 1–2 句同角色台词（最多 6 条去重）；
   - 章节/活动、同期 BGM、场景背景、伴随演出指令；
   - 官方 `alias`（若有）；
   - `scriptHitCount`。
    - 官方台词只能存在于 `reference/tagging_tasks/**/prompts/`（隔离区），**严禁进入 `data/`**；历史批次仅保留在 `reference/_deprecated_tagging_work_202611/`，不再写入。
6. **多组/多包状态**：目标组不是 group 0 时，prompt 额外附同包 group 0 的参考带与四维状态对比，明确“只继承表情、不混淆姿态/服装”。

### 1.4 禁止的“伪上下文”

- 只用 4–6 张参考图代替完整谱系；
- 只给 BASE 与当前差分，不告诉总差分数量与页位置；
- 把其他 group 的身体基图（`$2/$3/$4`）当参考脸；
- 把“每页 ≤4 格”解释为“每角色 ≤4 格”。

### 1.5 元数据联网核验

- 角色名称、别称、NPC 身份、BGM 曲名等**元数据**允许并**鼓励**联网搜索（PRTS Wiki / 公开资料）核验；核验结果只能以结构化元数据形式写入 `data/overrides/` 或经 builder 落表。
- **严禁**抓取媒体本体（立绘、背景、音频、视频、CG）或剧情原文写入 `data/`；任务包内的官方台词仍只允许存在于 `reference/tagging_tasks/**/prompts/` 隔离区。

### 1.6 未映射角色的 AI 可用初稿与渐进式低分优先校对（v1.2 规范）

- 适用范围：经目录自动映射（PRTS + 严格单人聚焦）后仍为 `unmapped` 的角色包（包括具名弱证据 NPC、多章节复用通用原型、动物/生物与非人物品误放）。
- **人工校对定位（v1.2 修订）**：人工终审定位为**「渐进式按低置信度优先校对，而非项目上线前的阻塞闸门」**；禁止把未映射包长期全量留空，也不得覆盖已由人工确认的 `verified` 条目。
- **全量 AI 可用初稿规则**：允许 AI 综合**视觉（全身 + 紧裁人脸）+ 剧本说话人频次/章节线索 + 联网 PRTS 核验**，对全部 `unmapped` 包直接产出可用初稿并标注 `confidence` 分档与 `reviewStatus: "auto"`：
  1. **具名角色**：填写最可能规范中文名 `name`，将高频称呼/称号写入 `extraAliases`，按证据强度给出数值置信度 `confidenceScore`（`0.65–0.95`）并映射目录兼容档位（`high` ≥ 0.85 / `medium` 0.75–0.84 / `low` < 0.75）；
  2. **通用角色 / 动物 / 生物**：显式标 `generic: true`，填写清晰准确的 `archetypeTags`（如 `["战术护目镜雇佣兵", "特工"]`、`["白色信使羽兽", "动物"]`），并在 `extraAliases` 保留高频剧本称呼；
  3. **非人物品 / 道具 / 场景误放**：显式标 `nonCharacter: true` + 准确 `assetKind`（如 `item_or_prop` / `cg_or_bg` / `effect_or_ui` / `other`）。
- **双写兼容与防覆写红线**：
  - 写入 `data/overrides/character_names.json` 时必须严格遵守 `build_character_catalog.py` 允许字段与校验契约（`confidence ∈ {"high","medium","low"}`、非空 `source`），不破坏任何现有目录构建与单测；
  - 数值置信度（`confidenceScore`）与 `auto / verified` 审阅态同步记录于 `data/checks/unmapped_review_queue.json`，供本地审查台（`scripts/calibrator/` Tab 1）按「**置信度从低到高**」「**频次从高到低**」「**仅看 auto 未人工复核**」渐进校对，并支持一键确认升级为 `verified`；
  - 已有人工条目一律视为 `verified`，批跑脚本**永不覆盖**；拼图预览与原始台词线索仅保留于 `reference/` 隔离区，**永不入库**。

---

## 2. 目录隔离与任务包命名规范

### 2.1 顶层目录

新建独立顶层目录，与 `reference/`、`scripts/`、`data/` 彻底隔离：

```text
reference/tagging_tasks/
├─ portrait_face/                 # 角色立绘表情（本规范主域）
├─ portrait_pose/                 # 预留：姿态/服装/道具
├─ bg/                            # 预留：背景
├─ cg/                            # 预留：CG
├─ bgm/                           # 预留：BGM
└─ sfx/                           # 预留：SFX
```

- 规范文档入库：本文件位于 `docs/specs/portrait_face_tagging_spec.md`；任务包一律在 `reference/tagging_tasks/`（被 `/reference/` 忽略，**严禁入库**）。
- `reference/tagging_tasks/` 只放任务包、清单、提示词、结果、报告；不放原始解包资产、不放二进制素材、不放临时调试脚本。
- 原始资产仍只读 `reference/game_assets/`；临时下载只允许 `reference/tagging_tasks/_tmp/online/`（位于 `/reference/` 忽略区），用完清理。

### 2.2 批次命名

第三层为明确批次名，例如：

```text
reference/tagging_tasks/portrait_face/
├─ b1_verify_3packs/
├─ b2_top30/
└─ b3_tier1_200/
```

- 批次名必须让人一眼看出“这是打标任务包”，禁止使用 `test/`、`tmp/`、`unpack/` 等歧义名。
- 每个批次目录固定结构：

```text
b1_verify_3packs/
├─ batch_manifest.json
├─ pages/
├─ refbands/
├─ prompts/
├─ results/
├─ merged/
└─ reports/
```

- `batch_manifest.json`：批次级索引（pack 列表、group 列表、页数、状态）。
- `pages/`：页面 PNG。
- `refbands/`：参考带 PNG。
- `prompts/`：每页 prompt（含剧本上下文，隔离区）。
- `results/`：每页 result JSON。
- `merged/`：整组聚合结果（所有页 PASS 后）。
- `reports/`：`validation.json`、`coverage.json`、`failed_packs.json`、`needs_review.json`。

### 2.3 文件命名

统一使用双下划线分段、稳定可排序：

```text
pages/   {pack}__g{group}__p{page}.png
refbands/{pack}__g{group}__ref.png
prompts/ {pack}__g{group}__p{page}.prompt.md
results/ {pack}__g{group}__p{page}.result.json
merged/  {pack}__g{group}.json
reports/ {batch}_validation.json
reports/ {batch}_coverage.json
reports/ failed_packs.json
reports/ needs_review.json
```

- `page` 从 1 开始；`group` 从 0 开始；`pack` 原样保留大小写。
- 禁止用 `final/final2/new` 等不稳定后缀。

---

## 3. 原子化分包与校验机制（分页 = 分包）

### 3.1 最小任务单元

- `pageKey = "{pack}|{group}|{page}"`。
- 每个 pageKey 对应：
  - 1 份 page manifest；
  - 1 张页面 PNG；
  - 1 份 prompt；
  - 1 份 result；
  - 1 次 validator。
- 禁止“一个 pack 一个 result 装所有页”；禁止“一个 Agent 一次拿整包所有页且无页级校验”。

### 3.2 页面 manifest 必填字段

```jsonc
{
  "schemaVersion": 1,
  "batchId": "b1_verify_3packs",
  "pageKey": "char_010_chen_1|0|1",
  "pack": "char_010_chen_1",
  "groupIndex": 0,
  "page": 1,
  "totalPages": 2,
  "image": "pages/char_010_chen_1__g0__p1.png",
  "prompt": "prompts/char_010_chen_1__g0__p1.prompt.md",
  "refband": "refbands/char_010_chen_1__g0__ref.png",
  "crop": {
    "source": "faceRect|diffUnion|head",
    "box": [0, 0, 0, 0],
    "minSide": 160
  },
  "base": {
    "id": "char_010_chen_1|0|char_010_chen_1",
    "sprite": "char_010_chen_1",
    "role": "base",
    "labelRequired": false
  },
  "diffs": [
    {
      "id": "char_010_chen_1|0|char_010_chen_2",
      "sprite": "char_010_chen_2",
      "diffIndex": 2,
      "alias": ""
    }
  ],
  "expectedIds": ["char_010_chen_1|0|char_010_chen_2"],
  "fullGroupDiffCount": 6,
  "spectrum": {
    "allDiffIds": ["..."],
    "pageSlice": [2, 3, 4],
    "position": "2/6"
  },
  "scriptContext": {
    "scriptHitCount": 73,
    "promptPath": "prompts/char_010_chen_1__g0__p1.prompt.md"
  },
  "groupState": {
    "compareImage": null,
    "outfit": null,
    "prop": null,
    "pose": null,
    "sceneUsage": null,
    "shortLabel": null
  }
}
```

- `base.labelRequired` 必须为 `false`；`expectedIds` 只包含本页 `diffs`。
- `fullGroupDiffCount` 必须是该组全部有效差分数量，不是本页数量。
- `spectrum.allDiffIds` 必须是整组全集；用于校验分页完整性。

### 3.3 页面 result 必填字段

```jsonc
{
  "schemaVersion": 1,
  "pageKey": "char_010_chen_1|0|1",
  "pack": "char_010_chen_1",
  "groupIndex": 0,
  "page": 1,
  "items": [
    {
      "id": "char_010_chen_1|0|char_010_chen_2",
      "coreEmotion": "平静",
      "faceOccluded": false,
      "nuanceTags": ["克制自持", "礼貌疏离"],
      "eyes": "open",
      "mouth": "closed",
      "usageContexts": ["面对陌生同行、维持礼貌距离时"],
      "evidenceSource": "visual+script",
      "confidence": 0.86,
      "visualCue": "眉线平直，上睑覆盖少量虹膜，唇线平直。",
      "reviewStatus": "auto"
    }
  ]
}
```

- `items` 必须**恰好覆盖** `expectedIds`，不多、不少、不重复。
- BASE 不得出现在 `items`。
- 只允许 `items`，禁止 `cells`、`emotion`、`secondaryEmotion` 等旧字段。
- 可选 `inheritedFromGroup` 仅用于整组聚合结果，不用于页面 result。

### 3.4 页面 validator 硬规则

任一不满足即该页 FAIL：

1. `pageKey` 与 manifest 一致；
2. `items[].id` 集合 == `expectedIds` 集合（100% 齐全、无额外、无重复）；
3. `coreEmotion` ∈ 13 词或 `null`；`faceOccluded` 与 `null` 严格互斥；
4. `nuanceTags` 2–4 个，非空、去重，**禁止纯五官解剖词**（眉/眼/睑/唇/嘴角/下颌/瞳孔/睫毛/鼻/脸/下巴）；
5. `usageContexts` 1–2 条，非空、去重，禁止“常规对话/剧情对话/审阅申请”等废话或单次事件；
6. `eyes` / `mouth` 枚举合法；`faceOccluded=false` 时不得为 `occluded`；
7. `evidenceSource` ∈ 11 枚举（含 `ref`/`alias` 组合与无 alias 的 `visual+ref+script`）；`confidence` 落在对应分段；
8. `visualCue` 非空，只写五官物理变化；
9. `reviewStatus` ∈ `auto|verified`；
10. 无 `cells`、无未知字段。
11. **证据下限与 `imageIssues` 豁免按当前 sprite 单条目判定**：仅该 sprite `alias` 非空才要求 `alias`，仅该 sprite `scriptHitCount>0` 才要求 `script`，仅该 sprite 有 `imageIssues` 才允许 `faceOccluded:true`；`refband` 仍是页级共享。禁止整页连坐或整页豁免。

### 3.5 整组聚合

- 只有该组 `totalPages` 全部页面 PASS，才允许写 `merged/{pack}__g{group}.json`。
- 聚合结果按 `diffIndex` 排序，保留每页 `evidenceSource/confidence/reviewStatus`；不得改写已 PASS 的字段。
- 任何一页缺失/FAIL → 整组 FAIL，写入 `reports/failed_packs.json`（含 pack/group/page/失败原因/重试次数）。
- 结构同号继承的组：不生成页面；`merged` 中逐条复制主组字段并写 `inheritedFromGroup: 0`；四维状态独立保留。

### 3.6 重试、断点与提交

- 单页失败：最多重试 2 次；仍失败则记录并继续下一包/页，不阻塞整批。
- 续跑：启动时扫描 `results/`，已存在且 validator PASS 的 page 直接跳过；只补 pending/failed。
- 任务结果**不自动 commit**；只有用户明确授权才进入版本库。
- `data/overrides/` 人工条目优先级最高；任何批跑不得覆盖 `reviewStatus:"verified"` 或人工补丁。

---

## 4. 切图与参考带硬约束

### 4.1 同组同裁切

- 同一 `(pack, group)` 的所有页必须使用**完全相同的裁切矩形**（同一 crop box），保证 BASE 与所有差分可直接对比。
- 优先 `faceRect`：外扩 25% 成正方形；含完整眉眼鼻嘴与下巴。
- 无 `faceRect` 时使用 `diffUnion`：该组全部差分相对 BASE 的绝对差 >12 的并集 bbox，外扩 50% 成正方形。
- `diffUnion` 结果边长 `< 160px` 时，以五官中心向四周等比外扩到 **≥160px**；仍不足则回退 `faceRect`/头部区域。
- 裁切必须 clamp 原图；不得把透明边缘当脸；裁切后统一 resize 到页面单格（≥320px，2× 超采样优先）。

### 4.2 参考带（refband）

- **仅允许同包 `group 0`**：参考带全部 sprite 必须来自目标包自身的 group 0（目标组为 group>0 时即取同包 group 0），严禁跨 pack、跨角色、跨 entity。
- **按命名区分允许集合**：
  - 组内 sprite 使用 `$N` 命名（如 `5$1`、`1$2`）时，仅允许**基体**与 `$1`；`$2`、`$3`、`$4` 等是换装/战损/异格身体基图，**严禁**入带。
  - `char_*` 包使用 `char_*_N` 命名（无 `$1`）时，允许同组**全部有效差分** `char_*_N`；**不得**因为包里没有 `$1` 就把参考带退化成只剩 BASE。
- 已判定为非表情差分（整身/剪影/镜像等 `bodyOrShadowVariant`）不进入参考带。
- 每张 ref 进入参考带前必须做人脸裁切非空校验（alpha>8 像素面积 >0，且裁切框内人脸区域非空）；失败则丢弃并重抽。
- 参考带只做幅度校准，标注 `REFERENCE ONLY - DO NOT LABEL`，不计入 expected。
- 四维状态独立：不得把 group 0 的服装/道具写进目标组状态。
- 抽样：`$N` 组必须覆盖该组表情谱系的低/中/高强度区间（若差分不足则全取），不得只取相邻 4 张；`char_*` 组全取该组全部有效差分。

### 4.3 参考带 provenance

`refbands/{pack}__g{group}__refband.png` 旁必须落 `*.refband.ref.json`：

```jsonc
{
  "pack": "avg_003_kalts_1",
  "groupIndex": 0,
  "sourcePack": "avg_003_kalts_1",
  "sourceGroupIndex": 0,
  "sprites": ["avg_003_kalts_1$1", "1$1", "5$1", "8$1", "11$1", "15$1"],
  "faceValidated": true,
  "note": "REFERENCE ONLY - DO NOT LABEL"
}
```

- `sourcePack` 必须等于 `pack`，`sourceGroupIndex` 必须为 `0`。
- `$N` 组：任一 sprite 非基体且不以 `$1` 结尾 → 构建失败，不生成参考带。
- `char_*`（无 `$`）组：sprite 必须是基体或同组 `char_*_N` 有效差分；缺任一有效差分（只剩 BASE）或混入非表情差分 → 构建失败。
- 任何组：sprite 含 `$2/$3/$4` 或来自其它 pack → 构建失败。

---

## 5. 验收流程

### 5.1 阶段 0：规范审阅（当前）

- 本文档提交用户审阅；**审阅通过前不生成 b1 图、不调用视觉 Agent、不改代码**。

### 5.2 阶段 1：`b1_verify_3packs`

对象：

- `char_010_chen_1`（7 张差分，验证分页无截断）；
- `avg_003_kalts_1`（多差分，验证全差分分页 + 参考带无跨组花屏）；
- `char_002_amiya_1`（无 faceRect，验证 diffUnion ≥160 与长耳/角头部裁切）。

产出：

- `pages/`、`refbands/`、`prompts/`、`batch_manifest.json`；
- `reports/b1_coverage.json`：每包 `fullGroupDiffCount / pages / expected total / 实际页数`；
- `reports/b1_preview.png`：3 包代表页预览（含 BASE、差分、裁切框、参考带来源）；
- 不调用视觉；交用户抽检。

### 5.3 阶段 2：`b2_top30`

- 仅在 b1 预览抽检通过后启动；
- 按 `character_catalog.frequency` 取高频包（不设“每角色差分上限”）；
- 每页独立分包、独立落盘、独立校验；
- 失败页重试 2 次后记录并继续；支持中断续跑；
- 收尾生成 `reports/b2_report.json`：成功页/失败页/继承节省/置信度分布/needs_review 条数；
- 结果不自动 commit。

### 5.4 验收硬门线

- 覆盖率：`Σ expectedIds == Σ fullGroupDiffCount`（每包每组）；任何截断即 FAIL。
- 参考带：0 个 `$2+`、0 个跨 pack/跨角色；人脸裁切非空 100%。
- 页面 validator：0 缺失、0 重复、0 非法枚举。
- 整组合并：只有全页 PASS 才允许 `merged/`。
- 门线统计：按 `evidenceSource` 分组诚实报告均值；不得为凑 0.80 虚报 confidence。

---

## 6. 明确禁止事项（违反即整批作废）

1. 禁止把“每页 ≤4 格”解释为“每角色 ≤4 个差分”。
2. 禁止抽样/截断/“Top N 差分”入队。
3. 禁止跨组/跨角色参考带（`$2+`、其他 pack、其他 entity）。
4. 禁止把官方台词或剧本正文写入 `data/`、`reference/tagging_tasks/**/results/`、`merged/`、`reports/`。
5. 禁止一个 result 装多页、禁止页级校验缺失、禁止未 PASS 就合并。
6. 禁止覆盖 `data/overrides/` 人工条目与 `reviewStatus:"verified"`。
7. 禁止自动 commit 任务结果。
8. 禁止在规范未审阅通过前启动视觉打标。
9. 禁止把未确定归属的角色包直接留空开跑或擅自标为通用 NPC；必须先按 §1.6 出图并交人工终审。
