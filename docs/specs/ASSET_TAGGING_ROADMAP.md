# ASSET_TAGGING_ROADMAP — 资产语义打标批次路线

> 状态：施工路线（随仓库数据滚动更新）。规范真源：`docs/specs/portrait_face_tagging_spec.md`（施工与校验）与 `docs/DATA_SCHEMAS.md` §13（字段/枚举/置信度）。
> 本文件只回答：**先做什么、每批多少、怎么算过、什么时候冻结 schema**。计数均取自当前 `data/generated/`（2026-11-24 快照），可复验。
> 写入边界：任务包与结果只落 `reference/tagging_tasks/`，人工补丁只落 `data/overrides/`，机器报告落 `data/checks/`；不自动 commit，不碰 UI。

## 1. 当前资产规模（只读真源）

| 资产域 | 正式表 | 规模 | 可用性 |
| --- | --- | --- | --- |
| 立绘/表情 | `portrait_layouts.json` | 1,865 包 / 14,500 sprite | 已生成；`face_emotions.json` 仍 pending |
| 角色实体 | `character_catalog.json` | 1,808 包 / 1,504 entity / 321,470 次引用 | 已生成；537 包有官方名，1,271 包未映射 |
| 背景 | `background_catalog.json` | 1,085 条 | 985 local+online、100 online-only、missing 69 |
| CG | `cg_catalog.json` | 1,888 条 | 1,786 local+online、102 online-only、missing 11 |
| BGM | `bgm_catalog.json` | 295 基名 | 13 local+online、282 online-only |
| SFX | `sfx_catalog.json` | 1,338 条 | 1,337 local+online、1 local、missing 248 |

立绘覆盖率参考：`frequency` 合计 321,470；Top30 占 11.2%，Top200 占 41.0%，Top500 占 68.3%。

## 2. 批次路线（B1 → B4）

| 批次 | 对象 | 包数 | 引用覆盖 | 产出 | 门线 | 现状 |
| --- | --- | ---: | ---: | --- | --- | --- |
| B1 预览 | 陈 / 凯尔希 / 阿米娅各 1 组 | 3 | — | 10 页 / 10 prompts / 3 refbands / `b1_coverage.json` / `b1_preview.png` | expected 29 = fullDiff 29；missing 0、duplicate 0 | **已生成，待人工抽检**（未调用 VLM） |
| B2 Top30 | 按 `frequency` 降序取 30 包（跳过已抽检的 kalts/ebnhlz） | 30 | 11.2% | `b2_top30/` + `reports/b2_report.json` | 每包每组全差分入队；validator 0 缺失/重复/非法枚举 | 仅有 30 包计划（35 组：30 待标 + 5 继承），**0 落标** |
| B3 高频 | 排名 31–200 中未入 B2 的包 | 170 | 累计 41.0% | 同上，按 30 包一档切片 | 同 B2；每轮先过 `b3_*_coverage` | 未开始 |
| B4 长尾 | 排名 201–1808 | 1,608 | 剩余 59.0% | 分档夜批，逐档累计 | 同 B2；允许低优先降级但不截断 | 未开始；可先降级 611 包（607 generic NPC + 4 零引用非 generic），实际约 997 包 |

**工作量口径**：一轮夜批 ≈ 30 包。按包量折算：B2 ≈ 1 轮；B3 ≈ 6 轮；B4 ≈ 54 轮（降级后 ≈ 33 轮）。这是**估算**，实际由每组差分数决定页数，不是仓库事实。

## 3. 最小单元与门线（所有批次共用）

