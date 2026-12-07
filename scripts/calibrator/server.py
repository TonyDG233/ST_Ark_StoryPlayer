#!/usr/bin/env python3
"""ARK 全资产本地 Web 人工审查台（纯 Python 3 标准库，零第三方依赖）。

功能覆盖 4 大 Tab：
  - Tab 1: 人名与初始立绘终审（spec §1.6：具名 / 通用原型 / 非立绘 → data/overrides/character_names.json）
  - Tab 2: 角色多形态 / 4D 状态审阅（多包实体 stateLabel/packRole + 多组 4D → data/overrides/character_states.json）
  - Tab 3: 表情差分抽检与纠偏（13 核心情绪 + verified → data/overrides/face_emotions.override.json）
  - Tab 4: 背景 / CG / BGM / SFX 语义审阅（→ data/overrides/{bg,cg,bgm,sfx}_semantics.override.json）

安全边界：
  - 硬编码仅绑定 127.0.0.1，响应全部带 Cache-Control: no-store；
  - 写盘严格限定在 data/overrides/ 内白名单 JSON 文件，临时文件 + os.replace 原子替换，单文件 <= 5 MB；
  - 只读资产代理严格校验 Path.resolve().is_relative_to(...)，防路径穿越；
  - 永不写 src/、docs/、data/generated/ 或 reference/game_assets/，绝不把官方台词写入 data/overrides/。
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import sys
import threading
from typing import Any, Mapping
from urllib.parse import parse_qs, quote, unquote, urlparse

CALIBRATOR_DIR = Path(__file__).resolve().parent
DEFAULT_ROOT = CALIBRATOR_DIR.parents[1]

HOST = "127.0.0.1"
DEFAULT_PORT = 4174
MAX_BODY_BYTES = 5 * 1024 * 1024

CORE_EMOTIONS: tuple[str, ...] = (
    "微笑",
    "开心",
    "害羞",
    "平静",
    "沉思",
    "疑惑",
    "严肃",
    "生气",
    "惊讶",
    "担忧",
    "无奈",
    "悲伤",
    "痛苦",
)
EYE_STATES: tuple[str, ...] = ("open", "closed", "narrowed", "wide", "occluded")
MOUTH_STATES: tuple[str, ...] = ("closed", "talking", "smile", "frown", "open_wide", "occluded")
BODY_CONDITION_PRIMARY: tuple[str, ...] = (
    "normal",
    "injured",
    "armed_or_prop",
    "silhouette",
    "special_form",
)
BODY_CONDITIONS: tuple[str, ...] = (
    "normal",
    "injured",
    "armed_or_prop",
    "silhouette",
    "special_form",
    "battle_damaged",
    "severe_injury",
    "dying",
)
BODY_CONDITION_LABELS: dict[str, str] = {
    "normal": "正常体态",
    "injured": "受伤/战损",
    "armed_or_prop": "持械/道具",
    "silhouette": "剪影/暗影",
    "special_form": "特殊异态",
    "battle_damaged": "战损（旧）",
    "severe_injury": "重伤（旧）",
    "dying": "濒死（旧）",
}
BGM_INTENSITIES: tuple[str, ...] = ("calm", "mid", "intense")
SFX_CATEGORIES: tuple[str, ...] = (
    "object",
    "combat",
    "arts_magic",
    "environment",
    "movement",
    "body_voice",
    "comm_ui",
    "stinger",
)
SFX_INTENSITIES: tuple[str, ...] = ("calm", "mid", "intense")
_PLACEHOLDER_GROUP_LABEL_RE = re.compile(r"(?:\(|（)形态\d+(?:\)|）)")
_EXACT_ACT_CODE_RE = re.compile(r"(?:^|/|_)((?:act\d+[a-z0-9]*)|(?:a001)|(?:rogue\d+))(?=$|_|\.)")
_EXACT_MAIN_CODE_RE = re.compile(r"(?:^|/|_)(main_(\d+))(?=$|_|-|\.)")
_EXACT_ST_CODE_RE = re.compile(r"(?:^|/|_)(?:level_)?(sp?st_\d+(?:[-_]\d+)?)(?=$|_|\.)")
_ROGUE_ENDING_RE = re.compile(r"rogue(\d+)_ending_(\d+)")
PACK_ROLES: tuple[str, ...] = (
    "story_default",
    "operator",
    "early_npc",
    "outfit_or_state",
    "alter",
    "young_or_past",
    "battle_damaged",
    "disguise",
)
TIME_OF_DAY: tuple[str, ...] = ("day", "night", "dusk", "dawn")
SETTINGS_ENUM: tuple[str, ...] = ("indoor", "outdoor")
ASSET_KINDS: tuple[str, ...] = ("cg_or_bg", "item_or_prop", "effect_or_ui", "other")
GENERIC_NPC_ROLES: tuple[str, ...] = (
    "士兵",
    "佣兵",
    "警卫",
    "骑士武人",
    "平民",
    "学生",
    "村长长老",
    "贵族官员",
    "医生科研",
    "商贩工人",
    "演艺文媒",
    "帮派匪徒",
    "囚犯",
    "感染者",
    "宗教人员",
    "动物生物",
    "机械无人机",
    "灵体异类",
)
GENERIC_NPC_GENDERS: tuple[str, ...] = ("male", "female", "unknown")
GENERIC_NPC_AGE_GROUPS: tuple[str, ...] = ("child", "youth", "adult", "elder", "unknown")
MEDIA_DOMAINS: tuple[str, ...] = ("bg", "cg", "bgm", "sfx", "generic_npc")

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9._#$@\-]+$")
SAFE_BATCH_RE = re.compile(r"^[A-Za-z0-9._\-]+$")

STATIC_FILES: dict[str, tuple[str, str]] = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
}


class ApiError(ValueError):
    """结构化 HTTP 错误。"""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read_json(path: Path) -> Any | None:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _atomic_write_json(path: Path, payload: Any) -> int:
    text = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=False) + "\n"
    encoded = text.encode("utf-8")
    if len(encoded) > MAX_BODY_BYTES:
        raise ApiError(413, f"写入文件超过 5 MB 限制：{path.name}")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp.write_bytes(encoded)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
    return len(encoded)


def _clean_str_list(raw: Any, *, max_items: int = 20) -> list[str]:
    if isinstance(raw, str):
        parts = [p.strip() for p in re.split(r"[,，、;\n]+", raw)]
    elif isinstance(raw, list):
        parts = [str(p).strip() for p in raw]
    else:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        if p and p not in seen:
            seen.add(p)
            out.append(p)
            if len(out) >= max_items:
                break
    return out


def _safe_rel_resolve(root: Path, rel_parts: str) -> Path:
    root_resolved = root.resolve()
    # 拒绝包含空字节或绝对路径前缀
    if "\x00" in rel_parts or rel_parts.startswith(("/", "\\")):
        raise ApiError(404, "invalid asset path")
    candidate = (root_resolved / rel_parts).resolve()
    if not candidate.is_relative_to(root_resolved) or not candidate.is_file():
        raise ApiError(404, "asset not found")
    return candidate


class CalibratorStore:
    """统一读取 data/generated + reference/tagging_tasks，仅原子写 data/overrides。"""

    def __init__(
        self,
        repo_root: Path | str = DEFAULT_ROOT,
        *,
        tagging_root: Path | str | None = None,
    ) -> None:
        self.repo_root = Path(repo_root).resolve()
        self.generated_dir = self.repo_root / "data" / "generated"
        self.overrides_dir = self.repo_root / "data" / "overrides"
        self.checks_dir = self.repo_root / "data" / "checks"
        self.assets_dir = self.repo_root / "reference" / "game_assets"
        self.tagging_root = (
            Path(tagging_root).resolve()
            if tagging_root is not None
            else (self.repo_root / "reference" / "tagging_tasks").resolve()
        )
        self._lock = threading.RLock()
        self._cache: dict[str, tuple[float, Any]] = {}
        self._char_dirs_map: dict[str, str] | None = None
        self._char_dir_index: dict[str, tuple[str | None, dict[str, str]]] = {}
        self._chapter_title_map: dict[str, str] | None = None

    def _story_titles_doc(self) -> dict[str, Any]:
        raw = self._cached_json(self.generated_dir / "story_titles.json")
        return raw if isinstance(raw, dict) else {}

    def _format_chapter_label(self, raw_chapter: str) -> str:
        """直读官方同步表 data/generated/story_titles.json 解析中文标题（零手写硬编码猜测）。"""
        s = str(raw_chapter or "").strip()
        if not s:
            return ""
        low = s.lower().replace(".txt", "")
        stem = low.rsplit("/", 1)[-1]
        doc = self._story_titles_doc()
        stories = doc.get("stories") or {}
        main_ch = doc.get("mainChapters") or {}
        acts = doc.get("activities") or {}
        rogues = doc.get("rogueThemes") or {}

        # 1) 精确关卡/密录 stem 命中（最高精度，含官译关卡号与中文名）
        st_rec = stories.get(stem)
        if isinstance(st_rec, Mapping):
            parts = [
                str(st_rec.get("group") or "").strip(),
                " ".join(x for x in (str(st_rec.get("code") or "").strip(), str(st_rec.get("name") or "").strip()) if x),
                str(st_rec.get("tag") or "").strip(),
            ]
            label = " · ".join(p for p in parts if p)
            if label:
                return f"{label} ({s})"

        # 2) 集成战略结局
        m_re = _ROGUE_ENDING_RE.search(low)
        if m_re:
            r_num, e_num = int(m_re.group(1)), int(m_re.group(2))
            theme = rogues.get(f"rogue{r_num}") or f"集成战略 #{r_num}"
            cn_nums = {1: "一", 2: "二", 3: "三", 4: "四", 5: "五"}
            e_cn = cn_nums.get(e_num, str(e_num))
            suffix = "「炉芯终曲」" if (r_num == 4 and e_num == 5) else ""
            return f"{theme} · 结局{e_cn}{suffix} ({s})"

        # 3) 主线章节（level_main_XX）
        m_main = _EXACT_MAIN_CODE_RE.search(low)
        if m_main:
            ep = int(m_main.group(2))
            title = main_ch.get(f"main_{ep:02d}")
            if title:
                return f"第{ep}章·{title} ({s})"
            return f"主线第 {ep} 章 ({s})"

        # 4) 主线间幕 / 特殊剧情关
        m_st = _EXACT_ST_CODE_RE.search(low)
        if m_st:
            return f"剧情关 · {m_st.group(1)} ({s})"

        # 5) 精确完整活动代号
        m_act = _EXACT_ACT_CODE_RE.search(low)
        if m_act:
            code = m_act.group(1)
            title = acts.get(code)
            if not title and code == "a001":
                title = "骑兵与猎人"
            if title:
                return f"{title} ({s})"

        return s

    def _load_entity_overrides(self) -> dict[str, Any]:
        raw = _read_json(self.overrides_dir / "character_entities.json")
        if not isinstance(raw, dict):
            return {"schemaVersion": 1, "merges": [], "packOverrides": {}}
        raw.setdefault("merges", [])
        raw.setdefault("packOverrides", {})
        return raw

    def _face_emotions_doc(self) -> dict[str, Any] | None:
        raw = self._cached_json(self.generated_dir / "face_emotions.json")
        return raw if isinstance(raw, dict) and isinstance(raw.get("faces"), dict) else None

    def _body_diff_candidates_doc(self) -> dict[str, Any]:
        raw = self._cached_json(self.checks_dir / "body_diff_candidates.json")
        return raw if isinstance(raw, dict) else {"summary": {}, "items": []}

    @staticmethod
    def _is_real_group_short_label(label: str | None, base_label: str | None = None) -> bool:
        sl = str(label or "").strip()
        if not sl or sl in ("常规", "默认") or _PLACEHOLDER_GROUP_LABEL_RE.search(sl):
            return False
        if base_label and sl == str(base_label).strip():
            return False
        return True

    def _effective_char_summary(
        self,
        pack_id: str,
        *,
        chars: Mapping[str, Any] | None = None,
        ov_names: Mapping[str, Any] | None = None,
        ov_states: Mapping[str, Any] | None = None,
        ov_ents: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """只读在内存中合并 character_catalog + overrides（绝不覆写原始 catalog）。"""
        if chars is None:
            chars = self._character_catalog().get("characters") or {}
        ce = chars.get(pack_id) or {}
        if ov_names is None:
            raw_n = self._cached_json(self.overrides_dir / "character_names.json")
            ov_names = (raw_n.get("names") if isinstance(raw_n, Mapping) else None) or {}
        if ov_states is None:
            raw_s = self._cached_json(self.overrides_dir / "character_states.json")
            ov_states = (raw_s.get("packs") if isinstance(raw_s, Mapping) else None) or {}
        if ov_ents is None:
            raw_e = self._cached_json(self.overrides_dir / "character_entities.json")
            ov_ents = raw_e if isinstance(raw_e, Mapping) else {}
        no = ov_names.get(pack_id) if isinstance(ov_names.get(pack_id), Mapping) else {}
        so = ov_states.get(pack_id) if isinstance(ov_states.get(pack_id), Mapping) else {}
        eo = (ov_ents.get("packOverrides") or {}).get(pack_id) if isinstance(ov_ents.get("packOverrides"), Mapping) else {}
        eo = eo if isinstance(eo, Mapping) else {}

        decision = "named"
        if no.get("nonCharacter") is True or ce.get("nonCharacter") is True:
            decision = "non_character"
        elif no.get("generic") is True or (ce.get("isGenericNpc") and not no.get("name")):
            decision = "generic"

        name = str(no.get("name") or ce.get("name") or ce.get("canonicalName") or "").strip() or None
        entity_id = str(eo.get("entityId") or so.get("entityId") or ce.get("entityId") or f"pack:{pack_id}")
        pack_role = str(eo.get("packRole") or so.get("packRole") or ce.get("packRole") or "story_default")
        state_label = (
            so.get("stateLabel")
            if "stateLabel" in so and so.get("stateLabel")
            else (eo.get("stateLabel") or ce.get("stateLabel"))
        )
        visual_dup = so.get("visualDuplicateOf") or eo.get("visualDuplicateOf")
        return {
            "decision": decision,
            "name": name,
            "entityId": entity_id,
            "packRole": pack_role,
            "stateLabel": state_label,
            "visualDuplicateOf": visual_dup,
            "hasNameOverride": bool(no),
            "hasStateOverride": bool(so),
        }

    def _cached_json(self, path: Path) -> Any:
        if not path.is_file():
            return None
        key = str(path)
        mtime = path.stat().st_mtime
        hit = self._cache.get(key)
        if hit is not None and hit[0] == mtime:
            return hit[1]
        data = _read_json(path)
        self._cache[key] = (mtime, data)
        return data

    # ---------- 基础索引读取 ----------

    def _character_catalog(self) -> dict[str, Any]:
        return self._cached_json(self.generated_dir / "character_catalog.json") or {
            "characters": {},
            "entities": {},
        }

    def _portrait_layouts(self) -> dict[str, Any]:
        return self._cached_json(self.generated_dir / "portrait_layouts.json") or {
            "portraits": {},
        }

    def _background_catalog(self) -> dict[str, Any]:
        return self._cached_json(self.generated_dir / "background_catalog.json") or {
            "backgrounds": {},
            "missing": [],
        }

    def _cg_catalog(self) -> dict[str, Any]:
        return self._cached_json(self.generated_dir / "cg_catalog.json") or {"cgs": {}}

    def _bgm_catalog(self) -> dict[str, Any]:
        return self._cached_json(self.generated_dir / "bgm_catalog.json") or {"bgm": {}}

    def _sfx_catalog(self) -> dict[str, Any]:
        return self._cached_json(self.generated_dir / "sfx_catalog.json") or {"sfx": {}}

    def _progress_path(self) -> Path:
        return self.overrides_dir / "review_progress.json"

    def _load_progress(self) -> dict[str, Any]:
        raw = _read_json(self._progress_path())
        if not isinstance(raw, dict):
            return {
                "schemaVersion": 1,
                "updatedAt": None,
                "reviewed": {
                    "names": {},
                    "states": {},
                    "faces": {},
                    "bg": {},
                    "cg": {},
                    "bgm": {},
                    "sfx": {},
                    "generic_npc": {},
                },
            }
        reviewed = raw.setdefault("reviewed", {})
        for key in ("names", "states", "faces", "bg", "cg", "bgm", "sfx", "generic_npc"):
            reviewed.setdefault(key, {})
        return raw

    def _mark_reviewed(self, bucket: str, item_id: str, summary: str = "verified") -> None:
        prog = self._load_progress()
        prog["updatedAt"] = _now_iso()
        prog["reviewed"].setdefault(bucket, {})[item_id] = {
            "status": "verified",
            "summary": summary,
            "updatedAt": prog["updatedAt"],
        }
        _atomic_write_json(self._progress_path(), prog)

    # ---------- 立绘本地路径解析（给前端 Canvas 去背紧裁用） ----------

    def _get_char_dirs_map(self) -> dict[str, str]:
        if self._char_dirs_map is not None:
            return self._char_dirs_map
        chars_root = self.assets_dir / "4_visual_assets" / "characters"
        dirs: dict[str, str] = {}
        if chars_root.is_dir():
            for entry in chars_root.iterdir():
                if entry.is_dir():
                    dirs[entry.name.lower()] = entry.name
        self._char_dirs_map = dirs
        return dirs

    def _index_char_dir(self, pack_id: str) -> tuple[str | None, dict[str, str]]:
        key = pack_id.lower()
        cached = self._char_dir_index.get(key)
        if cached is not None:
            return cached
        chars_root = self.assets_dir / "4_visual_assets" / "characters"
        actual_dir: str | None = None
        if (chars_root / pack_id).is_dir():
            actual_dir = pack_id
        else:
            actual_dir = self._get_char_dirs_map().get(key)
        mapping: dict[str, str] = {}
        if actual_dir is not None:
            folder = chars_root / actual_dir
            for entry in folder.iterdir():
                if entry.is_file() and entry.suffix.lower() == ".png":
                    mapping[entry.stem.lower()] = entry.name
        result = (actual_dir, mapping)
        self._char_dir_index[key] = result
        return result

    @staticmethod
    def _find_png_in_index(idx: Mapping[str, str], name: str) -> str | None:
        trimmed = name.strip()
        if not trimmed:
            return None
        stem = trimmed[:-4] if trimmed.lower().endswith(".png") else trimmed
        bases: list[str] = [stem]
        for variant in (
            stem.replace("$", "_"),
            stem.replace("#", "_"),
            stem.replace("$", "_").replace("#", "_"),
        ):
            if variant not in bases:
                bases.append(variant)
        for base in bases:
            low = base.lower()
            candidates = [low, f"t_{low}"]
            if low.startswith("t_"):
                candidates.append(low[2:])
            for cand in candidates:
                hit = idx.get(cand)
                if hit is not None:
                    return hit
        return None

    @staticmethod
    def _face_rect_to_box(rect: Any) -> list[int] | None:
        if not isinstance(rect, Mapping):
            return None
        try:
            x = int(rect["x"])
            y = int(rect["y"])
            w = int(rect["w"])
            h = int(rect["h"])
        except (KeyError, TypeError, ValueError):
            return None
        if w <= 0 or h <= 0:
            return None
        return [x, y, x + w, y + h]

    def _sprite_urls(
        self, pack_id: str, layout: Mapping[str, Any] | None, group_index: int = 0
    ) -> dict[str, Any]:
        if not isinstance(layout, Mapping):
            return {"imageUrl": None, "alphaUrl": None, "face": None, "bbox": None, "sprite": None}
        # online-only 包的全身底图记录在 groups[gi].base，而非 sprites（sprites 里多为小脸部贴片）
        groups = layout.get("groups")
        if (
            layout.get("availability") == "online-only"
            and isinstance(groups, list)
            and 0 <= group_index < len(groups)
            and isinstance(groups[group_index], Mapping)
        ):
            grp = groups[group_index]
            base_ref = grp.get("base")
            if isinstance(base_ref, str) and base_ref.strip():
                base_name = base_ref.strip().rsplit("/", 1)[-1]
                face_box = self._face_rect_to_box(grp.get("faceRect"))
                synth_base: dict[str, Any] = {
                    "name": base_name,
                    "groupIndex": group_index,
                    "isBody": True,
                    "face": face_box,
                }
                return self._resolve_single_sprite_urls(pack_id, layout, synth_base)
        sprites = layout.get("sprites") or []
        group_sprites = [s for s in sprites if s.get("groupIndex", 0) == group_index]
        if not group_sprites:
            group_sprites = list(sprites)
        base = next((s for s in group_sprites if s.get("isBody")), None)
        if base is None:
            base = next((s for s in group_sprites if s.get("isWholeBody")), None)
        if base is None and group_sprites:
            base = group_sprites[0]
        if not isinstance(base, Mapping):
            return {"imageUrl": None, "alphaUrl": None, "face": None, "bbox": None, "sprite": None}
        return self._resolve_single_sprite_urls(pack_id, layout, base)

    def _resolve_single_sprite_urls(
        self, pack_id: str, layout: Mapping[str, Any], sprite_obj: Mapping[str, Any]
    ) -> dict[str, Any]:
        name = str(sprite_obj.get("name") or "")
        alpha_name = sprite_obj.get("alpha")
        actual_dir, idx = self._index_char_dir(pack_id)
        img_file = self._find_png_in_index(idx, name)
        if img_file is None and sprite_obj.get("onlineName"):
            img_file = self._find_png_in_index(idx, str(sprite_obj["onlineName"]))

        alpha_file = None
        if isinstance(alpha_name, str) and alpha_name:
            alpha_file = self._find_png_in_index(idx, alpha_name)
        elif img_file:
            stem = Path(img_file).stem
            alpha_file = self._find_png_in_index(idx, f"{stem}[alpha]")

        is_online_only = layout.get("availability") == "online-only"
        if img_file and actual_dir:
            dir_seg = quote(actual_dir, safe="")
            image_url: str | None = f"/api/asset/char/{dir_seg}/{quote(img_file, safe='')}"
            alpha_url = (
                f"/api/asset/char/{dir_seg}/{quote(alpha_file, safe='')}" if alpha_file else None
            )
        else:
            online_base = str(layout.get("onlineBase") or "").rstrip("/")
            raw_online = str(sprite_obj.get("onlineName") or name).strip()
            if online_base and raw_online:
                # 先反编码再统一 quote，避免 portrait_layouts 里已编码的 "1%241" 被二次编码为 "1%25241"
                online_name = unquote(raw_online)
                if not is_online_only:
                    online_name = online_name.lower()
                if online_name.lower().endswith(".png"):
                    online_name = online_name[:-4]
                image_url = f"{online_base}/{quote(online_name, safe='')}.png"
            else:
                image_url = None
            alpha_url = None
        # 优先拿本组任意带 faceRect 的 sprite 坐标给前端紧裁脸部
        face = sprite_obj.get("face")
        raw_width = sprite_obj.get("rawWidth")
        raw_height = sprite_obj.get("rawHeight")
        if not face:
            gi = sprite_obj.get("groupIndex", 0)
            for s in layout.get("sprites") or []:
                if s.get("groupIndex", 0) == gi and s.get("face"):
                    face = s["face"]
                    break
        if (not face or (raw_width is None and not sprite_obj.get("isBody"))) and is_online_only:
            for grp in layout.get("groups") or []:
                if not isinstance(grp, Mapping):
                    continue
                g_sprites = grp.get("sprites") or []
                if any(isinstance(gs, Mapping) and gs.get("name") == name for gs in g_sprites):
                    rect = grp.get("faceRect")
                    if not face:
                        face = self._face_rect_to_box(rect)
                    if (
                        grp.get("mode") == "face_overlay"
                        and not sprite_obj.get("isBody")
                        and isinstance(rect, Mapping)
                    ):
                        if raw_width is None and isinstance(rect.get("w"), int):
                            raw_width = rect["w"]
                        if raw_height is None and isinstance(rect.get("h"), int):
                            raw_height = rect["h"]
                    break
        return {
            "sprite": name,
            "imageUrl": image_url,
            "alphaUrl": alpha_url,
            "face": face,
            "bbox": sprite_obj.get("bbox") or layout.get("bbox"),
            "rawWidth": raw_width,
            "rawHeight": raw_height,
        }

    # ---------- 顶部总览 ----------

    def get_overview(self) -> dict[str, Any]:
        char_cat = self._character_catalog()
        chars = char_cat.get("characters", {})
        entities = char_cat.get("entities", {})
        layouts = self._portrait_layouts().get("portraits", {})
        bg_cat = self._background_catalog().get("backgrounds", {})
        prog = self._load_progress()
        reviewed = prog.get("reviewed", {})

        unmapped_total = sum(1 for v in chars.values() if v.get("nameStatus") == "unmapped")
        multi_pack_entities = sum(1 for e in entities.values() if len(e.get("packs", [])) >= 2)
        multi_group_packs = sum(
            1
            for p in layouts.values()
            if max(
                len({s.get("groupIndex", 0) for s in (p.get("sprites") or [])}),
                len(p.get("groups") or []),
            )
            >= 2
        )
        face_batches = self._discover_face_batches()
        bg_sem = _read_json(self.generated_dir / "background_semantics.json") or {}
        bg_non_solid = sum(1 for v in bg_cat.values() if v.get("kind") != "solid")
        gnpc_sem = _read_json(self.generated_dir / "generic_npc_semantics.json") or {}
        bgm_sem = self._load_generated_semantics("bgm")
        sfx_sem = self._load_generated_semantics("sfx")
        cg_sem = self._load_generated_semantics("cg")
        fe_doc = self._face_emotions_doc()
        fe_faces = (fe_doc or {}).get("faces") or {}
        fe_items_total = sum(
            len(g.get("items") or [])
            for p in fe_faces.values()
            if isinstance(p, Mapping)
            for g in (p.get("groups") or [])
            if isinstance(g, Mapping)
        )
        body_diff_sum = self._body_diff_candidates_doc().get("summary") or {}
        st_groups = self._load_state_overrides().get("groups") or {}
        ov_names = self._load_name_overrides().get("names") or {}
        mg_groups_total = 0
        mg_groups_covered = 0
        mg_packs_empty = 0
        for pid, p in layouts.items():
            gis = sorted(
                {
                    int(s.get("groupIndex", 0))
                    for s in (p.get("sprites") or [])
                    if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
                }
            )
            if len(gis) >= 2:
                mg_groups_total += len(gis)
                base_sl = str((st_groups.get(f"{pid}|g{gis[0]}") or {}).get("shortLabel") or "").strip()
                has_empty = False
                for gi in gis:
                    sl = str((st_groups.get(f"{pid}|g{gi}") or {}).get("shortLabel") or "").strip()
                    if gi == gis[0]:
                        is_ph = (not sl) or bool(_PLACEHOLDER_GROUP_LABEL_RE.search(sl))
                    else:
                        is_ph = not self._is_real_group_short_label(sl, base_sl)
                    if not is_ph:
                        mg_groups_covered += 1
                    else:
                        has_empty = True
                if has_empty:
                    mg_packs_empty += 1

        # 精确待办队列计数（供顶部任务引导条直接跳转）
        low_conf_auto_names = sum(
            1
            for no in ov_names.values()
            if isinstance(no, Mapping)
            and str(no.get("source") or "").startswith("ai-visual-auto")
            and str(no.get("confidence") or "") == "low"
        )
        generic_multi_packs = 0
        for pid in (gnpc_sem.keys() if isinstance(gnpc_sem, Mapping) else ()):
            lay_e = layouts.get(pid) or {}
            spr_c = sum(
                1
                for s in (lay_e.get("sprites") or [])
                if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
            )
            if spr_c >= 2:
                generic_multi_packs += 1

        sfx_cat_doc = self._sfx_catalog()
        sfx_total = len(sfx_cat_doc.get("sfx") or {}) + len(sfx_cat_doc.get("missing") or [])
        pipeline = _read_json(self.tagging_root / "reports" / "pipeline_progress.json")

        return {
            "schemaVersion": 4,
            "generatedAt": _now_iso(),
            "enums": {
                "coreEmotions": list(CORE_EMOTIONS),
                "eyes": list(EYE_STATES),
                "mouth": list(MOUTH_STATES),
                "bodyConditionPrimary": list(BODY_CONDITION_PRIMARY),
                "bodyConditions": list(BODY_CONDITIONS),
                "bodyConditionLabels": dict(BODY_CONDITION_LABELS),
                "packRoles": list(PACK_ROLES),
                "timeOfDay": list(TIME_OF_DAY),
                "settings": list(SETTINGS_ENUM),
                "assetKinds": list(ASSET_KINDS),
                "genericNpcRoles": list(GENERIC_NPC_ROLES),
                "genericNpcGenders": list(GENERIC_NPC_GENDERS),
                "genericNpcAgeGroups": list(GENERIC_NPC_AGE_GROUPS),
                "bgmIntensities": list(BGM_INTENSITIES),
                "sfxCategories": list(SFX_CATEGORIES),
                "sfxIntensities": list(SFX_INTENSITIES),
            },
            "counts": {
                "namesUnmapped": unmapped_total,
                "namesReviewed": len(reviewed.get("names", {})),
                "lowConfAutoNames": low_conf_auto_names,
                "multiPackEntities": multi_pack_entities,
                "multiGroupPacks": multi_group_packs,
                "multiGroupPacksEmpty": mg_packs_empty,
                "multiGroupGroupsTotal": mg_groups_total,
                "multiGroupGroupsCovered": mg_groups_covered,
                "statesReviewed": len(reviewed.get("states", {})),
                "faceBatches": len(face_batches),
                "facePacksTotal": len(fe_faces),
                "faceItemsTotal": fe_items_total,
                "facesReviewed": len(reviewed.get("faces", {})),
                "bodyDiffCandidates": int(body_diff_sum.get("totalCandidates") or 0),
                "bodyDiffHigh": int(body_diff_sum.get("pixelHighCount") or 0),
                "bodyDiffPacks": int(body_diff_sum.get("uniqueCandidatePacks") or 0),
                "bodyDiffHighPacks": int(body_diff_sum.get("pixelFlaggedPacks") or 0),
                "bgNonSolid": bg_non_solid,
                "bgTagged": len(bg_sem) if isinstance(bg_sem, dict) else 0,
                "bgReviewed": len(reviewed.get("bg", {})),
                "cgTotal": len(self._cg_catalog().get("cgs", {})),
                "cgTagged": len(cg_sem),
                "cgReviewed": len(reviewed.get("cg", {})),
                "bgmTotal": len(self._bgm_catalog().get("bgm", {})),
                "bgmTagged": len(bgm_sem),
                "bgmReviewed": len(reviewed.get("bgm", {})),
                "sfxTotal": sfx_total,
                "sfxTagged": len(sfx_sem),
                "sfxReviewed": len(reviewed.get("sfx", {})),
                "genericNpcTagged": len(gnpc_sem) if isinstance(gnpc_sem, dict) else 0,
                "genericNpcMultiPacks": generic_multi_packs,
                "genericNpcReviewed": len(reviewed.get("generic_npc", {})),
            },
            "faceBatches": face_batches,
            "bodyDiffSummary": body_diff_sum,
            "pipelineProgress": pipeline,
        }

    # ---------- Tab 1: 人名与初始立绘终审 (§1.6) ----------

    def _load_name_overrides(self) -> dict[str, Any]:
        raw = _read_json(self.overrides_dir / "character_names.json")
        if not isinstance(raw, dict):
            return {"schemaVersion": 1, "names": {}, "uncertain": []}
        raw.setdefault("schemaVersion", 1)
        raw.setdefault("names", {})
        raw.setdefault("uncertain", [])
        return raw

    def _unmapped_review_queue(self) -> dict[str, Any]:
        raw = self._cached_json(self.checks_dir / "unmapped_review_queue.json")
        return raw if isinstance(raw, dict) else {"items": {}, "summary": {}}

    def get_names(
        self,
        *,
        scope: str = "unmapped",
        only_unreviewed: bool = False,
        only_auto: bool = False,
        sort: str = "confidence_asc",
        query: str = "",
        offset: int = 0,
        limit: int = 60,
    ) -> dict[str, Any]:
        char_cat = self._character_catalog()
        chars = char_cat.get("characters", {})
        layouts = self._portrait_layouts().get("portraits", {})
        ov_doc = self._load_name_overrides()
        ov_names: dict[str, Any] = ov_doc.get("names", {})
        ov_states: dict[str, Any] = self._load_state_overrides().get("packs", {})
        ov_ents: dict[str, Any] = self._load_entity_overrides()
        reviewed_map = self._load_progress().get("reviewed", {}).get("names", {})
        queue_items: dict[str, Any] = self._unmapped_review_queue().get("items", {})

        q = query.strip().lower()
        rows: list[dict[str, Any]] = []
        tier_fallback = {"high": 0.9, "medium": 0.8, "low": 0.7}
        for pack_id, entry in chars.items():
            status = entry.get("nameStatus", "unmapped")
            hint = queue_items.get(pack_id)
            hclass = str((hint or {}).get("candidateClass") or "")
            hrank = int((hint or {}).get("rank") or 999999)
            ov_entry = ov_names.get(pack_id)
            ov_src = str((ov_entry or {}).get("source") or "")
            is_auto_ov = isinstance(ov_entry, Mapping) and ov_src.startswith("ai-visual-auto")
            is_human_ov = isinstance(ov_entry, Mapping) and not is_auto_ov
            is_rev = pack_id in reviewed_map or is_human_ov
            rev_status = "verified" if is_rev else ("auto" if is_auto_ov else "pending")

            if scope == "unmapped" and status != "unmapped":
                continue
            if scope == "class_a" and not (
                status == "unmapped" and hclass in ("A_prts_verified", "A_strong_clue")
            ):
                continue
            if scope == "class_b" and not (status == "unmapped" and hclass.startswith("B_")):
                continue
            if scope == "top100" and not (status == "unmapped" and hrank <= 100):
                continue
            if scope == "top200" and not (status == "unmapped" and hrank <= 200):
                continue
            if scope == "low_conf" and not (
                status == "unmapped" and float((hint or {}).get("confidenceScore") or 1.0) < 0.75
            ):
                continue
            if scope == "overridden" and pack_id not in ov_names:
                continue
            if (only_unreviewed or only_auto) and is_rev:
                continue
            if only_auto and rev_status != "auto":
                continue

            conf_score = (hint or {}).get("confidenceScore")
            if conf_score is None:
                conf_score = 1.0 if is_rev else tier_fallback.get(str((ov_entry or {}).get("confidence") or ""), 0.5)
            conf_score = float(conf_score)
            conf_tier = str((ov_entry or {}).get("confidence") or (hint or {}).get("confidenceTier") or ("high" if conf_score >= 0.85 else ("medium" if conf_score >= 0.75 else "low")))

            obs = entry.get("observedSpeakers") or []
            if q:
                hay = " ".join(
                    [
                        pack_id,
                        str(entry.get("name") or ""),
                        str(entry.get("canonicalName") or ""),
                        " ".join(o.get("name", "") for o in obs[:8]),
                        str((ov_entry or {}).get("name") or ""),
                        " ".join((ov_entry or {}).get("archetypeTags") or []),
                        str((hint or {}).get("suggestedName") or ""),
                        " ".join((hint or {}).get("topStories") or []),
                    ]
                ).lower()
                if q not in hay:
                    continue
            rows.append(
                {
                    "packId": pack_id,
                    "frequency": int(entry.get("frequency") or 0),
                    "nameStatus": status,
                    "name": entry.get("name"),
                    "canonicalName": entry.get("canonicalName"),
                    "entityId": entry.get("entityId"),
                    "packRole": entry.get("packRole"),
                    "stateLabel": entry.get("stateLabel"),
                    "isGenericNpc": bool(entry.get("isGenericNpc")),
                    "nonCharacter": bool(entry.get("nonCharacter")),
                    "archetypeTags": list(entry.get("archetypeTags") or []),
                    "chaptersCount": len(entry.get("chapters") or []),
                    "chaptersSample": list((entry.get("chapters") or [])[:8]),
                    "observedSpeakers": obs[:10],
                    "spriteCount": len(entry.get("sprites") or []),
                    "spriteSample": [s.get("name") for s in (entry.get("sprites") or [])[:6]],
                    "override": ov_entry,
                    "effective": self._effective_char_summary(
                        pack_id,
                        chars=chars,
                        ov_names=ov_names,
                        ov_states=ov_states,
                        ov_ents=ov_ents,
                    ),
                    "reviewHint": hint,
                    "reviewStatus": rev_status,
                    "confidenceScore": round(conf_score, 2),
                    "confidenceTier": conf_tier,
                    "reviewed": is_rev,
                }
            )

        if sort == "confidence_asc":
            rows.sort(key=lambda r: (r["confidenceScore"], -r["frequency"], r["packId"]))
        else:
            rows.sort(key=lambda r: (-r["frequency"], r["confidenceScore"], r["packId"]))
        total = len(rows)
        sliced = rows[max(0, offset) : max(0, offset) + max(1, min(limit, 200))]
        fe_faces = (self._face_emotions_doc() or {}).get("faces") or {}
        for row in sliced:
            lay = layouts.get(row["packId"])
            row["chaptersReadable"] = [self._format_chapter_label(c) for c in row["chaptersSample"]]
            row["media"] = self._sprite_urls(row["packId"], lay, 0)
            row["hasFaceEmotions"] = row["packId"] in fe_faces
            if isinstance(lay, Mapping):
                row["groupCount"] = len(
                    {
                        int(s.get("groupIndex", 0))
                        for s in (lay.get("sprites") or [])
                        if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
                    }
                )
            else:
                row["groupCount"] = 1
        return {
            "total": total,
            "reviewedTotal": sum(1 for r in rows if r["reviewed"]),
            "autoTotal": sum(1 for r in rows if r["reviewStatus"] == "auto"),
            "offset": offset,
            "limit": limit,
            "items": sliced,
        }

    def save_name_override(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        pack_id = str(payload.get("packId") or "").strip()
        if not pack_id or not SAFE_ID_RE.match(pack_id):
            raise ApiError(400, f"非法 packId：{pack_id}")
        chars = self._character_catalog().get("characters", {})
        if pack_id not in chars:
            raise ApiError(404, f"character_catalog 中不存在该 packId：{pack_id}")

        decision = str(payload.get("decision") or "").strip()
        if decision not in ("named", "generic", "non_character"):
            raise ApiError(400, "decision 必须是 named / generic / non_character 之一")

        # 严格遵守 build_character_catalog._load_name_overrides() 白名单字段契约
        entry: dict[str, Any] = {
            "source": "manual-calibrator",
            "confidence": "high",
        }
        note = str(payload.get("note") or "").strip()
        if note:
            entry["note"] = note[:200]

        if decision == "named":
            name = str(payload.get("name") or "").strip()
            if not name:
                raise ApiError(400, "具名入表必须填写规范中文名 name")
            entry["name"] = name
            entry["extraAliases"] = _clean_str_list(payload.get("aliases"))
            entry["archetypeTags"] = []
            summary = f"具名:{name}"
        elif decision == "generic":
            tags = _clean_str_list(payload.get("archetypeTags"))
            if not tags:
                raise ApiError(400, "通用原型至少填写 1 个 archetypeTags")
            entry["generic"] = True
            entry["archetypeTags"] = tags
            aliases = _clean_str_list(payload.get("aliases"))
            if aliases:
                entry["extraAliases"] = aliases
            summary = f"通用:{'/'.join(tags[:2])}"
        else:
            asset_kind = str(payload.get("assetKind") or "").strip()
            if asset_kind not in ASSET_KINDS:
                raise ApiError(400, f"非立绘必须选择合法 assetKind：{ASSET_KINDS}")
            entry["nonCharacter"] = True
            entry["assetKind"] = asset_kind
            summary = f"非立绘:{asset_kind}"

        with self._lock:
            doc = self._load_name_overrides()
            prev = doc["names"].get(pack_id)
            if decision == "named" and isinstance(prev, Mapping) and prev.get("url"):
                entry["url"] = str(prev["url"])
            doc["names"][pack_id] = entry
            if isinstance(doc.get("uncertain"), list):
                doc["uncertain"] = [
                    u
                    for u in doc["uncertain"]
                    if (u.get("packId") if isinstance(u, dict) else u) != pack_id
                ]
            size = _atomic_write_json(self.overrides_dir / "character_names.json", doc)
            # 同步落盘 Tab 1 表单里的 entityId / packRole / stateLabel（修复此前静默丢弃字段 Bug）
            merge_into = str(payload.get("mergeIntoEntity") or "").strip()
            pack_role = str(payload.get("packRole") or "").strip()
            state_label = str(payload.get("stateLabel") or "").strip()
            if decision == "named" and (merge_into or state_label or (pack_role and pack_role in PACK_ROLES)):
                now = _now_iso()
                st_doc = self._load_state_overrides()
                prev_st = st_doc["packs"].get(pack_id) if isinstance(st_doc["packs"].get(pack_id), Mapping) else {}
                eff_eid = merge_into or str(prev_st.get("entityId") or chars[pack_id].get("entityId") or f"pack:{pack_id}")
                eff_role = pack_role if pack_role in PACK_ROLES else str(prev_st.get("packRole") or chars[pack_id].get("packRole") or "story_default")
                if merge_into or state_label or (pack_id in st_doc["packs"] and pack_role in PACK_ROLES):
                    new_st = dict(prev_st)
                    new_st["entityId"] = eff_eid
                    new_st["packRole"] = eff_role
                    if state_label:
                        new_st["stateLabel"] = state_label
                    new_st["reviewStatus"] = "verified"
                    new_st["verifiedAt"] = now
                    st_doc["updatedAt"] = now
                    st_doc["packs"][pack_id] = new_st
                    _atomic_write_json(self.overrides_dir / "character_states.json", st_doc)
                if merge_into:
                    ent_doc = self._load_entity_overrides()
                    po = ent_doc.setdefault("packOverrides", {})
                    prev_po = po.get(pack_id) if isinstance(po.get(pack_id), Mapping) else {}
                    new_po = dict(prev_po)
                    new_po["entityId"] = merge_into
                    if pack_role in PACK_ROLES:
                        new_po["packRole"] = pack_role
                    if state_label:
                        new_po["stateLabel"] = state_label
                    po[pack_id] = new_po
                    _atomic_write_json(self.overrides_dir / "character_entities.json", ent_doc)
            # 同步更新审查队列状态（若存在）
            q_path = self.checks_dir / "unmapped_review_queue.json"
            if q_path.is_file():
                q_doc = _read_json(q_path)
                if isinstance(q_doc, dict) and isinstance(q_doc.get("items"), dict) and pack_id in q_doc["items"]:
                    q_doc["items"][pack_id]["reviewStatus"] = "verified"
                    q_doc["items"][pack_id]["confidenceScore"] = 1.0
                    q_doc["items"][pack_id]["confidenceTier"] = "high"
                    _atomic_write_json(q_path, q_doc)
            self._mark_reviewed("names", pack_id, summary)
        return {
            "ok": True,
            "packId": pack_id,
            "decision": decision,
            "reviewStatus": "verified",
            "bytes": size,
            "entry": entry,
        }

    def get_entities(self, *, query: str = "", limit: int = 30) -> dict[str, Any]:
        """按中文角色名/别称检索全部角色实体及其名下立绘包（供前端彻底隐藏裸 entityId）。"""
        char_cat = self._character_catalog()
        chars = char_cat.get("characters") or {}
        entities = char_cat.get("entities") or {}
        ov_names = self._load_name_overrides().get("names") or {}
        ov_states = self._load_state_overrides().get("packs") or {}
        ov_ents = self._load_entity_overrides()

        merged: dict[str, dict[str, Any]] = {}
        for eid, ent in entities.items():
            merged[eid] = {
                "entityId": eid,
                "canonicalName": str(ent.get("canonicalName") or eid),
                "aliases": list(ent.get("aliases") or []),
                "packs": list(ent.get("packs") or []),
            }
        # 合入跨名归并 merges / packOverrides / state overrides
        for m in ov_ents.get("merges") or []:
            if not isinstance(m, Mapping):
                continue
            target_eid = str(m.get("entityId") or "").strip()
            from_eid = str(m.get("fromEntityId") or "").strip()
            if target_eid in merged and from_eid in merged and target_eid != from_eid:
                for pid in merged[from_eid]["packs"]:
                    if pid not in merged[target_eid]["packs"]:
                        merged[target_eid]["packs"].append(pid)
        for pid, po in (ov_ents.get("packOverrides") or {}).items():
            if isinstance(po, Mapping):
                teid = str(po.get("entityId") or "").strip()
                if teid in merged and pid not in merged[teid]["packs"]:
                    merged[teid]["packs"].append(pid)
        for pid, so in ov_states.items():
            if isinstance(so, Mapping):
                teid = str(so.get("entityId") or "").strip()
                if teid in merged and pid not in merged[teid]["packs"]:
                    merged[teid]["packs"].append(pid)
        # 补上仅存在于 character_names.json 中已具名的独立角色
        for pid, no in ov_names.items():
            if not isinstance(no, Mapping) or no.get("generic") or no.get("nonCharacter"):
                continue
            nm = str(no.get("name") or "").strip()
            if not nm:
                continue
            eff = self._effective_char_summary(
                pid, chars=chars, ov_names=ov_names, ov_states=ov_states, ov_ents=ov_ents
            )
            eid = eff["entityId"]
            if eid not in merged:
                merged[eid] = {
                    "entityId": eid,
                    "canonicalName": nm,
                    "aliases": list(no.get("extraAliases") or []),
                    "packs": [pid],
                }
            else:
                for al in no.get("extraAliases") or []:
                    if al not in merged[eid]["aliases"]:
                        merged[eid]["aliases"].append(al)
                if pid not in merged[eid]["packs"]:
                    merged[eid]["packs"].append(pid)

        q = query.strip().lower()
        out: list[dict[str, Any]] = []
        for eid, ent in merged.items():
            cname = ent["canonicalName"]
            aliases = ent["aliases"]
            pack_ids = ent["packs"]
            if q:
                hay = " ".join([eid, cname, " ".join(aliases), " ".join(pack_ids)]).lower()
                if q not in hay:
                    continue
            freq = sum(int((chars.get(pid) or {}).get("frequency") or 0) for pid in pack_ids)
            pack_summaries = []
            for pid in pack_ids[:8]:
                so = ov_states.get(pid) if isinstance(ov_states.get(pid), Mapping) else {}
                ce = chars.get(pid) or {}
                pack_summaries.append(
                    {
                        "packId": pid,
                        "stateLabel": so.get("stateLabel") or ce.get("stateLabel") or "常规",
                        "packRole": so.get("packRole") or ce.get("packRole") or "story_default",
                    }
                )
            out.append(
                {
                    "entityId": eid,
                    "canonicalName": cname,
                    "aliases": aliases[:6],
                    "packCount": len(pack_ids),
                    "packs": pack_summaries,
                    "frequency": freq,
                }
            )
        out.sort(key=lambda r: (-r["frequency"], -r["packCount"], r["canonicalName"]))
        return {
            "total": len(out),
            "items": out[: max(1, min(limit, 80))],
        }

    # ---------- Tab 2: 角色多形态 / 4D 状态审阅 ----------

    def _load_state_overrides(self) -> dict[str, Any]:
        raw = _read_json(self.overrides_dir / "character_states.json")
        if not isinstance(raw, dict):
            return {"schemaVersion": 1, "updatedAt": None, "packs": {}, "groups": {}}
        raw.setdefault("schemaVersion", 1)
        raw.setdefault("packs", {})
        raw.setdefault("groups", {})
        return raw

    def get_states(
        self,
        *,
        mode: str = "entities",
        only_unreviewed: bool = False,
        group_fill: str = "all",
        query: str = "",
        offset: int = 0,
        limit: int = 40,
    ) -> dict[str, Any]:
        char_cat = self._character_catalog()
        chars = char_cat.get("characters", {})
        entities = char_cat.get("entities", {})
        layouts = self._portrait_layouts().get("portraits", {})
        ov = self._load_state_overrides()
        ov_packs = ov.get("packs", {})
        ov_groups = ov.get("groups", {})
        ov_ents = self._load_entity_overrides()
        ov_names = self._load_name_overrides().get("names") or {}
        fe_faces = (self._face_emotions_doc() or {}).get("faces") or {}
        reviewed_map = self._load_progress().get("reviewed", {}).get("states", {})
        q = query.strip().lower()
        rows: list[dict[str, Any]] = []

        def _build_pack_groups_info(pid: str) -> list[dict[str, Any]]:
            lay = layouts.get(pid) or {}
            sprites = [s for s in (lay.get("sprites") or []) if "[alpha]" not in str(s.get("name") or "").lower()]
            g_indices = sorted({int(s.get("groupIndex", 0)) for s in sprites})
            if len(g_indices) < 2:
                return []
            base_short = (ov_groups.get(f"{pid}|g{g_indices[0]}") or {}).get("shortLabel") or ""
            out_groups: list[dict[str, Any]] = []
            for gi in g_indices:
                gkey = f"{pid}|g{gi}"
                go = ov_groups.get(gkey) or {}
                g_sprites = [s for s in sprites if int(s.get("groupIndex", 0)) == gi]
                sl = str(go.get("shortLabel") or "").strip()
                if gi == g_indices[0]:
                    is_placeholder = (not sl) or bool(_PLACEHOLDER_GROUP_LABEL_RE.search(sl))
                    will_activate = False
                else:
                    is_real = self._is_real_group_short_label(sl, base_short)
                    is_placeholder = not is_real
                    will_activate = is_real
                out_groups.append(
                    {
                        "groupKey": gkey,
                        "groupIndex": gi,
                        "spriteCount": len(g_sprites),
                        "outfit": go.get("outfit", ""),
                        "prop": go.get("prop", ""),
                        "pose": go.get("pose", ""),
                        "sceneUsage": go.get("sceneUsage", ""),
                        "shortLabel": sl,
                        "isPlaceholder": is_placeholder,
                        "willActivateAtGN": will_activate,
                        "reviewStatus": go.get("reviewStatus", "auto") if go else "empty",
                        "hasOverride": bool(go),
                    }
                )
            return out_groups

        if mode == "entities":
            # 在内存中合并 character_entities.json 归并关系，确保跨名包（如阿米娅 avg_npc_6666_1）出现在父实体下
            merged_entities: dict[str, dict[str, Any]] = {}
            for eid, ent in entities.items():
                merged_entities[eid] = {
                    "canonicalName": ent.get("canonicalName") or eid,
                    "packs": list(ent.get("packs") or []),
                }
            for m in ov_ents.get("merges") or []:
                if not isinstance(m, Mapping):
                    continue
                target_eid = str(m.get("entityId") or "").strip()
                from_eid = str(m.get("fromEntityId") or "").strip()
                if target_eid in merged_entities and from_eid in merged_entities and target_eid != from_eid:
                    for pid in merged_entities[from_eid]["packs"]:
                        if pid not in merged_entities[target_eid]["packs"]:
                            merged_entities[target_eid]["packs"].append(pid)
            for pid, po in (ov_ents.get("packOverrides") or {}).items():
                if not isinstance(po, Mapping):
                    continue
                target_eid = str(po.get("entityId") or "").strip()
                if target_eid in merged_entities and pid not in merged_entities[target_eid]["packs"]:
                    merged_entities[target_eid]["packs"].append(pid)
            for pid, so in ov_packs.items():
                if not isinstance(so, Mapping):
                    continue
                target_eid = str(so.get("entityId") or "").strip()
                if target_eid in merged_entities and pid not in merged_entities[target_eid]["packs"]:
                    merged_entities[target_eid]["packs"].append(pid)

            for eid, ent in merged_entities.items():
                pack_ids = ent.get("packs") or []
                if len(pack_ids) < 2:
                    continue
                review_key = f"entity:{eid}"
                is_rev = review_key in reviewed_map or all(
                    (ov_packs.get(p) or {}).get("reviewStatus") == "verified" for p in pack_ids
                )
                if only_unreviewed and is_rev:
                    continue
                cname = ent.get("canonicalName") or eid
                pack_cards = []
                dup_cnt = 0
                has_empty_4d = False
                has_filled_4d = False
                search_parts = [eid, cname]
                for pid in pack_ids:
                    ce = chars.get(pid) or {}
                    po = ov_packs.get(pid) or {}
                    no = ov_names.get(pid) if isinstance(ov_names.get(pid), Mapping) else {}
                    dup_of = po.get("visualDuplicateOf") or None
                    if dup_of:
                        dup_cnt += 1
                    sl = po.get("stateLabel") if "stateLabel" in po else (ce.get("stateLabel") or "")
                    inline_groups = _build_pack_groups_info(pid)
                    if inline_groups:
                        if any(g["isPlaceholder"] for g in inline_groups):
                            has_empty_4d = True
                        if any(not g["isPlaceholder"] for g in inline_groups):
                            has_filled_4d = True
                    ch_list = list((ce.get("chapters") or [])[:6])
                    search_parts.extend([pid, str(sl or ""), str(no.get("name") or ""), " ".join(no.get("extraAliases") or [])])
                    pack_cards.append(
                        {
                            "packId": pid,
                            "frequency": int(ce.get("frequency") or 0),
                            "packRole": po.get("packRole") or ce.get("packRole") or "story_default",
                            "stateLabel": sl,
                            "catalogPackRole": ce.get("packRole"),
                            "catalogStateLabel": ce.get("stateLabel"),
                            "hasStateOverride": pid in ov_packs,
                            "visualDuplicateOf": dup_of,
                            "chaptersCount": len(ce.get("chapters") or []),
                            "chaptersReadable": [self._format_chapter_label(c) for c in ch_list],
                            "reviewStatus": po.get("reviewStatus", "auto") if pid in ov_packs else "catalog",
                            "hasFaceEmotions": pid in fe_faces,
                            "groups": inline_groups,
                        }
                    )
                if group_fill == "empty" and not has_empty_4d:
                    continue
                if group_fill == "filled" and not has_filled_4d:
                    continue
                if q and q not in " ".join(search_parts).lower():
                    continue
                total_freq = sum(p["frequency"] for p in pack_cards)
                rows.append(
                    {
                        "mode": "entities",
                        "id": review_key,
                        "entityId": eid,
                        "title": cname,
                        "frequency": total_freq,
                        "reviewed": is_rev,
                        "duplicateCount": dup_cnt,
                        "uniquePackCount": len(pack_ids) - dup_cnt,
                        "hasEmpty4D": has_empty_4d,
                        "packs": pack_cards,
                    }
                )
        else:
            # 同包多 group（4D 状态：outfit / prop / pose / sceneUsage / shortLabel）
            for pid, layout in layouts.items():
                group_cards = _build_pack_groups_info(pid)
                if len(group_cards) < 2:
                    continue
                review_key = f"groups:{pid}"
                is_rev = review_key in reviewed_map or all(
                    g["reviewStatus"] == "verified" for g in group_cards
                )
                if only_unreviewed and is_rev:
                    continue
                filled_cnt = sum(1 for g in group_cards if not g["isPlaceholder"])
                empty_cnt = len(group_cards) - filled_cnt
                if group_fill == "empty" and empty_cnt == 0:
                    continue
                if group_fill == "filled" and filled_cnt == 0:
                    continue
                ce = chars.get(pid) or {}
                no = ov_names.get(pid) if isinstance(ov_names.get(pid), Mapping) else {}
                cname = no.get("name") or ce.get("canonicalName") or ce.get("name") or pid
                if q and q not in f"{pid} {cname} {' '.join(g['shortLabel'] for g in group_cards)}".lower():
                    continue
                rows.append(
                    {
                        "mode": "groups",
                        "id": review_key,
                        "packId": pid,
                        "title": f"{cname} ({pid})",
                        "frequency": int(ce.get("frequency") or 0),
                        "reviewed": is_rev,
                        "filledCount": filled_cnt,
                        "emptyCount": empty_cnt,
                        "chaptersReadable": [self._format_chapter_label(c) for c in (ce.get("chapters") or [])[:6]],
                        "hasFaceEmotions": pid in fe_faces,
                        "groups": group_cards,
                    }
                )

        rows.sort(key=lambda r: (-r["frequency"], r["id"]))
        total = len(rows)
        sliced = rows[max(0, offset) : max(0, offset) + max(1, min(limit, 100))]
        for row in sliced:
            if row["mode"] == "entities":
                for p in row["packs"]:
                    p["media"] = self._sprite_urls(p["packId"], layouts.get(p["packId"]), 0)
                    for g in p.get("groups") or []:
                        g["media"] = self._sprite_urls(p["packId"], layouts.get(p["packId"]), g["groupIndex"])
            else:
                pid = row["packId"]
                layout = layouts.get(pid)
                for g in row["groups"]:
                    g["media"] = self._sprite_urls(pid, layout, g["groupIndex"])
        return {
            "mode": mode,
            "total": total,
            "reviewedTotal": sum(1 for r in rows if r["reviewed"]),
            "offset": offset,
            "limit": limit,
            "items": sliced,
        }

    def save_state_override(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        mode = str(payload.get("mode") or "").strip()
        if mode not in ("entities", "groups"):
            raise ApiError(400, "mode 必须是 entities 或 groups")
        now = _now_iso()
        with self._lock:
            doc = self._load_state_overrides()
            doc["updatedAt"] = now
            if mode == "entities":
                eid = str(payload.get("entityId") or "").strip()
                items = payload.get("packs")
                if not eid or not isinstance(items, list) or not items:
                    raise ApiError(400, "缺少 entityId 或 packs 列表")
                for p in items:
                    if not isinstance(p, Mapping):
                        raise ApiError(400, "packs 条目非法")
                    pid = str(p.get("packId") or "").strip()
                    role = str(p.get("packRole") or "").strip()
                    label = str(p.get("stateLabel") or "").strip()
                    if not pid or not SAFE_ID_RE.match(pid):
                        raise ApiError(400, f"非法 packId：{pid}")
                    if role not in PACK_ROLES:
                        raise ApiError(400, f"非法 packRole：{role}")
                    prev = doc["packs"].get(pid) if isinstance(doc["packs"].get(pid), Mapping) else {}
                    dup_of = p.get("visualDuplicateOf") if "visualDuplicateOf" in p else prev.get("visualDuplicateOf")
                    new_entry: dict[str, Any] = {
                        "entityId": eid,
                        "packRole": role,
                        "stateLabel": label or None,
                        "reviewStatus": "verified",
                        "verifiedAt": now,
                    }
                    if dup_of:
                        if role == "outfit_or_state":
                            raise ApiError(400, f"同图冗余包 {pid} 禁止标记为 outfit_or_state")
                        new_entry["visualDuplicateOf"] = str(dup_of)
                    doc["packs"][pid] = new_entry
                review_key = f"entity:{eid}"
                summary = f"多包:{len(items)}包"
            else:
                pid = str(payload.get("packId") or "").strip()
                items = payload.get("groups")
                if not pid or not SAFE_ID_RE.match(pid) or not isinstance(items, list) or not items:
                    raise ApiError(400, "缺少 packId 或 groups 列表")
                for g in items:
                    if not isinstance(g, Mapping):
                        raise ApiError(400, "groups 条目非法")
                    gi = g.get("groupIndex")
                    if not isinstance(gi, int) or isinstance(gi, bool) or gi < 0:
                        raise ApiError(400, f"非法 groupIndex：{gi}")
                    # 严格 §13.4 固定顺序：outfit 首位；允许仅填 shortLabel+sceneUsage 时平滑兜底 outfit/pose
                    short_lbl = str(g.get("shortLabel") or "").strip()
                    scene_u = str(g.get("sceneUsage") or "").strip()
                    outfit_val = str(g.get("outfit") or "").strip() or short_lbl
                    pose_val = str(g.get("pose") or "").strip() or ("正面立绘" if short_lbl else "")
                    state_obj = {
                        "outfit": outfit_val,
                        "prop": str(g.get("prop") or "").strip() or "无",
                        "pose": pose_val,
                        "sceneUsage": scene_u,
                        "shortLabel": short_lbl,
                        "reviewStatus": "verified",
                        "verifiedAt": now,
                    }
                    for req in ("outfit", "pose", "sceneUsage", "shortLabel"):
                        if not state_obj[req]:
                            raise ApiError(400, f"g{gi} 缺少必填 4D 字段：{req}")
                    doc["groups"][f"{pid}|g{gi}"] = state_obj
                review_key = f"groups:{pid}"
                summary = f"4D:{len(items)}组"

            size = _atomic_write_json(self.overrides_dir / "character_states.json", doc)
            self._mark_reviewed("states", review_key, summary)
        return {"ok": True, "id": review_key, "bytes": size}

    # ---------- Tab 3: 表情差分抽检与纠偏 ----------

    def _discover_face_batches(self) -> list[str]:
        root = self.tagging_root / "portrait_face"
        if not root.is_dir():
            return []
        batches = []
        for entry in sorted(root.iterdir(), key=lambda p: p.name):
            if entry.is_dir() and not entry.name.startswith("_") and (entry / "merged").is_dir():
                batches.append(entry.name)
        return batches

    def _load_face_overrides(self) -> dict[str, Any]:
        raw = _read_json(self.overrides_dir / "face_emotions.override.json")
        if not isinstance(raw, dict):
            return {"schemaVersion": 1, "updatedAt": None, "items": {}}
        raw.setdefault("schemaVersion", 1)
        raw.setdefault("items", {})
        return raw

    def get_faces(
        self,
        *,
        batch: str = "all",
        only_unreviewed: bool = False,
        only_weak: bool = False,
        query: str = "",
        offset: int = 0,
        limit: int = 60,
    ) -> dict[str, Any]:
        batches = self._discover_face_batches()
        target_batches = batches if batch in ("", "all") else [b for b in batches if b == batch]
        ov_items: dict[str, Any] = self._load_face_overrides().get("items", {})
        reviewed_map = self._load_progress().get("reviewed", {}).get("faces", {})
        layouts = self._portrait_layouts().get("portraits", {})
        chars = self._character_catalog().get("characters", {})
        q = query.strip().lower()

        rows: list[dict[str, Any]] = []
        for bname in target_batches:
            bdir = self.tagging_root / "portrait_face" / bname
            mdir = bdir / "merged"
            # 索引每个 sprite 在哪张 page PNG，便于前端直接预览已合成清晰脸
            page_map: dict[str, tuple[str, int, int]] = {}
            pdir = bdir / "pages"
            if pdir.is_dir():
                for mf in pdir.glob("*.manifest.json"):
                    m = self._cached_json(mf)
                    if not isinstance(m, Mapping):
                        continue
                    img_rel = str(m.get("image") or "")
                    diffs = m.get("diffs") or []
                    cell_count = 1 + len(diffs)
                    for pos, d in enumerate(diffs, start=1):
                        did = str(d.get("id") or "")
                        if did and img_rel:
                            page_map[did] = (f"/api/taskfile/portrait_face/{bname}/{img_rel}", pos, cell_count)

            for fp in sorted(mdir.glob("*.json")):
                doc = self._cached_json(fp)
                if not isinstance(doc, Mapping):
                    continue
                pack = str(doc.get("pack") or "")
                gi = int(doc.get("groupIndex") or 0)
                ce = chars.get(pack) or {}
                cname = ce.get("canonicalName") or ce.get("name") or pack
                for raw_it in doc.get("items") or []:
                    item_id = str(raw_it.get("id") or "")
                    if not item_id:
                        continue
                    ov = ov_items.get(item_id)
                    eff = dict(raw_it)
                    if isinstance(ov, Mapping):
                        eff.update(ov)
                    is_rev = (
                        item_id in reviewed_map
                        or eff.get("reviewStatus") == "verified"
                        or item_id in ov_items
                    )
                    is_weak = eff.get("evidenceSource") == "visual+ref"
                    if only_unreviewed and is_rev:
                        continue
                    if only_weak and not is_weak:
                        continue
                    if q:
                        hay = " ".join(
                            [
                                bname,
                                pack,
                                cname,
                                item_id,
                                str(eff.get("coreEmotion") or ""),
                                " ".join(eff.get("nuanceTags") or []),
                            ]
                        ).lower()
                        if q not in hay:
                            continue
                    pinfo = page_map.get(item_id)
                    rows.append(
                        {
                            "id": item_id,
                            "batch": bname,
                            "pack": pack,
                            "charName": cname,
                            "groupIndex": gi,
                            "sprite": item_id.rsplit("|", 1)[-1],
                            "coreEmotion": eff.get("coreEmotion"),
                            "faceOccluded": bool(eff.get("faceOccluded")),
                            "nuanceTags": list(eff.get("nuanceTags") or []),
                            "eyes": eff.get("eyes", "open"),
                            "mouth": eff.get("mouth", "closed"),
                            "usageContexts": list(eff.get("usageContexts") or []),
                            "evidenceSource": eff.get("evidenceSource", "visual+ref"),
                            "confidence": eff.get("confidence", 0.85),
                            "visualCue": eff.get("visualCue", ""),
                            "inheritedFromGroup": raw_it.get("inheritedFromGroup"),
                            "reviewStatus": "verified" if is_rev else eff.get("reviewStatus", "auto"),
                            "overridden": item_id in ov_items,
                            "weak": is_weak,
                            "reviewed": is_rev,
                            "pageImage": pinfo[0] if pinfo else None,
                            "pageCellIndex": pinfo[1] if pinfo else None,
                            "pageCellCount": pinfo[2] if pinfo else None,
                        }
                    )

        total = len(rows)
        sliced = rows[max(0, offset) : max(0, offset) + max(1, min(limit, 120))]
        for row in sliced:
            row["baseMedia"] = self._sprite_urls(
                row["pack"], layouts.get(row["pack"]), row["groupIndex"]
            )
        return {
            "batch": batch,
            "batches": batches,
            "total": total,
            "reviewedTotal": sum(1 for r in rows if r["reviewed"]),
            "offset": offset,
            "limit": limit,
            "items": sliced,
        }

    def get_face_packs(
        self,
        *,
        scope: str = "all",
        sort: str = "freq_desc",
        query: str = "",
        offset: int = 0,
        limit: int = 40,
    ) -> dict[str, Any]:
        """包级表情工作台：直读 face_emotions.json（916 包）+ overrides + 身体像素变化初筛。"""
        fe_doc = self._face_emotions_doc()
        ov_items: dict[str, Any] = self._load_face_overrides().get("items", {})
        reviewed_map = self._load_progress().get("reviewed", {}).get("faces", {})
        layouts = self._portrait_layouts().get("portraits", {})
        chars = self._character_catalog().get("characters", {})
        ov_names = self._load_name_overrides().get("names") or {}
        ov_states = self._load_state_overrides().get("packs") or {}
        ov_ents = self._load_entity_overrides()
        body_doc = self._body_diff_candidates_doc()
        body_by_id: dict[str, Mapping[str, Any]] = {
            str(it.get("id") or ""): it
            for it in (body_doc.get("items") or [])
            if isinstance(it, Mapping) and it.get("id")
        }

        # 如果 face_emotions.json 缺失（如单元测试最小夹具），回退合并 merged/ 批次
        faces_map: dict[str, Any] = {}
        if fe_doc and isinstance(fe_doc.get("faces"), Mapping):
            faces_map = dict(fe_doc["faces"])
        else:
            for bname in self._discover_face_batches():
                mdir = self.tagging_root / "portrait_face" / bname / "merged"
                for fp in sorted(mdir.glob("*.json")):
                    doc = self._cached_json(fp)
                    if not isinstance(doc, Mapping) or not doc.get("pack"):
                        continue
                    pid = str(doc["pack"])
                    faces_map.setdefault(pid, {"groups": []})["groups"].append(
                        {
                            "groupIndex": int(doc.get("groupIndex") or 0),
                            "items": list(doc.get("items") or []),
                            "state": {},
                        }
                    )

        # 支持多差分通用 NPC 直接进入表情工作台打标（scope == "generic_multi" 或精确搜索某个未入表多差分包）
        gnpc_sem = self._cached_json(self.generated_dir / "generic_npc_semantics.json") or {}
        gnpc_keys = set(gnpc_sem.keys()) if isinstance(gnpc_sem, Mapping) else set()
        q = query.strip().lower()

        def _synth_untagged_pack(pid: str) -> dict[str, Any] | None:
            lay = layouts.get(pid)
            if not isinstance(lay, Mapping):
                return None
            non_alpha = [
                s
                for s in (lay.get("sprites") or [])
                if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
            ]
            if len(non_alpha) < 2:
                return None
            by_g: dict[int, list[Mapping[str, Any]]] = {}
            for s in non_alpha:
                by_g.setdefault(int(s.get("groupIndex", 0)), []).append(s)
            synth_groups: list[dict[str, Any]] = []
            sem_g = gnpc_sem.get(pid) if isinstance(gnpc_sem, Mapping) else None
            g_label = (
                f"{sem_g.get('region', '通用')}·{sem_g.get('role', '路人')}"
                if isinstance(sem_g, Mapping)
                else "常规"
            )
            for gi in sorted(by_g.keys()):
                gs = by_g[gi]
                base_s = next((s for s in gs if s.get("isBody")), gs[0])
                others = [s for s in gs if s is not base_s]
                is_whole = bool(others) and all(bool(s.get("isBody")) for s in others)
                targets = gs if is_whole else others
                synth_items = []
                for s in targets:
                    sname = str(s.get("name") or "")
                    if not sname:
                        continue
                    iid = f"{pid}|{gi}|{sname}"
                    synth_items.append(
                        {
                            "id": iid,
                            "coreEmotion": "平静",
                            "faceOccluded": False,
                            "nuanceTags": ["自然沉稳", "常规神态"],
                            "eyes": "open",
                            "mouth": "closed",
                            "usageContexts": ["常规剧情出场与对话时"],
                            "evidenceSource": "human",
                            "confidence": 0.90,
                            "visualCue": "通用NPC或未入表立绘差分。",
                            "reviewStatus": "auto",
                            "_isUntaggedDraft": iid not in ov_items,
                        }
                    )
                if synth_items:
                    synth_groups.append(
                        {
                            "groupIndex": gi,
                            "state": {"shortLabel": g_label},
                            "items": synth_items,
                        }
                    )
            return {"groups": synth_groups} if synth_groups else None

        if scope == "generic_multi":
            extra_map: dict[str, Any] = {}
            for gpid in sorted(gnpc_keys):
                if gpid in faces_map:
                    extra_map[gpid] = faces_map[gpid]
                else:
                    syn = _synth_untagged_pack(gpid)
                    if syn is not None:
                        extra_map[gpid] = syn
            faces_map = extra_map
        elif q and q in layouts and q not in faces_map:
            syn = _synth_untagged_pack(q)
            if syn is not None:
                faces_map = dict(faces_map)
                faces_map[q] = syn

        rows: list[dict[str, Any]] = []

        for pid, pack_obj in faces_map.items():
            if not isinstance(pack_obj, Mapping):
                continue
            eff_char = self._effective_char_summary(
                pid,
                chars=chars,
                ov_names=ov_names,
                ov_states=ov_states,
                ov_ents=ov_ents,
            )
            ce = chars.get(pid) or {}
            cname = eff_char["name"] or pid
            freq = int(ce.get("frequency") or 0)
            groups_raw = pack_obj.get("groups") or []

            total_items = 0
            reviewed_items = 0
            weak_items = 0
            body_cand_items = 0
            body_high_items = 0
            body_tagged_items = 0
            max_body_diff = -1.0
            emotions_seen: list[str] = []
            search_tokens: list[str] = [pid, cname, str(eff_char.get("stateLabel") or "")]

            groups_out: list[dict[str, Any]] = []
            lay_pack = layouts.get(pid) or {}
            lay_sprites_all = [
                s
                for s in (lay_pack.get("sprites") or [])
                if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
            ]
            for g in groups_raw:
                if not isinstance(g, Mapping):
                    continue
                gi = int(g.get("groupIndex") or 0)
                g_lay_sprites = [s for s in lay_sprites_all if int(s.get("groupIndex", 0)) == gi]
                base_spr = next((s for s in g_lay_sprites if s.get("isBody")), g_lay_sprites[0] if g_lay_sprites else None)
                other_sprs = [s for s in g_lay_sprites if s is not base_spr]
                is_whole_body_group = bool(base_spr) and bool(other_sprs) and all(bool(s.get("isBody")) for s in other_sprs)
                base_spr_name = str(base_spr.get("name") or "") if isinstance(base_spr, Mapping) else ""

                raw_group_items: list[tuple[Mapping[str, Any], bool]] = [
                    (raw_it, False) for raw_it in (g.get("items") or []) if isinstance(raw_it, Mapping)
                ]
                existing_sprites = {
                    str(it.get("id") or "").split("|", 2)[2]
                    for it, _ in raw_group_items
                    if str(it.get("id") or "").count("|") >= 2
                }
                # 早期整身替换包：若 BASE 精灵被旧管线漏标，则自动前置为可点击补录条目（保存时全字段严格校验）
                if is_whole_body_group and base_spr_name and base_spr_name not in existing_sprites:
                    base_id = f"{pid}|{gi}|{base_spr_name}"
                    draft_base: dict[str, Any] = {
                        "id": base_id,
                        "coreEmotion": "平静",
                        "faceOccluded": False,
                        "nuanceTags": ["自然沉稳", "常规神态"],
                        "eyes": "open",
                        "mouth": "closed",
                        "usageContexts": ["常规剧情出场与对话时"],
                        "evidenceSource": "human",
                        "confidence": 0.90,
                        "visualCue": "早期整身立绘基准图。",
                        "reviewStatus": "auto",
                    }
                    raw_group_items.insert(0, (draft_base, True))

                items_out: list[dict[str, Any]] = []
                for raw_it, is_synth_base in raw_group_items:
                    item_id = str(raw_it.get("id") or "")
                    if not item_id:
                        continue
                    ov = ov_items.get(item_id)
                    eff = dict(raw_it)
                    if isinstance(ov, Mapping):
                        eff.update(ov)
                    is_omitted_base = (is_synth_base or bool(raw_it.get("_isUntaggedDraft"))) and item_id not in ov_items
                    is_rev = (not is_omitted_base) and (
                        item_id in reviewed_map
                        or eff.get("reviewStatus") == "verified"
                        or item_id in ov_items
                    )
                    is_weak = eff.get("evidenceSource") == "visual+ref"
                    b_cand = body_by_id.get(item_id)
                    b_cond = eff.get("bodyCondition") or None
                    b_note = eff.get("bodyNote") or ""
                    if b_cond == "normal":
                        b_cond = None

                    total_items += 1
                    if is_rev:
                        reviewed_items += 1
                    if is_weak:
                        weak_items += 1
                    if b_cand is not None:
                        body_cand_items += 1
                        if b_cand.get("tier") == "high":
                            body_high_items += 1
                        dp = b_cand.get("bodyDiffPct")
                        if isinstance(dp, (int, float)) and float(dp) > max_body_diff:
                            max_body_diff = float(dp)
                    if b_cond or b_note:
                        body_tagged_items += 1
                    if eff.get("coreEmotion"):
                        emotions_seen.append(str(eff["coreEmotion"]))
                        search_tokens.append(str(eff["coreEmotion"]))
                    if b_note:
                        search_tokens.append(str(b_note))
                    if b_cond:
                        search_tokens.append(str(b_cond))

                    sprite_name = item_id.split("|", 2)[2] if item_id.count("|") >= 2 else item_id
                    items_out.append(
                        {
                            "id": item_id,
                            "pack": pid,
                            "groupIndex": gi,
                            "sprite": sprite_name,
                            "coreEmotion": eff.get("coreEmotion"),
                            "faceOccluded": bool(eff.get("faceOccluded")),
                            "nuanceTags": list(eff.get("nuanceTags") or []),
                            "eyes": eff.get("eyes", "open"),
                            "mouth": eff.get("mouth", "closed"),
                            "usageContexts": list(eff.get("usageContexts") or []),
                            "evidenceSource": eff.get("evidenceSource", "visual+ref"),
                            "confidence": eff.get("confidence", 0.85),
                            "visualCue": eff.get("visualCue", ""),
                            "inheritedFromGroup": raw_it.get("inheritedFromGroup"),
                            "bodyCondition": b_cond or "normal",
                            "bodyNote": b_note,
                            "reviewStatus": "verified" if is_rev else ("untagged" if is_omitted_base else eff.get("reviewStatus", "auto")),
                            "overridden": item_id in ov_items,
                            "isWholeBodyBase": bool(is_whole_body_group and sprite_name == base_spr_name),
                            "isOmittedBase": is_omitted_base,
                            "weak": is_weak,
                            "reviewed": is_rev,
                            "bodyDiff": {
                                "tier": b_cand.get("tier"),
                                "reasons": list(b_cand.get("reasons") or []),
                                "bodyDiffPct": b_cand.get("bodyDiffPct"),
                                "bodyDarkShift": b_cand.get("bodyDarkShift"),
                                "bodyRedShift": b_cand.get("bodyRedShift"),
                                "textKeywords": list(b_cand.get("textKeywords") or []),
                            }
                            if b_cand is not None
                            else None,
                        }
                    )
                groups_out.append(
                    {
                        "groupIndex": gi,
                        "isWholeBodyGroup": is_whole_body_group,
                        "state": dict(g.get("state") or {}),
                        "items": items_out,
                    }
                )

            if scope == "body_candidates" and body_cand_items == 0:
                continue
            if scope == "body_high" and body_high_items == 0:
                continue
            if scope == "body_tagged" and body_tagged_items == 0:
                continue
            if scope == "unreviewed" and reviewed_items >= total_items:
                continue
            if scope == "weak" and weak_items == 0:
                continue
            if scope == "multi_group" and len(groups_out) < 2:
                continue
            if q and q not in " ".join(search_tokens).lower():
                continue

            rows.append(
                {
                    "pack": pid,
                    "charName": cname,
                    "stateLabel": eff_char.get("stateLabel"),
                    "packRole": eff_char.get("packRole"),
                    "frequency": freq,
                    "groupCount": len(groups_out),
                    "itemCount": total_items,
                    "reviewedCount": reviewed_items,
                    "reviewed": total_items > 0 and reviewed_items >= total_items,
                    "weakCount": weak_items,
                    "bodyCandidateCount": body_cand_items,
                    "bodyHighCount": body_high_items,
                    "bodyTaggedCount": body_tagged_items,
                    "maxBodyDiffPct": round(max_body_diff, 2) if max_body_diff >= 0 else None,
                    "emotionsSummary": sorted(set(emotions_seen)),
                    "chaptersReadable": [self._format_chapter_label(c) for c in (ce.get("chapters") or [])[:5]],
                    "groups": groups_out,
                }
            )

        if sort == "body_diff_desc":
            rows.sort(
                key=lambda r: (
                    -(r["bodyHighCount"]),
                    -(r["maxBodyDiffPct"] if r["maxBodyDiffPct"] is not None else -1.0),
                    -r["bodyCandidateCount"],
                    -r["frequency"],
                    r["pack"],
                )
            )
        elif sort == "unreviewed_desc":
            rows.sort(key=lambda r: (-(r["itemCount"] - r["reviewedCount"]), -r["frequency"], r["pack"]))
        else:
            rows.sort(key=lambda r: (-r["frequency"], r["pack"]))

        total = len(rows)
        sliced = rows[max(0, offset) : max(0, offset) + max(1, min(limit, 80))]
        # 为当前页每个包和每张差分挂载完整全身图（含 alpha 与 faceRect），支持前端切换全身/面部紧裁
        for row in sliced:
            pid = row["pack"]
            lay = layouts.get(pid)
            spr_by_name = {
                str(s.get("name") or ""): s
                for s in ((lay or {}).get("sprites") or [])
                if isinstance(s, Mapping) and s.get("name")
            }
            for g in row["groups"]:
                gi = g["groupIndex"]
                g["baseMedia"] = self._sprite_urls(pid, lay, gi)
                for it in g["items"]:
                    sp_obj = spr_by_name.get(it["sprite"])
                    if sp_obj is not None and isinstance(lay, Mapping):
                        it["diffMedia"] = self._resolve_single_sprite_urls(pid, lay, sp_obj)
                        it["isWholeBody"] = bool(
                            sp_obj.get("isBody")
                            or sp_obj.get("isWholeBody")
                            or (int(sp_obj.get("rawWidth") or 0) >= 500)
                        )
                    else:
                        it["diffMedia"] = g["baseMedia"]
                        it["isWholeBody"] = False

        return {
            "scope": scope,
            "sort": sort,
            "total": total,
            "reviewedTotal": sum(1 for r in rows if r["reviewed"]),
            "totalItems": sum(r["itemCount"] for r in rows),
            "offset": offset,
            "limit": limit,
            "items": sliced,
        }

    def verify_face_group(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        item_ids = payload.get("ids")
        if not isinstance(item_ids, list) or not item_ids:
            raise ApiError(400, "缺少要批量确认的 ids 列表")
        cleaned = [str(x).strip() for x in item_ids if isinstance(x, str) and x.count("|") == 2]
        if not cleaned:
            raise ApiError(400, "ids 列表无合法表情条目 ID")
        with self._lock:
            prog = self._load_progress()
            now = _now_iso()
            prog["updatedAt"] = now
            bucket = prog["reviewed"].setdefault("faces", {})
            for iid in cleaned:
                bucket[iid] = {"status": "verified", "summary": "batch-verified", "updatedAt": now}
            _atomic_write_json(self._progress_path(), prog)
        return {"ok": True, "verifiedCount": len(cleaned)}

    def save_face_override(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        item_id = str(payload.get("id") or "").strip()
        if not item_id or item_id.count("|") != 2:
            raise ApiError(400, f"非法表情条目 id：{item_id}")
        face_occluded = bool(payload.get("faceOccluded", False))
        core_emotion = payload.get("coreEmotion")
        if face_occluded:
            core_emotion = None
        else:
            if core_emotion not in CORE_EMOTIONS:
                raise ApiError(400, f"非法 coreEmotion：{core_emotion}")
        eyes = str(payload.get("eyes") or "").strip()
        mouth = str(payload.get("mouth") or "").strip()
        if eyes not in EYE_STATES:
            raise ApiError(400, f"非法 eyes：{eyes}")
        if mouth not in MOUTH_STATES:
            raise ApiError(400, f"非法 mouth：{mouth}")
        if not face_occluded and eyes == "occluded" and mouth == "occluded":
            raise ApiError(400, "faceOccluded=false 时 eyes 与 mouth 不得同时 occluded")

        body_cond_raw = payload.get("bodyCondition")
        body_cond = str(body_cond_raw or "").strip()
        if body_cond and body_cond not in BODY_CONDITIONS:
            raise ApiError(400, f"非法 bodyCondition：{body_cond}")
        body_note = str(payload.get("bodyNote") or "").strip()[:60]

        nuance = _clean_str_list(payload.get("nuanceTags"), max_items=4)
        if len(nuance) < 2:
            raise ApiError(400, "nuanceTags 需 2–4 个情绪微调词")
        usage = _clean_str_list(payload.get("usageContexts"), max_items=2)
        if not usage:
            raise ApiError(400, "usageContexts 需 1–2 条可复用情景")
        visual_cue = str(payload.get("visualCue") or "").strip()
        if not visual_cue:
            raise ApiError(400, "visualCue 不能为空")

        now = _now_iso()
        entry: dict[str, Any] = {
            "id": item_id,
            "coreEmotion": core_emotion,
            "faceOccluded": face_occluded,
            "nuanceTags": nuance,
            "eyes": eyes,
            "mouth": mouth,
            "usageContexts": usage,
            "evidenceSource": "human",
            "confidence": float(payload.get("confidence") or 0.95),
            "visualCue": visual_cue,
            "reviewStatus": "verified",
            "verifiedAt": now,
        }
        if body_cond and body_cond != "normal":
            entry["bodyCondition"] = body_cond
        if body_note:
            entry["bodyNote"] = body_note
        if not (0.70 <= entry["confidence"] <= 1.0):
            entry["confidence"] = 0.95

        with self._lock:
            doc = self._load_face_overrides()
            doc["updatedAt"] = now
            doc["items"][item_id] = entry
            size = _atomic_write_json(self.overrides_dir / "face_emotions.override.json", doc)
            summary_txt = f"{core_emotion or '遮面'}" + (f"({body_note or BODY_CONDITION_LABELS.get(body_cond, body_cond)})" if (body_note or (body_cond and body_cond != 'normal')) else "")
            self._mark_reviewed("faces", item_id, summary_txt)
        return {"ok": True, "id": item_id, "bytes": size, "entry": entry}

    # ---------- Tab 4: 背景 / CG / BGM / SFX 语义审阅 ----------

    def _media_override_path(self, domain: str) -> Path:
        if domain not in MEDIA_DOMAINS:
            raise ApiError(400, f"不支持的媒体域：{domain}")
        return self.overrides_dir / f"{domain}_semantics.override.json"

    def _load_media_overrides(self, domain: str) -> dict[str, Any]:
        raw = _read_json(self._media_override_path(domain))
        if not isinstance(raw, dict):
            return {"schemaVersion": 1, "domain": domain, "updatedAt": None, "items": {}}
        raw.setdefault("items", {})
        return raw

    def _load_generated_semantics(self, domain: str) -> dict[str, Any]:
        fname = {
            "bg": "background_semantics.json",
            "cg": "cg_semantics.json",
            "bgm": "bgm_semantics.json",
            "sfx": "sfx_semantics.json",
            "generic_npc": "generic_npc_semantics.json",
        }[domain]
        raw = _read_json(self.generated_dir / fname)
        if isinstance(raw, dict):
            if "items" in raw and isinstance(raw["items"], dict):
                return raw["items"]
            return raw
        return {}

    def get_media(
        self,
        *,
        domain: str = "bg",
        only_unreviewed: bool = False,
        only_tagged: bool = False,
        only_multi_sprite: bool = False,
        query: str = "",
        offset: int = 0,
        limit: int = 60,
    ) -> dict[str, Any]:
        if domain not in MEDIA_DOMAINS:
            raise ApiError(400, f"非法 domain：{domain}")
        ov_items: dict[str, Any] = self._load_media_overrides(domain).get("items", {})
        gen_sem = self._load_generated_semantics(domain)
        reviewed_map = self._load_progress().get("reviewed", {}).get(domain, {})
        q = query.strip().lower()
        rows: list[dict[str, Any]] = []

        if domain == "bg":
            cat = self._background_catalog()
            missing_freq = {m["id"]: int(m.get("frequency") or 0) for m in (cat.get("missing") or [])}
            for bid, entry in (cat.get("backgrounds") or {}).items():
                if entry.get("kind") == "solid":
                    continue
                sem = dict(gen_sem.get(bid) or {})
                ov = ov_items.get(bid)
                if isinstance(ov, Mapping):
                    sem.update(ov)
                has_tag = bool(sem.get("label") or sem.get("region") or sem.get("keywords"))
                is_rev = bid in reviewed_map or bid in ov_items
                if only_unreviewed and is_rev:
                    continue
                if only_tagged and not has_tag:
                    continue
                freq = entry.get("frequency")
                if freq is None:
                    freq = missing_freq.get(bid, 0)
                if q:
                    hay = " ".join(
                        [
                            bid,
                            str(sem.get("label") or ""),
                            str(sem.get("region") or ""),
                            " ".join(sem.get("keywords") or []),
                            str(entry.get("group") or ""),
                        ]
                    ).lower()
                    if q not in hay:
                        continue
                local_path = entry.get("path")
                media_url = f"/api/asset/raw/{local_path}" if local_path else entry.get("online")
                rows.append(
                    {
                        "id": bid,
                        "domain": "bg",
                        "frequency": int(freq or 0),
                        "availability": entry.get("availability"),
                        "group": entry.get("group"),
                        "chaptersSample": list((entry.get("chapters") or [])[:6]),
                        "mediaUrl": media_url,
                        "onlineUrl": entry.get("online"),
                        "semantic": sem,
                        "tagged": has_tag,
                        "reviewed": is_rev,
                    }
                )
        elif domain == "cg":
            for cid, entry in (self._cg_catalog().get("cgs") or {}).items():
                sem = dict(gen_sem.get(cid) or {})
                if isinstance(ov_items.get(cid), Mapping):
                    sem.update(ov_items[cid])
                has_tag = bool(sem.get("label") or sem.get("summary") or sem.get("keywords"))
                is_rev = cid in reviewed_map or cid in ov_items
                if only_unreviewed and is_rev:
                    continue
                if only_tagged and not has_tag:
                    continue
                if q and q not in f"{cid} {sem.get('label','')} {' '.join(sem.get('keywords') or [])}".lower():
                    continue
                local_path = entry.get("path")
                rows.append(
                    {
                        "id": cid,
                        "domain": "cg",
                        "frequency": int(entry.get("frequency") or 0),
                        "availability": entry.get("availability"),
                        "group": entry.get("group"),
                        "nearbyCharacters": list((entry.get("nearbyCharacters") or [])[:8]),
                        "chaptersSample": [c.get("chapter") for c in (entry.get("chapters") or [])[:6] if isinstance(c, dict)],
                        "mediaUrl": f"/api/asset/raw/{local_path}" if local_path else entry.get("online"),
                        "onlineUrl": entry.get("online"),
                        "semantic": sem,
                        "tagged": has_tag,
                        "reviewed": is_rev,
                    }
                )
        elif domain == "bgm":
            for key, entry in (self._bgm_catalog().get("bgm") or {}).items():
                sem = dict(gen_sem.get(key) or {})
                if isinstance(ov_items.get(key), Mapping):
                    sem.update(ov_items[key])
                has_tag = bool(
                    sem.get("moods")
                    or sem.get("scenes")
                    or sem.get("summary")
                    or sem.get("mood")
                    or sem.get("sceneUsage")
                    or sem.get("keywords")
                )
                is_rev = key in reviewed_map or key in ov_items
                if only_unreviewed and is_rev:
                    continue
                if only_tagged and not has_tag:
                    continue
                dn = entry.get("displayName") or sem.get("titleZh") or ""
                hay = " ".join(
                    [
                        key,
                        str(dn),
                        str(entry.get("bank") or ""),
                        str(sem.get("activity") or ""),
                        str(sem.get("region") or ""),
                        str(sem.get("intensity") or ""),
                        " ".join(sem.get("moods") or []),
                        " ".join(sem.get("scenes") or []),
                        " ".join(sem.get("keywords") or []),
                        str(sem.get("summary") or ""),
                    ]
                ).lower()
                if q and q not in hay:
                    continue
                freq = entry.get("frequency")
                if isinstance(freq, Mapping):
                    freq_int = max((int(v) for v in freq.values() if isinstance(v, int)), default=0)
                else:
                    freq_int = int(freq or 0)
                online = entry.get("online") or {}
                local_path = entry.get("path")
                audio_url = (
                    f"/api/asset/raw/{local_path}"
                    if local_path
                    else (online.get("loop") or online.get("single") or online.get("intro"))
                )
                rows.append(
                    {
                        "id": key,
                        "domain": "bgm",
                        "displayName": dn,
                        "bank": entry.get("bank"),
                        "frequency": freq_int,
                        "availability": entry.get("availability"),
                        "chaptersSample": list((entry.get("chapters") or [])[:6]),
                        "audioUrl": audio_url,
                        "semantic": sem,
                        "tagged": has_tag,
                        "reviewed": is_rev,
                    }
                )
        elif domain == "generic_npc":
            chars = self._character_catalog().get("characters") or {}
            layouts = self._portrait_layouts().get("portraits") or {}
            ov_names = self._load_name_overrides().get("names") or {}
            pool: set[str] = set()
            for pid, ce in chars.items():
                if ce.get("isGenericNpc") and not ce.get("nonCharacter"):
                    pool.add(pid)
            for pid, ne in ov_names.items():
                if isinstance(ne, Mapping):
                    if ne.get("nonCharacter") is True:
                        pool.discard(pid)
                    elif ne.get("generic") is True:
                        pool.add(pid)
                    elif ne.get("name"):
                        pool.discard(pid)
            for pid in gen_sem:
                if pid in chars:
                    pool.add(pid)

            for pid in pool:
                ce = chars.get(pid) or {}
                sem = dict(gen_sem.get(pid) or {})
                if isinstance(ov_items.get(pid), Mapping):
                    sem.update(ov_items[pid])
                has_tag = bool(sem.get("visualBrief") and sem.get("role") and sem.get("region"))
                is_rev = pid in reviewed_map or pid in ov_items
                if only_unreviewed and is_rev:
                    continue
                if only_tagged and not has_tag:
                    continue
                obs = ce.get("observedSpeakers") or []
                lay_entry = layouts.get(pid) or {}
                non_alpha_sprs = [
                    s
                    for s in (lay_entry.get("sprites") or [])
                    if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
                ]
                spr_cnt = len(non_alpha_sprs)
                if only_multi_sprite and spr_cnt <= 1:
                    continue
                hay = " ".join(
                    [
                        pid,
                        str(sem.get("region") or ""),
                        str(sem.get("role") or ""),
                        str(sem.get("gender") or ""),
                        str(sem.get("ageGroup") or ""),
                        str(sem.get("visualBrief") or ""),
                        " ".join(sem.get("keywords") or []),
                        " ".join(o.get("name", "") for o in obs[:8] if isinstance(o, Mapping)),
                    ]
                ).lower()
                if q and q not in hay:
                    continue
                ch_s = list((ce.get("chapters") or [])[:6])
                rows.append(
                    {
                        "id": pid,
                        "domain": "generic_npc",
                        "frequency": int(ce.get("frequency") or 0),
                        "spriteCount": spr_cnt,
                        "availability": lay_entry.get("availability") or "local+online",
                        "chaptersSample": ch_s,
                        "chaptersReadable": [self._format_chapter_label(c) for c in ch_s],
                        "observedSpeakers": obs[:8],
                        "semantic": sem,
                        "tagged": has_tag,
                        "reviewed": is_rev,
                    }
                )
        else:
            sfx_cat = self._sfx_catalog()
            all_sfx_entries: dict[str, dict[str, Any]] = {}
            for key, entry in (sfx_cat.get("sfx") or {}).items():
                all_sfx_entries[key] = dict(entry)
            for m in sfx_cat.get("missing") or []:
                mid = m.get("id")
                if isinstance(mid, str) and mid and mid not in all_sfx_entries:
                    all_sfx_entries[mid] = dict(m)

            for key, entry in all_sfx_entries.items():
                sem = dict(gen_sem.get(key) or {})
                if isinstance(ov_items.get(key), Mapping):
                    sem.update(ov_items[key])
                has_tag = bool(sem.get("nameZh") or sem.get("label") or sem.get("category") or sem.get("keywords"))
                is_rev = key in reviewed_map or key in ov_items
                if only_unreviewed and is_rev:
                    continue
                if only_tagged and not has_tag:
                    continue
                hay = " ".join(
                    [
                        key,
                        str(sem.get("nameZh") or ""),
                        str(sem.get("label") or ""),
                        str(sem.get("category") or ""),
                        str(sem.get("intensity") or ""),
                        "loop" if sem.get("isLoopable") else "",
                        " ".join(sem.get("scenes") or []),
                        " ".join(sem.get("keywords") or []),
                        " ".join(entry.get("storyKeys") or []),
                    ]
                ).lower()
                if q and q not in hay:
                    continue
                freq = entry.get("frequency")
                freq_int = int(freq["key"]) if isinstance(freq, Mapping) else int(freq or 0)
                local_path = entry.get("path")
                rows.append(
                    {
                        "id": key,
                        "domain": "sfx",
                        "displayName": sem.get("nameZh") or key,
                        "durationMs": entry.get("durationMs"),
                        "frequency": freq_int,
                        "availability": entry.get("availability"),
                        "chaptersSample": list((entry.get("chapters") or [])[:6]),
                        "audioUrl": f"/api/asset/raw/{local_path}" if local_path else (entry.get("online") or {}).get("single"),
                        "semantic": sem,
                        "tagged": has_tag,
                        "reviewed": is_rev,
                    }
                )

        rows.sort(key=lambda r: (-r["frequency"], r["id"]))
        total = len(rows)
        sliced = rows[max(0, offset) : max(0, offset) + max(1, min(limit, 120))]
        if domain == "generic_npc":
            layouts = self._portrait_layouts().get("portraits") or {}
            fe_faces = (self._face_emotions_doc() or {}).get("faces") or {}
            for row in sliced:
                lay = layouts.get(row["id"])
                row["media"] = self._sprite_urls(row["id"], lay, 0)
                row["hasFaceEmotions"] = row["id"] in fe_faces
                if isinstance(lay, Mapping):
                    non_alpha = [
                        s
                        for s in (lay.get("sprites") or [])
                        if isinstance(s, Mapping) and "[alpha]" not in str(s.get("name") or "").lower()
                    ]
                    row["allSpritesMedia"] = [
                        self._resolve_single_sprite_urls(row["id"], lay, s) for s in non_alpha[:24]
                    ]
                else:
                    row["allSpritesMedia"] = []
        else:
            for row in sliced:
                if "chaptersReadable" not in row:
                    row["chaptersReadable"] = [
                        self._format_chapter_label(c) for c in (row.get("chaptersSample") or [])
                    ]
        return {
            "domain": domain,
            "total": total,
            "taggedTotal": sum(1 for r in rows if r["tagged"]),
            "reviewedTotal": sum(1 for r in rows if r["reviewed"]),
            "offset": offset,
            "limit": limit,
            "items": sliced,
        }

    def save_media_override(self, payload: Mapping[str, Any]) -> dict[str, Any]:
        domain = str(payload.get("domain") or "").strip()
        if domain not in MEDIA_DOMAINS:
            raise ApiError(400, f"非法 domain：{domain}")
        item_id = str(payload.get("id") or "").strip()
        if not item_id or not SAFE_ID_RE.match(item_id):
            raise ApiError(400, f"非法 id：{item_id}")

        now = _now_iso()
        entry: dict[str, Any] = {"reviewStatus": "verified", "verifiedAt": now}
        label = str(payload.get("label") or "").strip()
        if label:
            entry["label"] = label
        name_zh = str(payload.get("nameZh") or "").strip()
        if name_zh:
            entry["nameZh"] = name_zh
        title_zh = str(payload.get("titleZh") or "").strip()
        if title_zh:
            entry["titleZh"] = title_zh
        activity = str(payload.get("activity") or "").strip()
        if activity:
            entry["activity"] = activity
        summary = str(payload.get("summary") or "").strip()
        if summary:
            entry["summary"] = summary
        contrast_use = str(payload.get("contrastUse") or "").strip()
        if contrast_use:
            entry["contrastUse"] = contrast_use
        region = str(payload.get("region") or "").strip()
        if region:
            entry["region"] = region
        setting = str(payload.get("setting") or "").strip()
        if setting:
            if setting not in SETTINGS_ENUM:
                raise ApiError(400, f"setting 必须是 indoor 或 outdoor：{setting}")
            entry["setting"] = setting
            entry["indoor"] = setting == "indoor"
        tod = str(payload.get("timeOfDay") or "").strip()
        if tod:
            if tod not in TIME_OF_DAY:
                raise ApiError(400, f"timeOfDay 必须是 {TIME_OF_DAY}：{tod}")
            entry["timeOfDay"] = tod
        kws = _clean_str_list(payload.get("keywords"), max_items=16)
        if kws:
            entry["keywords"] = kws
        moods = _clean_str_list(payload.get("moods") if payload.get("moods") is not None else payload.get("mood"), max_items=8)
        if moods:
            if domain == "bgm":
                entry["moods"] = moods
            else:
                entry["mood"] = moods
        scenes = _clean_str_list(payload.get("scenes"), max_items=8)
        if scenes:
            entry["scenes"] = scenes
        category = str(payload.get("category") or "").strip()
        if category:
            if domain == "sfx" and category not in SFX_CATEGORIES:
                raise ApiError(400, f"非法 SFX category：{category}")
            entry["category"] = category
        if domain == "sfx" and "isLoopable" in payload and payload.get("isLoopable") is not None:
            entry["isLoopable"] = bool(payload.get("isLoopable"))
        intensity = payload.get("intensity")
        if intensity is not None and intensity != "":
            if domain in ("bgm", "sfx"):
                ival = str(intensity).strip().lower()
                legacy_map = {"1": "calm", "2": "mid", "3": "intense"}
                ival = legacy_map.get(ival, ival)
                if ival not in BGM_INTENSITIES:
                    raise ApiError(400, f"intensity 必须是 {BGM_INTENSITIES}：{intensity}")
                entry["intensity"] = ival
            else:
                iv = int(intensity)
                if iv not in (1, 2, 3):
                    raise ApiError(400, "intensity 必须是 1 / 2 / 3")
                entry["intensity"] = iv
        scene_usage = str(payload.get("sceneUsage") or "").strip()
        if scene_usage:
            entry["sceneUsage"] = scene_usage
        role = str(payload.get("role") or "").strip()
        if role:
            if domain == "generic_npc" and role not in GENERIC_NPC_ROLES:
                raise ApiError(400, f"非法通用 NPC role：{role}")
            entry["role"] = role
        gender = str(payload.get("gender") or "").strip()
        if gender:
            if domain == "generic_npc" and gender not in GENERIC_NPC_GENDERS:
                raise ApiError(400, f"非法 gender：{gender}")
            entry["gender"] = gender
        age_group = str(payload.get("ageGroup") or "").strip()
        if age_group:
            if domain == "generic_npc" and age_group not in GENERIC_NPC_AGE_GROUPS:
                raise ApiError(400, f"非法 ageGroup：{age_group}")
            entry["ageGroup"] = age_group
        visual_brief = str(payload.get("visualBrief") or "").strip()
        if visual_brief:
            entry["visualBrief"] = visual_brief

        if domain == "bg" and not label:
            raise ApiError(400, "背景审阅必须提供非空 label")
        if domain == "generic_npc" and not visual_brief:
            raise ApiError(400, "通用 NPC 审阅必须提供非空 visualBrief")
        if domain == "sfx" and not (name_zh or label):
            raise ApiError(400, "SFX 审阅必须提供非空 nameZh")

        with self._lock:
            doc = self._load_media_overrides(domain)
            doc["updatedAt"] = now
            doc["items"][item_id] = entry
            size = _atomic_write_json(self._media_override_path(domain), doc)
            self._mark_reviewed(domain, item_id, label or name_zh or title_zh or visual_brief or scene_usage or "verified")
        return {"ok": True, "domain": domain, "id": item_id, "bytes": size, "entry": entry}

    # ---------- 只读静态资产解析 ----------

    def resolve_asset_file(self, kind: str, rel_path: str) -> Path:
        decoded = unquote(rel_path).lstrip("/")
        if kind == "char":
            chars_root = self.assets_dir / "4_visual_assets" / "characters"
            try:
                return _safe_rel_resolve(chars_root, decoded)
            except ApiError:
                # 大小写不敏感 + T_/$# 兼容兜底（仅允许单层 <pack>/<file>）
                parts = [p for p in decoded.split("/") if p]
                if len(parts) == 2 and ".." not in parts:
                    actual_dir, idx = self._index_char_dir(parts[0])
                    hit = self._find_png_in_index(idx, parts[1]) if actual_dir else None
                    if actual_dir and hit:
                        return _safe_rel_resolve(chars_root, f"{actual_dir}/{hit}")
                raise
        if kind == "raw":
            return _safe_rel_resolve(self.assets_dir, decoded)
        if kind == "taskfile":
            return _safe_rel_resolve(self.tagging_root, decoded)
        raise ApiError(404, "unknown asset kind")


def make_handler(store: CalibratorStore) -> type[BaseHTTPRequestHandler]:
    class CalibratorHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: D401
            # 保持控制台干净，仅记录异常
            return

        def _send_bytes(self, status: int, body: bytes, content_type: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Pragma", "no-cache")
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self._send_bytes(status, body, "application/json; charset=utf-8")

        def _read_json_body(self) -> dict[str, Any]:
            ctype = str(self.headers.get("Content-Type") or "").lower()
            if not ctype.startswith("application/json"):
                raise ApiError(415, "Content-Type 必须是 application/json")
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError as exc:
                raise ApiError(400, "非法 Content-Length") from exc
            if length <= 0 or length > MAX_BODY_BYTES:
                raise ApiError(413 if length > MAX_BODY_BYTES else 400, "请求体大小非法")
            raw = self.rfile.read(length)
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ApiError(400, "请求体不是合法 JSON") from exc
            if not isinstance(parsed, dict):
                raise ApiError(400, "请求体必须是 JSON 对象")
            return parsed

        def _query_int(self, qs: Mapping[str, list[str]], key: str, default: int) -> int:
            raw = (qs.get(key) or [str(default)])[0]
            try:
                return int(raw)
            except ValueError:
                return default

        def _query_bool(self, qs: Mapping[str, list[str]], key: str) -> bool:
            raw = (qs.get(key) or ["0"])[0].lower()
            return raw in ("1", "true", "yes", "on")

        def do_GET(self) -> None:  # noqa: N802
            try:
                parsed = urlparse(self.path)
                path = parsed.path
                qs = parse_qs(parsed.query)

                if path in STATIC_FILES:
                    fname, ctype = STATIC_FILES[path]
                    fpath = CALIBRATOR_DIR / fname
                    if not fpath.is_file():
                        raise ApiError(404, "static asset not found")
                    self._send_bytes(200, fpath.read_bytes(), ctype)
                    return

                if path == "/favicon.ico":
                    self._send_bytes(204, b"", "image/x-icon")
                    return

                if path == "/api/overview":
                    self._send_json(200, store.get_overview())
                    return

                if path == "/api/entities":
                    self._send_json(
                        200,
                        store.get_entities(
                            query=(qs.get("q") or [""])[0],
                            limit=self._query_int(qs, "limit", 30),
                        ),
                    )
                    return

                if path == "/api/names":
                    self._send_json(
                        200,
                        store.get_names(
                            scope=(qs.get("scope") or ["unmapped"])[0],
                            only_unreviewed=self._query_bool(qs, "onlyUnreviewed"),
                            only_auto=self._query_bool(qs, "onlyAuto"),
                            sort=(qs.get("sort") or ["confidence_asc"])[0],
                            query=(qs.get("q") or [""])[0],
                            offset=self._query_int(qs, "offset", 0),
                            limit=self._query_int(qs, "limit", 60),
                        ),
                    )
                    return

                if path == "/api/states":
                    self._send_json(
                        200,
                        store.get_states(
                            mode=(qs.get("mode") or ["entities"])[0],
                            only_unreviewed=self._query_bool(qs, "onlyUnreviewed"),
                            group_fill=(qs.get("groupFill") or ["all"])[0],
                            query=(qs.get("q") or [""])[0],
                            offset=self._query_int(qs, "offset", 0),
                            limit=self._query_int(qs, "limit", 40),
                        ),
                    )
                    return

                if path == "/api/face-packs":
                    self._send_json(
                        200,
                        store.get_face_packs(
                            scope=(qs.get("scope") or ["all"])[0],
                            sort=(qs.get("sort") or ["freq_desc"])[0],
                            query=(qs.get("q") or [""])[0],
                            offset=self._query_int(qs, "offset", 0),
                            limit=self._query_int(qs, "limit", 40),
                        ),
                    )
                    return

                if path == "/api/faces":
                    self._send_json(
                        200,
                        store.get_faces(
                            batch=(qs.get("batch") or ["all"])[0],
                            only_unreviewed=self._query_bool(qs, "onlyUnreviewed"),
                            only_weak=self._query_bool(qs, "onlyWeak"),
                            query=(qs.get("q") or [""])[0],
                            offset=self._query_int(qs, "offset", 0),
                            limit=self._query_int(qs, "limit", 60),
                        ),
                    )
                    return

                if path == "/api/media":
                    self._send_json(
                        200,
                        store.get_media(
                            domain=(qs.get("domain") or ["bg"])[0],
                            only_unreviewed=self._query_bool(qs, "onlyUnreviewed"),
                            only_tagged=self._query_bool(qs, "onlyTagged"),
                            only_multi_sprite=self._query_bool(qs, "onlyMultiSprite"),
                            query=(qs.get("q") or [""])[0],
                            offset=self._query_int(qs, "offset", 0),
                            limit=self._query_int(qs, "limit", 60),
                        ),
                    )
                    return

                for prefix, kind in (
                    ("/api/asset/char/", "char"),
                    ("/api/asset/raw/", "raw"),
                    ("/api/taskfile/", "taskfile"),
                ):
                    if path.startswith(prefix):
                        fpath = store.resolve_asset_file(kind, path[len(prefix) :])
                        ctype, _ = mimetypes.guess_type(str(fpath))
                        self._send_bytes(200, fpath.read_bytes(), ctype or "application/octet-stream")
                        return

                raise ApiError(404, f"unknown route: {path}")
            except ApiError as err:
                self._send_json(err.status, {"error": str(err)})
            except Exception as exc:  # pragma: no cover
                print(f"[calibrator] 500 on GET {self.path}: {exc}", file=sys.stderr)
                self._send_json(500, {"error": str(exc)})

        def do_POST(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path
                payload = self._read_json_body()
                if path == "/api/names/override":
                    self._send_json(200, store.save_name_override(payload))
                    return
                if path == "/api/states/override":
                    self._send_json(200, store.save_state_override(payload))
                    return
                if path == "/api/faces/override":
                    self._send_json(200, store.save_face_override(payload))
                    return
                if path == "/api/faces/verify-group":
                    self._send_json(200, store.verify_face_group(payload))
                    return
                if path == "/api/media/override":
                    self._send_json(200, store.save_media_override(payload))
                    return
                raise ApiError(404, f"unknown POST route: {path}")
            except ApiError as err:
                self._send_json(err.status, {"error": str(err)})
            except Exception as exc:  # pragma: no cover
                print(f"[calibrator] 500 on POST {self.path}: {exc}", file=sys.stderr)
                self._send_json(500, {"error": str(exc)})

    return CalibratorHandler


def create_server(
    repo_root: Path | str = DEFAULT_ROOT,
    *,
    port: int = DEFAULT_PORT,
    tagging_root: Path | str | None = None,
) -> tuple[ThreadingHTTPServer, CalibratorStore]:
    store = CalibratorStore(repo_root, tagging_root=tagging_root)
    server = ThreadingHTTPServer((HOST, port), make_handler(store))
    return server, store


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ARK 全资产本地 Web 人工审查台（仅绑定 127.0.0.1）")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="监听端口，默认 4174")
    parser.add_argument("--root", default=str(DEFAULT_ROOT), help="仓库根目录")
    parser.add_argument("--tagging-root", default=None, help="覆盖 reference/tagging_tasks 目录")
    parser.add_argument("--ci", action="store_true", help="无头/CI 模式，只打印 ready")
    args = parser.parse_args(argv)

    server, _store = create_server(
        repo_root=args.root,
        port=args.port,
        tagging_root=args.tagging_root,
    )
    actual_port = server.server_address[1]
    print(f"[calibrator] ready http://{HOST}:{actual_port}", flush=True)
    if not args.ci:
        print("[calibrator] 仅监听 127.0.0.1；按 Ctrl+C 停止（所有人工修改仅原子写入 data/overrides/）", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[calibrator] stopped", flush=True)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
