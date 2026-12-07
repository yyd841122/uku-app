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

export function frequencyToNoteInfo(frequencyHz: number): {
  noteName: string;
  midi: number;
  centsOffset: number;
} {
  if (frequencyHz <= 0) {
    return { noteName: '--', midi: 0, centsOffset: 0 };
  }
  const midiFloat = 69 + 12 * Math.log2(frequencyHz / 440);
  const nearestMidi = Math.round(midiFloat);
  const noteName = `${NOTE_NAMES[((nearestMidi % 12) + 12) % 12]}${Math.floor(nearestMidi / 12) - 1}`;
  const refFreq = 440 * Math.pow(2, (nearestMidi - 69) / 12);
  const centsOffset = centsBetween(frequencyHz, refFreq);
  return {
    noteName,
    midi: nearestMidi,
    centsOffset: Math.round(centsOffset * 100) / 100,
  };
}

export function findNearestUkuleleString(
  frequencyHz: number,
  tuning: TuningMode = 'high-g'
): { stringSpec: UkuleleStringSpec; centsOffset: number } | null {
  if (frequencyHz < 120 || frequencyHz > 750) return null;
  const strings = UKULELE_STRINGS[tuning];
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

  const noteInfo = frequencyToNoteInfo(pitchHz);
  const nearestStr = findNearestUkuleleString(pitchHz, tuning);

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
