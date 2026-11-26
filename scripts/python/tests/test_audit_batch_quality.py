"""audit_batch_quality 的纯函数与端到端回归。"""

from __future__ import annotations

from pathlib import Path

import json

from PIL import Image

from tagging import audit_batch_quality as audit


def _item(
    item_id: str = "p1|0|1$1",
    *,
    core: str = "微笑",
    eyes: str = "closed",
    mouth: str = "smile",
    confidence: float = 0.86,
    evidence: str = "visual+ref+script",
    nuance: list[str] | None = None,
    cue: str = "",
    inherited: int | None = None,
    pack: str = "p1",
    group: int = 0,
) -> dict:
    item: dict = {
        "id": item_id,
        "coreEmotion": core,
        "eyes": eyes,
        "mouth": mouth,
        "confidence": confidence,
        "evidenceSource": evidence,
        "nuanceTags": nuance or ["温和"],
        "visualCue": cue,
        "_pack": pack,
        "_groupIndex": group,
    }
    if inherited is not None:
        item["inheritedFromGroup"] = inherited
    return item


def _manifest(
    *,
    pack: str = "p1",
    group: int = 0,
    page: int = 1,
    box: list[int] | None = None,
    subject: list[int] | None = None,
    face_short: float | None = 100.0,
    diffs: list[dict] | None = None,
    group_state: dict | None = None,
) -> dict:
    payload = {
        "pack": pack,
        "groupIndex": group,
        "page": page,
        "pageKey": f"{pack}|{group}|{page}",
        "base": {
            "id": f"{pack}|{group}|{pack}$1",
            "sprite": f"{pack}$1",
            "role": "base",
            "labelRequired": False,
        },
        "cropDecision": {
            "box": box or [0, 0, 100, 100],
            "subjectBox": subject or [0, 0, 1000, 1000],
            "faceShortInCell": face_short,
        },
        "diffs": diffs or [],
        "groupState": group_state
        or {
            "outfit": None,
            "prop": None,
            "pose": None,
            "sceneUsage": None,
            "shortLabel": None,
        },
    }
    return payload


def _write_json(path: Path, payload: object) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return path


# ---------------------------------------------------------------------------
# 极性规则
# ---------------------------------------------------------------------------


def test_r1_benign_wide_mild_and_conflict() -> None:
    benign = audit.classify_r1(_item(core="微笑", eyes="closed", mouth="smile"))
    assert benign is not None
    assert benign["classification"] == "benign"
    assert benign["benign"] is True
    assert benign["subrule"] == "R1-eye"

    wide = audit.classify_r1(
        _item(
            core="开心",
            eyes="wide",
            mouth="open_wide",
            cue="双目睁亮，兴奋大笑。",
        )
    )
    assert wide is not None
    assert wide["classification"] == "wide_review"
    assert wide["wideReview"] is True
    assert wide["trueConflict"] is False
    assert "睁亮" in wide["reason"]

    mild = audit.classify_r1(_item(core="开心", eyes="open", mouth="open_wide"))
    assert mild is not None
    assert mild["classification"] == "mild"

    conflict = audit.classify_r1(_item(core="开心", eyes="wide", mouth="frown"))
    assert conflict is not None
    assert conflict["classification"] == "conflict"
    assert conflict["trueConflict"] is True

    assert audit.classify_r1(_item(core="平静", eyes="open", mouth="smile")) is None


def test_r2_smiling_negative_core() -> None:
    hit = audit.classify_r2(_item(core="担忧", eyes="open", mouth="smile"))
    assert hit is not None
    assert hit["trueConflict"] is True
    assert audit.classify_r2(_item(core="担忧", eyes="open", mouth="frown")) is None


