# TASK_BOARD — 总任务与记事板

> 唯一在线看板。开会话、认领任务、交接前先读本文件；里程碑细节见 `docs/architecture/ARCHITECTURE_BLUEPRINT.md`，数据表口径见 `docs/DATA_SCHEMAS.md`。
> 记录规则：只写**当前仓库可复验**的事实（提交哈希、文件、计数）；估算必须标注「估算」；状态变化追加到 §6，不覆盖历史。
> 数据打标旁路与 UI/演出主线**并行但写入隔离**，边界见 `docs/BLUEPRINT.md` §4 与 `AGENTS.md`。

## 0. 当前阶段

Phase 3 进行中：M0–M4 已交付，**M5a-1（AVG 皮肤 + 酒馆挂载）为当前 UI 主线断点**；数据线三批已全部重聚合通过、待人工抽检：B1 `b1_verify_3packs`（3 包 / 29 条，mean 0.8886）、B2 `b2_top30`（30 包 / 398 条，mean 0.8752）、B3 `b3_s1`（60 包 / 832 条，mean 0.8718）；三批页校验 0 FAIL、imageIssues 0、failed_packs 0、needs_review 0、`coreEmotion==null` 0。schema v5（per-sprite 证据下限 + `imageIssues` 豁免）、`character_catalog` schema 8（20 包名称补丁：6 具名 + 13 通用 + 1 非立绘 `avg_6d5_1`）与 76 包 legacy 重建 + 5 包证据下限定向重标均已落盘；`b3_s2` 未启动。

## 1. 双轨总览

| 轨道 | 当前状态 | 下一步 | 写入边界 |
| --- | --- | --- | --- |
| 数据打标旁路 | B1/B2/B3 三批均已重聚合全绿待人工抽检：B1 10 页 / 3 组 / 29 条（mean 0.8886）、B2 107 页 / 38 组 / 398 差分（mean 0.8752）、B3 s1 253 页 / 76 组 / 832 差分（mean 0.8718）；三批 0 FAIL / imageIssues 0 / failed_packs 0 / needs_review 0；11 格规范小样本已复验 | 人工抽检 B1/B2/B3 `merged/` → 冻结表情表；`b3_s2` 待用户指令 | 只写 `reference/tagging_tasks/`、`data/overrides/`、`data/checks/` |
| UI / 剧情演出主线 | M5a-1 为 WIP checkpoint，HUD/布局缺陷未修 | 先修 UI 破损 → 接入表情/背景索引 → M5 酒馆装配 | 只读 `data/`；不改打标脚本 |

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
- [x] 历史批次归档：`reference/tagging_work/` → `reference/_deprecated_tagging_work_202611/`（只追溯，不再写入）。

### 2.2 进行中

- [ ] B1 10 页人工抽检（BASE 锚点、全差分分页、refband 不跨组、裁切包含眉眼鼻嘴下巴；已完成打标/合并）。
- [ ] B2 30 包人工抽检（已完成打标/合并：107 页 / 398 条，mean 0.8752，needs_review 0；重点 8 个继承组与 6 个 4D pose 包）。
- [ ] B3 s1 人工抽检（已完成打标/合并：253/253 页 PASS，832 条 mean 0.8718，needs_review 0；重点 12 个继承组、12 个 4D pose 包与 5 个重标包）。
- [x] **B3 5 包定向重标（原阻塞项，已解除）**：`avg_1035_wisdel_1` / `avg_1040_blaze2_1` / `avg_4114_harold_1` / `avg_4235_thumpy_1` / `avg_npc_296_1` 已重生成带「证据下限」的 prompt 并重标 48 页，`avg_npc_296_1 p1` 补证据；`aggregate_face_batch.py --batch-name b3_s1` 重跑 253/253 PASS。
- [x] B3 s1 F1 修复后 4 包定向重标（`avg_108_silent_1` / `avg_4072_ironmn_1` / `avg_4114_harold_1` / `avg_npc_296_1`；旧 results 与 merged 已移入 `_discarded/`，页面/差分/refband/prompt 已定向重建并重标，批次 current 832 差分 / 253 页，imageIssues 0）。
- [ ] `portrait_face` 结果聚合的 schema 冻结复核（`docs/DATA_SCHEMAS.md` §13）。

