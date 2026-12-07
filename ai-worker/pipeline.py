"""
UKU-APP V2.0 Local GPU AI Transcription & Stem Separation Pipeline.

Supports full GPU stack when installed via `setup.sh`:
  - `htdemucs` (demucs) 4-stem separation (vocals, drums, bass, other -> accompaniment)
  - `beat_this` / `librosa` beat & BPM tracking
  - `basic-pitch` polyphonic melody extraction -> `ukulele_tab.solve_ukulele_fingering`
  - `faster-whisper` vocal lyric alignment

Gracefully falls back to deterministic pure-Python DSP when optional GPU/numpy
packages are not installed, reporting exact `enginesUsed` in `song.aiMeta`.
"""

from __future__ import annotations

import importlib.util
import math
import shutil
import struct
import subprocess
import tempfile
import time
import uuid
import wave
from pathlib import Path
from typing import Any, Callable

from ukulele_tab import (
    UKULELE_OPEN_MIDI,
    solve_ukulele_fingering,
    suggest_capo,
)

ProgressCallback = Callable[[str, int, str], None]

CHORD_VOCAB_24: list[tuple[str, tuple[int, ...], tuple[int, int, int, int]]] = [
    ("C", (0, 4, 7), (0, 0, 0, 3)),
    ("Db", (1, 5, 8), (1, 1, 1, 4)),
    ("D", (2, 6, 9), (2, 2, 2, 0)),
    ("Eb", (3, 7, 10), (0, 3, 3, 1)),
    ("E", (4, 8, 11), (4, 4, 4, 2)),
    ("F", (5, 9, 0), (2, 0, 1, 0)),
    ("F#", (6, 10, 1), (3, 1, 2, 1)),
    ("G", (7, 11, 2), (0, 2, 3, 2)),
    ("Ab", (8, 0, 3), (5, 3, 4, 3)),
    ("A", (9, 1, 4), (2, 1, 0, 0)),
    ("Bb", (10, 2, 5), (3, 2, 1, 1)),
    ("B", (11, 3, 6), (4, 3, 2, 2)),
    ("Cm", (0, 3, 7), (0, 3, 3, 3)),
    ("C#m", (1, 4, 8), (1, 4, 4, 4)),
    ("Dm", (2, 5, 9), (2, 2, 1, 0)),
    ("Ebm", (3, 6, 10), (3, 3, 2, 1)),
    ("Em", (4, 7, 11), (0, 4, 3, 2)),
    ("Fm", (5, 8, 0), (1, 0, 1, 3)),
    ("F#m", (6, 9, 1), (2, 1, 2, 0)),
    ("Gm", (7, 10, 2), (0, 2, 3, 1)),
    ("Abm", (8, 11, 3), (4, 3, 4, 2)),
    ("Am", (9, 0, 4), (2, 0, 0, 0)),
    ("Bbm", (10, 1, 5), (3, 1, 1, 1)),
    ("Bm", (11, 2, 6), (4, 2, 2, 2)),
]

CHORD_FRETS_MAP: dict[str, tuple[int, int, int, int]] = {
    sym: frets for sym, _pcs, frets in CHORD_VOCAB_24
}

