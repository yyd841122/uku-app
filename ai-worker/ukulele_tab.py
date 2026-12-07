"""Dynamic-programming ukulele fretboard solver & capo optimizer (zero external deps)."""

from __future__ import annotations

import re
from typing import Any

UKULELE_OPEN_MIDI: dict[str, tuple[int, int, int, int]] = {
    "high-g": (67, 60, 64, 69),  # G4, C4, E4, A4
    "low-g": (55, 60, 64, 69),   # G3, C4, E4, A4
}

STRING_TO_FINGER: dict[int, str] = {
    0: "p",
    1: "i",
    2: "m",
    3: "a",
}

MAJOR_NAMES = ("C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
ROOT_TO_PC: dict[str, int] = {
    "C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5,
    "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11,
}
EASY_OPEN_CHORDS = frozenset({
    "C", "G", "F", "Am", "Dm", "Em", "D", "A", "G7", "C7", "A7", "D7", "E7",
})


def _fold_midi_to_range(midi: int, low: int, high: int) -> int:
    m = int(round(midi))
    while m < low:
        m += 12
    while m > high:
        m -= 12
    return max(low, min(high, m))


def candidate_positions_for_midi(
    midi: int,
    tuning: str = "high-g",
    max_fret: int = 15,
) -> list[tuple[int, int, int]]:
    """Return all valid (stringIndex, fret, exact_midi) candidates for a target MIDI pitch."""
    open_midis = UKULELE_OPEN_MIDI.get(tuning, UKULELE_OPEN_MIDI["high-g"])
    low = min(open_midis)
    high = max(open_midis) + max_fret
    target = _fold_midi_to_range(midi, low, high)

    candidates: list[tuple[int, int, int]] = []
    for s_idx, open_m in enumerate(open_midis):
        fret = target - open_m
        if 0 <= fret <= max_fret:
            candidates.append((s_idx, fret, open_m + fret))

    if not candidates:
        # Nearest playable string fallback (never happens for standard tuning)
        best_s = min(range(4), key=lambda s: abs((open_midis[s] + max(0, min(max_fret, target - open_midis[s]))) - target))
        best_f = max(0, min(max_fret, target - open_midis[best_s]))
        candidates.append((best_s, best_f, open_midis[best_s] + best_f))

    return candidates


def _intrinsic_cost(string_index: int, fret: int) -> float:
    # Favor open strings and low frets; mild preference for upper melody strings (E/A)
    fret_cost = 0.0 if fret == 0 else 0.4 + fret * 0.35
    high_pos_penalty = max(0, fret - 7) * 0.45
    string_bias = 0.08 if string_index == 0 else 0.0
    return fret_cost + high_pos_penalty + string_bias


def _transition_cost(prev: tuple[int, int, int], curr: tuple[int, int, int]) -> float:
    ps, pf, _ = prev
    cs, cf, _ = curr
    # Open strings require zero left-hand shift
    fret_jump = 0.0 if (pf == 0 or cf == 0) else abs(cf - pf) * 0.65
    string_jump = abs(cs - ps) * 0.12
    return fret_jump + string_jump


def solve_ukulele_fingering(
    midis: list[int],
    tuning: str = "high-g",
    max_fret: int = 15,
) -> list[dict[str, Any]]:
    """
    Dynamic-programming ukulele fretboard solver.
    Maps a sequence of MIDI pitches to optimal (stringIndex 0..3, fret 0..max_fret, finger)
    with exact MIDI pitch parity (`open_midi[stringIndex] + fret == midi`).
    """
    if not midis:
        return []

    cand_lists = [candidate_positions_for_midi(m, tuning=tuning, max_fret=max_fret) for m in midis]
    n = len(cand_lists)
    dp: list[list[float]] = []
    back: list[list[int]] = []

    dp.append([_intrinsic_cost(s, f) for (s, f, _m) in cand_lists[0]])
    back.append([-1] * len(cand_lists[0]))

    for t in range(1, n):
        curr_cands = cand_lists[t]
        prev_cands = cand_lists[t - 1]
        prev_dp = dp[t - 1]
        curr_dp: list[float] = []
        curr_back: list[int] = []
        for c in curr_cands:
            base = _intrinsic_cost(c[0], c[1])
            best_val = float("inf")
            best_i = 0
            for i, p in enumerate(prev_cands):
                val = prev_dp[i] + _transition_cost(p, c) + base
                if val < best_val:
                    best_val = val
                    best_i = i
            curr_dp.append(best_val)
            curr_back.append(best_i)
        dp.append(curr_dp)
        back.append(curr_back)

    last_dp = dp[-1]
    best_idx = min(range(len(last_dp)), key=lambda i: last_dp[i])
    chosen: list[tuple[int, int, int]] = [cand_lists[-1][best_idx]]
    idx = best_idx
    for t in range(n - 1, 0, -1):
        idx = back[t][idx]
        chosen.append(cand_lists[t - 1][idx])
    chosen.reverse()

    return [
        {
            "stringIndex": s,
            "fret": f,
            "midi": exact_m,
            "finger": STRING_TO_FINGER[s],
        }
        for (s, f, exact_m) in chosen
    ]


def transpose_chord_symbol(symbol: str, semitones: int) -> str:
    m = re.match(r"^([A-G][#b]?)(.*)$", symbol.strip())
    if not m:
        return symbol
    pc = ROOT_TO_PC.get(m.group(1))
    if pc is None:
        return symbol
    next_pc = (pc + semitones) % 12
    return f"{MAJOR_NAMES[next_pc]}{m.group(2)}"


def suggest_capo(chord_symbols: list[str], max_capo: int = 7) -> int:
    """Return optimal capo fret (0..max_capo) maximizing easy open ukulele chord shapes."""
    if not chord_symbols:
        return 0
    best_capo = 0
    best_score = -1e9
    total = len(chord_symbols)
    for capo in range(0, max_capo + 1):
        easy = sum(1 for sym in chord_symbols if transpose_chord_symbol(sym, -capo) in EASY_OPEN_CHORDS)
        score = (easy / total) - capo * 0.025
        if score > best_score:
            best_score = score
            best_capo = capo
    return best_capo
