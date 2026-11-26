# AVG 全剧本指令盘点、真源规格与现有运行时核验（脱敏）

> 许可：CC BY-NC-SA 4.0（`docs/` 统一）。
> 本文基于本地隔离区解包脚本语料、`global-metadata.dat` 常量、PC 客户端 2.7.91 对照分析及本仓库 `src/` 源码只读审计整理；仅保留语法、参数规范、统计数值与仓库相对路径，**不含任何官方剧情正文或绝对本机路径**。
>
> **参考真源优先级铁律**：游戏解包实现（`reference/game_assets/0_demo_player/`、`1_stories/`、`3_ui_and_specs/`） > PRTS Widget（`reference/prts-widgets/`，PC Build 2.7.91 对齐） > 目标卡解包与 `reference/baseline_0.3.9/`。

---

## 1. 全语料真实剧本指令盘点

扫描 `reference/game_assets/1_stories/**/*.txt` 全部语料统计结果：
- **文件总数**：5,614 份（含指令文件 3,343 份）
- **总行数**：1,116,738 行（含 `//` 注释行 7 行）
- **指令调用总次数**：1,065,675 次，去重（小写折叠）共 **167 个标签名**
- **分类分布**：AVG 演出指令 **60 条** + 战斗/教程/生息演算/肉鸽宿主指令 **84 条** + 官方剧本笔误/脏标签 **23 条**

### 1.1 Tier 1：高频核心演出指令（占全部 AVG 调用 98.5%+）

| 排名 | 指令名 | 调用次数 | 覆盖文件 | 真实语料高频参数与关键语义 |
| --- | --- | ---: | ---: | --- |
| 1 | `name` | 366,084 | 2,264 | `name` (366,084)；行尾附发言正文 |
| 2 | `charslot` | 196,010 | 1,114 | `slot` (164,389：`m` 105,731 / `r` 25,995 / `l` 25,631 / `left` 3,266 / `right` 3,134 / `middle` 629), `name` (153,632), `focus` (102,601), `duration` (21,547，秒), `posto` (7,763), `posfrom` (7,505), `afrom/ato`, `action`, `isblock`, `end`, `bstart/bend`, `delay`；空 `[charslot]` 清全槽 29,044 次；有 `slot` 无 `name` 10,758 次 |
| 3 | `character` | 131,574 | 1,169 | `name` (115,166), `name2` (56,994), `focus` (55,216：`1` 26,532 / `2` 26,560 / `-1` 1,978 / `3` 74 / `0` 71), `fadetime` (8,534，秒), `block` (1,867), `blackstart/blackend` (731), `enter/enter2`, `xpos1/ypos1/xpos2/ypos2`；空 `[Character]` 清全槽 16,336 次 |
| 4 | `delay` | 74,729 | 2,345 | `time` (74,661，单位：**秒**) |
| 5 | `blocker` | 72,284 | 2,200 | `block` (72,156), `fadetime` (72,076，秒), `a` (71,949), `r` (69,535), `g` (69,531), `b` (69,521), `afrom`, `rfrom/gfrom/bfrom`, `style` (`default`/`slider`/`verticalslider`), `image`, `inverse` |
| 6 | `dialog` | 66,571 | 2,257 | 无正文 = **隐藏并清空对话框**；`delay` (1,765), `head` (1,483), `style` (1,300), `fadetime` (40) |
| 7 | `playsound` | 40,294 | 2,002 | `key` (40,284), `volume` (28,927), `channel` (5,866), `loop` (3,872), `delay` (2,190), `block` (151) |
| 8 | `background` | 16,847 | 2,116 | `image` (15,910；缺省 = 清背景), `screenadapt` (15,421), `block` (2,555), `fadetime` (921，秒), `xscale` (421), `yscale` (419), `x/y`, `width/height` |
| 9 | `camerashake` | 14,249 | 1,760 | `vibrato` (14,229), `randomness` (14,224), `ystrength` (14,215), `xstrength`, `duration` (14,214，秒；`<0` 无限循环), `fadeout` (13,799), `block` (13,791), `stop` |
| 10 | `stopmusic` | 10,373 | 1,997 | `fadetime` (8,367，秒) |
| 11 | `playmusic` | 8,726 | 2,114 | `key` (8,722), `volume` (8,697), `intro` (7,204), `crossfade` (504，秒), `delay` (272，秒), `fadetime` (138) |
| 12 | `subtitle` | 8,100 | 607 | `x` (5,960), `y` (5,960), `text` (5,958), `alignment` (5,958), `size` (5,958), `delay` (5,958), `width` |
| 13 | `image` | 6,168 | 2,064 | `image` (2,541；无 `image` = 隐藏前景 CG), `fadetime` (2,128，秒), `screenadapt` (1,784), `xscale` (1,310), `yscale` (1,307), `x/y`, `block` |
| 14 | `sticker` | 5,844 | 237 | `id` (5,844), `text` (3,845), `block` (3,812), `multi` (3,421), `size` (2,192), `delay` (2,178), `x/y/width/alignment` |
| 15 | `predicate` | 5,577 | 502 | `references` (5,570，分号分隔值列表；缺失 = 汇合全放行) |
| 16 | `characteraction` | 4,636 | 456 | `type` (4,635：`move`/`jump`/`shake`/`zoom`/`exit`), `name` (4,633：`left`/`middle`/`right`), `fadetime` (4,610，秒), `block`/`isblock` (4,256), `xpos` (3,867), `ypos`, `times` (1,125), `power`, `random`, `scale`, `direction` |
| 17 | `decision` | 4,540 | 502 | `options` (4,332，分号分隔), `values` (4,332，分号分隔), 旧式 `option1/value1/option2/value2` (207) |
| 18 | `stopsound` | 3,660 | 957 | `channel` (3,658), `fadetime` (3,501，秒) |
| 19 | `header` | 3,184 | 3,180 | `is_skippable` (2,926), `fit_mode` (2,133), `key` (2,129), `is_tutorial` (492), `is_autoable` (431), `actid` (214) |

