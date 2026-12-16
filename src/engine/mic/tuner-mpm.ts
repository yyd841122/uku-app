import { PitchDetector } from 'pitchy';
import type { TunerReading, TuningMode } from '../../contracts';

export interface UkuleleStringSpec {
  readonly index: 0 | 1 | 2 | 3;
  readonly name: string;
  readonly midi: number;
  readonly frequencyHz: number;
}

export const UKULELE_STRINGS: Readonly<Record<TuningMode, readonly UkuleleStringSpec[]>> = {
  'high-g': [
    { index: 0, name: 'G4', midi: 67, frequencyHz: 392.0 },
    { index: 1, name: 'C4', midi: 60, frequencyHz: 261.625565 },
    { index: 2, name: 'E4', midi: 64, frequencyHz: 329.627557 },
    { index: 3, name: 'A4', midi: 69, frequencyHz: 440.0 },
  ],
  'low-g': [
    { index: 0, name: 'G3', midi: 55, frequencyHz: 196.0 },
    { index: 1, name: 'C4', midi: 60, frequencyHz: 261.625565 },
    { index: 2, name: 'E4', midi: 64, frequencyHz: 329.627557 },
    { index: 3, name: 'A4', midi: 69, frequencyHz: 440.0 },
  ],
};

/**
 * Clamp concert pitch A4 reference frequency to [430, 450] Hz (default 440Hz).
 */
export function clampA4Hz(hz?: number): number {
  if (typeof hz !== 'number' || !Number.isFinite(hz)) return 440;
  return Math.max(430, Math.min(450, Math.round(hz * 10) / 10));
}

/**
 * Return the 4 ukulele open-string reference specs scaled to the requested A4 frequency.
 */
