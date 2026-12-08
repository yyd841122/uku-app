/**
 * Count-In, Loop Transition & Same-Chord Hold Helpers (H2).
 * Pure functions decoupled from MasterClock so MasterClock stays monotonic and non-negative.
 */

import type { ChordEvent, UkuSong } from '../../contracts';

export interface NextChordHint {
  readonly kind: 'hold' | 'change' | 'end';
  readonly currentSymbol: string | null;
  readonly nextSymbol: string | null;
  readonly label: string;
}

/**
 * Find the chord event to preview during a count-in starting at `startSec`.
 * Prefers the chord active at `startSec`; if none spans `startSec`, returns
 * the earliest chord at or after `startSec`, falling back to the first chord.
 */
export function getPreviewChordAtTime(
  song: UkuSong | null,
  startSec: number
): ChordEvent | null {
  if (!song || song.chords.length === 0) return null;
  const safeStart = Math.max(0, startSec);

  for (const ev of song.chords) {
    if (safeStart >= ev.timeSec && safeStart < ev.timeSec + ev.durationSec) {
      return ev;
    }
  }

  for (const ev of song.chords) {
    if (ev.timeSec >= safeStart) {
      return ev;
    }
  }

  return song.chords[0] ?? null;
}

/**
 * Determine whether the upcoming chord event is identical to the current chord
 * ("hold" — don't lift fingers) or requires a chord change ("change"), or if
 * the song is at its final chord event ("end").
 */
export function getNextChordHint(
  song: UkuSong | null,
  activeChordEventId: string | null
): NextChordHint {
  if (!song || song.chords.length === 0) {
    return {
      kind: 'end',
      currentSymbol: null,
      nextSymbol: null,
      label: '本曲结束',
    };
  }

  const idx = activeChordEventId
    ? song.chords.findIndex((c) => c.id === activeChordEventId)
    : -1;

  if (idx < 0) {
    const first = song.chords[0];
    return {
      kind: 'change',
      currentSymbol: null,
      nextSymbol: first.symbol,
      label: `准备按 ${first.symbol}`,
    };
  }

  const current = song.chords[idx];
  const next = song.chords[idx + 1];
  if (!next) {
    return {
      kind: 'end',
      currentSymbol: current.symbol,
      nextSymbol: null,
      label: '最后一小节',
    };
  }

  if (current.symbol === next.symbol) {
    return {
      kind: 'hold',
      currentSymbol: current.symbol,
      nextSymbol: next.symbol,
      label: `保持当前和弦（${current.symbol}）`,
    };
  }

  return {
    kind: 'change',
    currentSymbol: current.symbol,
    nextSymbol: next.symbol,
    label: `准备换 ${next.symbol}`,
  };
}

/**
 * Compute per-beat duration in milliseconds for count-in / loop transition beats,
 * clamping BPM and playbackRate to safe musical bounds.
 */
export function computeCountInBeatDurationMs(
  bpm: number,
  playbackRate: number
): number {
  const safeBpm =
    Number.isFinite(bpm) && bpm > 0 ? Math.max(30, Math.min(240, bpm)) : 100;
  const safeRate =
    Number.isFinite(playbackRate) && playbackRate > 0
      ? Math.max(0.5, Math.min(1.25, playbackRate))
      : 1.0;
  return Math.round(60000 / (safeBpm * safeRate));
}
