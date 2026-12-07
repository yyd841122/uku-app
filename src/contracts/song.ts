/**
 * Frozen Song & Music Data Contracts (Step 0)
 * Unified internal IR (`UkuSong`) decoupling business logic from external formats.
 */

export type TuningMode = 'high-g' | 'low-g';

export type PlayStyle = 'strum' | 'fingerstyle';

export type DisplayStyle = 'chord-cards' | 'tab';

export type TabTechnique =
  | 'pluck'
  | 'strum_down'
  | 'strum_up'
  | 'chuck'
  | 'hammer'
  | 'pull'
  | 'slide';

export type RightHandFinger = 'p' | 'i' | 'm' | 'a';

export type DifficultyLevel = 'beginner' | 'intermediate' | 'advanced';

export interface TimeSignature {
  readonly beatsPerBar: number;
  readonly beatUnit: 4 | 8;
}

/**
 * Ukulele chord voicing definition in G-C-E-A string order (index 0 = G, 3 = A).
 * `0` = open string, `-1` = muted string.
 */
export interface UkuleleVoicing {
  readonly id: string;
  readonly symbol: string;
  readonly name: string;
  readonly frets: readonly [number, number, number, number];
  readonly fingers: readonly [number, number, number, number];
  readonly baseFret: number;
  readonly barres?: readonly number[];
  /** 0 = C, 1 = C#, ..., 11 = B */
  readonly pitchClasses: readonly number[];
  readonly difficulty: DifficultyLevel;
  readonly tuning?: TuningMode;
}

export type StrumDirection = 'D' | 'U' | 'X' | '-';

export interface StrumStep {
  readonly subdivisionIndex: number;
  /** Offset in beats from the start of the pattern (e.g. 0, 0.5, 1, 1.5). */
  readonly beatOffset: number;
  readonly direction: StrumDirection;
  readonly accent?: boolean;
}

export interface StrumPattern {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly beatsPerBar: number;
  readonly subdivisionsPerBeat: number;
  readonly steps: readonly StrumStep[];
}

export interface SongSection {
  readonly id: string;
  readonly name: string;
  /** 1-based inclusive start bar. */
  readonly startBar: number;
  /** 1-based inclusive end bar. */
  readonly endBar: number;
  readonly startTimeSec: number;
  readonly endTimeSec: number;
}

export interface BeatPoint {
  /** 1-based bar index. */
  readonly bar: number;
  /** 1-based beat index within bar. */
  readonly beat: number;
  readonly timeSec: number;
  readonly isDownbeat?: boolean;
}

export interface ChordEvent {
  readonly id: string;
  readonly sectionId: string;
  readonly bar: number;
  readonly beat: number;
  readonly timeSec: number;
  readonly durationBeats: number;
  readonly durationSec: number;
  readonly symbol: string;
  readonly voicingId: string;
  readonly strumPatternId: string;
  readonly lyric?: string;
}

export interface LyricBeatEvent {
  readonly id: string;
  readonly sectionId: string;
  readonly bar: number;
  /** 1-based beat position within bar (may be fractional, e.g. 1, 1.5, 2). */
  readonly beat: number;
  readonly timeSec: number;
  readonly durationBeats: number;
  readonly durationSec: number;
  readonly text: string;
  readonly chordEventId?: string;
}

export interface TabNote {
  /** 0 = G (4th), 1 = C (3rd), 2 = E (2nd), 3 = A (1st). */
  readonly stringIndex: 0 | 1 | 2 | 3;
  /** 0 = open string, >0 = fret, -1 = muted/chuck (×). */
  readonly fret: number;
  /** MIDI pitch (0 if muted/chuck). */
  readonly midi: number;
  readonly finger?: RightHandFinger;
}

export interface TabEvent {
  readonly id: string;
  readonly sectionId: string;
  readonly bar: number;
  /** 1-based beat position within bar (may be fractional). */
  readonly beat: number;
  readonly timeSec: number;
  readonly durationBeats: number;
  readonly durationSec: number;
  readonly notes: readonly TabNote[];
  readonly technique?: TabTechnique;
  readonly chordSymbol?: string;
  readonly scorable?: boolean;
}

export interface RefNoteEvent {
  readonly timeSec: number;
  readonly durationSec: number;
  readonly midi: number;
  /** Normalized velocity in [0, 1]. */
  readonly velocity: number;
  readonly stringIndex?: 0 | 1 | 2 | 3;
  readonly fret?: number;
}

export interface SongMeta {
  readonly title: string;
  readonly artist: string;
  readonly key: string;
  readonly capo: number;
  readonly tuning: TuningMode;
  readonly bpm: number;
  readonly timeSignature: TimeSignature;
  readonly durationSec: number;
  readonly difficulty: DifficultyLevel;
  readonly playStyle?: PlayStyle;
  readonly tags?: readonly string[];
  readonly source: 'builtin' | 'chordpro' | 'custom' | 'audio-ai';
}

export interface SongAudioStems {
  readonly originalUrl?: string;
  readonly accompanimentUrl?: string;
  readonly originalKey?: string;
  readonly vocalsKey?: string;
  readonly accompanimentKey?: string;
  readonly drumsKey?: string;
  readonly bassKey?: string;
}

export interface SongAiMeta {
  readonly engine: 'sidecar' | 'browser';
  readonly stemsSeparated: boolean;
  readonly lyricsAligned: boolean;
  readonly suggestedCapo: number;
  readonly enginesUsed: readonly string[];
}

export interface SongTracks {
  readonly ukuleleRefNotes: readonly RefNoteEvent[];
  readonly bassNotes?: readonly RefNoteEvent[];
  readonly audioStems?: SongAudioStems;
}

export interface UkuSong {
  readonly id: string;
  readonly meta: SongMeta;
  readonly sections: readonly SongSection[];
  readonly beatGrid: readonly BeatPoint[];
  readonly chords: readonly ChordEvent[];
  readonly lyrics?: readonly LyricBeatEvent[];
  readonly tabEvents?: readonly TabEvent[];
  readonly aiMeta?: SongAiMeta;
  readonly tracks: SongTracks;
}

export interface SongSearchResult {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly source: 'local' | 'remote';
  readonly song?: UkuSong;
  readonly bpm?: number;
  readonly key?: string;
  readonly difficulty?: DifficultyLevel;
  readonly previewChordPro?: string;
}
