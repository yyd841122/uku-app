/**
 * Frozen Microphone, Tuner & Polyphonic Strumming Recognition Contracts (Step 0)
 *
 * Defaults follow Caesar's 3A-speaker constraint:
 * designed for normal phone/laptop mic + external speaker playback without
 * forcing headphones (`audioMode: 'speaker'`, `echoCancellation: true`,
 * `autoGainControl: false`, `noiseSuppression: false`).
 */

import type { TabEvent, TuningMode } from './song';

export type AudioCaptureMode = 'speaker' | 'headphones';

export interface MicConfig {
  readonly audioMode: AudioCaptureMode;
  readonly echoCancellation: boolean;
  readonly autoGainControl: boolean;
  readonly noiseSuppression: boolean;
  /** Measured round-trip latency offset in milliseconds, subtracted from detection timestamps. */
  readonly calibrationOffsetMs: number;
  readonly tuning: TuningMode;
  /** Concert pitch A4 reference frequency in Hz (430..450, default 440). */
  readonly a4Hz?: number;
}

export const DEFAULT_MIC_CONFIG: Readonly<MicConfig> = {
  audioMode: 'speaker',
  echoCancellation: true,
  autoGainControl: false,
  noiseSuppression: false,
  calibrationOffsetMs: 0,
  tuning: 'high-g',
  a4Hz: 440,
};

export type MicStatus =
  | 'idle'
  | 'requesting'
  | 'active'
  | 'denied'
  | 'unsupported'
  | 'error';

export interface TunerReading {
  readonly frequencyHz: number;
  /** Pitch clarity / confidence in [0, 1]. */
  readonly clarity: number;
  /** Signal RMS amplitude in [0, 1]. */
  readonly rms: number;
  readonly noteName: string;
  /** Cents deviation relative to nearest note / target string (-50..+50). */
  readonly centsOffset: number;
  readonly targetStringIndex: 0 | 1 | 2 | 3 | null;
  readonly targetStringName: string | null;
  readonly inTune: boolean;
  readonly timestampMs: number;
}

export interface StrumOnsetEvent {
  /** Song timeline position (seconds) after calibration offset compensation. */
  readonly songTimeSec: number;
  /** Raw uncompensated timestamp (seconds). */
  readonly rawTimeSec: number;
  readonly fluxStrength: number;
  readonly rms: number;
}

export interface ChordDetectionEvent {
  /** Song timeline position (seconds) after calibration offset compensation. */
  readonly songTimeSec: number;
  readonly detectedSymbol: string | null;
  readonly expectedSymbol: string | null;
  /** Match confidence in [0, 1]. */
  readonly confidence: number;
  /** 12-bin normalized chromagram (C..B). */
  readonly chroma: readonly number[];
  readonly isMatch: boolean;
  /** Timing offset in ms relative to expected event (negative = early, positive = late). */
  readonly timingOffsetMs: number;
}

export interface NoteDetectionEvent {
  readonly songTimeSec: number;
  readonly detectedMidi: number | null;
  readonly detectedNoteName: string | null;
  readonly expectedMidis: readonly number[];
  readonly frequencyHz: number;
  readonly clarity: number;
  readonly isMatch: boolean;
  readonly timingOffsetMs: number;
  readonly centsOffset: number;
}

export interface CalibrationResult {
  readonly offsetMs: number;
  readonly samplesMs: readonly number[];
  /** Reliability score in [0, 1]. */
  readonly confidence: number;
  readonly completedAt: string;
}

export interface IMicEngine {
  readonly status: MicStatus;
  readonly config: MicConfig;
  readonly errorMessage: string | null;
  start(config?: Partial<MicConfig>): Promise<void>;
  stop(): void;
  updateConfig(patch: Partial<MicConfig>): Promise<void>;
  setExpectedChord(symbol: string | null, expectedTimeSec?: number): void;
  setSongChords(symbols: readonly string[] | null): void;
  setExpectedTabEvent(event: TabEvent | null): void;
  onTunerReading(listener: (reading: TunerReading) => void): () => void;
  onStrumOnset(listener: (event: StrumOnsetEvent) => void): () => void;
  onChordDetected(listener: (event: ChordDetectionEvent) => void): () => void;
  onNoteDetected(listener: (event: NoteDetectionEvent) => void): () => void;
}
