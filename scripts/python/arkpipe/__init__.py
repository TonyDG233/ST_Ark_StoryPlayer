"""《明日方舟》剧情资产离线管线（M4-A 第 1 层）。

模块边界（与 AGENTS.md 的目录职责一致）：

- ``normalize`` 纯函数：id / 名字归一，不触碰文件系统。
- ``story_scan`` 纯函数：扫描剧本文本 → 统计，不写盘、不保留正文。
- ``index_build`` 纯函数 + 写盘：三层合并 → ``data/*.json`` 契约结构。
- ``paths`` 只读根路径与默认输出根（``reference/tagging_tasks``）。

红线：本包不产生任何剧情正文；真实素材目录只读。
"""

from __future__ import annotations

SCHEMA_VERSION = 1

__all__ = ["SCHEMA_VERSION"]
