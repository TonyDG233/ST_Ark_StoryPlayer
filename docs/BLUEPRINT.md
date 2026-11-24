# BLUEPRINT — 系统实现蓝图（总览）

> 本文件是**开工第一读物**：用一页讲清「资产目录 → 语义打标 → 导演/编排 → AVG 播放器」的分层、模块边界、MVP 与双线隔离。
> 展开细节不在此重复：里程碑与 ADR 见 `docs/architecture/ARCHITECTURE_BLUEPRINT.md`，数据表字段见 `docs/DATA_SCHEMAS.md`，打标批次见 `docs/specs/ASSET_TAGGING_ROADMAP.md`。
> 当前进度与待办以 `docs/TASK_BOARD.md` 为准。

## 1. 一句话系统

一个对酒馆**100% 只读**的 AVG 演出引擎：把「官方资产目录 + 离线语义打标表」编译成版本化演出 IR，由导演层决定立绘/背景/文本/音频的时机，再由原生 DOM/CSS 渲染内核演出；旁路标注只消费消息文本，不改写任何宿主状态。

## 2. 五层数据流

```
参考资产目录（reference/game_assets，只读、不入库）
        │  离线 Python 管线（scripts/python）
        ▼
data/generated/*.json  ← 唯一机器真源（无正文，schemaVersion + sourceVersion）
        │  人工/ VLM 打标旁路
        ▼
data/overrides/*.json + reference/tagging_tasks/**（补丁与任务包，旁路可重建）
        │  只读消费
        ▼
src/core（纯逻辑：解析 / IR / 编译 / 舞台 / 连续性 / 分页）
        ▼
src/app（组合根：会话装配 / 状态机 / 生命周期）
        ▼
src/ui（原生 DOM/CSS 渲染：舞台 / 立绘 / 背景 / 对白 / 转场 / 音频）
        ▼
SillyTavern 聊天消息（只读旁路标注 → IR → 演出）
```

旁路标注形态：消息正文里的确定性切片 + 旁路 JSONL（`{"v":1,"slice":N,"op":...,"payload":...}`），非法行只丢弃该行，不阻塞剧情推进。

## 3. 模块边界

| 层 | 目录 | 职责 | 禁止 |
| --- | --- | --- | --- |
| 纯逻辑 | `src/core/` | 卡解码、`parse-story`、IR + zod、`compile/*`、`stage/*`、`continuity`、`paginate`、`pack` | DOM / SillyTavern / Node API |
| 只读适配 | `src/adapters/` | 宿主消息/世界书/事件/设置、资源解析（缓存→在线→占位）、PNG 卡读取 | 写回宿主状态 |
| 组合根 | `src/app/` | 会话装配、播放器状态机、生命周期、`mount.ts` | 可测纯逻辑；直接读写宿主 |
| 渲染 | `src/ui/` | 舞台、立绘、镜头、对白分页、转场、音频、面板 | React/Vue/jQuery；直接引用宿主全局 |
| 类型 | `src/types/` | 领域类型、自写 `st-host.d.ts`、vendor shim | 搬运第三方类型文本 |
| 离线管线 | `scripts/python/` | 生成 `data/generated/`、打标任务包、校验器 | 提交官方素材产物 |
| 派生数据 | `data/generated/`、`data/checks/`、`data/overrides/` | 机器表 / 报告 / 人工补丁 | 剧情正文、角色卡字段 |
| 本地隔离 | `reference/` | 素材、参考源码、角色卡、任务包 | **永不入库** |

## 4. 双线并行与写入隔离（硬规则）

1. **数据打标旁路**只允许写：
   - `reference/tagging_tasks/<资产域>/<批次>/`（任务包、结果、报告；被 `/reference/` 忽略）；
   - `data/overrides/*.json`（人工补丁，合并顺序恒为「自动基准 + overrides」，重跑不覆盖）；
   - `data/checks/*.json`（机器报告，如覆盖/失败/needs_review）。
   严禁改 `src/`、`src/ui/`、`scripts/` 里的 UI/管线代码，严禁碰 `dist/`。
2. **UI / 演出主线**只允许**只读** `data/generated/*.json` 与 `data/overrides/*.json`；严禁改打标脚本、任务包与 `data/overrides/`，严禁把打标中间产物塞进 `src/` 或 `dist/`。
3. 共享契约变更（`DATA_SCHEMAS` §13、IR schema、`data/generated` 字段）必须先在 `docs/TASK_BOARD.md` 记录并冻结版本；冻结后两侧只按新版本读，不各自改语义。
4. 结果**不自动 commit**；提交必须人工确认且五门禁全绿（见 `AGENTS.md`）。

## 5. MVP 定义

**MVP = 立绘表情 + 场景背景驱动的可点可选演出**，验收线是真实浏览器 + 真实素材截图，不用测试数量替代画面。

范围内：
- 15 条 DSL 原语（立绘进场/退场/换表情、背景切换、对白、镜头、转场、震屏/闪白、双段 BGM）；
- `src/core` 编译「DSL / 旁路 JSONL」两种来源到同一 IR；
- `src/ui` 用绝对定位 + CSS transform/opacity + 单 Canvas 覆盖层演出；
- 资源三级回退 `full → partial → static → none`，失败不抛到 UI；
- 表情来自 `data/overrides`/打标表，背景来自 `background_catalog.json`，缺失时显式降级（不猜）。

明确不做（Phase 3）：45 原语全集、编辑器/可视化调试台、批量镜像官方素材、写角色卡/世界书/消息、劫持生成链路。

## 6. 现状与阅读顺序

- 已交付：M0–M4 + 数据 checkpoint；M5a-1 为 WIP 且 UI 破损待修（详见 `docs/TASK_BOARD.md`）。
- 数据缺口：`face_emotions.json` pending；背景 1,085 条中 69 条 missing；NPC 名称 1,271 包未映射。
- 阅读顺序：本文件 → `docs/TASK_BOARD.md` → 所属领域文档（架构 / 数据 / 打标）→ 对应代码目录。
