"""BGM 全曲声学包络扫描、特征驱动智能切片与单曲复听单元测试（stdlib unittest）。"""

from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import sys
import tempfile
import unittest
import wave

_PYTHON_ROOT = Path(__file__).resolve().parents[1]
if str(_PYTHON_ROOT) not in sys.path:
    sys.path.insert(0, str(_PYTHON_ROOT))

from tagging.build_bgm_audio_probe import (  # noqa: E402
    analyze_bgm_wav,
    analyze_full_track_envelope,
    build_smart_clip_from_full_wav,
    compute_clip_window,
    detect_semantic_contradictions,
    run_bgm_audio_probe,
    run_inspect_clip,
    run_smart_wash_batch,
    split_keys_into_batches,
)


def _write_wav(path: Path, samples: list[int], sr: int = 16000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(struct.pack(f"<{len(samples)}h", *samples))


class BgmAudioProbeTests(unittest.TestCase):
    def test_clip_window_and_batch_split(self) -> None:
        self.assertEqual(compute_clip_window(60.0), (12.0, 20.0))
        self.assertEqual(compute_clip_window(35.0), (0.0, 20.0))
        batches = split_keys_into_batches([f"k{i:03d}" for i in range(295)], 5)
        self.assertEqual([len(b) for b in batches], [59, 59, 59, 59, 59])
        self.assertEqual(sum(len(b) for b in batches), 295)

    def test_acoustics_distinguishes_quiet_pad_vs_loud_percussive(self) -> None:
        sr = 16000
        dur = 4
        n = sr * dur
        with tempfile.TemporaryDirectory() as tmp:
            quiet_wav = Path(tmp) / "quiet_pad.wav"
            quiet_samples = [int(1200 * math.sin(2 * math.pi * 180.0 * i / sr)) for i in range(n)]
            _write_wav(quiet_wav, quiet_samples, sr=sr)

            loud_wav = Path(tmp) / "loud_drums.wav"
            loud_samples: list[int] = []
            for i in range(n):
                t_in_beat = (i % int(sr * 0.4)) / float(sr)
                env = math.exp(-18.0 * t_in_beat)
                v = int(26000 * env * math.sin(2 * math.pi * 1400.0 * i / sr) + 4000 * math.sin(2 * math.pi * 600.0 * i / sr))
                loud_samples.append(max(-32768, min(32767, v)))
            _write_wav(loud_wav, loud_samples, sr=sr)

            ac_q = analyze_bgm_wav(quiet_wav)
            ac_l = analyze_bgm_wav(loud_wav)
            self.assertLess(ac_q["rmsDbfs"], -25.0)
            self.assertGreater(ac_l["rmsDbfs"], ac_q["rmsDbfs"] + 8.0)
            self.assertGreater(ac_l["onsetDensity"], ac_q["onsetDensity"] + 1.0)
            self.assertGreater(ac_l["zcrHz"], ac_q["zcrHz"] * 2.0)

    def test_full_envelope_distinguishes_steady_vs_dual_contrast_clip(self) -> None:
        sr = 16000
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # 1) 40 秒大动态曲：前 20s 轻柔铺垫（amp=1500），后 20s 强烈爆发（amp=22000）
            dyn_samples: list[int] = []
            for sec in range(40):
                amp = 1500 if sec < 20 else 22000
                freq = 220.0 if sec < 20 else 660.0
                for j in range(sr):
                    dyn_samples.append(int(amp * math.sin(2 * math.pi * freq * j / sr)))
            dyn_wav = root / "dyn_full.wav"
            _write_wav(dyn_wav, dyn_samples, sr=sr)

            env_dyn = analyze_full_track_envelope(dyn_wav)
            self.assertEqual(len(env_dyn["energyArc"]), 10)
            self.assertGreaterEqual(env_dyn["dynamicContrastDb"], 15.0)
            self.assertGreaterEqual(env_dyn["peakWindow12s"]["startSec"], 18)
            self.assertIsNotNone(env_dyn["calmWindow8s"])
            assert env_dyn["calmWindow8s"] is not None
            # 严格不重叠校验
            self.assertTrue(
                env_dyn["calmWindow8s"]["endSec"] <= env_dyn["peakWindow12s"]["startSec"]
                or env_dyn["calmWindow8s"]["startSec"] >= env_dyn["peakWindow12s"]["endSec"]
            )

            out_dyn = root / "dyn_smart.wav"
            clip_dyn = build_smart_clip_from_full_wav(dyn_wav, out_dyn, env_dyn)
            self.assertEqual(clip_dyn["clipMode"], "contrast_dual_20.5s")
            self.assertAlmostEqual(clip_dyn["clipDurationSec"], 20.5, delta=0.1)
            self.assertIn("8.5-20.5s=高潮", clip_dyn["clipLayout"])

            # 2) 36 秒稳态曲：全程稳定 amp=8000
            steady_samples = [int(8000 * math.sin(2 * math.pi * 330.0 * i / sr)) for i in range(sr * 36)]
            steady_wav = root / "steady_full.wav"
            _write_wav(steady_wav, steady_samples, sr=sr)

            env_st = analyze_full_track_envelope(steady_wav)
            self.assertLess(env_st["dynamicContrastDb"], 1.0)
            out_st = root / "steady_smart.wav"
            clip_st = build_smart_clip_from_full_wav(steady_wav, out_st, env_st)
            self.assertEqual(clip_st["clipMode"], "steady_peak_20s")
            self.assertAlmostEqual(clip_st["clipDurationSec"], 20.0, delta=0.1)

    def test_smart_batch_and_inspect_mode_and_isolation_guard(self) -> None:
        sr = 16000
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wav_p = root / "assets" / "t1.wav"
            _write_wav(wav_p, [int(6000 * math.sin(2 * math.pi * 440.0 * i / sr)) for i in range(sr * 10)], sr=sr)
            cat_p = root / "bgm_catalog.json"
            cat_p.write_text(
                json.dumps({"bgm": {"t1": {"path": "t1.wav", "durationMs": 10000, "frequency": 10}}}),
                encoding="utf-8",
            )
            sem_p = root / "bgm_semantics.json"
            sem_p.write_text(
                json.dumps({"t1": {"intensity": "calm", "moods": ["日常"], "summary": "轻快钢琴旋律"}}),
                encoding="utf-8",
            )

            # 隔离红线
            with self.assertRaises(ValueError):
                run_smart_wash_batch(
                    batch_index=1,
                    num_batches=1,
                    catalog_path=cat_p,
                    semantics_path=sem_p,
                    assets_root=root / "assets",
                    tmp_root=root / "tmp",
                    wash_root=root / "data" / "leak",
                    repo_root=root,
                    ffmpeg_bin="",
                )

            rep = run_smart_wash_batch(
                batch_index=1,
                num_batches=1,
                catalog_path=cat_p,
                semantics_path=sem_p,
                assets_root=root / "assets",
                tmp_root=root / "tmp",
                wash_root=root / "wash",
                repo_root=root,
                ffmpeg_bin="",
            )
            self.assertEqual(rep["summary"]["succeeded"], 1)
            self.assertEqual(rep["summary"]["steadyCount"], 1)
            self.assertTrue((root / "wash" / "batch_01_features.json").is_file())
            self.assertTrue((root / "tmp" / "smart_clips" / "batch_01" / "t1.wav").is_file())
            # 全长临时 WAV 必须已清理
            self.assertFalse((root / "tmp" / "full_wav" / "batch_01").exists())

            insp = run_inspect_clip(
                key="t1",
                start_sec=2.0,
                duration_sec=4.0,
                catalog_path=cat_p,
                assets_root=root / "assets",
                tmp_root=root / "tmp",
                repo_root=root,
                ffmpeg_bin="",
            )
            self.assertTrue(Path(insp["outWav"]).is_file())
            self.assertEqual(insp["acoustics"]["durationMs"], 4000)

            # 兼容旧探针接口测试
            old_rep = run_bgm_audio_probe(
                catalog_path=cat_p,
                semantics_path=sem_p,
                assets_root=root / "assets",
                tmp_root=root / "tmp",
                out_json=root / "out" / "bgm_acoustics.json",
                repo_root=root,
                ffmpeg_bin="",
            )
            self.assertEqual(old_rep["summary"]["succeeded"], 1)

    def test_contradiction_detector(self) -> None:
        tracks = {
            "fake_intense": {
                "frequency": 100,
                "acoustics": {
                    "durationMs": 20000,
                    "rmsDbfs": -24.5,
                    "peakDbfs": -10.0,
                    "dynamicRangeDb": 4.2,
                    "onsetDensity": 0.15,
                    "zcrHz": 320.0,
                },
            },
            "fake_calm": {
                "frequency": 80,
                "acoustics": {
                    "durationMs": 20000,
                    "rmsDbfs": -9.8,
                    "peakDbfs": -0.5,
                    "dynamicRangeDb": 9.5,
                    "onsetDensity": 2.4,
                    "zcrHz": 1850.0,
                },
            },
            "normal_mid": {
                "frequency": 50,
                "acoustics": {
                    "durationMs": 20000,
                    "rmsDbfs": -16.0,
                    "peakDbfs": -3.0,
                    "dynamicRangeDb": 6.0,
                    "onsetDensity": 0.9,
                    "zcrHz": 900.0,
                },
            },
        }
        semantics = {
            "fake_intense": {"intensity": "intense", "moods": ["紧张"], "summary": "急促战鼓电子轰鸣"},
            "fake_calm": {"intensity": "calm", "moods": ["温暖"], "summary": "轻柔独奏钢琴小品"},
            "normal_mid": {"intensity": "mid", "moods": ["悬疑"], "summary": "低沉氛围铺底"},
        }
        res = detect_semantic_contradictions(tracks, semantics)
        self.assertEqual([r["key"] for r in res["falseIntenseCandidates"]], ["fake_intense"])
        self.assertEqual([r["key"] for r in res["falseCalmCandidates"]], ["fake_calm"])
        self.assertEqual(res["instrumentClaimCount"], 2)


if __name__ == "__main__":
    unittest.main()
