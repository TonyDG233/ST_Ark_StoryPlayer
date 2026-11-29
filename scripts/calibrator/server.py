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

    def _sprite_urls(
        self, pack_id: str, layout: Mapping[str, Any] | None, group_index: int = 0
    ) -> dict[str, Any]:
        if not isinstance(layout, Mapping):
            return {"imageUrl": None, "alphaUrl": None, "face": None, "bbox": None, "sprite": None}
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

        if img_file and actual_dir:
            dir_seg = quote(actual_dir, safe="")
            image_url: str | None = f"/api/asset/char/{dir_seg}/{quote(img_file, safe='')}"
            alpha_url = (
                f"/api/asset/char/{dir_seg}/{quote(alpha_file, safe='')}" if alpha_file else None
            )
        else:
            online_base = str(layout.get("onlineBase") or "").rstrip("/")
            online_name = str(sprite_obj.get("onlineName") or name).strip().lower()
            if online_base and online_name:
                if online_name.endswith(".png"):
                    online_name = online_name[:-4]
                image_url = f"{online_base}/{quote(online_name, safe='')}.png"
            else:
                image_url = None
            alpha_url = None
        # 优先拿本组任意带 faceRect 的 sprite 坐标给前端紧裁脸部
        face = sprite_obj.get("face")
        if not face:
            gi = sprite_obj.get("groupIndex", 0)
            for s in layout.get("sprites") or []:
                if s.get("groupIndex", 0) == gi and s.get("face"):
                    face = s["face"]
                    break
        return {
            "sprite": name,
            "imageUrl": image_url,
            "alphaUrl": alpha_url,
            "face": face,
            "bbox": sprite_obj.get("bbox") or layout.get("bbox"),
            "rawWidth": sprite_obj.get("rawWidth"),
            "rawHeight": sprite_obj.get("rawHeight"),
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
        pipeline = _read_json(self.tagging_root / "reports" / "pipeline_progress.json")

        return {
            "schemaVersion": 2,
            "generatedAt": _now_iso(),
            "enums": {
                "coreEmotions": list(CORE_EMOTIONS),
                "eyes": list(EYE_STATES),
                "mouth": list(MOUTH_STATES),
                "packRoles": list(PACK_ROLES),
                "timeOfDay": list(TIME_OF_DAY),
                "settings": list(SETTINGS_ENUM),
                "assetKinds": list(ASSET_KINDS),
                "genericNpcRoles": list(GENERIC_NPC_ROLES),
                "genericNpcGenders": list(GENERIC_NPC_GENDERS),
                "genericNpcAgeGroups": list(GENERIC_NPC_AGE_GROUPS),
            },
            "counts": {
                "namesUnmapped": unmapped_total,
                "namesReviewed": len(reviewed.get("names", {})),
                "multiPackEntities": multi_pack_entities,
                "multiGroupPacks": multi_group_packs,
                "statesReviewed": len(reviewed.get("states", {})),
                "faceBatches": len(face_batches),
                "facesReviewed": len(reviewed.get("faces", {})),
                "bgNonSolid": bg_non_solid,
                "bgTagged": len(bg_sem) if isinstance(bg_sem, dict) else 0,
                "bgReviewed": len(reviewed.get("bg", {})),
                "cgTotal": len(self._cg_catalog().get("cgs", {})),
                "bgmTotal": len(self._bgm_catalog().get("bgm", {})),
                "sfxTotal": len(self._sfx_catalog().get("sfx", {})),
                "genericNpcTagged": len(gnpc_sem) if isinstance(gnpc_sem, dict) else 0,
                "genericNpcReviewed": len(reviewed.get("generic_npc", {})),
            },
            "faceBatches": face_batches,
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
        for row in sliced:
            row["media"] = self._sprite_urls(row["packId"], layouts.get(row["packId"]), 0)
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
        reviewed_map = self._load_progress().get("reviewed", {}).get("states", {})
        q = query.strip().lower()
        rows: list[dict[str, Any]] = []

        if mode == "entities":
            for eid, ent in entities.items():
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
                if q and q not in f"{eid} {cname} {' '.join(pack_ids)}".lower():
                    continue
                total_freq = sum(int((chars.get(p) or {}).get("frequency") or 0) for p in pack_ids)
                pack_cards = []
                dup_cnt = 0
                for pid in pack_ids:
                    ce = chars.get(pid) or {}
                    po = ov_packs.get(pid) or {}
                    dup_of = po.get("visualDuplicateOf") or None
                    if dup_of:
                        dup_cnt += 1
                    pack_cards.append(
                        {
                            "packId": pid,
                            "frequency": int(ce.get("frequency") or 0),
                            "packRole": po.get("packRole") or ce.get("packRole") or "story_default",
                            "stateLabel": po.get("stateLabel")
                            if "stateLabel" in po
                            else (ce.get("stateLabel") or ""),
                            "catalogPackRole": ce.get("packRole"),
                            "catalogStateLabel": ce.get("stateLabel"),
                            "visualDuplicateOf": dup_of,
                            "chaptersCount": len(ce.get("chapters") or []),
                            "reviewStatus": po.get("reviewStatus", "auto"),
                        }
                    )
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
                        "packs": pack_cards,
                    }
                )
        else:
            # 同包多 group（4D 状态：outfit / prop / pose / sceneUsage / shortLabel）
            for pid, layout in layouts.items():
                sprites = layout.get("sprites") or []
                g_indices = sorted({int(s.get("groupIndex", 0)) for s in sprites})
                if len(g_indices) < 2:
                    continue
                review_key = f"groups:{pid}"
                is_rev = review_key in reviewed_map or all(
                    (ov_groups.get(f"{pid}|g{gi}") or {}).get("reviewStatus") == "verified"
                    for gi in g_indices
                )
                if only_unreviewed and is_rev:
                    continue
                ce = chars.get(pid) or {}
                cname = ce.get("canonicalName") or ce.get("name") or pid
                if q and q not in f"{pid} {cname}".lower():
                    continue
                group_cards = []
                for gi in g_indices:
                    gkey = f"{pid}|g{gi}"
                    go = ov_groups.get(gkey) or {}
                    g_sprites = [s for s in sprites if int(s.get("groupIndex", 0)) == gi]
                    group_cards.append(
                        {
                            "groupKey": gkey,
                            "groupIndex": gi,
                            "spriteCount": len(g_sprites),
                            "outfit": go.get("outfit", ""),
                            "prop": go.get("prop", ""),
                            "pose": go.get("pose", ""),
                            "sceneUsage": go.get("sceneUsage", ""),
                            "shortLabel": go.get("shortLabel", ""),
                            "reviewStatus": go.get("reviewStatus", "auto"),
                        }
                    )
                rows.append(
                    {
                        "mode": "groups",
                        "id": review_key,
                        "packId": pid,
                        "title": f"{cname} ({pid})",
                        "frequency": int(ce.get("frequency") or 0),
                        "reviewed": is_rev,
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
                    # 严格 §13.4 固定顺序：outfit 首位
                    state_obj = {
                        "outfit": str(g.get("outfit") or "").strip(),
                        "prop": str(g.get("prop") or "").strip() or "无",
                        "pose": str(g.get("pose") or "").strip(),
                        "sceneUsage": str(g.get("sceneUsage") or "").strip(),
                        "shortLabel": str(g.get("shortLabel") or "").strip(),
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
        entry = {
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
        if not (0.70 <= entry["confidence"] <= 1.0):
            entry["confidence"] = 0.95

        with self._lock:
            doc = self._load_face_overrides()
            doc["updatedAt"] = now
            doc["items"][item_id] = entry
            size = _atomic_write_json(self.overrides_dir / "face_emotions.override.json", doc)
            self._mark_reviewed("faces", item_id, f"{core_emotion or '遮面'}")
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
                rows.append(
                    {
                        "id": pid,
                        "domain": "generic_npc",
                        "frequency": int(ce.get("frequency") or 0),
                        "availability": (layouts.get(pid) or {}).get("availability") or "local+online",
                        "chaptersSample": list((ce.get("chapters") or [])[:6]),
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
            for row in sliced:
                row["media"] = self._sprite_urls(row["id"], layouts.get(row["id"]), 0)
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
        summary = str(payload.get("summary") or "").strip()
        if summary:
            entry["summary"] = summary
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
        mood = _clean_str_list(payload.get("mood"), max_items=8)
        if mood:
            entry["mood"] = mood
        intensity = payload.get("intensity")
        if intensity is not None and intensity != "":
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

        with self._lock:
            doc = self._load_media_overrides(domain)
            doc["updatedAt"] = now
            doc["items"][item_id] = entry
            size = _atomic_write_json(self._media_override_path(domain), doc)
            self._mark_reviewed(domain, item_id, label or visual_brief or scene_usage or "verified")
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
