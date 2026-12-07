import type { UkuSong } from '../contracts';

/**
 * Step 0 stub — Track A will replace this with the full ChordPro parser & voicing optimizer.
 */
export function parseChordProToUkuSong(
  input: string,
  meta?: Partial<UkuSong['meta']>
): UkuSong {
  const trimmed = input.trim();
  const title = meta?.title ?? (trimmed ? 'Untitled Song' : 'Empty Song');
  const bpm = meta?.bpm ?? 100;
  const beatsPerBar = meta?.timeSignature?.beatsPerBar ?? 4;
  const beatUnit = meta?.timeSignature?.beatUnit ?? 4;

  return {
    id: `chordpro-${Date.now()}`,
    meta: {
      title,
      artist: meta?.artist ?? 'Unknown Artist',
      key: meta?.key ?? 'C',
      capo: meta?.capo ?? 0,
      tuning: meta?.tuning ?? 'high-g',
      bpm,
      timeSignature: { beatsPerBar, beatUnit },
      durationSec: meta?.durationSec ?? 0,
      difficulty: meta?.difficulty ?? 'beginner',
      tags: meta?.tags ?? [],
      source: meta?.source ?? 'chordpro',
    },
    sections: [],
    beatGrid: [],
    chords: [],
    tracks: {
      ukuleleRefNotes: [],
    },
  };
}
