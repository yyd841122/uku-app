/**
 * Plucked-note & dyad pitch matcher for Fingerstyle practice (V1.1).
 * Reuses `pitchy` MPM (`analyzeTunerFrame`) for monophonic notes and
 * `computeChroma` fallback for 2+ string simultaneous pinches/dyads.
 */

import type { AudioCaptureMode, TuningMode } from '../../contracts';
import { computeChroma } from './chroma-dsp';
import {
  analyzeTunerFrame,
  centsBetween,
  computeRms,
  frequencyToNoteInfo,
} from './tuner-mpm';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export interface NoteMatchOptions {
  readonly audioMode?: AudioCaptureMode;
  readonly tuning?: TuningMode;
  readonly minRms?: number;
  readonly minClarity?: number;
  readonly toleranceCents?: number;
  readonly dyadChromaThreshold?: number;
}

export interface PluckedNoteMatchResult {
  readonly detectedMidi: number | null;
  readonly detectedNoteName: string | null;
  readonly frequencyHz: number;
  readonly clarity: number;
  readonly isMatch: boolean;
  readonly centsOffset: number;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function midiToNoteName(midi: number): string {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function pitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

/**
 * Match a single PCM frame against one or more expected ukulele MIDI pitches.
 * - Speaker mode default: `minRms = 0.008`, `minClarity = 0.72`
 * - Headphone mode default: `minRms = 0.005`, `minClarity = 0.78`
 * - Single target: ±60 cents tolerance + high-G octave-harmonic grace (clarity >= 0.85)
 * - Multi-note target (dyad/pinch): MPM match on any target OR chroma energy on target pitch classes >= 0.55
 */
export function matchPluckedNote(
  pcm: Float32Array,
  sampleRate: number,
  expectedMidis: readonly number[],
  options: NoteMatchOptions = {}
): PluckedNoteMatchResult {
  const audioMode = options.audioMode ?? 'speaker';
  const minRms = options.minRms ?? (audioMode === 'speaker' ? 0.008 : 0.005);
  const minClarity = options.minClarity ?? (audioMode === 'speaker' ? 0.72 : 0.78);
  const toleranceCents = options.toleranceCents ?? 60;
  const dyadChromaThreshold = options.dyadChromaThreshold ?? 0.55;

  const rms = computeRms(pcm);
  if (pcm.length < 256 || rms < minRms) {
    return {
      detectedMidi: null,
      detectedNoteName: null,
      frequencyHz: 0,
      clarity: 0,
      isMatch: false,
      centsOffset: 0,
    };
  }

  const validExpected = expectedMidis.filter((m) => m > 0);
  const reading = analyzeTunerFrame(pcm, sampleRate, {
    tuning: options.tuning ?? 'high-g',
    minRms,
    minClarity,
  });

  const hasPitch = reading.frequencyHz > 0 && reading.clarity >= minClarity;
  const detectedInfo = hasPitch ? frequencyToNoteInfo(reading.frequencyHz) : null;

  // Evaluate MPM pitch match against expected targets
  if (hasPitch && detectedInfo) {
    if (validExpected.length === 0) {
      return {
        detectedMidi: detectedInfo.midi,
        detectedNoteName: detectedInfo.noteName,
        frequencyHz: reading.frequencyHz,
        clarity: reading.clarity,
        isMatch: false,
        centsOffset: detectedInfo.centsOffset,
      };
    }

    let bestTarget = validExpected[0]!;
    let bestAbsCents = Infinity;
    let bestCents = 0;
    let matchedByMpm = false;

    for (const targetMidi of validExpected) {
      const targetHz = midiToHz(targetMidi);
      const cents = centsBetween(reading.frequencyHz, targetHz);
      const absCents = Math.abs(cents);
      if (absCents < bestAbsCents) {
        bestAbsCents = absCents;
        bestCents = cents;
        bestTarget = targetMidi;
      }

      if (absCents <= toleranceCents) {
        matchedByMpm = true;
      } else if (
        pitchClass(detectedInfo.midi) === pitchClass(targetMidi) &&
        Math.abs(detectedInfo.midi - targetMidi) === 12 &&
        reading.clarity >= 0.85
      ) {
        // High-G re-entrant octave-harmonic grace
        matchedByMpm = true;
        bestTarget = targetMidi;
        bestCents = detectedInfo.centsOffset;
        bestAbsCents = Math.abs(detectedInfo.centsOffset);
      }
    }

    if (matchedByMpm) {
      return {
        detectedMidi: detectedInfo.midi,
        detectedNoteName: detectedInfo.noteName,
        frequencyHz: reading.frequencyHz,
        clarity: reading.clarity,
        isMatch: true,
        centsOffset: Math.round(bestCents * 100) / 100,
      };
    }

    // If single target failed MPM, return the detected wrong note
    if (validExpected.length === 1) {
      return {
        detectedMidi: detectedInfo.midi,
        detectedNoteName: detectedInfo.noteName,
        frequencyHz: reading.frequencyHz,
        clarity: reading.clarity,
        isMatch: false,
        centsOffset: Math.round(bestCents * 100) / 100,
      };
    }

    // Multi-note dyad/pinch fallback: check chroma energy on target pitch classes
    const chroma = computeChroma(pcm, sampleRate);
    const targetPcs = new Set(validExpected.map(pitchClass));
    let totalEnergy = 0;
    let targetEnergy = 0;
    for (let pc = 0; pc < 12; pc++) {
      const e = chroma[pc] ?? 0;
      totalEnergy += e;
      if (targetPcs.has(pc)) {
        targetEnergy += e;
      }
    }
    const targetRatio = totalEnergy > 0 ? targetEnergy / totalEnergy : 0;
    if (targetRatio >= dyadChromaThreshold) {
      return {
        detectedMidi: bestTarget,
        detectedNoteName: midiToNoteName(bestTarget),
        frequencyHz: reading.frequencyHz,
        clarity: Math.max(reading.clarity, Math.round(targetRatio * 1000) / 1000),
        isMatch: true,
        centsOffset: 0,
      };
    }

    return {
      detectedMidi: detectedInfo.midi,
      detectedNoteName: detectedInfo.noteName,
      frequencyHz: reading.frequencyHz,
      clarity: reading.clarity,
      isMatch: false,
      centsOffset: Math.round(bestCents * 100) / 100,
    };
  }

  // No clear monophonic MPM pitch: for multi-note dyad/pinch, try chroma fallback
  if (validExpected.length >= 2) {
    const chroma = computeChroma(pcm, sampleRate);
    const targetPcs = new Set(validExpected.map(pitchClass));
    let totalEnergy = 0;
    let targetEnergy = 0;
    for (let pc = 0; pc < 12; pc++) {
      const e = chroma[pc] ?? 0;
      totalEnergy += e;
      if (targetPcs.has(pc)) {
        targetEnergy += e;
      }
    }
    const targetRatio = totalEnergy > 0 ? targetEnergy / totalEnergy : 0;
    if (targetRatio >= dyadChromaThreshold) {
      const primaryMidi = validExpected[0]!;
      return {
        detectedMidi: primaryMidi,
        detectedNoteName: midiToNoteName(primaryMidi),
        frequencyHz: midiToHz(primaryMidi),
        clarity: Math.round(targetRatio * 1000) / 1000,
        isMatch: true,
        centsOffset: 0,
      };
    }
  }

  return {
    detectedMidi: null,
    detectedNoteName: null,
    frequencyHz: 0,
    clarity: reading.clarity,
    isMatch: false,
    centsOffset: 0,
  };
}
