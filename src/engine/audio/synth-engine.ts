import { Soundfont } from 'smplr';
import {
  DEFAULT_MIXER_STATE,
  type InstrumentId,
  type MixerState,
  type UkuleleVoicing,
} from '../../contracts';
import { voicingToMidiNotes } from '../../data/chords-db';

const SMPLR_INSTRUMENT_MAP: Record<InstrumentId, string> = {
  acoustic_guitar: 'acoustic_guitar_nylon',
  grand_piano: 'acoustic_grand_piano',
  electric_piano: 'electric_piano_1',
  strings: 'string_ensemble_1',
};

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function setGainSafe(gainNode: GainNode, value: number, now: number): void {
  const clamped = Math.max(0, Math.min(1, value));
  if (typeof gainNode.gain.setTargetAtTime === 'function') {
    gainNode.gain.setTargetAtTime(clamped, now, 0.015);
  } else {
    gainNode.gain.value = clamped;
  }
}

export interface SynthEngineOptions {
  /** Disable remote smplr Soundfont loading (useful in unit tests / offline mode). */
  readonly disableRemoteSoundfonts?: boolean;
}

/**
 * Multi-Bus Web Audio Synthesizer Engine:
 * - Bus 1 (`originalGain`): Ukulele reference demonstration track
 * - Bus 2 (`accompanimentGain`): Switchable 4-instrument accompaniment + subtle bass
 * - Bus 3 (`metronomeGain`): Accent/upbeat metronome click
 *
 * Integrates `smplr` Soundfont when online and seamlessly falls back to
 * built-in zero-dependency Web Audio synthesis when offline or loading.
 */
export class MultiBusSynthEngine {
  private readonly ctx: AudioContext;
  private readonly masterGain: GainNode;
  private readonly originalGain: GainNode;
  private readonly accompanimentGain: GainNode;
  private readonly metronomeGain: GainNode;
  private readonly disableRemoteSoundfonts: boolean;

  private mixer: MixerState = { ...DEFAULT_MIXER_STATE };
  private loadedInstruments = new Map<InstrumentId, Soundfont>();
  private loadingInstruments = new Set<InstrumentId>();
  private usingFallback = true;

  constructor(ctx: AudioContext, options?: SynthEngineOptions) {
    this.ctx = ctx;
    this.disableRemoteSoundfonts = options?.disableRemoteSoundfonts ?? false;

    this.masterGain = ctx.createGain();
    this.originalGain = ctx.createGain();
    this.accompanimentGain = ctx.createGain();
    this.metronomeGain = ctx.createGain();

    this.masterGain.gain.value = 0.9;
    this.originalGain.connect(this.masterGain);
    this.accompanimentGain.connect(this.masterGain);
    this.metronomeGain.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);

