import { describe, expect, it, vi } from 'vitest';
import {
  getAllVoicingsForSymbol,
  optimizeChordVoicings,
  voicingTransitionCost,
} from '../../data/chords-db';
import { STARTER_SONGS } from '../../data/starter-songs';
import { parseChordProToUkuSong } from '../../parsers/chordpro-parser';
import { searchSongs } from '../../parsers/song-search';

describe('Track A — ChordPro Parser, Voicing DP & Song Search', () => {
  it('parses standard ChordPro directives, sections, and inline chords under 500ms', () => {
    const sample = `
{title: 海边晴天}
{artist: 测试作者}
{tempo: 116}
{key: C}
{sov: Verse 1}
[C]阳光洒在海面上 [G]海风轻轻吹过来
[Am]抱着尤克里里 [F]弹起夏天的节拍
{eov}
{soc: Chorus}
[C]一起唱这首歌 [G]别管明天会如何
[Am]每个和弦都清脆 [F]节奏稳稳向前走
{eoc}
`;
    const t0 = performance.now();
    const song = parseChordProToUkuSong(sample);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(500);
    expect(song.meta.title).toBe('海边晴天');
    expect(song.meta.artist).toBe('测试作者');
    expect(song.meta.bpm).toBe(116);
    expect(song.meta.key).toBe('C');
    expect(song.sections.length).toBe(2);
    expect(song.sections[0]?.name).toBe('Verse 1');
    expect(song.sections[1]?.name).toBe('Chorus');
    expect(song.chords.length).toBe(8);
    expect(song.chords[0]?.symbol).toBe('C');
    expect(song.chords[0]?.lyric).toContain('阳光洒在海面上');
    expect(song.beatGrid.length).toBe(8 * 4);
    expect(song.tracks.ukuleleRefNotes.length).toBeGreaterThan(0);
  });

  it('parses plain-text chords-over-lyrics format', () => {
    const plain = `
[Verse 1]
C         G
风吹过夏天的草地
Am        F
我们一起唱着歌
`;
    const song = parseChordProToUkuSong(plain, { title: '草地之歌', bpm: 96 });
    expect(song.meta.title).toBe('草地之歌');
    expect(song.meta.bpm).toBe(96);
    expect(song.chords.map((c) => c.symbol)).toEqual(['C', 'G', 'Am', 'F']);
    expect(song.chords[0]?.lyric).toContain('风吹过');
  });

  it('optimizes chord voicings via DP to minimize fret displacement', () => {
    const progression = ['C', 'Am', 'F', 'G', 'C'];
    const optimized = optimizeChordVoicings(progression);
    expect(optimized).toHaveLength(progression.length);

    let optimizedDisp = 0;
    for (let i = 1; i < optimized.length; i++) {
      optimizedDisp += voicingTransitionCost(optimized[i - 1]!, optimized[i]!);
    }

    // Compare against picking the highest-fret alternate voicing for each chord
    const highFretSeq = progression.map((sym) => {
      const list = getAllVoicingsForSymbol(sym);
      return list[list.length - 1]!;
    });
    let highDisp = 0;
    for (let i = 1; i < highFretSeq.length; i++) {
      highDisp += voicingTransitionCost(highFretSeq[i - 1]!, highFretSeq[i]!);
    }

    expect(optimizedDisp).toBeLessThanOrEqual(highDisp);
  });

  it('searches local songs fuzzily and degrades silently when offline', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('Network offline'));

    try {
      const results = await searchSongs('小星星', STARTER_SONGS);
      expect(results.length).toBeGreaterThanOrEqual(1);
      expect(results[0]?.source).toBe('local');
      expect(results[0]?.song?.id).toBe('twinkle-star');

      const waltzResults = await searchSongs('3/4', STARTER_SONGS, {
        includeRemote: false,
      });
      expect(waltzResults.length).toBeGreaterThanOrEqual(3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