def test_r3_negation_and_surprise_are_false_positives() -> None:
    negated = audit.classify_r3(
        _item(
            core="担忧",
            eyes="narrowed",
            mouth="frown",
            nuance=["忧心忡忡", "难以安心"],
            cue="眉头微蹙，眼眶盈润。",
        )
    )
    assert negated is not None
    assert negated["falsePositive"] is True
    assert negated["trueConflict"] is False
    assert "否定式" in negated["reason"]

    surprise = audit.classify_r3(
        _item(
            core="惊讶",
            eyes="wide",
            mouth="talking",
            nuance=["意外", "欣喜"],
            cue="双眼睁大。",
        )
    )
    assert surprise is not None
    assert surprise["falsePositive"] is True
    assert "惊喜" in surprise["reason"]

    # 两个 tag 拼接不能凭空产生「安心」。
    assert (
        audit.classify_r3(
            _item(
                core="担忧",
                eyes="wide",
                mouth="open_wide",
                nuance=["惊惶不安", "心急如焚"],
                cue="眉头紧蹙。",
            )
        )
        is None
    )


def test_r3_visual_keyword_is_true_conflict() -> None:
    hit = audit.classify_r3(
        _item(core="开心", eyes="open", mouth="smile", cue="皱眉却嘴角上扬。")
    )
    assert hit is not None
    assert hit["ruleKind"] == "R3-visual"
    assert hit["falsePositive"] is False
    assert hit["trueConflict"] is True


def test_polarity_counts_match_baseline_shape() -> None:
    items = [
        _item("p1|0|1$1", core="微笑", eyes="closed", mouth="smile"),
        _item("p1|0|2$1", core="开心", eyes="wide", mouth="open_wide", cue="睁亮"),
        _item("p1|0|3$1", core="开心", eyes="open", mouth="open_wide"),
        _item("p1|0|4$1", core="担忧", eyes="open", mouth="smile"),
        _item(
            "p1|0|5$1",
            core="担忧",
            eyes="narrowed",
            mouth="frown",
            nuance=["难以安心"],
        ),
    ]
    result = audit.polarity_audit(items, ["p1"])
    counts = result["counts"]
    assert counts["r1"]["total"] == 3
    assert counts["r1"]["benign"] == 1
    assert counts["r1"]["wideReview"] == 1
    assert counts["r1"]["mild"] == 1
    assert counts["r2"]["total"] == 1
    assert counts["r3"]["total"] == 1
    assert counts["r3"]["falsePositive"] == 1
    assert counts["byPack"]["p1"] == {"r1": 3, "r2": 1, "r3": 1}


# ---------------------------------------------------------------------------
# alpha / 裁切
# ---------------------------------------------------------------------------


