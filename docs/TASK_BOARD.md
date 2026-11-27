# TASK_BOARD — 总任务与记事板

> 唯一在线看板。开会话、认领任务、交接前先读本文件；里程碑细节见 `docs/architecture/ARCHITECTURE_BLUEPRINT.md`，数据表口径见 `docs/DATA_SCHEMAS.md`。
> 记录规则：只写**当前仓库可复验**的事实（提交哈希、文件、计数）；估算必须标注「估算」；状态变化追加到 §6，不覆盖历史。
> 数据打标旁路与 UI/演出主线**并行但写入隔离**，边界见 `docs/BLUEPRINT.md` §4 与 `AGENTS.md`。

## 0. 当前阶段

**阶段①–⑤ 初始可行实现（MVP 全闭环）已全部落地并完成真实 SillyTavern 零扣费实机复测**：

- **数据打标旁路（WSL2 已停机待命，MVP + 长尾 1 全量完成）**：四 Tab 本地审查台已上线（`c9b3dfa`/`29c8cf3`）；Step A 完成 **362** 包多形态覆盖与 **130** 个视觉同图去重（`f75008e`/`e27af65`）；Step B 完成 **506** 条人名覆盖（484 视觉精标初稿 + 22 人工 `verified`，`962f1b0`/`0fb4a9c`）；Step C 补齐 **1,081 / 1,081** 全量非纯色背景中文语义（覆盖率 100.00%，含 100 张 online-only，`d0fee04`）；`face_emotions.json` v3 封装首批 **153 包 / 195 组 / 2,100 差分**（`047613c`）。
- **UI / 剧情演出主线（Windows 主线，最新基线 `ebd18ed`）**：50 原语 IR、SillyTavern 原生扩展 + 酒馆助手单体自包含包（同源 iframe 穿透）、Batch 1–3 运行可用性与 Agentic Harness v2（默认 `full` 模式、15 轮 / 400K、PRTS 在线查证缓存、`default-prompts.json` 单一提示词真源）、1:1 原版地点跳转动效（`LocationBanner`）、PC 页面全屏 + 纯 SVG 全屏图标与移动端自动 90° 横屏、ST 全局 CSS 隔离及导演三人 ±100px 外扩均已交付通过全门禁（44 文件 / 561 单测、15/15 E2E）。

## 1. 双轨总览

| 轨道 | 当前状态 | 下一步 | 写入边界 |
| --- | --- | --- | --- |
| 数据打标旁路（WSL2） | **MVP 全量 + 全量 1,081 背景语义已交付**（`face_emotions.json` v3 首批 153 包、Step A 362 包 / 130 去重、Step B 506 人名、Step C 1,081/1,081 背景 100% 覆盖），已停机待命 | 长尾队列优先：**BGM 情景打标**（`bgm_semantics.json`）→ CG 情景 → SFX 锚点 → 剩余 950 包表情；日常互通写 `reference/agent_bridge/sidecar_status.md` | 只写 `reference/tagging_tasks/`、`reference/agent_bridge/sidecar_status.md`、`data/overrides/`、`data/checks/`（**不写 `docs/TASK_BOARD.md`**） |
| UI / 剧情演出主线（Windows） | **阶段⑤ MVP 全闭环已收口并完成真机复测**（`2a0f2d8` → `ebd18ed`，全门禁 + 实机三视口/零污染/三人外扩验收通过） | 待用户审阅并手动 `git push`；下一阶段接入旁路 BGM/CG 语义并视素材体量按需触发渐进式披露 | 只读 `data/`，只写 `src/` / `docs/` / `reference/agent_bridge/mainline_status.md`，统一在里程碑维护 `docs/TASK_BOARD.md` |

## 2. 数据打标旁路

### 2.1 已完成（可复验）

