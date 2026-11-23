"""id / 名字归一的纯函数。

口径（与 ``docs/ASSET_PIPELINE_SPEC.md`` §4.5 一致）：

- 折叠 = Unicode ``lower()``，不做 NFKC、不做变体归一；
- 全角/半角折叠只在 **id 域** 启用（显式函数，不隐式污染说话人去重口径）；
- ``$`` 是变量/立绘引用前缀，归一 id 时剥离。
"""

from __future__ import annotations

import re

from typing import NamedTuple

_FULLWIDTH_OFFSET = 0xFEE0
_IDEOGRAPHIC_SPACE = "\u3000"

_SPRITE_RE = re.compile(
    r"^(?P<pack>[^#$\s]+)(?:#(?P<diff>\d+))?(?:\$(?P<sub>\d+))?$"
)

_NON_PACK_VALUES = frozenset({"left", "right", "center", "middle", "none", "null"})


class SpriteRef(NamedTuple):
    """``(立绘包, #N, $k)`` 引用；缺失的层级为 ``None``。"""

    pack: str
    diff: int | None
    sub: int | None

    @property
    def combo(self) -> str:
        """仅当有 ``#N`` 时返回 sprite 组合键，否则返回空串。"""
        if self.diff is None:
            return ""
        head = f"{self.pack}#{self.diff}"
        return f"{head}${self.sub}" if self.sub is not None else head

    @property
    def diff_key(self) -> str:
        return "" if self.diff is None else f"{self.pack}#{self.diff}"


def fold_width(value: str) -> str:
    """全角 ASCII（U+FF01–U+FF5E）转半角，处理表意空格。"""
    out: list[str] = []
    for ch in value:
        code = ord(ch)
        if 0xFF01 <= code <= 0xFF5E:
            out.append(chr(code - _FULLWIDTH_OFFSET))
        elif ch == _IDEOGRAPHIC_SPACE:
            out.append(" ")
        else:
            out.append(ch)
    return "".join(out)


def fold_case(value: str) -> str:
    return value.lower()


def strip_dollar(value: str) -> str:
    return value[1:] if value.startswith("$") else value


def normalize_name(value: str) -> str:
    """说话人名字归一：去首尾空白、内部空白折叠、``lower``。"""
    return " ".join(value.split()).lower()


def normalize_id(value: str) -> str:
    """id 归一：``$`` 前缀剥离 → 全角折叠 → ``lower``。"""
    return fold_case(fold_width(strip_dollar(value.strip())))


def split_sprite(value: str) -> SpriteRef | None:
    """解析 ``pack#N$k``；非立绘包词法值返回 ``None``。"""
    raw = value.strip()
    if not raw or raw.startswith("$"):
        return None
    match = _SPRITE_RE.match(raw)
    if match is None:
        return None
    pack = normalize_id(match.group("pack"))
    if not is_probable_pack(pack):
        return None
    diff = match.group("diff")
    sub = match.group("sub")
    return SpriteRef(pack=pack, diff=int(diff) if diff else None, sub=int(sub) if sub else None)


def is_probable_pack(pack: str) -> bool:
    """剔除已知的非 id 词法值（见 spec §4.5 的 4 个例外）。"""
    if not pack:
        return False
    folded = pack.lower()
    if folded in _NON_PACK_VALUES:
        return False
    if folded.startswith("greenscreen_"):
        return False
    return True


def sprite_lookup_candidates(ref: SpriteRef) -> tuple[str, ...]:
    """在 ``char_sprite_hubs`` 里可命中的 sprite 键，按优先级排列。"""
    if ref.diff is None:
        return ()
    if ref.sub is None:
        return (str(ref.diff),)
    return (f"{ref.diff}${ref.sub}", str(ref.diff))
