import type {
  ChordEvent,
  ChordTransitionBottleneck,
  EventJudgement,
  GradeCounts,
  JudgementGrade,
  ReinforceConfig,
  SectionScore,
  SongSection,
  TabEvent,
  UkuSong,
  WeakSpotItem,
  WeakSpotReport,
} from '../../contracts';

const HIT_GRADES: ReadonlySet<JudgementGrade> = new Set(['perfect', 'good']);
const CHORD_MATCH_GRADES: ReadonlySet<JudgementGrade> = new Set([
  'perfect',
  'good',
  'early',
  'late',
]);

export function rhythmPointsForGrade(grade: JudgementGrade, absOffsetMs: number): number {
  switch (grade) {
    case 'perfect':
      return 100;
    case 'good':
      return 80;
    case 'early':
    case 'late':
      return Math.max(20, 60 - Math.min(40, Math.round((absOffsetMs - 250) / 10)));
    case 'wrong_chord':
    case 'wrong_note':
      return absOffsetMs <= 120 ? 40 : absOffsetMs <= 250 ? 25 : 10;
    case 'miss':
      return 0;
  }
}

export function computeGradeCounts(
  judgements: readonly EventJudgement[]
): GradeCounts {
  let perfect = 0;
  let good = 0;
  let early = 0;
  let late = 0;
  let wrong = 0;
  let miss = 0;

  for (const j of judgements) {
    switch (j.grade) {
      case 'perfect':
        perfect += 1;
        break;
      case 'good':
        good += 1;
        break;
      case 'early':
        early += 1;
        break;
      case 'late':
        late += 1;
        break;
      case 'wrong_chord':
      case 'wrong_note':
        wrong += 1;
        break;
      case 'miss':
        miss += 1;
        break;
    }
  }

  return { perfect, good, early, late, wrong, miss };
}

export function computePassAndCoverage(judgements: readonly EventJudgement[]): {
  readonly total: number;
  readonly coveredCount: number;
  readonly coverageRate: number;
  readonly passCount: number;
  readonly passRate: number;
  readonly wrongCount: number;
  readonly missCount: number;
  readonly gradeCounts: GradeCounts;
} {
  const gradeCounts = computeGradeCounts(judgements);
  const total = judgements.length;
  if (total === 0) {
    return {
      total: 0,
      coveredCount: 0,
      coverageRate: 0,
      passCount: 0,
      passRate: 0,
      wrongCount: 0,
      missCount: 0,
      gradeCounts,
    };
  }

  const coveredCount = total - gradeCounts.miss;
  const passCount = total - gradeCounts.miss - gradeCounts.wrong;
  const coverageRate = Math.round((coveredCount / total) * 100);
  const passRate = Math.round((passCount / total) * 100);

  return {
    total,
    coveredCount,
    coverageRate,
    passCount,
    passRate,
    wrongCount: gradeCounts.wrong,
    missCount: gradeCounts.miss,
    gradeCounts,
  };
}

