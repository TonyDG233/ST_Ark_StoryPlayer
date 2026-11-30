# 数据打标标准流程公式与试错避坑手册

> 适用范围：WSL2 数据打标与资产目录旁路全资产域（立绘实体、多形态、微表情、通用 NPC、背景、BGM、SFX、CG）。
> 口径真源：`docs/DATA_SCHEMAS.md`、`docs/specs/portrait_face_tagging_spec.md`、`docs/specs/ASSET_TAGGING_ROADMAP.md`。
> 定位：任何新批次/新资产域开工前**必读**，避免重复踩历史血坑。

---

## 1. 五步标准执行公式（强制）

从本阶段起，所有资产域的新增打标或大规模返工，一律严格按以下 5 步推进，**禁止跳过第 3 步试跑直接全量批跑**：

1. **步骤 1 · 主线契约对齐**：
   - 先只读核对主线消费侧（`src/core/data/catalogs.ts`、`scripts/build.mjs`、`reference/agent_bridge/mainline_status.md`）的精确键名、顶层结构与枚举；
   - 在 `docs/DATA_SCHEMAS.md` 冻结 Schema 后再写生成器与校验器，禁止先拍脑袋造字段再改主线。
2. **步骤 2 · 漏斗底数对账**：
   - 运行 `python3 scripts/python/tagging/build_coverage_dashboard.py` 生成全资产漏斗账本 `reference/tagging_tasks/reports/asset_coverage_dashboard.md`；
   - 核清「总资产数 → 已覆盖数 → 实际未覆盖/被过滤数及原因 → 低置信度待复核数」，绝不允许因漏扫单包、忽略 `online-only` 或忽略去重造成“账面 100% 实则漏一半”。
3. **步骤 3 · 局部试跑与可视化验收**：
   - 先抽样 **20–30 条高代表性/高反差/含已知踩坑案例**的样本做端到端局部试跑；
   - 视觉类必出高清去背并排/网格核验图，文本/音频类必出结构化对照表与剧本上下文摘录（上下文只落 `reference/tagging_tasks/**/prompts/`）；
   - **暂停交人工验收试跑结果**，确认无系统性偏差后方可放行。
4. **步骤 4 · 硬校验分批全量推进**：
   - 每子批先经独立校验脚本（Schema、枚举、互斥约束、防幻觉/防抄台词硬锁）100% PASS，再聚合入正式表；
   - 校验通过后补跑 TypeScript Zod 核验（`node --experimental-strip-types` 直接导入 `src/core/data/catalogs.ts`）+ 资产守卫（`node scripts/guard/check-assets.mjs`）+ Python 单测；
   - 确认无 `.git/index.lock` 后显式白名单 `git add` 提交。
5. **步骤 5 · 刷新透明账本与避坑录**：
   - 重跑 `build_coverage_dashboard.py` 刷新全资产漏斗，并更新 `reference/tagging_tasks/reports/pipeline_progress.json`；
   - 本批若暴露新缺陷，必须将「现象 / 根因 / 防呆代码或单测 / 后续铁律」补录到本文 §2，防止后续会话重蹈覆辙。

---

## 2. 历史血坑与硬防呆清单（按暴露顺序）

### 坑 1：整身差分误缩贴入 `faceRect`（面部失真/糊成马赛克）
- **现象**：部分立绘包（`isWholeBody=true` 或原图宽高 `≈ base > 512`）的差分图是整身立绘而非脸部贴片，旧合成器将其强行 `resize` 贴进 `faceRect`，导致脸部出现双头/鬼影/严重模糊。
- **根因**：未区分“脸部局部贴片”与“整身替换图”，直接按统一坐标贴图；且早期裁切窗口未设上限导致全图 clamp。
- **防呆代码与单测位置**：
  - `docs/DATA_SCHEMAS.md` §13.7（diffUnion 裁切防护与合成器静态断言）
  - `scripts/python/tagging/face_batches.py`、`scripts/python/tests/test_face_compositor.py`、`scripts/python/tests/test_face_crop_guard.py`
- **后续铁律**：整身差分只允许整身裁脸，禁止贴入 `faceRect`；单边超限（`>360` 或 `>0.45×主体高`）或格内脸短边 `<48px` 时直接 `blocked` 阻断，禁止送 VLM。

