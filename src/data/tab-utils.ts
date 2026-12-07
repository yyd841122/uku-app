/**
 * V1.1 Tablature & Beat-Synced Lyric utilities.
 */

import type {
  ChordEvent,
  LyricBeatEvent,
  RightHandFinger,
  TabEvent,
  TabNote,
  TimeSignature,
  TuningMode,
  UkuSong,
} from '../contracts';
import { getChordVoicing, getChordVoicingById, UKULELE_OPEN_MIDI } from './chords-db';
import { getStrumPattern } from './strum-patterns';

const ARPEGGIO_STRINGS: readonly (0 | 1 | 2 | 3)[] = [1, 2, 3, 2, 0, 2, 3, 2];

const STRING_TO_FINGER: Readonly<Record<0 | 1 | 2 | 3, RightHandFinger>> = {
  0: 'p',
  1: 'i',
  2: 'm',
  3: 'a',
};

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Maps internal G-C-E-A stringIndex (0=G, 1=C, 2=E, 3=A) to
 * standard ukulele tab row (top-to-bottom: 0=A, 1=E, 2=C, 3=G).
 */
export function stringIndexToTabRow(stringIndex: 0 | 1 | 2 | 3): 0 | 1 | 2 | 3 {
  return (3 - stringIndex) as 0 | 1 | 2 | 3;
}

/**
 * Computes MIDI pitch for a ukulele string + fret (returns 0 for muted/chuck fret < 0).
 */
export function tabNoteToMidi(
  stringIndex: 0 | 1 | 2 | 3,
  fret: number,
  tuning: TuningMode = 'high-g'
): number {
  if (fret < 0) return 0;
  return UKULELE_OPEN_MIDI[tuning][stringIndex] + fret;
}

/**
 * Derive 4-string tablature events from a song's chord events and strum patterns.
 * - Normal `D`/`U` steps: all non-muted strings of the voicing (`strum_down` / `strum_up`).
 * - Chuck `X` steps: 4 muted strings (`fret: -1, midi: 0`, `technique: 'chuck'`).
 * - `arpeggio-4-4`: single-string plucks across [1, 2, 3, 2, 0, 2, 3, 2] with p/i/m/a finger tags.
 */
export function deriveTabEventsFromSong(song: UkuSong): TabEvent[] {
  const secPerBeat = 60 / song.meta.bpm;
  const tuning = song.meta.tuning ?? 'high-g';
  const beatsPerBar = song.meta.timeSignature.beatsPerBar;
  const events: TabEvent[] = [];

  for (const chord of song.chords) {
    const voicing =
      getChordVoicingById(chord.voicingId) ?? getChordVoicing(chord.symbol);
    const frets: readonly [number, number, number, number] =
      voicing?.frets ?? [0, 0, 0, 3];
    const pattern = getStrumPattern(chord.strumPatternId);
    const activeSteps =
      pattern?.steps.filter(
        (s) => s.direction !== '-' && s.beatOffset < chord.durationBeats
      ) ?? [{ subdivisionIndex: 0, beatOffset: 0, direction: 'D' as const, accent: true }];

    const isArpeggio = chord.strumPatternId === 'arpeggio-4-4';

    for (let i = 0; i < activeSteps.length; i++) {
      const step = activeSteps[i]!;
      const nextStep = activeSteps[i + 1];
      const durationBeats = nextStep
        ? Math.max(0.25, nextStep.beatOffset - step.beatOffset)
        : Math.max(0.25, chord.durationBeats - step.beatOffset);

      const rawBeat = chord.beat + step.beatOffset;
      const extraBars = Math.floor((rawBeat - 1) / beatsPerBar);
      const bar = chord.bar + extraBars;
      const beat = Math.round((rawBeat - extraBars * beatsPerBar) * 1000) / 1000;
      const timeSec = chord.timeSec + step.beatOffset * secPerBeat;
      const durationSec = durationBeats * secPerBeat;

      if (isArpeggio) {
        const stringIndex = ARPEGGIO_STRINGS[i % ARPEGGIO_STRINGS.length]!;
        const fret = frets[stringIndex]!;
        const safeFret = fret < 0 ? 0 : fret;
        const note: TabNote = {
          stringIndex,
          fret: safeFret,
          midi: tabNoteToMidi(stringIndex, safeFret, tuning),
          finger: STRING_TO_FINGER[stringIndex],
        };
        events.push({
          id: `${chord.id}-tab-${i + 1}`,
          sectionId: chord.sectionId,
          bar,
          beat,
          timeSec,
          durationBeats,
          durationSec,
          notes: [note],
          technique: 'pluck',
          chordSymbol: chord.symbol,
          scorable: true,
        });
        continue;
      }

      if (step.direction === 'X') {
        const mutedNotes: TabNote[] = ([0, 1, 2, 3] as const).map((stringIndex) => ({
          stringIndex,
          fret: -1,
          midi: 0,
        }));
        events.push({
          id: `${chord.id}-tab-${i + 1}`,
          sectionId: chord.sectionId,
          bar,
          beat,
          timeSec,
          durationBeats,
          durationSec,
          notes: mutedNotes,
          technique: 'chuck',
          chordSymbol: chord.symbol,
          scorable: false,
        });
        continue;
      }

      const notes: TabNote[] = [];
      for (const stringIndex of [0, 1, 2, 3] as const) {
        const fret = frets[stringIndex]!;
        if (fret < 0) continue;
        notes.push({
          stringIndex,
          fret,
          midi: tabNoteToMidi(stringIndex, fret, tuning),
        });
      }

      events.push({
        id: `${chord.id}-tab-${i + 1}`,
        sectionId: chord.sectionId,
        bar,
        beat,
        timeSec,
        durationBeats,
        durationSec,
        notes,
        technique: step.direction === 'U' ? 'strum_up' : 'strum_down',
        chordSymbol: chord.symbol,
        scorable: true,
      });
    }
  }

  events.sort((a, b) => a.timeSec - b.timeSec);
  return events;
}