export function computeAggregateScores(
  judgements: readonly EventJudgement[]
): {
  overallScore: number;
  chordScore: number;
  rhythmScore: number;
  continuityScore: number;
} {
  if (judgements.length === 0) {
    return {
      overallScore: 0,
      chordScore: 0,
      rhythmScore: 0,
      continuityScore: 0,
    };
  }

  let chordMatched = 0;
  let rhythmSum = 0;
  let nonMissCount = 0;
  let currentStreak = 0;
  let longestStreak = 0;

  for (const j of judgements) {
    if (CHORD_MATCH_GRADES.has(j.grade)) {
      chordMatched += 1;
    }
    rhythmSum += rhythmPointsForGrade(j.grade, Math.abs(j.timingOffsetMs));

    if (j.grade !== 'miss') {
      nonMissCount += 1;
    }
    if (HIT_GRADES.has(j.grade)) {
      currentStreak += 1;
      if (currentStreak > longestStreak) longestStreak = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  const total = judgements.length;
  const chordScore = Math.round((chordMatched / total) * 100);
  const rhythmScore = Math.round(rhythmSum / total);
  const continuityScore = Math.round(
    (nonMissCount / total) * 60 + (longestStreak / total) * 40
  );

  // 55% chord accuracy + 35% rhythm precision + 10% continuity
  const overallScore = Math.max(
    0,
    Math.min(100, Math.round(chordScore * 0.55 + rhythmScore * 0.35 + continuityScore * 0.1))
  );

  return { overallScore, chordScore, rhythmScore, continuityScore };
}

/**
 * Derive fallback 4-bar sections if a song has no explicit sections defined.
 */
function resolveSections(song: UkuSong): readonly SongSection[] {
  if (song.sections.length > 0) {
    return song.sections;
  }
  if (song.chords.length === 0) {
    return [];
  }

  const maxBar = song.chords.reduce((m, c) => Math.max(m, c.bar), 1);
  const sections: SongSection[] = [];
  for (let startBar = 1; startBar <= maxBar; startBar += 4) {
    const endBar = Math.min(maxBar, startBar + 3);
    const inRange = song.chords.filter((c) => c.bar >= startBar && c.bar <= endBar);
    if (inRange.length === 0) continue;
    const startTimeSec = inRange[0].timeSec;
    const last = inRange[inRange.length - 1];
    const endTimeSec = last.timeSec + last.durationSec;
    sections.push({
      id: `window-${startBar}-${endBar}`,
      name: `第 ${startBar}–${endBar} 小节`,
      startBar,
      endBar,
      startTimeSec,
      endTimeSec,
    });
  }
  return sections;
}

function getChordsForSection(song: UkuSong, section: SongSection): readonly ChordEvent[] {
  const byId = song.chords.filter((c) => c.sectionId === section.id);
  if (byId.length > 0) return byId;
  return song.chords.filter((c) => c.bar >= section.startBar && c.bar <= section.endBar);
}

function getTabEventsForSection(song: UkuSong, section: SongSection): readonly TabEvent[] {
  const scorable = (song.tabEvents ?? []).filter((ev) => ev.scorable !== false);
  const byId = scorable.filter((ev) => ev.sectionId === section.id);
  if (byId.length > 0) return byId;
  return scorable.filter((ev) => ev.bar >= section.startBar && ev.bar <= section.endBar);
}

/**
 * Analyze chord-to-chord transitions within each section to pinpoint bottleneck switches
 * (e.g. F -> G with high error rate or average late delay).
 */
export function detectTransitionBottlenecks(
  song: UkuSong,
  judgementByChordId: Readonly<Record<string, EventJudgement>>
): ChordTransitionBottleneck[] {
  const sections = resolveSections(song);
  interface Accum {
    fromSymbol: string;
    toSymbol: string;
    sectionId: string;
    occurrences: number;
    errorCount: number;
    delaySumMs: number;
    delayCount: number;
  }

  const map = new Map<string, Accum>();

  for (const section of sections) {
    const chords = getChordsForSection(song, section);
    for (let i = 1; i < chords.length; i++) {
      const prev = chords[i - 1];
      const curr = chords[i];
      if (prev.symbol === curr.symbol) continue;

      const judgement = judgementByChordId[curr.id];
      if (!judgement) continue;

      const key = `${section.id}::${prev.symbol}->${curr.symbol}`;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          fromSymbol: prev.symbol,
          toSymbol: curr.symbol,
          sectionId: section.id,
          occurrences: 0,
          errorCount: 0,
          delaySumMs: 0,
          delayCount: 0,
        };
        map.set(key, entry);
      }

      entry.occurrences += 1;
      const isError = !HIT_GRADES.has(judgement.grade);
      if (isError) {
        entry.errorCount += 1;
      }
      if (judgement.grade !== 'miss') {
        entry.delaySumMs += judgement.timingOffsetMs;
        entry.delayCount += 1;
      }
    }
  }

  const bottlenecks: ChordTransitionBottleneck[] = [];
  for (const acc of map.values()) {
    const avgDelayMs =
      acc.delayCount > 0 ? Math.round(acc.delaySumMs / acc.delayCount) : 0;
    const errorRate = acc.occurrences > 0 ? acc.errorCount / acc.occurrences : 0;

    if (acc.errorCount > 0 || avgDelayMs >= 100 || errorRate >= 0.35) {
      bottlenecks.push({
        fromSymbol: acc.fromSymbol,
        toSymbol: acc.toSymbol,
        sectionId: acc.sectionId,
        occurrences: acc.occurrences,
        errorCount: acc.errorCount,
        avgDelayMs,
      });
    }
  }

  // Sort by error count desc, then avgDelayMs desc
  bottlenecks.sort((a, b) => {
    if (b.errorCount !== a.errorCount) return b.errorCount - a.errorCount;
    return Math.abs(b.avgDelayMs) - Math.abs(a.avgDelayMs);
  });

  return bottlenecks;
}

/**
 * Compute full WeakSpotReport from song structure and per-event judgements.
 * Automatically marks sections with accuracy < 75% or >= 2 consecutive errors
 * as weak spots and generates 0.75x A-B loop ReinforceConfig.
 */
