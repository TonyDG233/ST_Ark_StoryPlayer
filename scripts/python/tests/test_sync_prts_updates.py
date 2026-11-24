"""``sync_prts_updates`` 的合成数据测试（不访问网络、不读 ``reference/``）。"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Mapping

import json

import pytest

from sync_prts_updates import (
    ETAG_CACHE_NAME,
    PRTS_BASE,
    SyncConfig,
    SyncError,
    decode_hot_update,
    diff_relevant_bundles,
    main,
    parse_version_entries,
    sync,
)

FIXED_NOW = "2026-11-23T00:00:00Z"
VERSION_URL = f"{PRTS_BASE}/api/v1/version"
CHARACTER_URL = f"{PRTS_BASE}/assets/avg/character.json"
BACKGROUND_URL = f"{PRTS_BASE}/assets/avg/background.json"


def _detail_url(version_id: int) -> str:
    return f"{PRTS_BASE}/api/v1/version/{version_id}"


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def _read_json(path: Path) -> object:
    return json.loads(path.read_text(encoding="utf-8"))


def _json_response(
    payload: object, *, etag: str | None = None
) -> tuple[int, dict[str, str], bytes]:
    headers = {"Content-Type": "application/json"}
    if etag:
        headers["ETag"] = etag
    return 200, headers, json.dumps(payload, ensure_ascii=False).encode("utf-8")


def _versions() -> list[dict[str, object]]:
    return [
        {"id": 1, "clientVersion": "1.0.0", "resVersion": "res-1", "isReady": True},
        {"id": 2, "clientVersion": "1.1.0", "resVersion": "res-2", "isReady": True},
    ]


def _manifest(
    res_version: str,
    bundles: Mapping[str, str | None],
    *,
    manifest_name: str = "manifest.idx",
    manifest_version: str = "V001",
) -> dict[str, object]:
    return {
        "versionId": res_version,
        "manifestName": manifest_name,
        "manifestVersion": manifest_version,
        "bundles": {
            name: {"md5": md5, "totalSize": 100}
            for name, md5 in bundles.items()
        },
    }


def _hot_update(
    res_version: str,
    bundles: Mapping[str, str | None],
    *,
    manifest_name: str = "manifest.idx",
    manifest_version: str = "V001",
) -> str:
    return json.dumps(
        {
            "versionId": res_version,
            "manifestName": manifest_name,
            "manifestVersion": manifest_version,
            "abInfos": [
                {
                    "name": name,
                    "hash": res_version,
                    "md5": md5 or "",
                    "totalSize": 100,
                }
                for name, md5 in bundles.items()
            ],
            "packInfos": [],
        },
        ensure_ascii=False,
    )


def _detail_response(
    entry: Mapping[str, object],
    bundles: Mapping[str, str | None],
    *,
    manifest_name: str = "manifest.idx",
    manifest_version: str = "V001",
) -> tuple[int, dict[str, str], bytes]:
    res_version = str(entry["resVersion"])
    payload = {
        "id": entry["id"],
        "clientVersion": entry["clientVersion"],
        "resVersion": res_version,
        "isReady": True,
        "hotUpdateList": _hot_update(
            res_version,
            bundles,
            manifest_name=manifest_name,
            manifest_version=manifest_version,
        ),
    }
    return _json_response(payload)


class FakeFetch:
    def __init__(self, routes: Mapping[str, object]) -> None:
        self.routes = dict(routes)
        self.calls: list[tuple[str, dict[str, str]]] = []

    def __call__(
        self, url: str, headers: Mapping[str, str]
    ) -> tuple[int, Mapping[str, str], bytes]:
        self.calls.append((url, dict(headers)))
        route = self.routes.get(url)
        if route is None:
            raise AssertionError(f"unexpected fetch: {url}")
        if callable(route):
            return route(url, headers)
        return route  # type: ignore[return-value]


def _config(tmp_path: Path, **overrides: object) -> SyncConfig:
    cache = tmp_path / "cache"
    cache.mkdir(parents=True, exist_ok=True)
    values: dict[str, object] = {
        "state_path": tmp_path / "state.json",
        "queue_path": tmp_path / "queue.json",
        "cache_dir": cache,
        "now": FIXED_NOW,
    }
    values.update(overrides)
    return SyncConfig(**values)  # type: ignore[arg-type]


def _seed_cache(
    config: SyncConfig,
    entries: list[dict[str, object]],
    manifests: Mapping[str, dict[str, object]],
) -> None:
    _write_json(config.cache_dir / "version.json", entries)
    for res_version, manifest in manifests.items():
        _write_json(config.cache_dir / f"manifest_{res_version}.json", manifest)


def _seed_state(config: SyncConfig, res_version: str, *, version_id: int = 1) -> None:
    _write_json(
        config.state_path,
        {
            "schemaVersion": 1,
            "indexBuiltAt": "2026-11-20T00:00:00Z",
            "prts": {
                "latestId": version_id,
                "clientVersion": "1.0.0",
                "resVersion": res_version,
            },
            "local": {
                "baselineResVersion": res_version,
                "assetsDigest": "sha256:old",
            },
            "counts": {
                "characters": 0,
                "backgrounds": 0,
                "audio": 0,
                "images": 0,
            },
        },
    )


def _delta_fixture(tmp_path: Path) -> tuple[SyncConfig, list[dict[str, object]], dict[str, dict[str, object]]]:
    config = _config(tmp_path)
    entries = _versions()
    baseline = _manifest(
        "res-1",
        {
            "avg/characters/a.ab": "A",
            "avg/characters/b.ab": "B",
            "avg/backgrounds/x.ab": "X",
            "audio/foo.ab": "F",
            "other/noise.ab": "N",
        },
    )
    latest = _manifest(
        "res-2",
        {
            "avg/characters/a.ab": "A",
            "avg/characters/b.ab": "B2",
            "avg/characters/c.ab": "C",
            "avg/backgrounds/x.ab": "X",
            "avg/backgrounds/y.ab": "Y",
            "avg/images/i1.ab": "I",
            "audio/foo.ab": "F",
            "audio/bar.ab": "G",
            "other/noise.ab": "N2",
        },
    )
    _seed_cache(config, entries, {"res-1": baseline, "res-2": latest})
    _seed_state(config, "res-1")
    return config, entries, {"res-1": baseline, "res-2": latest}


def test_parse_version_entries_selects_latest() -> None:
    entries = parse_version_entries(_versions())
    assert [entry["id"] for entry in entries] == [1, 2]
    assert entries[-1]["clientVersion"] == "1.1.0"
    assert entries[-1]["resVersion"] == "res-2"

    with pytest.raises(SyncError):
        parse_version_entries([])
    with pytest.raises(SyncError):
        parse_version_entries([{"id": 1, "resVersion": "res-1"}])


def test_decode_hot_update_uses_md5_and_ignores_global_hash() -> None:
    hot = json.dumps(
        {
            "versionId": "res-2",
            "manifestName": "m.idx",
            "manifestVersion": "V9",
            "abInfos": [
                {
                    "name": "avg/characters/a.ab",
                    "hash": "res-2",
                    "md5": "aaa",
                    "totalSize": 10,
                },
                {
                    "name": "audio/b.ab",
                    "hash": "res-2",
                    "md5": "",
                    "totalSize": 20,
                },
                {"name": "", "md5": "ignored"},
            ],
        }
    )
    manifest = decode_hot_update(hot)
    assert manifest["manifestName"] == "m.idx"
    assert manifest["manifestVersion"] == "V9"
    bundles = manifest["bundles"]
    assert isinstance(bundles, dict)
    assert set(bundles) == {"avg/characters/a.ab", "audio/b.ab"}
    assert bundles["avg/characters/a.ab"] == {"md5": "aaa", "totalSize": 10}
    assert bundles["audio/b.ab"] == {"md5": None, "totalSize": 20}

    with pytest.raises(SyncError):
        decode_hot_update("not-json")
    with pytest.raises(SyncError):
        decode_hot_update({"versionId": "res-2"})


def test_diff_only_reports_added_and_changed_relevant_bundles() -> None:
    baseline = _manifest(
        "res-1",
        {
            "avg/characters/a.ab": "A",
            "avg/characters/b.ab": "B",
            "audio/foo.ab": "F",
            "other/noise.ab": "N",
        },
    )
    latest = _manifest(
        "res-2",
        {
            "avg/characters/a.ab": "A",
            "avg/characters/b.ab": "B2",
            "avg/characters/c.ab": "C",
            "audio/foo.ab": "F",
            "avg/images/i.ab": "I",
            "other/noise.ab": "N2",
        },
    )
    entries, counts = diff_relevant_bundles(baseline, latest)
    assert [entry["bundle"] for entry in entries] == [
        "avg/characters/b.ab",
        "avg/characters/c.ab",
        "avg/images/i.ab",
    ]
    assert [entry["change"] for entry in entries] == ["changed", "added", "added"]
    assert entries[0]["previousMd5"] == "B"
    assert counts["characters"] == {"added": 1, "changed": 1}
    assert counts["backgrounds"] == {"added": 0, "changed": 0}
    assert counts["images"] == {"added": 1, "changed": 0}
    assert counts["audio"] == {"added": 0, "changed": 0}


def test_initial_offline_sync_writes_queue_and_state_without_network(
    tmp_path: Path,
) -> None:
    config = _config(tmp_path, offline=True)
    entries = _versions()
    latest = _manifest(
        "res-2",
        {
            "avg/characters/a.ab": "A",
            "audio/foo.ab": "F",
            "other/noise.ab": "N",
        },
    )
    _seed_cache(config, entries, {"res-2": latest})

    def forbidden(url: str, headers: Mapping[str, str]):
        raise AssertionError(f"offline must not fetch: {url}")

    outcome = sync(config, fetch=forbidden)
    assert outcome.status == "synced"
    assert outcome.exit_code == 0
    assert outcome.report["initial"] is True

    queue = _read_json(config.queue_path)
    assert isinstance(queue, dict)
    queued = queue["queue"]
    assert isinstance(queued, list)
    assert [entry["bundle"] for entry in queued] == [
        "avg/characters/a.ab",
        "audio/foo.ab",
    ]
    assert all(entry["change"] == "added" for entry in queued)
    assert queue["initial"] is True
    assert queue["counts"]["added"] == 2
    assert queue["indexes"]["character"]["status"] == "offline-skipped"

    state = _read_json(config.state_path)
    assert isinstance(state, dict)
    assert state["indexBuiltAt"] == FIXED_NOW
    assert state["prts"] == {
        "latestId": 2,
        "clientVersion": "1.1.0",
        "resVersion": "res-2",
    }
    assert state["local"]["baselineResVersion"] == "res-2"
    assert str(state["local"]["assetsDigest"]).startswith("sha256:")
    assert state["counts"] == {
        "characters": 1,
        "backgrounds": 0,
        "audio": 1,
        "images": 0,
    }
    assert not (config.cache_dir / ETAG_CACHE_NAME).exists()


def test_same_version_zero_download_is_read_only(tmp_path: Path) -> None:
    config = _config(tmp_path)
    entries = _versions()
    latest = _manifest("res-2", {"avg/characters/a.ab": "A"})
    _seed_cache(config, entries, {"res-2": latest})
    _seed_state(config, "res-2", version_id=2)
    config.queue_path.write_bytes(b"sentinel-queue")
    state_before = config.state_path.read_bytes()

    fetch = FakeFetch({VERSION_URL: _json_response(entries)})
    outcome = sync(config, fetch=fetch)
    assert outcome.status == "zero-download"
    assert outcome.exit_code == 0
    assert [url for url, _ in fetch.calls] == [VERSION_URL]
    assert config.queue_path.read_bytes() == b"sentinel-queue"
    assert config.state_path.read_bytes() == state_before


def test_delta_queue_and_idempotent_second_run(tmp_path: Path) -> None:
    config, _, _ = _delta_fixture(tmp_path)

    def forbidden(url: str, headers: Mapping[str, str]):
        raise AssertionError(f"offline must not fetch: {url}")

    first = sync(replace(config, offline=True), fetch=forbidden)
    assert first.status == "synced"
    queue = _read_json(config.queue_path)
    assert isinstance(queue, dict)
    assert [entry["bundle"] for entry in queue["queue"]] == [
        "avg/characters/b.ab",
        "avg/characters/c.ab",
        "avg/backgrounds/y.ab",
        "avg/images/i1.ab",
        "audio/bar.ab",
    ]
    assert queue["counts"] == {
        "added": 4,
        "changed": 1,
        "byCategory": {
            "characters": {"added": 1, "changed": 1},
            "backgrounds": {"added": 1, "changed": 0},
            "images": {"added": 1, "changed": 0},
            "audio": {"added": 1, "changed": 0},
        },
    }
    state = _read_json(config.state_path)
    assert state["local"]["baselineResVersion"] == "res-2"
    queue_bytes = config.queue_path.read_bytes()

    second = sync(replace(config, offline=True), fetch=forbidden)
    assert second.status == "zero-download"
    assert config.queue_path.read_bytes() == queue_bytes


def test_etag_304_skips_index_body_and_keeps_cache(tmp_path: Path) -> None:
    config, entries, _ = _delta_fixture(tmp_path)
    etags = {
        CHARACTER_URL: {"etag": '"char-old"', "sha256": "sha256:char-old"},
        BACKGROUND_URL: {"etag": '"bg-old"', "sha256": "sha256:bg-old"},
    }
    _write_json(config.cache_dir / ETAG_CACHE_NAME, etags)
    etag_before = (config.cache_dir / ETAG_CACHE_NAME).read_bytes()
    fetch = FakeFetch(
        {
            VERSION_URL: _json_response(entries),
            CHARACTER_URL: (304, {"ETag": '"char-old"'}, b""),
            BACKGROUND_URL: (304, {"ETag": '"bg-old"'}, b""),
        }
    )
    outcome = sync(config, fetch=fetch)
    assert outcome.status == "synced"
    calls = {url: headers for url, headers in fetch.calls}
    assert calls[CHARACTER_URL]["If-None-Match"] == '"char-old"'
    assert calls[BACKGROUND_URL]["If-None-Match"] == '"bg-old"'
    queue = _read_json(config.queue_path)
    assert queue["indexes"]["character"]["status"] == "not-modified"
    assert queue["indexes"]["background"]["status"] == "not-modified"
    assert (config.cache_dir / ETAG_CACHE_NAME).read_bytes() == etag_before


def test_etag_200_updates_cache_and_reports_content_change(tmp_path: Path) -> None:
    config, entries, _ = _delta_fixture(tmp_path)
    _write_json(
        config.cache_dir / ETAG_CACHE_NAME,
        {
            CHARACTER_URL: {"etag": '"char-old"', "sha256": "sha256:char-old"},
            BACKGROUND_URL: {"etag": '"bg-old"', "sha256": "sha256:bg-old"},
        },
    )
    fetch = FakeFetch(
        {
            VERSION_URL: _json_response(entries),
            CHARACTER_URL: _json_response({"v": 2}, etag='"char-new"'),
            BACKGROUND_URL: _json_response({"v": 2}, etag='"bg-new"'),
        }
    )
    outcome = sync(config, fetch=fetch)
    assert outcome.status == "synced"
    queue = _read_json(config.queue_path)
    assert queue["indexes"]["character"]["status"] == "updated"
    assert queue["indexes"]["background"]["status"] == "updated"
    cache = _read_json(config.cache_dir / ETAG_CACHE_NAME)
    assert cache[CHARACTER_URL]["etag"] == '"char-new"'
    assert cache[BACKGROUND_URL]["etag"] == '"bg-new"'


def test_failure_retains_state_and_writes_last_error(tmp_path: Path) -> None:
    config, entries, manifests = _delta_fixture(tmp_path)
    state_before = _read_json(config.state_path)
    config.queue_path.write_bytes(b"sentinel-queue")
    fetch = FakeFetch({VERSION_URL: (500, {}, b"")})
    outcome = sync(config, fetch=fetch)
    assert outcome.status == "failed"
    assert outcome.exit_code == 1
    assert config.queue_path.read_bytes() == b"sentinel-queue"

    state_after = _read_json(config.state_path)
    assert isinstance(state_after, dict)
    assert state_after["lastError"]
    for key in ("schemaVersion", "indexBuiltAt", "prts", "local", "counts"):
        assert state_after[key] == state_before[key]

    recovered = sync(
        _config(tmp_path, offline=True),
        fetch=lambda url, headers: (_ for _ in ()).throw(
            AssertionError(f"offline must not fetch: {url}")
        ),
    )
    assert recovered.status == "synced"
    state_recovered = _read_json(config.state_path)
    assert "lastError" not in state_recovered
    assert state_recovered["local"]["baselineResVersion"] == "res-2"


def test_dry_run_writes_nothing(tmp_path: Path) -> None:
    config, entries, _ = _delta_fixture(tmp_path)
    fetch = FakeFetch(
        {
            VERSION_URL: _json_response(entries),
            CHARACTER_URL: _json_response({"v": 1}, etag='"char"'),
            BACKGROUND_URL: _json_response({"v": 1}, etag='"bg"'),
        }
    )

    def snapshot() -> dict[str, bytes]:
        return {
            path.relative_to(tmp_path).as_posix(): path.read_bytes()
            for path in sorted(tmp_path.rglob("*"))
            if path.is_file()
        }

    before = snapshot()
    outcome = sync(replace(config, dry_run=True), fetch=fetch)
    assert outcome.status == "dry-run"
    assert outcome.report["queueEntries"] == 5
    assert snapshot() == before
    assert not config.queue_path.exists()
    assert not (config.cache_dir / ETAG_CACHE_NAME).exists()


def test_offline_without_cache_fails_without_writing(tmp_path: Path) -> None:
    config = _config(tmp_path, offline=True)

    def forbidden(url: str, headers: Mapping[str, str]):
        raise AssertionError(f"offline must not fetch: {url}")

    outcome = sync(config, fetch=forbidden)
    assert outcome.status == "failed"
    assert outcome.exit_code == 1
    assert not config.state_path.exists()
    assert not config.queue_path.exists()


def test_merge_runner_receives_affected_categories(tmp_path: Path) -> None:
    config, entries, _ = _delta_fixture(tmp_path)
    _write_json(
        config.cache_dir / ETAG_CACHE_NAME,
        {
            CHARACTER_URL: {"etag": '"char"', "sha256": "sha256:char"},
            BACKGROUND_URL: {"etag": '"bg"', "sha256": "sha256:bg"},
        },
    )
    calls: list[list[str]] = []

    def runner(categories: list[str]) -> None:
        calls.append(categories)

    fetch = FakeFetch(
        {
            VERSION_URL: _json_response(entries),
            CHARACTER_URL: (304, {}, b""),
            BACKGROUND_URL: (304, {}, b""),
        }
    )
    outcome = sync(replace(config, merge=True), fetch=fetch, merge_runner=runner)
    assert outcome.status == "synced"
    assert calls == [["characters", "backgrounds", "images", "audio"]]
    state = _read_json(config.state_path)
    assert state["local"]["baselineResVersion"] == "res-2"


def test_merge_failure_retains_baseline_and_keeps_queue(tmp_path: Path) -> None:
    config, entries, _ = _delta_fixture(tmp_path)
    fetch = FakeFetch(
        {
            VERSION_URL: _json_response(entries),
            CHARACTER_URL: _json_response({"v": 1}, etag='"char"'),
            BACKGROUND_URL: _json_response({"v": 1}, etag='"bg"'),
        }
    )

    def failing_runner(categories: list[str]) -> None:
        raise OSError("builder crashed")

    outcome = sync(
        replace(config, merge=True), fetch=fetch, merge_runner=failing_runner
    )
    assert outcome.status == "failed"
    assert config.queue_path.is_file()
    state = _read_json(config.state_path)
    assert state["local"]["baselineResVersion"] == "res-1"
    assert "builder crashed" in str(state["lastError"])


def test_refresh_refetches_cached_manifest(tmp_path: Path) -> None:
    config = _config(tmp_path)
    entries = _versions()
    baseline = _manifest("res-1", {"avg/characters/a.ab": "A"})
    stale_latest = _manifest("res-2", {"avg/characters/a.ab": "A"})
    _seed_cache(config, entries, {"res-1": baseline, "res-2": stale_latest})
    _seed_state(config, "res-1")
    fetch = FakeFetch(
        {
            VERSION_URL: _json_response(entries),
            _detail_url(1): _detail_response(
                entries[0], {"avg/characters/a.ab": "A"}
            ),
            _detail_url(2): _detail_response(
                entries[1],
                {"avg/characters/a.ab": "A", "avg/characters/b.ab": "B"},
                manifest_name="new.idx",
                manifest_version="V002",
            ),
            CHARACTER_URL: _json_response({"v": 1}, etag='"char"'),
            BACKGROUND_URL: _json_response({"v": 1}, etag='"bg"'),
        }
    )
    outcome = sync(replace(config, refresh=True), fetch=fetch)
    assert outcome.status == "synced"
    assert any(url == _detail_url(2) for url, _ in fetch.calls)
    queue = _read_json(config.queue_path)
    assert [entry["bundle"] for entry in queue["queue"]] == ["avg/characters/b.ab"]
    assert queue["to"]["manifestName"] == "new.idx"
    assert queue["to"]["manifestVersion"] == "V002"


def test_main_offline_writes_from_cache(tmp_path: Path) -> None:
    config = _config(tmp_path)
    entries = _versions()
    latest = _manifest("res-2", {"avg/characters/a.ab": "A"})
    _seed_cache(config, entries, {"res-2": latest})

    code = main(
        [
            "--offline",
            "--cache-dir",
            str(config.cache_dir),
            "--state-file",
            str(config.state_path),
            "--queue-out",
            str(config.queue_path),
            "--now",
            FIXED_NOW,
        ]
    )
    assert code == 0
    assert config.queue_path.is_file()
    state = _read_json(config.state_path)
    assert state["indexBuiltAt"] == FIXED_NOW
    assert state["local"]["baselineResVersion"] == "res-2"


def test_offline_and_refresh_conflict(tmp_path: Path) -> None:
    with pytest.raises(SystemExit) as excinfo:
        main(
            [
                "--offline",
                "--refresh",
                "--cache-dir",
                str(tmp_path / "cache"),
                "--state-file",
                str(tmp_path / "state.json"),
                "--queue-out",
                str(tmp_path / "queue.json"),
            ]
        )
    assert excinfo.value.code == 2
