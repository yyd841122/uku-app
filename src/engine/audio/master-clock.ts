import type { LoopRange } from '../../contracts';

export interface ClockTimeSource {
  getCurrentTime(): number;
  getOutputLatency?(): number;
}

export function createAudioContextTimeSource(ctx: AudioContext): ClockTimeSource {
  return {
    getCurrentTime: () => ctx.currentTime,
    getOutputLatency: () => {
      const base = typeof ctx.baseLatency === 'number' ? ctx.baseLatency : 0;
      const out =
        'outputLatency' in ctx && typeof ctx.outputLatency === 'number'
          ? ctx.outputLatency
          : 0;
      return base + out;
    },
  };
}

/**
 * Single Master Clock backed by AudioContext.currentTime (minus output latency).
 * Guarantees monotonic, drift-free playback across rate changes (0.5x..1.25x),
 * pause/resume, seek, and seamless A-B loop wraparound.
 */
export class MasterClock {
  private readonly source: ClockTimeSource;
  private durationSec: number;
  private isPlaying = false;
  private playbackRate = 1.0;
  private anchorCtxTime = 0;
  private anchorSongTimeSec = 0;
  private loopRange: LoopRange | null = null;

  constructor(source: ClockTimeSource, durationSec = 0) {
    this.source = source;
    this.durationSec = Math.max(0, durationSec);
  }

  private getEffectiveCtxTime(): number {
    const raw = this.source.getCurrentTime();
    const latency = this.source.getOutputLatency?.() ?? 0;
    return Math.max(0, raw - latency);
  }

  setDuration(durationSec: number): void {
    this.durationSec = Math.max(0, durationSec);
    if (this.anchorSongTimeSec > this.durationSec) {
      this.anchorSongTimeSec = this.durationSec;
    }
  }

  getDuration(): number {
    return this.durationSec;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  getPlaybackRate(): number {
    return this.playbackRate;
  }

  getLoopRange(): LoopRange | null {
    return this.loopRange;
  }

  getRawAudioTimeSec(): number {
    return this.source.getCurrentTime();
  }

  /**
   * Returns current song timeline position in seconds.
   */
  getSongTimeSec(): number {
    if (!this.isPlaying) {
      return this.anchorSongTimeSec;
    }

    const elapsedCtx = Math.max(0, this.getEffectiveCtxTime() - this.anchorCtxTime);
    let songTime = this.anchorSongTimeSec + elapsedCtx * this.playbackRate;

    if (
      this.loopRange &&
      this.loopRange.enabled &&
      this.loopRange.endSec > this.loopRange.startSec
    ) {
      const loopLen = this.loopRange.endSec - this.loopRange.startSec;
      if (songTime >= this.loopRange.endSec) {
        const overflow = (songTime - this.loopRange.startSec) % loopLen;
        songTime = this.loopRange.startSec + overflow;
      }
      return songTime;
    }

    if (this.durationSec > 0 && songTime >= this.durationSec) {
      return this.durationSec;
    }
    return Math.max(0, songTime);
  }

  /**
   * Convert a future song timestamp (deltaSec ahead of current song time)
   * into the exact AudioContext timestamp for sample-accurate scheduling.
   */
  songDeltaToCtxTime(songDeltaSec: number): number {
    const nowCtx = this.source.getCurrentTime();
    return nowCtx + Math.max(0, songDeltaSec) / this.playbackRate;
  }

  play(): void {
    if (this.isPlaying) return;
    if (this.durationSec > 0 && this.anchorSongTimeSec >= this.durationSec) {
      this.anchorSongTimeSec =
        this.loopRange?.enabled ? this.loopRange.startSec : 0;
    }
    this.anchorCtxTime = this.getEffectiveCtxTime();
    this.isPlaying = true;
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.anchorSongTimeSec = this.getSongTimeSec();
    this.isPlaying = false;
  }

  stop(): void {
    this.isPlaying = false;
    this.anchorSongTimeSec =
      this.loopRange?.enabled ? this.loopRange.startSec : 0;
    this.anchorCtxTime = this.getEffectiveCtxTime();
  }

  seek(timeSec: number): void {
    const clamped =
      this.durationSec > 0
        ? Math.min(this.durationSec, Math.max(0, timeSec))
        : Math.max(0, timeSec);
    this.anchorSongTimeSec = clamped;
    this.anchorCtxTime = this.getEffectiveCtxTime();
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.min(1.25, Math.max(0.5, rate));
    if (clamped === this.playbackRate) return;
    if (this.isPlaying) {
      this.anchorSongTimeSec = this.getSongTimeSec();
      this.anchorCtxTime = this.getEffectiveCtxTime();
    }
    this.playbackRate = clamped;
  }

  setLoopRange(range: LoopRange | null): void {
    if (this.isPlaying) {
      this.anchorSongTimeSec = this.getSongTimeSec();
      this.anchorCtxTime = this.getEffectiveCtxTime();
    }
    this.loopRange = range;
    if (
      range &&
      range.enabled &&
      range.endSec > range.startSec &&
      (this.anchorSongTimeSec < range.startSec ||
        this.anchorSongTimeSec >= range.endSec)
    ) {
      this.anchorSongTimeSec = range.startSec;
      this.anchorCtxTime = this.getEffectiveCtxTime();
    }
  }

  hasReachedEnd(): boolean {
    if (this.loopRange?.enabled) return false;
    if (this.durationSec <= 0) return false;
    return this.getSongTimeSec() >= this.durationSec;
  }
}