export function analyzeWeakSpots(
  song: UkuSong,
  judgements: readonly EventJudgement[]
): WeakSpotReport {
  const isFingerstyle =
    song.meta.playStyle === 'fingerstyle' &&
    Boolean(song.tabEvents && song.tabEvents.length > 0);

  const judgementByEventId: Record<string, EventJudgement> = {};
  for (const j of judgements) {
    const key = isFingerstyle ? (j.tabEventId ?? j.chordEventId) : j.chordEventId;
    judgementByEventId[key] = j;
  }

  const aggregate = computeAggregateScores(judgements);
  const sections = resolveSections(song);
  const bottlenecks = isFingerstyle
    ? []
    : detectTransitionBottlenecks(song, judgementByEventId);

  const sectionScores: SectionScore[] = [];
  const weakSpots: WeakSpotItem[] = [];

  for (const section of sections) {
    const sectionJudgements: EventJudgement[] = isFingerstyle
      ? getTabEventsForSection(song, section)
          .map((ev) => judgementByEventId[ev.id])
          .filter((j): j is EventJudgement => j !== undefined)
      : getChordsForSection(song, section)
          .map((c) => judgementByEventId[c.id])
          .filter((j): j is EventJudgement => j !== undefined);

    if (sectionJudgements.length === 0) {
      continue;
    }

    let hitCount = 0;
    let consecutiveErrors = 0;
    let maxConsecutiveErrors = 0;

    for (const j of sectionJudgements) {
      if (HIT_GRADES.has(j.grade)) {
        hitCount += 1;
        consecutiveErrors = 0;
      } else {
        consecutiveErrors += 1;
        if (consecutiveErrors > maxConsecutiveErrors) {
          maxConsecutiveErrors = consecutiveErrors;
        }
      }
    }

    const secAgg = computeAggregateScores(sectionJudgements);
    const secRates = computePassAndCoverage(sectionJudgements);
    const hitAccuracy = Math.round((hitCount / sectionJudgements.length) * 100);
    const isWeakSpot = hitAccuracy < 75 || maxConsecutiveErrors >= 2;

    const scoreEntry: SectionScore = {
      sectionId: section.id,
      sectionName: section.name,
      startBar: section.startBar,
      endBar: section.endBar,
      totalEvents: sectionJudgements.length,
      hitCount,
      chordAccuracy: secAgg.chordScore,
      rhythmAccuracy: secAgg.rhythmScore,
      overallScore: secAgg.overallScore,
      maxConsecutiveErrors,
      isWeakSpot,
      coveredCount: secRates.coveredCount,
      coverageRate: secRates.coverageRate,
      passCount: secRates.passCount,
      passRate: secRates.passRate,
      wrongCount: secRates.wrongCount,
      missCount: secRates.missCount,
    };
    sectionScores.push(scoreEntry);

    if (isWeakSpot) {
      const topBottleneck = bottlenecks.find((b) => b.sectionId === section.id);
      const reasons: string[] = [];
      if (hitAccuracy < 75) {
        reasons.push(`段落命中率 ${hitAccuracy}% (< 75%)`);
      }
      if (maxConsecutiveErrors >= 2) {
        reasons.push(`出现连续 ${maxConsecutiveErrors} 次失误`);
      }
      if (topBottleneck) {
        const delayText =
          topBottleneck.avgDelayMs > 0
            ? `平均延迟 +${topBottleneck.avgDelayMs}ms`
            : topBottleneck.avgDelayMs < 0
              ? `平均抢拍 ${topBottleneck.avgDelayMs}ms`
              : `失误 ${topBottleneck.errorCount} 次`;
        reasons.push(
          `${topBottleneck.fromSymbol} → ${topBottleneck.toSymbol} 切换${delayText}`
        );
      }

      const reinforceConfig: ReinforceConfig = {
        sectionId: section.id,
        sectionName: section.name,
        loopRange: {
          enabled: true,
          startSec: section.startTimeSec,
          endSec: section.endTimeSec,
          sectionId: section.id,
          label: section.name,
        },
        recommendedSpeed: 0.75,
        targetAccuracy: 85,
        speedStepUp: 0.05,
        focusTransition: topBottleneck
          ? {
              fromSymbol: topBottleneck.fromSymbol,
              toSymbol: topBottleneck.toSymbol,
            }
          : undefined,
      };

      weakSpots.push({
        sectionId: section.id,
        sectionName: section.name,
        startBar: section.startBar,
        endBar: section.endBar,
        accuracy: hitAccuracy,
        reason: reasons.join('；'),
        bottleneck: topBottleneck,
        reinforceConfig,
      });
    }
  }

  // Sort weakest section first
  weakSpots.sort((a, b) => a.accuracy - b.accuracy);

  const overallRates = computePassAndCoverage(judgements);

  return {
    songId: song.id,
    overallScore: aggregate.overallScore,
    chordScore: aggregate.chordScore,
    rhythmScore: aggregate.rhythmScore,
    continuityScore: aggregate.continuityScore,
    sectionScores,
    weakSpots,
    bottlenecks,
    passRate: overallRates.passRate,
    coverageRate: overallRates.coverageRate,
    gradeCounts: overallRates.gradeCounts,
  };
}