- [x] 数据落库 checkpoint：`e8223be`（8 张 `data/generated/` 正式表 + PRTS 同步 + `DATA_SCHEMAS`）。
- [x] 打标 v2 规范/校验器/剧本上下文：`4733994`（`schemaVersion`、`evidenceSource` 11 枚举、组继承、`script_context`）。
- [x] B1 预览 3 包 `b1_verify_3packs`：`char_010_chen_1`（5 差分 / 2 页）、`avg_003_kalts_1`（15 差分 / 5 页）、`char_002_amiya_1`（9 差分 / 3 页），共 10 页 / 10 prompts / 3 refbands；`b1_coverage.json` 记 expected 29 = fullDiff 29，missing 0、duplicate 0、excluded 2（body/shadow），`b1_selfcheck.json` ok。产物在 `reference/tagging_tasks/portrait_face/b1_verify_3packs/`（不入库）。
- [x] B1 10 页打标/合并（2026-11-24 首轮；2026-11-25 重聚合 session `ses_decfbcc5affeXPg917ZKjMINid`）：按页校验 10/10 PASS（`validate_face_pages.py`），`merged/` 3 文件共 29 条；重聚合后总体均值 `0.8886`（0.85–0.92；陈 5 / 0.906、凯尔希 15 / 0.878、阿米娅 9 / 0.8967），evidence `visual+ref` 1 / `visual+ref+script` 14 / `visual+ref+script+alias` 14（全部含 ref），`data/checks/needs_review.json` 0 条（scanned 29），`b1_verify_3packs_anomalies.json` imageIssues 0 / failedPacks 0。报告：`reports/b1_pages.json`、`reports/b1_report.json`、`reports/b1_verify_3packs_report.json`、`reports/b1_verify_3packs_review.md`。
- [x] 规范小样本复验（不调用 VLM）：3 个表情组 / 11 格，聚合均值置信度 `0.8455`，门线 `0.80` 通过；2/11 格单信号 `visual` 置信度 `0.74` 曾入 `data/checks/needs_review.json`（该清单现按 B1 10 页口径重写为 29 scanned / 0 条，历史样本可由本行追溯）。
- [x] B2 30 包任务包生成（不调用 VLM）：`reference/tagging_tasks/portrait_face/b2_top30/`，30 包 / 38 组（30 待标 + 8 继承）/ 107 页 / 398 差分（283 待标 + 115 继承）/ 107 prompts / 30 refbands / 6 张 4D 对比图；`reports/b2_coverage.json` 断言 expected 398 = fullDiff 398、missing 0、duplicate 0、excluded 12；`b2_selfcheck.json` ok；`plan.json` 生成时 30 包全部 `pending`（现以 `merged/` 结果为准）。生成器 `scripts/python/tagging/build_b2_top30.py`、用例 `scripts/python/tests/test_b2_top30.py`（未 commit）。
- [x] B2 30 包打标/合并（2026-11-24 首轮；2026-11-25 重聚合 session `ses_decfbcc5affeXPg917ZKjMINid`）：107/107 页 PASS（0 FAIL，缺失 0 / 重复 0）；`merged/` 38 文件共 398 条（283 标注 + 115 继承；8 继承组 / 6 包，4D pose 独立）；整组校验 38/38 PASS（items == fullGroupDiffCount，base 0 出现）；总 mean 0.8752（0.85–0.93），30 包均值 0.8523–0.8919；evidence `visual+ref` 3 条 / 0.8567、`visual+ref+script` 385 条 / 0.8753、`visual+ref+script+alias` 10 条 / 0.875；`data/checks/needs_review_b2.json` 0 条（无 <0.78 且无单信号）；`b2_top30_anomalies.json` imageIssues 0 / failedPacks 0；报告 `reports/b2_validation.json`、`reports/b2_merged_validation.json`、`reports/b2_report.json`、`reports/b2_top30_review.md`。
- [x] 夜间 30 包计划（即 B2 的 30 包批次计划）：30 包 / 35 组（30 待标 + 5 继承）/ 30 sheets / 30 prompts / 10 refbands；计划文件在 `reference/_deprecated_tagging_work_202611/night/plan.json`，`data/checks/night_b1_report.json` 记 30 包全部 `pending`、0 落标。已被 `b2_top30` 活动任务包取代（旧计划内路径仍指向归档目录，不再引用）。
- [x] B3 s1 任务包：`reference/tagging_tasks/portrait_face/b3_s1/`，60 包 / 76 组（64 待标 + 12 继承）/ 253 页 / 832 差分（687 待标 + 145 继承；`avg_npc_296_1 11$1` 为整身/阴影变体排除）/ 12 个 4D pose 包 / 20 个 agent buckets；`reports/b3_s1_coverage.json`、`reports/b3_s1_selfcheck.json` ok（60 包 / 76 组，errors 0），`reports/agent_buckets.json` 12 项断言全 true；`reports/b3_s1_skipped.json` 记 72 个跳过包（B1/B2 已完成、单 sprite group 等）。
- [x] B3 s1 打标（2026-11-24 首轮；2026-11-25 F1 修复 + 4 包重标 + 76 包重建重标）：结果面 253 文件齐备；但 2026-11-25 重聚合（session `ses_decfbcc5affeXPg917ZKjMINid`）页校验 **207/253 PASS / 46 FAIL**，失败全部为 `evidenceSource` 缺 `ref`（schema v5 §13.7「manifest 有有效 refband → 必含 ref」），共 129 条、集中在 5 包：`avg_4235_thumpy_1` 26 页 / 76 条、`avg_1035_wisdel_1` 7 页 / 20 条、`avg_4114_harold_1` 6 页 / 16 条、`avg_1040_blaze2_1` 5 页 / 13 条、`avg_npc_296_1` 2 页 / 4 条（其中 32 条为单信号 `visual` 且 confidence 0.72–0.83，补 ref 会与多信号 0.85 区间冲突）。根因：这 5 包 `prompts/` 未带「证据下限」条目且模板示例写死 `visual+script`；wisdel/blaze2/thumpy 结果 mtime 05:00–05:48（早于本轮重标），harold/npc296 为 12:32/12:49 用旧 prompt 重标。**未写 `merged/`、未生成 PASS 报告**；`reports/b3_s1_report.json` 已改为 `ok:false, blocked:true`，`reports/b3_s1_validation.json` / `b3_s1_anomalies.json`（imageIssues 0 / failedPacks 5）/ `b3_s1_merged_validation.json` / `b3_s1_review.md` 均为失败态。临时合并指标（仅供定位、不可冻结）：60 包 / 76 组（64+12）/ 253 页 / 832 差分（687+145），mean `0.8674`（0.72–0.93），evidence `visual` 38 / 0.7968、`visual+ref` 29 / 0.8631、`visual+ref+script` 580 / 0.8701、`visual+ref+script+alias` 48 / 0.8994、`visual+script` 137 / 0.8653，`coreEmotion==null` 0 条，`data/checks/needs_review_b3_s1.json` 38 条（scanned 832）。→ 2026-11-25 收尾：5 包已重生成带「证据下限」的 prompt 并重标，重聚合 253/253 PASS（见下条）。
- [x] B3 s1 收尾重聚合（2026-11-25，session `ses_deccda244ffevW4crZs2DPghjZ`，不调用 VLM、不 commit、不启 b3_s2）：`avg_1035_wisdel_1` / `avg_1040_blaze2_1` / `avg_4114_harold_1` / `avg_4235_thumpy_1` / `avg_npc_296_1` 5 包 48 页重标 + `avg_npc_296_1 p1` 补证据后，`validate_face_pages.py` **253/253 PASS（0 FAIL，缺失 0 / 重复 0）**；`aggregate_face_batch.py --batch-name b3_s1` 重写 `merged/` 76 文件 832 条（687 待标 + 145 继承），整组 76/76 PASS。总 mean `0.8718`（0.85–0.93，60 包均值 0.8560–0.9100）；evidence `visual+ref` 51 / 0.8612、`visual+ref+script` 733 / 0.8708、`visual+ref+script+alias` 48 / 0.8994（不再有纯 `visual` 或 `visual+script`）；`coreEmotion==null` 0 条；`needs_review_b3_s1.json` 0 条（scanned 832）；`b3_s1_anomalies.json` imageIssues 0 / failedPacks 0。报告：`reports/b3_s1_validation.json`、`b3_s1_merged_validation.json`、`b3_s1_report.json`、`b3_s1_review.md`。
- [x] B3 s2 任务包（2026-11-26，本会话）：`reference/tagging_tasks/portrait_face/b3_s2/`，60 包 / 78 组（63 待标 + 15 继承）/ 239 页 / 841 差分（641 待标 + 200 继承）/ 20 个 agent buckets；`reports/b3_s2_coverage.json` 六项断言全 true（missing 0、duplicate 0、excluded 33），`reports/b3_s2_selfcheck.json` ok（60 包 / 78 组，errors 0）。`char_145_prove_1` 的 `base#N` 参考带命名已在 `build_face_batch.py` / `build_b1_verify.py` 放行并补单测，refband sprites = `base + #2..#5`（`$2/$3/$4` 禁令不变）。
- [x] B3 s2 打标/聚合（2026-11-26，VLM 分桶 20 桶 + Neon 定向修复 3 包 + 页级校验 + 聚合）：239/239 页 PASS（0 FAIL，缺失 0 / 重复 0）；`merged/` 78 文件 841 条（641 待标 + 200 继承），整组 78/78 PASS；总 mean `0.8706`（0.85–0.94；定向修复 `avg_4236_tmslot_1` g0 17 条及 g1 继承 17 条、`avg_4048_doroth_1` 10 条、`avg_npc_484_1` 3 条，验收对照图 `reports/b3_s2_neon_fix_compare.png` 已通过）；evidence `visual+ref` 38 / 0.8605、`visual+ref+script` 779 / 0.8706、`visual+ref+script+alias` 24 / 0.8883；`coreEmotion==null` 0；`needs_review_b3_s2.json` 0 条（scanned 841）；`b3_s2_anomalies.json` imageIssues 0 / failedPacks 0；质检 CLI `audit_batch_quality.py` + 抽检拼图 `build_spotcheck_sheet.py` 已落盘。review 含 `仅 visual+ref 弱证据（待标 28 / 继承 10）`。产物：`reports/b3_s2_validation.json`、`b3_s2_validation_pre.json`、`b3_s2_merged_validation.json`、`b3_s2_report.json`、`b3_s2_anomalies.json`、`b3_s2_review.md`、`b3_s2_quality_audit.json`、`b3_s2_neon_fix_compare.png`、`data/checks/needs_review_b3_s2.json`。
- [x] 聚合弱证据子栏持久化：`aggregate_face_batch.py` 新增 `weakEvidence`（review 子栏 + report JSON）；`export_weak_evidence.py` 产出 `reference/tagging_tasks/portrait_face/reports/weak_evidence_existing.md`（B1 1 / B2 3 / B3 s1 51，合计 55，B3 含 7 条继承）。
- [x] 名称补丁与核名规范：`avg_npc_298_1` → 宁辞秋；`avg_npc_2321_1` 目视终审为米格鲁（成年/精英干员形态，并入 `char_122_beagle`，本轮未重建 catalog）；规范 `docs/specs/portrait_face_tagging_spec.md` 升 v1.1，新增 §1.6「不确定角色必出图人工终审」，预览图 `reports/unmapped_review_b3_s2.png`。回归：`pytest scripts/python/tests` 412 passed。
- [x] 历史批次归档：`reference/tagging_work/` → `reference/_deprecated_tagging_work_202611/`（只追溯，不再写入）。
- [x] **旁路 MVP 全量交付（对照 `reference/tagging_tasks/reports/pipeline_progress.json`）**：
  - Stage 1 四 Tab 统一人工审查台（`scripts/calibrator/`，`c9b3dfa` + 热修 `29c8cf3`）；
  - Step A 多形态与视觉去重（`f75008e` + 返工 `e27af65`）：`data/overrides/character_states.json` 覆盖 **362** 包、识别 **130** 个视觉同图冗余包（`visualDuplicateOf`）、158 真差异包全量并排目视重审、**195** 组 4D `groupState`（0 validate errors）；
  - Step B 核名全覆盖（`962f1b0` + 升级 `0fb4a9c`）：`data/overrides/character_names.json` 覆盖 **506** 条（484 条视觉精标初稿 + 22 条已有人工 `verified`）；
  - MVP4 表情总表封装（`047613c`）：`data/generated/face_emotions.json`（schemaVersion 3，首批 **153** 包 / **195** 组 / **2,100** 条差分 / 1,712 missing，1,676,526 字节，两次构建 sha256 一致）；
  - Step C 全量背景语义（`6999a25` → `9821b16` → `5754fcc` → `4f147f1` → `a95ab84` → `2433794` → `d0fee04`）：`data/generated/background_semantics.json` 覆盖 **1,081 / 1,081** 非纯色背景（含 100 张 online-only，全语料引用覆盖率 **100.00%**，0 Zod errors）。

### 2.2 进行中

- [ ] B1 10 页人工抽检（BASE 锚点、全差分分页、refband 不跨组、裁切包含眉眼鼻嘴下巴；已完成打标/合并）。
- [ ] B2 30 包人工抽检（已完成打标/合并：107 页 / 398 条，mean 0.8752，needs_review 0；重点 8 个继承组与 6 个 4D pose 包）。
- [ ] B3 s1 人工抽检（已完成打标/合并：253/253 页 PASS，832 条 mean 0.8718，needs_review 0；重点 12 个继承组、12 个 4D pose 包与 5 个重标包）。
- [x] **B3 5 包定向重标（原阻塞项，已解除）**：`avg_1035_wisdel_1` / `avg_1040_blaze2_1` / `avg_4114_harold_1` / `avg_4235_thumpy_1` / `avg_npc_296_1` 已重生成带「证据下限」的 prompt 并重标 48 页，`avg_npc_296_1 p1` 补证据；`aggregate_face_batch.py --batch-name b3_s1` 重跑 253/253 PASS。
- [x] B3 s1 F1 修复后 4 包定向重标（`avg_108_silent_1` / `avg_4072_ironmn_1` / `avg_4114_harold_1` / `avg_npc_296_1`；旧 results 与 merged 已移入 `_discarded/`，页面/差分/refband/prompt 已定向重建并重标，批次 current 832 差分 / 253 页，imageIssues 0）。
- [ ] 人工抽检 B3 s2 `merged/`（重点 14 个多 group 包与 38 条弱证据：28 待标 + 10 继承）。
- [ ] `portrait_face` 结果聚合的 schema 冻结复核（`docs/DATA_SCHEMAS.md` §13）。

### 2.3 阻塞 / 风险

- **表情数据待抽检**：B1 10 页、B2 30 包（107 页 / 398 差分）、B3 s1（253 页 / 832 差分）、B3 s2（60 包 / 239 页 / 841 条）均已聚合且 0 FAIL；抽检通过前不冻结 `face_emotions.json`；四批 mean 0.8886 / 0.8752 / 0.8718 / 0.8706，needs_review 均为 0。
- **needs_review 阈值已被新证据规则架空（已知观测，不重跑 B1–B3）**：schema v5 §13.7 强制有有效 refband 必含 `ref`，且多信号置信度收敛在 0.85–0.95，旧的 `needs_review`（<0.78 或单信号）阈值实际已无条目，不能据此认为三批没有弱证据。现已落地：聚合 review 持久新增「仅 `visual+ref` 弱证据」子栏（含待标/继承分列），另有 `reports/weak_evidence_existing.md` 汇总存量三批（B1 1 条 / B2 3 条 / B3 s1 51 条）；b3_s2 为 38 条（28 待标 + 10 继承）。
- **B3 5 包证据下限缺口（已修复）**：`avg_4235_thumpy_1` / `avg_1035_wisdel_1` / `avg_4114_harold_1` / `avg_1040_blaze2_1` / `avg_npc_296_1` 原 46 页 / 129 条缺 `ref`，已重生成带证据下限的 prompt 并重标 48 页 + `npc296 p1` 补证据，重聚合 253/253 PASS；静态复核：三批均未聚合 `_discarded/` / `_stale_legacy/`（B1 merged 3、B2 merged 38、B3 merged 76）。
- **B3 s1 素材异常已清零（F1 修复 + 4 包定向重标）**：首轮 imageIssues 20 条（`avg_108_silent_1` 4、`avg_4072_ironmn_1` 9、`avg_4114_harold_1` 4、`avg_npc_296_1` 2）根因为整身差分被 `composite_face` 缩到 faceRect、128 脸贴片未用 hub `alphaTex` 去背、`classify_diffs` 用合成后面积比。已修 `face_batches.py` / `build_face_batch.py` 的合成器与 alpha 链路、`classify_diffs` 改用原始差分面积，4 包重标后 imageIssues 0 / failedPacks 0；`needs_review` 生成同时跳过 `_discarded/` 并按 `(pack,group,id)` 去重。
- **NPC 名称与背景语义未完成**：`data/checks/character_unmapped_report.json` 显示 1,808 包中 537 个映射到 PRTS 名、1,270 个未映射（其中 499 个 `name` 为 null、26 个非 NPC 未映射、0 个疑似错名；`avg_6d5_1` 已标记为非立绘 `non_character`，不再计入未映射池）；地点词 → 背景 id 属 M6 欠账。
- **表情覆盖率仍低**：`face_emotions.json` 仍为 pending，尚无正式表情表；渲染侧只能先走「官方 expression + 剧本先验」占位。