1. **最小单元 = `pack|group|page`**：每页独立 manifest / prompt / result / validator，独立落盘、独立重试、独立续跑；整组全页 PASS 才允许进 `merged/`。
2. **零截断**：每页固定 1 个 BASE + ≤3 个差分；某组差分 >3 自动分页 `_p1/_p2…`，**不得**以「每页 4 格」为由丢弃差分。`01 BASE` 只作锚点（`role:"base"`，`labelRequired:false`），不计入待标。
3. **裁切**：`crop.source=="diffUnion"` 且边长 <160px 时，以五官中心（含眉眼鼻嘴下巴）扩到 ≥160px 并 clamp 原图；有 `faceRect` 时优先人脸框。
4. **参考带**：只从**同一 pack 同一 group** 取基准与差分做参考；`$N` 组只允许 `$1`，`char_*` 组取全部有效差分（排除 body/shadow 变体）；严禁跨组/跨 pack/跨角色，人脸裁切非空 100%。
5. **失败策略**：单页失败重试 2 次后记 `reports/failed_packs.json` 并跳过，不阻塞整批；支持断点续传；结果不自动 commit。
6. **置信度**：按 `evidenceSource` 分组诚实报告均值；门线 `0.80` 用聚合均值，低于阈值的格子进 `needs_review`，不得虚报。

## 4. 背景优先（MVP 最快路径）

- **为什么先做**：MVP 的演出最小闭环是「场景 + 立绘表情」；没有背景就没有舞台，立绘表情再全也演不出来。
- **范围**：只做轻量语义——地点/场景标签、室内外、章节/活动关联、可用性；**不做情绪**（情绪只属于立绘表情）。
- **数据基础**：1,085 条已生成，985 条 local+online，可直接抽帧打标；100 条 online-only 与 69 条 missing 只标语义、不承诺本地图。
- **节奏**：在 B1 抽检通过后立即开一轮背景小批（约 1 个 30–50 条抽检批），与 B2 并行；背景 schema 冻结在开批前。
- **验收**：条目语义与 `background_catalog.id` 一一对应，不新增未登记 id；缺失/在线条目必须显式标 `availability`，不得伪造本地路径。

## 5. 其它资产域的切入时机

| 域 | 语义目标 | 前置 | 切入时点 | Schema 冻结 |
| --- | --- | --- | --- | --- |
| `portrait_pose` | 姿态/服装/道具/战损/异格状态（`packRole` + `stateLabel` 四维状态） | 表情主干稳定、背景可用 | B2 之后与 UI 姿态需求同步开小批 | 首个小批前冻结；沿用四维状态字段，不另造一套 |
| `cg` | 场景类型、出场角色、章节、情绪基调 | 背景语义跑通（视觉优先级：背景 → CG） | B3 期间穿插 | CG 首个 B1 前冻结 |
| `bgm` | 情绪/场景/章节（`mood/scene/chapter`） | 视觉域稳定；注意 282/295 online-only，只能靠剧本元数据打标 | B3 后段或 M5 音频接线前 | BGM 首个 B1 前冻结 |
| `sfx` | 事件类型（脚步/开门/武器/环境等） | 与 BGM 同批的工具链 | 最后（B4 前段） | SFX 首个 B1 前冻结 |

## 6. Schema 冻结时点

1. **表情（face）**：已按 `DATA_SCHEMAS.md` §13 冻结 v2（13 情绪、`nuanceTags`、`usageContexts`、`evidenceSource` 10 枚举、`inheritedFromGroup`）；**B2 开跑前不得再改语义**，只允许补可选字段。
2. **背景（bg）**：背景首个小批开跑前冻结（id/语义/availability 三级）；冻结后只增字段不改含义。
3. **pose / cg / bgm / sfx**：各自首个 B1 前冻结；冻结记录写入 `docs/TASK_BOARD.md` §6。
4. **变更流程**：任何 schema 语义变更 → 升 `schemaVersion` → 同步 `DATA_SCHEMAS.md` → 在 `docs/TASK_BOARD.md` 记录影响面；旧结果按新版本重跑或显式标记历史版本，禁止静默改写。

## 7. 路径与所有权

- 任务包/结果：`reference/tagging_tasks/<资产域>/<批次>/`（被 `/reference/` 忽略，**严禁入库**）。
- 历史批次：`reference/_deprecated_tagging_work_202611/`（只追溯，不再写入）。
- 人工补丁：`data/overrides/*.json`（合并顺序「自动基准 + overrides」，重跑不覆盖）。
- 报告：`data/checks/*.json`（覆盖/失败/needs_review/online 校验）。
- 规范文档：`docs/specs/portrait_face_tagging_spec.md`（入库）；本路线图随批次状态更新。
