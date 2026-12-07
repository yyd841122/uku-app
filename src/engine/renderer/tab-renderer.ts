import type {
  EventJudgement,
  LoopRange,
  LyricBeatEvent,
  TabEvent,
  TabNote,
  TabTechnique,
  UkuSong,
} from '../../contracts';
import { getChordVoicing, getChordVoicingById } from '../../data/chords-db';
import {
  getSongLyrics,
  getSongTabEvents,
  stringIndexToTabRow,
  tabNoteToMidi,
} from '../../data/tab-utils';
import {
  GRADE_COLORS,
  PLAYHEAD_RATIO,
  WINDOW_FUTURE_SEC,
  WINDOW_PAST_SEC,
  drawRoundedRect,
  timeToX,
} from './highway-renderer';
import { renderBeatSyncedLyricLane } from './lyric-lane-draw';

export const TAB_LEFT_GUTTER_WIDTH = 34;

/** Standard ukulele tablature string labels from top row (0) to bottom row (3). */
export const TAB_STRING_LABELS: readonly ['A', 'E', 'C', 'G'] = ['A', 'E', 'C', 'G'];

export interface TabRenderInput {
  readonly song: UkuSong | null;
  readonly currentTimeSec: number;
  readonly width: number;
  readonly height: number;
  readonly loopRange: LoopRange | null;
  readonly judgements: Readonly<Record<string, EventJudgement>>;
  readonly waitingTabEventId?: string | null;
}

function techniqueArrowGlyph(technique?: TabTechnique): string | null {
  if (technique === 'strum_down') return '↓';
  if (technique === 'strum_up') return '↑';
  if (technique === 'chuck') return '×';
  return null;
}

function buildFallbackTabEvents(song: UkuSong): TabEvent[] {
  const result: TabEvent[] = [];
  for (const ch of song.chords) {
    const voicing = getChordVoicingById(ch.voicingId) ?? getChordVoicing(ch.symbol);
    if (!voicing) continue;
    const notes: TabNote[] = [];
    for (let s = 0; s < 4; s++) {
      const stringIndex = s as 0 | 1 | 2 | 3;
      const fret = voicing.frets[s];
      notes.push({
        stringIndex,
        fret,
        midi: tabNoteToMidi(stringIndex, fret, song.meta.tuning),
      });
    }
    result.push({
      id: `fallback-tab-${ch.id}`,
      sectionId: ch.sectionId,
      bar: ch.bar,
      beat: ch.beat,
      timeSec: ch.timeSec,
      durationBeats: ch.durationBeats,
      durationSec: ch.durationSec,
      notes,
      technique: 'strum_down',
      chordSymbol: ch.symbol,
      scorable: true,
    });
  }
  return result;
}

/**
 * Pure 60fps Canvas 2D renderer for the 4-String Ukulele Tablature view (A-E-C-G).
 * Shares exact timeline coordinate mapping (`timeToX` / `PLAYHEAD_RATIO = 0.22`)
 * with `renderHighwayFrame` so mid-playback style switching has zero clock drift.
 */
