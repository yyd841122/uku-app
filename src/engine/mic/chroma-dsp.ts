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
 * Remove DC offset from a PCM buffer by subtracting its sample mean.
 * Returns a new Float32Array without mutating the input.
 */
export function removeDcOffset(pcm: Float32Array): Float32Array {
  const n = pcm.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += pcm[i];
  }
  const mean = sum / n;
  for (let i = 0; i < n; i++) {
    out[i] = pcm[i] - mean;
  }
  return out;
}

/**
 * Second-order IIR Biquad filter (Audio EQ Cookbook, Direct Form II Transposed).
 * Used in speaker mode to reject low-frequency rumble (<150Hz) and pure-tone
 * metronome clicks (880Hz / 1320Hz) by >= 40 dB.
 */
export class BiquadFilter {
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private z1 = 0;
  private z2 = 0;

  private constructor(b0: number, b1: number, b2: number, a1: number, a2: number) {
    this.b0 = b0;
    this.b1 = b1;
    this.b2 = b2;
    this.a1 = a1;
    this.a2 = a2;
  }

  static highpass(freqHz: number, sampleRate: number, q = 0.707): BiquadFilter {
    const safeSr = Math.max(1000, sampleRate);
    const safeFreq = Math.max(1, Math.min(safeSr * 0.45, freqHz));
    const safeQ = Math.max(0.1, q);
    const w = (2 * Math.PI * safeFreq) / safeSr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const alpha = sw / (2 * safeQ);
    const b0 = (1 + cw) / 2;
    const b1 = -(1 + cw);
    const b2 = (1 + cw) / 2;
    const a0 = 1 + alpha;
    const a1 = -2 * cw;
    const a2 = 1 - alpha;
    return new BiquadFilter(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0);
  }

  static notch(freqHz: number, sampleRate: number, q = 7): BiquadFilter {
    const safeSr = Math.max(1000, sampleRate);
    const safeFreq = Math.max(1, Math.min(safeSr * 0.45, freqHz));
    const safeQ = Math.max(0.1, q);
    const w = (2 * Math.PI * safeFreq) / safeSr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const alpha = sw / (2 * safeQ);
    const b0 = 1.0;
    const b1 = -2 * cw;
    const b2 = 1.0;
    const a0 = 1 + alpha;
    const a1 = -2 * cw;
    const a2 = 1 - alpha;
    return new BiquadFilter(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0);
  }

