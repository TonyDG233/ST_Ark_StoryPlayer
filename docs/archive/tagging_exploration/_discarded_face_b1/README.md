# 旧 schema 打标结果（等待重标）

本目录是 `reference/` 本地隔离区，永不入库。

以下文件按 `docs/DATA_SCHEMAS.md` §13「最终打标规范」判定为不兼容，已从
`reference/tagging_work/face/results/` 移出，等待按 13 情绪 + `faceOccluded` +
四维状态重新打标：

- `char_003_kalts_1_g0.old_schema.json`
- `avg_4046_ebnhlz_1_g0.old_schema.json`
- `avg_4046_ebnhlz_1_g1.old_schema.json`
- `avg_4046_ebnhlz_1_pose.old_schema.json`（旧 `poseState`，无 4 维状态）

更早的 `char_003_kalts_1_g0.json` 与 `face_b1_*.json` 保留原样，仅作历史取证。
