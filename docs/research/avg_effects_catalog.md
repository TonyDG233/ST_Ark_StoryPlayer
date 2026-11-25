# AVG 粒子与屏幕特效（`bgeffect` / `effect`）全语料摸底与程序化分类表（脱敏）

> 许可：CC BY-NC-SA 4.0（`docs/` 统一）。
> 本文基于 `reference/game_assets/1_stories/**/*.txt`（5,614 份脚本）全量统计与 `reference/prts-widgets/`、`reference/game_assets/4_visual_assets/effects/` 只读排查整理；不含任何官方剧情正文或本机绝对路径。

---

## 1. 全语料调用规模与参数统计

### 1.1 `bgeffect`（持续型背景/氛围特效）

- **总调用次数**：**1,737 次**（覆盖 433 份剧本）
  - 清除调用（无 `name` 或 `name=""`）：**832 次**
  - 具名启用调用：**905 次**（去重共 **159** 个唯一 `name`）
- **高频参数频次**：`layer` (1,004)、`name` (905)、`fadetime` (148)、`fade` (114)、`x` (89)、`y` (79)、`flip` (36)、`yto` (15)、`movetime` (15)、`xto` (14)、`delay` (6)、`duration` (4)、`block` (4)、`loop` (3)。

### 1.2 `effect`（瞬时打击/光效/表情符号特效）

- **总调用次数**：**1,092 次**（覆盖 255 份剧本）
  - 清除调用：**1 次**
  - 具名触发调用：**1,091 次**（去重共 **89** 个唯一 `name`）
- **高频参数频次**：`name` (1,091)、`layer` (1,065)、`x` (686)、`y` (628)、`roy` (437)、`roz` (414)、`rox` (407)、`delay` (136)、`z` (11)、`flip` (5)、`yscale` (5)。

### 1.3 真源线索排查结论

- **PRTS Widget（`reference/prts-widgets/`）**：其 Web 端 `StoryPlayer` 未实现 `bgeffect` / `effect` 的 Unity ParticleSystem 渲染，仅实现了 `CameraEffect`（灰度/反色）与 `Focusout`（模糊）。
- **解包素材（`reference/game_assets/4_visual_assets/effects/`）**：存在 156 个 Unity 特效 Prefab 纹理包（粒子贴图集），但其行为逻辑依赖 Unity `ParticleSystem` 曲线与自定义 Shader；因此在浏览器零第三方依赖环境下，采用**轻量 Canvas 2D 程序化粒子引擎（`src/ui/effects.ts`）**按高频原型聚类近似还原是最优工程路线。

---

## 2. 14 类程序化视觉原型与语料覆盖映射

`src/ui/effects.ts` 的 `classifyEffectArchetype(name)` 将 248 个去重名称中的高频项归类为 **14 类程序化视觉原型**（含色彩/强度子变体），覆盖全部具名 `bgeffect` 调用的 **80%+** 与具名 `effect` 调用的 **85%+**；未命中冷门专属 Prefab 优雅记录结构化 `info` 诊断，绝不阻断播放。

