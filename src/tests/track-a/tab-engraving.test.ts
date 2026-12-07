import { describe, expect, it } from 'vitest';
import type { TabEvent, UkuSong } from '../../contracts';
import { FINGERSTYLE_SONGS } from '../../data/fingerstyle-songs';
import { getSongTabEvents, tabNoteToMidi } from '../../data/tab-utils';
import {
  TAB_ZOOM_LEVELS,
  computeTabScoreGeometry,
  createTabEngraving,
  deriveJianpuEntries,
  fitTabScoreViewport,
  type TabZoomLevel,
} from '../../engine/renderer/tab-engraving';
import { getTabTheme } from '../../engine/renderer/tab-theme';
import {
  DEFAULT_TAB_VIEW_PREFS,
  getSavedTabPrefs,
  saveTabPrefs,
} from '../../storage/practice-db';

function makeTestSong(opts: {
  key?: string;
  bpm?: number;
  bars?: number;
  beatsPerBar?: number;
  tabEvents: TabEvent[];
}): UkuSong {
  const bpm = opts.bpm ?? 120; // 0.5s per beat, 2.0s per 4/4 bar
  const beatsPerBar = opts.beatsPerBar ?? 4;
  const bars = opts.bars ?? 4;
  const secPerBeat = 60 / bpm;
  const secPerBar = beatsPerBar * secPerBeat;
  const beatGrid = [];
  for (let bar = 1; bar <= bars; bar++) {
    for (let beat = 1; beat <= beatsPerBar; beat++) {
      beatGrid.push({
        bar,
        beat,
        timeSec: (bar - 1) * secPerBar + (beat - 1) * secPerBeat,
        isDownbeat: beat === 1,
      });
    }
  }
  return {
    id: 'test-song',
    meta: {
      title: 'Test Engraving Song',
      artist: 'Test',
      key: opts.key ?? 'C',
      capo: 0,
      tuning: 'high-g',
      bpm,
      timeSignature: { beatsPerBar, beatUnit: 4 },
      durationSec: bars * secPerBar,
      difficulty: 'beginner',
      playStyle: 'fingerstyle',
      source: 'builtin',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'A',
        startBar: 1,
        endBar: bars,
        startTimeSec: 0,
        endTimeSec: bars * secPerBar,
      },
    ],
    beatGrid,
    chords: [],
    tabEvents: opts.tabEvents,
    tracks: { ukuleleRefNotes: [] },
  };
}

function makeEv(
  id: string,
  bar: number,
  beat: number,
  durationBeats: number,
  notes: { s: 0 | 1 | 2 | 3; f: number; midi?: number }[],
  technique: TabEvent['technique'] = 'pluck',
  bpm = 120,
  beatsPerBar = 4
): TabEvent {
  const secPerBeat = 60 / bpm;
  const timeSec = ((bar - 1) * beatsPerBar + (beat - 1)) * secPerBeat;
  return {
    id,
    sectionId: 'sec-1',
    bar,
    beat,
    timeSec,
    durationBeats,
    durationSec: durationBeats * secPerBeat,
    notes: notes.map((n) => ({
      stringIndex: n.s,
      fret: n.f,
      midi: n.midi ?? tabNoteToMidi(n.s, n.f, 'high-g'),
    })),
    technique,
    scorable: true,
  };
}

