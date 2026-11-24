# TASK_BOARD — 总任务与记事板

> 唯一在线看板。开会话、认领任务、交接前先读本文件；里程碑细节见 `docs/architecture/ARCHITECTURE_BLUEPRINT.md`，数据表口径见 `docs/DATA_SCHEMAS.md`。
> 记录规则：只写**当前仓库可复验**的事实（提交哈希、文件、计数）；估算必须标注「估算」；状态变化追加到 §6，不覆盖历史。
> 数据打标旁路与 UI/演出主线**并行但写入隔离**，边界见 `docs/BLUEPRINT.md` §4 与 `AGENTS.md`。

## 0. 当前阶段

Phase 3 进行中：M0–M4 已交付，**M5a-1（AVG 皮肤 + 酒馆挂载）为当前 UI 主线断点**；数据线 B1 10 页已打标/合并，待人工抽检（B2 30 包批次仅出计划）。

## 1. 双轨总览

| 轨道 | 当前状态 | 下一步 | 写入边界 |
| --- | --- | --- | --- |
| 数据打标旁路 | B1 10 页已打标/合并（29 条，均值 0.8897，needs_review 0）待人工抽检；B2 30 包计划 0/30 落标；11 格规范小样本已复验 | 抽检 B1 10 页 → 生成并执行 `b2_top30` | 只写 `reference/tagging_tasks/`、`data/overrides/`、`data/checks/` |
| UI / 剧情演出主线 | M5a-1 为 WIP checkpoint，HUD/布局缺陷未修 | 先修 UI 破损 → 接入表情/背景索引 → M5 酒馆装配 | 只读 `data/`；不改打标脚本 |

## 2. 数据打标旁路

### 2.1 已完成（可复验）

- [x] 数据落库 checkpoint：`e8223be`（8 张 `data/generated/` 正式表 + PRTS 同步 + `DATA_SCHEMAS`）。
- [x] 打标 v2 规范/校验器/剧本上下文：`4733994`（`schemaVersion`、`evidenceSource` 11 枚举、组继承、`script_context`）。
- [x] B1 预览 3 包 `b1_verify_3packs`：`char_010_chen_1`（5 差分 / 2 页）、`avg_003_kalts_1`（15 差分 / 5 页）、`char_002_amiya_1`（9 差分 / 3 页），共 10 页 / 10 prompts / 3 refbands；`b1_coverage.json` 记 expected 29 = fullDiff 29，missing 0、duplicate 0、excluded 2（body/shadow），`b1_selfcheck.json` ok。产物在 `reference/tagging_tasks/portrait_face/b1_verify_3packs/`（不入库）。
- [x] B1 10 页打标/合并（2026-11-24，session `ses_df148dee0ffeJediPdWvqvd12A`）：按页校验 10/10 PASS（`validate_face_pages.py`），`merged/` 3 文件共 29 条（陈 5 / 均值 0.898，凯尔希 15 / 0.878，阿米娅 9 / 0.9044）；总体均值 0.8897（0.85–0.94），情绪分布 严肃 5 / 微笑 5 / 惊讶 4 / 生气 4 / 悲伤 3 / 平静 2 / 开心 2 / 担忧 2 / 无奈 1 / 沉思 1；`data/checks/needs_review.json` 0 条（无 <0.78，亦无单信号）。报告：`reports/b1_pages.json`、`reports/b1_report.json`。
- [x] 规范小样本复验（不调用 VLM）：3 个表情组 / 11 格，聚合均值置信度 `0.8455`，门线 `0.80` 通过；2/11 格单信号 `visual` 置信度 `0.74` 曾入 `data/checks/needs_review.json`（该清单现按 B1 10 页口径重写为 29 scanned / 0 条，历史样本可由本行追溯）。
- [x] 夜间 30 包计划（即 B2 的 30 包批次计划）：30 包 / 35 组（30 待标 + 5 继承）/ 30 sheets / 30 prompts / 10 refbands；计划文件在 `reference/_deprecated_tagging_work_202611/night/plan.json`，`data/checks/night_b1_report.json` 记 30 包全部 `pending`、0 落标。执行前需用活动脚本重新生成到 `reference/tagging_tasks/`（旧计划内路径仍指向已归档目录）。
- [x] 历史批次归档：`reference/tagging_work/` → `reference/_deprecated_tagging_work_202611/`（只追溯，不再写入）。

### 2.2 进行中

- [ ] B1 10 页人工抽检（BASE 锚点、全差分分页、refband 不跨组、裁切包含眉眼鼻嘴下巴；已完成打标/合并）。
- [ ] B2 30 包批次开跑：按 `pack|group|page` 独立分包、独立 result、独立校验；单页失败重试 2 次后记失败并续跑。
- [ ] `portrait_face` 结果聚合的 schema 冻结复核（`docs/DATA_SCHEMAS.md` §13）。

### 2.3 阻塞 / 风险

