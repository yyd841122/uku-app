/**
 * Zero-dependency Karplus-Strong physical string-plucking synthesizer for nylon-string ukulele.
 * Produces warm, natural plucked waveforms completely offline with optional deterministic seeding.
 */

export interface PluckOptions {
  /** Total waveform duration in seconds (default 0.8s). */
  readonly durationSec?: number;
  /** Ring-buffer feedback decay factor in (0, 1) (default 0.996). */
  readonly decay?: number;
  /** Optional integer seed for deterministic white-noise excitation (useful in tests & caching). */
  readonly seed?: number;
  /** Tail linear fade-out duration in seconds to guarantee zero-crossing end (default 0.010s). */
  readonly fadeOutSec?: number;
  /** Peak normalization target in (0, 1] (default 0.95). */
  readonly peakTarget?: number;
}

export interface StrumOptions {
  /** Sample rate in Hz (default 44100). */
  readonly sampleRate?: number;
  /** 'down' = G->C->E->A (index 0..n-1), 'up' = A->E->C->G (reversed). Default 'down'. */
  readonly direction?: 'down' | 'up';
  /** Inter-string stagger in seconds (default 0.028s = 28ms). */
  readonly strumGapSec?: number;
  /** Per-string decay duration in seconds (default 0.8s). */
  readonly durationSec?: number;
  /** Ring-buffer decay factor (default 0.996). */
  readonly decay?: number;
  /** Optional integer seed for deterministic output. */
  readonly seed?: number;
  /** Optional semitone transposition applied to all MIDI notes (default 0). */
  readonly transposeSemitones?: number;
  /** Peak normalization target in (0, 1] (default 0.95). */
  readonly peakTarget?: number;
}

function createPrng(seed?: number): () => number {
  if (seed === undefined) {
    return () => Math.random();
  }
  // Mulberry32 deterministic PRNG
  let state = (seed | 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Synthesize a single plucked ukulele string using the Karplus-Strong algorithm.
 * - Period ring buffer N = round(sampleRate / freqHz)
 * - Zero-mean white-noise burst excitation
 * - Low-pass averaging feedback: buf[i] = decay * (buf[i] + buf[next]) / 2
 * - 10ms tail linear fade-out to strictly 0
 * - Peak normalized to 0.95
 */
export function pluckStringPcm(
  freqHz: number,
  sampleRate = 44100,
  opts: PluckOptions = {}
): Float32Array {
  const safeSr = Math.max(8000, Math.round(sampleRate));
  const safeFreq = Math.max(40, Math.min(safeSr * 0.45, freqHz));
  const durationSec = Math.max(0.05, opts.durationSec ?? 0.8);
  const decay = Math.max(0.9, Math.min(0.9999, opts.decay ?? 0.996));
  const fadeOutSec = Math.max(0.002, Math.min(durationSec * 0.5, opts.fadeOutSec ?? 0.01));
  const peakTarget = Math.max(0.1, Math.min(1.0, opts.peakTarget ?? 0.95));

  const periodLen = Math.max(2, Math.round(safeSr / safeFreq));
  const rand = createPrng(opts.seed);

  // Zero-mean white-noise excitation burst
  const ring = new Float64Array(periodLen);
  let mean = 0;
  for (let i = 0; i < periodLen; i++) {
    const v = rand() * 2 - 1;
    ring[i] = v;
    mean += v;
  }
  mean /= periodLen;
  for (let i = 0; i < periodLen; i++) {
    ring[i] -= mean;
  }

  const totalSamples = Math.max(periodLen, Math.round(durationSec * safeSr));
  const out = new Float32Array(totalSamples);

  let idx = 0;
  for (let s = 0; s < totalSamples; s++) {
    const current = ring[idx];
    out[s] = current;
    const next = idx + 1 < periodLen ? idx + 1 : 0;
    ring[idx] = decay * 0.5 * (current + ring[next]);
    idx = next;
  }

  // Linear tail fade-out over the last fadeOutSec so the waveform ends cleanly at 0
  const fadeSamples = Math.min(totalSamples, Math.max(2, Math.round(fadeOutSec * safeSr)));
  const fadeStart = totalSamples - fadeSamples;
  for (let s = 0; s < fadeSamples; s++) {
    const gain = 1 - s / (fadeSamples - 1);
    out[fadeStart + s] *= gain;
  }

  // Peak normalize to peakTarget
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (peak > 1e-9) {
    const scale = peakTarget / peak;
    for (let i = 0; i < totalSamples; i++) {
      out[i] *= scale;
    }
  }

  return out;
}

/**
 * Synthesize a multi-string ukulele strum by staggering Karplus-Strong plucks.
 * Down-strum sweeps G->C->E->A (input order); up-strum sweeps A->E->C->G (reversed).
 */
export function synthesizeStrumPcm(
  midiNotes: readonly number[],
  opts: StrumOptions = {}
): Float32Array {
  const playable = midiNotes.filter((m) => Number.isFinite(m) && m > 0);
  if (playable.length === 0) {
    return new Float32Array(0);
  }

  const sampleRate = Math.max(8000, Math.round(opts.sampleRate ?? 44100));
  const direction = opts.direction ?? 'down';
  const strumGapSec = Math.max(0, opts.strumGapSec ?? 0.028);
  const durationSec = Math.max(0.05, opts.durationSec ?? 0.8);
  const decay = opts.decay ?? 0.996;
  const transpose = opts.transposeSemitones ?? 0;
  const peakTarget = Math.max(0.1, Math.min(1.0, opts.peakTarget ?? 0.95));

  const ordered = direction === 'up' ? [...playable].reverse() : playable;
  const gapSamples = Math.round(strumGapSec * sampleRate);
  const perStringSamples = Math.max(2, Math.round(durationSec * sampleRate));
  const totalSamples = gapSamples * (ordered.length - 1) + perStringSamples;

  const mix = new Float32Array(totalSamples);
  for (let k = 0; k < ordered.length; k++) {
    const freqHz = midiToHz(ordered[k] + transpose);
    const stringSeed = opts.seed !== undefined ? opts.seed + k * 7919 : undefined;
    const pluck = pluckStringPcm(freqHz, sampleRate, {
      durationSec,
      decay,
      seed: stringSeed,
      peakTarget: 0.95,
    });
    const offset = k * gapSamples;
    const copyLen = Math.min(pluck.length, totalSamples - offset);
    for (let s = 0; s < copyLen; s++) {
      mix[offset + s] += pluck[s];
    }
  }

  // Peak normalize mixed strum to peakTarget (default 0.95)
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const a = Math.abs(mix[i]);
    if (a > peak) peak = a;
  }
  if (peak > 1e-9) {
    const scale = peakTarget / peak;
    for (let i = 0; i < totalSamples; i++) {
      mix[i] *= scale;
    }
  }

  return mix;
}