export function renderTabFrame(
  ctx: CanvasRenderingContext2D,
  input: TabRenderInput
): void {
  const {
    song,
    currentTimeSec,
    width,
    height,
    loopRange,
    judgements,
    waitingTabEventId,
  } = input;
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
  const windowStart = currentTimeSec - WINDOW_PAST_SEC;
  const windowEnd = currentTimeSec + WINDOW_FUTURE_SEC;
  const gutterW = TAB_LEFT_GUTTER_WIDTH;

  // Layout bands
  const sectionBandY = 6;
  const sectionBandH = 20;
  const chordStripY = sectionBandY + sectionBandH + 4;
  const chordStripH = 20;
  const lyricBandH = 38;
  const fingerStripH = 18;
  const staffTopY = chordStripY + chordStripH + 14;
  const lyricLaneY = height - lyricBandH - 4;
  const fingerStripY = lyricLaneY - fingerStripH - 2;
  const staffBottomY = Math.max(staffTopY + 60, fingerStripY - 8);
  const rowStep = (staffBottomY - staffTopY) / 3;
  const rowY = (row: 0 | 1 | 2 | 3) => staffTopY + row * rowStep;

  // 2. A-B Loop Range Highlight Band
  if (loopRange && loopRange.enabled && loopRange.endSec > loopRange.startSec) {
    const lx1 = Math.max(gutterW, timeToX(loopRange.startSec, currentTimeSec, width));
    const lx2 = Math.min(width, timeToX(loopRange.endSec, currentTimeSec, width));
    if (lx2 > lx1) {
      ctx.fillStyle = 'rgba(99, 102, 241, 0.14)';
      ctx.fillRect(lx1, staffTopY - 12, lx2 - lx1, staffBottomY - staffTopY + 24);
      ctx.strokeStyle = 'rgba(129, 140, 248, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(lx1, staffTopY - 12);
      ctx.lineTo(lx1, lyricLaneY);
      ctx.moveTo(lx2, staffTopY - 12);
      ctx.lineTo(lx2, lyricLaneY);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // 3. 4 Horizontal String Lines (A, E, C, G top-to-bottom)
  for (let row = 0; row < 4; row++) {
    const y = rowY(row as 0 | 1 | 2 | 3);
    ctx.strokeStyle =
      row === 0 || row === 3
        ? 'rgba(148, 163, 184, 0.42)'
        : 'rgba(148, 163, 184, 0.3)';
    ctx.lineWidth = row === 2 ? 1.4 : 1.1; // C string slightly thicker visually
    ctx.beginPath();
    ctx.moveTo(gutterW, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // 4. Bar lines, beat ticks, bar numbers (culled)
  for (const bp of song.beatGrid) {
    if (bp.timeSec < windowStart - 0.5 || bp.timeSec > windowEnd + 0.5) continue;
    const bx = timeToX(bp.timeSec, currentTimeSec, width);
    if (bx < gutterW - 8 || bx > width + 8) continue;

    const isBar = bp.isDownbeat ?? bp.beat === 1;
    ctx.strokeStyle = isBar
      ? 'rgba(148, 163, 184, 0.45)'
      : 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = isBar ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(bx, staffTopY);
    ctx.lineTo(bx, staffBottomY);
    ctx.stroke();

    if (isBar) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.font = '10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`#${bp.bar}`, bx + 3, staffTopY - 3);
    }
  }

  // 5. Top strip: Section pills
  for (const sec of song.sections) {
    if (sec.endTimeSec < windowStart || sec.startTimeSec > windowEnd) continue;
    const sx = Math.max(gutterW + 4, timeToX(sec.startTimeSec, currentTimeSec, width));
    ctx.save();
    ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
    const textW = ctx.measureText(sec.name).width;
    drawRoundedRect(ctx, sx, sectionBandY, textW + 14, sectionBandH - 2, 5);
    ctx.fillStyle = 'rgba(30, 41, 59, 0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(71, 85, 105, 0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(sec.name, sx + 7, sectionBandY + (sectionBandH - 2) / 2);
    ctx.restore();
  }

  // 6. Top strip: Harmonic chord symbol badges aligned to chord changes
  for (const ch of song.chords) {
    const chEnd = ch.timeSec + ch.durationSec;
    if (chEnd < windowStart || ch.timeSec > windowEnd) continue;
    const cx = timeToX(ch.timeSec, currentTimeSec, width);
    if (cx < gutterW - 30 || cx > width + 10) continue;

    const isActiveChord = currentTimeSec >= ch.timeSec && currentTimeSec < chEnd;
    ctx.save();
    ctx.font = '700 12px ui-sans-serif, system-ui, sans-serif';
    const badgeW = Math.max(24, ctx.measureText(ch.symbol).width + 12);
    const drawX = Math.max(gutterW + 2, cx - 4);
    drawRoundedRect(ctx, drawX, chordStripY, badgeW, chordStripH - 2, 5);
    ctx.fillStyle = isActiveChord
      ? 'rgba(245, 158, 11, 0.25)'
      : 'rgba(30, 41, 59, 0.75)';
    ctx.fill();
    ctx.strokeStyle = isActiveChord
      ? 'rgba(251, 191, 36, 0.75)'
      : 'rgba(71, 85, 105, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = isActiveChord ? '#fde68a' : '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch.symbol, drawX + badgeW / 2, chordStripY + (chordStripH - 2) / 2);
    ctx.restore();
  }

  // 7. Tab Note Pills + Technique Arrows + Finger Hints + Wait-for-Note Halo
  const rawTabEvents = getSongTabEvents(song);
  const tabEvents =
    rawTabEvents.length > 0 ? rawTabEvents : buildFallbackTabEvents(song);

  for (const ev of tabEvents) {
    const evEnd = ev.timeSec + Math.max(0.08, ev.durationSec);
    if (evEnd < windowStart - 0.5 || ev.timeSec > windowEnd + 0.5) continue;

    const x = timeToX(ev.timeSec, currentTimeSec, width);
    if (x < gutterW - 14 || x > width + 16) continue;

    const isWaiting = Boolean(waitingTabEventId && ev.id === waitingTabEventId);
    const isActive =
      isWaiting ||
      (currentTimeSec >= ev.timeSec - 0.04 && currentTimeSec < evEnd);
    const judgement = judgements[ev.id];

    // Wait-for-Note column amber target halo
    if (isWaiting) {
      drawRoundedRect(
        ctx,
        x - 14,
        staffTopY - 12,
        28,
        staffBottomY - staffTopY + 24,
        10
      );
      ctx.fillStyle = 'rgba(245, 158, 11, 0.2)';
      ctx.fill();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Technique arrow above staff for strums / chucks
    const arrow = techniqueArrowGlyph(ev.technique);
    if (arrow) {
      ctx.fillStyle =
        ev.technique === 'chuck'
          ? '#f59e0b'
          : isActive
            ? '#38bdf8'
            : '#94a3b8';
      ctx.font = '700 12px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(arrow, x, staffTopY - 4);
    }

    // Draw fret pills directly on matching string rows
    const fingers: string[] = [];
    for (const note of ev.notes) {
      if (note.finger && !fingers.includes(note.finger)) {
        fingers.push(note.finger);
      }
      const row = stringIndexToTabRow(note.stringIndex);
      const y = rowY(row);
      const fretText = note.fret < 0 ? '×' : String(note.fret);

      let pillFill = isActive ? '#1e3a8a' : '#1e293b';
      let pillBorder = isActive ? '#38bdf8' : '#475569';
      let textColor = isActive ? '#f8fafc' : '#e2e8f0';

      if (isWaiting) {
        pillFill = 'rgba(245, 158, 11, 0.35)';
        pillBorder = '#fbbf24';
        textColor = '#fef3c7';
      } else if (judgement) {
        const palette = GRADE_COLORS[judgement.grade];
        pillFill = palette.fill;
        pillBorder = palette.border;
        textColor = palette.badge;
      }

      const pillW = fretText.length > 1 ? 24 : 20;
      const pillH = 18;
      drawRoundedRect(ctx, x - pillW / 2, y - pillH / 2, pillW, pillH, 6);
      ctx.fillStyle = pillFill;
      ctx.fill();
      ctx.strokeStyle = pillBorder;
      ctx.lineWidth = isWaiting || isActive ? 1.8 : 1.1;
      ctx.stroke();

      ctx.fillStyle = textColor;
      ctx.font = '700 11px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fretText, x, y + 0.5);
    }

    // Right-hand finger hint beneath the staff (p / i / m / a)
    if (fingers.length > 0) {
      ctx.fillStyle = isWaiting ? '#fbbf24' : isActive ? '#7dd3fc' : '#a78bfa';
      ctx.font = '700 11px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fingers.join('+'), x, fingerStripY + fingerStripH / 2);
    }
  }

  // 8. Bottom strip: Beat-synced lyric lane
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
    leftClipX: gutterW,
  });

  // 9. Fixed Playhead Cursor (x = 22%) with soft glow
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

  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.moveTo(playheadX, 2);
  ctx.lineTo(playheadX + 6, 9);
  ctx.lineTo(playheadX, 16);
  ctx.lineTo(playheadX - 6, 9);
  ctx.closePath();
  ctx.fill();

  // 10. Sticky Left Gutter (`width = 34px`) with vertical TAB header & A, E, C, G string labels
  ctx.fillStyle = '#0b1120';
  ctx.fillRect(0, 0, gutterW, height);
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.65)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gutterW, 0);
  ctx.lineTo(gutterW, height);
  ctx.stroke();

  ctx.fillStyle = '#94a3b8';
  ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TAB', gutterW / 2, chordStripY + chordStripH / 2);

  for (let row = 0; row < 4; row++) {
    const label = TAB_STRING_LABELS[row];
    const y = rowY(row as 0 | 1 | 2 | 3);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 12px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, gutterW / 2, y);
  }

  ctx.restore();
}