### 2.4 下一步勾选清单

- [ ] 用户抽检 `b1_preview.png` 与 10 页页面/`merged/` 结果，确认分页/裁切/refband 口径与 29 条标注。
- [x] 生成 `b2_top30` 任务包（30 包 / 107 页，`reference/tagging_tasks/portrait_face/b2_top30/plan.json`，生成时全部 `pending`，现已完成合并）。
- [x] 执行 `b2_top30`（30 包 / 38 组 / 107 页；107/107 PASS，398 条合并完成，mean 0.8752）。
- [ ] 人工抽检 B2 30 包 `merged/` 结果（重点 8 个继承组与 6 个 4D pose 包）。
- [x] 执行 `b3_s1` 重聚合（`--batch-name b3_s1`；253/253 页 PASS，76 组 / 832 条，mean 0.8718）。
- [ ] 人工抽检 B3 s1 `merged/` 结果（重点 12 个继承组、12 个 4D pose 包与 5 个重标包）。
- [x] 生成并执行 `b3_s2`（60 包 / 78 组 / 239 页；239/239 PASS，841 条，mean 0.8706，0 FAIL，review 含弱证据子栏；3 包 Neon 定向修复验收通过）。
- [ ] 人工抽检 `b3_s2` `merged/` 与弱证据子栏（28 待标 + 10 继承）；下一批 `b3_s3` 待指令，不自动启动。
- [x] 三批收尾重聚合（`merge_b1_pages.py` + `aggregate_face_batch.py`；重写 `merged/`、`<batch>_report.json`、`<batch>_review.md`、`<batch>_anomalies.json` 与 `data/checks/needs_review*.json`）。
- [x] 每批收尾产出 `reports/b2_report.json`（成功页/失败页/继承节省/置信度分布/needs_review）。
- [ ] 结果只落 `reference/tagging_tasks/` 与 `data/checks/`，**不自动 commit**。

## 3. UI / 剧情演出主线

### 3.1 已完成（可复验）

- [x] `67f0684` M2 双模编译 + 两档导演 + M3 渲染内核（17 原语、双层持久化契约）。
- [x] `2929d5f` M4 离线索引、校对台、真实素材演练台（阿米娅/切尔诺伯格案例）。
- [x] `e8223be` 数据 checkpoint：8 张正式表供 UI 只读消费。
- [x] 正式皮肤/挂载壳已落 `src/ui/` 与 `src/app/mount.ts`（`ccdd30b` 文档对齐）。
- [x] `c5d7653` **阶段①底座闭环**：8 表契约（`catalogs.ts`）、13 核心情绪、v2 `portrait_layouts`、极薄本地预览与 RGB+`[alpha]` 代理、Playwright + `agent-browser` 闭环。

- [x] `29fee6d` **阶段②+③正式画布、高频指令与交互闭环**：真源 `440/640/840` + `m→l→r` + Y-up `-dy` + 相机内外分层、高频 DSL + `player-controller.ts`、极简顶栏 SVG HUD 与深炭黑/`#ffcf28` 抽屉、双栈字体与真图验收。
- [x] `ba0e143` **阶段④ Batch 4.1（高频动效 + WebAudio 真实音频引擎）**：立绘 `posfrom/posto`/`afrom/ato`/`action`、`CharacterAction`（`move/jump/shake/zoom/exit`）、`BackgroundTween`/`ImageTween`、`CameraEffect`（`Grayscale`/`Colorinverse`/`Chaos` 仅作用于相机层）、WebAudio 样本级 `intro→loop` 定时衔接 + 跨曲淡入淡出 + 命名声道并发混音（取消 `MAX_SFX=2`）+ 主/脚本音量分离 + `server.mjs` `story_variables.json` `$key` 展开。
- [x] `6dcfab4` **阶段④ Batch 4.2（高频叙事排版与过场演出）**：`Subtitle`（居中字幕 + 安全富文本 DOM 渲染）、`Sticker`/`StickerClear`（多槽并发贴字）、`Curtain`（八向/四角 45° 电影黑边 + 20px 羽化）、`ShowItem`/`HideItem`（32px 相框与 cutin 裁切窗）、`Multiline`（续写累积合并 LOG）、`Dialog(head)`/`PopupDialog` 通讯头像弹窗与本地 `/api/assets/item/`、`/api/assets/avatar/` 代理。
- [x] `530edc0` **阶段④ Batch 4.3（长尾演出特效 + 6 章高复杂度真实剧本回归）**：`Focusout` 景深高斯模糊、`CharacterCutin` 特写切入条、`Interlude` 多通道画中画、`CgItem`/`HideCgItem`、`ImageRotate`、`LargeBg`/`LargeBgTween`、`AnimText`/`AnimTextClean`、`Theater`/`Label`/`Warp` 与 84 条战斗宿主/23 条笔误指令静默跳过；6 章跨时期真实高复杂度剧本端到端零报错回归通过。
- [x] **阶段④ Batch 4.4（`bgeffect`/`effect` 粒子摸底与轻量 Canvas 2D 程序化特效引擎）**：全语料 2,829 次调用摸底归档至 `docs/research/avg_effects_catalog.md`；零依赖 Canvas 2D 双画布程序化引擎（`src/ui/effects.ts`，`.ark-sp-fx-bg` 背景之上/立绘之下 + `.ark-sp-fx-fg` 立绘之上/UI 之下）覆盖雨/雪/暴风雪/余烬/烟雾/风沙/光束/眼睑/干扰/速度线/大气遮罩/火花打击/刀光斩击/雷电魔法/表情符号 14 类原型（高频覆盖 80%+），冷门专属 Prefab 优雅记 `[info]` 诊断（`1ea8ed7`）。
- [x] **阶段⑤ MVP 全闭环（酒馆挂载 + 单体包 + Batch 1–3 可用性与 Harness v2 + 真机收口）**：
  - `2a0f2d8` **Spec v2 & Batch 1**：`RuntimeLogger` 脱敏日志、三 Tab 设置抽屉（运行诊断）、`Ark播放器` 原生脚本按钮 + 仅最新 AI 楼底栏高隔离入口（与 `ST_Ark_StatusBar` 零冲突）、IndexedDB v2 + 双模式聊天记录（方舟记录 / 酒馆原消息）+ 防误触跨楼纵栏；
  - `31c3724` + `c613c60` **UI 精修 & Batch 2（Harness v2）**：设置抽屉分段下划线与暗色滚动条、拼接 CG 去 `<1px` 缝、两段式非破坏区块预标（`block-pretagger.ts`）、长文防滚动条确定性裁切器（`beat-splitter.ts`）、效果器手册与 `director.scratchpad`、虚拟只读 `vfs_ls/read/grep`、只读合流旁路 1,081 背景 / 130 去重 / 506 人名、`pnpm prompt:dump`；
  - `4ff72f4` + `cb53a24` + `c2c42b1` **Agentic 上下文、在线查证与 Batch 3 实测修复**：默认切 `full` 模式（`maxAgentTurns=15`、`maxContextTokens=400K`）、取消单楼读 1 次死限 + 流程后主动释放内存、新增 `search_prts_wiki` 在线查证缓存、API Key `obf:v1:` 混淆、脱敏 `scripts/st-live/`（`st:live:dump` / `st:live:verify`）与 Playground 真实会话选择器、确定性剥离成对引号、分级 Agent 轨迹、`stage.set` 硬切场自动清退、在场发言人防变黑纠偏、终态三区域共存（Decision + 剧场内输入框 + 底部条）；
  - `11a35ff` + `b823035` + `ebd18ed` **Prompt 单一真源 + 1:1 地点动效 + 真机三项收尾与 PC/移动端全屏策略**：全仓默认提示词统一收口为 `src/core/director/default-prompts.json`（消除 6 处历史矛盾）、1:1 复刻原版左下角地点跳转报幕（`LocationBanner` / `ui.location`：宽边扩散菱形波纹 + 哑光银灰实心菱形 + 白点→四格风车→垂直罗盘指针 + 8 帧并排对比）、移动端纯黑 `#000000` + 自动 90° 横屏全屏（`播放设置` 可关）、PC 端默认页面全屏 + 顶栏纯 SVG 全屏图标、ST 全局 CSS 作用域硬隔离 + `fonts.loli.net` 镜像、导演三人同屏 ±100px 自动外扩（`340/640/940`）。

### 3.2 进行中

- [ ] **阶段⑤ 收尾验收与后续迭代准备**：核心文档与双 Agent 免冲突通信区 `reference/agent_bridge/` 对齐；下一阶段接入旁路 BGM/CG 语义并持续迭代目标卡生态体验。

### 3.3 阻塞 / 风险

- **BGM / CG 情景语义待旁路补标**：当前 `bgm_semantics.json`、`cg_semantics.json` 排在旁路长尾队列（已通过 `reference/agent_bridge/mainline_status.md` 挂单 P0/P1），在此之前导演可通过 `search_prts_wiki` 兜底查证。
- **剩余立绘表情渐进补齐**：`face_emotions.json` 已覆盖首批 153 个高频包，剩余 950 包缺失时由渲染层与编译器优雅降级，不阻塞播放。

