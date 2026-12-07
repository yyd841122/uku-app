import { describe, expect, it } from 'vitest';
import type { ChordEvent, UkuSong } from '../../contracts';
import { ScoringEngine } from '../../engine/scoring';
import {
  getCalibrationOffsetMs,
  getCustomSongs,
  getPracticeSessions,
  saveCalibrationResult,
  saveCustomSong,
  savePracticeSession,
} from '../../storage/practice-db';

function buildMockSong(): UkuSong {
  const chords: ChordEvent[] = [
    // Verse (bars 1-4): C -> G -> Am -> F
    {
      id: 'v1',
      sectionId: 'verse',
      bar: 1,
      beat: 1,
      timeSec: 0,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'C',
      voicingId: 'C-open',
      strumPatternId: 'island',
    },
    {
      id: 'v2',
      sectionId: 'verse',
      bar: 2,
      beat: 1,
      timeSec: 2,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'G',
      voicingId: 'G-open',
      strumPatternId: 'island',
    },
    {
      id: 'v3',
      sectionId: 'verse',
      bar: 3,
      beat: 1,
      timeSec: 4,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'Am',
      voicingId: 'Am-open',
      strumPatternId: 'island',
    },
    {
      id: 'v4',
      sectionId: 'verse',
      bar: 4,
      beat: 1,
      timeSec: 6,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'F',
      voicingId: 'F-open',
      strumPatternId: 'island',
    },
    // Chorus (bars 5-8): F -> G -> C -> F -> G -> C (with F -> G transitions)
    {
      id: 'c1',
      sectionId: 'chorus',
      bar: 5,
      beat: 1,
      timeSec: 8,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'F',
      voicingId: 'F-open',
      strumPatternId: 'island',
    },
    {
      id: 'c2',
      sectionId: 'chorus',
      bar: 6,
      beat: 1,
      timeSec: 10,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'G',
      voicingId: 'G-open',
      strumPatternId: 'island',
    },
    {
      id: 'c3',
      sectionId: 'chorus',
      bar: 7,
      beat: 1,
      timeSec: 12,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'F',
      voicingId: 'F-open',
      strumPatternId: 'island',
    },
    {
      id: 'c4',
      sectionId: 'chorus',
      bar: 8,
      beat: 1,
      timeSec: 14,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'G',
      voicingId: 'G-open',
      strumPatternId: 'island',
    },
  ];

  return {
    id: 'test-song-1',
    meta: {
      title: 'Test Song',
      artist: 'Test Artist',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 16,
      difficulty: 'beginner',
      source: 'builtin',
    },
    sections: [
      {
        id: 'verse',
        name: 'Verse',
        startBar: 1,
        endBar: 4,
        startTimeSec: 0,
        endTimeSec: 8,
      },
      {
        id: 'chorus',
        name: 'Chorus',
        startBar: 5,
        endBar: 8,
        startTimeSec: 8,
        endTimeSec: 16,
      },
    ],
    beatGrid: [],
    chords,
    tracks: { ukuleleRefNotes: [] },
  };
}

