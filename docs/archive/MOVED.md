# docs 目录调整清单（MOVED）

> 调整日期：2026-11-24。原则：根目录只保留**开工必读**与**被代码引用**的文档，其余按域收拢；历史文档不删除，进 `archive/` 可追溯。
> 本次只移动/改名 Markdown，不改任何数据或代码；`docs/reviews/` 与 `docs/archive/tagging_exploration/` 不归本清单。

## 1. 移动 / 改名

| 旧路径 | 新路径 | 说明 |
| --- | --- | --- |
| `docs/ARCHITECTURE_BLUEPRINT.md` | `docs/architecture/ARCHITECTURE_BLUEPRINT.md` | 完整实施蓝图（ADR/里程碑），文件名保留 |
| `docs/RESEARCH_PRTS_AND_AVG.md` | `docs/research/prts_and_avg.md` | 调研归入 `research/`，小写命名 |
| `docs/RESEARCH_TARGET_CARD.md` | `docs/research/target_card.md` | 同上 |
| `docs/RESEARCH_ECOSYSTEM_ADAPTERS.md` | `docs/research/ecosystem_adapters.md` | 同上 |
| `docs/TEMPLATE_ANALYSIS.md` | `docs/research/template_analysis.md` | 上游模板调研，归入 `research/` |
| `docs/MIGRATION_PLAN_039.md` | `docs/archive/migration_plan_039.md` | 0.3.9 迁移计划已完成，转历史归档 |

## 2. 新建

| 路径 | 用途 |
| --- | --- |
| `docs/TASK_BOARD.md` | 总任务看板：双轨进度、阻塞、下一步、变更记录 |
| `docs/BLUEPRINT.md` | 一页系统蓝图：数据流、模块边界、MVP、双线写入隔离 |
| `docs/specs/ASSET_TAGGING_ROADMAP.md` | 打标批次路线：B1–B4、背景优先、其它域切入、schema 冻结 |
| `docs/archive/MOVED.md` | 本清单 |

## 3. 原地保留（含理由）

| 路径 | 理由 |
| --- | --- |
| `docs/DATA_SCHEMAS.md` | 数据表唯一真源；被 `scripts/python/tagging/{script_context,validate_face_results}.py` 按路径引用，本 Worker 不改代码 |
| `docs/ASSET_PIPELINE_SPEC.md` | 被 `AGENTS.md`、`scripts/python/README.md`、`scripts/python/arkpipe/normalize.py` 按路径引用；保留在根避免断链 |
| `docs/tavern-helper-api/` | 自写 API 导读合集，已是独立子目录 |
| `docs/specs/portrait_face_tagging_spec.md` | 打标施工规范；由并发的 Refband Worker 维护，**本 Worker 未改动** |
| `docs/reviews/` | 内部审计记录，`.gitignore` 已忽略（`/docs/reviews/`）；移入 `archive/` 会使历史审计意外入库，故原地保留 |
| `docs/archive/tagging_exploration/` | 由归档 Worker 维护，不在本清单范围 |

## 4. 引用更新

- `docs/architecture/ARCHITECTURE_BLUEPRINT.md:3`：依据清单改为 `docs/research/prts_and_avg.md`、`docs/archive/migration_plan_039.md`、`docs/research/target_card.md`。
- `docs/DATA_SCHEMAS.md:885`：`docs/ARCHITECTURE_BLUEPRINT.md` → `docs/architecture/ARCHITECTURE_BLUEPRINT.md`。
- 未改代码内引用（`scripts/**` 只引用 `DATA_SCHEMAS` / `ASSET_PIPELINE_SPEC`，两者原地保留，路径仍有效）。

## 5. 历史文档的旧路径

- `docs/reviews/REV-*.md` 是**当时审计的冻结快照**，其中的旧路径（如 `docs/ARCHITECTURE_BLUEPRINT.md`）故意不改写，以免篡改审计证据；它们已被 `.gitignore` 排除，不影响当前导航。
- `docs/archive/migration_plan_039.md:252` 引用的 `docs/DECISIONS.md` 历史上从未创建（既有缺陷，非本次移动造成），归档文档不回改。
- 全仓 grep 旧路径时，除 MOVED 映射表、历史审计与上述既有缺陷外应无命中；如发现活动文档仍指旧路径，视为待修缺陷。

## 6. 2026-12-08 架构文档收敛与归档

| 旧路径 | 新路径 | 说明 |
| --- | --- | --- |
| `docs/BLUEPRINT.md` | `docs/archive/BLUEPRINT_legacy.md` | 早期 M4/M5a-1 一页蓝图已过时，由 `docs/architecture/ARCHITECTURE.md` 取代 |
| `docs/architecture/ARCHITECTURE_BLUEPRINT.md` | `docs/archive/ARCHITECTURE_BLUEPRINT_legacy.md` | 早期 M4 实施蓝图已过时，核心 ADR 精要已收拢进 `docs/architecture/ARCHITECTURE.md` |

- 同步新建 `docs/architecture/ARCHITECTURE.md`（现行精炼架构说明）与 `docs/CHANGELOGS.md`（面向用户的版本变更日志，供 `scripts/build.mjs` 与 GitHub Release 自动抽取）。
