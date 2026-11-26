"""跨语言情绪枚举 parity：TS 契约层与 Python 批标层必须逐字逐序一致。"""

from __future__ import annotations

import re

from pathlib import Path

from arkpipe.paths import repo_root
from arkpipe.tagging import EMOTIONS as TAGGING_EMOTIONS
from tagging.face_batches import EMOTIONS as CORE_EMOTIONS

TS_DATA_DIR = repo_root() / "src" / "core" / "data"
SCHEMA_FILE = TS_DATA_DIR / "schema.ts"
EMOTION_SCHEMA_SYMBOL = "EmotionNameSchema"
EXPECTED_EMOTION_COUNT = 13

_IDENT_RE = re.compile(r"[A-Za-z_$][\w$]*")
_ASSIGN_RE = re.compile(
    r"\b(?:export\s+)?(?:const|let|var)\s+(?P<symbol>[A-Za-z_$][\w$]*)"
    r"\b[^=]*?=\s*(?P<expr>.*?);",
    re.DOTALL,
)
_IMPORT_RE = re.compile(
    r"import\s*(?:type\s*)?\{(?P<names>[^}]*)\}\s*from\s*['\"](?P<module>[^'\"]+)['\"]",
    re.DOTALL,
)
_CONST_RE = re.compile(r"\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*[:=]")
_STRING_RE = re.compile(r"""(['"])([^'"\n]*?)\1""")
_CLOSERS = {"[": "]", "(": ")", "{": "}"}


def _const_symbols(source: str) -> list[str]:
    return sorted(set(_CONST_RE.findall(source)))


def _assignment_expr(source: str, symbol: str) -> str | None:
    for match in _ASSIGN_RE.finditer(source):
        if match.group("symbol") == symbol:
            return match.group("expr").strip()
    return None


def _imported_symbols(source: str) -> dict[str, tuple[str, str]]:
    mapping: dict[str, tuple[str, str]] = {}
    for match in _IMPORT_RE.finditer(source):
        for piece in match.group("names").split(","):
            piece = piece.strip()
            if not piece:
                continue
            parts = re.split(r"\s+as\s+", piece)
            exported = parts[0].strip()
            local = parts[-1].strip()
            mapping[local] = (exported, match.group("module"))
    return mapping


def _module_path(base_dir: Path, spec: str) -> Path | None:
    candidate = (base_dir / spec).resolve()
    for path in (
        candidate,
        candidate.with_suffix(".ts"),
        candidate.with_suffix(".tsx"),
        candidate / "index.ts",
    ):
        if path.is_file():
            return path
    return None


def _balanced_slice(text: str, start: int) -> str:
    open_char = text[start]
    close_char = _CLOSERS[open_char]
    depth = 0
    quote: str | None = None
    index = start
    while index < len(text):
        char = text[index]
        if quote is not None:
            if char == "\\":
                index += 2
                continue
            if char == quote:
                quote = None
        elif char in "'\"`":
            quote = char
        elif text.startswith("//", index):
            newline = text.find("\n", index)
            index = len(text) if newline == -1 else newline
            continue
        elif text.startswith("/*", index):
            end = text.find("*/", index + 2)
            index = len(text) if end == -1 else end + 2
            continue
        elif char == open_char:
            depth += 1
        elif char == close_char:
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
        index += 1
    raise AssertionError(
        f"TS 括号未闭合（起点 {start}）：{text[start:start + 80]!r}"
    )


def _quoted_names(array_literal: str) -> list[str]:
    return [match.group(2) for match in _STRING_RE.finditer(array_literal)]


def _resolve_ts_symbol(
    symbol: str,
    path: Path,
    seen: frozenset[tuple[str, str]] = frozenset(),
) -> list[str]:
    key = (str(path), symbol)
    if key in seen:
        raise AssertionError(f"解析 {path.name} 的 `{symbol}` 时检测到循环引用")
    source = path.read_text(encoding="utf-8")
    expr = _assignment_expr(source, symbol)
    if expr is not None:
        return _resolve_ts_expr(expr, symbol, path, seen | {key})
    imports = _imported_symbols(source)
    if symbol in imports:
        exported, module = imports[symbol]
        target = _module_path(path.parent, module)
        assert target is not None, (
            f"{path.name} 中 `{symbol}` 导入自 `{module}`，但未找到对应 TS 文件"
        )
        return _resolve_ts_symbol(exported, target, seen | {key})
    raise AssertionError(
        f"在 {path.name} 中找不到符号 `{symbol}` 的定义；"
        f"该文件导入符号：{sorted(imports)}；常量：{_const_symbols(source)}"
    )


def _resolve_ts_expr(
    expr: str,
    symbol: str,
    path: Path,
    seen: frozenset[tuple[str, str]],
) -> list[str]:
    text = expr.strip()
    enum_match = re.search(r"z\.enum\s*\(", text)
    if enum_match is not None:
        arg = _balanced_slice(text, enum_match.end() - 1)[1:-1].strip()
        if arg.startswith("["):
            return _quoted_names(_balanced_slice(arg, 0))
        bare = re.sub(r"\s+as\s+const$", "", arg).strip()
        if _IDENT_RE.fullmatch(bare):
            return _resolve_ts_symbol(bare, path, seen)
        raise AssertionError(
            f"`{symbol}` 的 z.enum(...) 参数无法解析：{arg!r}（来自 {path.name}）"
        )
    if text.startswith("["):
        return _quoted_names(_balanced_slice(text, 0))
    bare = re.sub(r"\s+as\s+const$", "", text).strip()
    if _IDENT_RE.fullmatch(bare):
        return _resolve_ts_symbol(bare, path, seen)
    raise AssertionError(
        f"`{symbol}` 的定义无法解析为 z.enum / 常量数组：{text!r}（来自 {path.name}）"
    )


def _ts_emotion_names() -> list[str]:
    assert SCHEMA_FILE.is_file(), f"缺少 TS 契约文件：{SCHEMA_FILE}"
    source = SCHEMA_FILE.read_text(encoding="utf-8")
    assert _assignment_expr(source, EMOTION_SCHEMA_SYMBOL) is not None, (
        f"schema.ts 缺少 {EMOTION_SCHEMA_SYMBOL} 定义；"
        f"文件中匹配到的常量：{_const_symbols(source)}"
    )
    return _resolve_ts_symbol(EMOTION_SCHEMA_SYMBOL, SCHEMA_FILE)


def test_ts_schema_enum_matches_python_tagging():
    names = _ts_emotion_names()
    python_names = list(CORE_EMOTIONS)
    assert len(names) == EXPECTED_EMOTION_COUNT, (
        f"TS 核心情绪应恰好 {EXPECTED_EMOTION_COUNT} 词，实际 {len(names)}：{names}"
    )
    assert names == python_names, (
        "TS EmotionNameSchema 与 Python tagging.face_batches.EMOTIONS 逐序不一致："
        f"TS={names} Python={python_names}"
    )


def test_index_build_emotions_match_tagging():
    from arkpipe.index_build import EMOTIONS as INDEX_EMOTIONS

    assert INDEX_EMOTIONS == TAGGING_EMOTIONS