  processInPlace(buf: Float32Array): void {
    let z1 = this.z1;
    let z2 = this.z2;
    const { b0, b1, b2, a1, a2 } = this;
    for (let i = 0; i < buf.length; i++) {
      const x = buf[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      buf[i] = y;
    }
    this.z1 = z1;
    this.z2 = z2;
  }

  process(input: Float32Array): Float32Array {
    const out = new Float32Array(input.length);
    out.set(input);
    this.processInPlace(out);
    return out;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

/**
 * Speaker-mode front-end filter chain:
 * removeDcOffset -> Highpass 150Hz (Q=0.707) -> Notch 880Hz (Q=7) -> Notch 1320Hz (Q=7).
 * Rebuilds filter coefficients automatically if sampleRate changes.
 */
export class SpeakerPreprocessChain {
  private configuredSampleRate = 0;
  private hp: BiquadFilter | null = null;
  private notch880: BiquadFilter | null = null;
  private notch1320: BiquadFilter | null = null;

  constructor(sampleRate?: number) {
    if (sampleRate && sampleRate > 0) {
      this.configure(sampleRate);
    }
  }

  private configure(sampleRate: number): void {
    this.configuredSampleRate = sampleRate;
    this.hp = BiquadFilter.highpass(150, sampleRate, 0.707);
    this.notch880 = BiquadFilter.notch(880, sampleRate, 7);
    this.notch1320 = BiquadFilter.notch(1320, sampleRate, 7);
  }

  process(pcm: Float32Array, sampleRate: number): Float32Array {
    if (
      !this.hp ||
      !this.notch880 ||
      !this.notch1320 ||
      this.configuredSampleRate !== sampleRate
    ) {
      this.configure(sampleRate);
    }
    const out = removeDcOffset(pcm);
    this.hp!.processInPlace(out);
    this.notch880!.processInPlace(out);
    this.notch1320!.processInPlace(out);
    return out;
  }

  reset(): void {
    this.hp?.reset();
    this.notch880?.reset();
    this.notch1320?.reset();
  }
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

  // Remove DC offset before FFT to avoid low-frequency leakage
  const dcFree = removeDcOffset(pcm);
  const { magnitudes, fftSize } = computeMagnitudeSpectrum(dcFree, minFftSize);
  const chroma = new Float32Array(12);
  const binHz = sampleRate / fftSize;

  const minBin = Math.max(1, Math.floor(minFreqHz / binHz));
  const maxBin = Math.min(magnitudes.length - 1, Math.ceil(maxFreqHz / binHz));
  const gaussSigma = 0.35;
  const twoSigmaSq = 2 * gaussSigma * gaussSigma;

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
    // Gaussian soft assignment across the two nearest pitch classes (sigma = 0.5 semitones)
    const pcFloat = ((midiFloat % 12) + 12) % 12;
    const lower = Math.floor(pcFloat) % 12;
    const upper = (lower + 1) % 12;
    const frac = pcFloat - Math.floor(pcFloat);

    const wLower = Math.exp(-(frac * frac) / twoSigmaSq);
    const wUpper = Math.exp(-((1 - frac) * (1 - frac)) / twoSigmaSq);

    // Slightly favor fundamental register (240Hz - 950Hz) over high harmonics
    const registerWeight = freq <= 950 ? 1.0 : 0.45;
    const peakBoost = isLocalPeak ? 1.5 : 0.35;
    const baseEnergy = mag * mag * registerWeight * peakBoost;

    chroma[lower] += baseEnergy * wLower;
    chroma[upper] += baseEnergy * wUpper;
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
  private readonly speakerChain = new SpeakerPreprocessChain();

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
    this.speakerChain.reset();
  }

  reset(): void {
    this.prevMagnitudes = null;
    this.fluxHistory.length = 0;
    this.lastOnsetTimeMs = -Infinity;
    this.speakerChain.reset();
  }

  processFrame(pcm: Float32Array, sampleRate: number, timestampMs: number): OnsetCheckResult {
    // In speaker mode, reject DC, <150Hz rumble, and 880/1320Hz metronome bleed on a copy
    const working =
      this.audioMode === 'speaker'
        ? this.speakerChain.process(pcm, sampleRate)
        : pcm;

    let sumSq = 0;
    for (let i = 0; i < working.length; i++) {
      sumSq += working[i] * working[i];
    }
    const rms = working.length > 0 ? Math.sqrt(sumSq / working.length) : 0;

    // Intra-frame sustain gate (speaker mode): split into 4 sub-windows and require >= 2
    // sub-windows above minRms * 0.45 so short (<12ms) impulse clicks are rejected while
    // real ukulele strums trigger on a single frame.
    let passesSustainGate = true;
    if (this.audioMode === 'speaker' && working.length >= 4) {
      const subWinCount = 4;
      const subLen = Math.floor(working.length / subWinCount);
      const subThreshold = this.minRms * 0.45;
      let activeSubWindows = 0;
      for (let w = 0; w < subWinCount; w++) {
        const start = w * subLen;
        const end = w === subWinCount - 1 ? working.length : start + subLen;
        let subSumSq = 0;
        for (let i = start; i < end; i++) {
          subSumSq += working[i] * working[i];
        }
        const subRms = Math.sqrt(subSumSq / Math.max(1, end - start));
        if (subRms >= subThreshold) {
          activeSubWindows += 1;
        }
      }
      passesSustainGate = activeSubWindows >= 2;
    }

    const { magnitudes, fftSize } = computeMagnitudeSpectrum(working, 2048);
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
      passesSustainGate &&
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
