/**
 * Pure Immutable Lightweight Score Editor Engine (H4).
 * Supports tap-to-edit tab notes (string/fret/delete), slot-end-anchored beat nudging
 * (preserving bar beat closure), chord event editing/deletion, read-only builtin song
 * cloning, and Canvas hit-picking.
 */

import type {
  ChordEvent,
  RefNoteEvent,
  TabEvent,
  TabNote,
  TuningMode,
  UkuleleVoicing,
  UkuSong,
} from '../../contracts';
import {
  getChordVoicing,
  getChordVoicingById,
  UKULELE_OPEN_MIDI,
  voicingToMidiNotes,
} from '../../data/chords-db';
import { evaluateScoreHealth, type ScoreHealthReport } from './score-health';

export type ScoreEditResult =
  | {
      readonly ok: true;
      readonly song: UkuSong;
      readonly health: ScoreHealthReport;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface TabNoteEditPatch {
  readonly stringIndex?: 0 | 1 | 2 | 3;
  readonly fret?: number;
  readonly remove?: boolean;
}

export interface ChordEventEditPatch {
  readonly symbol?: string;
  readonly remove?: boolean;
}

export interface TabEventNudgeLimits {
  readonly minDeltaBeats: number;
  readonly maxDeltaBeats: number;
  readonly canNudgeLeft: boolean;
  readonly canNudgeRight: boolean;
}

const MIN_SLOT_BEATS = 0.25;
const EPS = 1e-6;
const LAST_CHORD_REMOVE_ERROR = '至少需要保留 1 个和弦事件，不能全部删除。';

const LOCKED_NUDGE_LIMITS: TabEventNudgeLimits = {
  minDeltaBeats: 0,
  maxDeltaBeats: 0,
  canNudgeLeft: false,
  canNudgeRight: false,
};

function roundBeats(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function roundSec(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function computeMidiForStringFret(
  stringIndex: 0 | 1 | 2 | 3,
  fret: number,
  tuning: TuningMode = 'high-g'
): number {
  if (fret < 0) return 0;
  return (UKULELE_OPEN_MIDI[tuning][stringIndex] ?? 60) + fret;
}

/**
 * Rebuild `tracks.ukuleleRefNotes` from updated tabEvents (if present) or chords
 * so synth playback & preview reflect edits immediately.
 */
export function rebuildUkuleleRefNotes(song: UkuSong): RefNoteEvent[] {
  const tuning = song.meta.tuning ?? 'high-g';
  const refNotes: RefNoteEvent[] = [];

  if (song.tabEvents && song.tabEvents.length > 0) {
    for (const ev of song.tabEvents) {
      const playable = ev.notes.filter((n) => n.fret >= 0 && n.midi > 0);
      const ordered = ev.technique === 'strum_up' ? [...playable].reverse() : playable;
      const isStrum = ev.technique === 'strum_down' || ev.technique === 'strum_up';
      ordered.forEach((n, idx) => {
        refNotes.push({
          timeSec: roundSec(ev.timeSec + (isStrum ? idx * 0.018 : 0)),
          durationSec: Math.max(0.12, ev.durationSec),
          midi: n.midi,
          velocity: 0.72,
          stringIndex: n.stringIndex,
          fret: n.fret,
        });
      });
    }
  } else {
    for (const chord of song.chords) {
      const voicing =
        getChordVoicingById(chord.voicingId) ?? getChordVoicing(chord.symbol);
      if (!voicing) continue;
      const midis = voicingToMidiNotes(voicing, tuning);
      midis.forEach((midi, idx) => {
        refNotes.push({
          timeSec: roundSec(chord.timeSec + idx * 0.022),
          durationSec: Math.max(0.2, Math.min(1.2, chord.durationSec)),
          midi,
          velocity: 0.68,
          stringIndex: idx as 0 | 1 | 2 | 3,
          fret: voicing.frets[idx],
        });
      });
    }
  }

  refNotes.sort((a, b) => a.timeSec - b.timeSec);
  return refNotes;
}

function finalizeEditedSong(song: UkuSong): ScoreEditResult {
  const updated: UkuSong = {
    ...song,
    tracks: {
      ...song.tracks,
      ukuleleRefNotes: rebuildUkuleleRefNotes(song),
    },
  };
  return {
    ok: true,
    song: updated,
    health: evaluateScoreHealth(updated),
  };
}

/**
 * Edit a single note inside a TabEvent (change string, change fret, or remove note).
 * Recomputes MIDI, rejects out-of-range frets (-1..18) and same-string collisions.
 */
export function editTabNote(
  song: UkuSong,
  tabEventId: string,
  noteIndex: number,
  patch: TabNoteEditPatch
): ScoreEditResult {
  const tabEvents = song.tabEvents ?? [];
  const evIdx = tabEvents.findIndex((e) => e.id === tabEventId);
  if (evIdx < 0) {
    return { ok: false, error: '未找到要编辑的四线谱事件。' };
  }

  const targetEv = tabEvents[evIdx]!;
  if (noteIndex < 0 || noteIndex >= targetEv.notes.length) {
    return { ok: false, error: '未找到要编辑的音符位置。' };
  }

  if (patch.remove) {
    if (targetEv.notes.length <= 1) {
      return deleteTabEvent(song, tabEventId);
    }
    const nextNotes = targetEv.notes.filter((_, idx) => idx !== noteIndex);
    const nextEvents = tabEvents.map((ev, i) =>
      i === evIdx ? { ...ev, notes: nextNotes } : ev
    );
    return finalizeEditedSong({ ...song, tabEvents: nextEvents });
  }

  const origNote = targetEv.notes[noteIndex]!;
  const nextString = patch.stringIndex ?? origNote.stringIndex;
  const nextFret = patch.fret !== undefined ? Math.round(patch.fret) : origNote.fret;

  if (!Number.isFinite(nextFret) || nextFret < -1 || nextFret > 18) {
    return { ok: false, error: '品位超出范围，请输入 -1（闷音）到 18 品之间的整数。' };
  }

  const hasCollision = targetEv.notes.some(
    (n, idx) => idx !== noteIndex && n.stringIndex === nextString
  );
  if (hasCollision) {
    const stringNum = 4 - nextString;
    return {
      ok: false,
      error: `同一拍内第 ${stringNum} 弦已有其他音符，一根弦不能同时按两个品。`,
    };
  }

  const nextMidi = computeMidiForStringFret(
    nextString,
    nextFret,
    song.meta.tuning ?? 'high-g'
  );
  const nextNote: TabNote = {
    ...origNote,
    stringIndex: nextString,
    fret: nextFret,
    midi: nextMidi,
  };

  const nextNotes = targetEv.notes.map((n, idx) => (idx === noteIndex ? nextNote : n));
  const nextEvents = tabEvents.map((ev, i) =>
    i === evIdx ? { ...ev, notes: nextNotes } : ev
  );

  return finalizeEditedSong({ ...song, tabEvents: nextEvents });
}

/**
 * Compute safe beat-nudging bounds for a TabEvent under "slot-end-anchored, previous-slot-follows"
 * semantics so nudging never crosses bar lines, never overlaps neighbors, and preserves bar beat closure.
 */
export function getTabEventNudgeLimits(
  song: UkuSong,
  tabEventId: string
): TabEventNudgeLimits {
  const tabEvents = song.tabEvents ?? [];
  const target = tabEvents.find((e) => e.id === tabEventId);
  if (!target) {
    return LOCKED_NUDGE_LIMITS;
  }

  const sameBar = tabEvents
    .filter((e) => e.bar === target.bar)
    .sort((a, b) => a.beat - b.beat);
  const posInBar = sameBar.findIndex((e) => e.id === target.id);
  const prev = posInBar > 0 ? sameBar[posInBar - 1]! : null;

  // A bar's first slot is anchored: no previous slot can absorb the gap a nudge would open,
  // so moving it would change the bar's total beat count.
  if (!prev) {
    return LOCKED_NUDGE_LIMITS;
  }

  const minDeltaBeats = Math.min(0, -roundBeats(prev.durationBeats - MIN_SLOT_BEATS));
  const maxDeltaBeats = Math.max(0, roundBeats(target.durationBeats - MIN_SLOT_BEATS));

  return {
    minDeltaBeats,
    maxDeltaBeats,
    canNudgeLeft: minDeltaBeats <= -MIN_SLOT_BEATS + EPS,
    canNudgeRight: maxDeltaBeats >= MIN_SLOT_BEATS - EPS,
  };
}

/**
 * Nudge a TabEvent's beat position within its bar while keeping its slot end anchored
 * and adjusting the previous event's duration so total bar beats remain closed.
 */
export function nudgeTabEventBeat(
  song: UkuSong,
  tabEventId: string,
  deltaBeats: number
): ScoreEditResult {
  if (!Number.isFinite(deltaBeats) || Math.abs(deltaBeats) < EPS) {
    return { ok: true, song, health: evaluateScoreHealth(song) };
  }

  const tabEvents = song.tabEvents ?? [];
  const target = tabEvents.find((e) => e.id === tabEventId);
  if (!target) {
    return { ok: false, error: '未找到要微移拍位的四线谱事件。' };
  }

  const limits = getTabEventNudgeLimits(song, tabEventId);
  if (
    deltaBeats < limits.minDeltaBeats - EPS ||
    deltaBeats > limits.maxDeltaBeats + EPS
  ) {
    return {
      ok: false,
      error: '已到达小节边界或相邻音符最小拍长（0.25 拍）限制，无法继续微移。',
    };
  }

  const sameBar = tabEvents
    .filter((e) => e.bar === target.bar)
    .sort((a, b) => a.beat - b.beat);
  const posInBar = sameBar.findIndex((e) => e.id === target.id);
  const prev = posInBar > 0 ? sameBar[posInBar - 1]! : null;
  const secPerBeat = 60 / Math.max(30, song.meta.bpm || 100);

  const nextEvents = tabEvents.map((ev) => {
    if (ev.id === target.id) {
      const nextBeat = roundBeats(ev.beat + deltaBeats);
      const nextDurBeats = roundBeats(ev.durationBeats - deltaBeats);
      return {
        ...ev,
        beat: nextBeat,
        timeSec: roundSec(ev.timeSec + deltaBeats * secPerBeat),
        durationBeats: nextDurBeats,
        durationSec: roundSec(nextDurBeats * secPerBeat),
      };
    }
    if (prev && ev.id === prev.id) {
      const nextDurBeats = roundBeats(ev.durationBeats + deltaBeats);
      return {
        ...ev,
        durationBeats: nextDurBeats,
        durationSec: roundSec(nextDurBeats * secPerBeat),
      };
    }
    return ev;
  });

  return finalizeEditedSong({ ...song, tabEvents: nextEvents });
}

/**
 * Delete a TabEvent and absorb its beat duration into the adjacent event in the same bar
 * so the bar's total beat count stays closed.
 */
export function deleteTabEvent(song: UkuSong, tabEventId: string): ScoreEditResult {
  const tabEvents = song.tabEvents ?? [];
  const target = tabEvents.find((e) => e.id === tabEventId);
  if (!target) {
    return { ok: false, error: '未找到要删除的四线谱事件。' };
  }

  if (tabEvents.length <= 1 && song.chords.length === 0) {
    return { ok: false, error: '曲谱至少需要保留 1 个有效事件，不能全部删除。' };
  }

  const sameBar = tabEvents
    .filter((e) => e.bar === target.bar)
    .sort((a, b) => a.beat - b.beat);
  const posInBar = sameBar.findIndex((e) => e.id === target.id);
  const prev = posInBar > 0 ? sameBar[posInBar - 1]! : null;
  const next = posInBar >= 0 && posInBar + 1 < sameBar.length ? sameBar[posInBar + 1]! : null;

  const nextEvents: TabEvent[] = [];
  for (const ev of tabEvents) {
    if (ev.id === target.id) continue;
    if (prev && ev.id === prev.id) {
      const durBeats = roundBeats(ev.durationBeats + target.durationBeats);
      nextEvents.push({
        ...ev,
        durationBeats: durBeats,
        durationSec: roundSec(ev.durationSec + target.durationSec),
      });
    } else if (!prev && next && ev.id === next.id) {
      const durBeats = roundBeats(ev.durationBeats + target.durationBeats);
      nextEvents.push({
        ...ev,
        beat: target.beat,
        timeSec: target.timeSec,
        durationBeats: durBeats,
        durationSec: roundSec(ev.durationSec + target.durationSec),
      });
    } else {
      nextEvents.push(ev);
    }
  }

  return finalizeEditedSong({ ...song, tabEvents: nextEvents });
}

/** Half-open time span (seconds) of the TAB events that belong to a chord event. */
function chordTabSpan(chord: ChordEvent): { readonly startSec: number; readonly endSec: number } {
  return {
    startSec: chord.timeSec - 1e-4,
    endSec: chord.timeSec + chord.durationSec - 1e-4,
  };
}

/**
 * The chord covering a TAB time span after an edit, and its library shape.
 * `voicing` is null when the 552-chord library does not know the chord.
 */
interface TabChordCover {
  readonly symbol: string;
  readonly voicing: UkuleleVoicing | null;
}

function coverForChord(chord: ChordEvent): TabChordCover {
  return {
    symbol: chord.symbol,
    voicing: getChordVoicingById(chord.voicingId) ?? getChordVoicing(chord.symbol) ?? null,
  };
}

/** Re-fret a strum (all four strings) or an arpeggio/pluck (each existing note) to a chord shape. */
function refretTabEvent(ev: TabEvent, voicing: UkuleleVoicing, tuning: TuningMode): TabNote[] {
  const isStrum = ev.technique === 'strum_down' || ev.technique === 'strum_up';
  if (isStrum) {
    return ([0, 1, 2, 3] as const).map((sIdx) => {
      const fret = voicing.frets[sIdx] ?? 0;
      return {
        stringIndex: sIdx,
        fret,
        midi: computeMidiForStringFret(sIdx, fret, tuning),
      };
    });
  }
  return ev.notes.map((n) => {
    const fret = voicing.frets[n.stringIndex] ?? 0;
    return {
      ...n,
      fret,
      midi: computeMidiForStringFret(n.stringIndex, fret, tuning),
    };
  });
}

/**
 * Keep the accompaniment TAB inside a chord's time span consistent with the chord covering it.
 * `cover` is the chord owning the span after the edit: the replacement, or the neighbour that
 * absorbed a removed chord. Without a cover the chord is gone, so strum songs drop the span's
 * accompaniment events while fingerstyle songs keep their melody notes and lose the stale label.
 * Events outside the span are returned as the same objects.
 */
function syncAccompanimentTabEvents(
  song: UkuSong,
  span: { readonly startSec: number; readonly endSec: number },
  cover: TabChordCover | null
): readonly TabEvent[] | undefined {
  const tabEvents = song.tabEvents;
  if (!tabEvents || tabEvents.length === 0) return tabEvents;

  const tuning = song.meta.tuning ?? 'high-g';
  const isFingerstyle = song.meta.playStyle === 'fingerstyle';
  const synced: TabEvent[] = [];

  for (const ev of tabEvents) {
    if (ev.timeSec < span.startSec || ev.timeSec >= span.endSec) {
      synced.push(ev);
      continue;
    }

    if (!cover) {
      if (isFingerstyle) {
        if (ev.chordSymbol === undefined) {
          synced.push(ev);
        } else {
          const { chordSymbol: _staleLabel, ...unlabeled } = ev;
          synced.push(unlabeled);
        }
      }
      continue;
    }

    const labelled = ev.chordSymbol !== undefined ? { ...ev, chordSymbol: cover.symbol } : ev;
    if (isFingerstyle || ev.technique === 'chuck' || cover.voicing === null) {
      // Melody notes and muted chucks keep their frets; an unknown chord has no shape to apply.
      synced.push(labelled);
    } else {
      synced.push({ ...ev, chordSymbol: cover.symbol, notes: refretTabEvent(ev, cover.voicing, tuning) });
    }
  }

  return synced;
}

/**
 * Edit a ChordEvent (replace chord symbol against the 552-chord library or remove event).
 */
export function editChordEvent(
  song: UkuSong,
  chordEventId: string,
  patch: ChordEventEditPatch
): ScoreEditResult {
  const idx = song.chords.findIndex((c) => c.id === chordEventId);
  if (idx < 0) {
    return { ok: false, error: '未找到要编辑的和弦事件。' };
  }

  const target = song.chords[idx]!;

  if (patch.remove) {
    if (song.chords.length <= 1 && (song.tabEvents?.length ?? 0) === 0) {
      return { ok: false, error: LAST_CHORD_REMOVE_ERROR };
    }
    const sameBar = song.chords
      .filter((c) => c.bar === target.bar)
      .sort((a, b) => a.beat - b.beat);
    const posInBar = sameBar.findIndex((c) => c.id === target.id);
    const prev = posInBar > 0 ? sameBar[posInBar - 1]! : null;
    const next = posInBar >= 0 && posInBar + 1 < sameBar.length ? sameBar[posInBar + 1]! : null;
    // The neighbour absorbing the slot (previous first) now owns its TAB events.
    const absorber = prev ?? next;

    const nextChords: ChordEvent[] = [];
    for (const c of song.chords) {
      if (c.id === target.id) continue;
      if (prev && c.id === prev.id) {
        nextChords.push({
          ...c,
          durationBeats: roundBeats(c.durationBeats + target.durationBeats),
          durationSec: roundSec(c.durationSec + target.durationSec),
        });
      } else if (!prev && next && c.id === next.id) {
        nextChords.push({
          ...c,
          beat: target.beat,
          timeSec: target.timeSec,
          durationBeats: roundBeats(c.durationBeats + target.durationBeats),
          durationSec: roundSec(c.durationSec + target.durationSec),
        });
      } else {
        nextChords.push(c);
      }
    }

    const nextTabEvents = syncAccompanimentTabEvents(
      song,
      chordTabSpan(target),
      absorber ? coverForChord(absorber) : null
    );
    if (nextChords.length === 0 && (nextTabEvents?.length ?? 0) === 0) {
      return { ok: false, error: LAST_CHORD_REMOVE_ERROR };
    }

    return finalizeEditedSong({
      ...song,
      chords: nextChords,
      ...(nextTabEvents !== undefined ? { tabEvents: nextTabEvents } : {}),
    });
  }

  if (patch.symbol !== undefined) {
    const trimmed = patch.symbol.trim();
    const voicing = getChordVoicing(trimmed);
    if (!voicing) {
      return {
        ok: false,
        error: `552 和弦库未收录「${trimmed || '空'}」，请选择有效和弦名称。`,
      };
    }

    const nextChords = song.chords.map((c, i) =>
      i === idx
        ? {
            ...c,
            symbol: voicing.symbol,
            voicingId: voicing.id,
          }
        : c
    );

    const nextTabEvents = syncAccompanimentTabEvents(song, chordTabSpan(target), {
      symbol: voicing.symbol,
      voicing,
    });

    return finalizeEditedSong({
      ...song,
      chords: nextChords,
      ...(nextTabEvents !== undefined ? { tabEvents: nextTabEvents } : {}),
    });
  }

  return { ok: true, song, health: evaluateScoreHealth(song) };
}

/**
 * Safely clone a read-only builtin song into an editable user-owned custom copy
 * without mutating the source STARTER_SONGS object.
 */
export function cloneSongAsEditableCopy(song: UkuSong): UkuSong {
  const cloned: UkuSong = JSON.parse(JSON.stringify(song)) as UkuSong;
  const suffix = '（自建微调版）';
  const title = cloned.meta.title.endsWith(suffix)
    ? cloned.meta.title
    : `${cloned.meta.title}${suffix}`;

  return {
    ...cloned,
    id: `custom-edit-${song.id}-${Date.now()}`,
    meta: {
      ...cloned.meta,
      title,
      source: 'custom',
    },
  };
}

/**
 * Pure Canvas hit-picker for 4-string TAB notes.
 * `targetTabRow` is 0..3 top-to-bottom (0 = A/str3, 1 = E/str2, 2 = C/str1, 3 = G/str0).
 */
export function pickTabNoteAtTimeAndRow(
  events: readonly TabEvent[],
  targetTimeSec: number,
  targetTabRow: number,
  maxDeltaSec = 0.35
): { readonly event: TabEvent; readonly noteIndex: number } | null {
  if (events.length === 0 || !Number.isFinite(targetTimeSec)) return null;

  let bestEv: TabEvent | null = null;
  let bestDelta = Infinity;
  for (const ev of events) {
    const d = Math.abs(ev.timeSec - targetTimeSec);
    if (d < bestDelta && d <= maxDeltaSec) {
      bestDelta = d;
      bestEv = ev;
    }
  }
  if (!bestEv || bestEv.notes.length === 0) return null;

  const targetStringIndex = Math.max(0, Math.min(3, 3 - Math.round(targetTabRow)));
  let bestNoteIdx = 0;
  let bestStringDist = Infinity;
  bestEv.notes.forEach((n, idx) => {
    const dist = Math.abs(n.stringIndex - targetStringIndex);
    if (dist < bestStringDist) {
      bestStringDist = dist;
      bestNoteIdx = idx;
    }
  });

  return { event: bestEv, noteIndex: bestNoteIdx };
}

/**
 * Pure Canvas hit-picker for ChordEvents.
 * Prefers the chord spanning `targetTimeSec`; otherwise picks the nearest chord within `maxDeltaSec`.
 */
export function pickChordEventAtTime(
  chords: readonly ChordEvent[],
  targetTimeSec: number,
  maxDeltaSec = 0.5
): ChordEvent | null {
  if (chords.length === 0 || !Number.isFinite(targetTimeSec)) return null;

  for (const c of chords) {
    if (targetTimeSec >= c.timeSec && targetTimeSec < c.timeSec + c.durationSec) {
      return c;
    }
  }

  let best: ChordEvent | null = null;
  let bestDelta = Infinity;
  for (const c of chords) {
    const d = Math.abs(c.timeSec - targetTimeSec);
    if (d < bestDelta && d <= maxDeltaSec) {
      bestDelta = d;
      best = c;
    }
  }
  return best;
}
