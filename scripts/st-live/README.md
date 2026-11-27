# SillyTavern 本地实机验证与会话只读提取工具（`scripts/st-live/`）

本目录收录脱敏、可复用的 SillyTavern 本地实机工具脚本，受 Git 跟踪管理；所有运行产物、导出会话与截图均严格落在已 `.gitignore` 的 `reference/` 下。

## 命令入口（已在 `package.json` 注册）

1. **只读提取真实会话至 `reference/local_chats/`（0 LLM 调用、零写操作）**

   ```powershell
   pnpm st:live:dump -- --url http://127.0.0.1:8000 --swipes 1,2,3 --name st_ark_session
   ```

   导出后可直接启动 `pnpm preview` 在本地 Playground 的「AI 导演台」载入任意楼层反复调试 DS Harness。

2. **实机脚本更新、立绘与多视口 DOM 诊断（输出至 `reference/e2e_snapshots/st_live_verify/`）**

   ```powershell
   pnpm st:live:verify -- --url http://127.0.0.1:8000
   ```

   支持 `--no-install`（跳过脚本更新）、`--mes-id <n>`（指定回放楼层）、`--out <相对路径>`。

## 安全红线

- 严禁在脚本中硬编码本机绝对路径、API Key 明文或官方剧情/角色卡正文；
- 真实会话与实拍截图仅存放在 `reference/local_chats/` 与 `reference/e2e_snapshots/`，永不入库。
