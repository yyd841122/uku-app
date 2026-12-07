import type { UkuleleVoicing } from '../../contracts';

export interface MiniDiagramColors {
  readonly grid: string;
  readonly nut: string;
  readonly dot: string;
  readonly open: string;
  readonly text: string;
  readonly symbol?: string;
}

export interface MiniDiagramOptions {
  /** Optional chord symbol rendered centered above the diagram grid. */
  readonly symbol?: string;
  /** Optional font string for the chord symbol header. */
  readonly symbolFont?: string;
  /** Custom nut stroke width when baseFret <= 1 (default 2.5). */
  readonly nutLineWidth?: number;
  /** Custom grid stroke width (default 1). */
  readonly gridLineWidth?: number;
  /** Render open-string circles above the nut (default true). */
  readonly showOpenCircles?: boolean;
  /** Render baseFret label when baseFret > 1 (default true). */
  readonly showBaseFretLabel?: boolean;
  /** Suffix appended to baseFret number (default 'fr'). */
  readonly baseFretSuffix?: string;
  /** Optional custom font for the baseFret label. */
  readonly baseFretFont?: string;
  /** Optional override for finger dot radius. */
  readonly dotRadius?: number;
}

const DEFAULT_COLORS: MiniDiagramColors = {
  grid: 'rgba(148, 163, 184, 0.5)',
  nut: '#e2e8f0',
  dot: '#38bdf8',
  open: '#cbd5e1',
  text: '#94a3b8',
};

/**
 * Draw a compact 4-string, 4-fret ukulele chord diagram on Canvas 2D.
 * Supports optional chord symbol header and high-contrast sheet-music styling
 * while preserving full backwards-compatibility with highway-renderer.ts.
 */
export function drawMiniChordDiagram(
  ctx: CanvasRenderingContext2D,
  voicing: UkuleleVoicing,
  x: number,
  y: number,
  width: number,
  height: number,
  colors: MiniDiagramColors = DEFAULT_COLORS,
  options?: MiniDiagramOptions
): void {
  const numStrings = 4;
  const numFrets = 4;
  const hasSymbol = Boolean(options?.symbol);
  const symbolHeaderH = hasSymbol ? Math.max(12, Math.min(18, height * 0.24)) : 0;
  const bodyY = y + symbolHeaderH;
  const bodyH = Math.max(18, height - symbolHeaderH);

  const topMargin = Math.max(8, bodyH * 0.2);
  const gridX = x + 4;
  const gridY = bodyY + topMargin;
  const gridW = Math.max(12, width - 8);
  const gridH = Math.max(16, bodyH - topMargin - 4);

  const stringSpacing = gridW / (numStrings - 1);
  const fretSpacing = gridH / numFrets;
  const gridLineWidth = options?.gridLineWidth ?? 1;
  const nutLineWidth = options?.nutLineWidth ?? 2.5;
  const showOpenCircles = options?.showOpenCircles ?? true;
  const showBaseFretLabel = options?.showBaseFretLabel ?? true;
  const baseFretSuffix = options?.baseFretSuffix ?? 'fr';

  ctx.save();

  // Optional chord symbol header centered above the diagram
  if (hasSymbol && options?.symbol) {
    ctx.fillStyle = colors.symbol ?? colors.text;
    ctx.font = options.symbolFont ?? '700 12px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(options.symbol, x + width / 2, y + symbolHeaderH * 0.5);
  }

  // Horizontal fret lines
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = gridLineWidth;
  for (let f = 0; f <= numFrets; f++) {
    const fy = gridY + f * fretSpacing;
    ctx.beginPath();
    ctx.moveTo(gridX, fy);
    ctx.lineTo(gridX + gridW, fy);
    ctx.stroke();
  }

  // Thick nut if baseFret === 1, otherwise baseFret indicator
  if (voicing.baseFret <= 1) {
    ctx.strokeStyle = colors.nut;
    ctx.lineWidth = nutLineWidth;
    ctx.beginPath();
    ctx.moveTo(gridX, gridY);
    ctx.lineTo(gridX + gridW, gridY);
    ctx.stroke();
  } else if (showBaseFretLabel) {
    ctx.fillStyle = colors.text;
    ctx.font = options?.baseFretFont ?? 'bold 9px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `${voicing.baseFret}${baseFretSuffix}`,
      gridX - 2,
      gridY + fretSpacing * 0.5
    );
  }

  // Vertical strings (G C E A)
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = gridLineWidth;
  for (let s = 0; s < numStrings; s++) {
    const sx = gridX + s * stringSpacing;
    ctx.beginPath();
    ctx.moveTo(sx, gridY);
    ctx.lineTo(sx, gridY + gridH);
    ctx.stroke();
  }

  // Barre indicator if present
  if (voicing.barres && voicing.barres.length > 0) {
    for (const barreFret of voicing.barres) {
      const rel = barreFret - voicing.baseFret + 1;
      if (rel >= 1 && rel <= numFrets) {
        const by = gridY + (rel - 0.5) * fretSpacing;
        ctx.strokeStyle = colors.dot;
        ctx.lineWidth = Math.max(4, fretSpacing * 0.45);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(gridX, by);
        ctx.lineTo(gridX + gridW, by);
        ctx.stroke();
      }
    }
  }

  // Open / muted markers and finger dots
  const dotRadius =
    options?.dotRadius ??
    Math.max(2.6, Math.min(stringSpacing, fretSpacing) * 0.32);
  for (let s = 0; s < numStrings; s++) {
    const fret = voicing.frets[s] ?? 0;
    const sx = gridX + s * stringSpacing;

    if (fret === 0) {
      if (showOpenCircles) {
        ctx.strokeStyle = colors.open;
        ctx.lineWidth = Math.max(1, gridLineWidth * 1.15);
        ctx.beginPath();
        ctx.arc(
          sx,
          gridY - topMargin * 0.45,
          Math.min(2.8, dotRadius * 0.8),
          0,
          Math.PI * 2
        );
        ctx.stroke();
      }
    } else if (fret < 0) {
      const my = gridY - topMargin * 0.45;
      const r = 2.4;
      ctx.strokeStyle = colors.text;
      ctx.lineWidth = Math.max(1, gridLineWidth * 1.15);
      ctx.beginPath();
      ctx.moveTo(sx - r, my - r);
      ctx.lineTo(sx + r, my + r);
      ctx.moveTo(sx + r, my - r);
      ctx.lineTo(sx - r, my + r);
      ctx.stroke();
    } else {
      const rel = fret - voicing.baseFret + 1;
      if (rel >= 1 && rel <= numFrets) {
        const dy = gridY + (rel - 0.5) * fretSpacing;
        ctx.fillStyle = colors.dot;
        ctx.beginPath();
        ctx.arc(sx, dy, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}
