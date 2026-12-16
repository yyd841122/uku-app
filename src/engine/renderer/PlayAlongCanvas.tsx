import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type {
  ChordEvent,
  DisplayStyle,
  EventJudgement,
  LoopRange,
  TabEvent,
  UkuSong,
} from '../../contracts';
import {
  pickChordEventAtTime,
  pickTabNoteAtTimeAndRow,
} from '../score/score-editor';
import {
  PLAYHEAD_RATIO,
  renderHighwayFrame,
  timeToX,
  xToSongTimeSec,
} from './highway-renderer';
import {
  computeTabScoreGeometry,
  createTabEngraving,
  deriveJianpuEntries,
  fitTabScoreViewport,
  type JianpuEntry,
  type TabEngraving,
  type TabZoomLevel,
} from './tab-engraving';
import {
  computeTabPixelsPerSec,
  renderTabFrame,
  resolveSongTabEvents,
} from './tab-renderer';
import type { TabThemeId } from './tab-theme';

export interface PlayAlongCanvasProps {
  readonly song: UkuSong | null;
  readonly getCurrentTimeSec: () => number;
  readonly isPlaying: boolean;
  readonly loopRange: LoopRange | null;
  readonly judgements: Readonly<Record<string, EventJudgement>>;
  readonly displayStyle?: DisplayStyle;
  readonly waitingTabEventId?: string | null;
  readonly tabZoom?: TabZoomLevel;
  readonly tabTheme?: TabThemeId;
  readonly showTabChords?: boolean;
  readonly showNumberedNotation?: boolean;
  readonly onSeek?: (timeSec: number) => void;
  readonly editMode?: boolean;
  readonly selectedEventId?: string | null;
  readonly onSelectTabNote?: (hit: {
    readonly event: TabEvent;
    readonly noteIndex: number;
  }) => void;
  readonly onSelectChordEvent?: (event: ChordEvent) => void;
  readonly className?: string;
}

/**
 * 60fps HTML5 Canvas 2D Play-Along Highway & Sheet-Music TAB component.
 * Reads time directly from `getCurrentTimeSec()` inside `requestAnimationFrame`
 * so zero React re-renders occur during playback, and memoizes TabEngraving &
 * JianpuEntry[] per `(song, width, tabZoom)` for zero per-frame allocations.
 */
