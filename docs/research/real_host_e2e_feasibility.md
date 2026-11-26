# Playwright 对接真实 SillyTavern / TauriTavern 自动化截屏可行性备忘

> 性质：纯只读调研与方案评估（不修改本机酒馆配置，不含实装脚本，遵守资产零泄露与 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 红线）。
> 目标：评估后续阶段使用本机既有 Chromium / Playwright 自动连接真实 **SillyTavern（Node HTTP）** 与 **TauriTavern（Windows WebView2）**，完成扩展/酒馆助手脚本装载、触发楼层「▶ 剧场播放」并自动化截屏回归的最小可行路径与主要限制。

---

## 1. 结论速览

| 宿主形态 | 接入方式 | 可行性 | 推荐优先级 | 核心前提 |
| --- | --- | --- | --- | --- |
| **SillyTavern（原生 Node HTTP）** | Playwright 直连 `http://127.0.0.1:8000` | **高（开箱可做）** | **P0 首选** | 仅需提前把 `dist/` 同步至 `third-party/ST_Ark_StoryPlayer` 或通过酒馆助手文件导入 `ark-story-player.tavernhelper.json` |
| **TauriTavern（Windows WebView2 桌面壳）** | Playwright `chromium.connectOverCDP('http://127.0.0.1:<port>')` | **中（有条件可行）** | **P1 次选** | 启动前需注入 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>`；若应用为生产 Release 构建且关闭 DevTools，CDP 端口会被屏蔽 |

---

## 2. 路径 A：对接真实 SillyTavern（Node HTTP）

### 最小可行流程
1. **资产预置（非侵入）**：
   - **原生扩展路径**：使用 `ST_EXT_DIR` 环境变量执行 `pnpm build`，将 `dist/` 同步至测试用 SillyTavern 的 `public/scripts/extensions/third-party/ST_Ark_StoryPlayer/`；
   - **酒馆助手路径**：在已启用 JS-Slash-Runner 的 SillyTavern 中，经 UI 触发酒馆助手脚本管理器的 `<input type="file">` 上传 `dist/tavernhelper/ark-story-player.tavernhelper.json`（Playwright `setInputFiles()` 一次完成，无需剪贴板粘贴）。
2. **会话连接与隔离**：
   - 使用 Playwright 独立 `storageState` 或临时测试用户目录连接 `http://127.0.0.1:8000`（若开启 `basicAuthMode` / `whitelistMode`，通过测试专用环境变量传入凭据，严禁硬编码或入库）；
   - 打开**合成测试角色卡**（禁止使用含官方剧情或第三方版权卡），切至已有模拟回复楼层。
3. **触发演出与视觉验收**：
   - 断言 `#chat .mes[is_user="false"] .ark-sp-mes-play-btn` 存在且无重复按钮；
   - 通过 `page.route('**/chat/completions', ...)` 拦截导演模型请求并返回确定性 JSONL（避免真实 API 波动与费用，也可切换真实 DeepSeek 做抽检）；
   - 点击 `▶ 剧场播放` → 等待 `#ark-story-player-root` 可见与立绘加载完成 → 截取全屏画布、设置抽屉双页签与退出后原酒馆 DOM 对照图，输出到 gitignored 的 `reference/e2e_snapshots/real_host/`。

### 主要限制与规避
- **宿主认证与 CSRF**：SillyTavern 默认带 `X-CSRF-Token` 与可选登录页，自动化脚本只通过浏览器 UI / 页面内 `fetch` 走同源会话，不手搓后端接口。
- **第三方扩展干扰**：用户日常酒馆可能装有大量 UI 美化/正则插件，回归测试必须使用**干净的独立 `data/` 测试目录**，避免误改用户真实聊天记录。
- **PRTS 外网波动**：全自动视觉比对时，可用 `page.route('https://torappu.prts.wiki/**', ...)` 按需转发至本地只读代理或离线缓存，防止外网超时引发偶发红灯。

---

## 3. 路径 B：对接 TauriTavern（Windows WebView2 CDP）

### 最小可行流程
1. **开启 WebView2 远程调试端口**：
   - Windows 下 Tauri 基于 Edge WebView2 运行，可在独立测试启动命令中临时设置环境变量：
     `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`
   - 启动后访问 `http://127.0.0.1:9222/json/version` 验证 `webSocketDebuggerUrl` 可用。
2. **Playwright 附着**：
   - 使用 `await chromium.connectOverCDP('http://127.0.0.1:9222')` 获取默认 `BrowserContext` 与主 `Page`；
   - 后续按钮点击、设置抽屉校验与 `page.screenshot()` 与路径 A 完全一致。

### 主要限制与风险
1. **Release 包禁用 DevTools**：部分 Tauri 发行版在构建时关闭了 `devtools` 特性或覆盖了 WebView2 环境变量，可能导致 9222 端口无法暴露；遇到该情况时应直接回退路径 A（TauriTavern 底层仍嵌入 SillyTavern Web 前端，DOM 与 JS-Slash-Runner 行为高度一致）。
2. **端口安全与污染风险**：`--remote-debugging-port` 必须严格绑定 `127.0.0.1` 且仅在本地一次性验收时手动开启，绝不可常驻或修改用户日常快捷方式。
3. **版本对齐**：WebView2 内核（Edge Chromium）与本机 Playwright `1.60.0` 通过标准 CDP 协议通信，常规 DOM/截图/网络拦截兼容良好，但部分 Playwright 高级 `browserContext` 隔离能力在 CDP 附着模式下不可用（共享真实桌面会话），因此仍须避免在含真实个人聊天记录的实例上直接跑写操作测试。

---

## 4. 建议推进节奏

- **短期（当前阶段）**：继续以仓库内置 `tests/e2e/st-mvp-host.spec.ts`（含原生扩展与同源 `iframe` 穿透双模拟）作为 CI / 提交前必过门禁（零外部进程依赖、100% 稳定）。
- **中期（打标首批落盘后）**：按路径 A 补一条仅限本地手动触发的 `local-only` 真实 SillyTavern 冒烟脚本（不进 CI、连接独立测试 `data/` 目录），用于上线前真实主题/暗黑样式冲突与字体渲染实拍调优。
