import type {
  EventJudgement,
  LoopRange,
  LyricBeatEvent,
  TabEvent,
  TabNote,
  UkuSong,
} from '../../contracts';
import { getChordVoicing, getChordVoicingById } from '../../data/chords-db';
import {
  getSongLyrics,
  getSongTabEvents,
  stringIndexToTabRow,
  tabNoteToMidi,
} from '../../data/tab-utils';
import { drawMiniChordDiagram, type MiniDiagramColors } from './chord-diagram-draw';
import {
  PLAYHEAD_RATIO,
  TOTAL_WINDOW_SEC,
  WINDOW_FUTURE_SEC,
  WINDOW_PAST_SEC,
  drawRoundedRect,
} from './highway-renderer';
import { renderBeatSyncedLyricLane, type LyricLanePalette } from './lyric-lane-draw';
import {
  computeTabScoreGeometry,
  createTabEngraving,
  deriveJianpuEntries,
  fitTabScoreViewport,
  type JianpuEntry,
  type TabBrushMarker,
  type TabConnectorMarker,
  type TabEngraving,
  type TabRestMarker,
  type TabZoomLevel,
} from './tab-engraving';
import { getTabTheme, type TabThemeId, type TabThemePalette } from './tab-theme';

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
  /** Sheet-music zoom level (default 1). */
  readonly zoom?: TabZoomLevel;
  /** Color theme: `'paper'` (default warm sheet-music) or `'dark'` (studio slate). */
  readonly theme?: TabThemeId;
  /** Show inline chord diagrams above the staff (default true). */
  readonly showChordDiagrams?: boolean;
  /** Show Jianpu (numbered notation) row beneath rhythm stems (default false). */
  readonly showNumberedNotation?: boolean;
  /** Optional pre-computed engraving cached by PlayAlongCanvas to avoid per-frame allocations. */
  readonly engraving?: TabEngraving | null;
  /** Optional pre-computed Jianpu entries cached by PlayAlongCanvas. */
  readonly jianpuEntries?: readonly JianpuEntry[] | null;
}

/**
 * Shared horizontal density calculation so PlayAlongCanvas (engraving cache + pointer seek)
 * and renderTabFrame agree on identical virtual coordinates.
 */