export function PlayAlongCanvas({
  song,
  getCurrentTimeSec,
  isPlaying,
  loopRange,
  judgements,
  displayStyle = 'chord-cards',
  waitingTabEventId = null,
  tabZoom = 1,
  tabTheme = 'paper',
  showTabChords = true,
  showNumberedNotation = false,
  onSeek,
  editMode = false,
  selectedEventId = null,
  onSelectTabNote,
  onSelectChordEvent,
  className,
}: PlayAlongCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 800, height: 240 });
  const draggingRef = useRef(false);

  // Memoize resolved tab events, engraving, and Jianpu per (song, width, tabZoom)
  const resolvedTabEvents = useMemo(
    () => (song ? resolveSongTabEvents(song) : []),
    [song]
  );

  const tabEngraving = useMemo<TabEngraving | null>(() => {
    if (!song) return null;
    return createTabEngraving(song, resolvedTabEvents, {
      pixelsPerSec: computeTabPixelsPerSec(size.width, tabZoom),
      zoom: tabZoom,
    });
  }, [song, resolvedTabEvents, size.width, tabZoom]);

  const jianpuEntries = useMemo<readonly JianpuEntry[]>(() => {
    if (!song || !showNumberedNotation) return [];
    return deriveJianpuEntries(song, resolvedTabEvents);
  }, [song, resolvedTabEvents, showNumberedNotation]);

  const tabGeometry = useMemo(
    () =>
      computeTabScoreGeometry(tabZoom, {
        showChordDiagrams: showTabChords,
        showNumberedNotation,
        showLyrics: true,
      }),
    [tabZoom, showTabChords, showNumberedNotation]
  );

  // Keep latest props in refs so the rAF loop never tears down unnecessarily
  const propsRef = useRef({
    song,
    getCurrentTimeSec,
    loopRange,
    judgements,
    displayStyle,
    waitingTabEventId,
    tabZoom,
    tabTheme,
    showTabChords,
    showNumberedNotation,
    tabEngraving,
    jianpuEntries,
    tabGeometry,
    resolvedTabEvents,
    editMode,
    selectedEventId,
    size,
  });
  propsRef.current = {
    song,
    getCurrentTimeSec,
    loopRange,
    judgements,
    displayStyle,
    waitingTabEventId,
    tabZoom,
    tabTheme,
    showTabChords,
    showNumberedNotation,
    tabEngraving,
    jianpuEntries,
    tabGeometry,
    resolvedTabEvents,
    editMode,
    selectedEventId,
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
      tabZoom: zoom,
      tabTheme: theme,
      showTabChords: showChords,
      showNumberedNotation: showJianpu,
      tabEngraving: engraving,
      jianpuEntries: jianpu,
      tabGeometry: geom,
      resolvedTabEvents: tabEvs,
      editMode: isEditMode,
      selectedEventId: selId,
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
        zoom,
        theme,
        showChordDiagrams: showChords,
        showNumberedNotation: showJianpu,
        engraving,
        jianpuEntries: jianpu,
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

    // H4: Overlay amber selection ring/box in editMode without touching tab-renderer.ts
    if (isEditMode && selId && s) {
      ctx.save();
      ctx.strokeStyle = '#f59e0b';
      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.lineWidth = 2.5;
      if (style === 'tab' && engraving) {
        const selectedTab = tabEvs.find((ev) => ev.id === selId);
        if (selectedTab) {
          const playheadX = sz.width * PLAYHEAD_RATIO;
          const fit = fitTabScoreViewport(geom.virtualHeight, sz.height);
          const currentVX = engraving.positionAt(currentTimeSec);
          const targetVX = engraving.positionAt(selectedTab.timeSec);
          const x = playheadX + (targetVX - currentVX) * fit.scale;
          const topY = fit.offsetY + geom.rows[0] * fit.scale - 14;
          const botY = fit.offsetY + geom.rows[3] * fit.scale + 14;
          if (x >= -24 && x <= sz.width + 24) {
            ctx.beginPath();
            ctx.rect(x - 16, topY, 32, Math.max(28, botY - topY));
            ctx.fill();
            ctx.stroke();
          }
        }
      } else {
        const selectedChord = s.chords.find((c) => c.id === selId);
        if (selectedChord) {
          const x = timeToX(selectedChord.timeSec, currentTimeSec, sz.width);
          if (x >= -48 && x <= sz.width + 48) {
            ctx.beginPath();
            ctx.rect(x - 36, 18, 72, Math.max(40, sz.height - 36));
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      ctx.restore();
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
    tabZoom,
    tabTheme,
    showTabChords,
    showNumberedNotation,
    tabEngraving,
    jianpuEntries,
    editMode,
    selectedEventId,
    size,
    getCurrentTimeSec,
  ]);

  const seekAtClientX = (clientX: number) => {
    if (!onSeek || !song || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const localX = clientX - rect.left;
    const rectWidth = rect.width || size.width;
    const rectHeight = rect.height || size.height;

    let targetSec: number;
    if (displayStyle === 'tab' && tabEngraving) {
      const playheadX = rectWidth * PLAYHEAD_RATIO;
      const fit = fitTabScoreViewport(tabGeometry.virtualHeight, rectHeight);
      const currentVirtualX = tabEngraving.positionAt(getCurrentTimeSec());
      const targetVirtualX = currentVirtualX + (localX - playheadX) / fit.scale;
      targetSec = Math.max(
        0,
        Math.min(song.meta.durationSec, tabEngraving.timeAt(targetVirtualX))
      );
    } else {
      targetSec = xToSongTimeSec(
        localX,
        getCurrentTimeSec(),
        rectWidth,
        song.meta.durationSec
      );
    }

    onSeek(targetSec);
    if (!isPlaying) {
      drawFrame(targetSec);
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!song || !canvasRef.current) return;

    if (editMode) {
      const rect = canvasRef.current.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const rectWidth = rect.width || size.width;
      const rectHeight = rect.height || size.height;

      if (displayStyle === 'tab' && tabEngraving && onSelectTabNote) {
        const playheadX = rectWidth * PLAYHEAD_RATIO;
        const fit = fitTabScoreViewport(tabGeometry.virtualHeight, rectHeight);
        const currentVirtualX = tabEngraving.positionAt(getCurrentTimeSec());
        const targetVirtualX = currentVirtualX + (localX - playheadX) / fit.scale;
        const targetSec = Math.max(
          0,
          Math.min(song.meta.durationSec, tabEngraving.timeAt(targetVirtualX))
        );
        const virtualY = (localY - fit.offsetY) / fit.scale;
        let closestRow: 0 | 1 | 2 | 3 = 0;
        let minRowDist = Infinity;
        for (let r = 0; r < 4; r++) {
          const dist = Math.abs(tabGeometry.rows[r] - virtualY);
          if (dist < minRowDist) {
            minRowDist = dist;
            closestRow = r as 0 | 1 | 2 | 3;
          }
        }
        const hit = pickTabNoteAtTimeAndRow(resolvedTabEvents, targetSec, closestRow, 0.65);
        if (hit) {
          onSelectTabNote(hit);
        }
        return;
      }

      if (onSelectChordEvent) {
        const targetSec = xToSongTimeSec(
          localX,
          getCurrentTimeSec(),
          rectWidth,
          song.meta.durationSec
        );
        const chordHit = pickChordEventAtTime(song.chords, targetSec, 1.0);
        if (chordHit) {
          onSelectChordEvent(chordHit);
        }
      }
      return;
    }

    if (!onSeek) return;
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
      data-tab-theme={displayStyle === 'tab' ? tabTheme : undefined}
      data-tab-zoom={displayStyle === 'tab' ? String(tabZoom) : undefined}
      data-edit-mode={editMode ? 'true' : 'false'}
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
