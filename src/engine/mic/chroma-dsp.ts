/**
 * Pure TypeScript Radix-2 FFT, Hann Windowing, 12-bin Bandpass Chromagram (240Hz-2400Hz),
 * and Adaptive Spectral Flux Onset Detector designed for speaker-playback environments.
 */

import type { AudioCaptureMode } from '../../contracts';

const windowCache = new Map<number, Float32Array>();

export function getHannWindow(size: number): Float32Array {
  let win = windowCache.get(size);
  if (!win) {
    win = new Float32Array(size);
    const denom = size > 1 ? size - 1 : 1;
    for (let i = 0; i < size; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    }
    windowCache.set(size, win);
  }
  return win;
}

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * In-place iterative Radix-2 Cooley-Tukey FFT.
 * `real` and `imag` must have the same power-of-2 length.
 */
export function radix2FFT(real: Float32Array, imag: Float32Array): void {
  const n = real.length;
  if (!isPowerOfTwo(n) || imag.length !== n) {
    throw new Error(`radix2FFT requires equal power-of-two arrays, got ${n} and ${imag.length}`);
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
  }

  // Butterfly stages
  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wLenReal = Math.cos(angle);
    const wLenImag = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wReal = 1;
      let wImag = 0;
      for (let j = 0; j < halfLen; j++) {
        const uReal = real[i + j];
        const uImag = imag[i + j];
        const vReal = real[i + j + halfLen] * wReal - imag[i + j + halfLen] * wImag;
        const vImag = real[i + j + halfLen] * wImag + imag[i + j + halfLen] * wReal;

        real[i + j] = uReal + vReal;
        imag[i + j] = uImag + vImag;
        real[i + j + halfLen] = uReal - vReal;
        imag[i + j + halfLen] = uImag - vImag;

        const nextWReal = wReal * wLenReal - wImag * wLenImag;
        wImag = wReal * wLenImag + wImag * wLenReal;
        wReal = nextWReal;
      }
    }
  }
}

/**
 * Compute single-sided magnitude spectrum of a PCM frame with Hann windowing.
 * Zero-pads to next power of 2 (minimum 2048 for good low-frequency resolution).
 */
export function computeMagnitudeSpectrum(
  pcm: Float32Array,
  minFftSize = 2048
): { magnitudes: Float32Array; fftSize: number } {
  const fftSize = Math.max(minFftSize, nextPowerOfTwo(pcm.length));
  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);
  const win = getHannWindow(pcm.length);

  for (let i = 0; i < pcm.length; i++) {
    real[i] = pcm[i] * win[i];
  }

  radix2FFT(real, imag);

  const half = fftSize >> 1;
  const magnitudes = new Float32Array(half + 1);
  for (let k = 0; k <= half; k++) {
    magnitudes[k] = Math.hypot(real[k], imag[k]);
  }

  return { magnitudes, fftSize };
}

export interface ChromaOptions {
  readonly minFreqHz?: number;
  readonly maxFreqHz?: number;
  readonly minFftSize?: number;
}

/**
 * Map bandpass FFT energy (default 240Hz - 2400Hz for ukulele) to a 12-dimensional
 * L2-normalized chromagram [C, C#, D, D#, E, F, F#, G, G#, A, A#, B].
 * Uses quadratic-weighted fundamental emphasis so lower ukulele fundamentals
 * carry strong weight relative to upper harmonics.
 */
