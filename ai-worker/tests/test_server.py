"""Deterministic end-to-end HTTP tests for ai-worker/server.py on synthetic WAV."""

from __future__ import annotations

import io
import json
import math
import struct
import sys
import threading
import time
import typing
import unittest
import urllib.request
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server as server_mod
from server import TranscriptionJobManager, create_stdlib_server


def synthesize_chord_progression_wav(
    bpm: float = 100.0,
    sample_rate: int = 16000,
) -> bytes:
    """Synthesize a clean 4-bar 100 BPM C -> G -> Am -> F WAV (4 beats per chord)."""
    sec_per_beat = 60.0 / bpm
    progression = [
        [60, 64, 67, 72],  # C
        [67, 71, 74, 62],  # G
        [69, 60, 64, 72],  # Am
        [65, 69, 60, 72],  # F
    ]
    total_beats = len(progression) * 4
    total_samples = int(round(total_beats * sec_per_beat * sample_rate))
    buf = [0.0] * total_samples

    for bar_idx, chord_midis in enumerate(progression):
        freqs = [440.0 * (2.0 ** ((m - 69) / 12.0)) for m in chord_midis]
        for beat_in_bar in range(4):
            beat_idx = bar_idx * 4 + beat_in_bar
            start_s = int(round(beat_idx * sec_per_beat * sample_rate))
            end_s = min(total_samples, int(round((beat_idx + 1) * sec_per_beat * sample_rate)))
            for i in range(start_s, end_s):
                t_local = (i - start_s) / sample_rate
                env = math.exp(-t_local * 5.0) * min(1.0, t_local / 0.008)
                val = sum(math.sin(2.0 * math.pi * f * (i / sample_rate)) for f in freqs) / len(freqs)
                buf[i] = val * env * 0.75

    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        packed = struct.pack(
            f"<{len(buf)}h",
            *[max(-32767, min(32767, int(v * 32767.0))) for v in buf],
        )
        wf.writeframes(packed)
    return out.getvalue()


def build_multipart(fields: dict[str, str], filename: str, file_bytes: bytes) -> tuple[str, bytes]:
    boundary = "----UkuPlayTestBoundary7MA4YWxkTrZu0gW"
    parts: list[bytes] = []
    for k, v in fields.items():
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
            f"{v}\r\n".encode("utf-8")
        )
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: audio/wav\r\n\r\n".encode("utf-8")
        + file_bytes
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return f"multipart/form-data; boundary={boundary}", b"".join(parts)


class TestSidecarServer(unittest.TestCase):
    def setUp(self) -> None:
        self.manager = TranscriptionJobManager()
        self.server = create_stdlib_server("127.0.0.1", 0, manager=self.manager)
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.manager.cleanup_all()

    def test_health_and_full_synthetic_wav_transcription_lifecycle(self) -> None:
        # 1. Health check
        with urllib.request.urlopen(f"{self.base_url}/api/ai/health", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            health = json.loads(resp.read().decode("utf-8"))
        self.assertEqual(health["status"], "ok")
        self.assertIn("capabilities", health)

        # 2. Submit synthetic 100 BPM C -> G -> Am -> F WAV
        wav_bytes = synthesize_chord_progression_wav(bpm=100.0, sample_rate=16000)
        ctype, body = build_multipart(
            {
                "title": "Synthetic Test Song",
                "artist": "Test Bench",
                "playStyle": "strum",
                "separateStems": "false",
            },
            "synthetic.wav",
            wav_bytes,
        )
        req = urllib.request.Request(
            f"{self.base_url}/api/ai/transcribe",
            data=body,
            headers={"Content-Type": ctype},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            self.assertEqual(resp.status, 200)
            job_id = json.loads(resp.read().decode("utf-8"))["jobId"]

        # 3. Poll until done
        status = None
        for _ in range(100):
            with urllib.request.urlopen(f"{self.base_url}/api/ai/jobs/{job_id}", timeout=5) as resp:
                status = json.loads(resp.read().decode("utf-8"))
            if status["status"] in ("done", "error"):
                break
            time.sleep(0.05)

        self.assertIsNotNone(status)
        self.assertEqual(status["status"], "done", status)

        # 4. Fetch UkuSong result
        with urllib.request.urlopen(f"{self.base_url}/api/ai/jobs/{job_id}/result", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            song = json.loads(resp.read().decode("utf-8"))

        self.assertEqual(song["meta"]["source"], "audio-ai")
        self.assertEqual(song["meta"]["title"], "Synthetic Test Song")
        self.assertAlmostEqual(song["meta"]["bpm"], 100, delta=3)
        self.assertGreater(len(song["beatGrid"]), 0)
        self.assertGreater(len(song["chords"]), 0)
        self.assertGreater(len(song["tabEvents"]), 0)
        self.assertGreater(len(song["tracks"]["ukuleleRefNotes"]), 0)
        self.assertEqual(song["aiMeta"]["engine"], "sidecar")
        self.assertIsInstance(song["aiMeta"]["enginesUsed"], list)

        # Verify >= 75% of target chords C, G, Am, F detected
        detected_set = {ch["symbol"] for ch in song["chords"]}
        hits = sum(1 for target in ("C", "G", "Am", "F") if target in detected_set)
        self.assertGreaterEqual(hits, 3, f"Expected >= 3/4 target chords, got {detected_set}")

    def test_uploadfile_annotation_resolvable_at_module_scope(self) -> None:
        self.assertTrue(hasattr(server_mod, "UploadFile"))

        def dummy_route(file: "UploadFile") -> dict[str, str]:  # noqa: F821
            return {"ok": str(file)}

        hints = typing.get_type_hints(dummy_route, globalns=vars(server_mod))
        self.assertIn("file", hints)
        self.assertEqual(hints["file"], server_mod.UploadFile)

    def test_cors_restricts_to_localhost_origins_only(self) -> None:
        # Allowed: localhost and 127.0.0.1 with ports
        for allowed_origin in ("http://localhost:5173", "http://127.0.0.1:4173"):
            req = urllib.request.Request(
                f"{self.base_url}/api/ai/health",
                headers={"Origin": allowed_origin},
                method="GET",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), allowed_origin)

        # Blocked: foreign origin must NOT receive Access-Control-Allow-Origin or '*'
        foreign_req = urllib.request.Request(
            f"{self.base_url}/api/ai/health",
            headers={"Origin": "https://evil.example.com"},
            method="GET",
        )
        with urllib.request.urlopen(foreign_req, timeout=5) as resp:
            self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))

        # Preflight OPTIONS check for foreign origin
        opt_req = urllib.request.Request(
            f"{self.base_url}/api/ai/transcribe",
            headers={"Origin": "https://evil.example.com"},
            method="OPTIONS",
        )
        with urllib.request.urlopen(opt_req, timeout=5) as resp:
            self.assertEqual(resp.status, 204)
            self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))


if __name__ == "__main__":
    unittest.main()
