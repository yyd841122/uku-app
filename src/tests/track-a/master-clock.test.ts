import { describe, expect, it } from 'vitest';
import { STARTER_SONGS } from '../../data/starter-songs';
import { LookaheadScheduler } from '../../engine/audio/lookahead-scheduler';
import { MasterClock } from '../../engine/audio/master-clock';

describe('Track A — MasterClock & LookaheadScheduler', () => {
  it('tracks playback accurately at 0.75x, 1.0x, and 1.25x without drift', () => {
    let ctxTime = 10.0;
    const clock = new MasterClock(
      { getCurrentTime: () => ctxTime, getOutputLatency: () => 0.02 },
      60
    );

    clock.play();
    expect(clock.getSongTimeSec()).toBeCloseTo(0, 5);

    // 2.0 real seconds at 1.0x -> 2.0 song seconds
    ctxTime += 2.0;
    expect(clock.getSongTimeSec()).toBeCloseTo(2.0, 5);

    // Switch to 0.75x and advance 4.0 real seconds -> +3.0 song seconds (= 5.0)
    clock.setPlaybackRate(0.75);
    ctxTime += 4.0;
    expect(clock.getSongTimeSec()).toBeCloseTo(5.0, 5);

    // Switch to 1.25x and advance 4.0 real seconds -> +5.0 song seconds (= 10.0)
    clock.setPlaybackRate(1.25);
    ctxTime += 4.0;
    expect(clock.getSongTimeSec()).toBeCloseTo(10.0, 5);
  });

  it('maintains continuity across pause/resume and supports seek', () => {
    let ctxTime = 0;
    const clock = new MasterClock({ getCurrentTime: () => ctxTime }, 30);

    clock.play();
    ctxTime = 3.5;
    clock.pause();
    expect(clock.getSongTimeSec()).toBeCloseTo(3.5, 5);

    // Time passes while paused
    ctxTime = 12.0;
    expect(clock.getSongTimeSec()).toBeCloseTo(3.5, 5);

    // Resume and advance 1.5s -> 5.0s
    clock.play();
    ctxTime = 13.5;
    expect(clock.getSongTimeSec()).toBeCloseTo(5.0, 5);

    // Seek while playing (ctxTime is 13.5 -> advancing +1.0s to 14.5 should yield 19.0s)
    clock.seek(18.0);
    expect(clock.getSongTimeSec()).toBeCloseTo(18.0, 5);
    ctxTime = 14.5;
    expect(clock.getSongTimeSec()).toBeCloseTo(19.0, 5);
  });

  it('wraps cleanly across A-B loop boundaries and schedules wrapped events', () => {
    const song = STARTER_SONGS[0]!;
    let ctxTime = 0;
    const clock = new MasterClock(
      { getCurrentTime: () => ctxTime },
      song.meta.durationSec
    );

    const loopStart = song.sections[1]!.startTimeSec;
    const loopEnd = song.sections[1]!.endTimeSec;
    const loopLen = loopEnd - loopStart;

    clock.setLoopRange({
      enabled: true,
      startSec: loopStart,
      endSec: loopEnd,
      sectionId: song.sections[1]!.id,
    });
    clock.play();

    // Advance 1.5x loop length -> should land at loopStart + 0.5 * loopLen
    ctxTime = loopLen * 1.5;
    expect(clock.getSongTimeSec()).toBeCloseTo(loopStart + loopLen * 0.5, 4);

    // Test LookaheadScheduler scheduling across loop boundary
    ctxTime = loopLen - 0.04; // 40ms before loopEnd (inside 100ms lookahead)
    const scheduledChords: number[] = [];
    const scheduler = new LookaheadScheduler(
      clock,
      {
        onScheduleRefNote: () => {},
        onScheduleAccompanimentChord: (chord) => {
          scheduledChords.push(chord.timeSec);
        },
        onScheduleBassNote: () => {},
        onScheduleMetronome: () => {},
      },
      { lookaheadSec: 0.1 }
    );
    scheduler.setSong(song);
    scheduler.resetCursor(loopEnd - 0.04);
    scheduler.tick();

    // Should have wrapped and scheduled the first chord at loopStart
    expect(scheduledChords.some((t) => Math.abs(t - loopStart) < 0.01)).toBe(true);
  });

  it('schedules loopStart chord exactly once across 6 consecutive 25ms ticks crossing loopEnd', () => {
    const song = STARTER_SONGS[0]!;
    const loopStart = song.sections[1]!.startTimeSec;
    const loopEnd = song.sections[1]!.endTimeSec;
    const loopLen = loopEnd - loopStart;

    let ctxTime = loopLen - 0.08; // 80ms before loopEnd (inside 100ms lookahead)
    const clock = new MasterClock(
      { getCurrentTime: () => ctxTime },
      song.meta.durationSec
    );
    clock.setLoopRange({
      enabled: true,
      startSec: loopStart,
      endSec: loopEnd,
      sectionId: song.sections[1]!.id,
    });
    // Start playing from 80ms before loopEnd
    clock.seek(loopEnd - 0.08);
    clock.play();

    const scheduledChords: number[] = [];
    const scheduler = new LookaheadScheduler(
      clock,
      {
        onScheduleRefNote: () => {},
        onScheduleAccompanimentChord: (chord) => {
          scheduledChords.push(chord.timeSec);
        },
        onScheduleBassNote: () => {},
        onScheduleMetronome: () => {},
      },
      { lookaheadSec: 0.1 }
    );
    scheduler.setSong(song);
    scheduler.resetCursor(loopEnd - 0.08);

    // Drive 6 consecutive 25ms ticks crossing loopEnd -> loopStart + 0.045s
    for (let i = 0; i < 6; i++) {
      scheduler.tick();
      ctxTime += 0.025;
    }

    const loopStartHits = scheduledChords.filter(
      (t) => Math.abs(t - loopStart) < 0.005
    );
    expect(loopStartHits).toHaveLength(1);
  });
});