### 1.2 Tier 2：进阶演出与特殊指令

| 排名 | 指令名 | 调用次数 | 覆盖文件 | 用途与关键参数 |
| --- | --- | ---: | ---: | --- |
| 20 | `cameraeffect` | 2,118 | 630 | 滤镜：`effect` (`Grayscale` / `Colorinverse` / `Chaos`), `amount`, `initamount`, `keep`, `fadetime` (默认 0.4s), `block` |
| 21 | `multiline` | 1,947 | 484 | 续写式分段对白：`name`, `end`, `delay` |
| 22 | `musicvolume` | 1,833 | 553 | BGM 音量渐变：`volume`, `fadetime` |
| 23 | `popupdialog` | 1,758 | 609 | 弹窗对话：`dialoghead`, `dialogx`, `dialogy`, `protecttime`, `animstyle` |
| 24 | `bgeffect` | 1,737 | 433 | 背景粒子/天气特效（Unity Prefab，`name`, `layer`, `x`, `y`, `fade`） |
| 25 | `soundvolume` | 1,636 | 478 | 指定声道音量渐变：`channel`, `volume`, `fadetime` |
| 26 | `curtain` | 1,520 | 246 | 八向/上下电影黑边幕布：`direction` (0–7；`<0` 撤回全部), `fillfrom`, `fillto`, `fadetime`, `grad`, `a/afrom`, `delay`, `block` |
| 27 | `imagetween` | 1,368 | 657 | 前景 CG 补间：`duration`, `xfrom/xto`, `yfrom/yto`, `xscalefrom/xscaleto`, `yscalefrom/yscaleto`, `block`, `ease` |
| 29 | `interlude` | 1,234 | 100 | 多通道竖条过场画中画：`channel`, `switch`, `type`, `slot`, `name`, `pfrom/pto`, `a/afrom` |
| 30 | `effect` | 1,092 | 255 | 屏幕/层粒子特效（Unity Prefab，`name`, `layer`, `x`, `y`, `roy`, `roz`） |
| 32 | `charactercutin` | 653 | 112 | 立绘特写切入条：`widgetid`, `name`, `width`, `fadestyle`, `fadetime`, `offsetx/offsety`, `block` |
| 33 | `focusout` | 638 | 195 | **景深高斯模糊**（非角色压暗）：`type` (`bg`/`char`/`cg`/`cgitem`), `from`, `to`, `duration`, `block`, `id` |
| 34 | `backgroundtween` | 611 | 287 | 背景补间：`duration`, `xfrom/xto`, `yfrom/yto`, `xscalefrom/xscaleto`, `yscalefrom/yscaleto`, `block` |
| 38–40 | `animtext` / `animtextclean` | 249 / 250 | 124 | 印章式动态文字与清除 |
| 42, 48, 51, 73 | `gridbg` / `largebgtween` / `largebg` / `verticalbg` | 221 / 148 / 123 / 32 | 98 / 94 / 48 / 12 | 多图拼合超宽/超高滚动大背景与补间 |
| 44–45 | `hidecgitem` / `cgitem` | 189 / 188 | 118 / 65 | 独立多槽 CG 贴片挂载、位移与卸载（含 `cgitemshake`） |
| 50 | `avgdisplay` | 129 | 34 | 通用显示对象挂载（`bg`/`char`/`cg` overlay 层） |
| 62, 66 | `showitem` / `hideitem` | 55 / 44 | 41 | 居中相框（`photo`）或斜切（`cutin`）道具展示 |
| 68 | `theater` | 41 | 21 | 剧场模式（锁定自动档位、隐藏 HUD、吞掉手动点击） |
| 77 | `video` | 28 | 28 | 剧情内嵌视频（`res`/`url`） |
| 78 | `focusparam` | 28 | 15 | 配置 `focusout` 是否启用模糊与灰度/反色 |
| 80 | `stickerclear` | 26 | 13 | 清除贴纸（以及 `stickertween`） |
| 87 | `imagerotate` | 17 | 10 | 前景 CG 旋转（`angle`, `circles`, `inverse`, `fadetime`, `block`） |
| 89, 96 | `spellsticker` / `spellstickerclear` | 15 / 10 | 5 / 4 | 咒文类贴纸 |
| 94, 108 | `skipnode` / `skiptothis` | 12 / 5 | 6 / 5 | 跳段锚点控制 |
| 98, 100 | `timerclear` / `timersticker` | 9 / 8 | 5 | 倒计时贴纸 |
| 104 | `warp` (+ `label`) | 7 | 7 | 脚本标签跳转 |
| 107, 130 | `imgeffect` / `glitchtween` | 6 / 2 | 3 / 1 | 图像/立绘故障特效 |

