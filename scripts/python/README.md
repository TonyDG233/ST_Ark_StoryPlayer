# Python 离线管线（M4-A 第 1 层）

只读扫描 `reference/game_assets/`，产出**零正文**的统计与索引。产物默认写
`reference/tagging_tasks/`（已被 `.gitignore` 的 `/reference/` 忽略），不会污染
版本化目录。旧 `reference/tagging_work/` 已重命名为
`reference/_deprecated_tagging_work_202611/`，仅作历史只读数据，禁止再写入。

```powershell
# 环境：复用系统 Python 的 Pillow / pydantic / pytest（不重复下载依赖）
uv venv --system-site-packages --python 3.11 .venv

# 实际可用测试命令（必须屏蔽用户级 site-packages）
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python pytest scripts/python/tests -q
```

> 为什么要 `PYTHONNOUSERSITE=1`：用户级 site-packages
> （`%APPDATA%\Python\Python311\site-packages`）里的 `anyio` 自带 pytest11 插件，
> 但其依赖 `sniffio` 缺失，不屏蔽会报 `Error while loading plugin "pytest11"`（exit 3）；
> 屏蔽后全部用例通过。

各脚本的真实示例（均可从仓库根目录直接运行；加 `--help` 查看全部参数）：

```powershell
# 1) 全量统计（只读剧本 + 映射表）→ reference/tagging_tasks/stats/story_stats.json
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/story_stats.py --fixed-time 2026-11-23T00:00:00Z

# 2) 三层合并（自动基准 < AI 初标 < data/overrides）→ reference/tagging_tasks/index/*.json
#    --results/--tag-results 指向 AI 批标结果（{packId, cells}），--batches 用于 index→sprite 映射
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/build_index.py --results reference/tagging_tasks/results --batches reference/tagging_tasks/batches --fixed-time 2026-11-23T00:00:00Z

# 3) 验收（契约 / 体积 / 正文字段 / 绝对路径 / 幂等复算 / override / emotionTags）
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/verify_index.py --json --expect-tags

# 4) PNG → WebP（只读 src；拒绝写入 data/docs/tests/src/scripts/dist）
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/convert_webp.py --src <png目录> --out <输出目录> --quality 80 --dry-run

# 5) 生成人工拼图批次 → reference/tagging_tasks/batches/
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/prepare_tagging_batches.py --top 5 --cell 256 --cols 4

# 6) 校验 AI 初标 → reference/tagging_tasks/validated/
$env:PYTHONNOUSERSITE='1'; uv run --project scripts/python python scripts/python/validate_tag_results.py --json
```

> 产物落盘约定：以上脚本默认写 `reference/tagging_tasks/`（已被 `.gitignore` 的
> `/reference/` 忽略）；`data/` 只允许提交纯文本派生 JSON（单文件 ≤ 5 MB、零正文），
> 拼图、截图、素材一律不得入库。

### 情绪批标合并（AI / human）

- `build_index.py`：`--results`（AI 批标目录，默认 `reference/tagging_tasks/results`）、
  `--tag-results`（同义，优先于 `--results`）、`--batches`（默认
  `reference/tagging_tasks/batches`）、`--overrides`（默认 `data/overrides`）。
- 结果文件两种外壳都接受：裸 `{packId, cells}` 与 `{overrides: [{packId, cells}]}`。
- `cells[].index` 经 `batches/<packId>/batch_manifest.json` 的 `cells[].sprite` 换算成
  `emotionTags` 的键；manifest 缺失或 index 不命中 → 跳过并计入
  `provenance.json` 的 `tagMerge.*.skippedUnmapped`；sprite 为空/重复 → 用 `#<index>` 兜底
  并计入 `fallbackKeys`。
- 合并优先级：`auto < ai < human`；同一 `packId + spriteKey` 后者覆盖前者，且**逐键合并**，
  只覆盖出现的立绘、不清空其它。条目来源写入 `provenance.json` 的
  `fields.characters.emotionTags`（ai/human 条目数）与 `files.characters`（条目级）。
- `verify_index.py --expect-tags`：要求 `characters[].emotionTags` 至少 1 条，并校验键非空、
  emotion 属于 8 项枚举、`confidence` ∈ [0, 1]、`source` ∈ {`ai`, `human`}。

目录：

| 路径                                                                                                                                   | 职责                                        |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `arkpipe/paths.py`                                                                                                                     | 只读根路径、默认输出根、时间戳              |
| `arkpipe/normalize.py`                                                                                                                 | id 折叠、全角/半角、`$` 前缀、立绘引用解析  |
| `arkpipe/story_scan.py`                                                                                                                | 纯函数：剧本文本 → 统计（不写盘、不留正文） |
| `arkpipe/index_build.py`                                                                                                               | 三层合并 + `data/*.json` 契约校验与序列化   |
| `story_stats.py` / `build_index.py` / `verify_index.py` / `convert_webp.py` / `prepare_tagging_batches.py` / `validate_tag_results.py` | CLI                                         |
| `tests/`                                                                                                                               | pytest，全部用 `tmp_path` 自造夹具          |

口径见 `docs/ASSET_PIPELINE_SPEC.md` §4.5；契约见 `src/core/data/schema.ts`。
