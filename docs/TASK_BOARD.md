# 总任务看板（TASK_BOARD）

> 更新时间：2026-12-08 · 单写者：Windows 主线（WSL2 旁路状态详见本地 `reference/agent_bridge/sidecar_status.md`，历史发布里程碑已收拢至 `docs/CHANGELOGS.md`）。

## 1. 当前双线基线总览

| 轨道 / 资产域 | 最新真源指标 | 状态 |
| --- | --- | --- |
| **主线代码与单测** | `pnpm check` 0 错 0 警、`57` 文件 / `672` 单测全绿、`pnpm build` verify ok（`index.js=850KB`、`th-json=3238KB`、`version.json=ok`） | 就绪 |
| **CI / 发布 / 原地自更新** | `.github/workflows/ci.yml` + `release.yml`（orphan `release` 分支 + GitHub Release）、`scripts/release-bump.mjs`、`src/adapters/self-updater.ts`（双端一键原地更新 + SHA-256 校验） | 就绪（当前版本保持 `0.1.0`） |
| **角色目录 (`character_catalog.json`)** | `1,866` 立绘包 / `1,472` 实体、`38` 异格组、`nameSources.none=0`、`ambiguous=0` | 完成 |
| **微表情差分 (`face_emotions.json`)** | `1,096` 包 / `1,311` 组 / `12,244` 条（本地非 CG + 58 线上新包 100% 覆盖；同包多组 4D 194/194 包 468/468 组 100%；`bodyNote` 扶正为主体态字段；同包多组严格隔离并自动派生真实标签 `@gN`） | 完成 |
| **通用 NPC (`generic_npc_semantics.json`)** | `529/529` 与 `character_catalog` 100% 对平，全量含 PRTS 真源 36+4 泰拉种族 `race`，`search_generic_npcs` 已实装显性异族硬过滤与多差分表情透出 | 完成 |
| **场景背景 (`background_semantics.json`)** | `1,081 / 1,081`（100%） | 完成 |
| **BGM 语义 (`bgm_semantics.json`)** | `295 / 295`（100%） | 完成 |
| **SFX 语义 (`sfx_semantics.json`)** | `1,586 / 1,586`（在线可播 1,337 条 100% 唯一） | 完成 |
| **世界书立绘映射 (`worldbook_portrait_map.json`)** | `813` 条（含 `uidReuseGuards` 465/839 + 人工覆写合流） | 完成 |
| **CG 语义域** | 目录已提取，语义标注与演出接入待单独立项设计 | 暂停待定 |

## 2. 活跃待办与下一步

- [ ] **首批公开发布准备**：用户确认本地改动 → 推送 `master` → 按需验证 `ci.yml` 与首次 `release.yml`（打 `v0.1.0` tag 或手动 `workflow_dispatch` 生成 `release` 分支与首个 GitHub Release）。
- [ ] **实机外测跟踪**：观察全量 529 通用 NPC 种族防穿帮检索、双端一键原地更新与移动端防息屏/退全屏恢复在真实手机与桌面酒馆上的表现。
- [ ] **中长期增强项（按优先级排期）**：
  - [ ] 剧场内快捷消息输入与多选项 UI 精简优化，排查酒馆原生发送链路对第三方数据库插件触发节点的兼容性；
  - [ ] 评估 `full` 模式提示词与静态索引信息密度（针对大上下文强模型）及清理 `tiered` 历史残留；
  - [ ] CG 语义域（立项前先与用户对齐设计方案与配额预算）。

## 3. 近期关键变更记录

| 日期 | 轨道 | 摘要与证据 |
| --- | --- | --- |
| 2026-12-08 | 主线 | 落地 CI/Release 流水线（`ci.yml` / `release.yml`）、`release-bump.mjs`、`dist/version.json`、双端多源检查更新与一键原地安装刷新（`src/adapters/self-updater.ts`）；完成 `docs/architecture/ARCHITECTURE.md`、`docs/CHANGELOGS.md`、`README.md`、`AGENTS.md` 全量刷新与旧蓝图归档；合流旁路 `9f89a3b`，`pnpm check` / `672` 单测 / `pnpm build` 全绿 |
| 2026-12-08 | 旁路 | `9f89a3b`：全量 529 个通用 NPC 完成 PRTS 36+4 泰拉种族视觉+剧情交叉重审，人工移出 4 名漏网具名角色（斑弥罗、老船夫、惊蛰、苇草），与 `character_catalog` 精确对平 |
| 2026-12-08 | 主线 | `bf86e96`：依据 PRTS Wiki《泰拉大典》真源冻结 36+4 泰拉种族词表（`docs/DATA_SCHEMAS.md` §16），实装 `search_generic_npcs` 种族硬过滤防穿帮与提示词软硬指引 |
| 2026-12-07 | 旁路 | `f29765e`..`b4b9e13`：完成 T1–T6 全量非 CG 视觉与剧情打标清零（含 58 个线上独占新版本立绘、`face_emotions` 达 1,096 包 / 12,244 条） |
| 2026-12-06 | 主线 | `fad2f51`：扶正自由文本 `bodyNote` 为唯一主体态字段、修复 `build.mjs` 通用 NPC 晋升覆写拦截 Bug、打通多差分通用 NPC 表情全链路透出 |
| 2026-12-04 | 主线 | `c3722e0` + `57cf6d1`：同包多组严格隔离基准组与真实标签 `@gN` 自动派生；移动端双保险防息屏（Screen Wake Lock + 无音频轨保活）与退全屏无缝恢复及 `visualViewport` 排版校准 |