### 3.4 下一步勾选清单

- [x] 阶段①：对齐 §12 数据契约 + 13 情绪 + 极薄本地预览服务 + Playwright CLI 真机实拍（`c5d7653`）。
- [x] 阶段②：盘点真实剧本全指令清单，逐条核验现有后端可用度（`docs/research/avg_commands_and_runtime_audit.md`）。
- [x] 阶段③：Ranana 极简画布 + 0.3.9 核心交互 + 真源坐标/分层 + M5a-1 全量修复与真图验收（`29fee6d`）。
- [x] 阶段④：全部 4 批次（4.1 动效+WebAudio / 4.2 叙事排版+过场 / 4.3 长尾特效+6 章回归 / 4.4 Canvas 2D 程序化粒子引擎）全部交付验收（`1ea8ed7`）。
- [x] 阶段⑤（MVP 全闭环）：SillyTavern 原生扩展 + 酒馆助手单体包 + Spec v2 Batch 1–3 + Prompt 单真源 + 1:1 地点动效 + PC/移动端全屏与样式隔离 + 三人外扩全部落地并过真机零扣费复测（`ebd18ed`）。
- [ ] 下一阶段：接入旁路 `bgm_semantics.json` / `cg_semantics.json`、世界书可控管理扩展口与大资产触发后的 Skill 化渐进披露。

## 4. 里程碑对照

| 里程碑 | 状态 | 证据 |
| --- | --- | --- |
| M0 契约与骨架 | 已完成 | `98ff5c7` |
| M1 纯逻辑层 | 已完成 | `98ff5c7` |
| M2 编译层 + 导演 | 已完成 | `67f0684` → `11a35ff` |
| M3 渲染内核（50 原语） | 已完成 | `67f0684` → `b823035` |
| M4 离线数据管线 + 旁路 MVP + 全量背景 | 已完成 | `2929d5f` / `e8223be` / `047613c` / `d0fee04` |
| M5a AVG 皮肤/挂载 + 1:1 地点动效 + 全屏/隔离 | 已完成 | `29fee6d` → `ebd18ed` |
| M5 酒馆/酒馆助手双形态零侵入适配 | 已完成 | `2a0f2d8` → `ebd18ed` |
| M6 目标卡非破坏预标与生态共存 | 已完成（MVP） | `c613c60` / `4ff72f4` / `cb53a24` / `c2c42b1` |
| M7 在线按需（PRTS + 缓存 + 查证） | 已完成 | `4ff72f4` / `cb53a24` |
| M8 回归与发布准备 | 进行中 | 全门禁 561 单测 + 15/15 E2E + 真机零扣费复测通过 |

## 5. 认领与交接

- 新会话先读：`AGENTS.md` → 本文件 → `docs/BLUEPRINT.md` → `reference/agent_bridge/`（`mainline_status.md` / `sidecar_status.md`）→ 领域文档。
- **双 Agent 单写者约定**：日常状态互通统一读写 gitignored 的 `reference/agent_bridge/`（主线只写 `mainline_status.md`，WSL2 旁路只写 `sidecar_status.md` 与 `pipeline_progress.json`）；**`docs/TASK_BOARD.md` 由 Windows 主线在阶段里程碑统一同步维护**，彻底杜绝双线写冲突。
- 交接：更新 §6，附提交哈希/文件路径/门禁结果；不写无证据的「已完成」。
- **下阶段优先队列**：
  1. **P0（旁路）**：补齐 `bgm_semantics.json` / `cg_semantics.json` 并写 `reference/agent_bridge/sidecar_status.md`；
  2. **P1（旁路 · 跨名/幼名/称号/`?`尾缀多形态立绘自动化归并）**：当前 `build_character_catalog.py` 仅按「`baseCharId` + 精确同名」聚出 220 个多包实体，导致 `avg_npc_1121_1(薇薇安)` / `avg_npc_215_1(烛骑士)` → `char_4098_vvana(薇薇安娜)`、`avg_421_laplum_1(拉菲艾拉)` → 羽毛笔、以及 7 个末尾带 `?` 变体包（`能天使?`/`德克萨斯?`/`阿米娅?`/`Mon3tr?`/`娜斯提?`/`刻俄柏?`/`银灰?`）未并入本体。建议按 4 层可脚本化管线批量产出候选并写入 `data/overrides/character_entities.json`（主线 `build.mjs` 已全量合流，零代码改动生效）：
     - **L1 确定性清洗**：剥离尾缀 `?`/`？`/引号归并 `?` 包；解析 `avg_<数字>_*` 干员编号段对齐 `char_<数字>_*`；
     - **L2 本地剧情信号**：扫描 `observedSpeakers` 跨包交叉命中（如 `avg_4098_vvana_1` 自身 `observedSpeakers` 已含 `"薇薇安": 3`）+ 同活动章节子串/前缀匹配；
     - **L3 PRTS MediaWiki 只读元数据 API**：用 `list=imageusage` / `prop=images` 反查干员词条「剧情立绘」挂载的 `Avg_npc_*` 文件归属，辅以 `redirects` 查询称号/本名重定向（只读元数据、严禁抓媒体/正文）；
     - **L4 拼图快审落盘**：复用 `_compose_pose_grid.mjs` 左右拼图剔除同名异人/亲属误命中后写入 `character_entities.json`（`merges` + `packOverrides`）并重建 catalog。
  3. **主线**：待旁路产出后只读合流；后续体验优化含同楼断点续播（按 `chatIdentity + mesId` 记 `lastBeatIndex`）与世界书可控管理扩展口。

## 6. 变更记录（追加）