    this.applyMixerGains();
  }

  getMixerState(): MixerState {
    return this.mixer;
  }

  isUsingFallbackSynth(): boolean {
    return this.usingFallback;
  }

  /** Exposed for diagnostics & unit testing of bus gain levels. */
  getBusGainLevels(): { original: number; accompaniment: number; metronome: number } {
    return {
      original: this.mixer.originalEnabled ? this.mixer.originalVolume : 0,
      accompaniment: this.mixer.accompanimentEnabled
        ? this.mixer.accompanimentVolume
        : 0,
      metronome: this.mixer.metronomeEnabled ? this.mixer.metronomeVolume : 0,
    };
  }

  updateMixer(patch: Partial<MixerState>): MixerState {
    const prevInstrument = this.mixer.accompanimentInstrument;
    this.mixer = { ...this.mixer, ...patch };
    this.applyMixerGains();

    if (
      patch.accompanimentInstrument &&
      patch.accompanimentInstrument !== prevInstrument
    ) {
      this.ensureInstrumentLoaded(patch.accompanimentInstrument);
    }

    return this.mixer;
  }

  private applyMixerGains(): void {
    const now = this.ctx.currentTime;
    setGainSafe(
      this.originalGain,
      this.mixer.originalEnabled ? this.mixer.originalVolume : 0,
      now
    );
    setGainSafe(
      this.accompanimentGain,
      this.mixer.accompanimentEnabled ? this.mixer.accompanimentVolume : 0,
      now
    );
    setGainSafe(
      this.metronomeGain,
      this.mixer.metronomeEnabled ? this.mixer.metronomeVolume : 0,
      now
    );
  }

  ensureInstrumentLoaded(instrument: InstrumentId): void {
    if (
      this.disableRemoteSoundfonts ||
      this.loadedInstruments.has(instrument) ||
      this.loadingInstruments.has(instrument) ||
      typeof fetch !== 'function'
    ) {
      return;
    }

    this.loadingInstruments.add(instrument);
    try {
      const sf = new Soundfont(this.ctx, {
        instrument: SMPLR_INSTRUMENT_MAP[instrument],
        destination: this.accompanimentGain,
      });
      void sf.load
        .then(() => {
          this.loadedInstruments.set(instrument, sf);
          this.loadingInstruments.delete(instrument);
          this.usingFallback = false;
        })
        .catch(() => {
          this.loadingInstruments.delete(instrument);
          this.usingFallback = true;
        });
    } catch {
      this.loadingInstruments.delete(instrument);
      this.usingFallback = true;
    }
  }

  /**
   * Bus 1: Ukulele reference pluck note.
   */
  scheduleUkuleleNote(
    midi: number,
    whenCtxSec: number,
    durationSec: number,
    velocity = 0.7
  ): void {
    if (!this.mixer.originalEnabled) return;
    this.playFallbackPluck(
      midi,
      whenCtxSec,
      Math.max(0.08, Math.min(0.8, durationSec)),
      velocity * 0.42,
      this.originalGain
    );
  }

  /**
   * Bus 2: Accompaniment chord hit using currently selected instrument.
   */
  scheduleAccompanimentChord(
    midiNotes: readonly number[],
    whenCtxSec: number,
    durationSec: number,
    velocity = 0.65
  ): void {
    if (!this.mixer.accompanimentEnabled || midiNotes.length === 0) return;

    const instrument = this.mixer.accompanimentInstrument;
    const sf = this.loadedInstruments.get(instrument);
    const safeDur = Math.max(0.12, Math.min(2.2, durationSec));

    if (sf) {
      midiNotes.forEach((midi, idx) => {
        sf.start({
          note: midi,
          time: whenCtxSec + idx * 0.014,
          duration: safeDur,
          velocity: Math.round(velocity * 95),
        });
      });
      return;
    }

    // Offline / fallback Web Audio synthesis tailored per instrument
    midiNotes.forEach((midi, idx) => {
      this.playFallbackInstrumentNote(
        instrument,
        midi,
        whenCtxSec + idx * 0.014,
        safeDur,
        velocity * 0.28,
        this.accompanimentGain
      );
    });
  }

  /**
   * Bus 2: Subtle warm bass foundation note.
   */
  scheduleBassNote(
    midi: number,
    whenCtxSec: number,
    durationSec: number,
    velocity = 0.55
  ): void {
    if (!this.mixer.accompanimentEnabled) return;
    const start = Math.max(this.ctx.currentTime, whenCtxSec);
    const dur = Math.max(0.12, Math.min(1.8, durationSec));

    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(midiToHz(midi), start);

    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(velocity * 0.28, start + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    osc.connect(env);
    env.connect(this.accompanimentGain);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  /**
   * Bus 3: Crisp woodblock-style metronome click.
   */
  scheduleMetronomeClick(whenCtxSec: number, accent = false): void {
    if (!this.mixer.metronomeEnabled) return;
    this.triggerClickInternal(whenCtxSec, accent, this.metronomeGain);
  }

  /**
   * Direct click preview (bypasses metronome mute so calibrator/practice always works).
   */
  playImmediateMetronomeClick(accent = false): void {
    this.triggerClickInternal(this.ctx.currentTime, accent, this.masterGain);
  }

  /**
   * Direct ukulele chord strum preview (for chord library & switch practice).
   */
  playChordPreview(voicing: UkuleleVoicing): void {
    const midiNotes = voicingToMidiNotes(voicing, voicing.tuning ?? 'high-g');
    const now = this.ctx.currentTime;
    midiNotes.forEach((midi, idx) => {
      this.playFallbackPluck(midi, now + idx * 0.028, 0.75, 0.36, this.masterGain);
    });
  }

  private triggerClickInternal(
    whenCtxSec: number,
    accent: boolean,
    destination: AudioNode
  ): void {
    const start = Math.max(this.ctx.currentTime, whenCtxSec);
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, start);
    osc.frequency.exponentialRampToValueAtTime(accent ? 660 : 440, start + 0.03);

    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(accent ? 0.5 : 0.32, start + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, start + 0.04);

    osc.connect(env);
    env.connect(destination);
    osc.start(start);
    osc.stop(start + 0.045);
  }

  private playFallbackPluck(
    midi: number,
    whenCtxSec: number,
    durationSec: number,
    peakGain: number,
    destination: AudioNode
  ): void {
    const start = Math.max(this.ctx.currentTime, whenCtxSec);
    const freq = midiToHz(midi);

    const osc = this.ctx.createOscillator();
    const harmonic = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, start);

    harmonic.type = 'sine';
    harmonic.frequency.setValueAtTime(freq * 2, start);

    const harmGain = this.ctx.createGain();
    harmGain.gain.value = 0.25;

    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), start + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);

    osc.connect(env);
    harmonic.connect(harmGain);
    harmGain.connect(env);
    env.connect(destination);

    osc.start(start);
    harmonic.start(start);
    osc.stop(start + durationSec + 0.02);
    harmonic.stop(start + durationSec + 0.02);
  }

  private playFallbackInstrumentNote(
    instrument: InstrumentId,
    midi: number,
    whenCtxSec: number,
    durationSec: number,
    peakGain: number,
    destination: AudioNode
  ): void {
    const start = Math.max(this.ctx.currentTime, whenCtxSec);
    const freq = midiToHz(midi);
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    let attackSec = 0.008;
    if (instrument === 'acoustic_guitar') {
      osc.type = 'sawtooth';
      attackSec = 0.006;
    } else if (instrument === 'grand_piano') {
      osc.type = 'triangle';
      attackSec = 0.005;
    } else if (instrument === 'electric_piano') {
      osc.type = 'sine';
      attackSec = 0.012;
    } else {
      // strings
      osc.type = 'sawtooth';
      attackSec = 0.06;
    }

    osc.frequency.setValueAtTime(freq, start);

    // Optional soft low-pass filter to avoid harsh aliasing on sawtooth voices
    let tailNode: AudioNode = osc;
    if (
      (instrument === 'acoustic_guitar' || instrument === 'strings') &&
      typeof this.ctx.createBiquadFilter === 'function'
    ) {
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(
        instrument === 'strings' ? 1400 : 2200,
        start
      );
      osc.connect(filter);
      tailNode = filter;
    }

    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), start + attackSec);
    env.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);

    tailNode.connect(env);
    env.connect(destination);

    osc.start(start);
    osc.stop(start + durationSec + 0.03);
  }

  dispose(): void {
    this.loadedInstruments.forEach((sf) => {
      try {
        sf.stop();
      } catch {
        // Ignore stop errors on teardown
      }
    });
    this.loadedInstruments.clear();
  }
}