export function getUkuleleStrings(
  tuning: TuningMode = 'high-g',
  a4Hz = 440
): readonly UkuleleStringSpec[] {
  const safeA4 = clampA4Hz(a4Hz);
  if (safeA4 === 440) {
    return UKULELE_STRINGS[tuning];
  }
  return UKULELE_STRINGS[tuning].map((spec) => ({
    ...spec,
    frequencyHz: Math.round(safeA4 * Math.pow(2, (spec.midi - 69) / 12) * 1000000) / 1000000,
  }));
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

const detectorCache = new Map<number, PitchDetector<Float32Array>>();

function getDetector(frameSize: number): PitchDetector<Float32Array> {
  let detector = detectorCache.get(frameSize);
  if (!detector) {
    detector = PitchDetector.forFloat32Array(frameSize);
    detector.minVolumeDecibels = -55;
    detectorCache.set(frameSize, detector);
  }
  return detector;
}

export function computeRms(pcm: Float32Array): number {
  if (pcm.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / pcm.length);
}

export function centsBetween(measuredHz: number, referenceHz: number): number {
  if (measuredHz <= 0 || referenceHz <= 0) return 0;
  return 1200 * Math.log2(measuredHz / referenceHz);
}

export function frequencyToNoteInfo(
  frequencyHz: number,
  a4Hz = 440
): {
  noteName: string;
  midi: number;
  centsOffset: number;
} {
  if (frequencyHz <= 0) {
    return { noteName: '--', midi: 0, centsOffset: 0 };
  }
  const safeA4 = clampA4Hz(a4Hz);
  const midiFloat = 69 + 12 * Math.log2(frequencyHz / safeA4);
  const nearestMidi = Math.round(midiFloat);
  const noteName = `${NOTE_NAMES[((nearestMidi % 12) + 12) % 12]}${Math.floor(nearestMidi / 12) - 1}`;
  const refFreq = safeA4 * Math.pow(2, (nearestMidi - 69) / 12);
  const centsOffset = centsBetween(frequencyHz, refFreq);
  return {
    noteName,
    midi: nearestMidi,
    centsOffset: Math.round(centsOffset * 100) / 100,
  };
}

export function findNearestUkuleleString(
  frequencyHz: number,
  tuning: TuningMode = 'high-g',
  a4Hz = 440
): { stringSpec: UkuleleStringSpec; centsOffset: number } | null {
  if (frequencyHz < 120 || frequencyHz > 750) return null;
  const strings = getUkuleleStrings(tuning, a4Hz);
  let best: UkuleleStringSpec = strings[0];
  let bestAbsCents = Infinity;
  let bestCents = 0;

  for (const spec of strings) {
    const cents = centsBetween(frequencyHz, spec.frequencyHz);
    const absCents = Math.abs(cents);
    if (absCents < bestAbsCents) {
      bestAbsCents = absCents;
      bestCents = cents;
      best = spec;
    }
  }

  return {
    stringSpec: best,
    centsOffset: Math.round(bestCents * 100) / 100,
  };
}

export interface TunerOptions {
  readonly tuning?: TuningMode;
  readonly a4Hz?: number;
  readonly minRms?: number;
  readonly minClarity?: number;
  readonly inTuneToleranceCents?: number;
  readonly timestampMs?: number;
}

/**
 * Analyze a single PCM frame using Pitchy's McLeod Pitch Method (MPM).
 */
export function analyzeTunerFrame(
  pcm: Float32Array,
  sampleRate: number,
  options: TunerOptions = {}
): TunerReading {
  const tuning = options.tuning ?? 'high-g';
  const a4Hz = clampA4Hz(options.a4Hz);
  const minRms = options.minRms ?? 0.005;
  const minClarity = options.minClarity ?? 0.8;
  const inTuneToleranceCents = options.inTuneToleranceCents ?? 5;
  const timestampMs = options.timestampMs ?? Date.now();

  const rms = computeRms(pcm);
  if (pcm.length < 256 || rms < minRms) {
    return {
      frequencyHz: 0,
      clarity: 0,
      rms,
      noteName: '--',
      centsOffset: 0,
      targetStringIndex: null,
      targetStringName: null,
      inTune: false,
      timestampMs,
    };
  }

  const detector = getDetector(pcm.length);
  const [pitchHz, clarity] = detector.findPitch(pcm, sampleRate);

  if (!Number.isFinite(pitchHz) || pitchHz < 80 || pitchHz > 1600 || clarity < minClarity) {
    return {
      frequencyHz: 0,
      clarity: Number.isFinite(clarity) ? Math.max(0, Math.min(1, clarity)) : 0,
      rms,
      noteName: '--',
      centsOffset: 0,
      targetStringIndex: null,
      targetStringName: null,
      inTune: false,
      timestampMs,
    };
  }

  const noteInfo = frequencyToNoteInfo(pitchHz, a4Hz);
  const nearestStr = findNearestUkuleleString(pitchHz, tuning, a4Hz);

  // If within 250 cents (2.5 semitones) of a ukulele string, display cents relative to that target string
  const useTargetString = nearestStr !== null && Math.abs(nearestStr.centsOffset) <= 250;
  const rawCents = useTargetString ? nearestStr.centsOffset : noteInfo.centsOffset;
  const clampedCents = Math.max(-50, Math.min(50, rawCents));

  return {
    frequencyHz: Math.round(pitchHz * 100) / 100,
    clarity: Math.round(clarity * 1000) / 1000,
    rms: Math.round(rms * 10000) / 10000,
    noteName: noteInfo.noteName,
    centsOffset: Math.round(clampedCents * 100) / 100,
    targetStringIndex: useTargetString ? nearestStr.stringSpec.index : null,
    targetStringName: useTargetString ? nearestStr.stringSpec.name : null,
    inTune: useTargetString && Math.abs(rawCents) <= inTuneToleranceCents,
    timestampMs,
  };
}

export interface MedianPitchFilterOptions {
  readonly windowSize?: number;
  readonly minValidFramesToEmit?: number;
  readonly minClarity?: number;
  readonly maxJumpCents?: number;
  readonly silenceResetFrames?: number;
  readonly silenceResetMs?: number;
  readonly stringSwitchFrames?: number;
  readonly stringSwitchSpreadCents?: number;
}

/**
 * 5-frame median pitch filter with transient-spike rejection (> 200 cents) and
 * deadlock-free string switching:
 * 1) Automatically resets after >= 3 silent/low-clarity frames OR >= 350ms gap.
 * 2) Accepts an intentional string switch when 3 consecutive valid frames cluster
 *    within <= 50 cents at a new pitch.
 */
export class MedianPitchFilter {
  private readonly windowSize: number;
  private readonly minValidFramesToEmit: number;
  private readonly minClarity: number;
  private readonly maxJumpCents: number;
  private readonly silenceResetFrames: number;
  private readonly silenceResetMs: number;
  private readonly stringSwitchFrames: number;
  private readonly stringSwitchSpreadCents: number;

  private readonly window: number[] = [];
  private readonly switchCandidates: number[] = [];
  private lastEmittedHz: number | null = null;
  private consecutiveSilentFrames = 0;
  private lastValidTimestampMs = -Infinity;

  constructor(options: MedianPitchFilterOptions = {}) {
    this.windowSize = options.windowSize ?? 5;
    this.minValidFramesToEmit = options.minValidFramesToEmit ?? 3;
    this.minClarity = options.minClarity ?? 0.75;
    this.maxJumpCents = options.maxJumpCents ?? 200;
    this.silenceResetFrames = options.silenceResetFrames ?? 3;
    this.silenceResetMs = options.silenceResetMs ?? 350;
    this.stringSwitchFrames = options.stringSwitchFrames ?? 3;
    this.stringSwitchSpreadCents = options.stringSwitchSpreadCents ?? 50;
  }

  get validFrameCount(): number {
    return this.window.length;
  }

  get lastFrequencyHz(): number | null {
    return this.lastEmittedHz;
  }

  reset(): void {
    this.window.length = 0;
    this.switchCandidates.length = 0;
    this.lastEmittedHz = null;
    this.consecutiveSilentFrames = 0;
    this.lastValidTimestampMs = -Infinity;
  }

  pushAndGet(
    raw: TunerReading,
    opts: {
      readonly tuning?: TuningMode;
      readonly a4Hz?: number;
      readonly inTuneToleranceCents?: number;
    } = {}
  ): TunerReading | null {
    const tuning = opts.tuning ?? 'high-g';
    const a4Hz = clampA4Hz(opts.a4Hz);
    const inTuneToleranceCents = opts.inTuneToleranceCents ?? 5;

    if (
      !Number.isFinite(raw.frequencyHz) ||
      raw.frequencyHz <= 0 ||
      raw.clarity < this.minClarity
    ) {
      this.consecutiveSilentFrames += 1;
      this.switchCandidates.length = 0;
      if (this.consecutiveSilentFrames >= this.silenceResetFrames) {
        this.reset();
      }
      return null;
    }

    // Auto-reset if there was a silence gap >= 350ms
    if (
      Number.isFinite(this.lastValidTimestampMs) &&
      raw.timestampMs - this.lastValidTimestampMs >= this.silenceResetMs
    ) {
      this.reset();
    }

    this.consecutiveSilentFrames = 0;
    this.lastValidTimestampMs = raw.timestampMs;

    // Check if this frame is a large jump (> 200 cents) from the locked baseline
    if (this.lastEmittedHz !== null) {
      const jumpFromBaseline = Math.abs(centsBetween(raw.frequencyHz, this.lastEmittedHz));
      if (jumpFromBaseline > this.maxJumpCents) {
        this.switchCandidates.push(raw.frequencyHz);
        if (this.switchCandidates.length > this.stringSwitchFrames) {
          this.switchCandidates.shift();
        }
        if (this.switchCandidates.length >= this.stringSwitchFrames) {
          const sortedCand = [...this.switchCandidates].sort((a, b) => a - b);
          const spreadCents = Math.abs(
            centsBetween(sortedCand[sortedCand.length - 1]!, sortedCand[0]!)
          );
          if (spreadCents <= this.stringSwitchSpreadCents) {
            // Intentional string switch confirmed: adopt new cluster as baseline
            this.window.length = 0;
            this.window.push(...this.switchCandidates);
            this.switchCandidates.length = 0;
            const medianHz = sortedCand[Math.floor(sortedCand.length / 2)]!;
            this.lastEmittedHz = medianHz;
            return this.buildSmoothedReading(raw, medianHz, tuning, a4Hz, inTuneToleranceCents);
          }
        }
        // Single transient spike or unclustered jump -> reject
        return null;
      }
    }

    // Normal in-range frame clears any pending switch candidates
    this.switchCandidates.length = 0;
    this.window.push(raw.frequencyHz);
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }

    if (this.window.length < this.minValidFramesToEmit) {
      return null;
    }

    const sorted = [...this.window].sort((a, b) => a - b);
    const medianHz = sorted[Math.floor(sorted.length / 2)]!;

    if (this.lastEmittedHz !== null) {
      const jumpCents = Math.abs(centsBetween(medianHz, this.lastEmittedHz));
      if (jumpCents > this.maxJumpCents) {
        return null;
      }
    }

    this.lastEmittedHz = medianHz;
    return this.buildSmoothedReading(raw, medianHz, tuning, a4Hz, inTuneToleranceCents);
  }

  private buildSmoothedReading(
    raw: TunerReading,
    medianHz: number,
    tuning: TuningMode,
    a4Hz: number,
    inTuneToleranceCents: number
  ): TunerReading {
    const noteInfo = frequencyToNoteInfo(medianHz, a4Hz);
    const nearestStr = findNearestUkuleleString(medianHz, tuning, a4Hz);
    const useTargetString = nearestStr !== null && Math.abs(nearestStr.centsOffset) <= 250;
    const rawCents = useTargetString ? nearestStr.centsOffset : noteInfo.centsOffset;
    const clampedCents = Math.max(-50, Math.min(50, rawCents));

    return {
      frequencyHz: Math.round(medianHz * 100) / 100,
      clarity: raw.clarity,
      rms: raw.rms,
      noteName: noteInfo.noteName,
      centsOffset: Math.round(clampedCents * 100) / 100,
      targetStringIndex: useTargetString ? nearestStr.stringSpec.index : null,
      targetStringName: useTargetString ? nearestStr.stringSpec.name : null,
      inTune: useTargetString && Math.abs(rawCents) <= inTuneToleranceCents,
      timestampMs: raw.timestampMs,
    };
  }
}