### 1.3 非 AVG 宿主指令与笔误标签（优雅跳过，不纳入演出原语）

- **战斗/新手教程/基建/生息演算/肉鸽宿主指令（84 条）**：`tutorial` (1,245)、`battle.pause` (778)、`inputblocker` (539)、`narration` (471)、`end` (340)、`playanim` (249)、`withdraw` (248)、`camerafocusto` (198)、`battle.unlockfunction/lockfunction` (168/146)、`div` (164)、`battle.delay` (115)、`summonenemy/summontrap` (113/110)、`resetcamera` (105) 以及 `sandboxv2.*`/`sandboxv3.*`/`crisisv2.*`/`autochess.*`/`building.*`/`carving.*` 等。
- **官方剧本笔误/脏标签（23 条）**：`delat`、`palysound`、`dealy`、`delau`、`daley`、`delya`、`stopmucis`、`musicvolune`、`dialo`、`delayt`、`chaa`、`charslsot`、`dialogs`、`dalay`、`delay9ti`、`duration`、`fadetime`、`battle.elay` 等。

---

## 2. 真源布局、图层与动效实测规格

### 2.1 立绘站位、叠放序与坐标系（二进制实测）

1. **三槽基准锚点（1280×720 逻辑坐标系）**：
   - 源自 `global-metadata.dat`：`Torappu.AVG.CharacterPanel.LEFT_CHAR_HORIZONAL_DELTA = 200.0`（`HORIZONTAL_OUTSCREEN_DELTA = 1152.0`，`VERTICAL_OUTSCREEN_DELTA = 1072.0`，`DEFAULT_FADE_TIME = 0.15s`），PC Build 2.7.91 `AVGCharacterSlot` 同步核验：
   - **`SLOT_BASE_X = { l: 440, m: 640, r: 840 }`**（即视口 **`50% ± 15.625%`**，L–R 间距 **`400px`**）。
   - **单人 / 双人 / 三人共用同一套锚点**：
     - `[Character(name)]` → `m (640)`；
     - `[Character(name, name2)]`（56,994 次）→ `l (440)` 与 `r (840)`，间距 400px；
     - `[charslot]` 双人 L+R（5,593 组）→ `440 / 840`；三人 L+M+R（284 组）→ 基准仍为 `440 / 640 / 840`，真实语料中 **64.8%（184/284 组）** 通过 `posfrom`/`posto` 显式外扩左右角色（如 `l` 偏移 `-100,0`、`r` 偏移 `140,0`）。
   - **旧文档偏差说明**：`docs/DATA_SCHEMAS.md` §3.4 曾记载的 `50%±24%（332.8/640/947.2，间距 614.4px）` 源自非原版经验假设，在阶段③ Step 3.2 修正坐标时需同步回写为上述二进制口径。
