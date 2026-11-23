"""跨语言情绪枚举 parity：TS 契约层与 Python 批标层必须逐字逐序一致。"""

from __future__ import annotations

import re

from arkpipe.paths import repo_root
from arkpipe.tagging import EMOTIONS as TAGGING_EMOTIONS

SCHEMA_FILE = repo_root() / "src" / "core" / "data" / "schema.ts"
ENUM_BLOCK_RE = re.compile(
    r"EmotionNameSchema\s*=\s*z\.enum\(\[(.*?)\]\)", re.DOTALL
)
QUOTED_RE = re.compile(r"'([^']*)'")


def _ts_emotion_names() -> list[str]:
    source = SCHEMA_FILE.read_text(encoding="utf-8")
    block = ENUM_BLOCK_RE.search(source)
    assert block is not None, "schema.ts 缺少 EmotionNameSchema 枚举"
    return QUOTED_RE.findall(block.group(1))


def test_ts_schema_enum_matches_python_tagging():
    names = _ts_emotion_names()
    assert len(names) == 8, names
    assert names == list(TAGGING_EMOTIONS)


def test_index_build_emotions_match_tagging():
    from arkpipe.index_build import EMOTIONS as INDEX_EMOTIONS

    assert INDEX_EMOTIONS == TAGGING_EMOTIONS
