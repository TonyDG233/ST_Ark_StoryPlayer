# 剧情资产管线规格（ASSET_PIPELINE_SPEC）

> 只读勘探报告。样本源：`reference/game_assets/`（7.68 GiB）。路径相对该目录；数字均为本机实测。
> 不含任何剧情文本、世界书正文或角色卡内容。基线：Unity 2021.3.39f1，资源版本 `26-09-13-15-28-10-30688348`（`0_demo_player/FINDINGS.md:5-7`）。
## 1. 结论摘要

1. **无需从零建映射。** 4 张寻址索引（9,311 + 5,142 + 2,820 + 150 条）已覆盖「逻辑路径 → 资源包 → path_id」；`3_ui_and_specs/` 另有 8 张机器可读规格表，其中 `char_sprite_hubs.json` 直接给出**立绘脸部贴片坐标**（1,814 键 / 2,088 组 / 14,107 sprite；本机 `characters/` 目录 1,808 包、远端 `character.json` 1,872 键——三套口径不对表，见 §5.2 脚注）。
2. **剧本是纯文本方括号 DSL，不需要解包器。** `1_stories/` 5,614 个 `.txt`（62.78 MiB）已是明文；3,344 个文件含指令，111.6 万行，约 45 个原语。
3. **`0_demo_player/demo/avg-player.js` 可直接复用**（377 行）：Hermite 求值、指令解析、双段 BGM、实测常量表齐备；缺的只是 15 → 45 的指令分支补齐。
4. **换脸有真坐标，但只覆盖一半。** `facePos/faceSize` 在 1,067/2,088 组（51.1%）有效（判据：`faceSize.x>0 且 y>0`，见 §5.2 脚注）；8,875 个 `(立绘包,#N$k)` sprite 级组合中 7,493 个（84.4%）有对应贴片。
5. **PNG→WebP 实测收益大**：6.63 GiB → q80 约 **0.79 GiB（-88%）**，q90 约 1.11 GiB（-83%）。
6. **音频全是 PCM WAV，724 MiB 不宜随包分发**；转 Opus 后约 55–60 MiB。无 loop 标记，循环靠 `_intro`+`_loop` 双文件。
7. **语义映射几乎不存在**：`avatar_*` 217 条只到英文别名，表情别名仅 83 包（4.6%），章节只编码在文件名里 → 需自建，但输入完备。
8. **可省掉的脚本**：AB 解包器（lz4ak/UnityPy）、Texture→PNG 导出器（已带 sha256 清单）、元数据结构猜测（379 个 MonoBehaviour / 402 个字段已给出）。**必须新写**：DSL 解析器、ID 归一器、WebP/Opus 转码器、索引生成器。
## 2. 资产总览表

| 目录 | 文件数 | 大小 | 格式 | 用途 | 可复用度 |
| --- | ---: | ---: | --- | --- | --- |
| `0_demo_player/` | 178 | 278.08 MiB | js/html/txt/png/wav | 原版演出参照 + 可运行 demo | **高** |
| `1_stories/` | 5,614 | 62.78 MiB | `.txt` 明文 DSL | 全量剧本 | **高** |
| `2_mappings/` | 4 | 2.83 MiB | JSON | 变量表 + 容器寻址 | **高** |
| `3_ui_and_specs/` | 54 | 12.50 MiB | JSON + otf + png | 布局/动画/特效/坐标 | **高** |
| `4_visual_assets/` | 20,933 | 6,787.67 MiB | PNG 20,920 + JSON | 立绘/背景/CG/特效 | **中**（需转码） |
| `5_audio/` | 1,325 | 724.17 MiB | WAV 1,323 + JSON | 剧情音效/对话音 | **中**（需转码） |

合计 28,108 文件 / 7,868 MiB。`4_visual_assets` 与 `5_audio` 的每个子目录都带 `_manifest.json`，字段
`{src, out, types, bundles, elapsed_sec, total_files, total_errors, entries[{bundle, count, errors[], files[{name, size, sha256}]}]}`
（`4_visual_assets/characters/_manifest.json` 4,817,807 B / 1,814 条 / `total_errors=0`）。**可直接当转码流水线的内容哈希底账。**
## 3. 已有映射资产清单（重点）

### 3.1 `2_mappings/story_variables.json` — 183,704 B / 2,820 条

