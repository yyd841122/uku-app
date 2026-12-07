import type {
  EventJudgement,
  JudgementGrade,
  LoopRange,
  LyricBeatEvent,
  StrumDirection,
  UkuSong,
} from '../../contracts';
import { getChordVoicing, getChordVoicingById } from '../../data/chords-db';
import { getStrumPattern } from '../../data/strum-patterns';
import { getSongLyrics } from '../../data/tab-utils';
import { drawMiniChordDiagram } from './chord-diagram-draw';
import { renderBeatSyncedLyricLane } from './lyric-lane-draw';

export const PLAYHEAD_RATIO = 0.22;
export const WINDOW_PAST_SEC = 2.0;
export const WINDOW_FUTURE_SEC = 8.0;
export const TOTAL_WINDOW_SEC = WINDOW_PAST_SEC + WINDOW_FUTURE_SEC;

export interface HighwayRenderInput {
  readonly song: UkuSong | null;
  readonly currentTimeSec: number;
  readonly width: number;
  readonly height: number;
  readonly loopRange: LoopRange | null;
  readonly judgements: Readonly<Record<string, EventJudgement>>;
}

export interface GradePalette {
  readonly fill: string;
  readonly border: string;
  readonly badge: string;
}

export const GRADE_COLORS: Record<JudgementGrade, GradePalette> = {
  perfect: {
    fill: 'rgba(16, 185, 129, 0.26)',
    border: '#10b981',
    badge: '#34d399',
  },
  good: {
    fill: 'rgba(56, 189, 248, 0.24)',
    border: '#38bdf8',
    badge: '#7dd3fc',
  },
  early: {
    fill: 'rgba(245, 158, 11, 0.24)',
    border: '#f59e0b',
    badge: '#fbbf24',
  },
  late: {
    fill: 'rgba(245, 158, 11, 0.24)',
    border: '#f59e0b',
    badge: '#fbbf24',
  },
  wrong_chord: {
    fill: 'rgba(244, 63, 94, 0.26)',
    border: '#f43f5e',
    badge: '#fb7185',
  },
  wrong_note: {
    fill: 'rgba(244, 63, 94, 0.26)',
    border: '#f43f5e',
    badge: '#fb7185',
  },
  miss: {
    fill: 'rgba(244, 63, 94, 0.18)',
    border: '#e11d48',
    badge: '#fda4af',
  },
};

function strumArrowGlyph(direction: StrumDirection): string {
  if (direction === 'D') return '↓';
  if (direction === 'U') return '↑';
  if (direction === 'X') return '×';
  return '';
}

export function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function timeToX(
  timeSec: number,
  currentTimeSec: number,
  width: number
): number {
  const playheadX = width * PLAYHEAD_RATIO;
  const pxPerSec = width / TOTAL_WINDOW_SEC;
  return playheadX + (timeSec - currentTimeSec) * pxPerSec;
}

export function xToSongTimeSec(
  x: number,
  currentTimeSec: number,
  width: number,
  durationSec: number
): number {
  const playheadX = width * PLAYHEAD_RATIO;
  const pxPerSec = width / TOTAL_WINDOW_SEC;
  const raw = currentTimeSec + (x - playheadX) / pxPerSec;
  return Math.max(0, Math.min(durationSec, raw));
}

/**
 * Pure 60fps Canvas 2D frame renderer for the UkuPlay play-along highway.
 * Performs viewport culling on [currentTimeSec - 2s, currentTimeSec + 8s].
 */
