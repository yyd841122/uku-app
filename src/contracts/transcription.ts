/**
 * V2.0 Audio-to-Ukulele Transcription & Stem Separation Contracts (Step 0)
 */

import type { PlayStyle, UkuSong } from './song';

export type AudioStemRole =
  | 'original'
  | 'vocals'
  | 'accompaniment'
  | 'drums'
  | 'bass';

export type TranscriptionMode = 'auto' | 'sidecar' | 'browser';

export type TranscriptionStage =
  | 'idle'
  | 'uploading'
  | 'decoding'
  | 'separating_stems'
  | 'detecting_beats'
  | 'detecting_chords'
  | 'transcribing_melody'
  | 'aligning_lyrics'
  | 'building_song'
  | 'saving_stems'
  | 'done'
  | 'error';

export interface TranscriptionProgress {
  readonly stage: TranscriptionStage;
  /** Progress percentage in [0, 100]. */
  readonly percent: number;
  readonly message: string;
}

export interface TranscriptionOptions {
  readonly title?: string;
  readonly artist?: string;
  readonly mode?: TranscriptionMode;
  readonly playStyle?: PlayStyle;
  readonly separateStems?: boolean;
  readonly alignLyrics?: boolean;
  readonly language?: string;
  readonly sidecarUrl?: string;
  readonly signal?: AbortSignal;
}

export interface TranscriptionResult {
  readonly song: UkuSong;
  readonly engineUsed: 'sidecar' | 'browser';
  readonly stemsSaved: readonly AudioStemRole[];
  readonly elapsedMs: number;
}

export interface SidecarHealth {
  readonly online: boolean;
  readonly url: string;
  readonly version?: string;
  readonly device?: string;
  readonly cudaAvailable?: boolean;
  readonly gpuName?: string;
  readonly capabilities?: {
    readonly htdemucs?: boolean;
    readonly beatThis?: boolean;
    readonly basicPitch?: boolean;
    readonly fasterWhisper?: boolean;
  };
  readonly error?: string;
}

export interface IAudioTranscriptionProvider {
  readonly kind: 'sidecar' | 'browser';
  checkHealth?(): Promise<SidecarHealth>;
  transcribe(
    file: File | Blob,
    options?: TranscriptionOptions,
    onProgress?: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptionResult>;
}
