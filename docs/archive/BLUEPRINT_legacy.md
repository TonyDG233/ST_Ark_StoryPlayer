# BLUEPRINT — 早期系统实现蓝图（历史归档）

> **归档说明（2026-12-08）**：本文件为早期 M4/M5a 阶段的一页蓝图快照，已停止维护。现行系统架构请查阅 [`docs/architecture/ARCHITECTURE.md`](../architecture/ARCHITECTURE.md)，当前活跃进度请查阅 [`docs/TASK_BOARD.md`](../TASK_BOARD.md)。

- 历史定位：提出「资产目录 → 语义打标 → 导演/编排 → AVG 播放器」五层数据流、15 条 MVP 原语范围及双线写入隔离边界。
- 演进现状：项目已完成 50 原语演出内核、10 族 56 项语义预设、`d0` 两阶段 AI 导演、全量非 CG 资产语义库、COW 独立旁挂持久化、CI/Release 流水线与双端内置一键原地更新。