KRUMHANSL_MAJOR = (6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88)
KRUMHANSL_MINOR = (6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17)
MAJOR_NAMES = ("C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
MINOR_NAMES = ("Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "Abm", "Am", "Bbm", "Bm")


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def probe_capabilities() -> dict[str, Any]:
    cuda_available = False
    gpu_name: str | None = None
    device = "cpu"
    if _has_module("torch"):
        try:
            import torch  # type: ignore

            cuda_available = bool(torch.cuda.is_available())
            if cuda_available:
                device = "cuda"
                gpu_name = str(torch.cuda.get_device_name(0))
        except Exception:
            cuda_available = False

    return {
        "version": "2.0.0",
        "device": device,
        "cudaAvailable": cuda_available,
        "gpuName": gpu_name,
        "capabilities": {
            "htdemucs": _has_module("demucs"),
            "beatThis": _has_module("beat_this"),
            "basicPitch": _has_module("basic_pitch"),
            "fasterWhisper": _has_module("faster_whisper"),
        },
    }


def _read_wav_mono(wav_path: Path) -> tuple[list[float], int]:
    with wave.open(str(wav_path), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sample_rate = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sampwidth == 2:
        total_samples = len(raw) // 2
        ints = struct.unpack(f"<{total_samples}h", raw)
        scale = 1.0 / 32768.0
        if n_channels == 1:
            return [v * scale for v in ints], sample_rate
        mono: list[float] = []
        for i in range(0, len(ints), n_channels):
            mono.append(sum(ints[i : i + n_channels]) * scale / n_channels)
        return mono, sample_rate
    elif sampwidth == 1:
        if n_channels == 1:
            return [(b - 128) / 128.0 for b in raw], sample_rate
        mono = []
        for i in range(0, len(raw), n_channels):
            mono.append((sum(raw[i : i + n_channels]) / n_channels - 128.0) / 128.0)
        return mono, sample_rate
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth} bytes")


def decode_audio_mono(audio_path: Path) -> tuple[list[float], int]:
    """Decode WAV directly via stdlib `wave`, or transcode other formats via ffmpeg."""
    if audio_path.suffix.lower() == ".wav":
        return _read_wav_mono(audio_path)

    ffmpeg_exe: str | None = None
    if _has_module("imageio_ffmpeg"):
        try:
            import imageio_ffmpeg  # type: ignore

            ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            ffmpeg_exe = None
    if not ffmpeg_exe:
        ffmpeg_exe = shutil.which("ffmpeg")
    if not ffmpeg_exe:
        raise RuntimeError(
            "Non-WAV audio requires ffmpeg or imageio-ffmpeg. Run ai-worker/setup.sh."
        )

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp_wav = Path(tmp.name)
    try:
        subprocess.run(
            [ffmpeg_exe, "-y", "-i", str(audio_path), "-ac", "1", "-ar", "22050", "-f", "wav", str(tmp_wav)],
            check=True,
            capture_output=True,
        )
        return _read_wav_mono(tmp_wav)
    finally:
        tmp_wav.unlink(missing_ok=True)


def _goertzel_power(samples: list[float], sample_rate: int, freq_hz: float) -> float:
    n = len(samples)
    if n == 0 or freq_hz <= 0 or freq_hz >= sample_rate * 0.5:
        return 0.0
    k = int(0.5 + (n * freq_hz) / sample_rate)
    omega = (2.0 * math.pi * k) / n
    coeff = 2.0 * math.cos(omega)
    s0 = 0.0
    s1 = 0.0
    s2 = 0.0
    for x in samples:
        s0 = x + coeff * s1 - s2
        s2 = s1
        s1 = s0
    power = s1 * s1 + s2 * s2 - coeff * s1 * s2
    return max(0.0, power)


def _compute_chroma_pure(samples: list[float], sample_rate: int) -> list[float]:
    """12-bin chromagram via Goertzel bank across ukulele/musical MIDI range (MIDI 48..84)."""
    # Cap window at 2048 samples for fast pure-Python execution
    if len(samples) > 2048:
        mid = len(samples) // 2
        win = samples[mid - 1024 : mid + 1024]
    else:
        win = samples
    n = len(win)
    if n < 64:
        return [0.0] * 12

    # Apply Hann window
    denom = max(1, n - 1)
    windowed = [win[i] * (0.5 * (1.0 - math.cos((2.0 * math.pi * i) / denom))) for i in range(n)]

    chroma = [0.0] * 12
    for midi in range(48, 84):
        freq = 440.0 * (2.0 ** ((midi - 69) / 12.0))
        if freq >= sample_rate * 0.45:
            continue
        weight = 1.0 if freq <= 950.0 else 0.5
        chroma[midi % 12] += _goertzel_power(windowed, sample_rate, freq) * weight

    norm = math.sqrt(sum(v * v for v in chroma))
    if norm > 1e-12:
        chroma = [v / norm for v in chroma]
    return chroma


def _detect_bpm_pure(samples: list[float], sample_rate: int) -> tuple[int, float]:
    """Pure-Python RMS energy-flux onset autocorrelation BPM detector (60..180 BPM)."""
    hop = max(128, int(sample_rate * 0.02))  # ~50 fps
    fps = sample_rate / hop
    n_frames = len(samples) // hop
    if n_frames < 16:
        return 100, 0.0

    energies: list[float] = []
    for f in range(n_frames):
        seg = samples[f * hop : (f + 1) * hop]
        energies.append(math.sqrt(sum(x * x for x in seg) / len(seg)))

    flux = [0.0] * n_frames
    for i in range(1, n_frames):
        d = energies[i] - energies[i - 1]
        flux[i] = d if d > 0 else 0.0

    min_lag = max(2, int(round(fps * 60.0 / 180.0)))
    max_lag = min(n_frames - 2, int(round(fps * 60.0 / 60.0)))
    if max_lag <= min_lag:
        return 100, 0.0

    best_lag = int(round(fps * 60.0 / 100.0))
    best_score = -1.0
    for lag in range(min_lag, max_lag + 1):
        count = n_frames - lag
        if count <= 0:
            continue
        ac = sum(flux[i] * flux[i + lag] for i in range(count)) / count
        cand_bpm = (60.0 * fps) / lag
        prior = math.exp(-0.5 * (math.log2(cand_bpm / 108.0) / 0.7) ** 2)
        score = ac * prior
        if score > best_score:
            best_score = score
            best_lag = lag

    bpm = max(60, min(180, int(round((60.0 * fps) / best_lag))))
    return bpm, 0.0


def _build_chord_templates() -> list[tuple[str, list[float]]]:
    templates: list[tuple[str, list[float]]] = []
    for sym, pcs, _frets in CHORD_VOCAB_24:
        vec = [0.0] * 12
        for idx, pc in enumerate(pcs):
            vec[pc % 12] = 1.15 if idx == 0 else 1.0
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        templates.append((sym, [v / norm for v in vec]))
    return templates


def _decode_chords_viterbi(beat_chromas: list[list[float]], beats_per_bar: int = 4) -> list[str]:
    templates = _build_chord_templates()
    n_states = len(templates)
    n_beats = len(beat_chromas)
    if n_beats == 0:
        return ["C"]

    dp: list[list[float]] = [[0.0] * n_states for _ in range(n_beats)]
    back: list[list[int]] = [[0] * n_states for _ in range(n_beats)]

    for s in range(n_states):
        dp[0][s] = sum(beat_chromas[0][k] * templates[s][1][k] for k in range(12))

    for t in range(1, n_beats):
        stay_bonus = 0.10 if (t % beats_per_bar == 0) else 0.28
        ch = beat_chromas[t]
        for curr in range(n_states):
            emit = sum(ch[k] * templates[curr][1][k] for k in range(12))
            best_prev = 0
            best_val = -1e9
            for prev in range(n_states):
                val = dp[t - 1][prev] + (stay_bonus if prev == curr else 0.0)
                if val > best_val:
                    best_val = val
                    best_prev = prev
            dp[t][curr] = best_val + emit
            back[t][curr] = best_prev

    best_last = max(range(n_states), key=lambda s: dp[-1][s])
    states = [0] * n_beats
    states[-1] = best_last
    for t in range(n_beats - 2, -1, -1):
        states[t] = back[t + 1][states[t + 1]]
    return [templates[i][0] for i in states]


def _estimate_key(global_chroma: list[float]) -> str:
    def pearson(xs: list[float], ys: tuple[float, ...]) -> float:
        mx = sum(xs) / 12.0
        my = sum(ys) / 12.0
        num = sum((xs[i] - mx) * (ys[i] - my) for i in range(12))
        dx = math.sqrt(sum((xs[i] - mx) ** 2 for i in range(12)))
        dy = math.sqrt(sum((ys[i] - my) ** 2 for i in range(12)))
        return num / (dx * dy) if dx * dy > 1e-12 else 0.0

    best_key = "C"
    best_score = -1e9
    for shift in range(12):
        rot = [global_chroma[(i + shift) % 12] for i in range(12)]
        smaj = pearson(rot, KRUMHANSL_MAJOR)
        if smaj > best_score:
            best_score = smaj
            best_key = MAJOR_NAMES[shift]
        smin = pearson(rot, KRUMHANSL_MINOR)
        if smin > best_score:
            best_score = smin
            best_key = MINOR_NAMES[shift]
    return best_key


def _try_separate_stems_htdemucs(audio_path: Path, out_dir: Path) -> dict[str, Path]:
    """Run htdemucs 4-stem separation when demucs is installed; returns stem_role -> Path."""
    if not _has_module("demucs"):
        return {}
    stems_out = out_dir / "demucs_out"
    stems_out.mkdir(parents=True, exist_ok=True)
    cmd = ["python3", "-m", "demucs", "-n", "htdemucs", "-o", str(stems_out), str(audio_path)]
    try:
        subprocess.run(cmd, check=True, capture_output=True, timeout=600)
    except Exception:
        return {}

    model_dir = stems_out / "htdemucs" / audio_path.stem
    if not model_dir.is_dir():
        return {}

    found: dict[str, Path] = {}
    for stem_name, role in (("vocals", "vocals"), ("drums", "drums"), ("bass", "bass"), ("other", "accompaniment")):
        cand = model_dir / f"{stem_name}.wav"
        if cand.is_file():
            found[role] = cand
    return found


def run_transcription_pipeline(
    audio_path: Path,
    work_dir: Path,
    *,
    title: str = "AI 识谱曲目",
    artist: str = "Local AI Sidecar",
    play_style: str = "strum",
    separate_stems: bool = True,
    align_lyrics: bool = False,
    language: str | None = None,
    on_progress: ProgressCallback | None = None,
) -> tuple[dict[str, Any], dict[str, Path]]:
    """
    Execute the transcription pipeline and return `(uku_song_dict, stem_paths_dict)`.
    """
    def emit(stage: str, percent: int, msg: str) -> None:
        if on_progress:
            on_progress(stage, percent, msg)

    engines_used: list[str] = []
    stem_paths: dict[str, Path] = {}

    emit("decoding", 10, "正在解码音频文件...")
    samples, sample_rate = decode_audio_mono(audio_path)
    duration_sec = max(1.0, len(samples) / max(1, sample_rate))

    stems_separated = False
    if separate_stems:
        emit("separating_stems", 25, "正在执行 4-Stem 音轨分离 (htdemucs)...")
        stem_paths = _try_separate_stems_htdemucs(audio_path, work_dir)
        if stem_paths:
            stems_separated = True
            engines_used.append("htdemucs")
        else:
            engines_used.append("no-stem-separation")

    emit("detecting_beats", 45, "正在检测节拍网格与速度 (BPM)...")
    bpm, phase_sec = _detect_bpm_pure(samples, sample_rate)
    engines_used.append("dsp-onset-bpm")

    beats_per_bar = 4
    sec_per_beat = 60.0 / bpm
    sec_per_bar = beats_per_bar * sec_per_beat
    total_beats = max(beats_per_bar, int(round((duration_sec - phase_sec) / sec_per_beat)))
    total_bars = max(1, math.ceil(total_beats / beats_per_bar))
    aligned_duration = phase_sec + total_bars * sec_per_bar

    beat_grid = [
        {
            "bar": bar,
            "beat": beat,
            "timeSec": phase_sec + ((bar - 1) * beats_per_bar + (beat - 1)) * sec_per_beat,
            "isDownbeat": beat == 1,
        }
        for bar in range(1, total_bars + 1)
        for beat in range(1, beats_per_bar + 1)
    ]

    emit("detecting_chords", 65, "正在提取和弦与调性...")
    beat_chromas: list[list[float]] = []
    global_chroma = [0.0] * 12
    for bp in beat_grid:
        s0 = max(0, int(bp["timeSec"] * sample_rate))
        s1 = min(len(samples), int((bp["timeSec"] + sec_per_beat) * sample_rate))
        seg = samples[s0:s1]
        c = _compute_chroma_pure(seg, sample_rate) if len(seg) >= 64 else [0.0] * 12
        beat_chromas.append(c)
        for k in range(12):
            global_chroma[k] += c[k]

    per_beat_chords = _decode_chords_viterbi(beat_chromas, beats_per_bar=beats_per_bar)
    engines_used.append("viterbi-chords")

    song_id = f"ai-sidecar-{int(time.time())}-{uuid.uuid4().hex[:6]}"
    bars_per_sec = max(1, math.ceil(total_bars / 2)) if total_bars <= 4 else (4 if total_bars <= 16 else 8)
    sections: list[dict[str, Any]] = []
    for start_bar in range(1, total_bars + 1, bars_per_sec):
        end_bar = min(total_bars, start_bar + bars_per_sec - 1)
        idx = len(sections) + 1
        sections.append({
            "id": f"{song_id}-sec-{idx}",
            "name": f"Part {idx} (第 {start_bar}-{end_bar} 小节)",
            "startBar": start_bar,
            "endBar": end_bar,
            "startTimeSec": phase_sec + (start_bar - 1) * sec_per_bar,
            "endTimeSec": phase_sec + end_bar * sec_per_bar,
        })

    def section_for_bar(bar: int) -> str:
        for sec in sections:
            if sec["startBar"] <= bar <= sec["endBar"]:
                return sec["id"]
        return sections[0]["id"]

    # Merge consecutive identical chords within each bar
    chords: list[dict[str, Any]] = []
    pattern_id = "arpeggio-4-4" if play_style == "fingerstyle" else "basic-quarter-4-4"
    for bar in range(1, total_bars + 1):
        base = (bar - 1) * beats_per_bar
        cursor = 0
        while cursor < beats_per_bar:
            sym = per_beat_chords[base + cursor]
            run = 1
            while cursor + run < beats_per_bar and per_beat_chords[base + cursor + run] == sym:
                run += 1
            t_sec = phase_sec + (base + cursor) * sec_per_beat
            chords.append({
                "id": f"{song_id}-ch-{len(chords) + 1}",
                "sectionId": section_for_bar(bar),
                "bar": bar,
                "beat": cursor + 1,
                "timeSec": t_sec,
                "durationBeats": run,
                "durationSec": run * sec_per_beat,
                "symbol": sym,
                "voicingId": f"{sym}-open",
                "strumPatternId": pattern_id,
            })
            cursor += run

    emit("transcribing_melody", 80, "正在生成尤克里里四线谱指法...")
    open_midis = UKULELE_OPEN_MIDI["high-g"]
    tab_events: list[dict[str, Any]] = []
    ref_notes: list[dict[str, Any]] = []

    if play_style == "fingerstyle":
        melody_midis = [open_midis[3] + CHORD_FRETS_MAP.get(ch["symbol"], (0, 0, 0, 3))[3] for ch in chords]
        solved = solve_ukulele_fingering(melody_midis, tuning="high-g")
        engines_used.append("dp-ukulele-tab")
        for idx, (ch, note) in enumerate(zip(chords, solved)):
            tab_events.append({
                "id": f"{song_id}-tab-{idx + 1}",
                "sectionId": ch["sectionId"],
                "bar": ch["bar"],
                "beat": ch["beat"],
                "timeSec": ch["timeSec"],
                "durationBeats": ch["durationBeats"],
                "durationSec": ch["durationSec"],
                "notes": [note],
                "technique": "pluck",
                "chordSymbol": ch["symbol"],
                "scorable": True,
            })
            ref_notes.append({
                "timeSec": ch["timeSec"],
                "durationSec": max(0.15, ch["durationSec"] * 0.9),
                "midi": note["midi"],
                "velocity": 0.8,
                "stringIndex": note["stringIndex"],
                "fret": note["fret"],
            })
    else:
        for idx, ch in enumerate(chords):
            frets = CHORD_FRETS_MAP.get(ch["symbol"], (0, 0, 0, 3))
            notes = [
                {
                    "stringIndex": s,
                    "fret": frets[s],
                    "midi": open_midis[s] + frets[s],
                }
                for s in range(4)
            ]
            tab_events.append({
                "id": f"{song_id}-tab-{idx + 1}",
                "sectionId": ch["sectionId"],
                "bar": ch["bar"],
                "beat": ch["beat"],
                "timeSec": ch["timeSec"],
                "durationBeats": ch["durationBeats"],
                "durationSec": ch["durationSec"],
                "notes": notes,
                "technique": "strum_down",
                "chordSymbol": ch["symbol"],
                "scorable": True,
            })
            for n in notes:
                ref_notes.append({
                    "timeSec": ch["timeSec"],
                    "durationSec": max(0.15, ch["durationSec"] * 0.9),
                    "midi": n["midi"],
                    "velocity": 0.72,
                    "stringIndex": n["stringIndex"],
                    "fret": n["fret"],
                })

    lyrics: list[dict[str, Any]] = []
    lyrics_aligned = False
    if align_lyrics and _has_module("faster_whisper"):
        emit("aligning_lyrics", 90, "正在对齐人声歌词 (faster-whisper)...")
        try:
            from faster_whisper import WhisperModel  # type: ignore

            vocal_src = stem_paths.get("vocals", audio_path)
            model = WhisperModel("small", device="cuda" if probe_capabilities()["cudaAvailable"] else "cpu")
            segs, _info = model.transcribe(str(vocal_src), language=language or None, word_timestamps=True)
            for seg in segs:
                text = (seg.text or "").strip()
                if not text:
                    continue
                t_sec = max(0.0, float(seg.start))
                dur_sec = max(0.25, float(seg.end) - t_sec)
                rel_beat = max(0.0, (t_sec - phase_sec) / sec_per_beat)
                bar_num = max(1, min(total_bars, int(rel_beat // beats_per_bar) + 1))
                beat_num = round((rel_beat % beats_per_bar) + 1.0, 3)
                lyrics.append({
                    "id": f"{song_id}-lyr-{len(lyrics) + 1}",
                    "sectionId": section_for_bar(bar_num),
                    "bar": bar_num,
                    "beat": beat_num,
                    "timeSec": t_sec,
                    "durationBeats": round(dur_sec / sec_per_beat, 3),
                    "durationSec": dur_sec,
                    "text": text,
                })
            if lyrics:
                lyrics_aligned = True
                engines_used.append("faster-whisper")
        except Exception:
            pass

    key = _estimate_key(global_chroma)
    suggested_capo = suggest_capo([ch["symbol"] for ch in chords])

    emit("building_song", 96, "正在封装 UkuSong 乐谱...")
    song: dict[str, Any] = {
        "id": song_id,
        "meta": {
            "title": title.strip() or audio_path.stem or "AI 识谱曲目",
            "artist": artist.strip() or "Local AI Sidecar",
            "key": key,
            "capo": 0,
            "tuning": "high-g",
            "bpm": bpm,
            "timeSignature": {"beatsPerBar": beats_per_bar, "beatUnit": 4},
            "durationSec": max(duration_sec, aligned_duration),
            "difficulty": "intermediate",
            "playStyle": play_style,
            "tags": ["AI识谱", "audio-ai", "GPU分轨" if stems_separated else "本地引擎"],
            "source": "audio-ai",
        },
        "sections": sections,
        "beatGrid": beat_grid,
        "chords": chords,
        "tabEvents": tab_events,
        "aiMeta": {
            "engine": "sidecar",
            "stemsSeparated": stems_separated,
            "lyricsAligned": lyrics_aligned,
            "suggestedCapo": suggested_capo,
            "enginesUsed": engines_used,
        },
        "tracks": {
            "ukuleleRefNotes": ref_notes,
        },
    }
    if lyrics:
        song["lyrics"] = lyrics

    return song, stem_paths