def _opaque_png(path: Path, size: tuple[int, int] = (16, 16)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", size, (180, 140, 120, 255)).save(path)


def test_alpha_declared_but_mask_missing_is_error(tmp_path: Path) -> None:
    assets = tmp_path / "assets"
    _opaque_png(assets / "p1" / "T_1_1.png")
    layouts = {
        "portraits": {
            "p1": {"sprites": [{"name": "1$1", "bbox": [0, 0, 16, 16], "rawWidth": 16, "rawHeight": 16}]}
        }
    }
    hub = {
        "p1": {
            "groups": [
                {
                    "facePos": {"x": 1, "y": 2},
                    "faceSize": {"x": 8, "y": 8},
                    "sprites": [{"sprite": "1$1", "alphaTex": "1$[alpha]"}],
                }
            ]
        }
    }
    manifest = _manifest(diffs=[{"sprite": "1$1", "cellMode": {"composited": False}}])
    result = audit.alpha_crop_audit(
        manifests=[manifest],
        layouts=layouts,
        hub=hub,
        assets_root=assets,
    )
    assert result["counts"]["alphaMissing"] == 1
    assert any(issue["kind"] == "alpha_declared_missing" for issue in result["issues"])


def test_background_residue_warns_for_body_texture(tmp_path: Path) -> None:
    assets = tmp_path / "assets"
    _opaque_png(assets / "p1" / "T_body_1.png", (32, 32))
    layouts = {
        "portraits": {
            "p1": {
                "sprites": [
                    {
                        "name": "body$1",
                        "isBody": True,
                        "bbox": [0, 0, 32, 32],
                        "rawWidth": 32,
                        "rawHeight": 32,
                    }
                ]
            }
        }
    }
    hub = {"p1": {"groups": [{"facePos": {"x": 1, "y": 2}, "faceSize": {"x": 8, "y": 8}, "sprites": []}]}}
    manifest = _manifest(
        diffs=[
            {
                "sprite": "body$1",
                "cellMode": {"composited": True, "alphaTex": False, "wholeBody": True},
            }
        ]
    )
    result = audit.alpha_crop_audit(
        manifests=[manifest],
        layouts=layouts,
        hub=hub,
        assets_root=assets,
    )
    assert result["counts"]["backgroundResidue"] == 1
    issue = next(
        issue for issue in result["issues"] if issue["kind"] == "background_residue"
    )
    assert issue["severity"] == "warn"
    assert "4/4" in issue["detail"] or "3/4" in issue["detail"]


def test_crop_side_and_face_short_tiers() -> None:
    over = _manifest(box=[0, 0, 400, 300], subject=[0, 0, 200, 200])
    issues, stats = audit.crop_issues(over)
    kinds = {issue["kind"] for issue in issues}
    assert "crop_side_over_360" in kinds
    assert "crop_side_over_subject_ratio" in kinds
    assert stats["side"] == 400

    error_issues, _ = audit.crop_issues(_manifest(face_short=40.0))
    assert any(issue["kind"] == "face_short_in_cell_lt48" for issue in error_issues)

    warn_issues, _ = audit.crop_issues(_manifest(face_short=60.5))
    assert any(issue["kind"] == "face_short_in_cell_lt64" for issue in warn_issues)

    notice_issues, _ = audit.crop_issues(_manifest(face_short=74.2))
    assert any(issue["kind"] == "face_short_in_cell_lt80" for issue in notice_issues)

    clean_issues, _ = audit.crop_issues(_manifest(face_short=90.0))
    assert clean_issues == []


# ---------------------------------------------------------------------------
# 4D / 目录
# ---------------------------------------------------------------------------


def test_group_state_complete_and_incomplete() -> None:
    plan = {
        "packs": [
            {
                "pack": "p1",
                "groups": [{"groupIndex": 0}, {"groupIndex": 1}, {"groupIndex": 2}],
            }
        ]
    }
    manifests = [
        _manifest(
            group=0,
            page=1,
            group_state={
                "outfit": "常服",
                "prop": "无",
                "pose": "站立",
                "sceneUsage": "对话",
                "shortLabel": "常服",
            },
        ),
        _manifest(
            group=1,
            page=1,
            group_state={
                "outfit": "?",
                "prop": "无",
                "pose": "站立",
                "sceneUsage": None,
                "shortLabel": "常服",
            },
        ),
    ]
    result = audit.group_state_audit(plan=plan, manifests=manifests)
    assert result["totalGroups"] == 3
    assert result["groupsWithPages"] == 2
    assert result["completeGroups"] == 1
    assert result["completeGroupsWithPages"] == 1
    assert len(result["incomplete"]) == 2
    incomplete_groups = {row["group"] for row in result["incomplete"]}
    assert incomplete_groups == {1, 2}
    assert result["fieldNullCounts"]["outfit"] == 1
    assert result["fieldNullCounts"]["sceneUsage"] == 2


def test_catalog_missing_files_is_graceful(tmp_path: Path) -> None:
    result = audit.catalog_audit(
        packs=["p1"],
        catalog_path=tmp_path / "missing_catalog.json",
        alter_groups_path=tmp_path / "missing_alter.json",
    )
    assert result["available"] is False
    assert result["packs"] == []
    assert "可选目录输入缺失" in result["reason"]


# ---------------------------------------------------------------------------
# 端到端
# ---------------------------------------------------------------------------


def _build_batch(root: Path) -> dict[str, Path]:
    batch = root / "batch"
    merged = {
        "pack": "p1",
        "groupIndex": 0,
        "items": [
            {
                "id": "p1|0|1$1",
                "coreEmotion": "微笑",
                "faceOccluded": False,
                "nuanceTags": ["温和", "亲切"],
                "eyes": "closed",
                "mouth": "smile",
                "usageContexts": ["问候时"],
                "evidenceSource": "visual+ref+script",
                "confidence": 0.86,
                "visualCue": "双眼轻闭，嘴角上扬。",
                "reviewStatus": "auto",
            }
        ],
    }
    _write_json(batch / "merged" / "p1__g0.json", merged)
    _write_json(
        batch / "pages" / "p1__g0__p1.manifest.json",
        _manifest(
            diffs=[
                {
                    "sprite": "1$1",
                    "cellMode": {
                        "sprite": "1$1",
                        "alphaTex": False,
                        "alphaVerified": True,
                        "mode": "faceRectComposite",
                        "wholeBody": False,
                        "composited": True,
                    },
                }
            ],
            group_state={
                "outfit": None,
                "prop": None,
                "pose": None,
                "sceneUsage": None,
                "shortLabel": None,
            },
        ),
    )
    _write_json(
        batch / "plan.json",
        {
            "schemaVersion": 1,
            "batchId": "tiny",
            "packs": [
                {
                    "pack": "p1",
                    "groups": [{"groupIndex": 0, "base": {"sprite": "p1$1"}}],
                }
            ],
        },
    )
    _write_json(
        root / "layouts.json",
        {
            "portraits": {
                "p1": {
                    "sprites": [
                        {
                            "name": "1$1",
                            "bbox": [0, 0, 16, 16],
                            "rawWidth": 16,
                            "rawHeight": 16,
                        }
                    ]
                }
            }
        },
    )
    _write_json(
        root / "hub.json",
        {
            "p1": {
                "groups": [
                    {
                        "facePos": {"x": 1, "y": 2},
                        "faceSize": {"x": 8, "y": 8},
                        "sprites": [{"sprite": "1$1", "alphaTex": None}],
                    }
                ]
            }
        },
    )
    assets = root / "assets"
    _opaque_png(assets / "p1" / "T_1_1.png")
    return {
        "batch": batch,
        "layouts": root / "layouts.json",
        "hub": root / "hub.json",
        "assets": assets,
    }


def test_main_writes_json_and_markdown(tmp_path: Path) -> None:
    paths = _build_batch(tmp_path)
    out_json = tmp_path / "reports" / "tiny_quality_audit.json"
    out_md = tmp_path / "reports" / "tiny_quality_audit.md"
    code = audit.main(
        [
            "--batch-name",
            "batch",
            "--batch-root",
            str(tmp_path),
            "--layouts",
            str(paths["layouts"]),
            "--hub",
            str(paths["hub"]),
            "--assets-root",
            str(paths["assets"]),
            "--out-json",
            str(out_json),
            "--out-md",
            str(out_md),
            "--fixed-time",
            "2026-11-26T00:00:00Z",
        ]
    )
    assert code == 0
    payload = json.loads(out_json.read_text(encoding="utf-8"))
    assert payload["totals"]["packs"] == 1
    assert payload["totals"]["items"] == 1
    assert payload["polarity"]["counts"]["r1"]["total"] == 1
    assert payload["polarity"]["counts"]["r1"]["benign"] == 1
    assert payload["groupState4d"]["completeGroups"] == 0
    markdown = out_md.read_text(encoding="utf-8")
    assert "# batch 质量审计报告" in markdown
    assert "## 4. Alpha / 裁切" in markdown
    assert "## 6. 4D groupState 完整率" in markdown


def test_main_missing_batch_returns_2(tmp_path: Path) -> None:
    code = audit.main(
        [
            "--batch-name",
            "absent",
            "--batch-root",
            str(tmp_path),
            "--out-json",
            str(tmp_path / "out.json"),
            "--out-md",
            str(tmp_path / "out.md"),
        ]
    )
    assert code == 2