### 坑 2：立绘去背漏合 `[alpha]` 通道（黑底/白雾脏边/相似度失真）
- **现象**：明日方舟部分解包立绘采用 RGB 与独立 `[alpha].png` 分离存储；直接读取 RGB 图会出现纯黑背景或透明区域脏色块，既污染拼图观感，又导致像素比对失真。
- **根因**：读取立绘时未检查 `hub` 的 `alphaTex` 映射或未对有效不透明主体（`alpha > 96`）做紧裁。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/_compose_pose_grid.mjs`（实时加载 RGB + `[alpha]` 并合成至中灰棋盘底板）
  - `scripts/python/tagging/_compare_portraits.mjs`（按 `alpha > 96` 核心主体裁切后计算 `rgbNcc`/`rgbaNcc`/`normRgbMae`）
  - `scripts/python/tests/test_face_compositor.py`
- **后续铁律**：所有立绘拼图与像素比对必须显式合成 `[alpha]`；`alphaTex` 文件缺失或尺寸不符直接报错，严禁静默降级为无掩膜 RGB。

### 坑 3：`0.85` 置信度地板遮蔽“圆谎式自洽幻觉”（闭眼惊慌标成开心）
- **现象**：旧模型（`b3_s2` 时隙 `avg_4236_tmslot_1`）把明显闭眼惊慌、波浪颤嘴的差分误标为 `开心`，却同时在 `visualCue` 里编造“双眼弯弧、张嘴吐舌”并拉高 `confidence >= 0.85`，导致仅靠置信度阈值完全漏检。
- **根因**：单看文本自洽或置信度分数无法发现“看错图却编圆谎”的视觉幻觉；且把单信号虚报为高分多信号。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/audit_batch_quality.py`（语义矛盾、分布异常、弱证据审计）
  - `scripts/python/tagging/build_spotcheck_sheet.py`（高风险包可视化抽检对照图）
  - `docs/DATA_SCHEMAS.md` §13.3 / §13.7（按单 sprite 校验 `evidenceSource` 与置信度分段）
- **后续铁律**：任何批量表情结果交付前必跑 `audit_batch_quality.py` 并生成视觉抽检拼图人工过眼；严禁无多信号依据虚报 `≥ 0.85`。

### 坑 4：旧拼图误用 `g0 base` 导致从组（`$2`/`$3`）面部错位
- **现象**：多 group 立绘包（如 `$2` 换衣或武器变化组）若拼图时误把 `group 0` 的身体当成从组底图，会导致颈部断层、衣领穿帮或表情差分与从组状态不符。
- **根因**：早期脚本将每个包简化为单一底图，未按 `groupIndex` 独立取底图并校验差分序号结构对齐。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/apply_group_inheritance.py`、`scripts/python/tests/test_apply_group_inheritance.py`
  - `docs/DATA_SCHEMAS.md` §13.5（跨组继承按差分序号结构对齐判定，4D `state` 独立按组标注）
- **后续铁律**：面部继承严格要求 `base`/序号集合完全一致；四维状态（`outfit → prop → pose → sceneUsage → shortLabel`）永远按各自 `groupIndex` 独立渲染和标注。

### 坑 5：多包实体未视觉去重，AI 对同图冗余包硬编假服装名 + 多 `story_default` 冲突
- **现象**：苦艾 `char_405_absin_4`、贝娜 `avg_npc_151`、黑 `char_340_shwaz_2`、雪雉 `char_383_snsant_1` 与主包完全同图，却被 AI 硬编“白蓬裙蕾丝帽巨剪装”“火蓝之心透明外套泳装”；同时雪雉泳装 `avg_npc_1005_1`、黑源石尘装 `avg_npc_166` 盲目沿用 `early_npc`；克莱门莎 `avg_npc_1382_1` 与主包同时标 `story_default` 冲突。
- **根因**：仅凭包名猜差异，未先做像素去重；对 `early_npc` 与 `outfit_or_state` 边界缺乏硬约束；未校验同实体 `story_default` 唯一性。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/detect_visual_duplicates.py` + `_compare_portraits.mjs`（已检出 130 个 `visualDuplicateOf` 冗余包，主线 `scripts/build.mjs` 构建期自动过滤）
  - `scripts/python/tagging/aggregate_pose_batch.py`（`validate_character_states()` 3 条硬防呆）
  - `scripts/python/tests/test_pose_pipeline.py`（锁定 5 个基准实体回归测试）
- **后续铁律**：多包实体必先过自动视觉去重再进入形态标注；`visualDuplicateOf` 严禁标 `outfit_or_state` 且 `stateLabel` 必须为 `常规`；同实体至多 1 个有效 `story_default`。

