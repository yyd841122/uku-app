/**
 * Frozen Scoring, Weak-Spot Analysis & Practice Session Contracts (Step 0)
 */

import type { LoopRange } from './audio';
import type {
  AudioCaptureMode,
  ChordDetectionEvent,
  NoteDetectionEvent,
} from './recognition';
import type { ChordEvent, TabEvent, UkuSong } from './song';

export type JudgementGrade =
  | 'perfect'
  | 'good'
  | 'early'
  | 'late'
  | 'wrong_chord'
  | 'wrong_note'
  | 'miss';

export interface EventJudgement {
  readonly chordEventId: string;
  readonly tabEventId?: string;
  readonly sectionId: string;
  readonly expectedSymbol: string;
  readonly detectedSymbol: string | null;
  readonly grade: JudgementGrade;
  readonly timingOffsetMs: number;
  readonly confidence: number;
  readonly evaluatedAtSec: number;
}

export interface GradeCounts {
  readonly perfect: number;
  readonly good: number;
  readonly early: number;
  readonly late: number;
  readonly wrong: number;
  readonly miss: number;
}

export interface SectionScore {
  readonly sectionId: string;
  readonly sectionName: string;
  readonly startBar: number;
  readonly endBar: number;
  readonly totalEvents: number;
  readonly hitCount: number;
  /** Percentage in [0, 100]. */
  readonly chordAccuracy: number;
  /** Percentage in [0, 100]. */
  readonly rhythmAccuracy: number;
  /** Weighted section score in [0, 100]. */
  readonly overallScore: number;
  readonly maxConsecutiveErrors: number;
  readonly isWeakSpot: boolean;
  /** Number of non-miss events (played on the beat, right or wrong chord). */
  readonly coveredCount?: number;
  /** Coverage rate in [0, 100]: (total - miss) / total * 100. */
  readonly coverageRate?: number;
  /** Number of passing events (non-miss and non-wrong). */
  readonly passCount?: number;
  /** Pass rate in [0, 100]: (total - miss - wrong) / total * 100. */
  readonly passRate?: number;
  readonly wrongCount?: number;
  readonly missCount?: number;
}

export interface ChordTransitionBottleneck {
  readonly fromSymbol: string;
  readonly toSymbol: string;
  readonly sectionId: string;
  readonly occurrences: number;
  readonly errorCount: number;
  readonly avgDelayMs: number;
}

export interface ReinforceConfig {
  readonly sectionId: string;
  readonly sectionName: string;
  readonly loopRange: LoopRange;
  /** Recommended initial slow-down speed (default 0.75). */
  readonly recommendedSpeed: number;
  /** Accuracy threshold to auto step-up speed (default 85). */
  readonly targetAccuracy: number;
  /** Speed increment after consecutive passes (default 0.05). */
  readonly speedStepUp: number;
  readonly focusTransition?: {
    readonly fromSymbol: string;
    readonly toSymbol: string;
  };
}

export interface WeakSpotItem {
  readonly sectionId: string;
  readonly sectionName: string;
  readonly startBar: number;
  readonly endBar: number;
  readonly accuracy: number;
  readonly reason: string;
  readonly bottleneck?: ChordTransitionBottleneck;
  readonly reinforceConfig: ReinforceConfig;
}

export interface WeakSpotReport {
  readonly songId: string;
  /** 55% chordScore + 35% rhythmScore + 10% continuityScore. */
  readonly overallScore: number;
  readonly chordScore: number;
  readonly rhythmScore: number;
  readonly continuityScore: number;
  readonly sectionScores: readonly SectionScore[];
  readonly weakSpots: readonly WeakSpotItem[];
  readonly bottlenecks: readonly ChordTransitionBottleneck[];
  /** Pass rate in [0, 100]: (total - miss - wrong) / total * 100. */
  readonly passRate?: number;
  /** Coverage rate in [0, 100]: (total - miss) / total * 100. */
  readonly coverageRate?: number;
  /** Breakdown of judgements across the 6 grade buckets. */
  readonly gradeCounts?: GradeCounts;
}

export interface PracticeSessionRecord {
  readonly id: string;
  readonly songId: string;
  readonly songTitle: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationSec: number;
  readonly playbackRate: number;
  readonly audioMode: AudioCaptureMode;
  readonly usedMic: boolean;
  readonly overallScore: number;
  readonly chordScore: number;
  readonly rhythmScore: number;
  readonly continuityScore: number;
  readonly sectionScores: readonly SectionScore[];
  readonly weakSpotSectionIds: readonly string[];
}

export interface IScoringEngine {
  reset(song: UkuSong): void;
  recordDetection(
    event: ChordDetectionEvent,
    chordEvent: ChordEvent
  ): EventJudgement;
  markMissed(chordEvent: ChordEvent): EventJudgement;
  recordNoteDetection(event: NoteDetectionEvent, tabEvent: TabEvent): EventJudgement;
  markTabEventMissed(tabEvent: TabEvent): EventJudgement;
  getJudgements(): readonly EventJudgement[];
  getJudgementMap(): Readonly<Record<string, EventJudgement>>;
  computeReport(song: UkuSong): WeakSpotReport;
}