- **B2 30 包批次未开跑**：B1 已完成 10 页打标/合并，B2 目前只有计划、没有 result；B1 仍待人工抽检，不能宣称正式冻结。
- **NPC 名称与背景语义未完成**：`data/checks/character_unmapped_report.json` 显示 1,808 包中 537 个映射到 PRTS 名、1,271 个未映射（其中 509 个 `name` 为 null、27 个非 NPC 未映射、0 个疑似错名）；地点词 → 背景 id 属 M6 欠账。
- **表情覆盖率仍低**：`face_emotions.json` 仍为 pending，尚无正式表情表；渲染侧只能先走「官方 expression + 剧本先验」占位。

### 2.4 下一步勾选清单

- [ ] 用户抽检 `b1_preview.png` 与 10 页页面/`merged/` 结果，确认分页/裁切/refband 口径与 29 条标注。
- [ ] 抽检通过后生成并执行 `b2_top30`（Top30 按 `character_catalog.frequency`，不设每角色差分上限）。
- [ ] 每批收尾产出 `reports/b2_report.json`（成功页/失败页/继承节省/置信度分布/needs_review）。
- [ ] 结果只落 `reference/tagging_tasks/` 与 `data/checks/`，**不自动 commit**。

## 3. UI / 剧情演出主线

### 3.1 已完成（可复验）

- [x] `67f0684` M2 双模编译 + 两档导演 + M3 渲染内核（17 原语、双层持久化契约）。
- [x] `2929d5f` M4 离线索引、校对台、真实素材演练台（阿米娅/切尔诺伯格案例）。
- [x] `e8223be` 数据 checkpoint：8 张正式表供 UI 只读消费。
- [x] 正式皮肤/挂载壳已落 `src/ui/` 与 `src/app/mount.ts`（`ccdd30b` 文档对齐）。

### 3.2 进行中

- [ ] M5a-1 收尾：`add2c14` 为 WIP checkpoint，**已知 HUD/布局缺陷待返工**。
- [ ] 把演练台皮肤回收到 `src/ui/`，演练台只保留装配薄壳。
- [ ] 表情/背景索引真正驱动渲染（AI 标签 → 渲染链路）。

### 3.3 阻塞 / 风险

- **UI 破损**：M5a-1 的 HUD 与舞台布局未达验收线，需真实浏览器 + 真实素材实拍确认。
- **表情数据未冻结**：`face_emotions.json` pending，渲染侧无法验收「表情驱动」。
- **背景语义缺口**：69 条背景 missing、100 条仅在线；地点词映射留到 M6。

### 3.4 下一步勾选清单

- [ ] 修 M5a-1 HUD/布局，补真实素材截图。
- [ ] 接表情/背景索引（先读 `data/generated/character_catalog.json` 与 `background_catalog.json`）。
- [ ] 进入 M5 酒馆装配（只读消息/世界书，双层持久化 COW）。
- [ ] M6 目标卡 `story_stage` 适配 + M7 在线按需。

## 4. 里程碑对照

| 里程碑 | 状态 | 证据 |
| --- | --- | --- |
| M0 契约与骨架 | 已提交 | `98ff5c7` |
| M1 纯逻辑层 | 已提交 | `98ff5c7` |
| M2 编译层 + 导演 | 已提交 | `67f0684` |
| M3 渲染内核 | 已提交 | `67f0684` |
| M4 离线数据管线 | 已提交 | `2929d5f` + `e8223be` |
| M5a AVG 皮肤/挂载 | WIP，破损待修 | `add2c14` |
| M5 酒馆适配 | 未开始 | — |
| M6 目标卡适配 | 未开始 | — |
| M7 在线按需 | 未开始 | — |
| M8 回归发布 | 未开始 | — |

## 5. 认领与交接

- 新会话先读：`AGENTS.md` → 本文件 → `docs/BLUEPRINT.md` → 领域文档（`docs/specs/ASSET_TAGGING_ROADMAP.md` / `docs/architecture/ARCHITECTURE_BLUEPRINT.md` / `docs/DATA_SCHEMAS.md`）。
- 认领：在 §2.4 / §3.4 勾选并写明会话标识；只改自己轨道目录，跨轨需求先用 `data/overrides/` 或提出问题，不直接改对方文件。
- 交接：更新 §6，附提交哈希/文件路径/门禁结果；不写无证据的「已完成」。

## 6. 变更记录（追加）

- 2026-11-24：建立本看板；核对提交 `e1cf6f2`→`4733994`、8 张 generated 表、B1 3 包预览（10 页）与 30 包夜批计划（0 落标）。
- 2026-11-24（session `ses_df148dee0ffeJediPdWvqvd12A`）：B1 10 页打标/合并。补 `visual+ref+script` 枚举（`docs/DATA_SCHEMAS.md` §13.2/§13.3、`docs/specs/portrait_face_tagging_spec.md`、`face_batches.py`、`validate_face_results.py`）；新增 `validate_face_pages.py`（10/10 PASS）与 `merge_b1_pages.py`（3 组 29 条，组校验 == fullGroupDiffCount）；重写凯尔希 14 条为 `visual+ref+script`（`12$1` 保留 `visual+ref`）；生成 `reports/b1_pages.json`、`reports/b1_report.json`、`data/checks/needs_review.json`（0 条）；均值 0.8897，门禁 pytest exit 0、`pnpm guard` assets ok。未 commit、未启动 B2。
