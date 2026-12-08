/**
 * Frozen Audio Engine & Multi-Bus Mixer Contracts (Step 0)
 */

import type { TabEvent, UkuleleVoicing } from './song';

export type InstrumentId =
  | 'acoustic_guitar'
  | 'grand_piano'
  | 'electric_piano'
  | 'strings';

export interface MixerState {
  readonly originalEnabled: boolean;
  /** Normalized volume in [0, 1]. */
  readonly originalVolume: number;
  readonly accompanimentEnabled: boolean;
  /** Normalized volume in [0, 1]. */
  readonly accompanimentVolume: number;
  readonly accompanimentInstrument: InstrumentId;
  readonly metronomeEnabled: boolean;
  /** Normalized volume in [0, 1]. */
  readonly metronomeVolume: number;
  /** V2.0 multi-stem playback controls (optional/defaulted for backwards compatibility). */
  readonly vocalsEnabled?: boolean;
  readonly vocalsVolume?: number;
  readonly drumsEnabled?: boolean;
  readonly drumsVolume?: number;
  readonly bassEnabled?: boolean;
  readonly bassVolume?: number;
  readonly synthGuideEnabled?: boolean;
}

export const DEFAULT_MIXER_STATE: Readonly<MixerState> = {
  originalEnabled: true,
  originalVolume: 0.85,
  accompanimentEnabled: true,
  accompanimentVolume: 0.75,
  accompanimentInstrument: 'acoustic_guitar',
  metronomeEnabled: false,
  metronomeVolume: 0.6,
  vocalsEnabled: true,
  vocalsVolume: 0.85,
  drumsEnabled: true,
  drumsVolume: 0.8,
  bassEnabled: true,
  bassVolume: 0.8,
  synthGuideEnabled: true,
};

export interface LoopRange {
  readonly enabled: boolean;
  readonly startSec: number;
  readonly endSec: number;
  readonly sectionId?: string;
  readonly label?: string;
}

export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'ended';

export interface CountInState {
  readonly active: boolean;
  readonly reason: 'start' | 'loop';
  readonly currentBeat: number;
  readonly totalBeats: number;
  readonly previewChordSymbol: string | null;
  readonly previewVoicingId: string | null;
}

export interface PlaybackState {
  readonly status: PlaybackStatus;
  readonly currentTimeSec: number;
  readonly durationSec: number;
  /** Speed multiplier, typically 0.5 to 1.25. */
  readonly playbackRate: number;
  readonly loopRange: LoopRange | null;
  readonly mixer: MixerState;
  readonly activeSectionId: string | null;
  readonly activeChordEventId: string | null;
  readonly usingFallbackSynth: boolean;
  /** Virtual capo semitone offset in [-6, +6] applied to synth tracks. */
  readonly transposeSemitones: number;
  /** Active count-in / loop transition countdown state, or null when inactive. */
  readonly countIn: CountInState | null;
  /** Whether to insert a 1-bar transition count-in before looping back. */
  readonly loopCountInEnabled: boolean;
  /** Whether to loop the entire song upon reaching the end. */
  readonly fullSongLoopEnabled: boolean;
}

export interface IAudioEngine {
  readonly state: PlaybackState;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  seek(timeSec: number): void;
  setPlaybackRate(rate: number): void;
  setLoopRange(range: LoopRange | null): void;
  setTransposeSemitones(semitones: number): void;
  setLoopCountInEnabled(enabled: boolean): void;
  setFullSongLoopEnabled(enabled: boolean): void;
  updateMixer(patch: Partial<MixerState>): void;
  /** High-precision master clock read for 60fps Canvas & mic scoring. */
  getCurrentTimeSec(): number;
  getAudioContextTimeSec(): number;
  /** Play a short strum preview of a ukulele voicing (for chord library & switch practice). */
  playChordPreview(voicing: UkuleleVoicing): Promise<void>;
  /** Play a single plucked ukulele note preview (for fingerstyle practice). */
  playNotePreview(midi: number, stringIndex?: 0 | 1 | 2 | 3): Promise<void>;
  /** Play a single tab event preview (pluck, dyad, or strum). */
  playTabEventPreview(event: TabEvent): Promise<void>;
  /** Play a single metronome click (for latency calibration & chord switch practice). */
  playMetronomeClick(accent?: boolean): Promise<void>;
}
