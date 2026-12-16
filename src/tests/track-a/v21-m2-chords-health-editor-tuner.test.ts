import { describe, expect, it } from 'vitest';
import type { TabEvent, TabNote, TunerReading, UkuSong } from '../../contracts';
import {
  CHORD_SYMBOL_COUNT,
  CHORDS_DB,
  COMMON_CHORD_SYMBOLS,
  CORE_CHORDS_DB,
  getAllVoicingsForSymbol,
  getChordVoicing,
  getChordVoicingById,
  getUniqueChordSymbols,
  voicingToMidiNotes,
} from '../../data/chords-db';
import rawChordsDbJson from '../../data/chords-db-ukulele.json';
import { CURATED_CHORD_TIPS, getChordTip } from '../../data/chord-tips';
import {
  analyzeTunerFrame,
  clampA4Hz,
  frequencyToNoteInfo,
  getUkuleleStrings,
  MedianPitchFilter,
} from '../../engine/mic/tuner-mpm';
import {
  cloneSongAsEditableCopy,
  computeMidiForStringFret,
  deleteTabEvent,
  editChordEvent,
  editTabNote,
  getTabEventNudgeLimits,
  nudgeTabEventBeat,
  pickChordEventAtTime,
  pickTabNoteAtTimeAndRow,
} from '../../engine/score/score-editor';
import { evaluateScoreHealth } from '../../engine/score/score-health';
import { getSavedTunerA4Hz, saveTunerA4Hz } from '../../storage/practice-db';

function makeEditableSong(): UkuSong {
  const tabEvents: TabEvent[] = [
    {
      id: 't1',
      sectionId: 'sec-1',
      bar: 1,
      beat: 1,
      timeSec: 0,
      durationBeats: 2,
      durationSec: 1,
      notes: [
        { stringIndex: 3, fret: 3, midi: 72 },
        { stringIndex: 2, fret: 0, midi: 64 },
      ],
      technique: 'pluck',
      chordSymbol: 'C',
      scorable: true,
    },
    {
      id: 't2',
      sectionId: 'sec-1',
      bar: 1,
      beat: 3,
      timeSec: 1,
      durationBeats: 2,
      durationSec: 1,
      notes: [{ stringIndex: 1, fret: 0, midi: 60 }],
      technique: 'pluck',
      chordSymbol: 'C',
      scorable: true,
    },
  ];

  return {
    id: 'm2-test-song',
    meta: {
      title: 'M2 Health & Editor Song',
      artist: 'Legion',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 4,
      difficulty: 'beginner',
      playStyle: 'fingerstyle',
      source: 'builtin',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'Section 1',
        startBar: 1,
        endBar: 2,
        startTimeSec: 0,
        endTimeSec: 4,
      },
    ],
    beatGrid: [],
    chords: [
      {
        id: 'c1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 4,
        durationSec: 2,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'island',
      },
      {
        id: 'c2',
        sectionId: 'sec-1',
        bar: 2,
        beat: 1,
        timeSec: 2,
        durationBeats: 4,
        durationSec: 2,
        symbol: 'G',
        voicingId: 'G-open',
        strumPatternId: 'island',
      },
    ],
    tabEvents,
    tracks: { ukuleleRefNotes: [] },
  };
}

function makeReading(hz: number, timestampMs: number, clarity = 0.95): TunerReading {
  return {
    frequencyHz: hz,
    clarity,
    rms: hz > 0 ? 0.1 : 0.001,
    noteName: hz > 0 ? 'A4' : '--',
    centsOffset: 0,
    targetStringIndex: hz > 0 ? 3 : null,
    targetStringName: hz > 0 ? 'A4' : null,
    inTune: false,
    timestampMs,
  };
}

const C_FRETS = [0, 0, 0, 3] as const; // -> MIDI [67, 60, 64, 72]
const G_FRETS = [0, 2, 3, 2] as const; // -> MIDI [67, 62, 67, 71]
const AM_FRETS = [2, 0, 0, 0] as const; // -> MIDI [69, 60, 64, 69]
const MUTED_FRETS = [-1, -1, -1, -1] as const; // chuck (×)

function strumNotesFor(frets: readonly number[]): TabNote[] {
  return frets.map((fret, stringIndex) => ({
    stringIndex: stringIndex as 0 | 1 | 2 | 3,
    fret,
    midi: computeMidiForStringFret(stringIndex as 0 | 1 | 2 | 3, fret),
  }));
}

/**
 * Strum song with explicit TAB events: bar 1 = C | G (two chords), bar 2 = Am (a single chord).
 * TAB: ss-1/ss-2 under C, ss-3 (strum) + ss-4 (chuck) under G, ss-5/ss-6 under Am.
 */