2. **槽位固定叠放序（Z-order）与焦点压暗**：
   - PC 2.7.91 `panel_character` 兄弟顺序自底向上固定为 **`m → l → r`**（`m=1, l=2, r=3`）。
   - `focus` **只改亮度，不改 z-index**；非焦点亮度 **`brightness(0.5)`**（不额外叠加 `saturate(0.72)`）。
3. **Y 轴方向**：
   - Unity/脚本的 `geo.pos.y`、`posfrom/posto`、`xpos/ypos` 均为 **Y 向上**（`+y` 上移，`-y` 下移），映射到 DOM `top` 时必须统一取负号：
     ```ts
     left = centerX - width / 2 + geo.pos.x + dx;
     top  = stageH - height / 2 - geo.pos.y - dy;
     ```

### 2.2 图层树与相机边界（2.7.91 `LayerGraph`）

逻辑画布 `1280×720`（客户端 AVG 安全区 `1180×620`）。

- **相机内场景层（受 `CameraShake` / `CameraEffect` / `Focusout` 影响）**：
  1. `background` (1) → `largeBackground` (2) → `avgDisplayBg` (10)
  2. `characters` (61，内部固定 `m → l → r`) → `avgDisplayChar` (70)
  3. `images` / CG (121) → `showItem` (130) → `avgDisplayCg` (131)
  4. `cutin` / `interlude` (180) & `cgItem` (180)
  5. `video` (353)
- **相机外 UI 覆盖层（不受震屏与场景滤镜影响）**：
  6. `blocker` → `animTexts` → `curtains`
  7. `ui`（对话框 `Dialog`、字幕 `Subtitle`、贴纸 `Sticker`、选项 `Decision`、顶部 HUD）

### 2.3 高频指令原版参数语义与时间曲线

