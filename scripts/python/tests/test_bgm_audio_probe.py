"""BGM 20s 切片、物理声学指纹提取与语义矛盾筛查单元测试（stdlib unittest）。"""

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
    compute_clip_window,
    detect_semantic_contradictions,
    run_bgm_audio_probe,
)


def _write_wav(path: Path, samples: list[int], sr: int = 16000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(struct.pack(f"<{len(samples)}h", *samples))


class BgmAudioProbeTests(unittest.TestCase):
    def test_clip_window_rule(self) -> None:
        self.assertEqual(compute_clip_window(60.0), (12.0, 20.0))
        self.assertEqual(compute_clip_window(35.1), (12.0, 20.0))
        self.assertEqual(compute_clip_window(35.0), (0.0, 20.0))
        self.assertEqual(compute_clip_window(14.5), (0.0, 14.5))

    def test_acoustics_distinguishes_quiet_pad_vs_loud_percussive(self) -> None:
        sr = 16000
        dur = 4
        n = sr * dur
        with tempfile.TemporaryDirectory() as tmp:
            # 1) 轻柔平稳低频弦乐垫音（低响度、低动态起伏、极少突增、低过零率）
            quiet_wav = Path(tmp) / "quiet_pad.wav"
            quiet_samples = [int(1200 * math.sin(2 * math.pi * 180.0 * i / sr)) for i in range(n)]
            _write_wav(quiet_wav, quiet_samples, sr=sr)

            # 2) 强响度高频打击鼓点（每 0.4s 一次强瞬态打击，高响度、高动态起伏、高 onsetDensity、高 ZCR）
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
            self.assertGreater(ac_l["dynamicRangeDb"], ac_q["dynamicRangeDb"] + 3.0)

    def test_contradiction_detector_and_isolation_guard(self) -> None:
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

        # 端到端纯 Python WAV 切片 + data/ 写入隔离红线
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            wav_p = root / "assets" / "t1.wav"
            _write_wav(wav_p, [int(5000 * math.sin(2 * math.pi * 440.0 * i / 16000)) for i in range(16000 * 3)], sr=16000)
            cat_p = root / "bgm_catalog.json"
            cat_p.write_text(
                json.dumps({"bgm": {"t1": {"path": "t1.wav", "durationMs": 3000, "frequency": 10}}}),
                encoding="utf-8",
            )
            sem_p = root / "bgm_semantics.json"
            sem_p.write_text(
                json.dumps({"t1": {"intensity": "calm", "moods": ["日常"], "summary": "轻快钢琴旋律"}}),
                encoding="utf-8",
            )

            with self.assertRaises(ValueError):
                run_bgm_audio_probe(
                    catalog_path=cat_p,
                    semantics_path=sem_p,
                    assets_root=root / "assets",
                    tmp_root=root / "tmp",
                    out_json=root / "data" / "leak.json",
                    repo_root=root,
                    ffmpeg_bin="",
                )

            report = run_bgm_audio_probe(
                catalog_path=cat_p,
                semantics_path=sem_p,
                assets_root=root / "assets",
                tmp_root=root / "tmp",
                out_json=root / "out" / "bgm_acoustics.json",
                repo_root=root,
                ffmpeg_bin="",
            )
            self.assertEqual(report["summary"]["succeeded"], 1)
            self.assertTrue((root / "tmp" / "clips_20s" / "t1.wav").is_file())


if __name__ == "__main__":
    unittest.main()
