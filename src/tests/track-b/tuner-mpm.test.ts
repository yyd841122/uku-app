import { describe, expect, it } from 'vitest';
import { analyzeTunerFrame, centsBetween } from '../../engine/mic/tuner-mpm';

const SAMPLE_RATE = 44100;
const FRAME_SIZE = 2048;

function synthesizeSineWave(
  freqHz: number,
  amplitude = 0.5,
  sampleRate = SAMPLE_RATE,
  length = FRAME_SIZE
): Float32Array {
  const pcm = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    pcm[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return pcm;
}

describe('tuner-mpm (Pitchy MPM Ukulele Tuner)', () => {
  const highGStrings = [
    { name: 'G4', index: 0 as const, freqHz: 392.0 },
    { name: 'C4', index: 1 as const, freqHz: 261.63 },
    { name: 'E4', index: 2 as const, freqHz: 329.63 },
    { name: 'A4', index: 3 as const, freqHz: 440.0 },
  ];

  it.each(highGStrings)(
    'measures standard High-G string $name ($freqHz Hz) within ±2 cents',
    ({ name, index, freqHz }) => {
      const pcm = synthesizeSineWave(freqHz);
      const reading = analyzeTunerFrame(pcm, SAMPLE_RATE, { tuning: 'high-g' });

      expect(reading.frequencyHz).toBeGreaterThan(0);
      const errorCents = Math.abs(centsBetween(reading.frequencyHz, freqHz));
      expect(errorCents).toBeLessThanOrEqual(2);
      expect(reading.targetStringIndex).toBe(index);
      expect(reading.targetStringName).toBe(name);
      expect(reading.inTune).toBe(true);
      expect(reading.clarity).toBeGreaterThan(0.95);
    }
  );

  it('supports Low-G tuning (G3 = 196.00 Hz) within ±2 cents', () => {
    const pcm = synthesizeSineWave(196.0, 0.5, SAMPLE_RATE, 2048);
    const reading = analyzeTunerFrame(pcm, SAMPLE_RATE, { tuning: 'low-g' });

    const errorCents = Math.abs(centsBetween(reading.frequencyHz, 196.0));
    expect(errorCents).toBeLessThanOrEqual(2);
    expect(reading.targetStringIndex).toBe(0);
    expect(reading.targetStringName).toBe('G3');
    expect(reading.inTune).toBe(true);
  });

  it('reports sharp/flat cents offset accurately for detuned A4', () => {
    // +20 cents sharp of 440Hz
    const sharpFreq = 440 * Math.pow(2, 20 / 1200);
    const reading = analyzeTunerFrame(synthesizeSineWave(sharpFreq), SAMPLE_RATE, {
      tuning: 'high-g',
    });

    expect(reading.targetStringName).toBe('A4');
    expect(reading.inTune).toBe(false);
    expect(reading.centsOffset).toBeGreaterThan(18);
    expect(reading.centsOffset).toBeLessThan(22);
  });

  it('returns silent reading for near-zero input', () => {
    const silence = new Float32Array(FRAME_SIZE);
    const reading = analyzeTunerFrame(silence, SAMPLE_RATE);

    expect(reading.frequencyHz).toBe(0);
    expect(reading.noteName).toBe('--');
    expect(reading.inTune).toBe(false);
  });
});
