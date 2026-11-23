# 测试夹具（fixtures）

本目录只允许**代码生成的合成测试数据**。

- 合成夹具必须放在 `tests/fixtures/synthetic/`（该目录在 `.gitignore` 中被显式白名单放行）。
- 严禁放入真实角色卡、官方游戏素材（美术 / 音频 / 剧情文本）或任何受版权保护的二进制文件。
- `.png` 等媒体文件仅允许出现在 `tests/fixtures/synthetic/` 与 `docs/assets/`；其它位置一律由 `pnpm guard` 拦截。
- 测试运行期生成的临时产物应写入系统临时目录并在用完后删除，不得留在仓库内。
