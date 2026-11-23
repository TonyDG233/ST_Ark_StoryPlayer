# 第三方声明

本仓库不包含任何《明日方舟》官方美术、音频、剧情文本或第三方角色卡文件。以下列出代码依赖的来源、版本与许可。

## 汇总

| 组件 | 版本 / 来源 | 许可证 | 在本仓库中的位置 |
| --- | --- | --- | --- |
| `png-chunks-extract` | 1.0.0 | MIT | `scripts/card-tools/**`（运行时依赖） |
| `png-chunk-text` | 1.0.0 | MIT | `scripts/card-tools/**`（运行时依赖） |
| `zod` | 4.6.7 | MIT | `src/core/**`（运行时依赖） |
| `esbuild` | 0.28.2 | MIT | `scripts/build.mjs`（构建期） |
| `typescript` | 7.0.2 | Apache-2.0 | 类型检查（构建期） |
| `vitest` | 5.1.1 | MIT | `tests/**`（测试期） |
| `@biomejs/biome` | 2.6.8 | MIT OR Apache-2.0 | 格式化 / lint（构建期） |
| `happy-dom` | 21.0.4 | MIT | `tests/**`（测试期 DOM） |
| `fake-indexeddb` | 6.2.8 | Apache-2.0 | `tests/**`（测试期 IndexedDB） |
| `@types/node` | 26.6.6 | MIT | 类型检查（仅类型） |
| `tsx` | 4.23.15 | MIT | `scripts/card-tools/**` CLI 运行 |

## 预留：`prts-widgets`（MIT）

- 上游：`MooncellWiki/prts-widgets`（本地只读镜像 `reference/prts-widgets`，HEAD `d8aa400`）；`LICENSE` 为 MIT，版权行 `Copyright (c) 2023 Mooncell Wiki`。
- **当前状态：本仓库尚未复制任何 `prts-widgets` 代码**，它仅作为 Phase 2 研究参照存在于本地隔离区。
- 若 Phase 3 引入其代码（首选范围 `src/widgets/StoryPlayer/engine/**` 的纯逻辑），必须同时完成 4 项：
  1. 在本文件「汇总」表登记：项目名 / MIT / 版权行 / 被复用文件清单；
  2. 分发物（`dist/index.js`、`dist/tavernhelper/index.js`）内附 MIT 全文；
  3. 逐文件来源表（`源文件 → 目标文件`，注明上游 commit）；
  4. 不改写、不删除上游文件头的版权与许可声明。
- 该仓库内的资源与游戏 IP（立绘、音频、UI 图集、AnimationClip 数值）不在 MIT 范围内，永不复制。

## 上游模板的参考边界

`StageDog/tavern_helper_template` 仅作为开发环境与工程思路参考；本项目**未复制、未分发**其源码或类型声明文本，相关类型已由本项目原创最小声明 `src/types/st-host.d.ts` 替代。

- 该模板仅在本地隔离区 `reference/tavern_helper_template/` 保留只读镜像，已被 `.gitignore` 排除，永不提交。
- 本仓库不包含该模板的 `.d.ts` 文件，也不包含其注释或签名摘录；如需引用其工程思路，只以原创文字重述，不搬运代码或类型文本。

## 依赖许可

各包的完整许可证文本随包分发于 `node_modules/<pkg>/LICENSE*`，可按需查阅。

## 素材与角色卡

- 本仓库**不含**任何官方游戏素材（美术、音频、剧情文本、视频）或第三方角色卡。
- `reference/` 是本地隔离目录，被 `.gitignore` 排除，永不提交。
- `tests/fixtures/` 仅包含**代码生成的合成测试数据**；真实角色卡与官方素材严禁入库。
- `data/` 默认被忽略，仅允许机器派生的结构化索引（JSON）经显式白名单入库。
