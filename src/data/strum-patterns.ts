import type { StrumPattern } from '../contracts';

/**
 * Step 0 stub — Track A will replace this with the full strum patterns catalog.
 */
export const STRUM_PATTERNS: StrumPattern[] = [
  {
    id: 'island-4-4',
    name: 'Island Strum (D DU UDU)',
    description: 'Classic 4/4 ukulele strumming pattern',
    beatsPerBar: 4,
    subdivisionsPerBeat: 2,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 2, beatOffset: 1, direction: 'D' },
      { subdivisionIndex: 3, beatOffset: 1.5, direction: 'U' },
      { subdivisionIndex: 5, beatOffset: 2.5, direction: 'U' },
      { subdivisionIndex: 6, beatOffset: 3, direction: 'D' },
      { subdivisionIndex: 7, beatOffset: 3.5, direction: 'U' },
    ],
  },
];

export function getStrumPattern(id: string): StrumPattern | undefined {
  return STRUM_PATTERNS.find((p) => p.id === id);
}