export function computeTabPixelsPerSec(width: number, zoom: TabZoomLevel): number {
  const base = Math.max(60, width / TOTAL_WINDOW_SEC);
  return base * zoom;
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
 * Returns a song's TabEvents, synthesizing strummed fallback TabEvents from chords
 * when the song has no explicit tab events.
 */
export function resolveSongTabEvents(song: UkuSong): readonly TabEvent[] {
  const raw = getSongTabEvents(song);
  return raw.length > 0 ? raw : buildFallbackTabEvents(song);
}

function resolveSongLyrics(song: UkuSong): readonly LyricBeatEvent[] {
  const explicit = getSongLyrics(song);
  if (explicit.length > 0) return explicit;
  const fallback: LyricBeatEvent[] = [];
  for (const ev of song.chords) {
    if (!ev.lyric) continue;
    fallback.push({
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
  return fallback;
}

function formatTimeTick(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

function buildLyricPalette(theme: TabThemePalette): LyricLanePalette {
  if (theme.isDark) {
    return {
      divider: 'rgba(148, 163, 184, 0.16)',
      tickActive: theme.playhead,
      tickPast: 'rgba(100, 116, 139, 0.35)',
      tickUpcoming: 'rgba(148, 163, 184, 0.45)',
      activePillBg: 'rgba(56, 189, 248, 0.2)',
      activePillBorder: 'rgba(56, 189, 248, 0.7)',
      activeProgressBar: theme.playhead,
      textActive: theme.lyricActive,
      textPast: theme.inkMuted,
      textUpcoming: theme.lyricText,
    };
  }
  return {
    divider: 'rgba(139, 150, 134, 0.25)',
    tickActive: theme.playhead,
    tickPast: 'rgba(118, 95, 79, 0.3)',
    tickUpcoming: 'rgba(118, 95, 79, 0.45)',
    activePillBg: theme.lyricBg,
    activePillBorder: 'rgba(188, 64, 55, 0.45)',
    activeProgressBar: theme.playhead,
    textActive: theme.lyricActive,
    textPast: theme.inkMuted,
    textUpcoming: theme.lyricText,
  };
}

function drawRestGlyph(
  ctx: CanvasRenderingContext2D,
  rest: TabRestMarker,
  x: number,
  y: number,
  scale: number,
  color: string
): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.2, 1.6 * scale);

  if (rest.kind === 'whole') {
    const w = 10 * scale;
    const h = 4.5 * scale;
    ctx.fillRect(x - w / 2, y - h * 0.2, w, h);
  } else if (rest.kind === 'half') {
    const w = 10 * scale;
    const h = 4.5 * scale;
    ctx.fillRect(x - w / 2, y - h * 0.9, w, h);
  } else if (rest.kind === 'quarter') {
    const s = 4 * scale;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.5, y - s * 2);
    ctx.lineTo(x + s * 0.7, y - s * 0.7);
    ctx.lineTo(x - s * 0.6, y + s * 0.4);
    ctx.quadraticCurveTo(x + s * 0.9, y + s * 1.1, x - s * 0.2, y + s * 2.1);
    ctx.stroke();
  } else {
    // Eighth / sixteenth rest: slanted stem + 1 or 2 flag heads
    const count = rest.kind === 'sixteenth' ? 2 : 1;
    const topY = y - 7 * scale;
    const botY = y + 8 * scale;
    ctx.beginPath();
    ctx.moveTo(x + 3 * scale, topY);
    ctx.lineTo(x - 2.5 * scale, botY);
    ctx.stroke();

    for (let f = 0; f < count; f++) {
      const fy = topY + (2 + f * 5) * scale;
      const fx = x + (1.5 - f * 1.5) * scale;
      ctx.beginPath();
      ctx.arc(fx - 3 * scale, fy, 1.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(fx - 2 * scale, fy + 1.2 * scale);
      ctx.quadraticCurveTo(fx, fy + 2.2 * scale, fx + 1.5 * scale, fy - 0.5 * scale);
      ctx.stroke();
    }
  }

  if (rest.dots > 0) {
    ctx.beginPath();
    ctx.arc(x + 7 * scale, y - 1 * scale, 1.6 * scale, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawBrushOrArpeggio(
  ctx: CanvasRenderingContext2D,
  brush: TabBrushMarker,
  x: number,
  yTop: number,
  yBot: number,
  scale: number,
  color: string
): void {
  const span = Math.max(10 * scale, yBot - yTop);
  const startY = yTop;
  const endY = yTop + span;
  const arrowSize = Math.max(3.5, 4.5 * scale);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1.1, 1.4 * scale);

  if (brush.kind === 'arpeggio') {
    // Wavy vertical arpeggio line using quadraticCurveTo (mock-canvas safe)
    const segments = Math.max(3, Math.round(span / (7 * scale)));
    const segH = span / segments;
    const amp = 2.4 * scale;
    ctx.beginPath();
    ctx.moveTo(x, startY);
    for (let i = 0; i < segments; i++) {
      const midY = startY + (i + 0.5) * segH;
      const nextY = startY + (i + 1) * segH;
      const dir = i % 2 === 0 ? 1 : -1;
      ctx.quadraticCurveTo(x + dir * amp, midY, x, nextY);
    }
    ctx.stroke();
  } else {
    // Straight brush shaft
    ctx.beginPath();
    ctx.moveTo(x, startY);
    ctx.lineTo(x, endY);
    ctx.stroke();
  }

  // Arrowhead (down = pointing toward A string / bottom; up = pointing toward top)
  ctx.beginPath();
  if (brush.direction === 'down') {
    ctx.moveTo(x, endY + 2 * scale);
    ctx.lineTo(x - arrowSize * 0.75, endY - arrowSize * 0.9);
    ctx.lineTo(x + arrowSize * 0.75, endY - arrowSize * 0.9);
  } else {
    ctx.moveTo(x, startY - 2 * scale);
    ctx.lineTo(x - arrowSize * 0.75, startY + arrowSize * 0.9);
    ctx.lineTo(x + arrowSize * 0.75, startY + arrowSize * 0.9);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawConnector(
  ctx: CanvasRenderingContext2D,
  conn: TabConnectorMarker,
  x1: number,
  x2: number,
  y: number,
  scale: number,
  color: string
): void {
  if (x2 - x1 < 4) return;
  const pad = Math.min(8 * scale, (x2 - x1) * 0.25);
  const startX = x1 + pad;
  const endX = x2 - pad;
  const midX = (startX + endX) / 2;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1.1, 1.3 * scale);

  if (conn.kind === 'slide') {
    const dy = (conn.direction === 'up' ? 4.5 : -4.5) * scale;
    ctx.beginPath();
    ctx.moveTo(startX, y + dy);
    ctx.lineTo(endX, y - dy);
    ctx.stroke();

    ctx.font = `700 ${Math.max(8, Math.round(9 * scale))}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(conn.label, midX, y - 5 * scale);
  } else {
    // Hammer-on (H) / Pull-off (P) slur arc
    const arcTop = y - 13 * scale;
    ctx.beginPath();
    ctx.moveTo(startX, y - 4 * scale);
    ctx.quadraticCurveTo(midX, arcTop, endX, y - 4 * scale);
    ctx.stroke();

    ctx.font = `700 ${Math.max(8, Math.round(9 * scale))}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(conn.label, midX, arcTop + 1 * scale);
  }

  ctx.restore();
}

function drawUnbeamedFlags(
  ctx: CanvasRenderingContext2D,
  x: number,
  stemBottomY: number,
  flagCount: number,
  beamSpacingPx: number,
  scale: number,
  color: string
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.4, 1.9 * scale);
  for (let f = 0; f < flagCount; f++) {
    const fy = stemBottomY - f * beamSpacingPx;
    ctx.beginPath();
    ctx.moveTo(x, fy);
    ctx.quadraticCurveTo(
      x + 9 * scale,
      fy - 3.5 * scale,
      x + 7.5 * scale,
      fy - 11 * scale
    );
    ctx.stroke();
  }
  ctx.restore();
}

function drawHaloedFretDigit(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fontPx: number,
  isBold: boolean,
  textColor: string,
  haloColor: string,
  scale: number
): void {
  ctx.font = `${isBold ? 700 : 600} ${fontPx}px ui-monospace, SFMono-Regular, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Crisp halo behind the digit so the staff line breaks cleanly without a cluttered pill box
  if (typeof ctx.strokeText === 'function') {
    ctx.save();
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = Math.max(3, 4.5 * scale);
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.restore();
  } else {
    const measuredW = ctx.measureText(text).width;
    const padX = Math.max(2, 3 * scale);
    const boxW = Math.max(fontPx * 0.85, measuredW) + padX * 2;
    const boxH = fontPx + 2;
    ctx.fillStyle = haloColor;
    ctx.fillRect(x - boxW / 2, y - boxH / 2, boxW, boxH);
  }

  ctx.fillStyle = textColor;
  ctx.fillText(text, x, y);
}

/**
 * Publication-grade 60fps Canvas 2D renderer for the flowing Sheet-Music 4-String
 * Ukulele TAB view (A-E-C-G top-to-bottom).
 *
 * Consumes `createTabEngraving`, `computeTabScoreGeometry`, `fitTabScoreViewport`,
 * `getTabTheme`, and `deriveJianpuEntries`. Supports Warm Paper (default) & Dark
 * themes, inline chord diagrams, rhythm stems/beams/flags/dots, rests, brush &
 * arpeggio arrows, slide/H/P connectors, PIMA hints, optional Jianpu row,
 * beat-synced lyrics, A-B loops, Wait-for-Note, and real-time scoring grades.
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
    zoom = 1,
    theme: themeId = 'paper',
    showChordDiagrams = true,
    showNumberedNotation = false,
    engraving: providedEngraving,
    jianpuEntries: providedJianpu,
  } = input;
  if (width <= 0 || height <= 0) return;

  const theme = getTabTheme(themeId);

  ctx.save();

  // 1. Paper / Dark Background Gradient
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, theme.paperBg);
  bgGrad.addColorStop(1, theme.paperBgEnd);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  if (!song) {
    ctx.fillStyle = theme.inkMuted;
    ctx.font = '14px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('请选择或导入一首尤克里里曲谱开始跟弹', width / 2, height / 2);
    ctx.restore();
    return;
  }

  const tabEvents = resolveSongTabEvents(song);
  const lyrics = resolveSongLyrics(song);
  const engraving =
    providedEngraving ??
    createTabEngraving(song, tabEvents, {
      pixelsPerSec: computeTabPixelsPerSec(width, zoom),
      zoom,
    });

  const geometry = computeTabScoreGeometry(zoom, {
    showChordDiagrams,
    showNumberedNotation,
    showLyrics: true,
  });
  const fit = fitTabScoreViewport(geometry.virtualHeight, height);
  const scale = fit.scale;
  const offsetY = fit.offsetY;

  const gutterW = TAB_LEFT_GUTTER_WIDTH;
  const playheadX = width * PLAYHEAD_RATIO;
  const playheadVirtualX = engraving.positionAt(currentTimeSec);

  const toScreenX = (vx: number) => playheadX + (vx - playheadVirtualX) * scale;
  const toScreenY = (vy: number) => offsetY + vy * scale;

  const staffTopY = toScreenY(geometry.staffTop);
  const staffBottomY = toScreenY(geometry.staffBottom);
  const stemBottomY = toScreenY(geometry.stemBottom);
  const beamSpacingPx = geometry.beamSpacing * scale;
  const rowY = (row: 0 | 1 | 2 | 3) => toScreenY(geometry.rows[row]);

  const visibleMinTime = Math.max(
    0,
    engraving.timeAt(playheadVirtualX - (playheadX - gutterW + 60) / scale)
  );
  const visibleMaxTime = engraving.timeAt(
    playheadVirtualX + (width - playheadX + 60) / scale
  );
  const windowStart = Math.min(currentTimeSec - WINDOW_PAST_SEC, visibleMinTime);
  const windowEnd = Math.max(currentTimeSec + WINDOW_FUTURE_SEC, visibleMaxTime);

  // 2. A-B Loop Range Highlight Band
  if (loopRange && loopRange.enabled && loopRange.endSec > loopRange.startSec) {
    const lx1 = Math.max(gutterW, toScreenX(engraving.positionAt(loopRange.startSec)));
    const lx2 = Math.min(width, toScreenX(engraving.positionAt(loopRange.endSec)));
    if (lx2 > lx1) {
      const bandTop = staffTopY - 12 * scale;
      const bandBottom = toScreenY(geometry.lyricTop);
      ctx.fillStyle = theme.loopBandBg;
      ctx.fillRect(lx1, bandTop, lx2 - lx1, bandBottom - bandTop);
      ctx.strokeStyle = theme.loopBorder;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(lx1, bandTop);
      ctx.lineTo(lx1, bandBottom);
      ctx.moveTo(lx2, bandTop);
      ctx.lineTo(lx2, bandBottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // 3. 4 Horizontal String Lines (A, E, C, G top-to-bottom)
  for (let row = 0; row < 4; row++) {
    const y = rowY(row as 0 | 1 | 2 | 3);
    ctx.strokeStyle =
      row === 0 || row === 3 ? theme.staffLineOuter : theme.staffLine;
    ctx.lineWidth = (row === 2 ? 1.35 : 1.05) * Math.max(0.85, scale);
    ctx.beginPath();
    ctx.moveTo(gutterW, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // 4. Measures: Barlines, Bar Numbers, Beat Lines, and Double Final Barline
  const lastMeasureIndex = engraving.measures.length - 1;
  for (const measure of engraving.measures) {
    const leftX = toScreenX(measure.left);
    const rightX = toScreenX(measure.right);
    if (rightX < gutterW - 24 || leftX > width + 24) continue;

    if (leftX >= gutterW - 4 && leftX <= width + 4) {
      ctx.strokeStyle = theme.barLine;
      ctx.lineWidth = Math.max(1.1, 1.4 * scale);
      ctx.beginPath();
      ctx.moveTo(leftX, staffTopY);
      ctx.lineTo(leftX, staffBottomY);
      ctx.stroke();

      ctx.fillStyle = theme.barNumber;
      ctx.font = `600 ${Math.max(9, Math.round(10 * scale))}px ui-monospace, SFMono-Regular, monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`#${measure.bar}`, leftX + 3 * scale, staffTopY - 3 * scale);
    }

    // Double final barline at the end of the last measure
    if (
      measure.index === lastMeasureIndex &&
      rightX >= gutterW - 6 &&
      rightX <= width + 10
    ) {
      ctx.strokeStyle = theme.barLine;
      ctx.lineWidth = Math.max(1, 1.2 * scale);
      ctx.beginPath();
      ctx.moveTo(rightX - 4.5 * scale, staffTopY);
      ctx.lineTo(rightX - 4.5 * scale, staffBottomY);
      ctx.stroke();

      ctx.lineWidth = Math.max(2.4, 3.2 * scale);
      ctx.beginPath();
      ctx.moveTo(rightX, staffTopY);
      ctx.lineTo(rightX, staffBottomY);
      ctx.stroke();
    }
  }

  // Subtle non-downbeat beat guide lines
  for (const bp of song.beatGrid) {
    const isBar = bp.isDownbeat ?? bp.beat === 1;
    if (isBar) continue;
    if (bp.timeSec < windowStart - 0.5 || bp.timeSec > windowEnd + 0.5) continue;
    const bx = toScreenX(engraving.positionAt(bp.timeSec));
    if (bx < gutterW || bx > width) continue;

    ctx.strokeStyle = theme.beatLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bx, staffTopY);
    ctx.lineTo(bx, staffBottomY);
    ctx.stroke();
  }

  // 5. Section Pills
  const sectionY = Math.max(3, toScreenY(4));
  const sectionH = Math.max(15, 18 * scale);
  for (const sec of song.sections) {
    if (sec.endTimeSec < windowStart || sec.startTimeSec > windowEnd) continue;
    const sx = Math.max(
      gutterW + 4,
      toScreenX(engraving.positionAt(sec.startTimeSec))
    );
    if (sx > width - 16) continue;

    ctx.save();
    ctx.font = `600 ${Math.max(9, Math.round(10 * scale))}px ui-sans-serif, system-ui, sans-serif`;
    const textW = ctx.measureText(sec.name).width;
    drawRoundedRect(ctx, sx, sectionY, textW + 12, sectionH, 5);
    ctx.fillStyle = theme.sectionPillBg;
    ctx.fill();
    ctx.strokeStyle = theme.sectionPillBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = theme.sectionPillText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(sec.name, sx + 6, sectionY + sectionH / 2);
    ctx.restore();
  }

  // 6. Inline Chord Diagrams above the staff at chord changes
  let prevChordSymbol: string | null = null;
  let prevChordSectionId: string | null = null;
  const chordTitleY = toScreenY(geometry.chordTitleY);
  const chordDiagramTopY = toScreenY(geometry.chordDiagramTop);
  const chordDiagramBottomY = toScreenY(geometry.chordDiagramBottom);
  const chordGridH = Math.max(20, chordDiagramBottomY - chordDiagramTopY);
  const chordGridW = Math.max(24, 28 * geometry.chordScale * scale);

  for (const ch of song.chords) {
    const isChordChange =
      ch.symbol !== prevChordSymbol || ch.sectionId !== prevChordSectionId;
    prevChordSymbol = ch.symbol;
    prevChordSectionId = ch.sectionId;
    if (!isChordChange) continue;

    const chEnd = ch.timeSec + ch.durationSec;
    if (chEnd < windowStart - 1 || ch.timeSec > windowEnd + 1) continue;
    const cx = toScreenX(engraving.positionAt(ch.timeSec));
    if (cx < gutterW - chordGridW || cx > width + chordGridW) continue;

    const isActiveChord = currentTimeSec >= ch.timeSec && currentTimeSec < chEnd;
    const titleColor = isActiveChord ? theme.chordNameActive : theme.chordName;

    // Chord symbol title
    ctx.fillStyle = titleColor;
    ctx.font = `700 ${Math.max(11, Math.round(13 * zoom * scale))}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch.symbol, cx, chordTitleY);

    if (showChordDiagrams) {
      const voicing = getChordVoicingById(ch.voicingId) ?? getChordVoicing(ch.symbol);
      if (voicing) {
        const diagColors: MiniDiagramColors = {
          grid: theme.chordGrid,
          nut: isActiveChord ? theme.chordNameActive : theme.chordGrid,
          dot: isActiveChord ? theme.chordNameActive : theme.chordDot,
          open: theme.chordOpen,
          text: theme.chordFretLabel,
          symbol: titleColor,
        };
        const openPad = Math.max(8, chordGridH * 0.24);
        const diagX = cx - (chordGridW + 8) / 2;
        const diagY = chordDiagramTopY - openPad;
        const diagW = chordGridW + 8;
        const diagH = chordGridH + openPad + 4;

        drawMiniChordDiagram(ctx, voicing, diagX, diagY, diagW, diagH, diagColors, {
          nutLineWidth: Math.max(1.8, 2.2 * scale),
          gridLineWidth: Math.max(0.8, 0.9 * scale),
          showOpenCircles: true,
          showBaseFretLabel: true,
          baseFretSuffix: '',
          baseFretFont: `700 ${Math.max(8, Math.round(9 * scale))}px ui-sans-serif, system-ui, sans-serif`,
          dotRadius: Math.max(2.2, 2.5 * geometry.chordScale * scale * 0.72),
        });
      }
    }
  }

  // 7. Rhythm Beams & Directional Hooks (8th / 16th / 32nd)
  ctx.save();
  ctx.strokeStyle = theme.beam;
  ctx.lineWidth = Math.max(2, 2.8 * scale);
  ctx.lineCap = 'butt';
  for (const seg of engraving.beamSegments) {
    const x1 = toScreenX(seg.fromX);
    const x2 = toScreenX(seg.toX);
    if (Math.max(x1, x2) < gutterW - 12 || Math.min(x1, x2) > width + 12) continue;

    const beamY = stemBottomY - (seg.level - 1) * beamSpacingPx;
    if (seg.hook) {
      const hookLen = Math.min(10 * zoom * scale, Math.max(4, Math.abs(x2 - x1) * 0.45));
      const hx2 = seg.hook === 'right' ? x1 + hookLen : x1 - hookLen;
      ctx.beginPath();
      ctx.moveTo(x1, beamY);
      ctx.lineTo(hx2, beamY);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(x1, beamY);
      ctx.lineTo(x2, beamY);
      ctx.stroke();
    }
  }
  ctx.restore();

  // 8. Rest Markers
  const restScreenY = toScreenY(geometry.restY);
  for (const rest of engraving.rests) {
    const rx = toScreenX(rest.x);
    if (rx < gutterW - 16 || rx > width + 16) continue;
    const isRestActive =
      currentTimeSec >= rest.timeSec &&
      currentTimeSec < rest.timeSec + rest.durationBeats * (60 / Math.max(20, song.meta.bpm));
    drawRestGlyph(
      ctx,
      rest,
      rx,
      restScreenY,
      scale,
      isRestActive ? theme.restActive : theme.rest
    );
  }

  // 9. Brush & Arpeggio Arrows (offset right of fret digits using brushOffset)
  for (const brush of engraving.brushes) {
    const bx = toScreenX(brush.x);
    if (bx < gutterW - 14 || bx > width + 14) continue;
    const yTop = rowY(brush.topRow) - 4 * scale;
    const yBot = rowY(brush.bottomRow) + 4 * scale;
    drawBrushOrArpeggio(ctx, brush, bx, yTop, yBot, scale, theme.brush);
  }

  // 10. Slide Diagonal Lines & H/P Slur Arcs
  for (const conn of engraving.connectors) {
    const x1 = toScreenX(conn.fromX);
    const x2 = toScreenX(conn.toX);
    if (x2 < gutterW - 14 || x1 > width + 14) continue;
    drawConnector(ctx, conn, x1, x2, rowY(conn.row), scale, theme.connector);
  }

  // 11. Rhythm Stems, Unbeamed Flags, Augmentation Dots, Haloed Fret Digits, PIMA Hints
  const fretFontPx = Math.max(10, Math.round(13 * zoom * scale));
  const fingerHintY = toScreenY(geometry.fingerHintY);

  for (const engEv of engraving.events) {
    const ev = engEv.event;
    const sx = toScreenX(engEv.x);
    if (sx < gutterW - 20 || sx > width + 20) continue;

    const evEnd = ev.timeSec + Math.max(0.08, ev.durationSec);
    const isWaiting = Boolean(waitingTabEventId && ev.id === waitingTabEventId);
    const isActive =
      isWaiting || (currentTimeSec >= ev.timeSec - 0.04 && currentTimeSec < evEnd);
    const judgement = judgements[ev.id];

    // Wait-for-Note soft amber column halo
    if (isWaiting) {
      const colW = Math.max(24, 28 * zoom * scale);
      drawRoundedRect(
        ctx,
        sx - colW / 2,
        staffTopY - 12 * scale,
        colW,
        staffBottomY - staffTopY + 24 * scale,
        10 * scale
      );
      ctx.fillStyle = theme.wait.fill;
      ctx.fill();
      ctx.strokeStyle = theme.wait.border;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (judgement) {
      // Subtle scoring grade column tint
      const gradeColor = theme.grades[judgement.grade];
      const colW = Math.max(20, 24 * zoom * scale);
      drawRoundedRect(
        ctx,
        sx - colW / 2,
        staffTopY - 8 * scale,
        colW,
        staffBottomY - staffTopY + 16 * scale,
        8 * scale
      );
      ctx.fillStyle = gradeColor.fill;
      ctx.fill();
      ctx.strokeStyle = gradeColor.border;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Rhythm stem, unbeamed flags, and augmentation dot
    if (ev.notes.length > 0 && engEv.rhythm.hasStem) {
      let lowestRow: 0 | 1 | 2 | 3 = 0;
      for (const note of ev.notes) {
        const r = stringIndexToTabRow(note.stringIndex);
        if (r > lowestRow) lowestRow = r;
      }
      const stemTopY = rowY(lowestRow) + 9 * zoom * scale;
      const stemColor = isWaiting
        ? theme.wait.border
        : isActive
          ? theme.stemActive
          : theme.stem;

      ctx.strokeStyle = stemColor;
      ctx.lineWidth = Math.max(1.1, 1.35 * scale);
      ctx.beginPath();
      ctx.moveTo(sx, stemTopY);
      ctx.lineTo(sx, stemBottomY);
      ctx.stroke();

      if (engEv.rhythm.unbeamedFlags > 0) {
        drawUnbeamedFlags(
          ctx,
          sx,
          stemBottomY,
          engEv.rhythm.unbeamedFlags,
          beamSpacingPx,
          scale,
          stemColor
        );
      }

      if (engEv.rhythm.dots > 0) {
        ctx.fillStyle = stemColor;
        ctx.beginPath();
        ctx.arc(sx + 5.5 * scale, stemBottomY - 3.5 * scale, 1.8 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Haloed fret digits directly on the 4 string lines (no cluttered pill boxes)
    const fingers: string[] = [];
    for (const note of ev.notes) {
      if (note.finger && !fingers.includes(note.finger)) {
        fingers.push(note.finger);
      }
      const row = stringIndexToTabRow(note.stringIndex);
      const y = rowY(row);
      const fretText = note.fret < 0 ? '×' : String(note.fret);

      let textColor = isActive ? theme.fretActive : theme.fretText;
      if (isWaiting) {
        textColor = theme.wait.text;
      } else if (judgement) {
        textColor = theme.grades[judgement.grade].text;
      }

      drawHaloedFretDigit(
        ctx,
        fretText,
        sx,
        y,
        fretFontPx,
        isActive || isWaiting || Boolean(judgement),
        textColor,
        theme.fretHalo,
        scale
      );
    }

    // Right-hand PIMA finger hints beneath stems
    if (fingers.length > 0 && !showNumberedNotation) {
      ctx.fillStyle = isWaiting
        ? theme.wait.border
        : isActive
          ? theme.fingerHintActive
          : theme.fingerHint;
      ctx.font = `700 ${Math.max(9, Math.round(11 * scale))}px ui-monospace, SFMono-Regular, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fingers.join('+'), sx, fingerHintY);
    }
  }

  // 12. Optional Jianpu (Numbered Notation) Row
  if (showNumberedNotation) {
    const jianpuList = providedJianpu ?? deriveJianpuEntries(song, tabEvents);
    const jianpuY = toScreenY(geometry.numberedBaseline);
    const jianpuFontPx = Math.max(10, Math.round(13 * zoom * scale));

    for (const entry of jianpuList) {
      const engEv = engraving.eventMap[entry.eventId];
      const vx = engEv ? engEv.x : engraving.positionAt(entry.timeSec);
      const jx = toScreenX(vx);
      if (jx < gutterW - 18 || jx > width + 18) continue;

      const isActive =
        currentTimeSec >= entry.timeSec - 0.04 &&
        currentTimeSec <
          entry.timeSec +
            Math.max(0.08, entry.durationBeats * (60 / Math.max(20, song.meta.bpm)));

      ctx.fillStyle = isActive ? theme.jianpuActive : theme.jianpuText;
      ctx.font = `${isActive ? 700 : 600} ${jianpuFontPx}px ui-monospace, SFMono-Regular, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(entry.label, jx, jianpuY);

      // Octave dots above
      for (let d = 0; d < entry.octaveDotsAbove; d++) {
        ctx.beginPath();
        ctx.arc(
          jx,
          jianpuY - jianpuFontPx * 0.68 - d * 3.5 * scale,
          1.4 * scale,
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      // Rhythm underlines
      ctx.strokeStyle = isActive ? theme.jianpuActive : theme.jianpuUnderline;
      ctx.lineWidth = Math.max(1, 1.3 * scale);
      for (let u = 0; u < entry.underlines; u++) {
        const uy = jianpuY + jianpuFontPx * 0.62 + u * 3 * scale;
        ctx.beginPath();
        ctx.moveTo(jx - 5.5 * scale, uy);
        ctx.lineTo(jx + 5.5 * scale, uy);
        ctx.stroke();
      }

      // Octave dots below (placed beneath any underlines)
      const belowStart =
        jianpuY + jianpuFontPx * 0.72 + entry.underlines * 3.2 * scale;
      for (let d = 0; d < entry.octaveDotsBelow; d++) {
        ctx.beginPath();
        ctx.arc(jx, belowStart + d * 3.5 * scale, 1.4 * scale, 0, Math.PI * 2);
        ctx.fill();
      }

      // Augmentation dot
      if (entry.dots > 0) {
        ctx.beginPath();
        ctx.arc(jx + 8 * scale, jianpuY, 1.5 * scale, 0, Math.PI * 2);
        ctx.fill();
      }

      // Sustain dashes for half / dotted-half / whole notes
      if (entry.dashCount > 0) {
        ctx.textAlign = 'left';
        for (let ds = 0; ds < entry.dashCount; ds++) {
          ctx.fillText('-', jx + (10 + ds * 11) * scale, jianpuY);
        }
      }
    }
  }

  // 13. Beat-Synced Lyrics locked onto guttered engraving coordinates
  const lyricLaneY = toScreenY(geometry.lyricTop);
  const lyricLaneH = Math.max(24, geometry.lyricLineHeight * scale + 6);
  renderBeatSyncedLyricLane(ctx, {
    lyrics,
    currentTimeSec,
    width,
    laneY: lyricLaneY,
    laneH: lyricLaneH,
    windowStart,
    windowEnd,
    leftClipX: gutterW,
    timeToXFn: (sec) => toScreenX(engraving.positionAt(sec)),
    palette: buildLyricPalette(theme),
  });

  // 14. 5-Second Time Ticks along the bottom ruler
  const timeTickY = toScreenY(geometry.timeTickY);
  const timeLabelY = toScreenY(geometry.timeLabelY);
  if (timeTickY < height - 2) {
    ctx.strokeStyle = theme.timeTick;
    ctx.fillStyle = theme.timeTick;
    ctx.lineWidth = 1;
    ctx.font = `500 ${Math.max(8, Math.round(9 * scale))}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const maxTickSec = Math.ceil(engraving.durationSec);
    for (let t = 0; t <= maxTickSec; t += 5) {
      const tx = toScreenX(engraving.positionAt(t));
      if (tx < gutterW + 10 || tx > width - 10) continue;
      ctx.beginPath();
      ctx.moveTo(tx, timeTickY);
      ctx.lineTo(tx, timeTickY + 4 * scale);
      ctx.stroke();
      ctx.fillText(formatTimeTick(t), tx, timeLabelY - 5 * scale);
    }
  }

  // 15. Playhead Cursor cleanly below chord diagrams + '现在弹这里' pill tag
  const playheadTopY = toScreenY(geometry.playheadTop);
  const playheadBottomY = Math.min(height - 4, toScreenY(geometry.playheadBottom));
  const glow = ctx.createLinearGradient(playheadX - 16, 0, playheadX + 16, 0);
  glow.addColorStop(0, 'rgba(0, 0, 0, 0)');
  glow.addColorStop(0.5, theme.playheadGlow);
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(
    playheadX - 16,
    playheadTopY,
    32,
    Math.max(0, playheadBottomY - playheadTopY)
  );

  ctx.strokeStyle = theme.playhead;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(playheadX, playheadTopY);
  ctx.lineTo(playheadX, playheadBottomY);
  ctx.stroke();

  // '现在弹这里' pill tag anchored at playheadTop
  const pillLabel = '现在弹这里';
  ctx.save();
  ctx.font = `700 ${Math.max(9, Math.round(10 * scale))}px ui-sans-serif, system-ui, sans-serif`;
  const tagTextW = ctx.measureText(pillLabel).width;
  const tagW = tagTextW + 10;
  const tagH = Math.max(15, 16 * scale);
  const tagX = Math.max(gutterW + 2, playheadX - tagW / 2);
  const tagY = Math.max(2, playheadTopY - tagH * 0.5);
  drawRoundedRect(ctx, tagX, tagY, tagW, tagH, tagH / 2);
  ctx.fillStyle = theme.playheadLabelBg;
  ctx.fill();
  ctx.strokeStyle = theme.playhead;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = theme.playhead;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pillLabel, tagX + tagW / 2, tagY + tagH / 2);
  ctx.restore();

  // 16. Sticky Left Gutter (`width = 34px`) with soft gradient fade & A-E-C-G labels
  ctx.fillStyle = theme.gutterBg;
  ctx.fillRect(0, 0, gutterW, height);

  const fadeW = 14;
  const gutterFadeGrad = ctx.createLinearGradient(gutterW, 0, gutterW + fadeW, 0);
  gutterFadeGrad.addColorStop(0, theme.gutterBg);
  gutterFadeGrad.addColorStop(1, theme.gutterFade);
  ctx.fillStyle = gutterFadeGrad;
  ctx.fillRect(gutterW, 0, fadeW, height);

  ctx.strokeStyle = theme.gutterBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gutterW, 0);
  ctx.lineTo(gutterW, height);
  ctx.stroke();

  ctx.fillStyle = theme.inkMuted;
  ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TAB', gutterW / 2, Math.max(14, staffTopY - 16 * scale));

  for (let row = 0; row < 4; row++) {
    const label = TAB_STRING_LABELS[row];
    const y = rowY(row as 0 | 1 | 2 | 3);
    ctx.fillStyle = theme.ink;
    ctx.font = `700 ${Math.max(11, Math.round(12 * scale))}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, gutterW / 2, y);
  }

  ctx.restore();
}
