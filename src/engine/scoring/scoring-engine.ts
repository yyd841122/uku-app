import type {
  ChordDetectionEvent,
  ChordEvent,
  EventJudgement,
  IScoringEngine,
  JudgementGrade,
  UkuSong,
  WeakSpotReport,
} from '../../contracts';
import { normalizeChordSymbol } from '../mic/chord-matcher';
import { analyzeWeakSpots } from './weak-spot-analyzer';

export const PERFECT_WINDOW_MS = 120;
export const GOOD_WINDOW_MS = 250;

export function classifyJudgementGrade(
  isChordMatch: boolean,
  detectedSymbol: string | null,
  timingOffsetMs: number
): JudgementGrade {
  if (detectedSymbol === null) {
    return 'miss';
  }
  if (!isChordMatch) {
    return 'wrong_chord';
  }
  const absOffset = Math.abs(timingOffsetMs);
  if (absOffset <= PERFECT_WINDOW_MS) {
    return 'perfect';
  }
  if (absOffset <= GOOD_WINDOW_MS) {
    return 'good';
  }
  return timingOffsetMs < 0 ? 'early' : 'late';
}

const GRADE_PRIORITY: Readonly<Record<JudgementGrade, number>> = {
  perfect: 5,
  good: 4,
  early: 3,
  late: 3,
  wrong_chord: 2,
  miss: 1,
};

function isBetterJudgement(
  candidate: EventJudgement,
  existing: EventJudgement
): boolean {
  const candPrio = GRADE_PRIORITY[candidate.grade];
  const existPrio = GRADE_PRIORITY[existing.grade];
  if (candPrio !== existPrio) {
    return candPrio > existPrio;
  }
  const candAbs = Math.abs(candidate.timingOffsetMs);
  const existAbs = Math.abs(existing.timingOffsetMs);
  if (candAbs !== existAbs) {
    return candAbs < existAbs;
  }
  return candidate.confidence > existing.confidence;
}

/**
 * Real-time chord & rhythm scoring engine implementing IScoringEngine.
 */
export class ScoringEngine implements IScoringEngine {
  private judgements = new Map<string, EventJudgement>();
  private orderedIds: string[] = [];

  constructor(song?: UkuSong) {
    if (song) {
      this.reset(song);
    }
  }

  reset(song: UkuSong): void {
    this.judgements.clear();
    this.orderedIds = song.chords.map((c) => c.id);
  }

  recordDetection(
    event: ChordDetectionEvent,
    chordEvent: ChordEvent
  ): EventJudgement {
    const expectedMatchesChord =
      event.expectedSymbol === null ||
      normalizeChordSymbol(event.expectedSymbol) ===
        normalizeChordSymbol(chordEvent.symbol);

    const timingOffsetMs =
      expectedMatchesChord && Number.isFinite(event.timingOffsetMs)
        ? Math.round(event.timingOffsetMs)
        : Math.round((event.songTimeSec - chordEvent.timeSec) * 1000);

    const isChordMatch =
      event.detectedSymbol !== null
        ? normalizeChordSymbol(event.detectedSymbol) ===
          normalizeChordSymbol(chordEvent.symbol)
        : expectedMatchesChord && event.isMatch;

    const grade = classifyJudgementGrade(
      isChordMatch,
      event.detectedSymbol,
      timingOffsetMs
    );

    const candidate: EventJudgement = {
      chordEventId: chordEvent.id,
      sectionId: chordEvent.sectionId,
      expectedSymbol: chordEvent.symbol,
      detectedSymbol: event.detectedSymbol,
      grade,
      timingOffsetMs,
      confidence: event.confidence,
      evaluatedAtSec: event.songTimeSec,
    };

    if (!this.orderedIds.includes(chordEvent.id)) {
      this.orderedIds.push(chordEvent.id);
    }

    const existing = this.judgements.get(chordEvent.id);
    if (existing && !isBetterJudgement(candidate, existing)) {
      return existing;
    }

    this.judgements.set(chordEvent.id, candidate);
    return candidate;
  }

  markMissed(chordEvent: ChordEvent): EventJudgement {
    const judgement: EventJudgement = {
      chordEventId: chordEvent.id,
      sectionId: chordEvent.sectionId,
      expectedSymbol: chordEvent.symbol,
      detectedSymbol: null,
      grade: 'miss',
      timingOffsetMs: 0,
      confidence: 0,
      evaluatedAtSec: chordEvent.timeSec + chordEvent.durationSec,
    };

    if (!this.orderedIds.includes(chordEvent.id)) {
      this.orderedIds.push(chordEvent.id);
    }
    this.judgements.set(chordEvent.id, judgement);
    return judgement;
  }

  getJudgements(): readonly EventJudgement[] {
    const result: EventJudgement[] = [];
    for (const id of this.orderedIds) {
      const j = this.judgements.get(id);
      if (j) result.push(j);
    }
    return result;
  }

  getJudgementMap(): Readonly<Record<string, EventJudgement>> {
    const map: Record<string, EventJudgement> = {};
    for (const [id, j] of this.judgements.entries()) {
      map[id] = j;
    }
    return map;
  }

  computeReport(song: UkuSong): WeakSpotReport {
    // Fill any unplayed/undetected song chords as `miss` for the full report
    // without mutating the live `this.judgements` map.
    if (song.chords.length === 0) {
      return analyzeWeakSpots(song, this.getJudgements());
    }

    const completeJudgements: EventJudgement[] = song.chords.map((chord) => {
      const recorded = this.judgements.get(chord.id);
      if (recorded) return recorded;
      return {
        chordEventId: chord.id,
        sectionId: chord.sectionId,
        expectedSymbol: chord.symbol,
        detectedSymbol: null,
        grade: 'miss',
        timingOffsetMs: 0,
        confidence: 0,
        evaluatedAtSec: chord.timeSec + chord.durationSec,
      };
    });

    return analyzeWeakSpots(song, completeJudgements);
  }
}