### 坑 6：仅按「干员 `baseCharId` + 精确同名」聚实体，漏掉幼名/本名/称号/`?`尾缀跨名形态
- **现象**：真实内测中，小薇薇安娜 `avg_npc_1121_1`（名`薇薇安`）、烛骑士 `avg_npc_215_1` 未并入 `char_4098_vvana`（`薇薇安娜`），导致剧情切不出幼年/烛骑士立绘；羽毛笔本名 `avg_421_laplum_1`（`拉菲艾拉`）、苇草变体以及 7 个 `?` 尾缀包（`能天使?`/`德克萨斯?`/`阿米娅?` 等）均沦为孤立单包。
- **根因**：`build_character_catalog.py` 仅做严格同名归并，多形态批跑只扫 220 个多包实体，孤立单包直接漏网；另外若只靠名字模糊合并而不检查同屏共存，又会把姐妹/亲属/替身误合并。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/discover_cross_name_entities.py`（4 层发现 + `coOccursOnScreen` 同屏共存硬拦截，输出严格对齐 `character_entities.json` 的 `merges` 契约）
  - `scripts/python/tests/test_discover_cross_name_entities.py`
  - 主线合流点：`scripts/build.mjs`（仅消费 `character_entities.json` 的 `merges: [{ entityId, fromEntityId }]`，**不读** `packOverrides[id].entityId`）
- **后续铁律**：跨名合并候选必过 `coOccursOnScreen` 同屏共存扫描（`> 0` 标红拦截防误并）+ 去背左右拼图人工终审；落盘一律走 `merges` 而非 `packOverrides[id].entityId`，并同步补齐父实体本名/称号 `extraAliases`。

### 坑 7：常规主包仅标 `[常规]`，导致与异格/换装包的信息严重不对称
- **现象**：多形态干员的换装/异格包写明了详细外观与时期（如“火山旅梦橙点泳装”），但基础主包仅标孤零零的 `[常规]`，导致导演在需要确认“标准作战服/日常常服/特定时期着装”时缺乏外观锚点，容易误选带显著特征词的换装或异格包。
- **根因**：初期将 `stateLabel="常规"` 当默认兜底，未给高频多形态干员的基础包补写精炼着装/时期视觉锚点与本名别名。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/discover_cross_name_entities.py`（同步盘点高频多形态干员中仅标 `[常规]` 的基础包清单）
  - `data/overrides/character_states.json`（后续逐批补齐 `visualDiff` / 精炼 `stateLabel`）
- **后续铁律**：高频多形态角色的基础包应逐步补齐简洁着装/时期锚点（如 `罗德岛作战服·常态`、`维多利亚警校常服`），消除与异格/换装包的信息不对称。

### 坑 8：通用 NPC 缺乏结构化语义，导致群戏“全是空气人”
- **现象**：目录中 106 个原版 `generic` 包加上 420 条 AI 初稿标注的 `generic` 通用包，缺乏统一的地域、职业、性别、年龄与外观简述，导演写酒馆/战场/街市群戏时只能瞎猜或放弃给路人/士兵/村长配立绘。
- **根因**：通用 NPC 一直只有零散名字或 `archetypeTags`，没有结构化独立语义表供主线编入 `/catalog/generic_npcs.tsv`。
- **防呆代码与单测位置**：
  - `docs/DATA_SCHEMAS.md` §16（已冻结 `data/generated/generic_npc_semantics.json` 6 字段受控契约，地域兜底统一 `"通用"`，职业 12 枚举，动物/非人 `gender="unknown"` + `role="动物非人"`）
- **后续铁律**：通用 NPC 打标严格使用受控枚举与 15–30 字外观锚点，严禁自由发挥地域/职业空串、`"无"` 或 `"其他"`。

### 坑 9：BGM 仅暴露裸英文键名，导致导演盲选泛用曲目
- **现象**：内测中导演面对 `bgm_catalog.json` 里大量裸英文键名（295 首中仅 23 首有 `displayName`），只能盲抓 `ponder`、`nervous`、`suspenseful`、`faceoff` 等字面直白的泛用曲，或高频调用 `search_prts_wiki` 拖慢延迟，导致疗伤/温情/地域特色戏配乐单调错位。
- **根因**：未将 PRTS 曲名/活动 bank 与剧本高频出场章节、共现背景语义标签和演出氛围联合结构化。
- **防呆代码与单测位置**：
  - `docs/DATA_SCHEMAS.md` §15（已冻结 `data/generated/bgm_semantics.json` 契约）
  - `scripts/python/tagging/build_bgm_context.py`（联合提取上下文，严格隔离至 `reference/tagging_tasks/bgm/prompts/`）
  - `scripts/python/tagging/validate_bgm_results.py`、`scripts/python/tests/test_bgm_pipeline.py`