字段仅两组：`key`（变量名，调用处带 `$` 前缀）+ `value`（路径或数值常量）。值类型 `str` 2,811 / `float` 7 / `int` 2。

- **2,318 条（82.2%）值是音频路径**（`Sound_Beta_2/...`）。
- key 前缀：`d_*` 1,263（音效）、`m_*` 254（BGM，`_loop` 154 / `_intro` 99）、`avatar_*` 217、`eb_*` 169、`e_*` 159、`p_*` 64。
- `avatar_*` 217 条值全形如 `<char|npc|system>_<号>_<缩写>`（例 `char_130_doberm`）→ 是**英文别名 → 角色 id**，不含中文名。
- 仅 2 条值含非 ASCII（`axia_name`、`nbs`），其余 99.9% 纯 ASCII，**可安全入库**。

### 3.2 其余三个索引

| 文件 | 大小 | 条目 | 字段 | 用途 |
| --- | ---: | ---: | --- | --- |
| `audio_container_index.json` | 2,094,860 B | 9,311 | `bundle` / `container_path` / `path_id` | 音效逻辑路径 → `.ab` + path_id（重抽时用） |
| `avg_container_index.json` | 661,747 B | 5,142 | `bundle` / `path_id` | `dyn/avg/...` 动画/材质/贴图寻址 |
| `anon_bundles_map.json` | 23,154 B | 150 | `internal_bundle_name` / `size` / `objects` | 溯源：`gamedata/story/*.ab` 藏在匿名 `.bin` 内 |

后两者与 `anon_bundles_map` 在素材已落盘的前提下**可跳过**。

### 3.3 语义映射现状（逐项回答）

| 需求 | 现状 | 覆盖 | 可直接转 `data/` |
| --- | --- | --- | --- |
| 角色名 ↔ 立绘 | 无中文名表；`avatar_*` 只到英文别名 | 217 | 否，需从 `[name="…"]` 反建 |
| 角色 ↔ 表情/差分 | `char_sprite_hubs.json` 的 `sprites[].sprite`（`N$1`）+ `alias` | 别名 431 sprite / 128 值 / **83 包（4.6%）** | 差分编号可，语义名抽稀 |
| 背景 ↔ 场景 id | 无表；id 即文件名 | 993 中 990（99.7%）有 PNG | 是（文件系统重建） |
| BGM ↔ 场景/情绪 | 无表；`m_*` 只是名→路径 | 297/299（见 §4.5 口径） | 否，情绪标签需自建 |
| 剧本 id ↔ 活动/章节 | 无表；编码在文件名 | 5,614 全部 | 是（正则解析） |

### 3.4 ID 命名规则与版本

- 立绘包：`avg_<号>_<缩写>_<形态>`；NPC `avg_npc_<号>_1`；旧式 `char_<号>_<缩写>` 混用，**存在大写变体**（`AVG_4081_WARMY_1`）→ 必须大小写折叠。
- 差分：脚本 `name="<base>#N"` ↔ 包内 `T_<N>_1.png` / `T_<N>_2.png`；`$k` 为二级变体。
- 背景：`bg_<语义>`、`<章节>_g<场景>_<语义>`；文件前缀 `S_`=sprite、`T_`=texture。
- 音频：`m_*`(BGM) / `d_*`(音效) / `d_amb_*`(环境) / `d_avg_*`(演出)。
- **所有 JSON 均无 schema/version 字段**，唯一版本线索是 `_manifest.json.src` 与文档里的版本串 → **自建索引必须带 `sourceVersion` + `generatedAt`**。
## 4. 剧情脚本格式与统计方案

### 4.1 资源事实

5,614 个 `.txt` / 62.78 MiB / 1,116,115 行。`activities/` 1,865（36.40 MiB）、`obt/` 1,720（26.06 MiB）、`info_briefs/` 2,029（0.32 MiB）。
单文件：min 16 B / p25 180 B / median 1,066 B / p75 23,921 B / max 96,871 B；<1 KiB 共 2,788（全是梗概）。
**3,344 个含指令**，2,270 个纯散文（`info_briefs`，无演出价值）。

### 4.2 格式

逐行文本；行内可含多个 `[Command(arg=value, ...)]`，标签后的同行文本属该行对白；无标签行即对白正文。`[name="<角色名>"]` 起行标记说话人（364,879 次，口径见 §4.5）。

