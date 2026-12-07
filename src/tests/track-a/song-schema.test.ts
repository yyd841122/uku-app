import { describe, expect, it } from 'vitest';
import { CHORDS_DB, getChordVoicing, getChordVoicingById } from '../../data/chords-db';
import { STARTER_SONGS } from '../../data/starter-songs';
import { STRUM_PATTERNS, getStrumPattern } from '../../data/strum-patterns';

describe('Track A — Music Data Schema & Integrity', () => {
  it('provides at least 32 ukulele chord voicings covering all core symbols', () => {
    expect(CHORDS_DB.length).toBeGreaterThanOrEqual(32);

    const requiredSymbols = [
      'C', 'G', 'Am', 'F', 'Dm', 'Em', 'D', 'G7',
      'A', 'E', 'C7', 'D7', 'E7', 'A7', 'F7', 'B7',
      'Bm', 'F#m', 'C#m', 'Bb', 'Eb', 'Ab', 'Fm', 'Gm',
      'Cm', 'Cmaj7', 'Fmaj7', 'Am7', 'Dm7', 'Em7', 'Gsus4', 'Csus4',
    ];
    for (const sym of requiredSymbols) {
      const voicing = getChordVoicing(sym);
      expect(voicing, `Missing chord voicing for ${sym}`).toBeDefined();
      expect(voicing?.frets).toHaveLength(4);
      expect(voicing?.fingers).toHaveLength(4);
      expect(voicing?.pitchClasses.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('provides at least 6 strum patterns covering 4/4 and 3/4', () => {
    expect(STRUM_PATTERNS.length).toBeGreaterThanOrEqual(6);
    expect(STRUM_PATTERNS.some((p) => p.beatsPerBar === 4)).toBe(true);
    expect(STRUM_PATTERNS.some((p) => p.beatsPerBar === 3)).toBe(true);
  });

  it('contains at least 10 complete, valid starter songs covering 4/4 and 3/4', () => {
    expect(STARTER_SONGS.length).toBeGreaterThanOrEqual(10);

    const timeSigs = new Set(
      STARTER_SONGS.map((s) => `${s.meta.timeSignature.beatsPerBar}/${s.meta.timeSignature.beatUnit}`)
    );
    expect(timeSigs.has('4/4')).toBe(true);
    expect(timeSigs.has('3/4')).toBe(true);

    const ids = new Set<string>();
    for (const song of STARTER_SONGS) {
      expect(ids.has(song.id)).toBe(false);
      ids.add(song.id);

      expect(song.meta.bpm).toBeGreaterThan(40);
      expect(song.meta.durationSec).toBeGreaterThan(0);
      expect(song.sections.length).toBeGreaterThanOrEqual(2);
      expect(song.beatGrid.length).toBeGreaterThan(0);
      expect(song.chords.length).toBeGreaterThan(0);
      expect(song.tracks.ukuleleRefNotes.length).toBeGreaterThan(0);

      const sectionIds = new Set(song.sections.map((sec) => sec.id));

      for (let i = 0; i < song.chords.length; i++) {
        const ev = song.chords[i]!;
        expect(sectionIds.has(ev.sectionId)).toBe(true);
        expect(getChordVoicingById(ev.voicingId)).toBeDefined();
        expect(getStrumPattern(ev.strumPatternId)).toBeDefined();
        expect(ev.durationSec).toBeGreaterThan(0);
        if (i > 0) {
          expect(ev.timeSec).toBeGreaterThanOrEqual(song.chords[i - 1]!.timeSec);
        }
      }
    }
  });
});
