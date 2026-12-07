import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIC_CONFIG,
  DEFAULT_MIXER_STATE,
  type UkuSong,
} from '../contracts';
import { CHORDS_DB, getChordVoicing } from '../data/chords-db';
import { STRUM_PATTERNS, getStrumPattern } from '../data/strum-patterns';
import { STARTER_SONGS } from '../data/starter-songs';
import { parseChordProToUkuSong } from '../parsers/chordpro-parser';
import { searchSongs } from '../parsers/song-search';

describe('Step 0 frozen contracts & Track A stubs', () => {
  it('enforces 3A-speaker default microphone config (no forced headphones)', () => {
    expect(DEFAULT_MIC_CONFIG.audioMode).toBe('speaker');
    expect(DEFAULT_MIC_CONFIG.echoCancellation).toBe(true);
    expect(DEFAULT_MIC_CONFIG.autoGainControl).toBe(false);
    expect(DEFAULT_MIC_CONFIG.noiseSuppression).toBe(false);
    expect(DEFAULT_MIC_CONFIG.tuning).toBe('high-g');
  });

  it('provides valid default multi-bus mixer state', () => {
    expect(DEFAULT_MIXER_STATE.originalEnabled).toBe(true);
    expect(DEFAULT_MIXER_STATE.accompanimentEnabled).toBe(true);
    expect(DEFAULT_MIXER_STATE.accompanimentInstrument).toBe('acoustic_guitar');
  });

  it('exposes working Track A data and parser stubs', async () => {
    expect(CHORDS_DB.length).toBeGreaterThan(0);
    expect(getChordVoicing('C')?.symbol).toBe('C');

    expect(STRUM_PATTERNS.length).toBeGreaterThan(0);
    expect(getStrumPattern('island-4-4')?.beatsPerBar).toBe(4);

    expect(Array.isArray(STARTER_SONGS)).toBe(true);

    const parsed: UkuSong = parseChordProToUkuSong('[C]Hello ukulele', {
      title: 'Smoke Test',
      artist: 'Legion',
      bpm: 110,
    });
    expect(parsed.meta.title).toBe('Smoke Test');
    expect(parsed.meta.bpm).toBe(110);

    const results = await searchSongs('smoke', [parsed]);
    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe('Smoke Test');
  });
});
