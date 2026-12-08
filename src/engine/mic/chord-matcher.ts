/**
 * Guided Chord Template Matcher for Ukulele Strumming.
 * Combines 12-bin chromagram cosine similarity with Guided Verification
 * that inspects distinguishing pitch classes between confusion pairs
 * (e.g. C vs Am, F vs Dm, G vs Em, G vs G7).
 */

import type { TuningMode } from '../../contracts';
import { getChordVoicing, voicingToMidiNotes } from '../../data/chords-db';
import { computeChroma } from './chroma-dsp';

export interface ChordTemplate {
  readonly symbol: string;
  /** Pitch classes 0..11 (C=0, C#=1, ..., B=11). */
  readonly pitchClasses: readonly number[];
  /** L2-normalized 12-dim template vector. */
  readonly vector: Float32Array;
}

const ROOT_TO_PC: Readonly<Record<string, number>> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

const QUALITY_INTERVALS: Readonly<Record<string, readonly number[]>> = {
  '': [0, 4, 7],
  maj: [0, 4, 7],
  m: [0, 3, 7],
  min: [0, 3, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '6': [0, 4, 7, 9],
  m6: [0, 3, 7, 9],
  add9: [0, 4, 7, 2],
};

function buildTemplateVector(pitchClasses: readonly number[]): Float32Array {
  const vec = new Float32Array(12);
  for (let i = 0; i < pitchClasses.length; i++) {
    const pc = ((pitchClasses[i] % 12) + 12) % 12;
    // Give root slightly higher weight (1.15) while keeping chord tones balanced
    vec[pc] = i === 0 ? 1.15 : 1.0;
  }
  let normSq = 0;
  for (let i = 0; i < 12; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < 12; i++) vec[i] /= norm;
  return vec;
}

/**
 * Build a 12-bin L2-normalized template weighted by the actual 4-string ukulele
 * voicing multiplicity (e.g. C [0,0,0,3] -> C:2, E:1, G:1).
 * Returns null if the chord symbol is not found in the ukulele voicing table.
 */
export function buildVoicingWeightedVector(
  symbol: string,
  tuning: TuningMode = 'high-g'
): Float32Array | null {
  const normSym = normalizeChordSymbol(symbol);
  const voicing = getChordVoicing(normSym);
  if (!voicing) return null;
  const midiNotes = voicingToMidiNotes(voicing, tuning);
  if (midiNotes.length === 0) return null;

  const vec = new Float32Array(12);
  for (const midi of midiNotes) {
    const pc = ((midi % 12) + 12) % 12;
    vec[pc] += 1;
  }
  let normSq = 0;
  for (let i = 0; i < 12; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < 12; i++) vec[i] /= norm;
  return vec;
}

export function normalizeChordSymbol(symbol: string): string {
  const trimmed = symbol.trim();
  // Strip slash bass if present (e.g. C/G -> C)
  const slashIdx = trimmed.indexOf('/');
  return slashIdx > 0 ? trimmed.slice(0, slashIdx) : trimmed;
}

export function parseChordSymbolToPitchClasses(symbol: string): number[] | null {
  const norm = normalizeChordSymbol(symbol);
  const match = /^([A-G][#b]?)(.*)$/.exec(norm);
  if (!match) return null;
  const rootPc = ROOT_TO_PC[match[1]];
  if (rootPc === undefined) return null;
  const quality = match[2];
  const intervals = QUALITY_INTERVALS[quality];
  if (!intervals) return null;
  return intervals.map((iv) => (rootPc + iv) % 12);
}

const CORE_CHORD_SYMBOLS = [
  'C',
  'Cm',
  'C7',
  'Cmaj7',
  'D',
  'Dm',
  'D7',
  'Dm7',
  'E',
  'Em',
  'E7',
  'Em7',
  'F',
  'Fm',
  'Fmaj7',
  'G',
  'Gm',
  'G7',
  'Gmaj7',
  'A',
  'Am',
  'A7',
  'Am7',
  'B',
  'Bm',
  'B7',
  'Bb',
  'Eb',
  'Ab',
  'F#m',
  'C#m',
] as const;

/** Confusion pairs that share >= 2 chord tones and require explicit differential verification. */
const CONFUSION_RIVALS: Readonly<Record<string, readonly string[]>> = {
  C: ['Am', 'Em', 'Cmaj7'],
  Am: ['C', 'F', 'Am7'],
  F: ['Dm', 'Am', 'Fmaj7'],
  Dm: ['F', 'D', 'Dm7'],
  G: ['Em', 'G7', 'Bm'],
  Em: ['G', 'C', 'Em7'],
  D: ['Dm', 'Bm', 'D7'],
  G7: ['G', 'Em', 'F'],
};

export const CHORD_TEMPLATES: readonly ChordTemplate[] = CORE_CHORD_SYMBOLS.map((symbol) => {
  const pcs = parseChordSymbolToPitchClasses(symbol) ?? [0, 4, 7];
  const voicingVec = buildVoicingWeightedVector(symbol, 'high-g');
  return {
    symbol,
    pitchClasses: pcs,
    vector: voicingVec ?? buildTemplateVector(pcs),
  };
});

const TEMPLATE_MAP = new Map<string, ChordTemplate>(
  CHORD_TEMPLATES.map((t) => [t.symbol, t])
);

export function getOrCreateChordTemplate(symbol: string): ChordTemplate | null {
  const norm = normalizeChordSymbol(symbol);
  const existing = TEMPLATE_MAP.get(norm);
  if (existing) return existing;
  const pcs = parseChordSymbolToPitchClasses(norm);
  if (!pcs) return null;
  const voicingVec = buildVoicingWeightedVector(norm, 'high-g');
  const created: ChordTemplate = {
    symbol: norm,
    pitchClasses: pcs,
    vector: voicingVec ?? buildTemplateVector(pcs),
  };
  TEMPLATE_MAP.set(norm, created);
  return created;
}

function cosineSimilarity(a: readonly number[] | Float32Array, b: Float32Array): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < 12; i++) {
    const va = a[i] ?? 0;
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA * normB);
  return denom > 1e-12 ? dot / denom : 0;
}

/**
 * Compute chord score combining cosine similarity with out-of-chord penalty
 * and chord-tone coverage bonus (so 4-note chords like G7 are separated from 3-note G).
 */
function scoreTemplate(
  chroma: readonly number[] | Float32Array,
  template: ChordTemplate
): number {
  const cos = cosineSimilarity(chroma, template.vector);
  const pcSet = new Set(template.pitchClasses);

  let inChordEnergy = 0;
  let outChordEnergy = 0;
  let presentTones = 0;

  for (let pc = 0; pc < 12; pc++) {
    const val = chroma[pc] ?? 0;
    if (pcSet.has(pc)) {
      inChordEnergy += val;
      if (val >= 0.14) presentTones += 1;
    } else {
      outChordEnergy += val;
    }
  }

  const coverage = presentTones / template.pitchClasses.length;
  const totalEnergy = inChordEnergy + outChordEnergy + 1e-9;
  const purity = inChordEnergy / totalEnergy;

  // Penalize missing required tones (especially 7th in G7 or 3rd in triads)
  return cos * 0.55 + purity * 0.25 + coverage * 0.2;
}

export interface ChordMatchResult {
  readonly detectedSymbol: string | null;
  readonly expectedSymbol: string | null;
  readonly confidence: number;
  readonly isMatch: boolean;
  readonly topCandidates: readonly { symbol: string; score: number }[];
}

export interface MatchChordOptions {
  /** Closed-set chord symbols for the active song. When non-empty, narrows both candidates and rivals. */
  readonly allowedSymbols?: readonly string[] | null;
}

/**
 * Match a 12-bin chromagram against ukulele chord templates.
 * When `expectedSymbol` is provided, runs Guided Verification to accurately
 * distinguish closely related confusion pairs (e.g. C vs Am, F vs Dm, G vs G7).
 * When `options.allowedSymbols` is non-empty, strictly restricts matching and
 * rival checks to the song's closed chord vocabulary (plus `expectedSymbol`).
 */
export function matchChord(
  chroma: readonly number[] | Float32Array,
  expectedSymbol: string | null = null,
  minConfidence = 0.55,
  options?: MatchChordOptions
): ChordMatchResult {
  // Check if chromagram has meaningful energy
  let energy = 0;
  for (let i = 0; i < 12; i++) energy += (chroma[i] ?? 0) * (chroma[i] ?? 0);
  if (energy < 1e-6) {
    return {
      detectedSymbol: null,
      expectedSymbol,
      confidence: 0,
      isMatch: false,
      topCandidates: [],
    };
  }

  const normalizedExpected = expectedSymbol ? normalizeChordSymbol(expectedSymbol) : null;

  // Build closed-set candidate list when allowedSymbols is provided and non-empty
  let allowedSet: Set<string> | null = null;
  let candidates: ChordTemplate[];
  if (options?.allowedSymbols && options.allowedSymbols.length > 0) {
    allowedSet = new Set<string>();
    for (const rawSym of options.allowedSymbols) {
      const norm = normalizeChordSymbol(rawSym);
      if (norm) allowedSet.add(norm);
    }
    if (normalizedExpected) {
      allowedSet.add(normalizedExpected);
    }
    candidates = [];
    for (const sym of allowedSet) {
      const tpl = getOrCreateChordTemplate(sym);
      if (tpl) candidates.push(tpl);
    }
    if (candidates.length === 0) {
      candidates = [...CHORD_TEMPLATES];
      allowedSet = null;
    }
  } else {
    candidates = [...CHORD_TEMPLATES];
    if (normalizedExpected && !TEMPLATE_MAP.has(normalizedExpected)) {
      const custom = getOrCreateChordTemplate(normalizedExpected);
      if (custom) candidates.push(custom);
    }
  }

  const scored = candidates
    .map((tpl) => ({
      template: tpl,
      score: scoreTemplate(chroma, tpl),
    }))
    .sort((a, b) => b.score - a.score);

  const topCandidates = scored.slice(0, 5).map((item) => ({
    symbol: item.template.symbol,
    score: Math.round(item.score * 1000) / 1000,
  }));

  const best = scored[0];

  // Guided Verification when expected chord is known
  if (normalizedExpected) {
    const expectedTpl = getOrCreateChordTemplate(normalizedExpected);
    if (expectedTpl) {
      const expectedEntry = scored.find((s) => s.template.symbol === normalizedExpected);
      const expectedScore = expectedEntry ? expectedEntry.score : scoreTemplate(chroma, expectedTpl);

      // Check distinguishing pitch classes against top candidate and known confusion rivals
      const rawRivals = new Set<string>([
        best.template.symbol,
        ...(CONFUSION_RIVALS[normalizedExpected] ?? []),
      ]);
      rawRivals.delete(normalizedExpected);

      // In closed-set mode, never let an out-of-song rival (e.g. Cmaj7/Am7) defeat expected
      const rivalsToCheck = allowedSet
        ? new Set<string>(Array.from(rawRivals).filter((sym) => allowedSet!.has(sym)))
        : rawRivals;

      let defeatedByRival: { symbol: string; score: number } | null = null;
      const expectedPcSet = new Set(expectedTpl.pitchClasses);

      for (const rivalSym of rivalsToCheck) {
        const rivalTpl = getOrCreateChordTemplate(rivalSym);
        if (!rivalTpl) continue;
        const rivalScore = scoreTemplate(chroma, rivalTpl);
        const rivalPcSet = new Set(rivalTpl.pitchClasses);

        const expectedOnly = expectedTpl.pitchClasses.filter((pc) => !rivalPcSet.has(pc));
        const rivalOnly = rivalTpl.pitchClasses.filter((pc) => !expectedPcSet.has(pc));

        const expectedDiffEnergy =
          expectedOnly.length > 0
            ? expectedOnly.reduce((acc, pc) => acc + (chroma[pc] ?? 0), 0) / expectedOnly.length
            : 0;
        const rivalDiffEnergy =
          rivalOnly.length > 0
            ? rivalOnly.reduce((acc, pc) => acc + (chroma[pc] ?? 0), 0) / rivalOnly.length
            : 0;

        // If rival has clearly stronger distinguishing tones AND higher or comparable score, reject expected
        const rivalDominatesDiff =
          rivalOnly.length > 0 &&
          rivalDiffEnergy > Math.max(0.18, expectedDiffEnergy * 1.45);
        const expectedMissingDiff =
          expectedOnly.length > 0 && expectedDiffEnergy < 0.08 && rivalScore >= expectedScore - 0.04;

        // Close-neighbor margin protection (e.g. G vs G7 sharing 3 tones):
        // when expected already meets minConfidence and rival is within +0.03 without
        // overwhelming distinguishing-tone dominance, protect expected chord.
        const withinCloseMargin =
          expectedScore >= minConfidence &&
          rivalScore - expectedScore <= 0.03 &&
          !rivalDominatesDiff;
        if (withinCloseMargin) {
          continue;
        }

        if (
          (rivalDominatesDiff && rivalScore >= expectedScore - 0.05) ||
          expectedMissingDiff ||
          rivalScore > expectedScore + 0.09
        ) {
          if (!defeatedByRival || rivalScore > defeatedByRival.score) {
            defeatedByRival = { symbol: rivalSym, score: rivalScore };
          }
        }
      }

      if (!defeatedByRival && expectedScore >= minConfidence) {
        return {
          detectedSymbol: normalizedExpected,
          expectedSymbol: normalizedExpected,
          confidence: Math.round(Math.min(1, expectedScore) * 1000) / 1000,
          isMatch: true,
          topCandidates,
        };
      }

      if (defeatedByRival) {
        return {
          detectedSymbol: defeatedByRival.symbol,
          expectedSymbol: normalizedExpected,
          confidence: Math.round(Math.min(1, defeatedByRival.score) * 1000) / 1000,
          isMatch: false,
          topCandidates,
        };
      }
    }
  }

  if (!best || best.score < minConfidence) {
    return {
      detectedSymbol: null,
      expectedSymbol: normalizedExpected,
      confidence: best ? Math.round(Math.min(1, best.score) * 1000) / 1000 : 0,
      isMatch: false,
      topCandidates,
    };
  }

  const isMatch = normalizedExpected !== null && best.template.symbol === normalizedExpected;
  return {
    detectedSymbol: best.template.symbol,
    expectedSymbol: normalizedExpected,
    confidence: Math.round(Math.min(1, best.score) * 1000) / 1000,
    isMatch,
    topCandidates,
  };
}

/**
 * Convenience pipeline: PCM -> 12-bin bandpass chromagram -> guided chord match.
 */
export function analyzePcmForChord(
  pcm: Float32Array,
  sampleRate: number,
  expectedSymbol: string | null = null,
  minConfidence = 0.55,
  options?: MatchChordOptions
): ChordMatchResult & { readonly chroma: readonly number[] } {
  const chromaVec = computeChroma(pcm, sampleRate);
  const result = matchChord(chromaVec, expectedSymbol, minConfidence, options);
  return {
    ...result,
    chroma: Array.from(chromaVec),
  };
}
