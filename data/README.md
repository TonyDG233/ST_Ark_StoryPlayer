# data/（机器派生索引目录）

本目录只存放 Phase 2 离线管线与人工校对台产出的**纯文本派生数据**。

## 许可

本目录内容适用 **CC BY-NC-SA 4.0**（全文见仓库根目录 [`LICENSE-DATA`](../LICENSE-DATA)）。

## 允许内容

- 剧情节点 ID、素材引用路径、映射关系、统计量、坐标、情绪标签等可复现的派生 JSON。
- `data/overrides/`：人工校对补丁（例如 `character_names.json`、`character_entities.json`），在索引合并/目录生成中优先级最高。
- `data/generated/`：管线自动生成的**正式派生索引**（默认由脚本写入，人工不直接编辑）。
- `data/checks/`：在线寻址实测证据与缺包清单等**核对报告**，只作追溯与回归依据，不进入正式索引。

## 强制红线

- **单文件 ≤ 5 MB**（`data/generated/` 生成表除外，不设 5 MB 上限）；其余 `data/` 超限必须拆分或改存 `reference/tagging_tasks/`（不入库）。
- **零正文**：不得出现剧情台词、旁白、角色卡字段（`first_mes`、`character_book`、`alternate_greetings` 等）。
- **零图片 / 零音频 / 零视频 / 零打包二进制**：本目录只允许 `.json`（以及 `.gitkeep`、说明用 `.md`）。
- **零绝对路径**：不得写入 `C:\...`、`/home/...`、`file://` 等本机路径。
- 不得写入任何官方美术、音频、剧情原文或第三方角色卡/解包产物。

## 格式约定

- `data/generated/*.json` 一律**多行**输出（`indent=2`、UTF-8、末尾换行），禁止单行压缩；除 `character_catalog.characters`（按干员 `sortIndex`/NPC 名字固定顺序）外键排序。
- `data/generated/` 生成表允许超过 5 MB；不为体积裁剪字段，也不使用 `indent=1` 回退。

## 白名单与登记

`.gitignore` 仅放行以下路径，其余 `data/**` 一律忽略：

```
/data/**
!/data/.gitkeep
!/data/README.md
!/data/overrides/
!/data/overrides/**
!/data/generated/
!/data/generated/**
!/data/checks/
!/data/checks/**
```

新增可入库文件时，必须：

1. 在 `.gitignore` 中为该文件或目录补充 `!` 放行规则；
2. 在本文件登记文件名、用途、生成脚本与复现命令；
3. 运行 `pnpm guard`，确认 `data/**` 扩展名、体积、角色卡字段三项检查通过。

## 已登记文件