- 2026-11-24：建立本看板；核对提交 `e1cf6f2`→`4733994`、8 张 generated 表、B1 3 包预览（10 页）与 30 包夜批计划（0 落标）。
- 2026-11-24（session `ses_df148dee0ffeJediPdWvqvd12A`）：B1 10 页打标/合并。补 `visual+ref+script` 枚举（`docs/DATA_SCHEMAS.md` §13.2/§13.3、`docs/specs/portrait_face_tagging_spec.md`、`face_batches.py`、`validate_face_results.py`）；新增 `validate_face_pages.py`（10/10 PASS）与 `merge_b1_pages.py`（3 组 29 条，组校验 == fullGroupDiffCount）；重写凯尔希 14 条为 `visual+ref+script`（`12$1` 保留 `visual+ref`）；生成 `reports/b1_pages.json`、`reports/b1_report.json`、`data/checks/needs_review.json`（0 条）；均值 0.8897，门禁 pytest exit 0、`pnpm guard` assets ok。未 commit、未启动 B2。
- 2026-11-24（B2 任务包生成 Worker）：新增 `scripts/python/tagging/build_b2_top30.py`（复用 B1 冻结分页/裁切/prompt；多 group 同号对齐标 `inheritFrom:0` 只出主组页；refband 扩展同包 group 0 的 `$1` / `char_*_N` / 纯数字命名）与 `scripts/python/tests/test_b2_top30.py`（8 例）。产物 `reference/tagging_tasks/portrait_face/b2_top30/`：30 包 / 38 组（30 待标 + 8 继承）/ 107 页 / 398 差分 / 107 prompts / 30 refbands / 6 张 4D 对比图 / `reports/b2_preview.png`；`reports/b2_coverage.json` 断言 expected 398 = fullDiff 398、missing 0、duplicate 0、pagesMatchCeil、inheritedGroupsAligned 全 true；`b2_selfcheck.json` ok；pytest 329 passed、`pnpm guard` assets ok；未调用 VLM、未 commit，`git status` 仅 2 个新脚本（reference/dist 0 条）。
- 2026-11-24（B2 聚合 Worker，session `ses_df0ff0a20ffeqstwQUy5vCY1I7`）：新增 `scripts/python/tagging/aggregate_b2_top30.py`（整组合并 + `apply_group_inheritance` 结构继承 + 整组校验 + 报告）与合成用例 `scripts/python/tests/test_aggregate_b2_top30.py`（4 例）。对账 `plan.json` / `batch_manifest.json` / `reports/agent_buckets.json`：30 包 / 38 组 / 107 页 / 283 待标差分 / 8 继承组 / 115 继承差分 = 398，与 bucket 断言一致；页校验 107/107 PASS（0 FAIL，缺失 0、重复 0）。产物：`merged/` 38 文件（398 条，按 diffIndex 排序、base 0 出现；8 继承组写 `inheritedFromGroup:0`）、`reports/b2_validation.json`、`reports/b2_merged_validation.json`（38/38 PASS）、`reports/b2_report.json`、`data/checks/needs_review_b2.json`（0 条，未覆盖 B1 清单）。总 mean 0.8752（0.85–0.93，30 包均值 0.856–0.9025）。门禁：pytest 全量 333 passed（含新增 4 例）、`pnpm guard` assets ok (255 files)；未调用 VLM、未 commit、未启动 B3；`git status` 仅 docs/新脚本/`data/checks/needs_review_b2.json`，reference/dist 0 条。
- 2026-11-24（B3 s1 聚合 Worker）：重建 `reports/b3_s1_validation.json` 与 `data/checks/needs_review_b3_s1.json`，调用 `validate_face_pages.py` + `aggregate_face_batch.py --batch-name b3_s1`（未调用 VLM）。对账 `plan.json` / `batch_manifest.json` / `reports/agent_buckets.json`：60 包 / 76 组（64 标 + 12 继）/ 253 页 / 833 差分（688 待标 + 145 继承）/ 12 个 4D pose 包，`agent_buckets` 断言全 true。页校验 253/253 PASS（0 FAIL、缺失 0、重复 0）。`merged/` 76 文件 833 条（按 diffIndex 排序、base 0 出现；12 继承组 / 11 包写 `inheritedFromGroup:0`），整组校验 76/76 PASS。总 mean 0.8452（0.7000–0.9100，60 包均值 0.756–0.8989）；evidence `visual` 258/0.7926、`visual+ref` 82/0.8659、`visual+ref+script` 249/0.8685、`visual+script` 196/0.8648、`visual+alias` 23/0.8900、`visual+ref+script+alias` 25/0.8932。`needs_review_b3_s1.json` 258 条（`coreEmotion==null` 19 条）；`b3_s1_anomalies.json` imageIssues 20 条（diff_mismatch 10 / other 7 / non_face 3）、failedPacks 0。门禁：pytest 344 passed、`pnpm guard` assets ok (260 files)。未 commit、未启动 b3_s2、未改前端；`git status` 仅 TASK_BOARD + 既有脚本改动/新增脚本 + `data/checks/needs_review_b3_s1.json`，reference/dist 0 条。
- 2026-11-25（B3 F1 合成器修复 Worker，未调用 VLM）：修复 `face_batches.py`（`PackAssets.load` 传 hub `alphaTex`；`SpriteInfo` 带 `alpha`/`isWholeBody`；新增 `is_whole_body_diff`，`_cell_image` 对整身差分直接返回原始 RGBA、仅 128 脸贴片贴 faceRect）、`build_b1_verify.py`（`classify_diffs` 改用原始差分图面积：同尺寸整身小改保留、>35% 大改排除、异尺寸脸贴片保留）与 `build_face_batch.py`（`--only-pack` / `--merge-existing` 定向重建只替换目标包 manifest/plan 条目并合并 totals）。定向重建 `avg_108_silent_1`(4 页/10)、`avg_npc_296_1`(4/10，排除 11$1)、`avg_4114_harold_1`(6/16)、`avg_4072_ironmn_1`(4/11)：18 页/47 差分，批次 60 包/253 页/832 差分；其它 56 包页面/结果未动。旧 18 条 results 与 4 条 merged 移入 `_discarded/` 待重标；预览 `reports/b3_s1_rebuild_preview.png`、全页 `reports/b3_s1_rebuild_pages.png`、自检 `reports/b3_s1_f1_selfcheck.json`（whole-body cell diff ≤0.073、共享 crop、ironmn 贴片 minAlpha 0）。新增 `tests/test_face_compositor.py`（3 例）与 rebuild 合并用例。门禁：pytest 全量 351 passed、`pnpm guard` assets ok (261 files)；未 commit。
- 2026-11-25（B3 s1 修复后重聚合 Worker，session `ses_deef544e6ffei7U1gHTjwWwWpN`，未调用 VLM / 未 commit / 未启动 b3_s2）：4 包定向重标落盘后重跑 `validate_face_pages.py`（253/253 PASS，0 FAIL，缺失/重复 0）与 `aggregate_face_batch.py --batch-name b3_s1`，`merged/` 76 文件 832 条（687 待标 + 145 继承；`avg_npc_296_1 11$1` 排除），整组 76/76 PASS。总 mean 0.8482（0.7200–0.9100），60 包均值 0.7709–0.8989；4 个重标包 mean `avg_108_silent_1` 0.8740 / `avg_4072_ironmn_1` 0.8664 / `avg_4114_harold_1` 0.8394 / `avg_npc_296_1` 0.8410；imageIssues 0 / failedPacks 0（重标页全 `[]`）。复验 18 页重建页：silent/296 无缩脸、harold 无串角/缩全身、ironmn 无背景方块；`char_1011_purgatory_1` 4 条 `coreEmotion==null` 为真实黑眼罩遮面（保持不改）。修复 `build_needs_review.py`：扫描跳过 `_discarded/` 并按 `(pack,groupIndex,id)` 去重（新增 `test_needs_review_skips_discarded_and_dedupes`），`data/checks/needs_review_b3_s1.json` 去重后 231 条（scanned 832；`coreEmotion==null` 6 条）。产物刷新：`reports/b3_s1_report.json`、`b3_s1_anomalies.json`、`b3_s1_review.md`、`b3_s1_merged_validation.json`、`b3_s1_validation.json`。门禁：pytest 全量 352 passed、`pnpm guard` assets ok (261 files)；`git status` 中 reference/dist/data 未入库资产 0 条，仅 docs/scripts/tests 与 `data/checks/needs_review_b3_s1.json`。
- 2026-11-25（代码防护 Worker B1，session `ses_deea6a962ffeckuktPZunfQ7U2`，未调用 VLM / 未重跑打标 / 未 commit / 未改 data）：`face_batches.py` 新增 diffUnion 防炸框（最小连通域 40px、3×3/5×5 开运算、粗 28/细 11 分层阈值、主体 top 0–45% 头部 ROI、单边 `min(360, 0.45×主体高)`、`diffUnion → faceRect → 伴生 AVG faceRect → 头部 ROI` 回退、禁止 clamp 全图）与 `CropDecision`；`build_b1_verify.py` / `build_face_batch.py` 页面 manifest 记录 `cropDecision`、`cropIssues`、`blocked`，selfcheck 对超 360 / 超主体比 / 格内脸短边 <48px 硬阻断并校验整身不缩脸、alphaTex 必过；`PackAssets.load` 对 alphaTex 缺失/尺寸不符直接报错；`validate_face_pages.py` 落实半遮面（true 仅双眼+嘴同时 occluded 或 imageIssues 非空）、eyes/mouth 禁 null、证据下限（ref/script/alias 必进 evidenceSource）；同步 prompt 模板与 `docs/DATA_SCHEMAS.md` §13（规范 v4，新增 §13.7）。新增 `test_face_crop_guard.py` 与半遮面/证据/alpha/selfcheck 用例。门禁：pytest 全量绿、`pnpm guard` 待跑；未 commit。
- 2026-11-25（联网核名 Worker N，未调用 VLM / 未 commit）：新增 `data/overrides/character_names.json`（schemaVersion 1，19 包：6 具名 + 13 通用立绘，`avg_6d5_1` 入 `uncertain`）。`build_character_catalog.py` 升 `schemaVersion` 8，新增 `--name-overrides`、`manual_override` 名字源、`extraAliases`/`archetypeTags` 透传与 `generic:true` 实体标记，人工核名可并入唯一同名已映射实体。重建 `data/generated/character_catalog.json`：nameStatus mapped 1215 / generic 106 / unmapped 487，nameOverrides 19，entities 1498；`char_249_muesys_8` 并入 `char_249_mlyss`。同步 `docs/DATA_SCHEMAS.md` §1.3/§4。门禁：角色目录/全量其余 pytest 377 passed；唯一失败 `test_night_b1::test_collect_marks_pending_done_failed_and_aggregates` 由并行 worker 的 `validate_face_results.py` 证据下限改动引起，与本次核名无关；`pnpm guard` assets ok (264 files)；两次重建字节一致。
- 2026-11-25（重聚合与总复验 Worker AGG，session `ses_decfbcc5affeXPg917ZKjMINid`，未调用 VLM / 未 commit / 未启动 b3_s2 / 未改任何标注）：
  - B1 `b1_verify_3packs`：`merge_b1_pages.py` + `aggregate_face_batch.py --batch-name b1_verify_3packs`；10/10 页 PASS，3 组 29 条，mean 0.8886（0.85–0.92），evidence 全部含 ref，imageIssues 0 / failedPacks 0，`needs_review.json` 0（scanned 29）。产物 `b1_report.json`、`b1_verify_3packs_report.json`、`b1_verify_3packs_review.md`、`b1_verify_3packs_anomalies.json`。
  - B2 `b2_top30`：`aggregate_b2_top30.py`（兼容前缀 `b2_*` + `b2_top30_*`）；107/107 页 PASS，38 组（30+8）398 条（283+115），mean 0.8752（0.85–0.93，30 包 0.8523–0.8919），evidence `visual+ref` 3 / `visual+ref+script` 385 / `+alias` 10，imageIssues 0 / failedPacks 0，`needs_review_b2.json` 0（scanned 398）；写回 `merged/` 38 文件。
  - B3 `b3_s1`：页校验 207/253 PASS、46 FAIL，全部为 `evidenceSource` 缺 `ref`（schema v5 §13.7），129 条集中在 5 包（thumpy 26 页/76、wisdel 7/20、harold 6/16、blaze2 5/13、npc296 2/4；其中 32 条单信号 `visual` 0.72–0.83，补 ref 与 0.85 多信号区间冲突，须真重标）。根因：5 包 prompt 无「证据下限」条目且模板示例写死 `visual+script`；3 包结果 mtime 05:00–05:48（早于本轮重标），2 包 12:32/12:49 用旧 prompt 重标。未写 `merged/`；`reports/b3_s1_report.json` 改为 `ok:false/blocked:true`，validation/anomalies（imageIssues 0 / failedPacks 5）/merged_validation/review 均失败态；临时合并（仅供定位）60 包 / 76 组 / 253 页 / 832 差分，mean 0.8674（0.72–0.93），null 0，`needs_review_b3_s1.json` 38（scanned 832）。
  - 复验修正：`char_1011_purgatory_1 #2–#5` 已是 `faceOccluded=false` + 13 词（惊讶/微笑/无奈/疑惑，eyes=occluded，`visual+ref+script` 0.86–0.87）；`coreEmotion==null` 全批 0 条；`avg_1020_reed2_1|0|4$1` 重标后为 `惊讶`（旧「双遮/垂纱」判断来自整身缩脸坏图，非真实遮面）。
  - 隔离性：`validate_face_pages` 只扫 `pages/*.manifest.json`、`build_needs_review` 跳过 `_` 前缀目录；确认未聚合 `_discarded/` / `_stale_legacy/`（B1 merged 3、B2 merged 38、B3 merged 未重写）。门禁见下条。
  - 口径同步：`docs/DATA_SCHEMAS.md` §13 为 **v5**（证据下限与 `imageIssues` 豁免按当前 sprite 单条目判定，`refband` 仍页/组级共享；§13.7）；`data/overrides/character_names.json` 19 包（6 具名 + 13 通用，`avg_6d5_1` uncertain）已由 `build_character_catalog.py` schema 8 并入；76 个 legacy 重建包按 `reference/tagging_tasks/portrait_face/reports/relabel_buckets.json` 分 22 桶重标（b1 2 / b2 23 / b3 51，264 label 页 / 706 label 差分）。
  - 门禁：pytest 378 passed（exit 0）；`pnpm check` exit 0（biome 123 files + tsc + guard ok 264 files）；`pnpm guard` exit 0。未 commit、未启动 b3_s2。
