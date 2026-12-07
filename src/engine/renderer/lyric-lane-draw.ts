import type { LyricBeatEvent } from '../../contracts';
import { timeToX } from './highway-renderer';

export interface LyricLanePalette {
  readonly divider?: string;
  readonly tickActive?: string;
  readonly tickPast?: string;
  readonly tickUpcoming?: string;
  readonly activePillBg?: string;
  readonly activePillBorder?: string;
  readonly activeProgressBar?: string;
  readonly textActive?: string;
  readonly textPast?: string;
  readonly textUpcoming?: string;
}

export interface LyricLaneRenderOptions {
  readonly lyrics: readonly LyricBeatEvent[];
  readonly currentTimeSec: number;
  readonly width: number;
  readonly laneY: number;
  readonly laneH: number;
  readonly windowStart: number;
  readonly windowEnd: number;
  readonly leftClipX?: number;
  /** Optional custom time -> X coordinate mapper (e.g. guttered TAB engraving). */
  readonly timeToXFn?: (sec: number) => number;
  /** Optional palette overrides for warm paper / dark sheet-music themes. */
  readonly palette?: LyricLanePalette;
}

const DEFAULT_LYRIC_PALETTE: Required<LyricLanePalette> = {
  divider: 'rgba(148, 163, 184, 0.16)',
  tickActive: 'rgba(251, 191, 36, 0.85)',
  tickPast: 'rgba(100, 116, 139, 0.35)',
  tickUpcoming: 'rgba(148, 163, 184, 0.45)',
  activePillBg: 'rgba(245, 158, 11, 0.22)',
  activePillBorder: 'rgba(56, 189, 248, 0.75)',
  activeProgressBar: '#fbbf24',
  textActive: '#fef3c7',
  textPast: '#64748b',
  textUpcoming: '#e2e8f0',
};

function drawPillRect(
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

/**
 * Pure 60fps Canvas 2D helper that renders beat-synced lyric tokens anchored to
 * exact musical beat coordinates (`timeToX`).
 *
 * Visual states:
 * - Past: muted slate (`#64748b`)
 * - Active singing beat: amber/sky highlight pill + intra-beat progress underline
 * - Upcoming: crisp light slate (`#e2e8f0`)
 */
export function renderBeatSyncedLyricLane(
  ctx: CanvasRenderingContext2D,
  options: LyricLaneRenderOptions
): void {
  const {
    lyrics,
    currentTimeSec,
    width,
    laneY,
    laneH,
    windowStart,
    windowEnd,
    leftClipX = 0,
    timeToXFn,
    palette,
  } = options;

  if (lyrics.length === 0 || width <= 0 || laneH <= 0) return;

  const colors: Required<LyricLanePalette> = palette
    ? { ...DEFAULT_LYRIC_PALETTE, ...palette }
    : DEFAULT_LYRIC_PALETTE;
  const mapTimeToX = (sec: number) =>
    timeToXFn ? timeToXFn(sec) : timeToX(sec, currentTimeSec, width);

  ctx.save();

  // Subtle top divider separating lyric lane from staff/strum lane
  ctx.strokeStyle = colors.divider;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(leftClipX, laneY);
  ctx.lineTo(width, laneY);
  ctx.stroke();

  // Clip lyric lane horizontally if a sticky left gutter is present
  if (leftClipX > 0) {
    ctx.beginPath();
    ctx.rect(leftClipX, laneY, width - leftClipX, laneH);
    ctx.clip();
  }

  // Collect visible tokens first so we can compute safe non-overlapping widths
  const visible: {
    readonly ev: LyricBeatEvent;
    readonly x: number;
    readonly evEnd: number;
  }[] = [];

  for (const ev of lyrics) {
    if (!ev.text) continue;
    const evEnd = ev.timeSec + Math.max(0.05, ev.durationSec);
    if (evEnd < windowStart - 0.5 || ev.timeSec > windowEnd + 0.5) continue;
    const x = mapTimeToX(ev.timeSec);
    visible.push({ ev, x, evEnd });
  }

  const centerY = laneY + laneH * 0.56;
  const pillH = Math.min(26, Math.max(20, laneH - 10));
  const pillY = centerY - pillH / 2;
  const minGap = 6;
  let lastRightEdge = leftClipX - minGap;

  for (let i = 0; i < visible.length; i++) {
    const { ev, x, evEnd } = visible[i];
    const nextX = i + 1 < visible.length ? visible[i + 1].x : width + 120;

    const isActive = currentTimeSec >= ev.timeSec && currentTimeSec < evEnd;
    const isPast = currentTimeSec >= evEnd;

    // 1. Beat anchor tick connecting lyric token to beat grid above
    ctx.strokeStyle = isActive
      ? colors.tickActive
      : isPast
        ? colors.tickPast
        : colors.tickUpcoming;
    ctx.lineWidth = isActive ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(x, laneY);
    ctx.lineTo(x, laneY + 5);
    ctx.stroke();

    // 2. Enforce minimum horizontal spacing & available clip width on dense mobile beats
    const drawX = Math.max(x, lastRightEdge + minGap);
    if (drawX > width + 24) continue;

    ctx.font = isActive
      ? '600 13px ui-sans-serif, system-ui, sans-serif'
      : '500 12px ui-sans-serif, system-ui, sans-serif';

    const measuredW = ctx.measureText(ev.text).width;
    const padX = isActive ? 7 : 3;
    const maxSlotW = Math.max(26, nextX - drawX - minGap);
    const pillW = Math.min(measuredW + padX * 2, Math.max(measuredW + padX * 2, 24), maxSlotW);

    // 3. Active singing beat highlight pill + intra-beat progress underline
    if (isActive) {
      drawPillRect(ctx, drawX - 2, pillY, pillW, pillH, 6);
      ctx.fillStyle = colors.activePillBg;
      ctx.fill();
      ctx.strokeStyle = colors.activePillBorder;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const progress = Math.max(
        0,
        Math.min(1, (currentTimeSec - ev.timeSec) / Math.max(0.05, ev.durationSec))
      );
      const barW = Math.max(4, (pillW - 8) * progress);
      ctx.fillStyle = colors.activeProgressBar;
      ctx.fillRect(drawX + 2, pillY + pillH - 3, barW, 2);
    }

    // 4. Lyric text (clipped to slot width so dense beats stay readable)
    ctx.save();
    ctx.beginPath();
    ctx.rect(drawX - 2, laneY, pillW + 2, laneH);
    ctx.clip();

    ctx.fillStyle = isActive
      ? colors.textActive
      : isPast
        ? colors.textPast
        : colors.textUpcoming;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(ev.text, drawX + (isActive ? padX - 2 : 2), centerY);
    ctx.restore();

    lastRightEdge = drawX - 2 + pillW;
  }

  ctx.restore();
}
