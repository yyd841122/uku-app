import { describe, expect, it, vi } from 'vitest';
import type { InstrumentId } from '../../contracts';
import { getChordVoicing } from '../../data/chords-db';
import { MultiBusSynthEngine } from '../../engine/audio/synth-engine';

function createMockAudioContext() {
  const createdOscillators: { type: string; started: boolean; stopped: boolean }[] = [];

  const makeAudioParam = (initial = 0) => ({
    value: initial,
    setValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });

  const makeGainNode = () => ({
    gain: makeAudioParam(1),
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const mockCtx = {
    currentTime: 1.0,
    state: 'running',
    destination: { maxChannelCount: 2 },
    createGain: vi.fn(() => makeGainNode()),
    createOscillator: vi.fn(() => {
      const osc = {
        type: 'sine',
        frequency: makeAudioParam(440),
        connect: vi.fn(),
        start: vi.fn(() => {
          record.started = true;
        }),
        stop: vi.fn(() => {
          record.stopped = true;
        }),
      };
      const record = { type: 'sine', started: false, stopped: false };
      Object.defineProperty(osc, 'type', {
        get: () => record.type,
        set: (v: string) => {
          record.type = v;
        },
      });
      createdOscillators.push(record);
      return osc;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: 'lowpass',
      frequency: makeAudioParam(1000),
      connect: vi.fn(),
    })),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };

  return {
    ctx: mockCtx as unknown as AudioContext,
    createdOscillators,
  };
}

describe('Track A — MultiBusSynthEngine (3 Buses + 4 Instruments)', () => {
  it('independently mutes/unmutes Original, Accompaniment, and Metronome buses', () => {
    const { ctx, createdOscillators } = createMockAudioContext();
    const synth = new MultiBusSynthEngine(ctx, { disableRemoteSoundfonts: true });

    // Mute original & accompaniment, enable metronome
    synth.updateMixer({
      originalEnabled: false,
      accompanimentEnabled: false,
      metronomeEnabled: true,
      metronomeVolume: 0.7,
    });
    expect(synth.getBusGainLevels()).toEqual({
      original: 0,
      accompaniment: 0,
      metronome: 0.7,
    });

    // Scheduling muted buses should create 0 oscillators
    synth.scheduleUkuleleNote(69, 1.0, 0.3, 0.7);
    synth.scheduleAccompanimentChord([60, 64, 67], 1.0, 0.5, 0.7);
    expect(createdOscillators.length).toBe(0);

    // Metronome click should schedule an oscillator
    synth.scheduleMetronomeClick(1.0, true);
    expect(createdOscillators.length).toBe(1);

    // Re-enable original bus -> schedules ukulele pluck (fundamental + harmonic)
    synth.updateMixer({ originalEnabled: true, originalVolume: 0.9 });
    expect(synth.getBusGainLevels().original).toBe(0.9);
    synth.scheduleUkuleleNote(69, 1.1, 0.3, 0.8);
    expect(createdOscillators.length).toBe(3);
  });

  it('switches cleanly across all 4 accompaniment instruments and plays chord previews', () => {
    const { ctx, createdOscillators } = createMockAudioContext();
    const synth = new MultiBusSynthEngine(ctx, { disableRemoteSoundfonts: true });

    const instruments: InstrumentId[] = [
      'acoustic_guitar',
      'grand_piano',
      'electric_piano',
      'strings',
    ];

    for (const inst of instruments) {
      synth.updateMixer({
        accompanimentEnabled: true,
        accompanimentInstrument: inst,
      });
      expect(synth.getMixerState().accompanimentInstrument).toBe(inst);

      const before = createdOscillators.length;
      synth.scheduleAccompanimentChord([60, 64, 67, 72], 1.2, 0.6, 0.7);
      expect(createdOscillators.length).toBe(before + 4);
    }

    const cVoicing = getChordVoicing('C')!;
    const beforePreview = createdOscillators.length;
    synth.playChordPreview(cVoicing);
    expect(createdOscillators.length).toBeGreaterThan(beforePreview);
    expect(createdOscillators.every((o) => o.started && o.stopped)).toBe(true);
  });
});