- 2026-11-25（最终聚合 Worker，session `ses_deccda244ffevW4crZs2DPghjZ`，不调用 VLM / 不 commit / 不启 b3_s2）：
  - **口径与数据前置（本轮回执）**：① schema v5 per-sprite 证据下限已生效——`faceOccluded=false` 且无 `imageIssues` 时，有有效 refband 必含 `ref`、`scriptHitCount>0` 必含 `script`、有官方 alias 必含 `alias`，`imageIssues` 非空按单 sprite 豁免（`docs/DATA_SCHEMAS.md` §13.7）；② 名称补丁 `data/overrides/character_names.json` 19 包 = **6 具名**（`avg_486_espumo_1` / `avg_4091_ulika2_1` / `char_249_muesys_8` / `avg_npc_034` / `avg_npc_296_1` / `avg_npc_211_1`）+ **13 通用**（`generic:true` + `archetypeTags`，`avg_6d5_1` 留 uncertain），由 `build_character_catalog.py` schema 8 并入；③ **76 个 legacy 重建包**按 22 桶重标（b1 2 / b2 23 / b3 51，264 label 页 / 706 label 差分），另 **5 包**证据下限定向重标（48 页）+ `avg_npc_296_1 p1` 补证据。
  - **B1 `b1_verify_3packs`**：`merge_b1_pages.py` + `aggregate_face_batch.py --batch-name b1_verify_3packs`；3 包 / 3 组 / 10 页 / 29 条（29 待标 + 0 继承），10/10 页 PASS，mean **0.8886**（0.8500–0.9200），包均值 `avg_003_kalts_1` 0.8780 / `char_002_amiya_1` 0.8967 / `char_010_chen_1` 0.9060；evidence `visual+ref` 1 / `visual+ref+script` 14 / `+alias` 14；needs_review 0（scanned 29）；imageIssues 0 / failedPacks 0。产物 `merged/` 3、`reports/b1_report.json`、`b1_verify_3packs_report.json`、`b1_verify_3packs_review.md`、`b1_verify_3packs_anomalies.json`、`data/checks/needs_review.json`。
  - **B2 `b2_top30`**：`aggregate_face_batch.py --batch-name b2_top30 --report-prefix b2 --artifact-prefix b2_top30`；30 包 / 38 组（30 待标 + 8 继承）/ 107 页 / 398 条（283 + 115），107/107 页 PASS，整组 38/38 PASS，mean **0.8752**（0.8500–0.9300），包均值 0.8523–0.8919；evidence `visual+ref` 3 / 0.8567、`visual+ref+script` 385 / 0.8753、`+alias` 10 / 0.8750；needs_review 0（scanned 398）；imageIssues 0 / failedPacks 0。产物 `merged/` 38、`reports/b2_report.json`、`b2_top30_review.md`、`b2_top30_anomalies.json`、`data/checks/needs_review_b2.json`。
  - **B3 `b3_s1`**：`aggregate_face_batch.py --batch-name b3_s1`；60 包 / 76 组（64 待标 + 12 继承）/ 253 页 / 832 条（687 + 145），253/253 页 PASS，整组 76/76 PASS，mean **0.8718**（0.8500–0.9300），包均值 0.8560–0.9100；evidence `visual+ref` 51 / 0.8612、`visual+ref+script` 733 / 0.8708、`+alias` 48 / 0.8994（无纯 `visual` / `visual+script`）；needs_review 0（scanned 832）；imageIssues 0 / failedPacks 0。5 个重标包 mean：`avg_1035_wisdel_1` 0.8625、`avg_1040_blaze2_1` 0.8723、`avg_4114_harold_1` 0.8731、`avg_4235_thumpy_1` 0.8762、`avg_npc_296_1` 0.8630。产物 `merged/` 76、`reports/b3_s1_report.json`、`b3_s1_review.md`、`b3_s1_anomalies.json`、`data/checks/needs_review_b3_s1.json`。
  - **复验**：三批 `coreEmotion==null` 全 0；`char_1011_purgatory_1 #2–#5` 为 `惊讶 / 微笑 / 无奈 / 疑惑`（`faceOccluded=false`，`eyes=occluded`，`visual+ref+script`，0.86–0.87）。门禁：`pytest scripts/python/tests` exit 0；`pnpm check` exit 0（biome 123 files + tsc + guard ok 264 files）；`pnpm guard` exit 0。未 commit、未启动 b3_s2、未改 `src/`。
- 2026-11-25（最终收尾 Worker W1，不调用 VLM / 不 commit / 不启 b3_s2）：
  - **Schema 8 对齐**：`docs/DATA_SCHEMAS.md` §0 速览表与 §4 统一 `character_catalog` schemaVersion **8**（同步 alter_groups 字节/行数）；§1.3/§4.6 明确 `data/overrides/character_names.json` 的 `manual_override`（含 `extraAliases`/`archetypeTags`）在所有确定性底座之后最后应用，重复构建字节一致，不改写底座推导。
  - **`avg_6d5_1` 非立绘**：`data/overrides/character_names.json` 新增 `nonCharacter:true` + `assetKind:"cg_or_bg"` + 误放立绘目录说明（现 20 包 = 6 具名 + 13 通用 + 1 非立绘，`uncertain` 清空）；`build_character_catalog.py` 新增 `nameStatus:"non_character"` 与 `counts.nonCharacter`，并把它排除出 `entities`、`character_unmapped_report.json`、`unmapped_names_candidates.json` 与 `alter_groups.json` 未匹配列表。
  - **重建与复验**（两次运行字节一致，catalog sha256 `EE512CBEA2C74A67447ADDB6F90BB929054B43221A62AA2F9F811AE77A4E6734`）：catalog schema 8 / characters 1808 / mapped 537 / unmapped 1270 / nonCharacter 1 / entities 1497；nameStatus `mapped` 1215 / `unmapped` 486 / `generic` 106 / `non_character` 1；unmapped report `unmapped` 1270 / `nameNull` 499 / `unmappedNonNpc` 26 / `nonCharacter` 1，`avg_6d5_1` 不在任何清单；candidates `nonNpcUnmapped` 26；alter_groups `unmatchedPacks` 1270。
  - **测试**：新增 `test_non_character_override_is_excluded_from_entities_and_unmapped_pools`、`test_non_character_override_requires_asset_kind`，并更新 unmapped report counts 断言。
  - **下会话起步二选一（不并行）**：① 继续 `b3_s2` 60 包；② 冻结 bg Schema 启动 MVP 背景小批。详见 §5。
  - **门禁**：pytest 380 passed；`pnpm check` exit 0（biome 123 files + tsc + guard ok 264 files）；`pnpm guard` exit 0。未 commit；`.kilo/`、`reference/`、`dist/`、媒体 0 条。
- 2026-11-26（UI 主线阶段① Worker，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，未 commit、未触碰旁路 §2/`reference/tagging_tasks/`/`data/overrides/`/`scripts/python/tagging/`）：
  - **共享契约升级登记（8→13 核心情绪）**：`src/core/data/catalogs.ts` 锁定 `DATA_SCHEMAS.md` §13.1 的 13 核心情绪顺序（`微笑/开心/害羞/平静/沉思/疑惑/严肃/生气/惊讶/担忧/无奈/悲伤/痛苦`），同步升级 `src/core/data/schema.ts` 的 `EmotionNameSchema` 与 `src/core/compile/from-annotations.ts` 的 `EMOTION_NAMES` 并新增确定性近邻回退链 `EMOTION_FALLBACK_CHAINS`。
  - **§12 数据契约统一**：新增 `src/core/data/catalogs.ts` 严格覆盖 `data/generated/` 全 8 张正式表（`portrait_layouts` v2、`character_catalog` v8、`alter_groups` v3、`background_catalog` v1、`bgm_catalog` v1、`sfx_catalog` v1、`cg_catalog` v1、`source-version` v1 含 `counts.images` + `lastError`），统一 `availability`（`local`→`local-only`）并预留 `face_emotions` v3 优雅降级；废弃并移除 `src/core/data/geometry.ts`；`schema.ts` 旧数组契约标 `@deprecated`。
  - **UI 迁移 `portrait_layouts` v2**：`src/ui/stage-layout.ts` 槽位中心对齐 50%±24%（`332.8 / 640 / 947.2`），`resolvePortraitRenderPlan` 严格分流 `whole` vs `face-patch` 并加 `rawWidth > 512 || rawWidth >= baseRawWidth * 0.75` 整身防线；`src/ui/sprites.ts` 剥离解包期 `T_*`/luminance mask hack、统一 `<img>` 与 `<canvas>` 盒模型样式；`src/ui/asset-loader.ts` 补 `img.decode()`、`src/ui/stage-renderer.ts` 补 `data-no-motion` 修复瞬时态半透明闪屏；`scripts/build.mjs` IIFE 暴露 `ArkStoryPlayer` 全局命名空间。
  - **极薄本地预览与 `[alpha]` 实时合成代理**：原地替换 `scripts/playground/`（移除 `synthetic.ts`/`real-case.mjs`/`main.ts`/`styles.css` 与 `reference/tagging_tasks/` 依赖），新增 `png-alpha.mjs`（支持 `colorType 0/2/4/6`、拒绝 `colorType=3`）、`server.mjs`（直载 `dist/` + 正式索引映射 + 原名/`$`→`_`/`T_` 大小写不敏感匹配 + `1_stories` 只读列表/读取）、`index.html`/`host.mjs`/`preview.mjs`。
  - **Playwright CLI 与实拍闭环**：以 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 安装 `@playwright/test@1.60.0`（精确对齐本机 `chromium-1223` + `chromium_headless_shell-1223`，保留 `1247` 给 `agent-browser`、未新增/删除任何内核）；新增 `playwright.config.ts`、`scripts/e2e/run-playwright.mjs`、`tests/e2e/stage1-smoke.spec.ts`；截图落 `reference/e2e_snapshots/stage1-{solo,multi,face-patch,agent-browser-multi}.png`（gitignored）。
  - **门禁与验收**：`pnpm check` exit 0（Biome 127 files + tsc + guard ok）；`pnpm test` 36 文件 / 471 用例全绿（含 8 张真实 `data/generated/*.json` 全量回归与 `png-alpha` 单测）；`pnpm build` verify ok；`pnpm e2e` 1 passed；`agent-browser` 交叉实拍通过；已精确提交为 `c5d7653`。