| 序号 | 原型键 (`archetype`) | 类型 | 代表高频 `name`（含频次） | Canvas 2D 程序化视觉方案 |
| --- | --- | --- | --- | --- |
| 1 | `glitch` | 持续 | `$eb_signalInterference` (48)、`$eb_tvnoise` (22)、`$eb_hyper` (10) | 水平 RGB 扫描线错位条纹 + 青/品红信号噪点块 |
| 2 | `eyelid` | 持续 | `$eb_dim_openeye` (47)、`$eb_dim_closeeye` (17) | 上下柔和弧形暗边眼睑遮罩（睁眼/闭眼景框） |
| 3 | `embers` | 持续 | `$eb_burn` (35)、`$eb_deathburning` (14)、`$eb_scorchedearth` (10)、`$eb_purple_fire` | 底部热浪辉光 + 上升摇曳的橙红/紫焰火星余烬 |
| 4 | `snow` | 持续 | `$eb_blizzard` (32)、`$eb_lightsnow` (16)、`$eb_snowpowder` (8)、`$eb_snow` (7) | 分层大小雪花粒子（暴风雪大斜角高速 / 轻雪缓飘） |
| 5 | `smoke` | 持续 | `$eb_smoke_01` (25)、`$eb_smog` (22)、`$eb_blacksmoke_01` (20)、`$eb_cnclouds` (18)、`$eb_steamrelease` (9) | 多层径向渐变半透明烟雾/薄雾/黑烟缓慢漂移 |
| 6 | `rain` | 持续 | `$eb_rain` (22)、`$e_shuihua` (11) | 高速斜向细雨丝 + 底部轻微水花涟漪 |
| 7 | `speedline` | 持续 | `$eb_speedline` (19) | 画面四周向中心收敛的漫画放射状速度线 |
| 8 | `dust` | 持续/瞬时 | `$eb_dust_01` (18)、`$eb_sand02` (18)、`$eb_wind` (16)、`$eb_sand` (11)、`$e_sandfall_01` (25)、`$e_dust_step` (9) | 暖金/沙褐色漂浮尘粒 + 横向风沙流线 |
| 9 | `light` | 持续 | `$eb_spotlight` (18)、`$eb_spotlight_02` (12)、`$eb_light` (12)、`$eb_sunlight_l` (11)、`$eb_sunlight_r` (9)、`$eb_golden_ray` (8) | 体积感斜向光束/舞台聚光锥 + 浮尘光斑 |
| 10 | `mask` | 持续 | `$eb_whitemask` (12)、`$eb_blackmask` (12)、`$e_whitemask` | 柔和白雾/暗幕边缘氛围渐变 |
| 11 | `spark` | 瞬时 | `$e_spark_01_mid` (172)、`$e_spark_02_mid` (125)、`$e_spark_01_large` (83)、`$e_spark_02_large` (28)、`$e_fist_01` (16)、`$e_fist_hit_01` (13) | 坐标 `(x, y)` 爆裂星芒核心 + 放射状高速火花 |
| 12 | `slash` | 瞬时 | `$e_bladeline_01_large` (95)、`$e_slash_01_l` (40)、`$e_bladeline_red` (35)、`$e_slash_02_l` (32)、`$e_slash_cross` (28)、`$e_goldenslash_hit` (12)、`$eb_daoguang_blue` (11) | 锐利发光刀光轨迹（白青/猩红/鎏金/湛蓝）+ 十字交叉斩击闪光 + 方向性 `roz` 旋转 |
| 13 | `magic` | 瞬时 | `$e_magic_fire_01` (44)、`$e_amiya_atk_01` (20)、`$e_vanish` (16)、`$e_anti_originiumarts` (7)、`$e_magic_lightning_01` | 源石技艺能量环、锯齿雷电弧、火焰冲击波与暗青源石菱片 |
| 14 | `emoji` | 瞬时 | `$e_emoji_proud` (11)、`$e_emoji_question` (9)、`$e_emoji_blackline` (9)、`$e_emoji_kira` (5) | 轻量矢量情绪符号（`?`、星光 `✦`、黑线、闪亮光环） |

---

## 3. 图层与生命周期规范

- **双画布严格分层（均位于 `.ark-sp-camera` 内层，随镜头震屏/滤镜联动，绝不遮挡 `.ark-sp-skin` HUD 与对白）**：
  - `.ark-sp-fx-bg`（`z-index: 8`）：位于背景/大背景之上、立绘四槽之下，承载 `bgeffect`（`layer <= 1` 或默认）。
  - `.ark-sp-fx-fg`（`z-index: 26`）：位于立绘四槽之上、前景 CG 与 UI 之下，承载 `effect` 及 `layer >= 2` 的前景 `bgeffect`。
- **清理与快照**：空 `[bgeffect]` 清除对应/全部持续背景特效；`skip()` / `prev()` / LOG 快照回跳时仅恢复快照内仍存活的持续 `bgeffect`，不重放过往一次性打击 `effect`。
- **确定性截屏态**：`instant` 或 `prefers-reduced-motion` 下以确定性随机种子绘制固定中段帧（`t = 0.45s`），保障 Playwright 实拍稳定可复验。
