import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { DisplayStyle, EventJudgement, LoopRange, UkuSong } from '../../contracts';
import { renderHighwayFrame, xToSongTimeSec } from './highway-renderer';
import { renderTabFrame } from './tab-renderer';

export interface PlayAlongCanvasProps {
  readonly song: UkuSong | null;
  readonly getCurrentTimeSec: () => number;
  readonly isPlaying: boolean;
  readonly loopRange: LoopRange | null;
  readonly judgements: Readonly<Record<string, EventJudgement>>;
  readonly displayStyle?: DisplayStyle;
  readonly waitingTabEventId?: string | null;
  readonly onSeek?: (timeSec: number) => void;
  readonly className?: string;
}

/**
 * 60fps HTML5 Canvas 2D Play-Along Highway component.
 * Reads time directly from `getCurrentTimeSec()` inside `requestAnimationFrame`
 * so zero React re-renders occur during playback.
 */
export function PlayAlongCanvas({
  song,
  getCurrentTimeSec,
  isPlaying,
  loopRange,
  judgements,
  displayStyle = 'chord-cards',
  waitingTabEventId = null,
  onSeek,
  className,
}: PlayAlongCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 800, height: 240 });
  const draggingRef = useRef(false);

  // Keep latest props in refs so the rAF loop never tears down unnecessarily
  const propsRef = useRef({
    song,
    getCurrentTimeSec,
    loopRange,
    judgements,
    displayStyle,
    waitingTabEventId,
    size,
  });
  propsRef.current = {
    song,
    getCurrentTimeSec,
    loopRange,
    judgements,
    displayStyle,
    waitingTabEventId,
    size,
  };

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width || 800));
      const h = Math.max(180, Math.round(rect.height || 240));
      setSize((prev) =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h }
      );
    };

    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  // Draw helper with devicePixelRatio scaling
  const drawFrame = (overrideTimeSec?: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const {
      song: s,
      getCurrentTimeSec: getTime,
      loopRange: lr,
      judgements: j,
      displayStyle: style,
      waitingTabEventId: waitingId,
      size: sz,
    } = propsRef.current;

    const dpr =
      typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(sz.width * dpr);
    const targetH = Math.round(sz.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const currentTimeSec = overrideTimeSec ?? getTime();
    if (style === 'tab') {
      renderTabFrame(ctx, {
        song: s,
        currentTimeSec,
        width: sz.width,
        height: sz.height,
        loopRange: lr,
        judgements: j,
        waitingTabEventId: waitingId,
      });
    } else {
      renderHighwayFrame(ctx, {
        song: s,
        currentTimeSec,
        width: sz.width,
        height: sz.height,
        loopRange: lr,
        judgements: j,
      });
    }
  };

  // 60fps rAF loop strictly while playing
  useEffect(() => {
    if (!isPlaying) return;

    let rafId = 0;
    const loop = () => {
      drawFrame();
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  // Immediate single-frame redraw when paused or any visual/clock prop changes
  useEffect(() => {
    if (!isPlaying) {
      drawFrame();
    }
  }, [
    isPlaying,
    song,
    loopRange,
    judgements,
    displayStyle,
    waitingTabEventId,
    size,
    getCurrentTimeSec,
  ]);

  const seekAtClientX = (clientX: number) => {
    if (!onSeek || !song || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const localX = clientX - rect.left;
    const targetSec = xToSongTimeSec(
      localX,
      getCurrentTimeSec(),
      rect.width || size.width,
      song.meta.durationSec
    );
    onSeek(targetSec);
    if (!isPlaying) {
      drawFrame(targetSec);
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!onSeek || !song) return;
    draggingRef.current = true;
    seekAtClientX(e.clientX);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current) return;
    seekAtClientX(e.clientX);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  return (
    <div
      ref={containerRef}
      data-testid="play-along-canvas-container"
      data-display-style={displayStyle}
      className={
        className ??
        'relative h-64 w-full overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 shadow-inner'
      }
    >
      <canvas
        ref={canvasRef}
        data-testid="play-along-canvas"
        style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
        className={onSeek ? 'cursor-pointer' : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
      />
    </div>
  );
}