```
[HEADER(key="<id>", is_skippable=true, fit_mode="BLACK_MASK")]
[Background(image="<bg_id>", screenadapt="coverall")]
[charslot(slot="l", name="<char_id>#N$k", duration=1.5)]
[name="<角色名A>"] <text>
[Predicate(references="1.1")] [Decision(option1="<text>", value1="1.1")]
```

- **指令名大小写混乱，必须折叠**：`Character` 102,025 / `character` 29,539；`Dialog` 43,635 / `dialog` 22,936；`delay` 38,567 / `Delay` 36,147。
- 参数为 `无引号数字 | "字符串" | true/false`；存在官方笔误 `blok`（=block）、`nameage`（=name），参考实现已处理（`avg-player.js:143-146`）。

### 4.3 指令原语清单（频次为全库普查；语义经参考实现交叉验证）

| 原语 | 次数 | 语义 |
| --- | ---: | --- |
| `name` | 364,879 | 说话人标记（同行文本为对白） |
| `charslot` | 195,773 | 立绘入槽：`slot=l/r/m`、`focus`、`duration` |
| `Character` | 131,564 | 兼容写法：`name/name2/focus/fadetime` |
| `delay` | 74,714 | 等待秒数 |
| `Blocker` | 72,227 | 全屏色块：`a/r/g/b/fadetime/block` |
| `Dialog` | 66,571 | 对话框显隐态 |
| `PlaySound` | 40,262 | 音效：`key/volume/loop/channel` |
| `Background` | 16,659 | 换背景：`image/screenadapt/fadetime/block` |
| `CameraShake` | 14,232 | 震屏：`xstrength/ystrength/vibrato/randomness/fadeout` |
| `stopmusic` | 10,316 | BGM 淡出停止 |
| `playMusic` | 8,671 | BGM：`intro/key/volume/crossfade/delay` |
| `Subtitle` | 8,100 | 自由字幕：`text/x/y/size/width/alignment/delay` |
| `Image` | 6,165 | 全屏插图：`image/screenadapt/fadetime` |
| `Sticker` | 5,844 | 屏幕贴纸：`id/multi/text/x/y` |
| `Predicate` | 5,576 | 分支条件，`references` 指向 Decision |
| `characteraction` | 4,636 | 立绘位移/缩放：`type/xpos/ypos/power/times` |
| `Decision` | 4,332 | 选项：`options/values` 或 `optionN/valueN` |
| `HEADER` | 3,182 | 剧本头：`is_skippable/is_autoable/is_tutorial/fit_mode` |
| `CameraEffect` | 2,097 | 相机后处理 |
| `PopupDialog` | 1,774 | 通讯浮窗：`dialogHead/dialogX/dialogY/protectTime` |
| `curtain` | 1,520 | 幕布擦除：`direction/fillfrom/fillto/fadetime/grad` |
| `ImageTween` | 1,350 | 插图补间 |
| `interlude` | 1,234 | 插画层叠弹出：`channel/slot/type/switch/maskid` |
| `Effect` | 1,035 | 粒子特效：`name/layer/x/y/rox/roy/roz` |
| `Battle.*` | 935 | 战斗联动（本播放器不解） |

未入表（各 < 3,500，均为音量/显隐/子指令）：`StopSound` 3,490、`multiline` 1,947、`musicvolume` 1,827、`Tutorial` 1,731、`bgeffect` 1,717、`SoundVolume` 1,584、`CharacterCutin` 652、`focusout` 638、`InputBlocker` 398、`end` 340、`BackgroundTween` 317、`Narration` 264、`animtext` 249、`withdraw` 248、`playanim` 242。

**参考实现只覆盖 15 个分支**（`0_demo_player/demo/index.html:774-805`：header/dialog/delay/background/backgroundtween/image/imagetween/character/blocker/camerashake/name/playmusic/stopmusic/playsound/text）+ predicate/decision 预处理（`:762`、`:766`）。按调用量约覆盖 55%。

### 4.4 离线统计方案（Python 3.11 + uv + pytest）