### 2.3 阻塞 / 风险

- **表情数据待抽检**：B1 10 页、B2 30 包（107 页 / 398 差分）、B3 s1（253 页 / 832 差分）均已重聚合且 0 FAIL；抽检通过前不冻结 `face_emotions.json`；三批 mean 0.8886 / 0.8752 / 0.8718，needs_review 均为 0。
- **needs_review 阈值已被新证据规则架空（已知观测，不重跑 B1–B3）**：schema v5 §13.7 强制有有效 refband 必含 `ref`，且多信号置信度收敛在 0.85–0.95，旧的 `needs_review`（<0.78 或单信号）阈值实际已无条目，不能据此认为三批没有弱证据。下会话可在不重跑 B1–B3 的前提下，把「无剧本命中、无官方 alias 的 `visual+ref`」单独列为弱证据抽检（B1 1 条 / B2 3 条 / B3 s1 51 条）。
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
- [x] **阶段④ Batch 4.4（`bgeffect`/`effect` 粒子摸底与轻量 Canvas 2D 程序化特效引擎）**：全语料 2,829 次调用摸底归档至 `docs/research/avg_effects_catalog.md`；零依赖 Canvas 2D 双画布程序化引擎（`src/ui/effects.ts`，`.ark-sp-fx-bg` 背景之上/立绘之下 + `.ark-sp-fx-fg` 立绘之上/UI 之下）覆盖雨/雪/暴风雪/余烬/烟雾/风沙/光束/眼睑/干扰/速度线/大气遮罩/火花打击/刀光斩击/雷电魔法/表情符号 14 类原型（高频覆盖 80%+），冷门专属 Prefab 优雅记 `[info]` 诊断。

### 3.2 进行中

- [ ] **阶段⑤ / M5 酒馆装配与 M6 目标卡生态适配**：基于当前独立可运行的正式播放器本体与全量 49 原语演出运行时，推进酒馆消息旁路接入、世界书受控管理与目标卡开箱适配。

### 3.3 阻塞 / 风险

- **表情数据未冻结**：`face_emotions.json` pending，渲染侧已在 `catalogs.ts` 预留 v3 可选契约与优雅降级。
- **背景语义缺口**：69 条背景 missing、100 条仅在线；地点词映射留到 M6。

### 3.4 下一步勾选清单

- [x] 阶段①：对齐 §12 数据契约 + 13 情绪 + 极薄本地预览服务（直载 `dist/` + `[alpha]` 实时合成）+ Playwright CLI 真机实拍（`c5d7653`）。
- [x] 阶段②：盘点真实剧本全指令清单，逐条核验现有后端可用度（`docs/research/avg_commands_and_runtime_audit.md`）。
- [x] 阶段③：Ranana 极简画布 + 0.3.9 核心交互 + 真源坐标/分层 + M5a-1 全量修复与真图验收（待人工 `pnpm preview` 终审）。
- [x] 阶段④：全部 4 批次（4.1 动效+WebAudio / 4.2 叙事排版+过场 / 4.3 长尾特效+6 章回归 / 4.4 Canvas 2D 程序化粒子引擎）全部交付并过全量门禁与真图实拍验收。
- [ ] 下一步：推进 M5 酒馆装配 / M6 目标卡适配 / M7 在线按需（含上线前统一 UI 审美微调）。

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
- **下会话起步二选一（不并行）**：① 继续 `b3_s2` 60 包（复用 `build_face_batch.py --batch-name b3_s2`，先 coverage/selfcheck 再开跑）；② 冻结 bg Schema，启动 MVP 背景小批（只写 `reference/tagging_tasks/background/`、`data/overrides/` 草稿与 `data/checks/`）。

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
  - **门禁与实拍验收**：`pnpm check` exit 0（Biome 140 files + tsc + guard ok 286 files）；`pnpm test --run` 38 文件 / 516 用例全绿（含新增 `tests/ui/effects.test.ts`）；`pnpm build` verify ok；`pnpm e2e` 全套 5 passed（29.0s），实拍 3 张真图（`stage4-4-effects-{weather,combat,glitch}.png`）均目视确认粒子清晰、图层未遮挡 UI；3 份高频特效真实章节（`level_main_14-10_beg`、`level_act44side_07_end`、`level_act41side_08_beg`）零报错回归。
