import type { BeatPoint, ChordEvent, RefNoteEvent, UkuSong } from '../../contracts';
import type { MasterClock } from './master-clock';

export interface SchedulerCallbacks {
  readonly onScheduleRefNote: (note: RefNoteEvent, whenCtxSec: number, durationSec: number) => void;
  readonly onScheduleAccompanimentChord: (
    chord: ChordEvent,
    whenCtxSec: number,
    durationSec: number
  ) => void;
  readonly onScheduleBassNote: (note: RefNoteEvent, whenCtxSec: number, durationSec: number) => void;
  readonly onScheduleMetronome: (beat: BeatPoint, whenCtxSec: number) => void;
  readonly onEnded?: () => void;
}

export interface LookaheadSchedulerOptions {
  /** Scheduler JS timer interval in ms (default 25ms). */
  readonly tickIntervalMs?: number;
  /** Audio lookahead window in real seconds (default 0.1s = 100ms). */
  readonly lookaheadSec?: number;
}

/**
 * Chris Wilson dual-clock Lookahead Scheduler (25ms JS tick / 100ms audio lookahead).
 * Handles tempo scaling and seamless A-B loop wraparound without audible gaps.
 */
export class LookaheadScheduler {
  private readonly clock: MasterClock;
  private readonly callbacks: SchedulerCallbacks;
  private readonly tickIntervalMs: number;
  private readonly lookaheadSec: number;

  private song: UkuSong | null = null;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private cursorSongSec = 0;
  /** Tracks pre-scheduled progress past `loop.startSec` while `nowSongSec` is still approaching `loop.endSec`. */
  private wrappedCursorSongSec: number | null = null;

  constructor(
    clock: MasterClock,
    callbacks: SchedulerCallbacks,
    options?: LookaheadSchedulerOptions
  ) {
    this.clock = clock;
    this.callbacks = callbacks;
    this.tickIntervalMs = options?.tickIntervalMs ?? 25;
    this.lookaheadSec = options?.lookaheadSec ?? 0.1;
  }

  setSong(song: UkuSong | null): void {
    this.song = song;
    this.resetCursor(this.clock.getSongTimeSec());
  }

  resetCursor(songTimeSec: number): void {
    // Slightly behind so events exactly at songTimeSec are included on start/seek
    this.cursorSongSec = Math.max(-0.001, songTimeSec - 0.0005);
    this.wrappedCursorSongSec = null;
  }

  start(): void {
    this.stop();
    this.resetCursor(this.clock.getSongTimeSec());
    this.tick();
    this.timerId = setInterval(() => this.tick(), this.tickIntervalMs);
  }

  stop(): void {
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  /**
   * Exposed publicly so unit tests can drive ticks deterministically.
   */
  tick(): void {
    if (!this.song || !this.clock.getIsPlaying()) return;

    if (this.clock.hasReachedEnd()) {
      this.stop();
      this.clock.pause();
      this.callbacks.onEnded?.();
      return;
    }

    const nowSongSec = this.clock.getSongTimeSec();
    const rate = this.clock.getPlaybackRate();
    const lookaheadSongSec = this.lookaheadSec * rate;
    const horizonSongSec = nowSongSec + lookaheadSongSec;
    const loop = this.clock.getLoopRange();

    if (loop && loop.enabled && loop.endSec > loop.startSec) {
      const loopStart = loop.startSec;
      const loopEnd = loop.endSec;

      if (horizonSongSec >= loopEnd) {
        // Still approaching loopEnd: schedule any remaining tail [cursor, loopEnd]
        if (this.wrappedCursorSongSec === null && this.cursorSongSec < nowSongSec - 0.5) {
          this.cursorSongSec = nowSongSec - 0.0005;
        }
        if (this.cursorSongSec < loopEnd) {
          this.scheduleWindow(this.cursorSongSec, loopEnd, nowSongSec, 0);
          this.cursorSongSec = loopEnd;
        }

        // Incrementally schedule wrapped head [wrappedStart, wrappedEnd] without re-scheduling prior ticks
        const overflow = horizonSongSec - loopEnd;
        const wrappedEnd = Math.min(loopEnd, loopStart + overflow);
        const wrappedStart =
          this.wrappedCursorSongSec !== null
            ? this.wrappedCursorSongSec
            : loopStart - 0.0005;

        if (wrappedEnd > wrappedStart) {
          const timeToLoopEnd = Math.max(0, loopEnd - nowSongSec);
          this.scheduleWindow(wrappedStart, wrappedEnd, loopStart, timeToLoopEnd);
          this.wrappedCursorSongSec = wrappedEnd;
        }
        return;
      }

      // Now past wraparound into the new loop cycle: promote wrappedCursor to main cursor
      if (this.wrappedCursorSongSec !== null) {
        this.cursorSongSec = this.wrappedCursorSongSec;
        this.wrappedCursorSongSec = null;
      }
    } else {
      this.wrappedCursorSongSec = null;
    }

    // If cursor fell behind (e.g. after tab sleep), snap forward to now
    if (this.cursorSongSec < nowSongSec - 0.5) {
      this.cursorSongSec = nowSongSec - 0.0005;
    }

    if (horizonSongSec > this.cursorSongSec) {
      this.scheduleWindow(this.cursorSongSec, horizonSongSec, nowSongSec, 0);
      this.cursorSongSec = horizonSongSec;
    }
  }

  private scheduleWindow(
    fromSongSec: number,
    toSongSec: number,
    refSongSec: number,
    extraSongOffsetSec: number
  ): void {
    const song = this.song;
    if (!song || toSongSec <= fromSongSec) return;

    const rate = this.clock.getPlaybackRate();

    // Bus 1: Ukulele reference notes
    for (const note of song.tracks.ukuleleRefNotes) {
      if (note.timeSec > fromSongSec && note.timeSec <= toSongSec) {
        const songDelta = extraSongOffsetSec + (note.timeSec - refSongSec);
        const whenCtx = this.clock.songDeltaToCtxTime(songDelta);
        this.callbacks.onScheduleRefNote(note, whenCtx, note.durationSec / rate);
      }
    }

    // Bus 2: Accompaniment chord events + bass notes
    for (const chord of song.chords) {
      if (chord.timeSec > fromSongSec && chord.timeSec <= toSongSec) {
        const songDelta = extraSongOffsetSec + (chord.timeSec - refSongSec);
        const whenCtx = this.clock.songDeltaToCtxTime(songDelta);
        this.callbacks.onScheduleAccompanimentChord(
          chord,
          whenCtx,
          chord.durationSec / rate
        );
      }
    }

    if (song.tracks.bassNotes) {
      for (const bass of song.tracks.bassNotes) {
        if (bass.timeSec > fromSongSec && bass.timeSec <= toSongSec) {
          const songDelta = extraSongOffsetSec + (bass.timeSec - refSongSec);
          const whenCtx = this.clock.songDeltaToCtxTime(songDelta);
          this.callbacks.onScheduleBassNote(bass, whenCtx, bass.durationSec / rate);
        }
      }
    }

    // Bus 3: Metronome clicks
    for (const beat of song.beatGrid) {
      if (beat.timeSec > fromSongSec && beat.timeSec <= toSongSec) {
        const songDelta = extraSongOffsetSec + (beat.timeSec - refSongSec);
        const whenCtx = this.clock.songDeltaToCtxTime(songDelta);
        this.callbacks.onScheduleMetronome(beat, whenCtx);
      }
    }
  }
}
