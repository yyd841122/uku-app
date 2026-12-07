import { describe, expect, it } from 'vitest';
import { getChordVoicing, getChordVoicingById } from '../../data/chords-db';
import { MUSICSCORE_SONGS } from '../../data/musicscore-songs';
import { STARTER_SONGS } from '../../data/starter-songs';
import { getStrumPattern } from '../../data/strum-patterns';
import { getSongTabEvents, tabNoteToMidi } from '../../data/tab-utils';
import {
  createTabEngraving,
  deriveJianpuEntries,
} from '../../engine/renderer/tab-engraving';
import { searchSongs } from '../../parsers/song-search';

describe('Track A — Ported musicScore Songs Catalog & Engraving Invariants', () => {
  it('registers all 16 ported musicScore songs in STARTER_SONGS with zero duplicate IDs', () => {
    expect(MUSICSCORE_SONGS).toHaveLength(16);
    expect(STARTER_SONGS).toHaveLength(30);

    const allIds = STARTER_SONGS.map((s) => s.id);
    expect(new Set(allIds).size).toBe(allIds.length);

    const expectedPortedIds = [
      'ms-open-strings',
      'ms-fixed-pitch-rhythm',
      'ms-simple-melody',
      'ms-sky-city',
      'ms-when-old',
      'ms-chengdu',
      'ms-childhood',
      'ms-firefly',
      'ms-mystery-of-love',
      'ms-new-rules',
      'ms-you-are-my-sunshine',
      'ms-two-tigers',
      'ms-little-donkey',
      'ms-little-bee',
      'ms-painter',
      'ms-jingle-bells',
    ];
    expect(MUSICSCORE_SONGS.map((s) => s.id)).toEqual(expectedPortedIds);
  });

  it('validates schema, chord voicings, fret-to-MIDI pitch accuracy, engraving, and Jianpu for every ported song', () => {
    for (const song of MUSICSCORE_SONGS) {
      expect(song.meta.title.length).toBeGreaterThan(0);
      expect(song.meta.artist.length).toBeGreaterThan(0);
      expect(song.meta.bpm).toBeGreaterThanOrEqual(50);
      expect(song.meta.durationSec).toBeGreaterThan(0);
      expect(song.sections.length).toBeGreaterThanOrEqual(1);
      expect(song.beatGrid.length).toBeGreaterThan(0);
      expect(song.chords.length).toBeGreaterThan(0);
      expect(song.tracks.ukuleleRefNotes.length).toBeGreaterThan(0);

      for (const ch of song.chords) {
        const directVoicing = getChordVoicing(ch.symbol);
        expect(directVoicing, `Missing chord voicing for symbol "${ch.symbol}" in ${song.id}`).toBeDefined();
        expect(ch.voicingId).toBe(directVoicing!.id);
        expect(getChordVoicingById(ch.voicingId)).toBeDefined();
        expect(getStrumPattern(ch.strumPatternId)).toBeDefined();
      }

      const tabEvents = getSongTabEvents(song);
      expect(tabEvents.length).toBeGreaterThan(0);

      for (const ev of tabEvents) {
        expect(ev.notes.length).toBeGreaterThan(0);
        for (const n of ev.notes) {
          expect([0, 1, 2, 3]).toContain(n.stringIndex);
          expect(n.midi).toBe(tabNoteToMidi(n.stringIndex, n.fret, song.meta.tuning));
        }
      }

      // Engraving invariants: monotonic positionAt, < 1ms timeAt round-trip, zero barline jumps
      const eng = createTabEngraving(song, tabEvents, { pixelsPerSec: 150, zoom: 1 });
      expect(eng.measures.length).toBeGreaterThan(0);
      expect(eng.events.length).toBe(tabEvents.length);

      let prevX = -Infinity;
      const samples = 40;
      for (let i = 0; i <= samples; i++) {
        const t = (eng.durationSec * i) / samples;
        const x = eng.positionAt(t);
        if (i > 0) expect(x).toBeGreaterThan(prevX);
        prevX = x;
        expect(Math.abs(eng.timeAt(x) - t)).toBeLessThan(0.001);
      }

      // Jianpu derivation succeeds cleanly
      const jianpu = deriveJianpuEntries(song, tabEvents);
      expect(jianpu).toHaveLength(tabEvents.length);
    }
  });

  it('preserves beat-synced lyrics for 小毛驴 and supports local search for ported songs', async () => {
    const donkey = MUSICSCORE_SONGS.find((s) => s.id === 'ms-little-donkey')!;
    expect(donkey.lyrics && donkey.lyrics.length).toBe(53);

    const skyResults = await searchSongs('天空之城', STARTER_SONGS, { includeRemote: false });
    expect(skyResults.some((r) => r.song?.id === 'ms-sky-city')).toBe(true);

    const mysteryResults = await searchSongs('Mystery', STARTER_SONGS, { includeRemote: false });
    expect(mysteryResults.some((r) => r.song?.id === 'ms-mystery-of-love')).toBe(true);

    const chengduResults = await searchSongs('成都', STARTER_SONGS, { includeRemote: false });
    expect(chengduResults.some((r) => r.song?.id === 'ms-chengdu')).toBe(true);
  });

  it('encodes strum_down / strum_up directions accurately and aligns quarter-beat strumPatternId', () => {
    // (a) ms-two-tigers and ms-painter use strum_down (0 strum_up) and basic-quarter-4-4
    for (const id of ['ms-two-tigers', 'ms-painter']) {
      const song = MUSICSCORE_SONGS.find((s) => s.id === id)!;
      const tabEvents = getSongTabEvents(song);
      const downCount = tabEvents.filter((e) => e.technique === 'strum_down').length;
      const upCount = tabEvents.filter((e) => e.technique === 'strum_up').length;
      expect(downCount).toBeGreaterThan(0);
      expect(upCount).toBe(0);
      expect(song.chords.every((ch) => ch.strumPatternId === 'basic-quarter-4-4')).toBe(true);
    }

    // (b) ms-childhood bar 7 beat 1 is strum_down and beat 2.5 is strum_up
    const childhood = MUSICSCORE_SONGS.find((s) => s.id === 'ms-childhood')!;
    const childhoodTabs = getSongTabEvents(childhood);
    const bar7Beat1 = childhoodTabs.find((e) => e.bar === 7 && Math.abs(e.beat - 1) < 1e-3);
    const bar7Beat25 = childhoodTabs.find((e) => e.bar === 7 && Math.abs(e.beat - 2.5) < 1e-3);
    expect(bar7Beat1?.technique).toBe('strum_down');
    expect(bar7Beat25?.technique).toBe('strum_up');
  });
});
