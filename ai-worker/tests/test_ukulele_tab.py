"""Deterministic unit tests for ukulele_tab.py (DP fretboard solver & capo optimizer)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ukulele_tab import UKULELE_OPEN_MIDI, solve_ukulele_fingering, suggest_capo


class TestUkuleleTabSolver(unittest.TestCase):
    def test_exact_midi_pitch_parity_high_g_and_low_g(self) -> None:
        # C4, D4, E4, F4, G4, A4, B4, C5, E5
        melody = [60, 62, 64, 65, 67, 69, 71, 72, 76]
        for tuning in ("high-g", "low-g"):
            open_midis = UKULELE_OPEN_MIDI[tuning]
            solved = solve_ukulele_fingering(melody, tuning=tuning, max_fret=15)
            self.assertEqual(len(solved), len(melody))
            for expected_midi, note in zip(melody, solved):
                s = note["stringIndex"]
                f = note["fret"]
                self.assertIn(s, (0, 1, 2, 3))
                self.assertGreaterEqual(f, 0)
                self.assertLessEqual(f, 15)
                self.assertEqual(open_midis[s] + f, note["midi"])
                self.assertEqual(note["midi"], expected_midi)
                self.assertIn(note["finger"], ("p", "i", "m", "a"))

    def test_folds_out_of_range_pitches_into_playable_ukulele_range(self) -> None:
        solved = solve_ukulele_fingering([36, 96], tuning="high-g", max_fret=15)
        self.assertEqual(len(solved), 2)
        open_midis = UKULELE_OPEN_MIDI["high-g"]
        for note in solved:
            self.assertEqual(open_midis[note["stringIndex"]] + note["fret"], note["midi"])
            self.assertEqual(note["midi"] % 12, 0)  # both 36 and 96 are C

    def test_prefers_open_strings_and_minimal_hand_movement(self) -> None:
        # Open C-E-G-A arpeggio should map cleanly to fret 0
        solved = solve_ukulele_fingering([60, 64, 67, 69], tuning="high-g")
        self.assertEqual([n["fret"] for n in solved], [0, 0, 0, 0])

    def test_suggest_capo_picks_zero_for_easy_key_and_nonzero_for_barre_key(self) -> None:
        self.assertEqual(suggest_capo(["C", "G", "Am", "F"]), 0)
        # Db - Ab - Bbm - Gb -> capo 1 plays C - G - Am - F!
        self.assertEqual(suggest_capo(["Db", "Ab", "Bbm", "F#"]), 1)


if __name__ == "__main__":
    unittest.main()
