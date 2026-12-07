import { describe, expect, it } from 'vitest';
import { analyzePcmForChord } from '../../engine/mic/chord-matcher';
import { SpectralFluxOnsetDetector } from '../../engine/mic/chroma-dsp';
import { LatencyCalibrator } from '../../engine/mic/latency-calibrator';

const SAMPLE_RATE = 44100;
const FRAME_SIZE = 4096;

// High-G ukulele open string MIDI notes: G4(67), C4(60), E4(64), A4(69)
const OPEN_STRING_MIDI = [67, 60, 64, 69] as const;

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Synthesize a realistic 4-string ukulele strum PCM frame with fundamental + 2nd/3rd harmonics.
 */
function synthesizeUkuleleChordPcm(
  frets: readonly [number, number, number, number],
  sampleRate = SAMPLE_RATE,
  length = FRAME_SIZE
): Float32Array {
  const pcm = new Float32Array(length);
  for (let s = 0; s < 4; s++) {
    const fret = frets[s];
    if (fret < 0) continue;
    const f0 = midiToFreq(OPEN_STRING_MIDI[s] + fret);
    // Slight phase offset per string simulating strum spread
    const phase = s * 0.7;
    for (let i = 0; i < length; i++) {
      const t = i / sampleRate;
      const sample =
        0.22 * Math.sin(2 * Math.PI * f0 * t + phase) +
        0.09 * Math.sin(2 * Math.PI * f0 * 2 * t + phase) +
        0.04 * Math.sin(2 * Math.PI * f0 * 3 * t + phase);
      pcm[i] += sample;
    }
  }
  return pcm;
}

const CORE_8_UKULELE_CHORDS: readonly {
  symbol: string;
  frets: readonly [number, number, number, number];
}[] = [
  { symbol: 'C', frets: [0, 0, 0, 3] }, // G4, C4, E4, C5
  { symbol: 'G', frets: [0, 2, 3, 2] }, // G4, D4, G4, B4
  { symbol: 'Am', frets: [2, 0, 0, 0] }, // A4, C4, E4, A4
  { symbol: 'F', frets: [2, 0, 1, 0] }, // A4, C4, F4, A4
  { symbol: 'Dm', frets: [2, 2, 1, 0] }, // A4, D4, F4, A4
  { symbol: 'Em', frets: [0, 4, 3, 2] }, // G4, E4, G4, B4
  { symbol: 'D', frets: [2, 2, 2, 0] }, // A4, D4, F#4, A4
  { symbol: 'G7', frets: [0, 2, 1, 2] }, // G4, D4, F4, B4
];

describe('chord-matcher (Guided Chromagram Recognition)', () => {
  it('achieves 100% (8/8) recognition on synthesized 4-string ukulele chords in guided mode', () => {
    let correct = 0;
    for (const chord of CORE_8_UKULELE_CHORDS) {
      const pcm = synthesizeUkuleleChordPcm(chord.frets);
      const res = analyzePcmForChord(pcm, SAMPLE_RATE, chord.symbol);
      expect(res.detectedSymbol, `Expected ${chord.symbol}`).toBe(chord.symbol);
      expect(res.isMatch, `Expected match for ${chord.symbol}`).toBe(true);
      expect(res.confidence).toBeGreaterThanOrEqual(0.6);
      if (res.isMatch && res.detectedSymbol === chord.symbol) {
        correct += 1;
      }
    }
    expect(correct).toBe(8);
  });

  it('distinguishes C vs Am confusion pair accurately in guided mode', () => {
    const cPcm = synthesizeUkuleleChordPcm([0, 0, 0, 3]);
    const amPcm = synthesizeUkuleleChordPcm([2, 0, 0, 0]);

    // Playing Am when C is expected -> must reject C and detect Am
    const amWhenCExpected = analyzePcmForChord(amPcm, SAMPLE_RATE, 'C');
    expect(amWhenCExpected.isMatch).toBe(false);
    expect(amWhenCExpected.detectedSymbol).toBe('Am');

    // Playing C when Am is expected -> must reject Am and detect C
    const cWhenAmExpected = analyzePcmForChord(cPcm, SAMPLE_RATE, 'Am');
    expect(cWhenAmExpected.isMatch).toBe(false);
    expect(cWhenAmExpected.detectedSymbol).toBe('C');
  });

  it('distinguishes F vs Dm confusion pair accurately in guided mode', () => {
    const fPcm = synthesizeUkuleleChordPcm([2, 0, 1, 0]);
    const dmPcm = synthesizeUkuleleChordPcm([2, 2, 1, 0]);

    // Playing Dm when F is expected -> must reject F and detect Dm
    const dmWhenFExpected = analyzePcmForChord(dmPcm, SAMPLE_RATE, 'F');
    expect(dmWhenFExpected.isMatch).toBe(false);
    expect(dmWhenFExpected.detectedSymbol).toBe('Dm');

    // Playing F when Dm is expected -> must reject Dm and detect F
    const fWhenDmExpected = analyzePcmForChord(fPcm, SAMPLE_RATE, 'Dm');
    expect(fWhenDmExpected.isMatch).toBe(false);
    expect(fWhenDmExpected.detectedSymbol).toBe('F');
  });

  it('detects strum onset above steady noise floor in speaker mode', () => {
    const detector = new SpectralFluxOnsetDetector({ audioMode: 'speaker' });
    const quietFrame = new Float32Array(2048);
    for (let i = 0; i < 6; i++) {
      const check = detector.processFrame(quietFrame, SAMPLE_RATE, i * 25);
      expect(check.isOnset).toBe(false);
    }

    const strumFrame = synthesizeUkuleleChordPcm([0, 0, 0, 3], SAMPLE_RATE, 2048);
    const onset = detector.processFrame(strumFrame, SAMPLE_RATE, 200);
    expect(onset.isOnset).toBe(true);
    expect(onset.flux).toBeGreaterThan(onset.threshold);
  });

  it('computes median latency offset while rejecting outliers', () => {
    const calibrator = new LatencyCalibrator();
    const beats = [1000, 1750, 2500, 3250];
    const deltas = [85, 92, 340, 88]; // 340ms is an outlier

    beats.forEach((b, idx) => {
      calibrator.recordBeat(b);
      calibrator.recordOnset(b + deltas[idx]);
    });

    const result = calibrator.computeResult();
    expect(result.offsetMs).toBeGreaterThanOrEqual(85);
    expect(result.offsetMs).toBeLessThanOrEqual(92);
    expect(result.samplesMs).not.toContain(340);
    expect(result.confidence).toBeGreaterThan(0.5);
  });
});
