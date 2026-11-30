"""只读审计一个立绘表情批次的标注质量与素材一致性。

输入全部只读：
- ``<batch>/merged/*.json``：最终合并条目；
- ``<batch>/pages/*.manifest.json``：分页清单、裁切决策、4D ``groupState``；
- ``<batch>/plan.json``：包 / 组 / 页结构；
- ``data/generated/portrait_layouts.json`` 与
  ``reference/game_assets/3_ui_and_specs/char_sprite_hubs.json``：alpha 与面部几何；
- 可选 ``data/generated/character_catalog.json`` / ``alter_groups.json``。

只写 ``--out-json`` / ``--out-md`` 两个报告，不重新聚合、不重标、不改素材。
口径说明：
- R1 只做启发式分流：标准笑眼组合判 ``benign``，``eyes=wide`` 且 cue 明确
  兴奋 / 睁亮时单列 ``wide_review``（复核合理、非冲突），其余轻度不协调单列
  ``mild``；只有 ``wide + frown`` 这类明确反向组合才记为真冲突。
- 背景残留只检查「带背景的 body / wholeBody 贴图被合成进 faceRect」这一失败
  模式；面部碎片贴图本身是裁好的头像，不按四角颜色猜测背景。
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

import argparse
import collections
import json
import re
import sys

try:
    from PIL import Image
except ImportError:  # pragma: no cover - WSL2 stdlib 语义审计无需 Pillow
    Image = None  # type: ignore[assignment]

SCHEMA_VERSION = 1
DEFAULT_BATCH_ROOT = Path("reference/tagging_tasks/portrait_face")
DEFAULT_LAYOUTS = Path("data/generated/portrait_layouts.json")
DEFAULT_HUB = Path("reference/game_assets/3_ui_and_specs/char_sprite_hubs.json")
DEFAULT_ASSETS = Path("reference/game_assets/4_visual_assets/characters")
DEFAULT_CATALOG = Path("data/generated/character_catalog.json")
DEFAULT_ALTER_GROUPS = Path("data/generated/alter_groups.json")

LOW_CONFIDENCE_THRESHOLD = 0.85
MAX_CROP_SIDE = 360
SUBJECT_HEAD_RATIO = 0.45
FACE_SHORT_ERROR = 48.0
FACE_SHORT_WARN = 64.0
FACE_SHORT_NOTICE = 80.0

R1_CORE = frozenset({"开心", "微笑"})
R1_EYES = frozenset({"closed", "narrowed", "wide"})
R1_MOUTH = frozenset({"frown", "open_wide"})
R2_CORE = frozenset({"生气", "痛苦", "悲伤", "担忧", "惊讶"})

NEGATIVE_CORES = frozenset({"生气", "痛苦", "悲伤", "担忧"})
POSITIVE_CORES = frozenset({"开心", "微笑"})
POSITIVE_WORDS = (
    "安心",
    "欣喜",
    "开心",
    "愉悦",
    "高兴",
    "欣慰",
    "雀跃",
    "振奋",
    "兴奋",
    "欢快",
    "愉快",
    "畅快",
    "开怀",
    "笑意",
    "轻松",
    "放松",
)
NEGATIVE_WORDS = (
    "不安",
    "担忧",
    "忧虑",
    "悲伤",
    "痛苦",
    "生气",
    "愤怒",
    "焦灼",
    "焦急",
    "紧张",
    "慌乱",
    "惊恐",
    "害怕",
    "恐惧",
    "沮丧",
    "难过",
    "绝望",
    "愧疚",
    "沉重",
    "压抑",
    "局促",
    "窘迫",
    "尴尬",
    "忐忑",
    "忧心",
    "疲惫",
)
NEGATION_PREFIX = re.compile(r"(难以|无法|不能|未能|未曾|不曾|并不|不再|不|没|未|别|莫)$")
WIDE_HAPPY_CUES = (
    "睁亮",
    "发亮",
    "明亮",
    "神采",
    "兴奋",
    "雀跃",
    "笑弯",
    "弯成",
    "洋溢",
    "笑意明显",
)
R3_VISUAL_KEYWORDS = (
    "皱眉",
    "蹙眉",
    "咬牙",
    "流汗",
    "颤抖",
    "波浪",
    "僵硬",
    "惊恐",
    "瞪大",
)
PLACEHOLDER_VALUES = frozenset({"", "?", "？", "unknown", "none", "null"})
GROUP_STATE_FIELDS = ("outfit", "prop", "pose", "sceneUsage", "shortLabel")
GROUP_STATE_REQUIRED = ("outfit", "prop", "pose", "shortLabel")


class AuditInputError(ValueError):
    """无法继续审计的输入错误。"""


def read_json(path: str | Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def _mapping(value: object) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _confidence(item: Mapping[str, Any]) -> float | None:
    value = item.get("confidence")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _sprite_from_id(item_id: object) -> str | None:
    if not isinstance(item_id, str) or not item_id:
        return None
    return item_id.split("|")[-1]


def _inherited(item: Mapping[str, Any]) -> bool:
    return item.get("inheritedFromGroup") is not None


def _round(value: float | None) -> float | None:
    return None if value is None else round(float(value), 4)


def collect_merged_items(batch_dir: Path) -> list[dict[str, Any]]:
    """读取 merged 下所有条目，并附加包 / 组上下文。"""
    merged = batch_dir / "merged"
    items: list[dict[str, Any]] = []
    for path in sorted(merged.glob("*.json")):
        relative = path.relative_to(merged)
        if any(part.startswith("_") for part in relative.parts[:-1]):
            continue
        payload = read_json(path)
        if not isinstance(payload, Mapping):
            continue
        pack = payload.get("pack")
        group_index = payload.get("groupIndex")
        if not isinstance(pack, str):
            continue
        for item in payload.get("items") or []:
            if not isinstance(item, Mapping):
                continue
            enriched = dict(item)
            enriched["_pack"] = pack
            enriched["_groupIndex"] = int(group_index or 0)
            enriched["_mergedFile"] = relative.as_posix()
            items.append(enriched)
    return items


def discover_page_manifests(batch_dir: Path) -> list[dict[str, Any]]:
    pages_dir = batch_dir / "pages"
    manifests: list[dict[str, Any]] = []
    for path in sorted(pages_dir.glob("*.manifest.json")):
        payload = read_json(path)
        if isinstance(payload, Mapping):
            manifests.append(dict(payload))
    return manifests


def compute_totals(
    items: Sequence[Mapping[str, Any]],
    manifests: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    packs = {str(item["_pack"]) for item in items}
    groups = {(str(item["_pack"]), int(item["_groupIndex"])) for item in items}
    confidences = [value for value in (_confidence(item) for item in items) if value is not None]
    inherited = sum(1 for item in items if _inherited(item))
    emotions = collections.Counter(str(item.get("coreEmotion")) for item in items)
    return {
        "packs": len(packs),
        "groups": len(groups),
        "pages": len(manifests),
        "items": len(items),
        "labelItems": len(items) - inherited,
        "inheritedItems": inherited,
        "meanConfidence": _round(sum(confidences) / len(confidences))
        if confidences
        else None,
        "minConfidence": _round(min(confidences)) if confidences else None,
        "maxConfidence": _round(max(confidences)) if confidences else None,
        "emotionDistribution": dict(sorted(emotions.items())),
    }


def evidence_audit(items: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    buckets: dict[str, list[float]] = collections.defaultdict(list)
    for item in items:
        source = str(item.get("evidenceSource") or "unknown")
        confidence = _confidence(item)
        if confidence is not None:
            buckets[source].append(confidence)
    evidence: dict[str, Any] = {}
    for source in sorted(buckets):
        values = buckets[source]
        evidence[source] = {
            "count": len(values),
            "mean": _round(sum(values) / len(values)),
            "min": _round(min(values)),
            "max": _round(max(values)),
        }
    weak_items: list[dict[str, Any]] = []
    for item in items:
        if item.get("evidenceSource") != "visual+ref":
            continue
        item_id = str(item.get("id"))
        weak_items.append(
            {
                "pack": str(item["_pack"]),
                "groupIndex": int(item["_groupIndex"]),
                "id": item_id,
                "sprite": _sprite_from_id(item_id),
                "coreEmotion": item.get("coreEmotion"),
                "confidence": _confidence(item),
                "evidenceSource": item.get("evidenceSource"),
                "inherited": _inherited(item),
                "inheritedFromGroup": item.get("inheritedFromGroup"),
            }
        )
    weak_items.sort(key=lambda row: (row["pack"], row["groupIndex"], row["id"]))
    payload: dict[str, Any] = dict(evidence)
    payload["weakEvidence"] = {
        "count": len(weak_items),
        "labelCount": sum(1 for row in weak_items if not row["inherited"]),
        "inheritedCount": sum(1 for row in weak_items if row["inherited"]),
        "items": weak_items,
    }
    return payload


def low_confidence_audit(
    items: Sequence[Mapping[str, Any]], threshold: float = LOW_CONFIDENCE_THRESHOLD
) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    for item in items:
        confidence = _confidence(item)
        if confidence is None or confidence > threshold:
            continue
        item_id = str(item.get("id"))
        rows.append(
            {
                "pack": str(item["_pack"]),
                "groupIndex": int(item["_groupIndex"]),
                "id": item_id,
                "sprite": _sprite_from_id(item_id),
                "coreEmotion": item.get("coreEmotion"),
                "evidenceSource": item.get("evidenceSource"),
                "confidence": confidence,
                "inherited": _inherited(item),
                "inheritedFromGroup": item.get("inheritedFromGroup"),
            }
        )
    rows.sort(
        key=lambda row: (
            row["confidence"],
            row["pack"],
            row["groupIndex"],
            row["id"],
        )
    )
    return {
        "threshold": threshold,
        "count": len(rows),
        "labelCount": sum(1 for row in rows if not row["inherited"]),
        "inheritedCount": sum(1 for row in rows if row["inherited"]),
        "items": rows,
    }


def _wide_cue(visual_cue: object) -> str | None:
    if not isinstance(visual_cue, str):
        return None
    for cue in WIDE_HAPPY_CUES:
        if cue in visual_cue:
            return cue
    return None


def classify_r1(item: Mapping[str, Any]) -> dict[str, Any] | None:
    core = item.get("coreEmotion")
    if core not in R1_CORE:
        return None
    eyes = item.get("eyes")
    mouth = item.get("mouth")
    eye_hit = eyes in R1_EYES
    mouth_hit = mouth in R1_MOUTH
    if not eye_hit and not mouth_hit:
        return None
    if eye_hit and mouth_hit:
        subrule = "R1-eye+R1-mouth"
    elif eye_hit:
        subrule = "R1-eye"
    else:
        subrule = "R1-mouth"

    cue = _wide_cue(item.get("visualCue"))
    standard = eyes in {"closed", "narrowed"} and mouth in {"smile", "open_wide"}
    if standard:
        classification = "benign"
        reason = "闭眼/眯眼笑眼配合微笑或开怀，属常见开心组合"
    elif eyes == "wide" and cue:
        classification = "wide_review"
        reason = f"eyes=wide 但 visualCue 明确“{cue}”，复核合理，非冲突"
    elif eyes == "wide" and mouth == "frown":
        classification = "conflict"
        reason = "双眼睁大同时嘴角下压，与开心/微笑语义相反"
    else:
        classification = "mild"
        if eyes in {"closed", "narrowed"}:
            reason = "笑眼成立，但嘴部不是 smile/open_wide，轻度不协调"
        elif eyes == "open":
            reason = "张口笑但双眼未闭/眯，轻度不协调"
        else:
            reason = "组合缺少明确笑意线索，轻度不协调"

    return {
        "pack": str(item["_pack"]),
        "groupIndex": int(item["_groupIndex"]),
        "id": str(item.get("id")),
        "sprite": _sprite_from_id(item.get("id")),
        "coreEmotion": core,
        "eyes": eyes,
        "mouth": mouth,
        "evidenceSource": item.get("evidenceSource"),
        "confidence": _confidence(item),
        "inherited": _inherited(item),
        "inheritedFromGroup": item.get("inheritedFromGroup"),
        "subrule": subrule,
        "benign": classification == "benign",
        "wideReview": classification == "wide_review",
        "mild": classification == "mild",
        "trueConflict": classification == "conflict",
        "classification": classification,
        "reason": reason,
    }


def classify_r2(item: Mapping[str, Any]) -> dict[str, Any] | None:
    if item.get("coreEmotion") not in R2_CORE or item.get("mouth") != "smile":
        return None
    return {
        "pack": str(item["_pack"]),
        "groupIndex": int(item["_groupIndex"]),
        "id": str(item.get("id")),
        "sprite": _sprite_from_id(item.get("id")),
        "coreEmotion": item.get("coreEmotion"),
        "eyes": item.get("eyes"),
        "mouth": item.get("mouth"),
        "evidenceSource": item.get("evidenceSource"),
        "confidence": _confidence(item),
        "inherited": _inherited(item),
        "inheritedFromGroup": item.get("inheritedFromGroup"),
        "benign": False,
        "trueConflict": True,
        "reason": "负面/中性受压核心情绪却嘴角上扬，语义冲突",
    }


def _negated_at(text: str, start: int) -> bool:
    return NEGATION_PREFIX.search(text[max(0, start - 4) : start]) is not None


def _polarity_hits(item: Mapping[str, Any]) -> list[dict[str, Any]]:
    core = item.get("coreEmotion")
    tags = [str(tag) for tag in (item.get("nuanceTags") or []) if isinstance(tag, str)]
    hits: list[dict[str, Any]] = []
    if core in NEGATIVE_CORES:
        for tag in tags:
            for word in POSITIVE_WORDS:
                start: int = tag.find(word)
                while start >= 0:
                    negated = _negated_at(tag, start)
                    hits.append(
                        {
                            "ruleKind": "R3-polarity",
                            "matched": word,
                            "tag": tag,
                            "falsePositive": negated,
                            "reason": (
                                f"否定式「{tag}」仍表达负面，不构成极性冲突"
                                if negated
                                else f"负面核心「{core}」与正面 nuance「{tag}」极性冲突"
                            ),
                        }
                    )
                    start = tag.find(word, start + len(word))
    elif core == "惊讶":
        for tag in tags:
            if "欣喜" in tag:
                hits.append(
                    {
                        "ruleKind": "R3-polarity",
                        "matched": "欣喜",
                        "tag": tag,
                        "falsePositive": True,
                        "reason": "惊讶与欣喜可并存（惊喜），不构成极性冲突",
                    }
                )
    elif core in POSITIVE_CORES:
        for tag in tags:
            for word in NEGATIVE_WORDS:
                if word in tag:
                    hits.append(
                        {
                            "ruleKind": "R3-polarity",
                            "matched": word,
                            "tag": tag,
                            "falsePositive": False,
                            "reason": f"正面核心「{core}」与负面 nuance「{tag}」极性冲突",
                        }
                    )
    return hits


def classify_r3(item: Mapping[str, Any]) -> dict[str, Any] | None:
    hits = _polarity_hits(item)
    visual_cue = item.get("visualCue")
    if isinstance(visual_cue, str) and item.get("coreEmotion") in R1_CORE:
        for keyword in R3_VISUAL_KEYWORDS:
            start = visual_cue.find(keyword)
            if start < 0:
                continue
            negated = _negated_at(visual_cue, start)
            hits.append(
                {
                    "ruleKind": "R3-visual",
                    "matched": keyword,
                    "tag": None,
                    "falsePositive": negated,
                    "reason": (
                        f"visualCue 中「{keyword}」被否定语修饰，按误报处理"
                        if negated
                        else f"开心/微笑的 visualCue 出现负面线索「{keyword}」"
                    ),
                }
            )
            break
    if not hits:
        return None
    first = hits[0]
    return {
        "pack": str(item["_pack"]),
        "groupIndex": int(item["_groupIndex"]),
        "id": str(item.get("id")),
        "sprite": _sprite_from_id(item.get("id")),
        "coreEmotion": item.get("coreEmotion"),
        "eyes": item.get("eyes"),
        "mouth": item.get("mouth"),
        "nuanceTags": item.get("nuanceTags"),
        "visualCue": visual_cue,
        "evidenceSource": item.get("evidenceSource"),
        "confidence": _confidence(item),
        "inherited": _inherited(item),
        "inheritedFromGroup": item.get("inheritedFromGroup"),
        "ruleKind": first["ruleKind"],
        "matched": first["matched"],
        "falsePositive": bool(first["falsePositive"]),
        "trueConflict": not bool(first["falsePositive"]),
        "reason": first["reason"],
        "allHits": hits,
    }


def polarity_audit(
    items: Sequence[Mapping[str, Any]], pack_names: Iterable[str]
) -> dict[str, Any]:
    r1: list[dict[str, Any]] = []
    r2: list[dict[str, Any]] = []
    r3: list[dict[str, Any]] = []
    for item in items:
        hit = classify_r1(item)
        if hit is not None:
            r1.append(hit)
        hit = classify_r2(item)
        if hit is not None:
            r2.append(hit)
        hit = classify_r3(item)
        if hit is not None:
            r3.append(hit)

    r1.sort(key=lambda row: (row["pack"], row["groupIndex"], row["id"]))
    r2.sort(key=lambda row: (row["pack"], row["groupIndex"], row["id"]))
    r3.sort(key=lambda row: (row["pack"], row["groupIndex"], row["id"]))

    r1_counts = {
        "total": len(r1),
        "benign": sum(1 for hit in r1 if hit["classification"] == "benign"),
        "wideReview": sum(1 for hit in r1 if hit["classification"] == "wide_review"),
        "mild": sum(1 for hit in r1 if hit["classification"] == "mild"),
        "trueConflict": sum(1 for hit in r1 if hit["classification"] == "conflict"),
        "subruleEye": sum(1 for hit in r1 if "R1-eye" in hit["subrule"]),
        "subruleMouth": sum(1 for hit in r1 if "R1-mouth" in hit["subrule"]),
        "both": sum(1 for hit in r1 if hit["subrule"] == "R1-eye+R1-mouth"),
    }
    r2_counts = {
        "total": len(r2),
        "benign": 0,
        "trueConflict": sum(1 for hit in r2 if hit["trueConflict"]),
    }
    r3_counts = {
        "total": len(r3),
        "falsePositive": sum(1 for hit in r3 if hit["falsePositive"]),
        "trueConflict": sum(1 for hit in r3 if hit["trueConflict"]),
        "polarity": sum(1 for hit in r3 if hit["ruleKind"] == "R3-polarity"),
        "visual": sum(1 for hit in r3 if hit["ruleKind"] == "R3-visual"),
    }
    by_pack: dict[str, dict[str, int]] = {
        pack: {"r1": 0, "r2": 0, "r3": 0} for pack in sorted(pack_names)
    }
    for rows, key in ((r1, "r1"), (r2, "r2"), (r3, "r3")):
        for hit in rows:
            by_pack.setdefault(hit["pack"], {"r1": 0, "r2": 0, "r3": 0})[key] += 1

    return {
        "R1": {
            "rule": "core∈{开心,微笑} 且 (eyes∈{closed,narrowed,wide} 或 mouth∈{frown,open_wide})",
            "hits": r1,
        },
        "R2": {
            "rule": "core∈{生气,痛苦,悲伤,担忧,惊讶} 且 mouth=smile",
            "hits": r2,
        },
        "R3": {
            "rule": "core/nuance 极性冲突，或 开心/微笑 的 visualCue 出现负面线索",
            "hits": r3,
        },
        "counts": {
            "r1": r1_counts,
            "r2": r2_counts,
            "r3": r3_counts,
            "total": len(r1) + len(r2) + len(r3),
            "byPack": by_pack,
        },
    }


# ---------------------------------------------------------------------------
# 素材校验：alpha / 裁切 / 多组 / 4D / 目录
# ---------------------------------------------------------------------------


def texture_candidates(sprite_id: str) -> list[str]:
    """镜像 build_portrait_layouts：``1$1`` → ``T_1_1.png``。"""
    return [f"T_{sprite_id.replace('$', '_')}.png"]


def mask_candidates(sprite_id: str, alpha: str | None) -> list[str]:
    """镜像 build_portrait_layouts 的 alpha 候选顺序。"""
    names: list[str] = []
    if alpha:
        names.append(f"T_{alpha.replace('$', '_')}.png")
    names.append(f"T_{sprite_id.replace('$', '_')}[alpha].png")
    if "$" in sprite_id:
        head = sprite_id.split("$", 1)[0]
        names.append(f"T_{head}_[alpha].png")
        if head != sprite_id:
            names.append(f"T_{head}[alpha].png")
    unique: list[str] = []
    for name in names:
        if name not in unique:
            unique.append(name)
    return unique


def index_directory(directory: Path) -> dict[str, str]:
    index: dict[str, str] = {}
    if not directory.is_dir():
        return index
    for entry in directory.iterdir():
        index.setdefault(entry.name.lower(), entry.name)
    return index


def resolve(names: Iterable[str], index: Mapping[str, str]) -> str | None:
    for name in names:
        actual = index.get(name.lower())
        if actual is not None:
            return actual
    return None


def compose_alpha(texture_path: Path, mask_path: Path | None) -> Image.Image:
    image = Image.open(texture_path).convert("RGBA")
    if mask_path is None:
        return image
    mask = Image.open(mask_path).convert("L")
    if mask.size != image.size:
        mask = mask.resize(image.size, Image.LANCZOS)
    image.putalpha(mask)
    return image


def _corner_values(image: Image.Image) -> list[int]:
    alpha = image.getchannel("A")
    points = (
        (0, 0),
        (image.width - 1, 0),
        (0, image.height - 1),
        (image.width - 1, image.height - 1),
    )
    return [int(alpha.getpixel(point)) for point in points]


def _issue(
    *,
    pack: str,
    group_index: int,
    page: int | None,
    sprite: str | None,
    kind: str,
    severity: str,
    detail: str,
) -> dict[str, Any]:
    return {
        "pack": pack,
        "group": group_index,
        "page": page,
        "sprite": sprite,
        "kind": kind,
        "severity": severity,
        "detail": detail,
    }


def crop_issues(manifest: Mapping[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pack = str(manifest.get("pack"))
    group_index = int(manifest.get("groupIndex") or 0)
    page = int(manifest.get("page") or 0)
    decision = _mapping(manifest.get("cropDecision"))
    crop = _mapping(manifest.get("crop"))
    box = decision.get("box") or crop.get("box")
    issues: list[dict[str, Any]] = []
    side: int | None = None
    declared_side = decision.get("side")
    if isinstance(declared_side, (int, float)) and not isinstance(declared_side, bool):
        side = int(declared_side)
    elif isinstance(box, (list, tuple)) and len(box) == 4:
        try:
            side = max(int(box[2]) - int(box[0]), int(box[3]) - int(box[1]))
        except (TypeError, ValueError):
            side = None
    if side is not None and side > MAX_CROP_SIDE:
        issues.append(
            _issue(
                pack=pack,
                group_index=group_index,
                page=page,
                sprite=None,
                kind="crop_side_over_360",
                severity="error",
                detail=f"裁切单边 {side}px 超过 {MAX_CROP_SIDE}px 上限",
            )
        )
    subject_box = decision.get("subjectBox")
    subject_height: int | None = None
    if isinstance(subject_box, (list, tuple)) and len(subject_box) == 4:
        try:
            subject_height = int(subject_box[3]) - int(subject_box[1])
        except (TypeError, ValueError):
            subject_height = None
    if side is not None and subject_height and subject_height > 0:
        ratio_limit = subject_height * SUBJECT_HEAD_RATIO
        if side > ratio_limit:
            issues.append(
                _issue(
                    pack=pack,
                    group_index=group_index,
                    page=page,
                    sprite=None,
                    kind="crop_side_over_subject_ratio",
                    severity="error",
                    detail=(
                        f"裁切单边 {side}px 超过主体高 {subject_height}px 的 45%"
                        f"（{ratio_limit:.1f}px）"
                    ),
                )
            )
    face_short = decision.get("faceShortInCell")
    in_cell: float | None = None
    if isinstance(face_short, (int, float)) and not isinstance(face_short, bool):
        in_cell = float(face_short)
        if in_cell < FACE_SHORT_ERROR:
            issues.append(
                _issue(
                    pack=pack,
                    group_index=group_index,
                    page=page,
                    sprite=None,
                    kind="face_short_in_cell_lt48",
                    severity="error",
                    detail=f"格内脸短边 {in_cell:.3f}px < {FACE_SHORT_ERROR:.0f}px",
                )
            )
        elif in_cell < FACE_SHORT_WARN:
            issues.append(
                _issue(
                    pack=pack,
                    group_index=group_index,
                    page=page,
                    sprite=None,
                    kind="face_short_in_cell_lt64",
                    severity="warn",
                    detail=f"格内脸短边 {in_cell:.3f}px < {FACE_SHORT_WARN:.0f}px",
                )
            )
        elif in_cell < FACE_SHORT_NOTICE:
            issues.append(
                _issue(
                    pack=pack,
                    group_index=group_index,
                    page=page,
                    sprite=None,
                    kind="face_short_in_cell_lt80",
                    severity="notice",
                    detail=f"格内脸短边 {in_cell:.3f}px < {FACE_SHORT_NOTICE:.0f}px",
                )
            )
    return issues, {
        "side": side,
        "subjectHeight": subject_height,
        "faceShortInCell": in_cell,
    }


def _layout_entry(
    layouts: Mapping[str, Any], pack: str
) -> tuple[Mapping[str, Any], dict[str, Mapping[str, Any]]]:
    portraits = _mapping(layouts.get("portraits"))
    entry: Mapping[str, Any] = {}
    for key, value in portraits.items():
        if isinstance(key, str) and key.lower() == pack.lower() and isinstance(value, Mapping):
            entry = value
            break
    sprites: dict[str, Mapping[str, Any]] = {}
    for sprite in entry.get("sprites") or []:
        if isinstance(sprite, Mapping) and isinstance(sprite.get("name"), str):
            sprites[sprite["name"]] = sprite
    return entry, sprites


def _hub_groups(hub: Mapping[str, Any], pack: str) -> list[Mapping[str, Any]]:
    entry = hub.get(pack)
    if not isinstance(entry, Mapping):
        for key, value in hub.items():
            if isinstance(key, str) and key.lower() == pack.lower() and isinstance(value, Mapping):
                entry = value
                break
    groups = entry.get("groups") if isinstance(entry, Mapping) else None
    return [group for group in groups or [] if isinstance(group, Mapping)]


def _hub_alpha(
    groups: Sequence[Mapping[str, Any]], group_index: int, sprite: str
) -> str | None:
    candidates: list[Mapping[str, Any]] = []
    if 0 <= group_index < len(groups):
        candidates.append(groups[group_index])
    candidates.extend(group for index, group in enumerate(groups) if index != group_index)
    for group in candidates:
        for item in group.get("sprites") or []:
            if isinstance(item, Mapping) and item.get("sprite") == sprite:
                alpha = item.get("alphaTex")
                return alpha if isinstance(alpha, str) and alpha else None
    return None


def _sprite_with_background(
    *,
    layout_sprite: Mapping[str, Any],
    cell_mode: Mapping[str, Any],
    texture_mode: str,
) -> bool:
    """只有 body/wholeBody 贴图或显式 RGB 贴图才视为“带背景”。"""
    if bool(layout_sprite.get("isBody")) or bool(layout_sprite.get("isWholeBody")):
        return True
    if bool(cell_mode.get("wholeBody")):
        return True
    return texture_mode.upper() == "RGB"


def alpha_crop_audit(
    *,
    manifests: Sequence[Mapping[str, Any]],
    layouts: Mapping[str, Any],
    hub: Mapping[str, Any],
    assets_root: Path,
) -> dict[str, Any]:
    issues: list[dict[str, Any]] = []
    counts: collections.Counter[str] = collections.Counter()
    face_short = {
        "checked": 0,
        "lt48": 0,
        "lt64": 0,
        "lt80": 0,
        "error": 0,
        "warn": 0,
        "notice": 0,
    }
    directories: dict[str, dict[str, str]] = {}
    for manifest in manifests:
        pack = str(manifest.get("pack"))
        group_index = int(manifest.get("groupIndex") or 0)
        page = int(manifest.get("page") or 0)
        page_issues, crop_stats = crop_issues(manifest)
        issues.extend(page_issues)
        value = crop_stats.get("faceShortInCell")
        if value is not None:
            face_short["checked"] += 1
            if value < FACE_SHORT_ERROR:
                face_short["lt48"] += 1
                face_short["error"] += 1
            if value < FACE_SHORT_WARN:
                face_short["lt64"] += 1
                face_short["warn"] += 1
            if value < FACE_SHORT_NOTICE:
                face_short["lt80"] += 1
                if value >= FACE_SHORT_WARN:
                    face_short["notice"] += 1

        _, layout_sprites = _layout_entry(layouts, pack)
        hub_groups = _hub_groups(hub, pack)
        if pack not in directories:
            directories[pack] = index_directory(assets_root / pack)
        index = directories[pack]
        diffs = manifest.get("diffs") if isinstance(manifest.get("diffs"), list) else []
        for diff in diffs:
            if not isinstance(diff, Mapping):
                continue
            sprite = diff.get("sprite")
            if not isinstance(sprite, str) or not sprite:
                continue
            counts["spritesChecked"] += 1
            cell_mode = _mapping(diff.get("cellMode"))
            declared = _hub_alpha(hub_groups, group_index, sprite)
            layout_sprite = layout_sprites.get(sprite, {})
            layout_alpha = layout_sprite.get("alpha")
            if declared is None and isinstance(layout_alpha, str) and layout_alpha:
                declared = layout_alpha
            if declared is None and bool(cell_mode.get("alphaTex")):
                declared = ""
            if declared is not None:
                counts["alphaDeclared"] += 1
                mask_name = resolve(mask_candidates(sprite, declared or None), index)
                if mask_name is None:
                    counts["alphaMissing"] += 1
                    issues.append(
                        _issue(
                            pack=pack,
                            group_index=group_index,
                            page=page,
                            sprite=sprite,
                            kind="alpha_declared_missing",
                            severity="error",
                            detail=(
                                f"hub/清单声明 alpha（{declared or 'alphaTex'}），"
                                "但磁盘找不到可用遮罩"
                            ),
                        )
                    )
                else:
                    counts["alphaResolved"] += 1

            if not bool(cell_mode.get("composited")):
                continue
            texture_name = resolve(texture_candidates(sprite), index)
            if texture_name is None:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=page,
                        sprite=sprite,
                        kind="sprite_texture_missing",
                        severity="error",
                        detail="合成模式但找不到 sprite 贴图",
                    )
                )
                continue
            if Image is None:
                continue
            texture_path = assets_root / pack / texture_name
            try:
                with Image.open(texture_path) as texture:
                    texture_mode = texture.mode
            except OSError as error:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=page,
                        sprite=sprite,
                        kind="sprite_texture_unreadable",
                        severity="error",
                        detail=f"贴图无法读取：{error}",
                    )
                )
                continue
            counts["backgroundChecked"] += 1
            if not _sprite_with_background(
                layout_sprite=layout_sprite,
                cell_mode=cell_mode,
                texture_mode=texture_mode,
            ):
                continue
            counts["backgroundCandidates"] += 1
            mask_name = resolve(
                mask_candidates(sprite, declared or None), index
            )
            mask_path = assets_root / pack / mask_name if mask_name else None
            try:
                composed = compose_alpha(texture_path, mask_path)
            except OSError as error:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=page,
                        sprite=sprite,
                        kind="alpha_compose_failed",
                        severity="error",
                        detail=f"alpha 合成失败：{error}",
                    )
                )
                continue
            corners = _corner_values(composed)
            opaque = sum(1 for value in corners if value >= 200)
            if opaque >= 3:
                counts["backgroundResidue"] += 1
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=page,
                        sprite=sprite,
                        kind="background_residue",
                        severity="warn",
                        detail=(
                            "合成后四角中 "
                            f"{opaque}/4 角不透明且贴图带背景"
                            f"（cornerAlpha={corners}）"
                        ),
                    )
                )

    issues.sort(
        key=lambda row: (
            row["pack"],
            row["group"],
            row["page"] or 0,
            row["sprite"] or "",
            row["kind"],
        )
    )
    counts["issues"] = len(issues)
    counts["errors"] = sum(1 for issue in issues if issue["severity"] == "error")
    counts["warns"] = sum(1 for issue in issues if issue["severity"] == "warn")
    counts["notices"] = sum(1 for issue in issues if issue["severity"] == "notice")
    counts["pagesChecked"] = len(manifests)
    return {
        "issues": issues,
        "counts": {
            "pagesChecked": counts["pagesChecked"],
            "spritesChecked": counts["spritesChecked"],
            "alphaDeclared": counts["alphaDeclared"],
            "alphaResolved": counts["alphaResolved"],
            "alphaMissing": counts["alphaMissing"],
            "backgroundChecked": counts["backgroundChecked"],
            "backgroundCandidates": counts["backgroundCandidates"],
            "backgroundResidue": counts["backgroundResidue"],
            "issues": counts["issues"],
            "errors": counts["errors"],
            "warns": counts["warns"],
            "notices": counts["notices"],
            "faceShortInCell": face_short,
            "byKind": dict(
                sorted(collections.Counter(issue["kind"] for issue in issues).items())
            ),
        },
    }


def _page_map(
    manifests: Sequence[Mapping[str, Any]],
) -> dict[tuple[str, int], list[Mapping[str, Any]]]:
    pages: dict[tuple[str, int], list[Mapping[str, Any]]] = collections.defaultdict(list)
    for manifest in manifests:
        pack = manifest.get("pack")
        group_index = manifest.get("groupIndex")
        if isinstance(pack, str) and isinstance(group_index, int):
            pages[(pack, group_index)].append(manifest)
    for rows in pages.values():
        rows.sort(key=lambda row: int(row.get("page") or 0))
    return pages


def _base_sprite(base: object) -> str | None:
    if isinstance(base, Mapping):
        sprite = base.get("sprite")
        return sprite if isinstance(sprite, str) and sprite else None
    return base if isinstance(base, str) and base else None


def _belongs_to_pack(pack: str, sprite: str) -> bool:
    lowered = sprite.lower()
    pack_lower = pack.lower()
    stem = pack_lower.rsplit("_", 1)[0]
    return lowered.startswith(pack_lower) or lowered.startswith(stem)


def multi_group_audit(
    *,
    plan: Mapping[str, Any],
    manifests: Sequence[Mapping[str, Any]],
    layouts: Mapping[str, Any],
    hub: Mapping[str, Any],
    assets_root: Path | None = None,
) -> dict[str, Any]:
    pages = _page_map(manifests)
    issues: list[dict[str, Any]] = []
    multi_packs: list[str] = []
    groups_checked = 0
    asset_indexes: dict[str, dict[str, str]] = {}
    for pack_entry in plan.get("packs") or []:
        if not isinstance(pack_entry, Mapping):
            continue
        pack = pack_entry.get("pack")
        groups = pack_entry.get("groups")
        if not isinstance(pack, str) or not isinstance(groups, list) or len(groups) < 2:
            continue
        multi_packs.append(pack)
        _, layout_sprites = _layout_entry(layouts, pack)
        hub_groups = _hub_groups(hub, pack)
        for group in groups:
            if not isinstance(group, Mapping):
                continue
            groups_checked += 1
            group_index = int(group.get("groupIndex") or 0)
            base = _base_sprite(group.get("base"))
            if base is None:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=None,
                        sprite=None,
                        kind="base_missing_in_plan",
                        severity="error",
                        detail="plan 组缺少 base sprite",
                    )
                )
                continue
            if not _belongs_to_pack(pack, base):
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=None,
                        sprite=base,
                        kind="base_cross_pack",
                        severity="error",
                        detail="plan base sprite 不属于本包，疑似跨组借用",
                    )
                )
            layout_sprite = layout_sprites.get(base)
            if layout_sprite is None:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=None,
                        sprite=base,
                        kind="base_not_in_layout",
                        severity="error",
                        detail="layout 中找不到该 base sprite",
                    )
                )
            else:
                for field in ("bbox", "rawWidth", "rawHeight"):
                    if layout_sprite.get(field) in (None, [], 0):
                        issues.append(
                            _issue(
                                pack=pack,
                                group_index=group_index,
                                page=None,
                                sprite=base,
                                kind=f"base_{field}_missing",
                                severity="warn",
                                detail=f"layout base sprite 缺少 {field}",
                            )
                        )
            if assets_root is not None:
                if pack not in asset_indexes:
                    asset_indexes[pack] = index_directory(assets_root / pack)
                index = asset_indexes[pack]
                if resolve(texture_candidates(base), index) is None:
                    issues.append(
                        _issue(
                            pack=pack,
                            group_index=group_index,
                            page=None,
                            sprite=base,
                            kind="base_texture_missing",
                            severity="error",
                            detail="磁盘找不到 base 贴图",
                        )
                    )
                base_alpha = _hub_alpha(hub_groups, group_index, base)
                if base_alpha is None:
                    layout_alpha = layout_sprite.get("alpha") if layout_sprite else None
                    base_alpha = (
                        layout_alpha
                        if isinstance(layout_alpha, str) and layout_alpha
                        else None
                    )
                if base_alpha is not None and resolve(
                    mask_candidates(base, base_alpha), index
                ) is None:
                    issues.append(
                        _issue(
                            pack=pack,
                            group_index=group_index,
                            page=None,
                            sprite=base,
                            kind="base_alpha_missing",
                            severity="error",
                            detail=f"base 声明 alpha（{base_alpha}）但找不到遮罩",
                        )
                    )
            if group_index >= len(hub_groups):
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=None,
                        sprite=base,
                        kind="hub_group_missing",
                        severity="warn",
                        detail="hub 中找不到对应 group",
                    )
                )
            else:
                hub_group = hub_groups[group_index]
                if not hub_group.get("facePos") or not hub_group.get("faceSize"):
                    issues.append(
                        _issue(
                            pack=pack,
                            group_index=group_index,
                            page=None,
                            sprite=base,
                            kind="hub_face_geometry_missing",
                            severity="warn",
                            detail="hub group 缺少 facePos/faceSize",
                        )
                    )
            rows = pages.get((pack, group_index), [])
            if not rows:
                continue
            first = rows[0]
            page_base = _mapping(first.get("base"))
            first_sprite = page_base.get("sprite")
            if first_sprite != base:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=int(first.get("page") or 0),
                        sprite=first_sprite if isinstance(first_sprite, str) else None,
                        kind="p1_base_mismatch",
                        severity="error",
                        detail=f"p1 BASE「{first_sprite}」!= plan base「{base}」",
                    )
                )
            if page_base.get("role") != "base" or page_base.get("labelRequired") is not False:
                issues.append(
                    _issue(
                        pack=pack,
                        group_index=group_index,
                        page=int(first.get("page") or 0),
                        sprite=first_sprite if isinstance(first_sprite, str) else None,
                        kind="p1_base_anchor_invalid",
                        severity="warn",
                        detail="p1 BASE 必须为 role=base 且 labelRequired=false 的锚点",
                    )
                )
    issues.sort(
        key=lambda row: (row["pack"], row["group"], row["kind"], row["sprite"] or "")
    )
    return {
        "multiGroupPacks": len(multi_packs),
        "packs": multi_packs,
        "groupsChecked": groups_checked,
        "issues": issues,
        "basis": (
            "用 plan 的 base + p1 manifest 的 base.sprite 对照，并以 layout 的 "
            "bbox/rawWidth/rawHeight 与 hub 的 facePos/faceSize 核对可渲染性；"
            "未做像素级重算。"
        ),
    }


def _group_state_values(manifest: Mapping[str, Any] | None) -> dict[str, Any]:
    state = _mapping(manifest.get("groupState")) if manifest is not None else {}
    return {field: state.get(field) for field in GROUP_STATE_FIELDS}


def _value_complete(value: object) -> bool:
    if not isinstance(value, str):
        return False
    stripped = value.strip()
    lowered = stripped.lower()
    if not stripped or lowered in PLACEHOLDER_VALUES:
        return False
    return not any(
        token in lowered for token in ("?", "？", "unknown", "none", "null")
    )


def group_state_audit(
    *,
    plan: Mapping[str, Any],
    manifests: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    pages = _page_map(manifests)
    total_groups = 0
    groups_with_pages = 0
    complete_groups = 0
    complete_with_pages = 0
    field_null_counts = {field: 0 for field in GROUP_STATE_FIELDS}
    field_null_with_pages = {field: 0 for field in GROUP_STATE_FIELDS}
    incomplete: list[dict[str, Any]] = []
    for pack_entry in plan.get("packs") or []:
        if not isinstance(pack_entry, Mapping):
            continue
        pack = pack_entry.get("pack")
        groups = pack_entry.get("groups")
        if not isinstance(pack, str) or not isinstance(groups, list):
            continue
        for group in groups:
            if not isinstance(group, Mapping):
                continue
            total_groups += 1
            group_index = int(group.get("groupIndex") or 0)
            rows = pages.get((pack, group_index), [])
            first = rows[0] if rows else None
            has_pages = first is not None
            if has_pages:
                groups_with_pages += 1
            values = _group_state_values(first)
            for field in GROUP_STATE_FIELDS:
                if values[field] is None:
                    field_null_counts[field] += 1
                    if has_pages:
                        field_null_with_pages[field] += 1
            missing = [
                field for field in GROUP_STATE_REQUIRED if not _value_complete(values[field])
            ]
            complete = not missing
            if complete:
                complete_groups += 1
                if has_pages:
                    complete_with_pages += 1
            else:
                incomplete.append(
                    {
                        "pack": pack,
                        "group": group_index,
                        "hasPages": has_pages,
                        "missingFields": missing,
                        "values": values,
                    }
                )
    return {
        "totalGroups": total_groups,
        "groupsWithPages": groups_with_pages,
        "completeGroups": complete_groups,
        "completeGroupsWithPages": complete_with_pages,
        "incomplete": incomplete,
        "fieldNullCounts": field_null_counts,
        "fieldNullCountsWithPages": field_null_with_pages,
        "requiredFields": list(GROUP_STATE_REQUIRED),
    }


def catalog_audit(
    *,
    packs: Sequence[str],
    catalog_path: Path,
    alter_groups_path: Path,
) -> dict[str, Any]:
    missing: list[str] = []
    if not catalog_path.is_file():
        missing.append(str(catalog_path))
    if not alter_groups_path.is_file():
        missing.append(str(alter_groups_path))
    if missing:
        return {
            "enabled": True,
            "available": False,
            "reason": "可选目录输入缺失：" + "、".join(missing),
            "packs": [],
            "summary": {},
        }
    catalog = read_json(catalog_path)
    alter = read_json(alter_groups_path)
    characters = _mapping(catalog.get("characters"))
    groups = [group for group in alter.get("groups") or [] if isinstance(group, Mapping)]
    unmatched = {
        item for item in alter.get("unmatchedPackIds") or [] if isinstance(item, str)
    }
    rows: list[dict[str, Any]] = []
    for pack in sorted(packs):
        entry = _mapping(characters.get(pack))
        base_char_id = entry.get("baseCharId")
        char_id = entry.get("charId")
        entity_id = entry.get("entityId")
        alter_group_id = entry.get("alterGroupId")
        ids = {
            value
            for value in (base_char_id, char_id, entity_id)
            if isinstance(value, str) and value
        }
        matches: list[dict[str, Any]] = []
        for group in groups:
            members = [
                member.get("charId")
                for member in group.get("members") or []
                if isinstance(member, Mapping)
            ]
            group_id = group.get("groupId")
            matched_by: list[str] = []
            if isinstance(alter_group_id, str) and group_id == alter_group_id:
                matched_by.append("alterGroupId")
            for value in ids:
                if group_id == value:
                    matched_by.append(f"groupId={value}")
                if value in members:
                    matched_by.append(f"member={value}")
            if matched_by:
                matches.append(
                    {
                        "groupId": group_id,
                        "kind": group.get("kind"),
                        "members": [member for member in members if member],
                        "matchedBy": sorted(set(matched_by)),
                    }
                )
        rows.append(
            {
                "pack": pack,
                "entityId": entity_id,
                "baseCharId": base_char_id,
                "charId": char_id,
                "alterGroupId": alter_group_id,
                "nameStatus": entry.get("nameStatus"),
                "name": entry.get("name"),
                "missingInCatalog": not bool(entry),
                "inAlterGroups": bool(matches),
                "alterGroups": matches,
                "inUnmatchedPackIds": pack in unmatched,
            }
        )
    return {
        "enabled": True,
        "available": True,
        "sources": {
            "catalog": catalog_path.as_posix(),
            "alterGroups": alter_groups_path.as_posix(),
        },
        "packs": rows,
        "summary": {
            "packs": len(rows),
            "missingInCatalog": sum(1 for row in rows if row["missingInCatalog"]),
            "inAlterGroups": sum(1 for row in rows if row["inAlterGroups"]),
            "inUnmatchedPackIds": sum(
                1 for row in rows if row["inUnmatchedPackIds"]
            ),
        },
    }


# ---------------------------------------------------------------------------
# Markdown
# ---------------------------------------------------------------------------


def _md(value: object) -> str:
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\n", " ")


def _cell(value: object) -> str:
    text = _md(value)
    return text if text else "-"


def _fmt(value: object, digits: int = 4) -> str:
    if isinstance(value, float):
        return f"{value:.{digits}f}"
    return _cell(value)


def render_markdown(payload: Mapping[str, Any]) -> str:
    totals = payload["totals"]
    evidence = payload["evidence"]
    weak = evidence["weakEvidence"]
    low = payload["lowConfidence"]
    polarity = payload["polarity"]
    counts = polarity["counts"]
    alpha = payload["alphaCrop"]
    multi = payload["multiGroup"]
    state = payload["groupState4d"]
    catalog = payload.get("catalog")
    generated_at = payload["generatedAt"]

    lines: list[str] = [
        f"# {payload['batchName']} 质量审计报告",
        "",
        f"- 生成时间（UTC）：`{generated_at}`",
        f"- 批次目录：`{payload['batchDir']}`",
        f"- 口径：只读 merged / pages / plan / layouts / hub，不重新聚合、不重标。",
        "",
        "## 1. 核心计数",
        "",
        "| 指标 | 数值 |",
        "| --- | ---: |",
        f"| 包 | {totals['packs']} |",
        f"| 组 | {totals['groups']} |",
        f"| 页 | {totals['pages']} |",
        f"| 条目 | {totals['items']} |",
        f"| 待标条目 | {totals['labelItems']} |",
        f"| 继承条目 | {totals['inheritedItems']} |",
        f"| 置信度均值 | {_fmt(totals['meanConfidence'])} |",
        f"| 置信度区间 | {_fmt(totals['minConfidence'])} – {_fmt(totals['maxConfidence'])} |",
        f"| 低置信（<= {low['threshold']}） | {low['count']}（待标 {low['labelCount']} / 继承 {low['inheritedCount']}） |",
        f"| visual+ref 弱证据 | {weak['count']}（待标 {weak['labelCount']} / 继承 {weak['inheritedCount']}） |",
        "",
        "## 2. 证据来源",
        "",
        "| evidenceSource | 条数 | 均值 | min | max |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    for source, row in evidence.items():
        if source == "weakEvidence":
            continue
        lines.append(
            f"| `{_md(source)}` | {row['count']} | {_fmt(row['mean'], 4)} | "
            f"{_fmt(row['min'], 4)} | {_fmt(row['max'], 4)} |"
        )

    lines.extend(
        [
            "",
            "### 2.1 弱证据明细（visual+ref）",
            "",
            "| 包 | 组 | sprite | 主情绪 | 置信度 | 来源 |",
            "| --- | ---: | --- | --- | ---: | --- |",
        ]
    )
    for row in weak["items"]:
        lines.append(
            f"| {_md(row['pack'])} | {row['groupIndex']} | `{_md(row['sprite'])}` | "
            f"{_cell(row['coreEmotion'])} | {_fmt(row['confidence'], 4)} | "
            f"{'继承(g%s)' % row['inheritedFromGroup'] if row['inherited'] else '待标'} |"
        )
    if not weak["items"]:
        lines.append("| - | - | - | - | - | 0 条 |")

    r1c = counts["r1"]
    r2c = counts["r2"]
    r3c = counts["r3"]
    lines.extend(
        [
            "",
            "## 3. 情绪极性规则",
            "",
            "### 3.1 汇总",
            "",
            "| 规则 | 命中 | benign | wide 复核 | mild | 误报 | 真冲突 |",
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
            f"| R1 | {r1c['total']} | {r1c['benign']} | {r1c['wideReview']} | "
            f"{r1c['mild']} | 0 | {r1c['trueConflict']} |",
            f"| R2 | {r2c['total']} | 0 | 0 | 0 | 0 | {r2c['trueConflict']} |",
            f"| R3 | {r3c['total']} | 0 | 0 | 0 | {r3c['falsePositive']} | "
            f"{r3c['trueConflict']} |",
            "",
            f"- R1 子规则：R1-eye {r1c['subruleEye']}、R1-mouth {r1c['subruleMouth']}、"
            f"两者同时命中 {r1c['both']}。",
            f"- R3 来源：极性 {r3c['polarity']}、visualCue 关键词 {r3c['visual']}。",
            "",
            "### 3.2 R1 按包分布",
            "",
            "| 包 | R1 | R2 | R3 |",
            "| --- | ---: | ---: | ---: |",
        ]
    )
    for pack, row in counts["byPack"].items():
        if not any(row.values()):
            continue
        lines.append(f"| {_md(pack)} | {row['r1']} | {row['r2']} | {row['r3']} |")
    if not any(any(row.values()) for row in counts["byPack"].values()):
        lines.append("| - | 0 | 0 | 0 |")

    lines.extend(
        [
            "",
            "### 3.3 R1 命中明细",
            "",
            "| 包 | 组 | sprite | 主情绪 | eyes | mouth | 子规则 | 分类 | 理由 |",
            "| --- | ---: | --- | --- | --- | --- | --- | --- | --- |",
        ]
    )
    for hit in polarity["R1"]["hits"]:
        lines.append(
            f"| {_md(hit['pack'])} | {hit['groupIndex']} | `{_md(hit['sprite'])}` | "
            f"{_cell(hit['coreEmotion'])} | {_cell(hit['eyes'])} | {_cell(hit['mouth'])} | "
            f"{hit['subrule']} | {hit['classification']} | {_md(hit['reason'])} |"
        )
    if not polarity["R1"]["hits"]:
        lines.append("| - | - | - | - | - | - | - | - | 0 条 |")

    lines.extend(
        [
            "",
            "### 3.4 R2 / R3 命中明细",
            "",
            "| 规则 | 包 | 组 | sprite | 主情绪 | mouth | 判定 | 理由 |",
            "| --- | --- | ---: | --- | --- | --- | --- | --- |",
        ]
    )
    for hit in polarity["R2"]["hits"]:
        lines.append(
            f"| R2 | {_md(hit['pack'])} | {hit['groupIndex']} | `{_md(hit['sprite'])}` | "
            f"{_cell(hit['coreEmotion'])} | {_cell(hit['mouth'])} | 真冲突 | "
            f"{_md(hit['reason'])} |"
        )
    for hit in polarity["R3"]["hits"]:
        verdict = "误报" if hit["falsePositive"] else "真冲突"
        lines.append(
            f"| R3 | {_md(hit['pack'])} | {hit['groupIndex']} | `{_md(hit['sprite'])}` | "
            f"{_cell(hit['coreEmotion'])} | {_cell(hit['mouth'])} | {verdict} | "
            f"{_md(hit['reason'])} |"
        )
    if not polarity["R2"]["hits"] and not polarity["R3"]["hits"]:
        lines.append("| - | - | - | - | - | - | 0 条 | - |")

    ac = alpha["counts"]
    lines.extend(
        [
            "",
            "## 4. Alpha / 裁切",
            "",
            "| 指标 | 数值 |",
            "| --- | ---: |",
            f"| 检查页 | {ac['pagesChecked']} |",
            f"| 检查 sprite | {ac['spritesChecked']} |",
            f"| 声明 alpha 的 sprite | {ac['alphaDeclared']} |",
            f"| 成功解析 alpha | {ac['alphaResolved']} |",
            f"| alpha 缺失 | {ac['alphaMissing']} |",
            f"| 合成贴图检查 / 带背景候选 | {ac['backgroundChecked']} / "
            f"{ac['backgroundCandidates']} |",
            f"| 背景残留 | {ac['backgroundResidue']} |",
            f"| error / warn / notice | {ac['errors']} / {ac['warns']} / {ac['notices']} |",
            f"| faceShortInCell <48 / <64 / <80 | {ac['faceShortInCell']['lt48']} / "
            f"{ac['faceShortInCell']['lt64']} / {ac['faceShortInCell']['lt80']} |",
            "",
            "| 包 | 组 | 页 | sprite | 类型 | 级别 | 详情 |",
            "| --- | ---: | ---: | --- | --- | --- | --- |",
        ]
    )
    for issue in alpha["issues"]:
        lines.append(
            f"| {_md(issue['pack'])} | {issue['group']} | {_cell(issue['page'])} | "
            f"`{_md(issue['sprite'])}` | {issue['kind']} | {issue['severity']} | "
            f"{_md(issue['detail'])} |"
        )
    if not alpha["issues"]:
        lines.append("| - | - | - | - | - | - | 0 条 |")

    lines.extend(
        [
            "",
            "## 5. 生成组页面一致性（多组包）",
            "",
            f"- 多组包：{multi['multiGroupPacks']}；检查组：{multi['groupsChecked']}。",
            f"- 依据：{_md(multi['basis'])}",
            "",
            "| 包 | 组 | sprite | 类型 | 级别 | 详情 |",
            "| --- | ---: | --- | --- | --- | --- |",
        ]
    )
    for issue in multi["issues"]:
        lines.append(
            f"| {_md(issue['pack'])} | {issue['group']} | `{_md(issue['sprite'])}` | "
            f"{issue['kind']} | {issue['severity']} | {_md(issue['detail'])} |"
        )
    if not multi["issues"]:
        lines.append("| - | - | - | - | - | 0 条 |")

    lines.extend(
        [
            "",
            "## 6. 4D groupState 完整率",
            "",
            "| 指标 | 数值 |",
            "| --- | ---: |",
            f"| 总组数 | {state['totalGroups']} |",
            f"| 有页面组 | {state['groupsWithPages']} |",
            f"| completeGroups | {state['completeGroups']} |",
            f"| completeGroupsWithPages | {state['completeGroupsWithPages']} |",
            f"| 不完整组 | {len(state['incomplete'])} |",
            "",
            "| 字段 | null 数（全部组） | null 数（有页面组） |",
            "| --- | ---: | ---: |",
        ]
    )
    for field in GROUP_STATE_FIELDS:
        lines.append(
            f"| {field} | {state['fieldNullCounts'][field]} | "
            f"{state['fieldNullCountsWithPages'][field]} |"
        )
    lines.extend(["", f"- 完整判定字段：{', '.join(state['requiredFields'])}。"])
    if state["incomplete"]:
        sample = ", ".join(
            f"{row['pack']}|g{row['group']}"
            for row in state["incomplete"][:8]
        )
        lines.append(f"- 不完整组示例：{sample}（完整清单见 JSON）。")

    if catalog is not None:
        lines.extend(
            [
                "",
                "## 7. 目录归组（--check-catalog）",
                "",
            ]
        )
        if not catalog.get("available"):
            lines.append(f"- 不可用：{_md(catalog.get('reason'))}")
        else:
            summary = catalog["summary"]
            lines.extend(
                [
                    f"- 包：{summary['packs']}；catalog 缺失：{summary['missingInCatalog']}；"
                    f"在 alter_groups：{summary['inAlterGroups']}；"
                    f"在 unmatchedPackIds：{summary['inUnmatchedPackIds']}。",
                    "",
                    "| 包 | entityId | baseCharId | alterGroupId | nameStatus | alter_groups | unmatched |",
                    "| --- | --- | --- | --- | --- | --- | --- |",
                ]
            )
            for row in catalog["packs"]:
                alter_cell = (
                    ", ".join(
                        f"{match['groupId']}({match['kind']})"
                        for match in row["alterGroups"]
                    )
                    if row["inAlterGroups"]
                    else "-"
                )
                lines.append(
                    f"| {_md(row['pack'])} | {_cell(row['entityId'])} | "
                    f"{_cell(row['baseCharId'])} | {_cell(row['alterGroupId'])} | "
                    f"{_cell(row['nameStatus'])} | {_md(alter_cell)} | "
                    f"{'是' if row['inUnmatchedPackIds'] else '否'} |"
                )

    lines.extend(
        [
            "",
            "---",
            "",
            f"- 生成时间（UTC）：`{generated_at}`",
            "- R1 的 `wide_review` 与 `mild` 均非真冲突；`benign` 只统计标准笑眼组合。",
            "- 背景残留只针对 body / wholeBody / RGB 贴图合成进 faceRect 的失败模式。",
            "- 本报告只读输入，未修改 merged / results / pages / plan / data / src / docs。",
            "",
        ]
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def build_report(
    *,
    batch_name: str,
    batch_dir: Path,
    layouts_path: Path,
    hub_path: Path,
    assets_root: Path,
    check_catalog: bool,
    catalog_path: Path,
    alter_groups_path: Path,
    fixed_time: str | None = None,
) -> dict[str, Any]:
    plan_path = batch_dir / "plan.json"
    if not batch_dir.is_dir():
        raise AuditInputError(f"批次目录不存在：{batch_dir}")
    for path in (batch_dir / "merged", batch_dir / "pages", plan_path):
        if not path.exists():
            raise AuditInputError(f"缺少批次输入：{path}")
    if not layouts_path.is_file():
        raise AuditInputError(f"缺少布局表：{layouts_path}")
    if not hub_path.is_file():
        raise AuditInputError(f"缺少 sprite hub：{hub_path}")

    plan = read_json(plan_path)
    layouts = read_json(layouts_path)
    hub = read_json(hub_path)
    if not isinstance(plan, Mapping):
        raise AuditInputError(f"plan 顶层必须是对象：{plan_path}")
    if not isinstance(layouts, Mapping):
        raise AuditInputError(f"layout 顶层必须是对象：{layouts_path}")
    if not isinstance(hub, Mapping):
        raise AuditInputError(f"hub 顶层必须是对象：{hub_path}")

    items = collect_merged_items(batch_dir)
    manifests = discover_page_manifests(batch_dir)
    if not items:
        raise AuditInputError(f"merged 中没有条目：{batch_dir / 'merged'}")
    if not manifests:
        raise AuditInputError(f"pages 中没有 manifest：{batch_dir / 'pages'}")

    pack_names = sorted({str(item["_pack"]) for item in items})
    generated_at = fixed_time or datetime.now(timezone.utc).replace(
        microsecond=0
    ).isoformat().replace("+00:00", "Z")

    evidence = evidence_audit(items)
    payload: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "batchName": batch_name,
        "batchId": plan.get("batchId"),
        "generatedAt": generated_at,
        "batchDir": batch_dir.as_posix(),
        "totals": compute_totals(items, manifests),
        "evidence": evidence,
        "lowConfidence": low_confidence_audit(items),
        "polarity": polarity_audit(items, pack_names),
        "alphaCrop": {
            "sources": {
                "layouts": layouts_path.as_posix(),
                "hub": hub_path.as_posix(),
                "assets": assets_root.as_posix(),
            },
            **alpha_crop_audit(
                manifests=manifests,
                layouts=layouts,
                hub=hub,
                assets_root=assets_root,
            ),
        },
        "multiGroup": multi_group_audit(
            plan=plan,
            manifests=manifests,
            layouts=layouts,
            hub=hub,
            assets_root=assets_root,
        ),
        "groupState4d": group_state_audit(plan=plan, manifests=manifests),
        "weakEvidence": evidence["weakEvidence"],
    }
    if check_catalog:
        payload["catalog"] = catalog_audit(
            packs=pack_names,
            catalog_path=catalog_path,
            alter_groups_path=alter_groups_path,
        )
    return payload


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="只读审计立绘表情批次的标注质量与素材一致性"
    )
    parser.add_argument("--batch-name", required=True)
    parser.add_argument("--batch-root", default=str(DEFAULT_BATCH_ROOT))
    parser.add_argument("--out-json", default=None)
    parser.add_argument("--out-md", default=None)
    parser.add_argument("--check-catalog", action="store_true")
    parser.add_argument("--layouts", default=str(DEFAULT_LAYOUTS))
    parser.add_argument("--hub", default=str(DEFAULT_HUB))
    parser.add_argument("--assets-root", default=str(DEFAULT_ASSETS))
    parser.add_argument("--catalog", default=str(DEFAULT_CATALOG))
    parser.add_argument("--alter-groups", default=str(DEFAULT_ALTER_GROUPS))
    parser.add_argument("--fixed-time", default=None)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    batch_root = Path(args.batch_root)
    batch_dir = batch_root / args.batch_name
    out_json = (
        Path(args.out_json)
        if args.out_json
        else batch_dir / "reports" / f"{args.batch_name}_quality_audit.json"
    )
    out_md = (
        Path(args.out_md)
        if args.out_md
        else out_json.with_suffix(".md")
    )
    try:
        payload = build_report(
            batch_name=args.batch_name,
            batch_dir=batch_dir,
            layouts_path=Path(args.layouts),
            hub_path=Path(args.hub),
            assets_root=Path(args.assets_root),
            check_catalog=bool(args.check_catalog),
            catalog_path=Path(args.catalog),
            alter_groups_path=Path(args.alter_groups),
            fixed_time=args.fixed_time,
        )
    except AuditInputError as error:
        print(f"[audit] 输入错误：{error}", file=sys.stderr)
        return 2
    except (OSError, ValueError) as error:
        print(f"[audit] 读取失败：{error}", file=sys.stderr)
        return 2

    write_json(out_json, payload)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_md.write_text(
        render_markdown(payload), encoding="utf-8", newline="\n"
    )
    totals = payload["totals"]
    counts = payload["polarity"]["counts"]
    alpha = payload["alphaCrop"]["counts"]
    print(
        f"[audit] {args.batch_name}: packs={totals['packs']} groups={totals['groups']} "
        f"pages={totals['pages']} items={totals['items']} "
        f"R1={counts['r1']['total']} R2={counts['r2']['total']} "
        f"R3={counts['r3']['total']} alphaMissing={alpha['alphaMissing']} "
        f"cropErrors={alpha['errors']} -> {out_json.as_posix()}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