| 指令族 | 原版语义要点 | 默认时长与缓动曲线 |
| --- | --- | --- |
| `Character` | 同帧按 `m→l→r` 更新；空 `[Character]` 清全部槽位；`char_empty` 为透明占位；同角色换表情（`fadeIdentity` 相同）跳过淡入；`focus`: `0` 全亮、`1` 亮 L/M、`2` 亮 R、`-1` 全暗 | `fadetime` 默认 **0.15s**，**`Ease.Linear`**（双层 `_back`/`_fore` 交叉淡入）；`enter` 滑入用 **`Ease.OutCubic`** |
| `charslot` | 单槽独立操作；`slot` 接受 `l/left/char_left`、`m/middle/c/center/char_middle`、`r/right/char_right`；无 `slot` 清全槽；**有 `slot` 无 `name` 时仅更新该槽的 focus/alpha/action/位移，绝不清场**；`focus` 缺省/`all` 亮三槽，逗号分隔多槽，未知值（如 `n`）全暗；支持 `end=false` 拼序列、`isblock` 阻塞 | 交叉淡入取 `duration`；`posfrom→posto` 用 **`Ease.OutCubic`**；`jump` 用 `DOLocalJump`（`OutCubic` + `OutQuad`）；`shake` 用 `ShakePath` 线性折线 + `fadeOut=true`；`focusduration` 默认 0 或 **`Ease.OutQuad`** |
| `CharacterAction` | `name` (`left`/`middle`/`right`) 执行 `move` / `jump` / `shake` / `zoom` / `exit` | `move`/`jump`/`shake` 默认 **0.5s**，`exit`/`zoom` 默认 **1.0s**；`move`/`exit` 用 **`Ease.OutCubic`** |
| `Blocker` | 全屏遮罩/黑屏/闪白/滑动擦除（`default`/`slider`/`verticalslider`）；`a/r/g/b` 取 `0..1`（默认黑 `a=1`）；支持 `*from` 起点；`block=true` 且 `fadetime>0` 阻塞 | 默认 `fadetime = 0.4s`，DOTween `DOColor` **`Ease.OutQuad`** |
| `Background` / `Image` | 双层交叉淡入；无 `image` 清空；支持 `screenadapt` (`coverall`/`showall`)、`x/y`、`xscale/yscale`、`width/height`、`block` | `fadetime` 默认 **0s**，**`Ease.Linear`**；Tween `duration` 秒级 |
| `CameraShake` | 作用于场景层（不抖 UI）；`xstrength`/`ystrength`/`vibrato`(10)/`randomness`(90)/`fadeout`(false)/`duration`(`<0` 无限循环)/`stop` | `ShakePath` (`vectorBased: true`)，分段线性插值 |
| `CameraEffect` / `Focusout` | `CameraEffect`: `Grayscale`（默认 0.4s）/ `Colorinverse`（瞬切）；`Focusout`: 对 `bg`/`char`/`cg` 施加高斯模糊（`duration` 不受 `animateRatio` 缩放） | **`Ease.OutQuad`** |
| 音频指令族 | `$key` 变量展开；`PlayMusic` 含 `intro` + `key` 无缝循环、`volume`(1)、`crossfade`(0.4s)、`delay`；`PlaySound` 按命名 `channel`（缺省取 `key`）管理无限并发、支持 `loop`、`StopSound`/`SoundVolume`/`MusicVolume` | 线性增益渐变；`intro→loop` 需 WebAudio 定时样本级衔接 |
| `Dialog` / `name` / `Multiline` | 无正文 `[Dialog]` = **关闭隐藏对话框**；对白/旁白打开对话框逐字打字；打字中点击先补全，再点击推进；`Multiline` 累加片段直至 `end=true` | 打字间隔：普通/自动1档 **40ms/字**（2/3档 10ms）；自动等待：`base + perChar * len`（1档 `1.5s+0.03s/字`，2档 `0.5s+0.015s/字`，3档 `0.25s+0.01s/字`）；可调字体 `20/24/28px`（姓名 `24/30/30px`）、行距 `8/10/15px`、不透明度 `25/50/75/100%` |
| `Decision` / `Predicate` | 分号拆 `options`/`values`；选择后写入 `decisionValue` 并退回手动模式；`Predicate(references)` 过滤，无 `references` 汇合放行 | 选项条 `962.6×58px`，居中偏上（`top: 48%`） |
| `Delay` / `Curtain` | `Delay(time)` 等待秒数；`Curtain(direction 0..7)` 八向幕布，`fillfrom→fillto`，`grad` 羽化 | `Curtain` 默认 `fadetime = 0.4s`，**`Ease.OutQuad`** |

---

## 3. 现有 `src/` 真实可用度逐条核验矩阵（基线提交 `c5d7653`）

状态分级：**`真机实测可用`** / **`部分实现或与原版有偏差`** / **`尚未实现`**。