export function renderHighwayFrame(
  ctx: CanvasRenderingContext2D,
  input: HighwayRenderInput
): void {
  const { song, currentTimeSec, width, height, loopRange, judgements } = input;
  if (width <= 0 || height <= 0) return;

  ctx.save();

  // 1. Background
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, '#0b1120');
  bgGrad.addColorStop(1, '#0f172a');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  if (!song) {
    ctx.fillStyle = '#64748b';
    ctx.font = '14px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('请选择或导入一首尤克里里曲谱开始跟弹', width / 2, height / 2);
    ctx.restore();
    return;
  }

  const playheadX = width * PLAYHEAD_RATIO;
  const pxPerSec = width / TOTAL_WINDOW_SEC;
  const windowStart = currentTimeSec - WINDOW_PAST_SEC;
  const windowEnd = currentTimeSec + WINDOW_FUTURE_SEC;

  // Layout bands
  const sectionBandY = 8;
  const sectionBandH = 24;
  const chordLaneY = sectionBandY + sectionBandH + 8;
  const lyricBandH = 38;
  const strumLaneH = 26;
  const chordLaneH = Math.max(76, height - chordLaneY - strumLaneH - lyricBandH - 16);
  const strumLaneY = chordLaneY + chordLaneH + 4;
  const lyricLaneY = strumLaneY + strumLaneH + 4;

  // 2. A-B Loop Range Highlight Band
  if (loopRange && loopRange.enabled && loopRange.endSec > loopRange.startSec) {
    const lx1 = Math.max(0, timeToX(loopRange.startSec, currentTimeSec, width));
    const lx2 = Math.min(width, timeToX(loopRange.endSec, currentTimeSec, width));
    if (lx2 > lx1) {
      ctx.fillStyle = 'rgba(99, 102, 241, 0.14)';
      ctx.fillRect(lx1, chordLaneY - 4, lx2 - lx1, chordLaneH + strumLaneH + 8);
      ctx.strokeStyle = 'rgba(129, 140, 248, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(lx1, chordLaneY - 4);
      ctx.lineTo(lx1, lyricLaneY);
      ctx.moveTo(lx2, chordLaneY - 4);
      ctx.lineTo(lx2, lyricLaneY);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // 3. Beat grid & bar lines (culled)
  for (const bp of song.beatGrid) {
    if (bp.timeSec < windowStart - 0.5 || bp.timeSec > windowEnd + 0.5) continue;
    const bx = timeToX(bp.timeSec, currentTimeSec, width);
    const isBar = bp.isDownbeat ?? bp.beat === 1;

    ctx.strokeStyle = isBar
      ? 'rgba(148, 163, 184, 0.34)'
      : 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = isBar ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(bx, chordLaneY);
    ctx.lineTo(bx, lyricLaneY - 2);
    ctx.stroke();

    if (isBar) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.font = '10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`#${bp.bar}`, bx + 3, chordLaneY + 2);
    }
  }

  // 4. Section headers (culled)
  for (const sec of song.sections) {
    if (sec.endTimeSec < windowStart || sec.startTimeSec > windowEnd) continue;
    const sx = Math.max(8, timeToX(sec.startTimeSec, currentTimeSec, width));
    ctx.save();
    ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
    const textW = ctx.measureText(sec.name).width;
    drawRoundedRect(ctx, sx, sectionBandY, textW + 16, sectionBandH - 2, 6);
    ctx.fillStyle = 'rgba(30, 41, 59, 0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(sec.name, sx + 8, sectionBandY + (sectionBandH - 2) / 2);
    ctx.restore();
  }

  // 5. Chord blocks + mini chord diagrams + strum arrows + lyrics (culled)
  const secPerBeat = 60 / song.meta.bpm;

  for (const ev of song.chords) {
    const evEnd = ev.timeSec + ev.durationSec;
    if (evEnd < windowStart || ev.timeSec > windowEnd) continue;

    const x = timeToX(ev.timeSec, currentTimeSec, width);
    const w = Math.max(36, ev.durationSec * pxPerSec - 6);
    const isActive = currentTimeSec >= ev.timeSec && currentTimeSec < evEnd;
    const judgement = judgements[ev.id];

    let fill = isActive ? 'rgba(99, 102, 241, 0.28)' : 'rgba(30, 41, 59, 0.82)';
    let border = isActive ? '#818cf8' : '#334155';
    let accentText = isActive ? '#e0e7ff' : '#f8fafc';

    if (judgement) {
      const palette = GRADE_COLORS[judgement.grade];
      fill = palette.fill;
      border = palette.border;
      accentText = palette.badge;
    }

    // Chord card
    drawRoundedRect(ctx, x + 2, chordLaneY + 14, w, chordLaneH - 16, 10);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = isActive ? 2.2 : 1.2;
    ctx.stroke();

    // Chord symbol
    ctx.fillStyle = accentText;
    ctx.font = '700 20px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(ev.symbol, x + 12, chordLaneY + 22);

    // Judgement badge (if scored)
    if (judgement) {
      ctx.fillStyle = accentText;
      ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(judgement.grade.toUpperCase(), x + 12, chordLaneY + 46);
    }

    // Mini ukulele chord diagram (when block is wide enough)
    const voicing = getChordVoicingById(ev.voicingId) ?? getChordVoicing(ev.symbol);
    if (voicing && w >= 84) {
      const diagW = Math.min(46, w * 0.36);
      const diagH = Math.min(54, chordLaneH - 26);
      drawMiniChordDiagram(
        ctx,
        voicing,
        x + w - diagW - 6,
        chordLaneY + 18,
        diagW,
        diagH
      );
    }

    // Strum direction arrows
    const pattern = getStrumPattern(ev.strumPatternId);
    if (pattern) {
      ctx.font = '700 14px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const step of pattern.steps) {
        if (step.direction === '-' || step.beatOffset >= ev.durationBeats) continue;
        const stepTime = ev.timeSec + step.beatOffset * secPerBeat;
        const sx = timeToX(stepTime, currentTimeSec, width);
        const passed = stepTime <= currentTimeSec;
        ctx.fillStyle =
          step.direction === 'X'
            ? '#f59e0b'
            : passed
              ? '#38bdf8'
              : step.accent
                ? '#e2e8f0'
                : '#94a3b8';
        ctx.fillText(
          strumArrowGlyph(step.direction),
          sx + 6,
          strumLaneY + strumLaneH / 2
        );
      }
    }
  }

  // 5b. Beat-synced lyric lane (with resilient fallback for V1 songs lacking derived lyrics)
  let lyrics = getSongLyrics(song);
  if (lyrics.length === 0) {
    const fallbackLyrics: LyricBeatEvent[] = [];
    for (const ev of song.chords) {
      if (!ev.lyric) continue;
      fallbackLyrics.push({
        id: `fallback-lyric-${ev.id}`,
        sectionId: ev.sectionId,
        bar: ev.bar,
        beat: ev.beat,
        timeSec: ev.timeSec,
        durationBeats: ev.durationBeats,
        durationSec: ev.durationSec,
        text: ev.lyric,
        chordEventId: ev.id,
      });
    }
    lyrics = fallbackLyrics;
  }

  renderBeatSyncedLyricLane(ctx, {
    lyrics,
    currentTimeSec,
    width,
    laneY: lyricLaneY,
    laneH: lyricBandH,
    windowStart,
    windowEnd,
  });

  // 6. Fixed Playhead Cursor (x = 22%) with soft glow
  const glow = ctx.createLinearGradient(playheadX - 18, 0, playheadX + 18, 0);
  glow.addColorStop(0, 'rgba(56, 189, 248, 0)');
  glow.addColorStop(0.5, 'rgba(56, 189, 248, 0.22)');
  glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(playheadX - 18, 0, 36, height);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(playheadX, 0);
  ctx.lineTo(playheadX, height);
  ctx.stroke();

  // Playhead top diamond
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.moveTo(playheadX, 2);
  ctx.lineTo(playheadX + 6, 9);
  ctx.lineTo(playheadX, 16);
  ctx.lineTo(playheadX - 6, 9);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}