```text
scripts/python/build_index.py
  ├─ load_manifest()   # 13 份 _manifest.json → sha256 底账
  ├─ scan_stories()    # 流式逐文件；只产出统计量，不落文本
  │    parse_line()    # ^\[(\w+)(?:\((.*?)\))?\] + 大小写折叠 + blok/nameage 修正
  ├─ resolve_ids()     # char/bg/music 三表大小写折叠
  ├─ emit(data/*.json) # 见第 7 节
  └─ report()          # 覆盖率差异（缺包/缺贴片/缺音频）
```

可产出指标（均已在本机跑通，见附录）：

| 指标 | 实测（R2 复算） |
| --- | ---: |
| 说话人标记 `[name="…"]` 出现次数 | 364,879（宽松字面量 `[name="` 计 366,062） |
| 去重说话人名 | 6,972（折叠前 6,973，`lower` 折叠） |
| 立绘引用总次数 | 274,696（`name=` 217,702 + `Character.name2=` 56,994） |
| 去重立绘包 id | 1,680 实体（可解析 1,679，99.9%） |
| 去重 `(立绘包,#N$k)` sprite 组合 | 8,875（有同名 sprite 7,493，84.4%） |
| 去重 `(立绘包,#N)` 差分组合 | 8,024（去掉 `$k`，**不要与 8,875 混用**） |
| 去重背景 id | 993（有图 990，99.7%） |
| 去重 BGM key | 299（变量表命中 297，容器索引键命中 297，99.3%） |
| 去重特效名 | 244（仅 `Effect` 为 88） |
| 有立绘引用的剧本 | 2,083 / 5,614（有说话人标记 2,088） |

### 4.5 统计口径与误差（R2 复算）

样本范围：`reference/game_assets/1_stories/` 全部 **5,614** 个 `.txt`（62.78 MiB），UTF-8 逐文件全文读取；不跳过任何子目录、不按大小预过滤。正则均为大小写敏感的字面量匹配；下文「折叠」一律指 `lower-case`（Unicode 默认小写映射，不做 NFKC、不做变体归一）。

| 指标 | 正则 / 过滤 | 去重维度 | 实测 | 与旧值差异 |
| --- | --- | --- | ---: | --- |
| 说话人标记次数 | `\[name="([^"]*)"\]`（捕获组；空值 81 次） | 不折叠 | 364,879 | 旧 366,084（−0.33%，标签内空格/引号变体） |
| 去重说话人名 | 同上捕获组 | 名字 `lower` 折叠 | 6,972（折叠前 6,973） | 新增指标 |
| 立绘引用次数 | `charslot`/`Character`/`character` 参数内的 `name="…"` 与 `Character.name2="…"` | 不折叠 | 274,696 | 旧 217,355（仅 `name=`，+0.16%） |
| 去重立绘包 id | 同上值取 `#`、`$` 之前的前缀 | 前缀 `lower` 折叠，剔除 4 个非 id 词法值（空串 / `left` / `greenscreen_*`） | 1,680 | 旧 1,565（判据未注明，已废弃） |
| `(立绘包,#N$k)` sprite 组合 | 同上值，保留 `$k` | `(前缀, #N$k)` 折叠 | 8,875 | 旧 8,888 / 7,244（−0.15% / +3.4%） |
| `(立绘包,#N)` 差分组合 | 同上值，去掉 `$k` | `(前缀, #N)` 折叠 | 8,024 | 新增；旧 8,888 实为 sprite 口径 |
| 背景 id | `\[Background\(…image="…"…\)\]` | id `lower` 折叠 | 993 | 一致 |
| BGM key | `\[playMusic\(…key="…"…\)\]`，先去 `$` 前缀，再查 `2_mappings/story_variables.json` | key `lower` 折叠 | 299（表内 297） | 旧 309 / 308（−3.3% / −3.6%） |
| 特效名 | `Effect` 与 `bgeffect` 参数内 `name="…"` 的并集 | 名 `lower` 折叠 | 244 | 旧 248（−1.6%） |
| 有立绘引用的剧本 | ≥1 个 `charslot`/`Character`/`character` | 文件级 | 2,083 | 旧 2,024（+2.9%） |
| 脚本总行数 | `ReadAllLines`（末行无换行不计） | — | 1,116,115 | 含换行符计数 1,116,738，Δ623 |