export function computeChroma(
  pcm: Float32Array,
  sampleRate: number,
  options: ChromaOptions = {}
): Float32Array {
  const minFreqHz = options.minFreqHz ?? 240;
  const maxFreqHz = options.maxFreqHz ?? 2400;
  // Use 4096-point zero-padded FFT for ~10.7Hz bin spacing at 44.1kHz (clean separation of C4..A4)
  const minFftSize = options.minFftSize ?? 4096;

  const { magnitudes, fftSize } = computeMagnitudeSpectrum(pcm, minFftSize);
  const chroma = new Float32Array(12);
  const binHz = sampleRate / fftSize;

  const minBin = Math.max(1, Math.floor(minFreqHz / binHz));
  const maxBin = Math.min(magnitudes.length - 1, Math.ceil(maxFreqHz / binHz));

  for (let k = minBin; k <= maxBin; k++) {
    const mag = magnitudes[k];
    if (mag <= 1e-7) continue;

    // Peak picking helps reject broad spectral leakage between adjacent semitones
    const prevMag = k > 0 ? magnitudes[k - 1] : 0;
    const nextMag = k + 1 < magnitudes.length ? magnitudes[k + 1] : 0;
    const isLocalPeak = mag >= prevMag && mag >= nextMag;

    let freq = k * binHz;
    if (isLocalPeak && k > 0 && k + 1 < magnitudes.length) {
      // Parabolic interpolation for sharper pitch-class mapping
      const denom = prevMag - 2 * mag + nextMag;
      if (Math.abs(denom) > 1e-9) {
        const delta = 0.5 * ((prevMag - nextMag) / denom);
        if (Math.abs(delta) <= 0.5) {
          freq = (k + delta) * binHz;
        }
      }
    }

    if (freq < minFreqHz || freq > maxFreqHz) continue;

    const midiFloat = 69 + 12 * Math.log2(freq / 440);
    const nearestMidi = Math.round(midiFloat);
    const semitoneDist = Math.abs(midiFloat - nearestMidi);
    if (semitoneDist > 0.45) continue;

    const pitchClass = ((nearestMidi % 12) + 12) % 12;
    // Slightly favor fundamental register (240Hz - 950Hz) over high harmonics
    const registerWeight = freq <= 950 ? 1.0 : 0.45;
    const peakBoost = isLocalPeak ? 1.5 : 0.35;
    const centerWeight = Math.cos(semitoneDist * Math.PI);
    const energy = mag * mag * registerWeight * peakBoost * Math.max(0, centerWeight);
    chroma[pitchClass] += energy;
  }

  // L2 normalize
  let normSq = 0;
  for (let i = 0; i < 12; i++) {
    normSq += chroma[i] * chroma[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-12) {
    for (let i = 0; i < 12; i++) {
      chroma[i] /= norm;
    }
  }

  return chroma;
}

export interface OnsetDetectorConfig {
  readonly audioMode?: AudioCaptureMode;
  readonly minFreqHz?: number;
  readonly maxFreqHz?: number;
  readonly historySize?: number;
  readonly refractoryMs?: number;
  readonly minRms?: number;
}

export interface OnsetCheckResult {
  readonly isOnset: boolean;
  readonly flux: number;
  readonly threshold: number;
  readonly rms: number;
}

/**
 * Bandpass Spectral Flux onset detector with adaptive noise/bleed threshold.
 * In 'speaker' mode, uses a stricter adaptive multiplier and higher RMS floor
 * to avoid false triggers from external speaker accompaniment.
 */
export class SpectralFluxOnsetDetector {
  private prevMagnitudes: Float32Array | null = null;
  private readonly fluxHistory: number[] = [];
  private lastOnsetTimeMs = -Infinity;
  private audioMode: AudioCaptureMode;
  private readonly minFreqHz: number;
  private readonly maxFreqHz: number;
  private readonly historySize: number;
  private readonly refractoryMs: number;
  private minRms: number;

  constructor(config: OnsetDetectorConfig = {}) {
    this.audioMode = config.audioMode ?? 'speaker';
    this.minFreqHz = config.minFreqHz ?? 240;
    this.maxFreqHz = config.maxFreqHz ?? 2400;
    this.historySize = config.historySize ?? 18;
    this.refractoryMs = config.refractoryMs ?? 150;
    this.minRms = config.minRms ?? (this.audioMode === 'speaker' ? 0.025 : 0.012);
  }

  setAudioMode(mode: AudioCaptureMode): void {
    this.audioMode = mode;
    this.minRms = mode === 'speaker' ? 0.025 : 0.012;
  }

  reset(): void {
    this.prevMagnitudes = null;
    this.fluxHistory.length = 0;
    this.lastOnsetTimeMs = -Infinity;
  }

  processFrame(pcm: Float32Array, sampleRate: number, timestampMs: number): OnsetCheckResult {
    let sumSq = 0;
    for (let i = 0; i < pcm.length; i++) {
      sumSq += pcm[i] * pcm[i];
    }
    const rms = pcm.length > 0 ? Math.sqrt(sumSq / pcm.length) : 0;

    const { magnitudes, fftSize } = computeMagnitudeSpectrum(pcm, 2048);
    const binHz = sampleRate / fftSize;
    const minBin = Math.max(1, Math.floor(this.minFreqHz / binHz));
    const maxBin = Math.min(magnitudes.length - 1, Math.ceil(this.maxFreqHz / binHz));

    let flux = 0;
    if (this.prevMagnitudes && this.prevMagnitudes.length === magnitudes.length) {
      for (let k = minBin; k <= maxBin; k++) {
        const diff = magnitudes[k] - this.prevMagnitudes[k];
        if (diff > 0) {
          flux += diff;
        }
      }
      // Normalize by bin count
      flux /= Math.max(1, maxBin - minBin + 1);
    }

    this.prevMagnitudes = magnitudes;

    // Compute adaptive threshold from rolling history BEFORE pushing current frame
    const threshold = this.computeAdaptiveThreshold();

    this.fluxHistory.push(flux);
    if (this.fluxHistory.length > this.historySize) {
      this.fluxHistory.shift();
    }

    const canTrigger = timestampMs - this.lastOnsetTimeMs >= this.refractoryMs;
    const isOnset =
      canTrigger &&
      rms >= this.minRms &&
      this.fluxHistory.length >= 4 &&
      flux > threshold;

    if (isOnset) {
      this.lastOnsetTimeMs = timestampMs;
    }

    return { isOnset, flux, threshold, rms };
  }

  private computeAdaptiveThreshold(): number {
    if (this.fluxHistory.length === 0) {
      return this.audioMode === 'speaker' ? 0.6 : 0.35;
    }
    let sum = 0;
    for (let i = 0; i < this.fluxHistory.length; i++) {
      sum += this.fluxHistory[i];
    }
    const mean = sum / this.fluxHistory.length;
    let varSum = 0;
    for (let i = 0; i < this.fluxHistory.length; i++) {
      const d = this.fluxHistory[i] - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / this.fluxHistory.length);

    // Speaker mode uses higher sensitivity multiplier to suppress steady speaker bleed
    const mult = this.audioMode === 'speaker' ? 2.4 : 1.75;
    const floor = this.audioMode === 'speaker' ? 0.35 : 0.18;
    return Math.max(floor, mean + mult * std);
  }
}
