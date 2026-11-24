# 旧打标探索归档（tagging_work → tagging_tasks）

> **状态：仅历史留痕，不再作为活动路径。**
>
> 本目录只保存旧 `reference/tagging_work/`（2026-11 迁移前）中**可公开、无官方正文/无素材**的
> 文本型探索结论与决策记录。活动打标任务包已统一迁到 `reference/tagging_tasks/`
> （见 `docs/specs/portrait_face_tagging_spec.md` §2）；旧目录整体重命名为
> `reference/_deprecated_tagging_work_202611/`，仅供追溯，禁止新任务写入。
>
> 迁移日期：2026-11-25。迁移原则：只复制文本结论，不复制图片、任务包大目录、官方台词摘录。

## 1. 归档清单

| 归档路径 | 来源（迁移前） | 来源最后修改 | 内容与保留理由 |
| --- | --- | --- | --- |
| `_discarded_face_b1/README.md` | `reference/tagging_work/_discarded_face_b1/README.md` | 2026-11-24 18:53 | 旧 schema 表情结果被判定不兼容、移出 `face/results` 等待重标的决策记录 |
| `entities/char_002_amiya_states.json` | `reference/tagging_work/entities/char_002_amiya_states.json` | 2026-11-24 16:59 | 阿米娅跨包状态聚合样本：6 个 packId 的 `packRole` / `stateLabel` / `visualDiff`，是「entityId 与 packId 解耦」的实例证据 |
| `index/source-version.json` | `reference/tagging_work/index/source-version.json` | 2026-11-23 21:21 | 旧三层索引的源版本快照（本地 baseline resVersion、assetsDigest、四类计数），用于解释历史索引口径 |
| `stats/bg_location_query.json` | `reference/tagging_work/stats/bg_location_query.json` | 2026-11-24 01:38 | 「地点词 → 背景 id」共现查询结论（切城 / 切尔诺伯格 top5），是背景选取探索的直接证据 |
| `night/plan.json` | `reference/tagging_work/night/plan.json` | 2026-11-25 00:34 | 夜间 B1 试跑总计划：30 包选取口径（frequency desc、multi-group 优先、排除已标 2 包）、每组裁切框、签名与结果路径；只有元数据与路径，无台词正文 |

## 2. 未归档内容及原因

以下内容仍保留在 `reference/_deprecated_tagging_work_202611/`，**有意不复制**到可入库的
`docs/`：

| 未归档内容 | 原因 |
| --- | --- |
| `prompts/**`（39 个 `.md`，含 `sample_*.md` 与 `*.prompt.md`） | 含官方台词摘录，属隔离区内容；按仓库红线不得进入 `docs/`/`data/` 等可入库路径 |
| `face/**`、`night/face|prompts|results|refband|compare/**` | 打标任务包与结果大目录，可重建且可能含剧本文本 |
| `batches/**`、`background/**`、`backgrounds/**`、`bgm/**`、`cg/**`、`results/**`、`validated/**` | 旧批次清单、拼图与 AI 初标结果，属任务包/结果，不是探索结论 |
| `stats/story_stats.json`（约 7.6 MB） | 全库统计大表，脚本可复现，归档价值低于体积成本 |
| `index/provenance.json`（约 368 KB） | 机器可读的字段级 provenance，脚本可复现；口径说明已由 `docs/DATA_SCHEMAS.md` 承担 |
| `asset_paths.json`（约 1.5 MB） | 本机素材缓存，仅用于 playground 加速，无决策信息 |
| 全部 `.png`（172 个） | 官方素材/拼图，禁止入库 |

## 3. 关键历史结论（索引，不替代正式规范）

- **分页即分包**：最小任务单元从 `pack|group` 升级为 `pack|group|page`；每页 1 BASE + ≤3 差分，
  每页独立 manifest/prompt/result/validator，整组全页 PASS 后才允许聚合。正式表述见
  `docs/specs/portrait_face_tagging_spec.md` §1.1 / §3.5。
- **参考带只取同包 group 0**：refband 的 sprite 必须以 `$1` 结尾或等于包基体，严禁 `$2+`、
  跨 pack、跨角色；失败重抽。见 `docs/specs/portrait_face_tagging_spec.md` §4.2。
- **裁切兜底**：`diffUnion` 边长 <160px 时以五官中心向外扩到 ≥160px 并 clamp 原图；
  同组同裁切。见 `docs/specs/portrait_face_tagging_spec.md` §4.1。
- **跨包状态标注**：同一 `entityId` 下 ≥2 个 packId 时记录 `packRole`（8 类）/`stateLabel`/
  `visualDiff`，但表情单行高清图仍严格 1 pack + 1 group。实例见
  `entities/char_002_amiya_states.json`。
- **旧 schema 淘汰**：按 13 情绪 + `faceOccluded` + 四维状态重标，旧 `cells`/`poseState` 结果
  移入 `_discarded_face_b1/`。见本目录 `_discarded_face_b1/README.md`。

## 4. 与活动路径的边界

- **活动任务包**：`reference/tagging_tasks/<资产域>/<批次>/`（当前 `portrait_face/b1_verify_3packs`）。
- **历史数据**：`reference/_deprecated_tagging_work_202611/`（只读，禁止写入）。
- **历史 checks**：`data/checks/*.json` 中指向旧目录的路径已改写为
  `reference/_deprecated_tagging_work_202611/...` 并标注为历史留痕。
- 本目录内容不得被任何脚本当作输入；如需复现历史结论，请直接读取 deprecated 目录。