- 2026-11-26（UI 主线阶段②+③ Worker，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，未 commit、未触碰旁路 §2/`reference/tagging_tasks/`/`data/overrides/`/`scripts/python/tagging/`）：
  - **知识持久化与规范定稿**：新增 `docs/research/avg_commands_and_runtime_audit.md`（5,614 份真实剧本 60 条 AVG 指令频次分层 + 客户端二进制 2.7.91 真源坐标/叠放/曲线实测 + `src/` 核验）与 `docs/specs/ui_canvas_and_hud_spec.md`（极简单顶栏、跳过遇 Decision 停靠、深炭黑 + `#ffcf28` 抽屉、在线 `Noto Sans SC` + 本地 `SourceHanSansCN-Medium.otf` 字体方案、非侵入准确边界）；同步更新 `AGENTS.md` 与 `docs/DATA_SCHEMAS.md` §3.4（修正为 `640±200` → `440/640/840` + `m→l→r` + Y-up `-dy`）。
  - **Step 3.2 真源坐标与相机内外分层**：`src/ui/stage-layout.ts` 参数化 `stageCenterX ± slotDelta`（`440/640/840`，400px 间距）与 Unity Y-up `-dy`；`src/ui/sprites.ts` 锁定 `m(1)<l(2)<r(3)<c(4)` 叠放序与 `brightness(0.5)` 聚焦压暗；`src/ui/stage-renderer.ts` / `camera.ts` / `transitions.ts` 拆分 `.ark-sp-camera`（仅包背景/立绘/CG）与相机外层（Blocker/全画布暗角渐变/对白/皮肤）。
  - **Step 3.3 高频核心指令与交互控制器**：`src/core/story/parse-story.ts` 修 `//` 注释与扩展指令表；`src/core/ir/schema.ts` 新增 `stage.image`/`screen.blocker`/`flow.decision`/`flow.predicate`（21 原语）；`src/core/compile/from-dsl.ts` 修时间秒转毫秒、`left/right/middle`、无 `name` `charslot` 不清场、空 `[Character]`/`[Dialog]`/`[Background]`、`Blocker`/`Image`/`Decision`/`Predicate`/`CameraShake`；`src/core/stage/stage-at.ts` 同步状态投影；新增 `src/app/player-controller.ts`（打字机+分页、自动 OFF 零误推进、自动 3 档公式、跳过遇未选 Decision 停靠/终态收尾、上一句与 LOG 快照还原、纯画面隐藏、偏好持久化）。
  - **Step 3.4 正式 AVG 皮肤与本地预览装配**：重写 `src/ui/skin/skin.ts` 与 `src/ui/style.css`（原版 inline SVG 顶栏图标、全画布暗角渐变、居中高对比 Decision 卡、全屏半透明 LOG、紧凑单屏深炭黑 + `#ffcf28` 设置抽屉、`:where(.ark-sp-skin button)` 零特异度重置）；升级 `scripts/playground/{server.mjs, index.html, host.mjs}` 挂载本地 `reference/fonts/SourceHanSansCN-Medium.otf`（gitignored）与真实 `createStoryPlayerController` 本体（`solo`/`dual`/`multi`/`interactive` + 真实剧本）。
  - **门禁与真图验收**：`pnpm check` exit 0（Biome 129 files + tsc + guard ok 274 files）；`pnpm test --run` 37 文件 / 481 用例全绿；`pnpm build` verify ok；`pnpm e2e` 1 passed（7.1s），实拍 7 张真图（`stage3-{solo,dual-400px,multi-posto,decision,log,settings,ended}.png`）均已目视核验通过；已精确提交为 `29fee6d`。
- 2026-11-26（UI 主线阶段④ Batch 4.1 Worker，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，严格隔离旁路）：
  - **IR 与编译器升级**：`src/core/ir/schema.ts` 新增 7 原语（`stage.backgroundTween`/`stage.imageTween`/`actor.action`/`camera.effect`/`audio.bgmVolume`/`audio.stopSfx`/`audio.sfxVolume`，共 28 原语）+ `actor.enter.alphaFrom`；`src/core/compile/from-dsl.ts` 支持 `BackgroundTween`/`ImageTween`/`CharacterAction`（`move/jump/shake/zoom/exit`）/`charslot` 槽内位移/动作/`afrom`、`CameraEffect`、`MusicVolume`/`StopSound`/`SoundVolume`（修复 `action="shake"` 时 `power` 误判为 `scale`）；`src/core/stage/stage-at.ts` 同步折叠变换、滤镜与 BGM 卷态。
  - **动效与真实 WebAudio 引擎**：`src/ui/sprites.ts` 实现 `actor.action`（`OutCubic` 位移/缩放/离场 + 单槽 `jump`/`shake`）；`src/ui/transitions.ts` 新增 `tweenBackground`；`src/ui/camera.ts` 新增 `setEffect`（`Ease.OutQuad` 灰度/反色/干扰，仅作用于 `.ark-sp-camera`）；`src/ui/audio.ts` 升级为真实 WebAudio 引擎（样本级 `intro→loop` 定时无缝衔接、跨曲淡变、同曲防重播、命名 `channel` 无限并发混音、主音量/静音与脚本音量分离乘算、手势 `unlock()`）；`scripts/playground/server.mjs` 接入 `story_variables.json` 展开 `$key` 音频变量；`playwright.config.ts` 新增 `globalTimeout: 120_000`。
  - **门禁与实拍验收**：`pnpm check` exit 0（Biome 131 files + tsc + guard ok 276 files）；`pnpm test --run` 37 文件 / 490 用例全绿；`pnpm build` verify ok；`pnpm e2e`（`stage1-smoke` + `stage4-batch1`）2 passed，实拍 3 张真图（`stage4-1-{motion-tween,camera-effect,audio-active}.png`）目视验收通过；3 份真实章节（`story_blemsh_1_1`、`level_act38side_09_end`、`level_act14side_st03`）零报错回归；已精确提交为 `ba0e143`。
- 2026-11-26（UI 主线阶段④ Batch 4.2 Worker，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，严格隔离旁路）：
  - **IR 与编译器升级**：`src/core/ir/schema.ts` 新增 8 原语（`stage.itemShow`/`stage.itemHide`/`screen.curtain`/`text.multiline`/`text.subtitle`/`text.sticker`/`text.stickerClear`/`ui.popup`，共 36 原语）并扩展 `ui.dialog` 支持 `head`/`style`；`src/core/compile/from-dsl.ts` 支持同行正文消费（`Multiline`/`PopupDialog`/`Dialog(head)`）与 8 指令编译；`src/core/stage/stage-at.ts` 同步折叠幕布、字幕、贴字、道具与弹窗状态。
  - **UI 渲染模块与本地代理**：新增 `src/ui/curtain.ts`（八向/四角 45° 幕布 + 20px 羽化 + `Ease.OutQuad`）、`src/ui/overlay-text.ts`（无 `innerHTML` 安全富文本渲染 `Subtitle`/`Sticker`/`PopupDialog`）、`src/ui/show-item.ts`（PC 2.7.91 32px 相框与 cutin 窗口）；`scripts/playground/server.mjs` 新增 `/api/assets/item/`（递归扫描 `4_visual_assets/items/` + `[alpha]` 合成）与 `/api/assets/avatar/` 代理。
  - **门禁与实拍验收**：`pnpm check` exit 0（Biome 135 files + tsc + guard ok 280 files）；`pnpm test --run` 37 文件 / 499 用例全绿；`pnpm build` verify ok；`pnpm e2e` 3 passed（19.9s），实拍 3 张真图（`stage4-2-{subtitle-curtain,sticker-multiline,showitem-comm}.png`）目视验收通过；4 份真实章节（`level_act39side_01_beg`、`level_act33side_08_end`、`text_Agenir_2_1_1_1`、`training_act1dp_tr01_a`）零报错回归；已精确提交为 `6dcfab4`。
- 2026-11-26（UI 主线阶段④ Batch 4.3 Worker，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，严格隔离旁路）：
  - **IR 与编译器升级**：`src/core/ir/schema.ts` 新增 11 原语（`stage.largeBg`/`stage.largeBgTween`/`stage.imageRotate`/`stage.cgItem`/`stage.cutin`/`stage.interlude`/`camera.focusout`/`text.anim`/`flow.theater`/`flow.label`/`flow.warp`，共 47 原语）；`src/core/compile/from-dsl.ts` 实现全部指令映射（保留无参旧 `[focusOut]` 兼容，实参 `Focusout(type=...)` 走真景深模糊）并静默跳过非 AVG 战斗/肉鸽宿主指令与官方笔误标签。
  - **长尾演出模块**：新增 `src/ui/stage-extras.ts` 集中实现多图拼合滚动 `LargeBg`、多槽 `CgItem`、多 `widgetId` `CharacterCutin` 窄条切入、多通道 `Interlude` 画中画、相机外 `AnimText` 铭文与 `Focusout` 分层高斯模糊；`src/app/player-controller.ts` 接入 `Theater` 剧场隐藏顶栏与 `Label`/`Warp` 跳转。
  - **门禁与实拍验收**：`pnpm check` exit 0（Biome 137 files + tsc + guard ok 282 files）；`pnpm test --run` 37 文件 / 511 用例全绿；`pnpm build` verify ok；`pnpm e2e` 4 passed（25.8s），实拍 3 张真图（`stage4-3-{focusout-cutin,interlude-cgitem,regression-main17}.png`）目视验收通过；6 份高复杂度真实章节（`level_main_17-17_end`、`level_act38side_09_end`、`level_act29side_st03`、`level_act53side_st03`、`level_act33side_08_end`、`story_blemsh_1_1`）端到端零报错回归通过；已精确提交为 `530edc0`。