function makeStrumSongFixture(): UkuSong {
  const tabEvent = (
    id: string,
    bar: number,
    beat: number,
    timeSec: number,
    durationBeats: number,
    technique: TabEvent['technique'],
    frets: readonly number[],
    chordSymbol: string
  ): TabEvent => ({
    id,
    sectionId: 'sec-1',
    bar,
    beat,
    timeSec,
    durationBeats,
    durationSec: durationBeats * 0.5,
    notes: strumNotesFor(frets),
    technique,
    chordSymbol,
    scorable: true,
  });

  return {
    id: 'm2-strum-song',
    meta: {
      title: 'M2 Strum Song',
      artist: 'Legion',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 4,
      difficulty: 'beginner',
      playStyle: 'strum',
      source: 'builtin',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'Section 1',
        startBar: 1,
        endBar: 2,
        startTimeSec: 0,
        endTimeSec: 4,
      },
    ],
    beatGrid: [],
    chords: [
      {
        id: 'sc-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 2,
        durationSec: 1,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'island',
      },
      {
        id: 'sc-2',
        sectionId: 'sec-1',
        bar: 1,
        beat: 3,
        timeSec: 1,
        durationBeats: 2,
        durationSec: 1,
        symbol: 'G',
        voicingId: 'G-open',
        strumPatternId: 'island',
      },
      {
        id: 'sc-3',
        sectionId: 'sec-1',
        bar: 2,
        beat: 1,
        timeSec: 2,
        durationBeats: 4,
        durationSec: 2,
        symbol: 'Am',
        voicingId: 'Am-open',
        strumPatternId: 'island',
      },
    ],
    tabEvents: [
      tabEvent('ss-1', 1, 1, 0, 1, 'strum_down', C_FRETS, 'C'),
      tabEvent('ss-2', 1, 2, 0.5, 1, 'strum_up', C_FRETS, 'C'),
      tabEvent('ss-3', 1, 3, 1, 1, 'strum_down', G_FRETS, 'G'),
      tabEvent('ss-4', 1, 4, 1.5, 1, 'chuck', MUTED_FRETS, 'G'),
      tabEvent('ss-5', 2, 1, 2, 2, 'strum_down', AM_FRETS, 'Am'),
      tabEvent('ss-6', 2, 3, 3, 2, 'strum_up', AM_FRETS, 'Am'),
    ],
    tracks: { ukuleleRefNotes: [] },
  };
}

describe('V2.1 M2 Track A — H5 552 Chords-DB & 25 Curated Chord Tips', () => {
  it('loads >= 550 unique chords and >= 2,000 voicings, preserves all 39 legacy IDs, and matches chords-db MIDI 100%', () => {
    expect(CHORD_SYMBOL_COUNT).toBeGreaterThanOrEqual(550);
    expect(getUniqueChordSymbols().length).toBe(CHORD_SYMBOL_COUNT);
    expect(CHORDS_DB.length).toBeGreaterThanOrEqual(2000);

    // All 39 legacy CORE_CHORDS_DB IDs remain intact at the head of CHORDS_DB
    expect(CORE_CHORDS_DB.length).toBeGreaterThanOrEqual(39);
    for (let i = 0; i < CORE_CHORDS_DB.length; i++) {
      const legacy = CORE_CHORDS_DB[i]!;
      expect(CHORDS_DB[i]?.id).toBe(legacy.id);
      expect(getChordVoicingById(legacy.id)?.id).toBe(legacy.id);
    }

    // Exhaustive verification: every single position in chords-db-ukulele.json matches its MIDI array
    const raw = rawChordsDbJson as unknown as {
      chords: Record<
        string,
        Array<{
          key: string;
          suffix: string;
          positions: Array<{
            frets: number[];
            baseFret: number;
            midi: number[];
          }>;
        }>
      >;
    };

    let checkedPositions = 0;
    for (const entries of Object.values(raw.chords)) {
      for (const entry of entries) {
        const mappedSuffix =
          entry.suffix === 'major' ? '' : entry.suffix === 'minor' ? 'm' : entry.suffix;
        const symbol =
          mappedSuffix.startsWith('b') && entry.key.length === 1
            ? `${entry.key}(${mappedSuffix})`
            : `${entry.key}${mappedSuffix}`;
        const voicings = getAllVoicingsForSymbol(symbol);
        expect(voicings.length, `Missing voicings for ${symbol}`).toBeGreaterThan(0);

        for (const pos of entry.positions) {
          const offset = pos.baseFret > 1 ? pos.baseFret - 1 : 0;
          const expectedAbsFrets = pos.frets.map((f) => (f > 0 ? f + offset : f));
          const matched = voicings.find(
            (v) =>
              v.frets[0] === expectedAbsFrets[0] &&
              v.frets[1] === expectedAbsFrets[1] &&
              v.frets[2] === expectedAbsFrets[2] &&
              v.frets[3] === expectedAbsFrets[3]
          );
          expect(
            matched,
            `Missing absolute voicing ${expectedAbsFrets.join(',')} for ${symbol}`
          ).toBeDefined();
          expect(voicingToMidiNotes(matched!, 'high-g')).toEqual(pos.midi);
          checkedPositions += 1;
        }
      }
    }
    expect(checkedPositions).toBeGreaterThanOrEqual(2100);

    // Bidirectional enharmonic lookup
    expect(getChordVoicing('F#m')).toBeDefined();
    expect(getChordVoicing('Gbm')).toBeDefined();
    expect(getChordVoicing('C#')).toBeDefined();
    expect(getChordVoicing('Db')).toBeDefined();
    expect(getChordVoicing('F#7')).toBeDefined();
    expect(getChordVoicing('Gb7')).toBeDefined();
    expect(getChordVoicing('C#m')).toBeDefined();
    expect(getChordVoicing('Dbm')).toBeDefined();
    expect(getAllVoicingsForSymbol('F#m').length).toBeGreaterThan(1);
  });

  it('covers all 25 common chords with curated pitfall tips and generates tips for long-tail/barre chords', () => {
    expect(COMMON_CHORD_SYMBOLS.length).toBe(25);
    for (const sym of COMMON_CHORD_SYMBOLS) {
      expect(CURATED_CHORD_TIPS[sym]).toBeDefined();
      const tip = getChordTip(sym);
      expect(tip.howTo.length).toBeGreaterThan(5);
      expect(tip.pitfall.length).toBeGreaterThan(5);
    }

    const rareVoicing = getChordVoicing('Dbm7b5');
    expect(rareVoicing).toBeDefined();
    const rareTip = getChordTip('Dbm7b5', rareVoicing);
    expect(rareTip.howTo.length).toBeGreaterThan(5);
    expect(rareTip.pitfall.length).toBeGreaterThan(5);

    const barrePos = getChordVoicingById('C-pos3')!;
    const barreTip = getChordTip('C', barrePos);
    expect(barreTip.howTo).toContain('横按');
    expect(barreTip.howTo).toContain('第 3 品');
  });
});

