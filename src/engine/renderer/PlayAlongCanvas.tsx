import type { EventJudgement, LoopRange, UkuSong } from '../../contracts';

export interface PlayAlongCanvasProps {
  readonly song: UkuSong | null;
  readonly getCurrentTimeSec: () => number;
  readonly isPlaying: boolean;
  readonly loopRange: LoopRange | null;
  readonly judgements: Readonly<Record<string, EventJudgement>>;
  readonly onSeek?: (timeSec: number) => void;
  readonly className?: string;
}

/**
 * Step 0 stub — Track A will replace this with the 60fps Canvas 2D highway renderer.
 */
export function PlayAlongCanvas({
  song,
  getCurrentTimeSec,
  isPlaying,
  loopRange,
  judgements,
  onSeek,
  className,
}: PlayAlongCanvasProps) {
  const currentSec = getCurrentTimeSec();
  const judgementCount = Object.keys(judgements).length;

  return (
    <div
      data-testid="play-along-canvas-stub"
      data-playing={isPlaying ? 'true' : 'false'}
      data-loop={loopRange?.enabled ? 'true' : 'false'}
      className={
        className ??
        'flex h-64 w-full items-center justify-center rounded-xl border border-slate-800 bg-slate-900/70 text-sm text-slate-400'
      }
      onClick={() => onSeek?.(currentSec)}
    >
      {song
        ? `PlayAlongCanvas Stub — ${song.meta.title} (${currentSec.toFixed(1)}s, judgements: ${judgementCount})`
        : 'PlayAlongCanvas Stub — No song loaded'}
    </div>
  );
}
