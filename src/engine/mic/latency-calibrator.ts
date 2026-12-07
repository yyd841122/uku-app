/**
 * 4-beat interactive round-trip audio latency calibrator.
 * Pairs user clap/tap onset timestamps against metronome click timestamps,
 * rejects outliers via MAD/IQR filtering, and outputs median calibrationOffsetMs.
 */

import type { CalibrationResult } from '../../contracts';

export interface CalibrationBeatPair {
  readonly beatIndex: number;
  readonly beatTimeMs: number;
  readonly onsetTimeMs: number;
  readonly deltaMs: number;
}

export class LatencyCalibrator {
  private readonly beatTimestampsMs: number[] = [];
  private readonly pairs: CalibrationBeatPair[] = [];
  private readonly maxWindowMs: number;
  private readonly minWindowMs: number;

  constructor(options: { minWindowMs?: number; maxWindowMs?: number } = {}) {
    this.minWindowMs = options.minWindowMs ?? -30;
    this.maxWindowMs = options.maxWindowMs ?? 450;
  }

  reset(): void {
    this.beatTimestampsMs.length = 0;
    this.pairs.length = 0;
  }

  recordBeat(beatTimeMs: number): number {
    this.beatTimestampsMs.push(beatTimeMs);
    return this.beatTimestampsMs.length - 1;
  }

  recordOnset(onsetTimeMs: number): CalibrationBeatPair | null {
    if (this.beatTimestampsMs.length === 0) return null;

    // Match onset to the most recent beat within [minWindowMs, maxWindowMs]
    let matchedIdx = -1;
    let matchedDelta = 0;

    for (let i = this.beatTimestampsMs.length - 1; i >= 0; i--) {
      const delta = onsetTimeMs - this.beatTimestampsMs[i];
      if (delta >= this.minWindowMs && delta <= this.maxWindowMs) {
        // Avoid double-recording for the same beat
        if (!this.pairs.some((p) => p.beatIndex === i)) {
          matchedIdx = i;
          matchedDelta = delta;
        }
        break;
      }
    }

    if (matchedIdx === -1) return null;

    const pair: CalibrationBeatPair = {
      beatIndex: matchedIdx,
      beatTimeMs: this.beatTimestampsMs[matchedIdx],
      onsetTimeMs,
      deltaMs: Math.round(matchedDelta * 10) / 10,
    };
    this.pairs.push(pair);
    return pair;
  }

  getPairs(): readonly CalibrationBeatPair[] {
    return this.pairs;
  }

  computeResult(): CalibrationResult {
    const rawSamples = this.pairs.map((p) => p.deltaMs);
    if (rawSamples.length === 0) {
      return {
        offsetMs: 0,
        samplesMs: [],
        confidence: 0,
        completedAt: new Date().toISOString(),
      };
    }

    const filtered = filterOutliers(rawSamples);
    const median = computeMedian(filtered);
    const clampedOffset = Math.max(0, Math.round(median));

    // Confidence based on sample count (target 4) and consistency (low spread)
    const countFactor = Math.min(1, filtered.length / 4);
    const spread = computeMad(filtered, median);
    const consistencyFactor = Math.max(0.2, 1 - spread / 80);
    const confidence = Math.round(countFactor * consistencyFactor * 100) / 100;

    return {
      offsetMs: clampedOffset,
      samplesMs: filtered.map((v) => Math.round(v)),
      confidence,
      completedAt: new Date().toISOString(),
    };
  }
}

export function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function computeMad(values: readonly number[], median: number): number {
  if (values.length === 0) return 0;
  const deviations = values.map((v) => Math.abs(v - median));
  return computeMedian(deviations);
}

/**
 * Reject extreme outliers using median absolute deviation (MAD).
 */
export function filterOutliers(samples: readonly number[]): number[] {
  if (samples.length <= 2) return [...samples];
  const median = computeMedian(samples);
  const mad = computeMad(samples, median);
  const tolerance = Math.max(35, mad * 2.5);
  const kept = samples.filter((s) => Math.abs(s - median) <= tolerance);
  return kept.length > 0 ? kept : [...samples];
}