describe('scoring-engine & weak-spot-analyzer', () => {
  it('scores Verse 100%, flags Chorus (50% hit & F->G +200ms) as top weak spot, and builds 0.75x A-B reinforce config', () => {
    const song = buildMockSong();
    const engine = new ScoringEngine(song);

    // Verse: 4/4 perfect hits
    for (const c of song.chords.slice(0, 4)) {
      const j = engine.recordDetection(
        {
          songTimeSec: c.timeSec + 0.02,
          detectedSymbol: c.symbol,
          expectedSymbol: c.symbol,
          confidence: 0.95,
          chroma: new Array(12).fill(0),
          isMatch: true,
          timingOffsetMs: 20,
        },
        c
      );
      expect(j.grade).toBe('perfect');
    }

    // Chorus:
    // c1 (F): perfect
    engine.recordDetection(
      {
        songTimeSec: 8.03,
        detectedSymbol: 'F',
        expectedSymbol: 'F',
        confidence: 0.92,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 30,
      },
      song.chords[4]
    );
    // c2 (G after F): wrong_chord with +200ms delay
    const jC2 = engine.recordDetection(
      {
        songTimeSec: 10.2,
        detectedSymbol: 'C',
        expectedSymbol: 'G',
        confidence: 0.61,
        chroma: new Array(12).fill(0),
        isMatch: false,
        timingOffsetMs: 200,
      },
      song.chords[5]
    );
    expect(jC2.grade).toBe('wrong_chord');

    // c3 (F): perfect
    engine.recordDetection(
      {
        songTimeSec: 12.04,
        detectedSymbol: 'F',
        expectedSymbol: 'F',
        confidence: 0.91,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 40,
      },
      song.chords[6]
    );
    // c4 (G after F): wrong_chord with +200ms delay -> Chorus hitCount = 2/4 = 50%
    engine.recordDetection(
      {
        songTimeSec: 14.2,
        detectedSymbol: 'Em',
        expectedSymbol: 'G',
        confidence: 0.58,
        chroma: new Array(12).fill(0),
        isMatch: false,
        timingOffsetMs: 200,
      },
      song.chords[7]
    );

    const report = engine.computeReport(song);

    // Verify 55% chord + 35% rhythm + 10% continuity formula
    const expectedOverall = Math.round(
      report.chordScore * 0.55 +
        report.rhythmScore * 0.35 +
        report.continuityScore * 0.1
    );
    expect(report.overallScore).toBe(expectedOverall);
    expect(report.chordScore).toBe(75); // 6/8 matched

    // Section scores
    const verseScore = report.sectionScores.find((s) => s.sectionId === 'verse');
    const chorusScore = report.sectionScores.find((s) => s.sectionId === 'chorus');
    expect(verseScore?.isWeakSpot).toBe(false);
    expect(verseScore?.hitCount).toBe(4);
    expect(chorusScore?.isWeakSpot).toBe(true);
    expect(chorusScore?.hitCount).toBe(2);

    // Top weak spot is Chorus
    expect(report.weakSpots.length).toBe(1);
    const topWeak = report.weakSpots[0];
    expect(topWeak.sectionId).toBe('chorus');
    expect(topWeak.accuracy).toBe(50);

    // Bottleneck F -> G with +200ms avg delay
    expect(topWeak.bottleneck).toBeDefined();
    expect(topWeak.bottleneck?.fromSymbol).toBe('F');
    expect(topWeak.bottleneck?.toSymbol).toBe('G');
    expect(topWeak.bottleneck?.avgDelayMs).toBe(200);

    // ReinforceConfig: 0.75x speed + Chorus A-B loop + focusTransition F -> G
    expect(topWeak.reinforceConfig.recommendedSpeed).toBe(0.75);
    expect(topWeak.reinforceConfig.targetAccuracy).toBe(85);
    expect(topWeak.reinforceConfig.speedStepUp).toBe(0.05);
    expect(topWeak.reinforceConfig.loopRange).toEqual({
      enabled: true,
      startSec: 8,
      endSec: 16,
      sectionId: 'chorus',
      label: 'Chorus',
    });
    expect(topWeak.reinforceConfig.focusTransition).toEqual({
      fromSymbol: 'F',
      toSymbol: 'G',
    });
  });

  it('persists sessions, custom songs, and calibration offset via practice-db fallback', async () => {
    const song = buildMockSong();
    await saveCustomSong(song);
    const customSongs = await getCustomSongs();
    expect(customSongs.some((s) => s.id === song.id)).toBe(true);

    await saveCalibrationResult({
      offsetMs: 95,
      samplesMs: [90, 95, 100],
      confidence: 0.92,
      completedAt: new Date().toISOString(),
    });
    expect(await getCalibrationOffsetMs()).toBe(95);

    await savePracticeSession({
      id: 'sess-1',
      songId: song.id,
      songTitle: song.meta.title,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationSec: 60,
      playbackRate: 1,
      audioMode: 'speaker',
      usedMic: true,
      overallScore: 88,
      chordScore: 90,
      rhythmScore: 85,
      continuityScore: 90,
      sectionScores: [],
      weakSpotSectionIds: [],
    });
    const sessions = await getPracticeSessions(song.id);
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    expect(sessions[0].overallScore).toBe(88);
  });

  it('preserves better judgement when multiple strum frames hit the same chordEventId', () => {
    const song = buildMockSong();
    const engine = new ScoringEngine(song);
    const chord = song.chords[0];

    // First strum: perfect (+25ms)
    const first = engine.recordDetection(
      {
        songTimeSec: chord.timeSec + 0.025,
        detectedSymbol: 'C',
        expectedSymbol: 'C',
        confidence: 0.92,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 25,
      },
      chord
    );
    expect(first.grade).toBe('perfect');

    // Subsequent strum in the same bar: late (+320ms) -> must NOT overwrite perfect
    const afterLate = engine.recordDetection(
      {
        songTimeSec: chord.timeSec + 0.32,
        detectedSymbol: 'C',
        expectedSymbol: 'C',
        confidence: 0.95,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 320,
      },
      chord
    );
    expect(afterLate.grade).toBe('perfect');
    expect(afterLate.timingOffsetMs).toBe(25);

    // Subsequent wrong_chord -> must NOT overwrite perfect
    const afterWrong = engine.recordDetection(
      {
        songTimeSec: chord.timeSec + 0.5,
        detectedSymbol: 'Am',
        expectedSymbol: 'C',
        confidence: 0.8,
        chroma: new Array(12).fill(0),
        isMatch: false,
        timingOffsetMs: 500,
      },
      chord
    );
    expect(afterWrong.grade).toBe('perfect');
    expect(engine.getJudgementMap()[chord.id].grade).toBe('perfect');

    // Better perfect (smaller |timingOffsetMs|) DOES upgrade an earlier perfect
    const tighter = engine.recordDetection(
      {
        songTimeSec: chord.timeSec + 0.01,
        detectedSymbol: 'C',
        expectedSymbol: 'C',
        confidence: 0.9,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 10,
      },
      chord
    );
    expect(tighter.grade).toBe('perfect');
    expect(tighter.timingOffsetMs).toBe(10);
  });

  it('fills unplayed/missed chords as miss in computeReport so playing only 1 chord cannot score 100', () => {
    const song = buildMockSong(); // 8 chords across Verse (4) + Chorus (4)
    const engine = new ScoringEngine(song);

    // Only play the very first chord perfectly, miss the remaining 7 chords
    engine.recordDetection(
      {
        songTimeSec: 0.01,
        detectedSymbol: 'C',
        expectedSymbol: 'C',
        confidence: 0.95,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 10,
      },
      song.chords[0]
    );

    // Live judgement map should still only contain the 1 recorded event
    expect(engine.getJudgements().length).toBe(1);

    const report = engine.computeReport(song);
    // 1/8 = 12.5% -> rounds to 13% chordScore, overall must be far below 100
    expect(report.chordScore).toBe(13);
    expect(report.overallScore).toBeLessThan(25);
    // Both Verse (1/4 = 25%) and Chorus (0/4 = 0%) must be flagged as weak spots
    expect(report.sectionScores.length).toBe(2);
    expect(report.weakSpots.length).toBe(2);
    expect(report.weakSpots[0].sectionId).toBe('chorus');
    expect(report.weakSpots[0].accuracy).toBe(0);
  });

  it('recomputes timingOffsetMs and chord match against target chordEvent at chord boundaries', () => {
    const song = buildMockSong();
    const engine = new ScoringEngine(song);
    const nextChord = song.chords[1]; // G at timeSec = 2.0

    // Detection event was tagged with previous chord's expectedSymbol ('C'),
    // isMatch: true, timingOffsetMs: 10, but actually detected 'C' at t=2.02s when G is expected.
    const j = engine.recordDetection(
      {
        songTimeSec: 2.02,
        detectedSymbol: 'C',
        expectedSymbol: 'C',
        confidence: 0.9,
        chroma: new Array(12).fill(0),
        isMatch: true,
        timingOffsetMs: 10,
      },
      nextChord
    );

    expect(j.grade).toBe('wrong_chord');
    expect(j.timingOffsetMs).toBe(20); // (2.02 - 2.0) * 1000
  });
});
