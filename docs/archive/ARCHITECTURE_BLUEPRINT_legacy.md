# ARCHITECTURE_BLUEPRINT — Phase 3 实施蓝图（历史归档）

> **归档说明（2026-12-08）**：本文件记录 2026-11-23 阶段（M0–M4 完成、M5–M7 规划期）的早期实施蓝图与 ADR 原始记录，目录设想与数据计数均已过时，仅供追溯。现行架构与 ADR 精要请查阅 [`docs/architecture/ARCHITECTURE.md`](../architecture/ARCHITECTURE.md)。

## 归档保留的核心 ADR 索引

- **ADR-001**：新增 `src/app/` 组合根，分离纯逻辑（`src/core`）、只读适配（`src/adapters`）与渲染（`src/ui`）。
- **ADR-002**：在线按需优先（浏览器缓存 → PRTS → 占位），本地资源包仅为可选覆盖层。
- **ADR-003**：使用原生 DOM/CSS + Canvas 2D 渲染内核，零前端框架依赖。
- **ADR-004（含 R1 修订）**：对宿主主聊天零写入；`extension_settings` 仅存 `< 8 KB` 轻量配置与文件指针，硬盘真源经原生 `/api/files` 采用 COW 落盘，IndexedDB 作为可重建热缓存。
- **ADR-005**：按行为规格独立重写，不搬运第三方无许可或非兼容许可代码与类型文本。
- **ADR-006**：全链路分级回退（`full → partial → static → none`），异常绝不阻塞阅读。
- **ADR-007**：`data/` 仅存派生元数据与人工补丁，严格零剧情正文、零官方媒体本体。