| 分类 | 指令 / 能力 | 当前状态 | 源码证据与缺陷清单 |
| --- | --- | --- | --- |
| 立绘 | 整身立绘 + 局部换脸合成 | **`真机实测可用`** | `src/ui/sprites.ts:268-389` 与 `src/ui/stage-layout.ts:302-354` 已通过真实素材 Playwright 实拍验证 |
| 立绘 | `Character` | **`部分实现或与原版有偏差`** | ① `src/ui/stage-layout.ts:27-32` 锚点为 `332.8/640/947.2`（614px 过宽）；② `src/core/compile/from-dsl.ts:306` 拒绝空 `[Character]`（16,336 次清场报错）；③ 拒绝 `focus=0`、忽略 `fadetime`/`block`/`enter`/`char_empty`；④ `src/ui/sprites.ts:471-476` 的 `memory` 锁死同角色跨槽迁移且同槽换表情触发 `clearSlot` 闪烁；⑤ `src/ui/stage-layout.ts:122` `dy` 符号与 Unity Y 向上相反；⑥ `src/ui/stage-layout.ts:34` & `sprites.ts:226` Z-order 不符 `m→l→r`；⑦ `src/ui/style.css:9` 多加 `saturate(0.72)` |
| 立绘 | `charslot` | **`部分实现或与原版有偏差`** | ① `src/core/compile/from-dsl.ts:165-170` 丢弃 `left`/`right`/`middle`（7,029 次报错）；② `from-dsl.ts:372-378` 将有 `slot`/`focus` 但无 `name`（10,760 次）误判为**清空全部 4 槽**；③ 忽略 `focus`（102,601 次）、`duration`（21,547 次）、`afrom/ato`、`action`、`isblock`、`end`；④ `posfrom/posto` 压扁为静态坐标无补间 |
| 立绘 | `CharacterAction` | **`部分实现或与原版有偏差`** | `src/core/compile/from-dsl.ts:405-427` 强制要求数字 `slot` 并错映为 `actor.pose`，真实语料 4,636 次调用 100% 校验失败 |
| 对白 | `name` / 文本行 / 旁白 | **`部分实现或与原版有偏差`** | ① `src/core/story/parse-story.ts:687` 未过滤 `//` 注释行；② `src/ui/stage-renderer.ts:190-205` 直接同步写完文本（`dialogDone = true`），未接入打字机与点击阻塞；③ `src/ui/dialogue-pager.ts` 尚未挂载到正式链路 |
| 对白 | `Dialog` | **`部分实现或与原版有偏差`** | `src/core/compile/from-dsl.ts:443-463` 默认 `visible: true`，与原版无参 `[Dialog]`（66,571 次）**隐藏对话框**语义完全相反 |
| 对白 | `Multiline` / `Subtitle` / `Sticker` / `PopupDialog` / `AnimText` | **`尚未实现`** | `from-dsl.ts` 全为 `ir: null`，`src/ui/` 无对应视图 |
| 遮罩 | `Blocker`（72,284 次） / `Curtain`（1,520 次） | **`尚未实现`** | `from-dsl.ts` 完全未映射；`src/ui/stage-renderer.ts:113` 将 `overlay` 错置于 `cameraHost` 内且盖在对话框之上 |
| 背景/CG | `Background`（16,847 次） | **`部分实现或与原版有偏差`** | `from-dsl.ts:294` 只读 `fadems`，忽略真实 `fadetime`（秒）、`screenadapt`/`block`/`x/y/xscale/yscale`，且无 `image` 清背景报错 |
| 背景/CG | `Image` / `ImageTween` / `BackgroundTween` / `ImageRotate` / `LargeBg` / `GridBg` / `CgItem` / `ShowItem` / `CharacterCutin` / `Interlude` | **`尚未实现`** | `from-dsl.ts` 全部未映射；`stage-renderer.ts:90` 空 `.ark-sp-cg` 节点未驱动 |
| 镜头 | `CameraShake`（14,249 次） | **`部分实现或与原版有偏差`** | `from-dsl.ts:508-522` 只读不存在的 `amplitude`（振幅全变 `0`），`duration` 秒直接当毫秒；忽略 `xstrength`/`ystrength`/`vibrato`/`randomness`/`fadeout`/`block`/`stop`；`cameraHost` 错误包裹了对话框 |
| 镜头 | `CameraEffect` / `Focusout` / `FocusParam` | **`尚未实现`** | `CameraEffect` 未映射；`from-dsl.ts:75, 609` 将 `Focusout`（景深模糊）错映射为角色压暗 `actor.focus` |
| 音频 | `PlayMusic` / `StopMusic` / `PlaySound` / `StopSound` / `MusicVolume` / `SoundVolume` | **`部分实现或与原版有偏差`** | `from-dsl.ts:542-567` 读 `fadems` 而非秒级 `fadetime`，忽略 `intro`/`volume`/`crossfade`/`delay`/`channel`/`loop`；`StopSound`/`MusicVolume`/`SoundVolume` 未映射；`src/ui/audio.ts` 硬限 `MAX_SFX=2`、无命名声道/循环/淡变，`intro→loop` 用 `onEnded` 回调存在停顿间隙 |
| 流程 | `Delay`（74,729 次） | **`部分实现或与原版有偏差`** | `from-dsl.ts:482` 将秒级 `time` 直接当作毫秒（快 1000 倍） |
| 流程 | `Decision` / `Predicate` / `Header` / `Theater` / `SkipNode` / `Label` / `Warp` / `Video` | **`尚未实现`** | 均未纳入编译器与运行时状态机 |
| 交互/UI | `src/app/mount.ts` + `src/ui/skin/skin.ts` + 播放控制器 | **`部分实现或与原版有偏差`** | `src/app/mount.ts:23-29` 四个 HUD 回调全为空函数；`src/ui/style.css:276-279` 四个图标变量为 `none`；缺少真实播放状态机（手动推进/自动/跳过/回看/隐藏/设置） |

