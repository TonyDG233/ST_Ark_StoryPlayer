# 酒馆助手 API 导读（原创）

## 这个目录是什么

本目录是**原创导读**，不是上游 API 文档的镜像，也不包含任何第三方类型声明原文。每篇文档只回答三件事：我们为什么需要这个能力、计划用到哪些接口名、实现时有哪些坑。

本目录的文字与表格由本项目自行撰写，按仓库双协议适用 CC BY-NC-SA 4.0；涉及的接口名称属于事实性标识，不构成对上游文档的复制。

## 类型从哪里来

项目内**唯一**的宿主类型来源是自写的最小声明：

- `src/types/st-host.d.ts` —— GPL-3.0-only，仅覆盖 Phase 3 计划使用的 SillyTavern / 酒馆助手入口，签名一律用 `unknown` 兜底。

本目录不提供可直接抄写的签名块。需要更精确的形状时，请在适配层按实际返回值收窄，而不是把上游声明搬回仓库。

## 需要查上游细节时

本地隔离区保留了一份只读镜像：

- `reference/tavern_helper_template/@types/function/**`
- `reference/tavern_helper_template/@types/iframe/**`
- `reference/tavern_helper_template/slash_command.txt`

该镜像已被 `.gitignore` 排除，**不入库**、不分发。它只用于开发环境查阅与思路参考。上游模板仅作开发环境与思路参考，本项目不分发其代码或类型文本。

## 索引

| 文档 | 主题 |
| --- | --- |
| [generate.md](./generate.md) | 生成、原始生成与中止 |
| [worldbook.md](./worldbook.md) | 世界书只读访问 |
| [chat-message.md](./chat-message.md) | 聊天消息读取与楼层语义 |
| [variables.md](./variables.md) | 变量作用域与展示期替换 |
| [events.md](./events.md) | 事件订阅与生命周期 |
| [audio.md](./audio.md) | BGM / 音效播放 |
| [inject.md](./inject.md) | 提示词注入与撤回 |
| [slash-commands.md](./slash-commands.md) | 播放器相关 STScript 命令名 |

## 写作约定

- 只写中文说明，不摘录上游注释、不贴逐字声明、不引用上游文件行号。
- 接口名可以出现（事实标识），但用途描述必须是本项目自己的话。
- 提到路径时只指向 `reference/` 本地镜像，并注明「不入库」。
- 任何「上游说了什么」的细节，都以本地镜像为准，不在文档里二次转述。
