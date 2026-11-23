# 角色卡工具（只读）

`scripts/card-tools/` 提供两个 CLI：`inspect-card.ts`（只读摘要）与 `unpack-card.ts`（解包到目录）。

**本工具只读，绝不修改原始卡文件。** 输出目录请放在 `reference/` 内或系统临时目录，切勿提交进仓库。

## 用法

```powershell
# 只读检查：打印摘要（PNG 或 JSON）
pnpm card:inspect "reference/target_cards/card.png"

# 机器可读 JSON 摘要
pnpm card:inspect "reference/target_cards/card.png" --json

# 解包（默认输出到 <输入同目录>/<文件名>.unpacked/）
pnpm card:unpack "reference/target_cards/card.png"

# 指定输出目录；已存在且未加 --force 时拒绝覆盖
pnpm card:unpack "reference/target_cards/card.png" --out "$env:TEMP\ark-card" --force

# --help 打印用法并以 0 退出；无参数打印用法并以 1 退出
pnpm card:unpack --help
```

## 批量解包

```powershell
Get-ChildItem "reference/target_cards/*.png" | ForEach-Object { pnpm card:unpack $_.FullName --out "$env:TEMP\ark-batch\$($_.BaseName)" --force }
Get-ChildItem "reference/target_cards/*.json" | ForEach-Object { pnpm card:unpack $_.FullName --out "$env:TEMP\ark-batch\$($_.BaseName)" --force }
```

## 产物

| 文件                      | 说明                                                                            |
| ------------------------- | ------------------------------------------------------------------------------- |
| `card.json`               | 无损完整 JSON（2 空格缩进），未做任何字段裁剪                                   |
| `meta.json`               | 源文件名、命中 keyword、全部 tEXt keyword 及字节数、spec/spec_version、warnings |
| `avatar.png`              | 仅 PNG 输入：原始字节原样拷贝                                                   |
| `first_message/<i>.txt`   | 0 = first_mes，后续为 alternate_greetings                                       |
| `worldbook/book.json`     | `character_book` 原文（存在时）                                                 |
| `scripts/<i>-<safeId>.js` | 仅导出 `content` 非空的酒馆助手脚本，folder 已展平                              |
| `SUMMARY.md`              | 人类可读摘要                                                                    |

## PNG 卡结构说明

角色卡数据存放在 PNG 的 `tEXt` chunk 中，keyword 为 `ccv3` 或 `chara`，值为 **UTF-8 JSON 的 base64**。

- 解包优先级：**先 `ccv3`，失败/缺失回退 `chara`**。
- 模板生成的 `chara` 其实也可能是 V3（`spec: chara_card_v3`），不要假设它是 V2。
- 两者都存在且内容不同时，采用 `ccv3` 并在 `meta.json.warnings` 中记录。
- 兼容 `character_book.entries` 为数组**或**对象两种形态；`extensions.tavern_helper.scripts` 中的 `type: 'folder'` 会递归展平（深度上限 8）。

## 退出码

- `0`：成功（或打印 `--help`）。
- `1`：未提供输入文件（仅打印用法）、文件不存在、不是合法 PNG、无角色卡文本块、base64/JSON 损坏、输出目录已存在且未加 `--force`。
