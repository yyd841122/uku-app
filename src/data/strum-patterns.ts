import type { StrumPattern } from '../contracts';

/**
 * 6+ common ukulele strumming patterns covering 4/4, 3/4, chuck/mute, and arpeggio styles.
 */
export const STRUM_PATTERNS: StrumPattern[] = [
  {
    id: 'island-4-4',
    name: '经典民谣扫 (D - D U - U D U)',
    description: '最常用的 4/4 尤克里里海岛民谣扫弦型',
    beatsPerBar: 4,
    subdivisionsPerBeat: 2,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 1, beatOffset: 0.5, direction: '-' },
      { subdivisionIndex: 2, beatOffset: 1, direction: 'D' },
      { subdivisionIndex: 3, beatOffset: 1.5, direction: 'U' },
      { subdivisionIndex: 4, beatOffset: 2, direction: '-' },
      { subdivisionIndex: 5, beatOffset: 2.5, direction: 'U' },
      { subdivisionIndex: 6, beatOffset: 3, direction: 'D', accent: true },
      { subdivisionIndex: 7, beatOffset: 3.5, direction: 'U' },
    ],
  },
  {
    id: 'basic-quarter-4-4',
    name: '基础四分扫 (D D D D)',
    description: '新手入门四拍均匀下扫',
    beatsPerBar: 4,
    subdivisionsPerBeat: 1,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 1, beatOffset: 1, direction: 'D' },
      { subdivisionIndex: 2, beatOffset: 2, direction: 'D', accent: true },
      { subdivisionIndex: 3, beatOffset: 3, direction: 'D' },
    ],
  },
  {
    id: 'pop-eighth-4-4',
    name: '八分流行扫 (D U D U D U D U)',
    description: '轻快连贯的 4/4 八分音符上下扫',
    beatsPerBar: 4,
    subdivisionsPerBeat: 2,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 1, beatOffset: 0.5, direction: 'U' },
      { subdivisionIndex: 2, beatOffset: 1, direction: 'D' },
      { subdivisionIndex: 3, beatOffset: 1.5, direction: 'U' },
      { subdivisionIndex: 4, beatOffset: 2, direction: 'D', accent: true },
      { subdivisionIndex: 5, beatOffset: 2.5, direction: 'U' },
      { subdivisionIndex: 6, beatOffset: 3, direction: 'D' },
      { subdivisionIndex: 7, beatOffset: 3.5, direction: 'U' },
    ],
  },
  {
    id: 'chuck-pop-4-4',
    name: '切音闷音扫 (D X U - U X U)',
    description: '带 2/4 拍切音（Chuck）的律动扫弦',
    beatsPerBar: 4,
    subdivisionsPerBeat: 2,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 2, beatOffset: 1, direction: 'X', accent: true },
      { subdivisionIndex: 3, beatOffset: 1.5, direction: 'U' },
      { subdivisionIndex: 5, beatOffset: 2.5, direction: 'U' },
      { subdivisionIndex: 6, beatOffset: 3, direction: 'X', accent: true },
      { subdivisionIndex: 7, beatOffset: 3.5, direction: 'U' },
    ],
  },
  {
    id: 'waltz-3-4',
    name: '三拍华尔兹 (D D U D U)',
    description: '优美的 3/4 拍强弱弱抒情扫弦',
    beatsPerBar: 3,
    subdivisionsPerBeat: 2,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 2, beatOffset: 1, direction: 'D' },
      { subdivisionIndex: 3, beatOffset: 1.5, direction: 'U' },
      { subdivisionIndex: 4, beatOffset: 2, direction: 'D' },
      { subdivisionIndex: 5, beatOffset: 2.5, direction: 'U' },
    ],
  },
  {
    id: 'arpeggio-4-4',
    name: '分解琶音 (P-I-M-A 抒情分解)',
    description: '柔和的 4/4 分解伴奏节奏型',
    beatsPerBar: 4,
    subdivisionsPerBeat: 2,
    steps: [
      { subdivisionIndex: 0, beatOffset: 0, direction: 'D', accent: true },
      { subdivisionIndex: 1, beatOffset: 0.5, direction: 'U' },
      { subdivisionIndex: 2, beatOffset: 1, direction: 'D' },
      { subdivisionIndex: 3, beatOffset: 1.5, direction: 'U' },
      { subdivisionIndex: 4, beatOffset: 2, direction: 'D', accent: true },
      { subdivisionIndex: 5, beatOffset: 2.5, direction: 'U' },
      { subdivisionIndex: 6, beatOffset: 3, direction: 'D' },
      { subdivisionIndex: 7, beatOffset: 3.5, direction: 'U' },
    ],
  },
];

export function getStrumPattern(id: string): StrumPattern | undefined {
  return STRUM_PATTERNS.find((p) => p.id === id);
}
