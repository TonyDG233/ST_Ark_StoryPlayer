"""只读根路径与默认输出根。

默认输出全部落在 ``reference/tagging_tasks/``（该目录已被 ``.gitignore`` 的
``/reference/`` 整目录忽略），因此管线永远不会往版本化目录写产物。
旧 ``reference/tagging_work/``（迁移前）已重命名为
``reference/_deprecated_tagging_work_202611/``，仅作历史只读数据，不得再写入。
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

GAME_ASSETS_REL = Path("reference") / "game_assets"
WORK_ROOT_REL = Path("reference") / "tagging_tasks"

STORIES_REL = GAME_ASSETS_REL / "1_stories"
MAPPINGS_REL = GAME_ASSETS_REL / "2_mappings"
SPRITE_HUBS_REL = GAME_ASSETS_REL / "3_ui_and_specs" / "char_sprite_hubs.json"
BG_MANIFEST_REL = GAME_ASSETS_REL / "4_visual_assets" / "bg" / "_manifest.json"
OVERRIDES_REL = Path("data") / "overrides"


def repo_root() -> Path:
    """仓库根目录（``scripts/python/arkpipe/paths.py`` 向上 4 层）。"""
    return Path(__file__).resolve().parents[3]


def resolve(path: str | Path) -> Path:
    """把相对路径按仓库根解析；绝对路径原样返回。"""
    p = Path(path)
    return p if p.is_absolute() else repo_root() / p


def default_stories_dir() -> Path:
    return repo_root() / STORIES_REL


def default_mappings_dir() -> Path:
    return repo_root() / MAPPINGS_REL


def default_sprite_hubs() -> Path:
    return repo_root() / SPRITE_HUBS_REL


def default_bg_manifest() -> Path:
    return repo_root() / BG_MANIFEST_REL


def default_work_root() -> Path:
    return repo_root() / WORK_ROOT_REL


def default_stats_path() -> Path:
    return default_work_root() / "stats" / "story_stats.json"


def default_index_dir() -> Path:
    return default_work_root() / "index"


def default_results_dir() -> Path:
    return default_work_root() / "results"


def default_batches_dir() -> Path:
    return default_work_root() / "batches"


def default_overrides_dir() -> Path:
    return repo_root() / OVERRIDES_REL


def ensure_dir(path: str | Path) -> Path:
    p = Path(path)
    p.mkdir(parents=True, exist_ok=True)
    return p


def rel_posix(path: str | Path, start: str | Path) -> str:
    """相对路径的统一表示（正斜杠），用于稳定输出。"""
    return Path(path).resolve().relative_to(Path(start).resolve()).as_posix()


def iso_timestamp(fixed: str | None = None) -> str:
    """返回 ``YYYY-MM-DDTHH:MM:SSZ``。

    ``fixed`` 支持 ISO-8601（``Z`` 或显式偏移）以及 ``epoch``/``0``，用于
    测试与幂等复算。
    """
    if fixed is not None:
        value = fixed.strip()
        if value.lower() in {"epoch", "0"}:
            return "1970-01-01T00:00:00Z"
        text = value[:-1] + "+00:00" if value.endswith(("Z", "z")) else value
        moment = datetime.fromisoformat(text)
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_hex(data: bytes) -> str:
    import hashlib

    return hashlib.sha256(data).hexdigest()