describe('Track A — Sheet-Music TAB Theme, Engraving Engine & Prefs', () => {
  describe('tab-theme palettes', () => {
    it('provides warm cream paper default theme and high-contrast dark theme', () => {
      const paper = getTabTheme('paper');
      expect(paper.id).toBe('paper');
      expect(paper.isDark).toBe(false);
      expect(paper.paperBg).toBe('#fffaf1');
      expect(paper.ink).toBe('#412719');
      expect(paper.playhead).toBe('#bc4037');
      expect(paper.fretHalo).toBe(paper.paperBg);
      expect(paper.grades.perfect.border).toBeTruthy();
      expect(paper.grades.good.border).toBeTruthy();
      expect(paper.grades.miss.border).toBeTruthy();
      expect(paper.wait.border).toBeTruthy();

      const dark = getTabTheme('dark');
      expect(dark.id).toBe('dark');
      expect(dark.isDark).toBe(true);
      expect(dark.paperBg).toBe('#0b1120');
      expect(dark.playhead).toBe('#38bdf8');
      expect(dark.fretHalo).toBe(dark.paperBg);
      expect(dark.grades.perfect.border).toBeTruthy();
      expect(dark.grades.good.border).toBeTruthy();
      expect(dark.grades.miss.border).toBeTruthy();
      expect(dark.wait.border).toBeTruthy();
    });
  });

  describe('measure gutters & clearance across zoom levels', () => {
    it('guarantees >= 32 * zoom left clearance on beat 1 and >= 24 * zoom right clearance on last note for all zooms', () => {
      const song = FINGERSTYLE_SONGS[0]!;
      const tabEvents = getSongTabEvents(song);

      for (const zoom of TAB_ZOOM_LEVELS) {
        const eng = createTabEngraving(song, tabEvents, {
          pixelsPerSec: 150,
          zoom,
        });

        expect(eng.leftMargin).toBe(32 * zoom);
        expect(eng.rightMargin).toBe(24 * zoom);

        for (const measure of eng.measures) {
          const barEvents = eng.events.filter((e) => e.bar === measure.bar);
          if (barEvents.length === 0) continue;

          const first = barEvents[0]!;
          const last = barEvents[barEvents.length - 1]!;

          // Beat-1 / first note clearance from barline left
          expect(first.x - measure.left).toBeGreaterThanOrEqual(32 * zoom - 1e-6);
          // Last note clearance before barline right
          expect(measure.right - last.x).toBeGreaterThanOrEqual(24 * zoom - 1e-6);
        }
      }
    });
  });

  describe('piecewise-linear positionAt & inverse timeAt', () => {
    it('is strictly monotonic, zero-jump continuous across barlines, and round-trips within < 1ms', () => {
      const song = FINGERSTYLE_SONGS[0]!;
      const tabEvents = getSongTabEvents(song);

      for (const zoom of TAB_ZOOM_LEVELS) {
        const eng = createTabEngraving(song, tabEvents, {
          pixelsPerSec: 160,
          zoom,
        });

        // 1. Strict monotonicity across dense samples
        const steps = 400;
        let prevX = -Infinity;
        for (let i = 0; i <= steps; i++) {
          const t = (eng.durationSec * i) / steps;
          const x = eng.positionAt(t);
          if (i > 0) {
            expect(x).toBeGreaterThan(prevX);
          }
          prevX = x;

          // 2. Round-trip timeAt(positionAt(t)) < 1ms (0.001s)
          const rt = eng.timeAt(x);
          expect(Math.abs(rt - t)).toBeLessThan(0.001);
        }

        // 3. Zero discontinuous jump at every internal barline
        for (let m = 1; m < eng.measures.length; m++) {
          const barStart = eng.measures[m]!.startSec;
          const xBefore = eng.positionAt(barStart - 1e-6);
          const xAfter = eng.positionAt(barStart + 1e-6);
          expect(xAfter).toBeGreaterThan(xBefore);
          expect(xAfter - xBefore).toBeLessThan(0.01);

          // Exact barline round-trip
          const rtBar = eng.timeAt(eng.positionAt(barStart));
          expect(Math.abs(rtBar - barStart)).toBeLessThan(0.001);
        }
      }
    });
  });

  describe('rhythm analyzer: beams, hooks, flags, dots & rests', () => {
    it('generates beat-grouped 8th/16th beams, directional 16th hooks, unbeamed flags, augmentation dots, and rest markers', () => {
      const events: TabEvent[] = [
        // Bar 1:
        // Beat 1: two 8th notes -> level-1 beam group
        makeEv('b1-1', 1, 1, 0.5, [{ s: 3, f: 0 }]),
        makeEv('b1-2', 1, 1.5, 0.5, [{ s: 3, f: 2 }]),
        // Beat 2: dotted-8th (0.75) + 16th (0.25) -> level-1 beam + left hook on 16th + dot on dotted-8th
        makeEv('b1-3', 1, 2, 0.75, [{ s: 3, f: 3 }]),
        makeEv('b1-4', 1, 2.75, 0.25, [{ s: 3, f: 5 }]),
        // Beat 3: 16th (0.25) + dotted-8th (0.75) -> level-1 beam + right hook on 16th
        makeEv('b1-5', 1, 3, 0.25, [{ s: 3, f: 7 }]),
        makeEv('b1-6', 1, 3.25, 0.75, [{ s: 3, f: 5 }]),
        // Beat 4: four 16th notes -> level-1 & level-2 full beams
        makeEv('b1-7', 1, 4, 0.25, [{ s: 3, f: 3 }]),
        makeEv('b1-8', 1, 4.25, 0.25, [{ s: 3, f: 2 }]),
        makeEv('b1-9', 1, 4.5, 0.25, [{ s: 3, f: 0 }]),
        makeEv('b1-10', 1, 4.75, 0.25, [{ s: 2, f: 3 }]),

        // Bar 2:
        // Beat 1: dotted quarter (1.5 beats -> dots = 1, flags = 0)
        makeEv('b2-1', 2, 1, 1.5, [{ s: 2, f: 0 }]),
        // Beat 2.5: solitary unbeamed 8th note (isolated in beat 2)
        makeEv('b2-2', 2, 2.5, 0.5, [{ s: 2, f: 1 }]),
        // Beat 3-4: empty -> should produce rest markers!

        // Bar 3:
        // Beat 1: dotted half note (3 beats -> dots = 1)
        makeEv('b3-1', 3, 1, 3, [{ s: 1, f: 0 }]),
        // Beat 4: empty -> 1 quarter rest

        // Bar 4: completely empty -> whole rest
      ];

      const song = makeTestSong({ bars: 4, tabEvents: events });
      const eng = createTabEngraving(song, events, { pixelsPerSec: 160, zoom: 1 });

      // 4 beat-grouped beam groups in bar 1
      expect(eng.beamGroups).toHaveLength(4);
      expect(eng.beamGroups[0]!.eventIds).toEqual(['b1-1', 'b1-2']);
      expect(eng.beamGroups[1]!.eventIds).toEqual(['b1-3', 'b1-4']);
      expect(eng.beamGroups[2]!.eventIds).toEqual(['b1-5', 'b1-6']);
      expect(eng.beamGroups[3]!.eventIds).toEqual(['b1-7', 'b1-8', 'b1-9', 'b1-10']);

      // Directional 16th hooks (level 2)
      const leftHook = eng.beamSegments.find(
        (s) => s.fromEventId === 'b1-4' && s.level === 2
      );
      expect(leftHook?.hook).toBe('left');

      const rightHook = eng.beamSegments.find(
        (s) => s.fromEventId === 'b1-5' && s.level === 2
      );
      expect(rightHook?.hook).toBe('right');

      // Full level-2 segments across the four 16ths in beat 4
      const beat4Level2 = eng.beamSegments.filter(
        (s) => s.level === 2 && !s.hook && s.fromEventId.startsWith('b1-')
      );
      expect(beat4Level2).toHaveLength(3);

      // Augmentation dots (0.75, 1.5, 3 beats)
      expect(eng.rhythms['b1-3']!.dots).toBe(1);
      expect(eng.rhythms['b2-1']!.dots).toBe(1);
      expect(eng.rhythms['b3-1']!.dots).toBe(1);

      // Unbeamed solitary 8th note
      expect(eng.rhythms['b2-2']!.beamed).toBe(false);
      expect(eng.rhythms['b2-2']!.unbeamedFlags).toBe(1);

      // Rest markers for bar 2 (beats 3-4), bar 3 (beat 4), and bar 4 (whole bar)
      const bar2Rests = eng.rests.filter((r) => r.bar === 2);
      expect(bar2Rests.length).toBeGreaterThanOrEqual(1);
      expect(bar2Rests.reduce((sum, r) => sum + r.durationBeats, 0)).toBeCloseTo(2, 3);

      const bar3Rests = eng.rests.filter((r) => r.bar === 3);
      expect(bar3Rests).toHaveLength(1);
      expect(bar3Rests[0]!.kind).toBe('quarter');

      const bar4Rests = eng.rests.filter((r) => r.bar === 4);
      expect(bar4Rests).toHaveLength(1);
      expect(bar4Rests[0]!.kind).toBe('whole');
    });
  });

  describe('brush offsets & slide/hammer/pull connectors', () => {
    it('computes width-aware brush offsets and emits brush/arpeggio & slide/hammer/pull connectors', () => {
      const events: TabEvent[] = [
        // Single-digit strum_down
        makeEv(
          'strum-single',
          1,
          1,
          1,
          [
            { s: 0, f: 0 },
            { s: 1, f: 0 },
            { s: 2, f: 0 },
            { s: 3, f: 3 },
          ],
          'strum_down'
        ),
        // Double-digit fret strum_up -> requires wider brushOffset
        makeEv(
          'strum-double',
          1,
          2,
          1,
          [
            { s: 0, f: 12 },
            { s: 1, f: 12 },
            { s: 2, f: 12 },
            { s: 3, f: 15 },
          ],
          'strum_up'
        ),
        // 3-note simultaneous pluck -> arpeggio marker
        makeEv(
          'arp-1',
          1,
          3,
          1,
          [
            { s: 1, f: 0 },
            { s: 2, f: 0 },
            { s: 3, f: 3 },
          ],
          'pluck'
        ),
        // Hammer-on sequence: bar 2 beat 1 -> beat 2
        makeEv('h-from', 2, 1, 0.5, [{ s: 3, f: 2 }], 'pluck'),
        makeEv('h-to', 2, 1.5, 0.5, [{ s: 3, f: 4 }], 'hammer'),
        // Pull-off sequence: beat 2 -> beat 2.5
        makeEv('p-to', 2, 2, 0.5, [{ s: 3, f: 2 }], 'pull'),
        // Slide sequence: beat 3 -> beat 3.5
        makeEv('s-from', 2, 3, 0.5, [{ s: 2, f: 3 }], 'pluck'),
        makeEv('s-to', 2, 3.5, 0.5, [{ s: 2, f: 7 }], 'slide'),
      ];

      const song = makeTestSong({ bars: 2, tabEvents: events });
      const eng = createTabEngraving(song, events, { pixelsPerSec: 150, zoom: 1.5 });

      const bSingle = eng.brushes.find((b) => b.eventId === 'strum-single')!;
      const bDouble = eng.brushes.find((b) => b.eventId === 'strum-double')!;
      const bArp = eng.brushes.find((b) => b.eventId === 'arp-1')!;

      expect(bSingle.kind).toBe('brush');
      expect(bSingle.direction).toBe('down');
      expect(bDouble.kind).toBe('brush');
      expect(bDouble.direction).toBe('up');
      expect(bDouble.offsetX).toBeGreaterThan(bSingle.offsetX);
      // Brush/arpeggio arrows sit cleanly to the RIGHT (after) fret digits
      const evSingle = eng.eventMap['strum-single']!;
      const evDouble = eng.eventMap['strum-double']!;
      const evArp = eng.eventMap['arp-1']!;
      expect(bSingle.x).toBeGreaterThan(evSingle.x);
      expect(bDouble.x).toBeGreaterThan(evDouble.x);
      expect(bArp.x).toBeGreaterThan(evArp.x);
      expect(bSingle.x).toBeCloseTo(evSingle.x + bSingle.offsetX, 5);
      expect(bDouble.x).toBeCloseTo(evDouble.x + bDouble.offsetX, 5);
      // Stays cleanly inside bar rightMargin and before adjacent note
      expect(bSingle.x).toBeLessThan(evDouble.x);
      expect(bDouble.x).toBeLessThan(eng.measures[0]!.right);

      expect(bArp.kind).toBe('arpeggio');

      // Connectors: hammer, pull, slide
      const hammer = eng.connectors.find((c) => c.kind === 'hammer')!;
      expect(hammer.fromEventId).toBe('h-from');
      expect(hammer.toEventId).toBe('h-to');
      expect(hammer.label).toBe('H');
      expect(hammer.fromFret).toBe(2);
      expect(hammer.toFret).toBe(4);

      const pull = eng.connectors.find((c) => c.kind === 'pull')!;
      expect(pull.fromEventId).toBe('h-to');
      expect(pull.toEventId).toBe('p-to');
      expect(pull.label).toBe('P');

      const slide = eng.connectors.find((c) => c.kind === 'slide')!;
      expect(slide.fromEventId).toBe('s-from');
      expect(slide.toEventId).toBe('s-to');
      expect(slide.label).toBe('S');
      expect(slide.direction).toBe('up');
    });
  });

  describe('geometry & fitTabScoreViewport', () => {
    it('computes dynamic headroom below chord diagrams and preserves uniform aspect ratio on compact viewports', () => {
      for (const zoom of TAB_ZOOM_LEVELS) {
        const geom = computeTabScoreGeometry(zoom as TabZoomLevel, {
          showChordDiagrams: true,
          showNumberedNotation: true,
          showLyrics: true,
        });

        expect(geom.playheadTop).toBeGreaterThan(geom.chordDiagramBottom);
        expect(geom.staffTop).toBeGreaterThan(geom.chordDiagramBottom + 15);
        expect(geom.rows[3] - geom.rows[0]).toBeCloseTo(75 * zoom, 5);

        // Compact viewport -> uniform scale < 1, offsetY = 0
        const compactFit = fitTabScoreViewport(geom.virtualHeight, 220);
        expect(compactFit.scale).toBeCloseTo(220 / geom.virtualHeight, 5);
        expect(compactFit.scale).toBeLessThan(1);
        expect(compactFit.offsetY).toBe(0);

        // Tall viewport -> scale = 1, centered vertically
        const tallFit = fitTabScoreViewport(geom.virtualHeight, geom.virtualHeight + 100);
        expect(tallFit.scale).toBe(1);
        expect(tallFit.offsetY).toBe(50);
      }
    });
  });

  describe('deriveJianpuEntries', () => {
    it('maps key-signature scale degrees, accidentals, octave dots, rhythm underlines, dots, and chucks', () => {
      // C major test: C4 (60) -> 1, C#4 (61) -> #1, C5 (72) -> 1 with 1 dot above, B3 (59) -> 7 with 1 dot below
      const cEvents: TabEvent[] = [
        makeEv('c4', 1, 1, 1, [{ s: 1, f: 0, midi: 60 }]),
        makeEv('cs4', 1, 2, 0.5, [{ s: 1, f: 1, midi: 61 }]),
        makeEv('c5', 1, 2.5, 0.25, [{ s: 3, f: 3, midi: 72 }]),
        makeEv('b3', 1, 3, 1.5, [{ s: 1, f: 0, midi: 59 }]),
        makeEv('chuck', 2, 1, 1, [{ s: 0, f: -1, midi: 0 }], 'chuck'),
        makeEv('half', 2, 2, 2, [{ s: 2, f: 0, midi: 64 }]),
      ];
      const cSong = makeTestSong({ key: 'C', bars: 2, tabEvents: cEvents });
      const cJianpu = deriveJianpuEntries(cSong, cEvents);

      expect(cJianpu[0]).toMatchObject({
        degree: '1',
        accidental: '',
        label: '1',
        octave: 0,
        octaveDotsAbove: 0,
        octaveDotsBelow: 0,
        underlines: 0,
        dots: 0,
      });
      expect(cJianpu[1]).toMatchObject({
        degree: '1',
        accidental: '#',
        label: '#1',
        octave: 0,
        underlines: 1,
      });
      expect(cJianpu[2]).toMatchObject({
        degree: '1',
        accidental: '',
        octave: 1,
        octaveDotsAbove: 1,
        octaveDotsBelow: 0,
        underlines: 2,
      });
      expect(cJianpu[3]).toMatchObject({
        degree: '7',
        accidental: '',
        octave: -1,
        octaveDotsAbove: 0,
        octaveDotsBelow: 1,
        dots: 1,
      });
      expect(cJianpu[4]).toMatchObject({
        degree: 'X',
        label: 'X',
      });
      expect(cJianpu[5]).toMatchObject({
        degree: '3',
        dashCount: 1,
      });

      // F major test (1 flat: Bb): F4 (65) -> 1, Bb4 (70) -> 4 (no accidental!)
      const fEvents: TabEvent[] = [
        makeEv('f4', 1, 1, 1, [{ s: 2, f: 1, midi: 65 }]),
        makeEv('bb4', 1, 2, 1, [{ s: 3, f: 1, midi: 70 }]),
      ];
      const fSong = makeTestSong({ key: 'F', bars: 1, tabEvents: fEvents });
      const fJianpu = deriveJianpuEntries(fSong, fEvents);
      expect(fJianpu[0]!.label).toBe('1');
      expect(fJianpu[1]!.label).toBe('4');
      expect(fJianpu[1]!.accidental).toBe('');

      // G major test (1 sharp: F#): G4 (67) -> 1, F#4 (66) -> 7 (octave -1, no accidental!)
      const gEvents: TabEvent[] = [
        makeEv('g4', 1, 1, 1, [{ s: 0, f: 0, midi: 67 }]),
        makeEv('fs4', 1, 2, 1, [{ s: 2, f: 2, midi: 66 }]),
      ];
      const gSong = makeTestSong({ key: 'G', bars: 1, tabEvents: gEvents });
      const gJianpu = deriveJianpuEntries(gSong, gEvents);
      expect(gJianpu[0]!.label).toBe('1');
      expect(gJianpu[1]!.label).toBe('7');
      expect(gJianpu[1]!.octave).toBe(-1);
    });
  });

  describe('TabViewPrefs persistence', () => {
    it('returns DEFAULT_TAB_VIEW_PREFS initially and persists partial updates via saveTabPrefs', async () => {
      expect(DEFAULT_TAB_VIEW_PREFS).toEqual({
        zoom: 1,
        theme: 'paper',
        showChordDiagrams: true,
        showNumberedNotation: false,
        showFingeringHints: true,
      });

      const initial = await getSavedTabPrefs();
      expect(initial).toEqual(DEFAULT_TAB_VIEW_PREFS);

      const updated1 = await saveTabPrefs({
        zoom: 1.5,
        showNumberedNotation: true,
      });
      expect(updated1).toEqual({
        zoom: 1.5,
        theme: 'paper',
        showChordDiagrams: true,
        showNumberedNotation: true,
        showFingeringHints: true,
      });

      const fetched1 = await getSavedTabPrefs();
      expect(fetched1).toEqual(updated1);

      const updated2 = await saveTabPrefs({ theme: 'dark', showFingeringHints: false });
      expect(updated2).toEqual({
        zoom: 1.5,
        theme: 'dark',
        showChordDiagrams: true,
        showNumberedNotation: true,
        showFingeringHints: false,
      });

      // Reset to defaults so other tests aren't affected
      await saveTabPrefs(DEFAULT_TAB_VIEW_PREFS);
      expect(await getSavedTabPrefs()).toEqual(DEFAULT_TAB_VIEW_PREFS);
    });
  });
});