- 2026-11-26（UI 主线阶段④ Batch 4.4 Worker，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，严格隔离旁路）：
  - **全语料特效摸底与归档**：扫描 5,614 份 `1_stories` 脚本（`bgeffect` 1,737 次 / 159 具名；`effect` 1,092 次 / 89 具名）并排查 PRTS Widget 与 `4_visual_assets/effects/`，脱敏归档至 `docs/research/avg_effects_catalog.md`。
  - **IR 与零依赖 Canvas 2D 粒子引擎**：`src/core/ir/schema.ts` 新增 `stage.bgEffect`/`stage.effect`（全系统达 49 原语）；`src/core/compile/from-dsl.ts` 与 `src/core/stage/stage-at.ts` 完整支持具名启用、坐标/旋转/层号提取、空参清除与快照恢复；新增 `src/ui/effects.ts` 实现 14 类程序化原型（`rain`/`snow`/`embers`/`smoke`/`dust`/`glitch`/`eyelid`/`speedline`/`light`/`mask`/`spark`/`slash`/`magic`/`emoji`）、双画布严格分层（`.ark-sp-fx-bg` `z=8` 与 `.ark-sp-fx-fg` `z=26`，均位于 `.ark-sp-camera` 内不遮挡 HUD/对白）、确定性截屏帧与冷门专属 Prefab `[info]` 优雅降级；无任何画布像素读回 API。
  - **门禁与实拍验收**：`pnpm check` exit 0（Biome 140 files + tsc + guard ok 286 files）；`pnpm test --run` 38 文件 / 516 用例全绿（含新增 `tests/ui/effects.test.ts`）；`pnpm build` verify ok；`pnpm e2e` 全套 5 passed（29.0s），实拍 3 张真图（`stage4-4-effects-{weather,combat,glitch}.png`）均目视确认粒子清晰、图层未遮挡 UI；3 份高频特效真实章节（`level_main_14-10_beg`、`level_act44side_07_end`、`level_act41side_08_beg`）零报错回归；已精确提交为 `1ea8ed7`。
- 2026-11-26（UI 主线 17 章实测缺陷修复 + 全语料意图回归审计 + 全景演示双检台，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`，严格隔离旁路）：
  - **7 项实测缺陷与 4 类隐藏意图漏洞全面修复**：
    - 宏替换：`src/core/text/macros.ts`（`{@nickname}`/`{@Nickname}`/`{@nbs}` + `{{user}}`/`{{char}}`/自定义宏表）贯通全文本表面；
    - 统一富文本与安全打字机：`src/core/text/rich-text.ts` + `src/ui/rich-text-dom.ts`（零 `innerHTML`，支持 `<color>`/`<b>`/`<i>`/`<size>` 与未闭合容错），主对白/LOG/Decision/Subtitle/Sticker/Popup/AnimText 全面接入，分页按纯可见长度计算、打字机绝不暴露 XML 标签；
    - `Sticker` 真源语义：`parse-story.ts` 反转义 `\n`/`\t`/`\"`、`overlay-text.ts` 与 `stage-at.ts` 对齐 `StickerView.ts` 实现同 `id` + `multi !== false` 坐标继承、多行追加与仅对新增片段逐字打字；
    - `verticalbg`/`largebg`/`gridbg` 客户端拼图几何：`schema.ts`/`from-dsl.ts`/`stage-extras.ts` 完整实现 PC 2.7.71 `LargeBackgroundPanel` 三套拼图、pivot 与 `POSITION_INIT_FUNCTION`（实测 `66_i18_4..1` 与 `38_g17_2..1` 100% 满幅零黑屏）及 `largebgtween` 缩放；
    - `Blocker` 零 1px 漏边与防丢帧：`.ark-sp-overlay`/`.ark-sp-blocker` 外扩 `inset: -2px` + `.ark-sp-camera`/`.ark-sp-cg` `overflow: hidden` + `setBlocker` 强制 reflow 修复 32,353 次 `fadetime=0` 后继渐黑动画丢失；
    - 纯过场蒙太奇中断与全状态快照：`transitions.ts`/`stage-renderer.ts` 新增 `cancelPendingWaits()`，`stage-at.ts`/`applySnapshot()` 补齐 `largeBg`/`imageRotate`/`focusout`/`cgItem`/`cutin`/`interlude`/`animText` 14 层零残留还原；
    - PRTS Wiki 线上回退与按需缓存：发版侧新增 `src/adapters/catalog-asset-resolver.ts` + `AudioController` 跨域自动降级 `<audio>`；本地预览 `scripts/playground/server.mjs` 按需拉取并缓存到 gitignored `reference/online_cache/`（实测成功缓存 `$m_sys_act1mainss_intro`/`_loop` 等 12 首 BGM，同源返回零 CORS）；
    - 本地预览升级与全景演示双检台：`scripts/playground/showcase-presets.mjs` 提供 10 大类全演出效果演示集 + 顶栏一键巡检与预期提示；`/api/stories/list` 自动过滤短桩并按主线置顶分组；`stripPrtsWikitextWrapper` 自动剥离 PRTS Wiki `{{剧情模拟器|...|文本数据=...}}` 模板外壳。
  - **知识持久化**：5,614 份全语料意图审计结论脱敏写入 `docs/research/avg_commands_and_runtime_audit.md` §5。
  - **门禁与双检实拍**：`pnpm check` exit 0（Biome 148 files + tsc + guard ok 295 files）；`pnpm test --run` 40 文件 / 528 用例全绿（含新增 `macros-and-richtext.test.ts`、`sticker-and-largebg.test.ts`）；`pnpm build` verify ok；`pnpm e2e` 全套 8/8 passed（含 `showcase-and-17-01.spec.ts`），10 张实拍真图（`showcase-17-01-{sticker,verticalbg}.png`、`showcase-01..08-*.png`）均已目视检查通过。
- 2026-11-27（双线里程碑汇总 & 阶段⑤ MVP 全闭环收口，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`）：
  - **WSL2 旁路进度汇总（据 `reference/tagging_tasks/reports/pipeline_progress.json`）**：四 Tab 本地审查台（`c9b3dfa`/`29c8cf3`）；Step A 完成 362 包多形态与 130 视觉去重 / 195 组 4D `groupState`（`f75008e`/`e27af65`）；Step B 完成 506 条核名（484 视觉初稿 + 22 人工 `verified`，`962f1b0`/`0fb4a9c`）；MVP4 生成 `face_emotions.json` v3 首批 153 包 / 195 组 / 2,100 条差分（`047613c`）；Step C 完成全量 1,081 / 1,081 非纯色背景中文语义 100% 覆盖（`d0fee04`）。
  - **Windows 主线阶段⑤ MVP 全闭环（`2a0f2d8` → `ebd18ed`）**：
    - `2a0f2d8` Spec v2 & Batch 1：酒馆可观测性、`Ark播放器` + 最新 AI 楼高隔离底栏（与 `ST_Ark_StatusBar` 零冲突）、三 Tab 诊断、IndexedDB v2 与双模式 LOG + 防误触纵栏；
    - `31c3724` + `c613c60` UI 精修 & Batch 2 Harness v2：非破坏区块预标、长文确定性裁切、效果器手册与记事板、`vfs_ls/read/grep`、只读合流旁路新资产与 `pnpm prompt:dump`；
    - `4ff72f4` + `cb53a24` + `c2c42b1` Agentic 上下文 & Batch 3 实测修复：默认 `full` 模式（15 轮 / 400K）、`search_prts_wiki` 在线查证缓存、密钥 `obf:v1:` 混淆、脱敏 `scripts/st-live/`（`st:live:dump` / `st:live:verify`）、成对引号剥离、分级 Agent 轨迹、硬切场清退、在场发言人防变黑纠偏与终态三区交互闭环；
    - `11a35ff` + `b823035` + `ebd18ed` 收尾交付：全仓默认提示词收口至唯一真源 `src/core/director/default-prompts.json`（消除 6 处历史矛盾）、1:1 复刻原版左下角地点跳转动效（`LocationBanner` / `ui.location` + 8 帧并排对比）、移动端纯黑 `#000000` + 自动 90° 横屏全屏（`播放设置` 可关）、PC 端默认页面全屏 + 顶栏纯 SVG 全屏图标、SillyTavern 全局 CSS 作用域隔离与导演三人同屏 ±100px 自动外扩（`340/640/940`）。
  - **双 Agent 通信机制与核心文档对齐**：初始化 gitignored 通信区 `reference/agent_bridge/{README,mainline_status,sidecar_status}.md`，在 `AGENTS.md` 正式登记 `reference/agent_bridge/` 互通规则与 `docs/TASK_BOARD.md` 单写者制，并同步刷新 `README.md`、`docs/DATA_SCHEMAS.md` 与 `docs/specs/st_runtime_usability_and_harness_spec.md`。
  - **门禁**：主线 Biome 0 报错、`pnpm typecheck` 通过、`pnpm guard`（355 files ok）、`pnpm test --run` 44 文件 / 561 单测全绿、`pnpm build` verify ok、`pnpm e2e` 15/15 通过、零扣费真实 SillyTavern 三视口复测通过。
- 2026-11-27（内测反馈微调与看板补充，会话 `e18ce6e6-4bca-4eb6-bd67-b3193541d426`）：
  - `3e4ab42`：将 1,337 条 PRTS 可播非语义化 SFX 草稿纳入双模式导演目录（`full` 全量分组内联、`tiered` Top 120 + `/catalog/sfx.tsv` 渐进披露）、编译器白名单与在线解析。
  - `b571655`：`default-prompts.json` 温和鼓励主角台词在 `speaker` 填入 `{{user}}` 宏，并修齐 `mount.ts` `resolveMacros()` 的 `user`/`char` 键名。
  - `211748c`：默认索引模式切为 `tiered`（15 轮），设置抽屉与 Playground 新增计费/反代说明小字并实现 `full(1轮) ↔ tiered(15轮)` 自动联动；补充跨段后置归属防错位提醒与 `full` 少轮次弱约束；`build.mjs` 补齐 `data/overrides/character_entities.json` 只读合流（三份 `character_*.json` overrides 全量贯通）。
  - 本次文档补充：登记「跨名/幼名/称号/`?`尾缀多形态立绘 4 层脚本化归并方案」至 §5 下阶段优先队列与 `reference/agent_bridge/mainline_status.md`，供后续旁路 Agent 接续执行。