| 路径 | 用途 | 生成方式 |
| --- | --- | --- |
| `overrides/characters.override.json` | 校对台人工情绪标签补丁 | `node scripts/calibrator/serve.mjs` 页面保存 |
| `overrides/character_entities.json` | 实体归并人工补丁（空模板由脚本首次运行时创建，已有内容永不覆盖）。`merges`/`splits` 条目形如 `{"entityId": "...", "canonicalName": "...", "packs": ["..."]}`，也可用 `{"entityId": "...", "fromEntityId": "npc:阿米娅"}` 整实体并入（按默认归并结果解析，可与自动同名归并叠加且幂等）；`packOverrides` 形如 `{"<packId>": {"entityId": "...", "canonicalName": "...", "isGenericNpc": false}}`。用于处理同名不同人或跨包同人合并 | `build_character_catalog.py` 首次运行自动写空模板；人工按需编辑 |
| `overrides/character_names.json` | 人工核名补丁（最高优先级）：`{"schemaVersion":1,"names":{"<packId>":{"name?","extraAliases":[],"archetypeTags":[],"generic?":bool,"source","confidence","url?"}},"uncertain":[...]}`。具名角色写 `name` + 真名/代号别称；高频复用通用立绘写 `generic:true` + `archetypeTags` 且不写 `name`；无法确认的包只进 `uncertain[]`。`build_character_catalog.py` 默认读取该文件（`--name-overrides` 可改路径）并写入 `character_catalog.json` | 人工编辑 |
| `generated/portrait_layouts.json` | 全量立绘布局真值表：1,807 个本地包的 14,059 个 sprite + 58 个 PRTS 独有包（合计 1,865 包 / 14,500 个 sprite）。舞台几何优先取 PRTS `pos/size`（`width=size.x`、`height=size.y`、`left=pos.x-size.x/2`、`top=720-pos.y-size.y/2`），仅在包缺 `pos/size` 时用 bbox×K 兜底；`facePos/faceSize` 是基体贴图自身像素坐标，1:1 写入且只挂到每个 group 的基体（1,063 个），表情贴片 `face:null`；`bbox/bboxNorm` 仅作诊断。每包带 `onlineBase`、每 sprite 带 `onlineName`(`$`→`%24`)/`availability`；58 个 online-only 用 `pos/size` 补 `width/height/left/top`，`bbox` 留空并标 `bboxSource:"online-unscanned"`，不下载包图 | `$env:PYTHONNOUSERSITE='1'; python scripts/python/build_portrait_layouts.py --online --offline` |
| `checks/portrait_online_check.json` | 在线立绘寻址实测：5 个本地包 + 3 个仅线上包的 URL/status/type/bytes，以及 alpha 规则取证（2 个包、3 个 `[alpha]` sprite、目录列表）；结论 `alphaOnline:null`，alpha 遮罩只能本地合成 | `$env:PYTHONNOUSERSITE='1'; python scripts/python/build_portrait_layouts.py --online --online-check` |
| `checks/portrait_missing_report.json` | 立绘缺包/缺图/无像素清单（id、原因、已尝试文件名与计数），**不含 estimated 假值** | 同上脚本一次写出 |
| `generated/background_catalog.json` | 背景全表：真实路径、原始宽高、scene/solid、目录组、剧本频次与章节；每条本地条目补 `online` 直链与 `availability`（`local+online`），并追加仅线上的 `online-only` 条目（`kind:"unknown"`、宽高为 `null`、`source:"prts-online"`）；顶层含 `onlineRules` 与 `sourceVersion.prts`（`latestId`/`resVersion`）（纯派生） | `$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/build_background_catalog.py`（线上清单缓存于 `reference/prts_cache/`，加 `--refresh` 重抓；`--offline` 只生成本地部分） |
| `checks/background_online_check.json` | 背景在线寻址实测证据：5 个 id（3 本地 + 2 仅线上）的 `url`/`status`/`type`/`bytes`，不含图片本体 | 同上脚本自动写出（`--skip-online-check` 可跳过） |
| `generated/character_catalog.json` | 角色目录全表：537 个已映射包强制取 PRTS `character_table`/`patchChars` 真名并写 `nameSource:"prts-wiki"` 与 `sortIndex`，`aliases` 仅保留同组 `forms` 的其他名字；未映射包只接受同屏独白/焦点众数（`nameSource:"script_solo_focus"`，765 个），其余 506 个为 `name:null`/`"none"`。命名规则：逐行模拟 `[charslot]`/`[Character]` 出场（空指令清场，`name=` 增换槽位；老剧本 `Character` 同时支持 `name2=`/`slot=`/`focus=`（`focus=1/2` 指向浮层位）与 `#N$k`），仅当同屏只剩该包 1 人或 `focus` 明确指向其槽位/浮层位时，才统计紧随 ≤1 行的 `[name="..."]`，众数占比 ≥70% 且出现 ≥2 次才写名；`observedSpeakers` 仍保留紧凑窗口 top 8 但绝不参与命名。PRTS story-resources explore 只暴露 `id/base/category/type/scriptCount`，**没有 NPC 名称表**，因此不做 `prts_story_index` 回填。保留 P1 异格字段、形态、默认立绘包、剧本频次与章节、hub 表情元数据、`charId`/映射理由；每条 pack 新增 `entityId`（优先 `baseCharId`，未映射真名 NPC 用 `npc:<名字>`，泛称/无名回退 `pack:<packId>`）、`canonicalName`、`nameStatus`、`isGenericNpc`、`packRole` 与中文 `stateLabel`；`packRole` 八类为 `operator`/`story_default`/`outfit_or_state`/`young_or_past`/`battle_damaged`/`disguise`/`alter`/`early_npc`，`stateLabel` 仅由 form/包名/PRTS 职业推出（如 `常规`/`夏装`/`升变（医疗）`/`早期NPC立绘`），判断不出为 `null`；顶层 `entities` 归拢同一实体的全部 `char_*`/`avg_*`/`avg_npc_*`/`npc_*` 包并附 `packRoles`。未映射且 `nameSource:"script_solo_focus"` 的非泛称 NPC，若与唯一已映射具名实体同名则自动并入该实体（跨完全不同文件名，如 `avg_npc_394_1` → `char_002_amiya`）；仅泛称词表/词尾命中时写 `nameStatus:"generic"` + `isGenericNpc:true`，`name:null` 一律 `nameStatus:"unmapped"` + `isGenericNpc:false`（不得显示“通用NPC”）；泛称绝不按名字合并（纯派生，`missing[]` 记录缺目录包） | `$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/fetch_prts_character_meta.py` → `... python scripts/python/build_character_catalog.py` |
| `checks/character_unmapped_report.json` | 角色表清洗基线清查：27 个非 NPC 未映射包、506 个 `name:null`、**0 条疑似错名**；`nameSourceCounts` 给出 `prts-wiki 537 / prts_story_index 0 / script_solo_focus 765 / story-cooccurrence 0 / none 506`，`nameStatusCounts` 给出 `mapped 1209 / unmapped 506 / generic 93`。相对旧基线 311 条疑似错名，150 条回到 PRTS 真名、111 条经同屏独白/焦点验证、50 条改为 `null`；103 条 NPC 名字与干员同名是 NPC 近似立绘的预期结果，单列在 `scriptNamesMatchingPrts` 而不算错名。`namePolicy.prtsStoryIndex:"no-npc-name-table"` 记录 PRTS 无 NPC 名称表 | 正常构建时由 `build_character_catalog.py` 一并写出；历史基线复核用 `--audit-only --audit-catalog "<旧目录快照>"` |
| `checks/unmapped_names_candidates.json` | 未映射名称人工复核候选：27 个 `charId:null` 非 NPC 包 + 按频次前 20 个 `nameStatus:"unmapped"` NPC；每行含 `packId/currentName/nameStatus/form/frequency/candidates[{name,count,evidence,confidence}]`，候选来自严格同屏独白/焦点计数与紧凑窗口旁证，并附 PRTS 同名命中证据；**只给候选，不写回 `name`** | 正常构建时由 `build_character_catalog.py` 一并写出（`--name-candidates` 可改路径） |
| `generated/alter_groups.json` | 37 个官方异格组 + 阿米娅升变组的 base/alters `charId`/`name`/`profession`，以及未映射 AVG 包计数与清单 | 同上（`build_character_catalog.py` 一次写出） |
| `generated/bgm_catalog.json` | BGM 全表：295 个基名（13 个本地 WAV + 282 个 online-only），合并 `_intro`/`_loop` 变体并保留 `path`/`durationMs`/`frequency`/`container`/`pathId`/`online`/`availability`；顶层含 `onlineRules` 与 `sourceVersion` | `$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/build_audio_catalog.py` |
| `generated/sfx_catalog.json` | SFX 本地表：1,338 条真实音效，保留 `path`/`durationMs`/`frequency`/`container`/`pathId`/`online`/`availability`；`missing[]` 另存 248 条 online-only 引用（不伪造 `path`） | 同上脚本（`--bgm-out`/`--sfx-out` 可改路径） |
| `checks/bgm_sfx_online_check.json` | BGM/SFX 在线直链实测证据（5 BGM + 2 SFX；状态、Content-Type、字节数） | 同上脚本（`--skip-online-check` 可跳过） |
| `generated/cg_catalog.json` | CG 全表：真实图路径、原始宽高、章节频次、同场景近邻角色 id；本地条目补 PRTS 在线直链与 `availability`，并从 explore 分页追加本地无图的 `online-only`（宽高为 null，不伪造路径） | `$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/build_cg_catalog.py` |
| `checks/cg_online_check.json` | CG 在线直链实测证据（3 张，含 1 张 online-only） | 同上脚本（`--skip-online-check` 可跳过） |
| `generated/source-version.json` | PRTS 增量同步状态机：最新 `prts{latestId,clientVersion,resVersion}`、本地基线 `local{baselineResVersion,assetsDigest}`、四类相关 bundle 计数（`characters/backgrounds/audio/images`）与失败时的 `lastError`；`indexBuiltAt` 仅在成功同步时更新 | `$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/sync_prts_updates.py` |
| `checks/sync_queue.json` | 增量队列：只记录 `avg/characters`、`avg/backgrounds`、`avg/images`、`audio` 中新增/变更的 bundle（含 `md5`、变更前的 `previousMd5`）、`from/to` 版本与两个索引 JSON 的 ETag 状态；默认不改写任何大表 | 同上；回退验证用 `--state-file reference/prts_cache/rollback_source-version.json` |
| `checks/sync_prts_verification.json` | 真实三连验收证据：首次联网同步、回退到上一版本只写队列、同版本零下载计时，含终端输出、真实状态哈希与队列计数 | 见该文件内的 `runs[].command` |
| `generated/*.json` | 后续索引管线派生产物 | `scripts/python/build_index.py` 等脚本 |

