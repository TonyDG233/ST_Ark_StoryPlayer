"""pytest 共享夹具：全部数据由代码生成在 ``tmp_path``，绝不读取 ``reference/``。"""

from __future__ import annotations

from pathlib import Path

import json
import pytest

from arkpipe.index_build import build_index
from arkpipe.paths import iso_timestamp
from arkpipe.story_scan import build_stats

FIXED_TIME = "2026-11-23T00:00:00Z"
FIXED_TIME_2 = "2026-11-23T01:02:03Z"


class Env:
    """一个隔离的小型管线环境。"""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.stories = root / "stories"
        self.mappings_dir = root / "mappings"
        self.stories.mkdir(parents=True, exist_ok=True)
        self.mappings_dir.mkdir(parents=True, exist_ok=True)
        self._hubs = root / "char_sprite_hubs.json"
        self._containers_path = self.mappings_dir / "audio_container_index.json"
        self._variables_path = self.mappings_dir / "story_variables.json"

    def story(self, rel: str, text: str) -> Path:
        path = self.stories / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path

    def hubs(self, packs: dict[str, list[str]]) -> Path:
        payload: dict[str, object] = {}
        for pack, sprites in packs.items():
            payload[pack] = {
                "kind": "AVGCharacterSpriteHubGroup",
                "groups": [
                    {
                        "facePos": {"x": 1.0, "y": 2.0},
                        "faceSize": {"x": 10.0, "y": 20.0},
                        "sprites": [
                            {"sprite": sprite, "alias": ""} for sprite in sprites
                        ],
                    }
                ],
            }
        self._hubs.write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )
        return self._hubs

    def mappings(
        self,
        variables: dict[str, str] | None = None,
        containers: dict[str, dict[str, object]] | None = None,
    ) -> Path:
        self._variables_path.write_text(
            json.dumps(variables or {}, ensure_ascii=False), encoding="utf-8"
        )
        self._containers_path.write_text(
            json.dumps(containers or {}, ensure_ascii=False), encoding="utf-8"
        )
        return self.mappings_dir

    def stats(self, generated_at: str = FIXED_TIME, **kwargs: object) -> dict:
        hubs = self._hubs if self._hubs.is_file() else None
        return build_stats(
            stories_root=self.stories,
            sprite_index=self._sprite_index(hubs),
            variables=self._variables(),
            container_keys=self._containers(),
            generated_at=generated_at,
            **kwargs,
        )

    @staticmethod
    def _sprite_index(hubs: Path | None) -> dict[str, set[str]]:
        from arkpipe.story_scan import load_sprite_index

        return load_sprite_index(hubs)

    def _variables(self) -> dict[str, str]:
        from arkpipe.story_scan import load_story_variables

        return load_story_variables(self._variables_path)

    def _containers(self) -> set[str]:
        from arkpipe.story_scan import load_audio_container_keys

        return load_audio_container_keys(self._containers_path)

    def index(
        self,
        *,
        stats: dict | None = None,
        results_dir: Path | None = None,
        overrides_dir: Path | None = None,
        batches_dir: Path | None = None,
        built_at: str = FIXED_TIME,
    ) -> dict[str, bytes]:
        resolved_batches = batches_dir
        if resolved_batches is None:
            candidate = self.root / "batches"
            resolved_batches = candidate if candidate.is_dir() else None
        return build_index(
            stats=stats if stats is not None else self.stats(),
            sprite_hubs_path=self._hubs if self._hubs.is_file() else None,
            variables_path=self._variables_path,
            container_index_path=self._containers_path,
            bg_manifest_path=None,
            results_dir=results_dir,
            overrides_dir=overrides_dir,
            batches_dir=resolved_batches,
            index_built_at=iso_timestamp(built_at),
        )

    def write_layer(self, directory: str, kind: str, items: list[dict]) -> Path:
        path = self.root / directory
        path.mkdir(parents=True, exist_ok=True)
        payload = {"schemaVersion": 1, kind: items}
        (path / f"{kind}.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )
        return path

    def write_batch(self, pack_id: str, sprites: list[str]) -> Path:
        """写 ``batches/<pack>/batch_manifest.json``（index 从 1 起）。"""
        base = self.root / "batches"
        pack_dir = base / pack_id
        pack_dir.mkdir(parents=True, exist_ok=True)
        payload = {
            "schemaVersion": 1,
            "packId": pack_id,
            "cells": [
                {"index": index + 1, "sprite": sprite}
                for index, sprite in enumerate(sprites)
            ],
        }
        (pack_dir / "batch_manifest.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )
        return base

    def write_tags(
        self,
        directory: str,
        pack_id: str,
        cells: list[dict],
        *,
        shell: bool = False,
    ) -> Path:
        """写批标结果；``shell=True`` 时用 ``{overrides:[{packId, cells}]}`` 外壳。"""
        path = self.root / directory
        path.mkdir(parents=True, exist_ok=True)
        if shell:
            payload: dict = {
                "schemaVersion": 1,
                "overrides": [{"packId": pack_id, "cells": cells}],
            }
        else:
            payload = {"schemaVersion": 1, "packId": pack_id, "cells": cells}
        (path / f"{pack_id}.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )
        return path


@pytest.fixture
def env(tmp_path: Path) -> Env:
    return Env(tmp_path)