---

## 5. 全语料演出意图回归审计与 17 章实测缺陷根因（2026-11-26）

在完成阶段④（49 条 IR 原语）后，基于主线第 17 章（`level_spst_17-01`）实测并针对全库 **5,614 份**剧本做了一次系统性静态+动态「演出意图回归审计」（覆盖早期/中期/最新主线与大型活动，统计口径严守零正文脱敏原则）。

### 5.1 全语料语法与意图频次扫描实证

| 审计维度 | 全库实测统计（5,614 文件） | 原运行时问题与根因 | 落地修复方案 |
| --- | --- | --- | --- |
| **原生变量宏** | `{@nickname}` 616、`{@nbs}` 25、`{@Nickname}` 4 | 文本表面直接原样输出 `{@nickname}`，未预留酒馆宏 | 新增零 DOM 模块 `src/core/text/macros.ts`：统一展开 `{@nickname}`（默认「博士」）、`{@nbs}`（`\u00a0`）、`{{user}}`、`{{char}}` 与自定义宏表，贯通主对白/LOG/Decision/Subtitle/Sticker/Popup/AnimText |
| **Unity XML 富文本** | `<i>` 528、`<color>` 415、`<p>` 407（AnimText 栏分隔）、`<b>` 1；对白含标签 59、Decision 含标签 7 | 仅 `overlay-text.ts` 局部支持，主对白/LOG/Decision 原样暴露标签；分页按含标签源码长度切页 | 新增零 DOM `src/core/text/rich-text.ts` + 薄 DOM `src/ui/rich-text-dom.ts`（零 `innerHTML`）：按可见字素打字（永不拆断标签）、按可见纯文本长度分页；`AnimText` 将 `<p=...>` 转为换行 |
| **`Sticker` 多行追加与反转义** | 含 `\n` 的 Sticker 1,829 / Subtitle 27；无坐标 `multi=true` 追加 1,702；等号两侧带空格 67,748 | `stripQuotes` 未反转义 `\n`；二次同 `id` 覆写前文且将缺省坐标重置为 `(300, 350)` | `parse-story.ts` 与 `unescapeStoryText` 统一反转义 `\n`/`\t`/`\"`；`overlay-text.ts` 与 `stage-at.ts` 对齐 `StickerView.ts`：同 `id` + `multi !== false` 保留首次样式坐标、追加文本并仅对新增片段逐字打字，点击先补全打字再推进 |
| **拼图大背景（`verticalbg`/`largebg`/`gridbg`）** | `gridbg` 221、`largebg` 123、`verticalbg` 32；`largebgtween` 带缩放 15 | 全部退化为单行横向 flex；忽略 `solidwidth`/`solidheight`/`initposmode` 与客户端 pivot/initOffset，导致 `verticalbg` 在 `y=1200` 时整条横排被顶出视口上方、下方大片全黑 | `schema.ts`/`from-dsl.ts`/`stage-extras.ts` 完整对齐 PC 2.7.71 `LargeBackgroundPanel`（PRTS `SceneGeometry.ts`）三套几何公式（`vertical`/`large`/`grid` + `pivot` + `POSITION_INIT_FUNCTION`）及 `largebgtween` 缩放/缓动 |
| **`Blocker` 边缘亮缝与连续零时长丢失渐变** | 零时长前置 `Blocker(fadetime=0)` 32,353 次 | ① `.ark-sp-overlay` 为 `inset: 0`，在非整数 DPR / CSS 缩放下与 1.2× 缩放 CG 底边产生 ~1px 亚像素亮缝；② `fadetime=0` 紧跟 `fadetime=2` 未强制回流，浏览器合并样式导致 2s 渐黑瞬间跳变 | ① `.ark-sp-camera`/`.ark-sp-cg` `overflow: hidden` 且 `.ark-sp-overlay`/`.ark-sp-blocker` 外扩 `inset: -2px` 由 `.ark-sp-frame` 统一裁切；② `transitions.ts` `setBlocker` 与 `stage-renderer.ts` `applyCgImage` 在 `ms > 0` 前显式触发 reflow |
| **纯过场无对白蒙太奇中断与快照一致性** | 连续 ≥8 条视觉指令无对白文件 114 份 | ① 纯蒙太奇播放期间 `Delay`/`Blocker` 阻塞无法被 `skip()`/`prev()`/`load()` 立即打断，存在竞态；② `stageAt()` 跳过 `largeBg`/`focusout`/`imageRotate`/`cgItem`/`cutin`/`interlude`/`animText`，导致回跳/跳过状态残留或丢失 | ① `transitions.ts` 与 `stage-renderer.ts` 新增 `cancelPendingWaits()`，`skip()`/`prev()`/`load()` 立刻释放阻塞；② `stage-at.ts` 与 `applySnapshot()` 补齐全部 14 个舞台图层折叠与零残留还原 |
| **本地缺失素材 PRTS 线上回退** | 新章音频（如 `$m_sys_act1mainss_intro`/`_loop`）本地未解包 | 仅查本地目录直接 404，WebAudio 遇跨域易静默失败 | ① 发版侧新增 `src/adapters/catalog-asset-resolver.ts` 按 `online`/`onlineRules` 统一回退 PRTS Wiki，`AudioController` 跨域失败自动标记域名 `blocked` 并降级 `<audio>`；② 本地预览 `server.mjs` 按需从 PRTS 拉取并原子缓存到 gitignored `reference/online_cache/`，同源返回解决 CORS |
| **本地预览剧本筛选与 PRTS 粘贴兼容** | 5,614 文件中 `info_briefs` 2,029 + 教学/短桩 598+ | 默认平铺排序充斥教程与短桩，难以快速定位主线大章；粘贴 PRTS Wiki 模板报错 | `/api/stories/list` 默认过滤战斗/教学短桩与 `info_briefs`，按「主线剧情（新章优先）→ SideStory → 故事集 → 干员密录」分组；`stripPrtsWikitextWrapper` 自动剥离 `{{剧情模拟器|...|文本数据=...}}` 外壳 |