口径备注：
- **「可解析到容器索引」的口径**：299 个 BGM key 中，去掉 `$` 前缀后能在 `story_variables.json` 命中 297 个；这 297 条的值转小写后全部能在 `audio_container_index.json` 的键中找到（297/299 = 99.3%）；未命中的 2 个分别是 1 条原始路径字面量与 1 个缺失 `$` 变量。
- **sprite 数 ≠ 组数 ≠ 包数**：`char_sprite_hubs.json` 为 1,814 键 / 2,088 组 / 14,107 sprite；本机 `characters/` 目录 1,808 包；远端 `character.json` 1,872 键。三个数字分属不同资源域或层级，禁止互换。
- **误差声明**：±5% 内视为与旧值同口径；超出者为判据差异而非语料变化，已逐行注明。复算脚本（Python 3.11，临时目录，不入库）：

```powershell
python $env:TEMP\story_stats.py   # 遍历 5,614 txt，输出上表全部计数
```

**回放兼容性回归样本规则**：① 仅含 `HEADER/Background/charslot/name/Dialog/delay/Blocker/playMusic/playSound/stopmusic`；② 无 `Predicate/Decision`；③ < 8 KiB；④ 引用的角色与背景 100% 可解析。按此可筛出约 300–600 个用例，无需人工标注。

**语料双轨（与 `AGENTS.md` 资产零泄露红线一致）**：真实剧本只用于**本地一次性回归** —— 语料留在 `reference/`、脚本与结果哈希可入库、产物写系统临时目录；**不落仓库、不进 CI**。入库夹具仅限 `tests/fixtures/synthetic/` 下代码生成数据，CI 只跑 synthetic 子集。

## 5. 视觉资源格式与精简管线

### 5.1 目录与尺寸（PNG IHDR 偏移 **16–23**，宽高各 4 字节大端）

| 目录 | 文件数 | MiB | 主尺寸（样本口径） |
| --- | ---: | ---: | --- |
| `characters/` | 16,804 | 2,625.4 | 身体 1024×1024（1,243/1,808 包）；贴片 128×128（7,944）、256×256（2,687）、64×64（718） |
| `bg/` | 986 | 809.4 | 1024×576（78/80） |
| `imgs/` | 1,625 | 2,837.2 | 1600×900（73/80） |
| `images/` | 141 | 314.2 | 1600×900（80/80） |
| `backgrounds/` | 71 | 62.0 | 1024×576（58/70）、1280×720（12/70） |
| `items/` | 141 | 52.7 | 混排 500×500 / 1280×720 / 1600×900 |
| `animatedkv/` | 134 | 49.0 | 1560×960 / 1708×960 / 1280×720 |
| `effects/` | 786 | 30.8 | 128 / 256 / 512 |
| `fx/` | 232 | 7.0 | 128×128 |
| `animatetext/` | 8 | 0.03 | 小尺寸九宫格件 |
| `spellsticker/` | 5 | 0.1 | 220×60 / 512×128 |

全为 RGBA PNG；**无 WebP/AVIF**（扩展名普查：png 20,920 / json 13）。

### 5.2 四个明确回答

1. **是否分层？是，两种方案并存。**
   A（862/1,814 键，47.5%；本机已落盘 858/1,808 包，同为 47.5%）：`T_<base>_<形态>.png` 整身 + `T_<N>_1/2.png` 小贴片（128/256），配 `facePos/faceSize`。判据 = 该包至少 1 个组的 `faceSize.x>0 且 y>0`；**注意**全部 1,814 键都登记了 `isWholeBody=false` 贴片，该字段不能区分 A/B（旧稿 839/1,808 判据不可复现，R2 已废弃）。
   B（其余 952 包，52.5%）：只有 `T_<base>_<k>.png` 整身变体（k=1..12；`char_002_amiya_1` 有 22 个文件），差分即换整图。
   另有 1,049/1,808 包带 `[alpha].png` 独立 alpha（RGB/A 双通道合成，见 `avg_playback_spec.json` 的 `channel_compositor`）。
