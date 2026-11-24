"""表情条目的维护状态与人工保护口径。

- ``reviewStatus`` 可选，默认 ``auto``；``verified`` 表示人工复核过。
- 单信号证据（``visual`` / ``script`` / ``alias`` / ``ref``）需要人工优先复核。
- 人工条目（``reviewStatus=verified`` 或 ``evidenceSource=human``）不得被批跑覆盖。
"""

from __future__ import annotations

from typing import Any, Mapping

REVIEW_STATUSES = ("auto", "verified")
DEFAULT_REVIEW_STATUS = "auto"
SINGLE_SIGNAL_SOURCES = frozenset({"visual", "script", "alias", "ref"})


def review_status(item: Mapping[str, Any]) -> str:
    value = item.get("reviewStatus", DEFAULT_REVIEW_STATUS)
    return value if value in REVIEW_STATUSES else DEFAULT_REVIEW_STATUS


def is_human_protected(item: Mapping[str, Any]) -> bool:
    """人工条目：显式 verified 或证据来源为 human。"""
    return review_status(item) == "verified" or item.get("evidenceSource") == "human"