> PRTS 增量同步：在线只访问 `torappu.prts.wiki` 的 `/api/v1/version`、`/api/v1/version/{id}`、`assets/avg/character.json` 与 `assets/avg/background.json`；请求串行且相邻至少 0.5 s（≤2 req/s），manifest/ETag 原始响应缓存在 `reference/prts_cache/`（不入库）。默认只写 `source-version.json` + `sync_queue.json`；`--merge` 才按受影响类别调用现有 builder（其本身是全量重建入口）。`counts` 是该 `resVersion` 下四类相关 bundle 的数量，不是索引条目数，也不等同于 `src/core/data/schema.ts` 的编译期 `source-version.json` 契约。
>
> 注：索引产物默认写入 `reference/tagging_tasks/index/`，只有确认可公开的派生文件才复制到 `data/generated/` 并登记。旧 `reference/tagging_work/` 已归档为 `reference/_deprecated_tagging_work_202611/`（只读历史）。
>
> 在线字段只读 `torappu.prts.wiki`；`version.json` / `audio_data.json` / `explore_image_*.json` 原始响应缓存在 `reference/prts_cache/`（永不入库）。`--offline` 不访问网络；`--refresh` 重新抓取缓存。
>
> PRTS 角色元数据只从 `https://torappu.prts.wiki` 的 `char_meta_table.json`、`char_patch_table.json`、`character_table.json` 与 `/api/v1/version` 抓取，缓存在 `reference/prts_cache/`（整目录 gitignore）；抓取失败保留旧缓存。`charId` 仅在唯一、可复核的命中时写入，模糊/无命中一律 `null` 并在 `mappingReason` 说明。
>
> 立绘布局口径：舞台几何优先取 PRTS `pos/size`（720 单位）——`width=size.x`、`height=size.y`、`left=pos.x-size.x/2`、`top=720-pos.y-size.y/2`；仅当包缺 `pos/size` 时才回退 `layoutScaleK = 680 / median(主体 bbox 高度)`（当前 K = 0.666014）。`facePos/faceSize` 是**基体贴图自身像素坐标**（左上原点、y 向下），1:1 写入、不做 1024 容器换算，且只挂到 `groups[].base` 的 basename 对应基体（1,063 个）；`1$1` 等表情贴片一律 `face:null`。QA 绿框与合成预览共用 `left + faceX*(width/rawW)`、`top + faceY*(height/rawH)` 同一套坐标函数；实拍见 `reference/qa_snapshots/qa_portrait_layouts.png`，换脸验真与 VLM 裁切预览分别为 `preview_face_composite.png` / `preview_face_crops.png`（只生成预览，不调用任何 VLM）。
>
> 在线寻址口径：`character.json` 以大小写不敏感方式与本地 1,814 个 hub 键比对，差集恰为 58 个 `prts-online` 包；本地 1,807 个有效包的 sprite 全部标 `local+online`。PRTS 静态目录只发布 RGB PNG，目录列表无 `[alpha]` 文件且直接探测 404，因此 `alphaTemplate/alphaOnline` 均为 `null`，alpha 仍由本地遮罩合成。