- **后续铁律**：BGM 语义必须结合官方元数据 + 剧本高频出场与共现背景语义综合判读，严禁望文生义，严禁把台词原句写入 `summary` 或 `keywords`。

### 坑 10：无 `chapters` 实证在 `stateLabel` 中硬写具体活动名或地域名（片面/臆造归属）
- **现象**：多形态角色立绘打标时，若模型或人工仅凭画面风格猜测、或只看到某个次要客串活动就在 `stateLabel` 中写死单一活动名或地域名（例如仅写某个客串 SideStory 而遗漏真正的主线高频出场章节，甚至臆造未出场活动），会误导世界书映射与导演选装判断。
- **根因**：标注 `stateLabel` 时未强约束先核对 `data/generated/character_catalog.json` 中该立绘包的真实 `chapters` 出场记录（经 `story_titles.py` 映射到官方章节/活动名）。
- **后续铁律**：**严禁在缺乏 `character_catalog.json` `chapters` 实证的情况下，于 `stateLabel` 中硬写具体活动名或地域名**；若同一立绘包横跨主线与活动出场，须优先标注真实高频主出场阶段或采用纯客观外观描述（如服饰/配饰/时期特征）。

### 坑 11：用无词边界正则/关键词模板脚本批跑语义表，引发大面积文案克隆与子串语义错配
- **现象**：初版 `data/generated/sfx_semantics.json`（`fb3fba6`）对 1,231 条 SFX 运行无词边界正则模板批处理，将 1,231 条强行压入仅 151 套文案（全局唯一率仅 31.8%，68.0% 落入 `≥5` 次克隆簇），并引发大量滑稽的子串误命中：如 `d_avg_climbmetalladder`（爬金属梯）与 `d_avg_chaoticfootstep_indoor`（室内杂乱脚步）共享「清晰脚步稳步行走」，`restAURAnt` 命中 `aura` 变成源石法术，`miCROWave`/`seWING` 变成异兽鸣叫，`lighTRAIN`/`CARdboard`/`CARtoon` 变成载具引擎，`airdefenSEAlert`/`SEAson` 变成海浪，`pierceCHEST` 变成木质家具，`sPOTlight` 变成杯盏，`WINDow` 变成旷野风声，`bICYcle` 变成寒冰碎裂，`bRAIN` 变成绵密雨声。
- **根因**：一是为了追求批跑速度用正则/关键词映射代替逐条语义理解；二是校验器 `validate_sfx_results.py` 仅查单条 6 字段格式，对跨条目文案克隆、假去重（只改 `nameZh` 照抄 `scenes`）与全局唯一率完全失明。
- **防呆代码与单测位置**：
  - `scripts/python/tagging/validate_sfx_results.py`（`validate_sfx_cloning()` 4 条硬门禁：单 `(nameZh+scenes)` `≤3`、单 `nameZh` `≤4`、单 `scenes` 组合 `≤3`、全量唯一率 `≥80%` 且 `≥5` 克隆簇为 `0` + 单句 `scene` 复用 `≥10` 次软告警）
  - `scripts/python/tests/test_sfx_pipeline.py`（`test_cloning_hard_gates_and_single_scene_warning`）
- **后续铁律**：**永久禁止使用任何无词边界正则/关键词模板脚本批量生成语义表**；所有全量语义表（SFX / CG / BGM / 背景等）必须结合物理指纹与剧本锚点逐条精标，并强制挂接跨条目文案去克隆唯一率硬门禁方可聚合落表。

---

## 3. 资产安全与双线隔离速查红线

- 剧本台词、活动梗概、在线临时图只允许落在 `reference/tagging_tasks/`（永不入库），任务完成后立即清理 `_tmp/`。
- `data/generated/*.json` 严格只存结构化无版权元数据，落表前必过对应校验器 + Zod（如适用）+ `node scripts/guard/check-assets.mjs`。
- 跨 OS 每次 `git` 写操作前必须检查 `test ! -e .git/index.lock` 且显式逐个指定白名单路径，严禁 `git add .` / `git add -A` / `git push`。