2. **有换脸对齐信息，覆盖 51.1%（组口径）/ 47.5%（包口径）。** `char_sprite_hubs.json`：1,814 键 / 2,088 组 / 14,107 sprite；判据 `faceSize.x>0 且 faceSize.y>0` → **1,067 组有效（51.1%）**，其余 1,021 组（48.9%）的 `faceSize` 为 0，视为无贴片；按包去重 **862/1,814 包**至少 1 个有效组（47.5%）。`facePos.x ∈ [-1, 1070]`、`facePos.y ∈ [-1, 730]`、`faceSize.x ∈ [0, 356]`、`faceSize.y ∈ [0, 433]`，与 1024×1024 容器同坐标系（`avg_playback_spec.json` → `character_slot.container`）。
3. **背景 1024×576**（少量 1280×720）；**CG/插图 1600×900**；全 RGBA PNG，无压缩变体。
4. **无 WebP/AVIF**：转码是纯增量工作。

> **§5.2 脚注（可复算口径）**：JSON 路径 `reference/game_assets/3_ui_and_specs/char_sprite_hubs.json`；判定字段 `groups[].faceSize.x/.y`（同时 >0 才算「有效换脸坐标」）；去重维度分三种 —— **组**（`groups[]` 元素，2,088）、**包**（顶层键，1,814）、**sprite**（`groups[].sprites[]`，14,107）。三者不可混用。`facePos` 不能当判据：`facePos.x != 0` 的组有 2,048 个，包含大量无贴片组。复算命令：

```powershell
python $env:TEMP\face_stats.py   # 逐包遍历 groups[]，统计 faceSize 有效组/包与 sprite 数
```

### 5.3 PNG→WebP 实测与体积预估（Pillow 11.3.0，`method=4`，每类 6 样本）

| 类别 | PNG 均值 | q80 | q80 比率 | q90 比率 |
| --- | ---: | ---: | ---: | ---: |
| 立绘身体 | 665,421 B | 99,642 B | 15.0% | 19.7% |
| 立绘贴片 | 56,638 B | 8,844 B | 15.6% | 21.2% |
| 背景 | 861,784 B | 77,141 B | **9.0%** | 13.2% |
| CG | 2,417,989 B | 234,321 B | **9.7%** | 14.9% |
| 插图 | 1,879,944 B | 188,593 B | 10.0% | 15.9% |
| 特效贴图 | 27,681 B | 7,141 B | 25.8% | 31.9% |
| 道具图 | 138,552 B | 17,813 B | 12.9% | 15.9% |

按实测比率 × 各目录实际体积外推（**估算**）：q80 → **约 806 MiB（-88%）**；q90 → **约 1,135 MiB（-83%）**。

**结论**：管线可行。立绘带 alpha 且大面积平滑渐变，q80 可能在描边处色带 → 建议**立绘/UI 走 q90 并保留 `[alpha]` 分离，背景/CG 走 q80**。差分裁切方面 A 方案可按 `facePos/faceSize` **运行时裁切**，不必预生成裁切文件（省存储与维护）。
## 6. 音频资源结论

- 1,325 文件 / 724.17 MiB：`avg_sfx/`（60 个 `avg_se_0..59`，1,319 个 `.wav`，713.8 MiB）、`dialog/`（4 个，10.4 MiB）。
- 格式：**全 PCM WAV**，16-bit、44.1 或 48 kHz、单/双声道，码率 705.6 / 1,411.2 / 1,536 kbps；**无 ogg/mp3**。
- 命名：`d_amb_*`（环境）、`d_avg_*`（演出）、`d_avg_ekg_loop`/`d_avg_radio`（对话层）。
- 索引：`5_audio/*/_manifest.json` 给 `{bundle, files[{name,size,sha256}]}`；逻辑 key → 路径靠 `story_variables.json`（`d_*` 1,263、`m_*` 254）。**BGM 本体不在此目录**（属通用 `audio/` 包），需按 `audio_container_index.json` 另抽——当前资产包最大缺口。
- 循环点：抽检 40 个 WAV **无 `smpl`/`cue` 块**；循环靠双文件约定（`_intro` 99 条 / `_loop` 154 条成对）。播放器只需「intro 播完接 loop 循环」。
- **转码结论：需要，但为体积而非兼容性**（WAV 浏览器可播）。建议 SFX/对话转 Opus（48 kbps 单声道 / 64 kbps 立体声，`.ogg`），估算 724 MiB → **约 55–60 MiB**；BGM 按需拉取，不参与离线转码。
## 7. `data/` 输出索引 Schema 草案

> 红线：`data/` **只放索引，不放剧情文本**；所有 `text` 值一律不落盘。