export function getSongTabEvents(song: UkuSong): readonly TabEvent[] {
  if (song.tabEvents && song.tabEvents.length > 0) {
    return song.tabEvents;
  }
  return deriveTabEventsFromSong(song);
}

function tokenizeLyricAuto(raw: string, durationBeats: number): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const targetSlots = Math.max(1, Math.round(durationBeats));

  if (CJK_RE.test(trimmed)) {
    // Split on spaces first if present; then balance CJK phrases into 1-2 char chunks
    const groups = trimmed.split(/\s+/).filter(Boolean);
    const units: string[] = [];
    for (const g of groups) {
      if (!CJK_RE.test(g)) {
        units.push(g);
      } else {
        for (const ch of Array.from(g)) {
          units.push(ch);
        }
      }
    }

    if (units.length <= targetSlots) {
      return units;
    }

    // Group into targetSlots balanced chunks (typically 1-2 chars per beat)
    const chunks: string[] = [];
    const baseSize = Math.floor(units.length / targetSlots);
    const extra = units.length % targetSlots;
    let cursor = 0;
    for (let i = 0; i < targetSlots; i++) {
      const size = baseSize + (i < extra ? 1 : 0);
      if (size <= 0) continue;
      chunks.push(units.slice(cursor, cursor + size).join(''));
      cursor += size;
    }
    return chunks;
  }

  // English / Latin: split by words and group if more words than half-beat slots
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return words;
  const maxSlots = Math.max(1, Math.round(durationBeats * 2));
  if (words.length <= maxSlots) {
    return words;
  }

  const chunks: string[] = [];
  const baseSize = Math.floor(words.length / targetSlots);
  const extra = words.length % targetSlots;
  let cursor = 0;
  for (let i = 0; i < targetSlots; i++) {
    const size = baseSize + (i < extra ? 1 : 0);
    if (size <= 0) continue;
    chunks.push(words.slice(cursor, cursor + size).join(' '));
    cursor += size;
  }
  return chunks;
}

/**
 * Derive beat-positioned `LyricBeatEvent` tokens from chord events.
 * Supports explicit `|` or `/` beat delimiters in `chord.lyric`, or auto-tokenizes
 * English words / CJK characters into balanced beat-aligned chunks.
 */
export function deriveBeatSyncedLyrics(
  chords: readonly ChordEvent[],
  bpm: number,
  timeSignature: TimeSignature
): LyricBeatEvent[] {
  const secPerBeat = 60 / bpm;
  const beatsPerBar = timeSignature.beatsPerBar;
  const result: LyricBeatEvent[] = [];

  for (const chord of chords) {
    const raw = chord.lyric?.trim();
    if (!raw) continue;

    const hasExplicitDelimiter = /[|/]/.test(raw);
    const segments: { text: string; offsetBeats: number; durationBeats: number }[] = [];

    if (hasExplicitDelimiter) {
      const parts = raw.split(/[|/]/);
      const slotCount = Math.max(1, parts.length);
      const slotBeats = chord.durationBeats / slotCount;
      for (let i = 0; i < parts.length; i++) {
        const text = parts[i]!.trim();
        if (!text) continue;
        segments.push({
          text,
          offsetBeats: i * slotBeats,
          durationBeats: slotBeats,
        });
      }
    } else {
      const tokens = tokenizeLyricAuto(raw, chord.durationBeats);
      if (tokens.length === 0) continue;
      const rawStep = chord.durationBeats / tokens.length;
      // Snap to clean half-beat increments when possible
      const slotBeats =
        rawStep >= 0.5 ? Math.round(rawStep * 2) / 2 : rawStep;
      for (let i = 0; i < tokens.length; i++) {
        const offsetBeats = Math.min(
          chord.durationBeats - 0.1,
          i * slotBeats
        );
        const nextOffset =
          i + 1 < tokens.length
            ? Math.min(chord.durationBeats, (i + 1) * slotBeats)
            : chord.durationBeats;
        segments.push({
          text: tokens[i]!,
          offsetBeats,
          durationBeats: Math.max(0.25, nextOffset - offsetBeats),
        });
      }
    }

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const rawBeat = chord.beat + seg.offsetBeats;
      const extraBars = Math.floor((rawBeat - 1) / beatsPerBar);
      const bar = chord.bar + extraBars;
      const beat = Math.round((rawBeat - extraBars * beatsPerBar) * 1000) / 1000;
      const timeSec = chord.timeSec + seg.offsetBeats * secPerBeat;
      const durationSec = seg.durationBeats * secPerBeat;

      result.push({
        id: `${chord.id}-lyr-${i + 1}`,
        sectionId: chord.sectionId,
        bar,
        beat,
        timeSec,
        durationBeats: seg.durationBeats,
        durationSec,
        text: seg.text,
        chordEventId: chord.id,
      });
    }
  }

  result.sort((a, b) => a.timeSec - b.timeSec);
  return result;
}

export function getSongLyrics(song: UkuSong): readonly LyricBeatEvent[] {
  if (song.lyrics && song.lyrics.length > 0) {
    return song.lyrics;
  }
  return deriveBeatSyncedLyrics(song.chords, song.meta.bpm, song.meta.timeSignature);
}
