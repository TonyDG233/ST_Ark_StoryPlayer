# 变量接口（variables）

## 用途

播放器需要记住「用户上次看到哪个切片」「面板是否展开」这类**自己的**轻量状态。变量接口只作为可选存储后端；即便完全不可用，播放器也要能靠内存状态正常运行。

## 计划使用的接口名

| 接口名 | 一句话用途 |
| --- | --- |
| `getVariables` | 读取指定作用域的变量表，用于恢复播放器自己的进度。 |
| `replaceVariables` | 对文本做宏/变量替换，用于展示层把占位符转成当前值。 |

## 注意事项 / 坑

- **作用域先想清楚**：全局变量跨聊天共享，聊天变量只属于当前聊天，消息变量绑定单条消息。播放进度通常应放聊天作用域；放全局会串档。
- 播放器**不写宿主的剧情变量**，只维护自己命名空间下的键（例如统一前缀），避免与角色卡的 MVU 变量或其他扩展撞名。
- 变量可能不存在、类型被用户改坏。读取时一律先校验类型，坏值视为缺失并重建默认值。
- `replaceVariables` 是纯展示用的文本变换，不要把替换结果再写回任何存储，否则会二次展开宏。
- 变量接口在纯主窗口环境可能不可用；缺失时用 `extensionSettings` 或内存兜底，并提示「进度不会持久化」。
- 世界书/角色卡里的变量作用域规则不要自行推断，以宿主实际返回为准。

## 本地参考

- `reference/tavern_helper_template/@types/function/variables.d.ts`
- `reference/tavern_helper_template/@types/function/macro_like.d.ts`
- `reference/tavern_helper_template/@types/iframe/variables.d.ts`
- 以上路径位于本地隔离区，**不入库**。

本项目只声明 `getVariables` / `replaceVariables` 两个最小入口，其余读写能力刻意不引入。