```jsonc
// data/characters.json
{ "sourceVersion": "26-09-13-...", "generatedAt": "<iso8601>", "items": [{
    "id": "avg_003_kalts_1",                 // string，小写规范形
    "aliases": ["AVG_003_KALTS_1"],          // string[]，大小写/旧式变体
    "displayName": null,                     // string|null，不落盘，运行时从标注取
    "bundle": "characters/avg_003_kalts_1",
    "body": { "file": "T_..._1.png", "w": 1280, "h": 1280, "alphaFile": "string|null" },
    "bodyVariants": [{ "k": 2, "file": "<string>", "alphaFile": null }],
    "patches": [{ "n": 1, "sub": 1, "file": "T_1_1.png", "w": 256, "h": 256,
                  "facePos": { "x": 551.0, "y": 62.0 },
                  "faceSize": { "x": 136.0, "y": 181.0 },
                  "alias": "normal|null", "isWholeBody": false }],
    "hasFaceRig": true                       // boolean，facePos 是否有效
  }] }

// data/backgrounds.json（cgs/items/effects 同构）
{ "items": [{ "id": "29_g5_laboratory", "file": "S_29_g5_laboratory.png",
              "w": 1024, "h": 576, "dir": "bg", "kind": "bg", "aliases": [] }] }

// data/audio.json
{ "items": [{ "key": "m_dia_street", "kind": "bgm",          // bgm|sfx|dialog|ambient
              "intro": "m_dia_street_intro", "loop": "m_dia_street_loop",
              "files": { "loop": "audio/<slug>.opus" },
              "bytes": 384000, "durationSec": 48.0,
              "loopMode": "intro-then-loop",                 // none|intro-then-loop|file-loop
              "origin": { "container": "audio/<x>.ab", "pathId": 0 } }] }

// data/stories.json
{ "items": [{ "id": "level_act12side_01_beg",
              "kind": "side",            // main|side|mini|st|rogue|training|record|chat|brief
              "activity": "act12side", "chapter": 1, "section": "beg",
              "file": "1_stories/activities/level_act12side_01_beg.txt",
              "bytes": 33121, "lines": 640,
              "stats": { "charIds": ["<id>"], "bgIds": ["<id>"], "musicKeys": ["<key>"],
                         "commands": { "charslot": 12, "Background": 3 } },
              "playable": true }] }      // 无 Battle.*/Tutorial 即可回放
```

文件超 5 MiB 时按首字母分桶，另附 `byId` 侧车 `Map<string, item>`。
## 8. Phase 3 离线脚本任务拆解（按依赖排序）

| # | 任务 | 依赖 | 必要性 | 验收 |
| --- | --- | --- | --- | --- |
| 1 | `scan_manifest.py`：13 份 `_manifest.json` → sha256 底账 | 无 | **必须** | 20,933+1,325 条对账 0 差异 |
| 2 | `dsl_parser.py`：方括号解析（大小写折叠 + blok/nameage） | 无 | **必须** | 1,116,115 行 0 异常，3,344 文件全覆盖 |
| 3 | `id_resolver.py`：char/bg/music 三表折叠解析 | 1,2 | **必须** | 99.9% / 99.7% / 99.3% |
| 4 | `char_index.py`：文件系统 + `char_sprite_hubs.json` → `characters.json` | 1,3 | **必须** | 1,808 包全量，`hasFaceRig` 包 47.5%（组 51.1%） |
| 5 | `media_index.py`：bg/cg/items/effects 索引 | 1 | **必须** | 990/993 背景命中 |
| 6 | `audio_index.py`：`story_variables` + `5_audio` → `audio.json` | 1,3 | **必须** | 297/299 BGM key 命中（容器索引键） |
| 7 | `story_meta.py`：文件名分类 + 指令普查 → `stories.json` | 2 | **必须** | 5,614 条均有 `kind` |
| 8 | `png2webp.py`：分块转码（立绘 q90 / 背景 CG q80），跳过已存在 | 1 | **必须** | sha256 对账 + 总体积 ≤ 1.2 GiB |
| 9 | `audio2opus.py`：SFX/对话转 Opus | 1 | **必须** | ≤ 60 MiB，时长误差 < 10 ms |
| 10 | `subset_picker.py`：按 4.4 规则挑回归样本 | 2,3 | 必须（测试） | ≥ 300 个短剧本 |
| 11 | `rebuild_container_index.py`：从 `.ab` 重抽缺失件（BGM） | 无 | **条件必须** | 仅当确认 BGM 未落盘 |
| 12~14 | `effects_specs.py` / `ui_atlas.py` / `materials_probe.py` | 1 | **可跳过** | 特效退化、九宫格、focus 变暗先用近似 |

