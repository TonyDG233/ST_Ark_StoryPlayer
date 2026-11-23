# 本地演练台（Playground）

零框架、零宿主的《明日方舟》剧情播放器演练台：在浏览器里直接跑

```
DSL              ──parseAvgDsl──▶ compileFromDsl ──▶ IR ──▶ StageRenderer
文本 + JSONL 标注 ──compileFromAnnotations──────────▶ IR ──▶ StageRenderer
```

不依赖 SillyTavern，不读取 `reference/game_assets/` 的真实素材，也不写入 `dist/`。

## 启动

```powershell
pnpm playground
# 默认 http://127.0.0.1:4173/；自定义端口用 --port
node scripts/playground/server.mjs --port 4180
# 等价于
node scripts/playground/server.mjs --port 4173 --host 127.0.0.1

# CI / 无头：只打印 ready，不打开浏览器
node scripts/playground/server.mjs --port 4173 --ci
```

启动后访问 <http://127.0.0.1:4173/>。服务器每次请求 `/main.js`、`/main.css` 时
用 esbuild 在内存中重新打包（`write: false`），构建失败返回 500 并把错误同时打到
stdout 与 `/main.js`（页面控制台可见）。

可选参数：

| 参数         | 说明                                                             |
| ------------ | ---------------------------------------------------------------- |
| `--port <n>` | 监听端口，默认 `4173`，`0` 表示随机                              |
| `--host <h>` | 监听地址，默认 `127.0.0.1`                                       |
| `--ci`       | 打印 `[playground] ready http://127.0.0.1:<port>` 后不打开浏览器 |

## 布局

- 左：控制台（模式 A / 模式 B 双页签）。
- 中：舞台（`#stage`，由 `createStageRenderer` 挂载）。
- 右：诊断（status / warnings / degraded / repairHint / capability）。

快捷键：`Space` 放行对白与阻塞层，`R` 重置舞台。焦点在输入框内时快捷键不生效。

## 模式 A：DSL / IR 回放

1. 选择或编辑合成 DSL（两段样本覆盖背景、立绘 enter/pose/exit、聚焦、震屏、闪白、
   BGM、对白、延迟，以及一条未映射的 `[image]`）。
2. 点击「编译并播放」：`parseAvgDsl` → `compileFromDsl` → 逐 op `renderer.render`。
3. 左侧显示 `mapped / approx / unmapped / unmappedOps` 与 IR 条数，右侧显示 warning。

对白写成 `[name="角色"][text(text="台词")]`：`compileFromDsl` 只消费 commands，
纯行内对白（`[name="角色"]台词`）会被解析到 `dialogue` 但不会自动进入 IR。

「对白停顿」开启时，每条对白后等待 `Space` 或 900ms 自动放行；「瞬时模式」会同时关闭
渲染器内部转场与对白门控。

## 模式 B：文本 + JSONL 沙盒

`compileFromAnnotations({ jsonl, allowedAssets, emotionMap })` 只消费 JSONL；正文
textarea 仅作人工对照（诊断里统计行数）。`allowedAssets` 默认是合成资源 id，可直接编辑。

「注入脏数据」按钮按顺序循环四种预设：

1. 畸形行（截断 JSON，单行隔离）；
2. 未授权 id（背景 / BGM / 立绘被白名单拦截，`degraded` 上升）；
3. 缺失立绘（`portrait-broken` 在白名单内但路由 404，渲染层降级为剪影）；
4. 0 有效行（全部拒绝并返回 `repairHint`）。

## 合成资源

`GET /assets/:name` 由 `server.mjs` 现场生成，不落盘：

| 路径                     | 内容                                        |
| ------------------------ | ------------------------------------------- |
| `/assets/portrait-a.svg` | 600×900 四色块 + 编号，带 Canvas 合成元数据 |
| `/assets/portrait-b.svg` | 同上，但无坐标 → 走整身 `<img>`             |
| `/assets/expr-a-*.svg`   | 8 种表情贴片（透明底）                      |
| `/assets/bg-roof.svg` 等 | 1600×900 明显色带背景                       |
| `/assets/cg-01.svg`      | 合成 CG                                     |
| `/assets/silent.wav`     | 现场生成的 0.2s 静音 WAV（BGM/SFX）         |
| `/assets/missing/*`      | 固定 404，用于回退测试                      |

`/ref/*` 只读映射到 `reference/game_assets/`（若存在），`path.resolve` 后必须仍在根内。

## 页面钩子

```ts
window.__ARK_PLAYGROUND__.play(script); // 任意 StageScript
window.__ARK_PLAYGROUND__.playDsl(text); // 模式 A
window.__ARK_PLAYGROUND__.playAnnotations(text, jsonl); // 模式 B
window.__ARK_PLAYGROUND__.getDiagnostics();
window.__ARK_PLAYGROUND__.getState();
```

五个方法都返回 Promise。

钩子在 `/` 的 HTML 里并不存在：页面通过 `<script type="module" src="/main.js">` 加载
bundle 后才注入 `window.__ARK_PLAYGROUND__`，因此直接抓 `/` 源码搜索该标记必然为 0 命中；
验收应改为「加载 `/main.js` 后 `window.__ARK_PLAYGROUND__` 存在」（源码层面则在 `/main.js`
bundle 内可见）。

## Playwright 建议

- 等待就绪：`page.waitForFunction(() => Boolean(window.__ARK_PLAYGROUND__))`。
- 模式 A：`await page.evaluate(() => window.__ARK_PLAYGROUND__.playDsl(dsl))`；
  若不想被对白门控拖慢，先 `page.evaluate(() => { document.querySelector('#instant').click(); })`
  或调用前勾选「瞬时模式」。
- 模式 B：`await page.evaluate(([t, j]) => window.__ARK_PLAYGROUND__.playAnnotations(t, j), [text, jsonl])`。
- 断言诊断：`await page.evaluate(() => window.__ARK_PLAYGROUND__.getDiagnostics())`。
- 稳定选择器：`#stage`、`#dsl-input`、`#dsl-play`、`#ann-jsonl`、`#ann-play`、`#ann-dirty`、
  `#diag-warnings`、`#diag-degraded`、`#diag-repair`、`#diag-capability`、`#stage-status`。
- 舞台内部结构沿用 `ark-sp-*` 类名（如 `.ark-sp-sprite[data-slot="0"]`、
  `.ark-sp-dialog.ark-sp-visible`、`.ark-sp-blocker.ark-sp-visible`）。

## 不做什么

- 不写 `dist/`、不改 `src/**`、不提交任何素材或截图。
- 不做 CORS 探测：同源资源直接加载；`probeCors` 只是返回 `'ok'` 的插槽，M5 可替换。