describe('V2.1 M2 Track A — H4 Score Health Gate & Lightweight Score Editor', () => {
  it('classifies songs into ready, needs_tuning, and insufficient accurately', () => {
    const healthy = makeEditableSong();
    const readyReport = evaluateScoreHealth(healthy);
    expect(readyReport.status).toBe('ready');
    expect(readyReport.fatalCount).toBe(0);
    expect(readyReport.warningCount).toBe(0);

    // Needs tuning: unknown chord + beat mismatch + out-of-range fret + same-string collision + extreme BPM
    const messy: UkuSong = {
      ...healthy,
      meta: { ...healthy.meta, bpm: 240 },
      chords: [
        { ...healthy.chords[0]!, symbol: 'Zzz99', durationBeats: 2 },
        healthy.chords[1]!,
      ],
      tabEvents: [
        {
          ...healthy.tabEvents![0]!,
          notes: [
            { stringIndex: 3, fret: 22, midi: 91 },
            { stringIndex: 3, fret: 5, midi: 74 },
          ],
        },
        healthy.tabEvents![1]!,
      ],
    };
    const tuningReport = evaluateScoreHealth(messy);
    expect(tuningReport.status).toBe('needs_tuning');
    expect(tuningReport.warningCount).toBeGreaterThanOrEqual(4);
    expect(tuningReport.issues.some((i) => i.category === 'chord')).toBe(true);
    expect(tuningReport.issues.some((i) => i.category === 'rhythm')).toBe(true);
    expect(tuningReport.issues.some((i) => i.category === 'tab')).toBe(true);
    expect(tuningReport.issues.some((i) => i.category === 'tempo')).toBe(true);

    // Insufficient: empty song with duration 0
    const empty: UkuSong = {
      ...healthy,
      meta: { ...healthy.meta, durationSec: 0 },
      chords: [],
      tabEvents: [],
    };
    const insuffReport = evaluateScoreHealth(empty);
    expect(insuffReport.status).toBe('insufficient');
    expect(insuffReport.fatalCount).toBeGreaterThanOrEqual(2);
  });

  it('edits tab notes, blocks collisions/bounds, nudges beats preserving closure, deletes with absorption, edits chords, and clones safely', () => {
    const original = makeEditableSong();

    // 1. Edit fret -> recomputes MIDI (A4=69 + 5 = 74) and refreshes ukuleleRefNotes
    const fretRes = editTabNote(original, 't1', 0, { fret: 5 });
    expect(fretRes.ok).toBe(true);
    if (!fretRes.ok) return;
    expect(fretRes.song.tabEvents![0]!.notes[0]!.midi).toBe(74);
    expect(fretRes.song.tracks.ukuleleRefNotes.some((n) => n.midi === 74)).toBe(true);
    // Original object untouched
    expect(original.tabEvents![0]!.notes[0]!.fret).toBe(3);

    // 2. Reject same-string collision & out-of-range fret
    const collisionRes = editTabNote(original, 't1', 0, { stringIndex: 2 });
    expect(collisionRes.ok).toBe(false);
    if (!collisionRes.ok) expect(collisionRes.error).toContain('同一拍内');

    const badFretRes = editTabNote(original, 't1', 0, { fret: 20 });
    expect(badFretRes.ok).toBe(false);

    // 3. Nudge beat of t2 (+0.25 beats) -> t1 grows to 2.25, t2 shrinks to 1.75 (bar stays 4.0!)
    const limits = getTabEventNudgeLimits(original, 't2');
    expect(limits.canNudgeLeft).toBe(true);
    expect(limits.canNudgeRight).toBe(true);

    const nudgeRes = nudgeTabEventBeat(original, 't2', 0.25);
    expect(nudgeRes.ok).toBe(true);
    if (!nudgeRes.ok) return;
    const nT1 = nudgeRes.song.tabEvents!.find((e) => e.id === 't1')!;
    const nT2 = nudgeRes.song.tabEvents!.find((e) => e.id === 't2')!;
    expect(nT1.durationBeats).toBe(2.25);
    expect(nT2.beat).toBe(3.25);
    expect(nT2.durationBeats).toBe(1.75);
    expect(nT1.durationBeats + nT2.durationBeats).toBe(4);
    expect(nudgeRes.health.status).toBe('ready');

    // Reject nudging t1 past bar start
    const badNudge = nudgeTabEventBeat(original, 't1', -0.25);
    expect(badNudge.ok).toBe(false);

    // 4. Delete t2 -> t1 absorbs durationBeats to 4.0
    const delRes = deleteTabEvent(original, 't2');
    expect(delRes.ok).toBe(true);
    if (!delRes.ok) return;
    expect(delRes.song.tabEvents!.length).toBe(1);
    expect(delRes.song.tabEvents![0]!.durationBeats).toBe(4);
    expect(delRes.health.status).toBe('ready');

    // 5. Edit chord event against 552 library + reject unknown symbol
    const chordRes = editChordEvent(original, 'c2', { symbol: 'Abmaj7' });
    expect(chordRes.ok).toBe(true);
    if (!chordRes.ok) return;
    expect(chordRes.song.chords[1]!.symbol).toBe('Abmaj7');
    expect(chordRes.song.chords[1]!.voicingId).toBe(getChordVoicing('Abmaj7')!.id);

    const badChordRes = editChordEvent(original, 'c2', { symbol: 'NotAChord' });
    expect(badChordRes.ok).toBe(false);

    // 6. Clone builtin song safely
    const cloned = cloneSongAsEditableCopy(original);
    expect(cloned.id).not.toBe(original.id);
    expect(cloned.meta.source).toBe('custom');
    expect(cloned.meta.title).toContain('自建微调版');
    expect(original.meta.source).toBe('builtin');

    // 7. Pure Canvas hit-picking
    const pickedTab = pickTabNoteAtTimeAndRow(original.tabEvents!, 0.05, 0); // row 0 = A (stringIndex 3)
    expect(pickedTab?.event.id).toBe('t1');
    expect(pickedTab?.noteIndex).toBe(0);

    const pickedChord = pickChordEventAtTime(original.chords, 2.5);
    expect(pickedChord?.id).toBe('c2');
  });

  it('anchors the first tab event of a bar so nudging can never break bar beat closure', () => {
    const original = makeEditableSong();

    // Bar 1 opens with t1: no previous slot can absorb a gap, so both directions are locked
    const firstLimits = getTabEventNudgeLimits(original, 't1');
    expect(firstLimits).toEqual({
      minDeltaBeats: 0,
      maxDeltaBeats: 0,
      canNudgeLeft: false,
      canNudgeRight: false,
    });

    // Regression (Posca R2 #3): a right nudge used to shrink bar 1 from 4.0 to 3.75 beats
    const nudgeRight = nudgeTabEventBeat(original, 't1', 0.25);
    expect(nudgeRight.ok).toBe(false);
    if (!nudgeRight.ok) expect(nudgeRight.error).toContain('无法继续微移');
    const nudgeLeft = nudgeTabEventBeat(original, 't1', -0.25);
    expect(nudgeLeft.ok).toBe(false);

    // Later events in the same bar keep both directions (t2 follows t1)
    const laterLimits = getTabEventNudgeLimits(original, 't2');
    expect(laterLimits.canNudgeLeft).toBe(true);
    expect(laterLimits.canNudgeRight).toBe(true);

    // Same rule when the bar opens with a rest (first event not on beat 1)
    const restSong: UkuSong = {
      ...original,
      tabEvents: [
        {
          ...original.tabEvents![0]!,
          id: 'r1',
          bar: 2,
          beat: 2,
          timeSec: 2.5,
          durationBeats: 3,
          durationSec: 1.5,
        },
      ],
    };
    expect(getTabEventNudgeLimits(restSong, 'r1')).toEqual({
      minDeltaBeats: 0,
      maxDeltaBeats: 0,
      canNudgeLeft: false,
      canNudgeRight: false,
    });
    expect(nudgeTabEventBeat(restSong, 'r1', 0.25).ok).toBe(false);
    expect(nudgeTabEventBeat(restSong, 'r1', -0.25).ok).toBe(false);

    // Unknown id stays a hard "no"
    expect(getTabEventNudgeLimits(original, 'nope')).toEqual({
      minDeltaBeats: 0,
      maxDeltaBeats: 0,
      canNudgeLeft: false,
      canNudgeRight: false,
    });
  });

  it('syncs strum tabEvents notes, chordSymbol, and ukuleleRefNotes when editChordEvent replaces a chord', () => {
    const strumSong: UkuSong = {
      ...makeEditableSong(),
      meta: { ...makeEditableSong().meta, playStyle: 'strum' },
      tabEvents: [
        {
          id: 'st-1',
          sectionId: 'sec-1',
          bar: 1,
          beat: 1,
          timeSec: 0,
          durationBeats: 2,
          durationSec: 1,
          notes: [
            { stringIndex: 0, fret: 0, midi: 67 },
            { stringIndex: 1, fret: 0, midi: 60 },
            { stringIndex: 2, fret: 0, midi: 64 },
            { stringIndex: 3, fret: 3, midi: 72 },
          ],
          technique: 'strum_down',
          chordSymbol: 'C',
          scorable: true,
        },
        {
          id: 'st-2',
          sectionId: 'sec-1',
          bar: 1,
          beat: 3,
          timeSec: 1,
          durationBeats: 2,
          durationSec: 1,
          notes: [
            { stringIndex: 0, fret: 0, midi: 67 },
            { stringIndex: 1, fret: 0, midi: 60 },
            { stringIndex: 2, fret: 0, midi: 64 },
            { stringIndex: 3, fret: 3, midi: 72 },
          ],
          technique: 'strum_up',
          chordSymbol: 'C',
          scorable: true,
        },
        {
          id: 'st-3',
          sectionId: 'sec-1',
          bar: 2,
          beat: 1,
          timeSec: 2,
          durationBeats: 4,
          durationSec: 2,
          notes: [
            { stringIndex: 0, fret: 0, midi: 67 },
            { stringIndex: 1, fret: 2, midi: 62 },
            { stringIndex: 2, fret: 3, midi: 67 },
            { stringIndex: 3, fret: 2, midi: 71 },
          ],
          technique: 'strum_down',
          chordSymbol: 'G',
          scorable: true,
        },
      ],
    };

    // Replace bar 1 chord C ([0,0,0,3]) with F ([2,0,1,0] -> MIDI [69,60,65,69])
    const res = editChordEvent(strumSong, 'c1', { symbol: 'F' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const bar1Ev1 = res.song.tabEvents!.find((e) => e.id === 'st-1')!;
    const bar1Ev2 = res.song.tabEvents!.find((e) => e.id === 'st-2')!;
    const bar2Ev = res.song.tabEvents!.find((e) => e.id === 'st-3')!;

    expect(bar1Ev1.chordSymbol).toBe('F');
    expect(bar1Ev1.notes.map((n) => n.fret)).toEqual([2, 0, 1, 0]);
    expect(bar1Ev1.notes.map((n) => n.midi)).toEqual([69, 60, 65, 69]);
    expect(bar1Ev2.chordSymbol).toBe('F');
    expect(bar1Ev2.notes.map((n) => n.fret)).toEqual([2, 0, 1, 0]);
    // Bar 2 G chord tabEvent remains untouched
    expect(bar2Ev.chordSymbol).toBe('G');
    expect(bar2Ev.notes.map((n) => n.fret)).toEqual([0, 2, 3, 2]);
    // Rebuilt ukuleleRefNotes in bar 1 now contain F4 (MIDI 65) and no C5 (MIDI 72)
    const bar1RefMidis = res.song.tracks.ukuleleRefNotes
      .filter((n) => n.timeSec < 2)
      .map((n) => n.midi);
    expect(bar1RefMidis).toContain(65);
    expect(bar1RefMidis).not.toContain(72);
  });

  it('syncs tabEvents and ukuleleRefNotes when editChordEvent removes a chord from a strum song', () => {
    const original = makeStrumSongFixture();
    expect(evaluateScoreHealth(original).status).toBe('ready');

    // 1. Remove bar 1's 2nd chord (G): the previous chord (C) absorbs the slot,
    //    so the strums that belonged to G are re-fretted to the C shape.
    const absorbedByPrev = editChordEvent(original, 'sc-2', { remove: true });
    expect(absorbedByPrev.ok).toBe(true);
    if (!absorbedByPrev.ok) return;
    const byPrev = absorbedByPrev.song;
    expect(byPrev.chords.map((c) => c.id)).toEqual(['sc-1', 'sc-3']);
    expect(byPrev.chords[0]).toMatchObject({ symbol: 'C', durationBeats: 4, durationSec: 2 });
    expect(byPrev.tabEvents!.map((e) => e.id)).toEqual([
      'ss-1',
      'ss-2',
      'ss-3',
      'ss-4',
      'ss-5',
      'ss-6',
    ]);
    const byPrevSs3 = byPrev.tabEvents!.find((e) => e.id === 'ss-3')!;
    expect(byPrevSs3.technique).toBe('strum_down');
    expect(byPrevSs3.chordSymbol).toBe('C');
    expect(byPrevSs3.notes.map((n) => n.fret)).toEqual([0, 0, 0, 3]);
    expect(byPrevSs3.notes.map((n) => n.midi)).toEqual([67, 60, 64, 72]);
    // A chuck keeps its muted notes; only its chord label follows the absorbing chord
    const byPrevSs4 = byPrev.tabEvents!.find((e) => e.id === 'ss-4')!;
    expect(byPrevSs4.chordSymbol).toBe('C');
    expect(byPrevSs4.notes.map((n) => n.fret)).toEqual([-1, -1, -1, -1]);
    // Events outside the removed slot keep their object identity
    expect(byPrev.tabEvents![0]).toBe(original.tabEvents![0]);
    expect(byPrev.tabEvents![1]).toBe(original.tabEvents![1]);
    expect(byPrev.tabEvents![4]).toBe(original.tabEvents![4]);
    expect(byPrev.tabEvents![5]).toBe(original.tabEvents![5]);
    const byPrevRefMidis = byPrev.tracks.ukuleleRefNotes
      .filter((n) => n.timeSec < 2)
      .map((n) => n.midi);
    expect(byPrevRefMidis).toContain(72);
    expect(byPrevRefMidis).not.toContain(62);
    expect(byPrevRefMidis).not.toContain(71);
    expect(absorbedByPrev.health.status).toBe('ready');

    // 2. Remove bar 1's 1st chord (C): the next chord (G) absorbs the slot instead
    const absorbedByNext = editChordEvent(original, 'sc-1', { remove: true });
    expect(absorbedByNext.ok).toBe(true);
    if (!absorbedByNext.ok) return;
    const byNext = absorbedByNext.song;
    expect(byNext.chords.map((c) => c.id)).toEqual(['sc-2', 'sc-3']);
    expect(byNext.chords[0]).toMatchObject({
      symbol: 'G',
      beat: 1,
      timeSec: 0,
      durationBeats: 4,
      durationSec: 2,
    });
    const byNextSs1 = byNext.tabEvents!.find((e) => e.id === 'ss-1')!;
    const byNextSs2 = byNext.tabEvents!.find((e) => e.id === 'ss-2')!;
    expect(byNextSs1).toMatchObject({ chordSymbol: 'G' });
    expect(byNextSs1.notes.map((n) => n.fret)).toEqual([0, 2, 3, 2]);
    expect(byNextSs1.notes.map((n) => n.midi)).toEqual([67, 62, 67, 71]);
    expect(byNextSs2).toMatchObject({ chordSymbol: 'G', technique: 'strum_up' });
    expect(byNextSs2.notes.map((n) => n.fret)).toEqual([0, 2, 3, 2]);
    expect(byNext.tabEvents![2]).toBe(original.tabEvents![2]);
    expect(byNext.tabEvents![3]).toBe(original.tabEvents![3]);
    const byNextRefMidis = byNext.tracks.ukuleleRefNotes
      .filter((n) => n.timeSec < 2)
      .map((n) => n.midi);
    expect(byNextRefMidis).toContain(62);
    expect(byNextRefMidis).toContain(71);
    expect(byNextRefMidis).not.toContain(64);
    expect(byNextRefMidis).not.toContain(72);
    expect(absorbedByNext.health.status).toBe('ready');

    // 3. Remove bar 2's only chord (Am): nothing absorbs the slot, so its accompaniment
    //    TAB events leave with it instead of sounding a chord that no longer exists.
    const removedAlone = editChordEvent(original, 'sc-3', { remove: true });
    expect(removedAlone.ok).toBe(true);
    if (!removedAlone.ok) return;
    expect(removedAlone.song.chords.map((c) => c.id)).toEqual(['sc-1', 'sc-2']);
    expect(removedAlone.song.tabEvents!.map((e) => e.id)).toEqual([
      'ss-1',
      'ss-2',
      'ss-3',
      'ss-4',
    ]);
    expect(removedAlone.song.tracks.ukuleleRefNotes.every((n) => n.timeSec < 2)).toBe(true);
    expect(removedAlone.song.tabEvents![2]).toBe(original.tabEvents![2]);
    expect(removedAlone.health.issues.filter((i) => i.category === 'rhythm')).toEqual([]);

    // Source song is never mutated
    expect(original.chords).toHaveLength(3);
    expect(original.tabEvents!.find((e) => e.id === 'ss-3')!.chordSymbol).toBe('G');
  });

  it('keeps fingerstyle melody notes and only moves the chord label when a chord event is removed', () => {
    // a) No neighbour in the bar: the stale chord label is dropped, the melody notes stay
    const solo = makeEditableSong();
    const unlabeled = editChordEvent(solo, 'c1', { remove: true });
    expect(unlabeled.ok).toBe(true);
    if (!unlabeled.ok) return;
    expect(unlabeled.song.chords.map((c) => c.id)).toEqual(['c2']);
    expect(unlabeled.song.tabEvents!.map((e) => e.id)).toEqual(['t1', 't2']);
    expect(unlabeled.song.tabEvents!.every((e) => e.chordSymbol === undefined)).toBe(true);
    expect(unlabeled.song.tabEvents![0]!.notes).toEqual(solo.tabEvents![0]!.notes);
    expect(unlabeled.song.tabEvents![1]!.notes).toEqual(solo.tabEvents![1]!.notes);
    expect(
      unlabeled.song.tracks.ukuleleRefNotes.map((n) => n.midi).sort((a, b) => a - b)
    ).toEqual([60, 64, 72]);

    // b) The next chord absorbs the slot: melody notes stay, the label follows the absorbing chord
    const base = makeEditableSong();
    const twoChords: UkuSong = {
      ...base,
      chords: [
        { ...base.chords[0]!, id: 'fc-1', durationBeats: 2, durationSec: 1 },
        {
          ...base.chords[1]!,
          id: 'fc-2',
          bar: 1,
          beat: 3,
          timeSec: 1,
          durationBeats: 2,
          durationSec: 1,
        },
        base.chords[1]!,
      ],
      tabEvents: [base.tabEvents![0]!, { ...base.tabEvents![1]!, chordSymbol: 'G' }],
    };
    const absorbed = editChordEvent(twoChords, 'fc-1', { remove: true });
    expect(absorbed.ok).toBe(true);
    if (!absorbed.ok) return;
    expect(absorbed.song.chords[0]).toMatchObject({
      id: 'fc-2',
      beat: 1,
      timeSec: 0,
      durationBeats: 4,
    });
    const relabeledMelody = absorbed.song.tabEvents![0]!;
    expect(relabeledMelody.notes).toEqual(twoChords.tabEvents![0]!.notes);
    expect(relabeledMelody.notes.map((n) => n.midi)).toEqual([72, 64]);
    expect(relabeledMelody.chordSymbol).toBe('G');
    expect(absorbed.song.tabEvents![1]).toBe(twoChords.tabEvents![1]);
  });

  it('rejects removing the last valid event and only relabels TAB when the absorbing chord is unknown', () => {
    const strum = makeStrumSongFixture();

    // a) The only chord owns every TAB event: removing it would empty the score -> refuse,
    //    exactly like deleting the last chord of a chords-only song.
    const singleChord: UkuSong = {
      ...strum,
      chords: [{ ...strum.chords[0]!, durationBeats: 4, durationSec: 2 }],
      tabEvents: strum.tabEvents!.slice(0, 2),
    };
    const rejected = editChordEvent(singleChord, 'sc-1', { remove: true });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error).toContain('至少需要保留 1 个和弦事件');

    // b) Fingerstyle: the same deletion keeps the melody, so it is allowed
    const singleMelody: UkuSong = { ...makeEditableSong(), chords: [makeEditableSong().chords[0]!] };
    const keptMelody = editChordEvent(singleMelody, 'c1', { remove: true });
    expect(keptMelody.ok).toBe(true);
    if (!keptMelody.ok) return;
    expect(keptMelody.song.tabEvents!.map((e) => e.id)).toEqual(['t1', 't2']);

    // c) The absorbing chord is unknown to the 552-chord library: there is no shape to
    //    apply, so only the chord label follows and the frets are left alone.
    const unknownAbsorber: UkuSong = {
      ...strum,
      chords: [
        { ...strum.chords[0]!, symbol: 'Zzz99', voicingId: 'Zzz99-open' },
        strum.chords[1]!,
        strum.chords[2]!,
      ],
    };
    const relabeled = editChordEvent(unknownAbsorber, 'sc-2', { remove: true });
    expect(relabeled.ok).toBe(true);
    if (!relabeled.ok) return;
    const relabeledSs3 = relabeled.song.tabEvents!.find((e) => e.id === 'ss-3')!;
    expect(relabeledSs3.chordSymbol).toBe('Zzz99');
    expect(relabeledSs3.notes.map((n) => n.fret)).toEqual([0, 2, 3, 2]);
    expect(relabeled.song.tabEvents!.find((e) => e.id === 'ss-4')!.chordSymbol).toBe('Zzz99');
  });
});

describe('V2.1 M2 Track A — H5 MedianPitchFilter & A4 Calibration', () => {
  it('smooths 5 frames, rejects single >200c spike, resets on silence, and allows intentional string switch', () => {
    const filter = new MedianPitchFilter();

    // First 2 frames (< 3) must not emit
    expect(filter.pushAndGet(makeReading(439.5, 100))).toBeNull();
    expect(filter.pushAndGet(makeReading(440.5, 130))).toBeNull();

    // 3rd frame emits median (440.0)
    const r3 = filter.pushAndGet(makeReading(440.0, 160));
    expect(r3).not.toBeNull();
    expect(r3!.frequencyHz).toBeCloseTo(440.0, 1);

    // Single transient noise spike (> 200 cents jump, e.g. 660Hz) must be rejected
    expect(filter.pushAndGet(makeReading(660.0, 190))).toBeNull();
    // Normal frames stay locked near 440Hz (5-frame window [439.5, 440.5, 440.0, 440.2, 439.8] -> median 440.0)
    const r4 = filter.pushAndGet(makeReading(440.2, 220));
    expect(r4!.frequencyHz).toBeCloseTo(440.2, 1);
    const r5 = filter.pushAndGet(makeReading(439.8, 235));
    expect(r5!.frequencyHz).toBeCloseTo(440.0, 1);

    // Intentional string switch without silence: 3 consecutive frames clustered at C4 (~261.6Hz)
    expect(filter.pushAndGet(makeReading(261.5, 250))).toBeNull();
    expect(filter.pushAndGet(makeReading(261.7, 280))).toBeNull();
    const switched = filter.pushAndGet(makeReading(261.6, 310));
    expect(switched).not.toBeNull();
    expect(switched!.frequencyHz).toBeCloseTo(261.6, 1);
    expect(switched!.targetStringName).toBe('C4');

    // Silence reset (>= 3 silent frames) clears baseline so jumping back to A4 works cleanly
    expect(filter.pushAndGet(makeReading(0, 340, 0))).toBeNull();
    expect(filter.pushAndGet(makeReading(0, 370, 0))).toBeNull();
    expect(filter.pushAndGet(makeReading(0, 400, 0))).toBeNull();
    expect(filter.lastFrequencyHz).toBeNull();
  });

  it('supports A4=442Hz calibration in tuner-mpm and persists clamped A4 in practice-db', async () => {
    expect(clampA4Hz(420)).toBe(430);
    expect(clampA4Hz(460)).toBe(450);
    expect(clampA4Hz(442)).toBe(442);

    const strings442 = getUkuleleStrings('high-g', 442);
    expect(strings442[3]!.frequencyHz).toBeCloseTo(442, 4);

    // 442Hz is 0 cents off when A4=442Hz, and ~+7.85 cents sharp when A4=440Hz
    expect(frequencyToNoteInfo(442, 442).centsOffset).toBe(0);
    expect(frequencyToNoteInfo(442, 440).centsOffset).toBeGreaterThan(7);

    // Synthesize 442Hz sine and run analyzeTunerFrame with a4Hz=442
    const sr = 44100;
    const pcm = new Float32Array(2048);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.5 * Math.sin((2 * Math.PI * 442 * i) / sr);
    }
    const reading442 = analyzeTunerFrame(pcm, sr, { tuning: 'high-g', a4Hz: 442 });
    expect(reading442.inTune).toBe(true);
    expect(Math.abs(reading442.centsOffset)).toBeLessThan(2);

    // Persistence in practice-db
    expect(await saveTunerA4Hz(442)).toBe(442);
    expect(await getSavedTunerA4Hz()).toBe(442);
    expect(await saveTunerA4Hz(480)).toBe(450);
    expect(await getSavedTunerA4Hz()).toBe(450);
  });
});