关键顺序：**1→2→3→{4,5,6,7}→8→9→10**；第 11 项决定 BGM 是否需二次解包，建议首周确认。
## 9. 未解问题（需用户确认）

1. **资产分发形态**：扩展打包上限 / 首启下载 / CDN？直接决定第 8、9 项的体积阈值（6.63 GiB 视觉 + 724 MiB 音频不可能随包）。
2. **复刻精度目标**：只要「能按剧本演出」（15 原语够）还是要 1:1（需 379 组 `avg_ui_params` + il2cpp 常量 + focus/shake 语义）。
3. **BGM 本体缺口**：`5_audio/` 仅 SFX 与对话音；BGM 若未导出，第 11 项转为必须。
4. **官方文本许可**：是否需内置剧本正文？若需要则与「`data/` 不得含原文」冲突，建议只内置指令流、不含 `text`。
5. **`$k` 语义**：`#N$2` 的 `$k` 是二级表情还是阴影/变体层，仅能从 `T_N_2.png` 推测，无权威定义。
6. **三处参数需动态实测**（`0_demo_player/PARAMS.md:280-283`）：打字机每字间隔、focus 变暗色值、CameraShake 强度基准——静态资源已确认查不到。
## 10. 附录：抽样命令与样本清单（不含素材内容）

```powershell
# 顶层规模 / 扩展名分布（只读）
Get-ChildItem -LiteralPath <REF> -Directory | ForEach-Object {
  $s = Get-ChildItem -LiteralPath $_.FullName -Recurse -File | Measure-Object Length -Sum
  "$($_.Name) $($s.Count) $($s.Sum)" }
Get-ChildItem -LiteralPath <REF>\1_stories -Recurse -File | Group-Object Extension |
  ForEach-Object { $s=$_.Group|Measure-Object Length -Sum; "{0} {1} {2}" -f $_.Name,$_.Count,$s.Sum }

# JSON/二进制结构探针（Python 3.11，脚本落在 %TEMP%\kilo\，不进仓库）
python probe_maps2.py probe_specs.py probe_detail.py probe_stories.py
python probe_vis2.py probe_chars.py probe_final2.py probe_ids2.py probe_expr.py probe_webp.py
```

| 对象 | 抽样方式 | 样本量 |
| --- | --- | --- |
| `1_stories` | 按目录分层、按大小分位抽 12 个，读前 40 行并脱敏 | 12 |
| `2_mappings` | 4 个 JSON 全量结构解析（不打印正文） | 4/4 |
| `3_ui_and_specs` | 8 个 JSON 全量结构解析 | 8/8 |
| `4_visual_assets` | 每目录 2 bundle、≤5 PNG 读 IHDR；全库 80 包尺寸普查 | 11 目录 / 122 PNG |
| `4_visual_assets/characters` | 1,808 包全量文件名扫描（只读目录名 + 尺寸），6 包逐文件展开 | 1,808 |
| `5_audio` | 每目录 2 bundle、5 WAV 读 `fmt `；40 个扫 `smpl` | 13 WAV / 40 扫描 |
| `0_demo_player` | `avg-player.js`、`index.html`、`FINDINGS.md`、`PARAMS.md` 全文；`HANDOFF.md` 前 120 行 | 5 |
| PNG→WebP | 每类 6 个样本真实转码比体积 | 42 |

方法备注：PNG 尺寸取自 IHDR 偏移 **16–23**（非 24–31）；WAV 参数取自 `fmt ` 块；编码问题已排除——`story_variables.json` 除 2 个值外全 ASCII，`axia_name` 经码点核验为正常中文（U+5C0F 等），早期乱码仅为终端 GBK 显示所致。

> 许可：CC BY-NC-SA 4.0（`docs/` 统一）；本文不含任何官方剧情/世界书正文、真实条目名或绝对本机路径。
> 修订：R2（2026-11-23），依据 REV-PHASE2-RESEARCH.md
