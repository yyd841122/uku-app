import type { UkuleleVoicing } from '../contracts';

/**
 * Step 0 stub — Track A will replace this with the full 30+ ukulele chords database.
 */
export const CHORDS_DB: UkuleleVoicing[] = [
  {
    id: 'C-open',
    symbol: 'C',
    name: 'C Major',
    frets: [0, 0, 0, 3],
    fingers: [0, 0, 0, 3],
    baseFret: 1,
    pitchClasses: [0, 4, 7],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
];

export function getChordVoicing(symbol: string): UkuleleVoicing | undefined {
  const normalized = symbol.trim();
  return CHORDS_DB.find((v) => v.symbol === normalized);
}
