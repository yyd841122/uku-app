import type { DifficultyLevel, TuningMode, UkuleleVoicing } from '../contracts';

/**
 * Standard open-string MIDI pitches in G-C-E-A order.
 */
export const UKULELE_OPEN_MIDI: Record<TuningMode, readonly [number, number, number, number]> = {
  'high-g': [67, 60, 64, 69], // G4, C4, E4, A4
  'low-g': [55, 60, 64, 69],  // G3, C4, E4, A4
};

/**
 * 39+ ukulele chord voicings (35 distinct chord symbols + alternate voicings for DP optimization).
 * String order: [G, C, E, A].
 */
export const CHORDS_DB: UkuleleVoicing[] = [
  // --- Major ---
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
  {
    id: 'C-pos3',
    symbol: 'C',
    name: 'C Major (Pos 3)',
    frets: [5, 4, 3, 3],
    fingers: [3, 2, 1, 1],
    baseFret: 3,
    barres: [3],
    pitchClasses: [0, 4, 7],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'G-open',
    symbol: 'G',
    name: 'G Major',
    frets: [0, 2, 3, 2],
    fingers: [0, 1, 3, 2],
    baseFret: 1,
    pitchClasses: [7, 11, 2],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'G-pos5',
    symbol: 'G',
    name: 'G Major (Pos 5)',
    frets: [4, 2, 3, 5],
    fingers: [3, 1, 2, 4],
    baseFret: 2,
    pitchClasses: [7, 11, 2],
    difficulty: 'advanced',
    tuning: 'high-g',
  },
  {
    id: 'F-open',
    symbol: 'F',
    name: 'F Major',
    frets: [2, 0, 1, 0],
    fingers: [2, 0, 1, 0],
    baseFret: 1,
    pitchClasses: [5, 9, 0],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'F-pos5',
    symbol: 'F',
    name: 'F Major (Pos 5)',
    frets: [5, 5, 5, 8],
    fingers: [1, 1, 1, 4],
    baseFret: 5,
    barres: [5],
    pitchClasses: [5, 9, 0],
    difficulty: 'advanced',
    tuning: 'high-g',
  },
  {
    id: 'D-open',
    symbol: 'D',
    name: 'D Major',
    frets: [2, 2, 2, 0],
    fingers: [1, 2, 3, 0],
    baseFret: 1,
    pitchClasses: [2, 6, 9],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'D-pos5',
    symbol: 'D',
    name: 'D Major (Barre 2)',
    frets: [2, 2, 2, 5],
    fingers: [1, 1, 1, 4],
    baseFret: 2,
    barres: [2],
    pitchClasses: [2, 6, 9],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'A-open',
    symbol: 'A',
    name: 'A Major',
    frets: [2, 1, 0, 0],
    fingers: [2, 1, 0, 0],
    baseFret: 1,
    pitchClasses: [9, 1, 4],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'E-open',
    symbol: 'E',
    name: 'E Major',
    frets: [4, 4, 4, 2],
    fingers: [2, 3, 4, 1],
    baseFret: 2,
    pitchClasses: [4, 8, 11],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'B-open',
    symbol: 'B',
    name: 'B Major',
    frets: [4, 3, 2, 2],
    fingers: [3, 2, 1, 1],
    baseFret: 2,
    barres: [2],
    pitchClasses: [11, 3, 6],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Bb-open',
    symbol: 'Bb',
    name: 'Bb Major',
    frets: [3, 2, 1, 1],
    fingers: [3, 2, 1, 1],
    baseFret: 1,
    barres: [1],
    pitchClasses: [10, 2, 5],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Eb-open',
    symbol: 'Eb',
    name: 'Eb Major',
    frets: [0, 3, 3, 1],
    fingers: [0, 2, 3, 1],
    baseFret: 1,
    pitchClasses: [3, 7, 10],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Ab-open',
    symbol: 'Ab',
    name: 'Ab Major',
    frets: [5, 3, 4, 3],
    fingers: [3, 1, 2, 1],
    baseFret: 3,
    barres: [3],
    pitchClasses: [8, 0, 3],
    difficulty: 'advanced',
    tuning: 'high-g',
  },

  // --- Minor ---
  {
    id: 'Am-open',
    symbol: 'Am',
    name: 'A Minor',
    frets: [2, 0, 0, 0],
    fingers: [2, 0, 0, 0],
    baseFret: 1,
    pitchClasses: [9, 0, 4],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Am-pos3',
    symbol: 'Am',
    name: 'A Minor (Pos 3)',
    frets: [2, 4, 5, 3],
    fingers: [1, 3, 4, 2],
    baseFret: 2,
    pitchClasses: [9, 0, 4],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Dm-open',
    symbol: 'Dm',
    name: 'D Minor',
    frets: [2, 2, 1, 0],
    fingers: [2, 3, 1, 0],
    baseFret: 1,
    pitchClasses: [2, 5, 9],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Em-open',
    symbol: 'Em',
    name: 'E Minor',
    frets: [0, 4, 3, 2],
    fingers: [0, 3, 2, 1],
    baseFret: 1,
    pitchClasses: [4, 7, 11],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Bm-open',
    symbol: 'Bm',
    name: 'B Minor',
    frets: [4, 2, 2, 2],
    fingers: [3, 1, 1, 1],
    baseFret: 2,
    barres: [2],
    pitchClasses: [11, 2, 6],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'F#m-open',
    symbol: 'F#m',
    name: 'F# Minor',
    frets: [2, 1, 2, 0],
    fingers: [2, 1, 3, 0],
    baseFret: 1,
    pitchClasses: [6, 9, 1],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'C#m-open',
    symbol: 'C#m',
    name: 'C# Minor',
    frets: [6, 4, 4, 4],
    fingers: [3, 1, 1, 1],
    baseFret: 4,
    barres: [4],
    pitchClasses: [1, 4, 8],
    difficulty: 'advanced',
    tuning: 'high-g',
  },
  {
    id: 'Fm-open',
    symbol: 'Fm',
    name: 'F Minor',
    frets: [1, 0, 1, 3],
    fingers: [1, 0, 2, 4],
    baseFret: 1,
    pitchClasses: [5, 8, 0],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Gm-open',
    symbol: 'Gm',
    name: 'G Minor',
    frets: [0, 2, 3, 1],
    fingers: [0, 2, 3, 1],
    baseFret: 1,
    pitchClasses: [7, 10, 2],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Cm-open',
    symbol: 'Cm',
    name: 'C Minor',
    frets: [0, 3, 3, 3],
    fingers: [0, 1, 2, 3],
    baseFret: 1,
    barres: [3],
    pitchClasses: [0, 3, 7],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },

  // --- Dominant 7th ---
  {
    id: 'G7-open',
    symbol: 'G7',
    name: 'G Dominant 7',
    frets: [0, 2, 1, 2],
    fingers: [0, 2, 1, 3],
    baseFret: 1,
    pitchClasses: [7, 11, 2, 5],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'C7-open',
    symbol: 'C7',
    name: 'C Dominant 7',
    frets: [0, 0, 0, 1],
    fingers: [0, 0, 0, 1],
    baseFret: 1,
    pitchClasses: [0, 4, 7, 10],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'D7-open',
    symbol: 'D7',
    name: 'D Dominant 7',
    frets: [2, 2, 2, 3],
    fingers: [1, 1, 1, 2],
    baseFret: 1,
    barres: [2],
    pitchClasses: [2, 6, 9, 0],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'E7-open',
    symbol: 'E7',
    name: 'E Dominant 7',
    frets: [1, 2, 0, 2],
    fingers: [1, 2, 0, 3],
    baseFret: 1,
    pitchClasses: [4, 8, 11, 2],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'A7-open',
    symbol: 'A7',
    name: 'A Dominant 7',
    frets: [0, 1, 0, 0],
    fingers: [0, 1, 0, 0],
    baseFret: 1,
    pitchClasses: [9, 1, 4, 7],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'F7-open',
    symbol: 'F7',
    name: 'F Dominant 7',
    frets: [2, 3, 1, 3],
    fingers: [2, 3, 1, 4],
    baseFret: 1,
    pitchClasses: [5, 9, 0, 3],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'B7-open',
    symbol: 'B7',
    name: 'B Dominant 7',
    frets: [2, 3, 2, 2],
    fingers: [1, 2, 1, 1],
    baseFret: 2,
    barres: [2],
    pitchClasses: [11, 3, 6, 9],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },

  // --- Major 7th & Minor 7th ---
  {
    id: 'Cmaj7-open',
    symbol: 'Cmaj7',
    name: 'C Major 7',
    frets: [0, 0, 0, 2],
    fingers: [0, 0, 0, 2],
    baseFret: 1,
    pitchClasses: [0, 4, 7, 11],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Fmaj7-open',
    symbol: 'Fmaj7',
    name: 'F Major 7',
    frets: [5, 5, 0, 0],
    fingers: [1, 2, 0, 0],
    baseFret: 1,
    pitchClasses: [5, 9, 0, 4],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Gmaj7-open',
    symbol: 'Gmaj7',
    name: 'G Major 7',
    frets: [0, 2, 2, 2],
    fingers: [0, 1, 2, 3],
    baseFret: 1,
    pitchClasses: [7, 11, 2, 6],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Am7-open',
    symbol: 'Am7',
    name: 'A Minor 7',
    frets: [0, 0, 0, 0],
    fingers: [0, 0, 0, 0],
    baseFret: 1,
    pitchClasses: [9, 0, 4, 7],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Dm7-open',
    symbol: 'Dm7',
    name: 'D Minor 7',
    frets: [2, 2, 1, 3],
    fingers: [2, 3, 1, 4],
    baseFret: 1,
    pitchClasses: [2, 5, 9, 0],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Em7-open',
    symbol: 'Em7',
    name: 'E Minor 7',
    frets: [0, 2, 0, 2],
    fingers: [0, 1, 0, 2],
    baseFret: 1,
    pitchClasses: [4, 7, 11, 2],
    difficulty: 'beginner',
    tuning: 'high-g',
  },

  // --- Suspended ---
  {
    id: 'Gsus4-open',
    symbol: 'Gsus4',
    name: 'G Suspended 4',
    frets: [0, 2, 3, 3],
    fingers: [0, 1, 2, 3],
    baseFret: 1,
    pitchClasses: [7, 0, 2],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Csus4-open',
    symbol: 'Csus4',
    name: 'C Suspended 4',
    frets: [0, 0, 1, 3],
    fingers: [0, 0, 1, 3],
    baseFret: 1,
    pitchClasses: [0, 5, 7],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Asus4-open',
    symbol: 'Asus4',
    name: 'A Suspended 4',
    frets: [2, 2, 0, 0],
    fingers: [1, 2, 0, 0],
    baseFret: 1,
    pitchClasses: [9, 2, 4],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Dsus2-open',
    symbol: 'Dsus2',
    name: 'D Suspended 2',
    frets: [2, 2, 0, 0],
    fingers: [1, 2, 0, 0],
    baseFret: 1,
    pitchClasses: [2, 4, 9],
    difficulty: 'beginner',
    tuning: 'high-g',
  },
  {
    id: 'Esus4-open',
    symbol: 'Esus4',
    name: 'E Suspended 4',
    frets: [2, 4, 0, 2],
    fingers: [1, 3, 0, 2],
    baseFret: 1,
    pitchClasses: [4, 9, 11],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Bm7-open',
    symbol: 'Bm7',
    name: 'B Minor 7',
    frets: [2, 2, 2, 2],
    fingers: [1, 1, 1, 1],
    baseFret: 2,
    barres: [2],
    pitchClasses: [11, 2, 6, 9],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
  {
    id: 'Gm7-open',
    symbol: 'Gm7',
    name: 'G Minor 7',
    frets: [0, 2, 1, 1],
    fingers: [0, 2, 1, 1],
    baseFret: 1,
    barres: [1],
    pitchClasses: [7, 10, 2, 5],
    difficulty: 'intermediate',
    tuning: 'high-g',
  },
];

const ENHARMONIC_ALIASES: Readonly<Record<string, string>> = {
  'A#': 'Bb',
  'D#': 'Eb',
  'G#': 'Ab',
  'Gb': 'F#',
  'Db': 'C#',
  'Gbm': 'F#m',
  'Dbm': 'C#m',
  'A#m': 'Bbm',
};

export function normalizeChordSymbol(symbol: string): string {
  const trimmed = symbol.trim();
  if (!trimmed) return 'C';
  // Strip slash bass note (e.g. "C/G" -> "C") if direct match not found
  const base = trimmed.includes('/') ? trimmed.split('/')[0] ?? trimmed : trimmed;
  return ENHARMONIC_ALIASES[base] ?? base;
}

export function getChordVoicing(symbol: string): UkuleleVoicing | undefined {
  const exact = CHORDS_DB.find((v) => v.symbol === symbol.trim());
  if (exact) return exact;
  const normalized = normalizeChordSymbol(symbol);
  return CHORDS_DB.find((v) => v.symbol === normalized);
}

export function getChordVoicingById(id: string): UkuleleVoicing | undefined {
  return CHORDS_DB.find((v) => v.id === id);
}

export function getAllVoicingsForSymbol(symbol: string): UkuleleVoicing[] {
  const exact = CHORDS_DB.filter((v) => v.symbol === symbol.trim());
  if (exact.length > 0) return exact;
  const normalized = normalizeChordSymbol(symbol);
  return CHORDS_DB.filter((v) => v.symbol === normalized);
}

export function voicingToMidiNotes(
  voicing: UkuleleVoicing,
  tuning: TuningMode = 'high-g'
): number[] {
  const openMidi = UKULELE_OPEN_MIDI[tuning];
  const notes: number[] = [];
  for (let i = 0; i < 4; i++) {
    const fret = voicing.frets[i] ?? 0;
    if (fret >= 0) {
      notes.push((openMidi[i] ?? 60) + fret);
    }
  }
  return notes;
}

const DIFFICULTY_COST: Record<DifficultyLevel, number> = {
  beginner: 0,
  intermediate: 0.8,
  advanced: 1.8,
};

function meanFret(v: UkuleleVoicing): number {
  const pressed = v.frets.filter((f) => f > 0);
  if (pressed.length === 0) return 0;
  return pressed.reduce((acc, f) => acc + f, 0) / pressed.length;
}

function voicingIntrinsicCost(v: UkuleleVoicing): number {
  return meanFret(v) * 0.25 + DIFFICULTY_COST[v.difficulty];
}

export function voicingTransitionCost(
  from: UkuleleVoicing,
  to: UkuleleVoicing
): number {
  let fretDelta = 0;
  for (let i = 0; i < 4; i++) {
    const a = Math.max(0, from.frets[i] ?? 0);
    const b = Math.max(0, to.frets[i] ?? 0);
    fretDelta += Math.abs(a - b);
  }
  const handShift = Math.abs(meanFret(from) - meanFret(to));
  return fretDelta + handShift * 0.6;
}

/**
 * Dynamic Programming voicing optimizer:
 * Picks the sequence of ukulele voicings minimizing total finger displacement + playability cost.
 */
export function optimizeChordVoicings(symbols: readonly string[]): UkuleleVoicing[] {
  if (symbols.length === 0) return [];

  const fallback = CHORDS_DB[0]!;
  const candidatesPerStep: UkuleleVoicing[][] = symbols.map((sym) => {
    const list = getAllVoicingsForSymbol(sym);
    return list.length > 0 ? list : [fallback];
  });

  const n = candidatesPerStep.length;
  const dpCost: number[][] = [];
  const dpPrev: number[][] = [];

  // Initialize step 0
  dpCost.push(candidatesPerStep[0]!.map((v) => voicingIntrinsicCost(v)));
  dpPrev.push(candidatesPerStep[0]!.map(() => -1));

  for (let t = 1; t < n; t++) {
    const currList = candidatesPerStep[t]!;
    const prevList = candidatesPerStep[t - 1]!;
    const prevCosts = dpCost[t - 1]!;

    const currCosts: number[] = [];
    const currPrev: number[] = [];

    for (let j = 0; j < currList.length; j++) {
      const currV = currList[j]!;
      const intrinsic = voicingIntrinsicCost(currV);
      let bestCost = Number.POSITIVE_INFINITY;
      let bestPrevIdx = 0;

      for (let i = 0; i < prevList.length; i++) {
        const candidateCost =
          (prevCosts[i] ?? 0) +
          voicingTransitionCost(prevList[i]!, currV) +
          intrinsic;
        if (candidateCost < bestCost) {
          bestCost = candidateCost;
          bestPrevIdx = i;
        }
      }

      currCosts.push(bestCost);
      currPrev.push(bestPrevIdx);
    }

    dpCost.push(currCosts);
    dpPrev.push(currPrev);
  }

  // Backtrack from best final state
  const lastCosts = dpCost[n - 1]!;
  let bestIdx = 0;
  let bestFinal = Number.POSITIVE_INFINITY;
  for (let j = 0; j < lastCosts.length; j++) {
    if ((lastCosts[j] ?? Number.POSITIVE_INFINITY) < bestFinal) {
      bestFinal = lastCosts[j]!;
      bestIdx = j;
    }
  }

  const result: UkuleleVoicing[] = new Array(n);
  let idx = bestIdx;
  for (let t = n - 1; t >= 0; t--) {
    result[t] = candidatesPerStep[t]![idx]!;
    idx = dpPrev[t]![idx] ?? 0;
  }

  return result;
}
