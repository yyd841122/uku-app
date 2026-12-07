import type { UkuleleVoicing } from '../contracts';

export interface ChordDiagramSvgProps {
  readonly voicing: UkuleleVoicing;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly showName?: boolean;
  readonly className?: string;
}

const STRING_LABELS = ['G', 'C', 'E', 'A'] as const;

export function ChordDiagramSvg({
  voicing,
  size = 'md',
  showName = false,
  className = '',
}: ChordDiagramSvgProps) {
  const width = size === 'sm' ? 88 : size === 'lg' ? 160 : 120;
  const height = size === 'sm' ? 112 : size === 'lg' ? 196 : 148;

  const padLeft = 24;
  const padRight = 16;
  const padTop = 32;
  const padBottom = 22;
  const numFrets = 4;

  const gridW = width - padLeft - padRight;
  const gridH = height - padTop - padBottom;
  const stringSpacing = gridW / 3;
  const fretSpacing = gridH / numFrets;
  const baseFret = voicing.baseFret > 0 ? voicing.baseFret : 1;

  const dotRadius = size === 'sm' ? 5.5 : size === 'lg' ? 9.5 : 7.5;

  return (
    <div className={`inline-flex flex-col items-center select-none ${className}`}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-label={`${voicing.symbol} chord diagram`}
        className="overflow-visible"
      >
        {/* Symbol header */}
        <text
          x={width / 2}
          y={15}
          textAnchor="middle"
          className="fill-amber-200 font-bold"
          style={{ fontSize: size === 'sm' ? 12 : size === 'lg' ? 18 : 15 }}
        >
          {voicing.symbol}
        </text>

        {/* Base fret indicator when > 1 */}
        {baseFret > 1 && (
          <text
            x={padLeft - 8}
            y={padTop + fretSpacing * 0.65}
            textAnchor="end"
            className="fill-amber-400 font-semibold"
            style={{ fontSize: size === 'sm' ? 9 : 11 }}
          >
            {baseFret}fr
          </text>
        )}

        {/* Nut or top fret line */}
        <line
          x1={padLeft}
          y1={padTop}
          x2={padLeft + gridW}
          y2={padTop}
          stroke={baseFret === 1 ? '#f59e0b' : '#64748b'}
          strokeWidth={baseFret === 1 ? 3.5 : 1.5}
          strokeLinecap="round"
        />

        {/* Horizontal fret lines */}
        {Array.from({ length: numFrets }).map((_, idx) => {
          const y = padTop + (idx + 1) * fretSpacing;
          return (
            <line
              key={`fret-${idx}`}
              x1={padLeft}
              y1={y}
              x2={padLeft + gridW}
              y2={y}
              stroke="#475569"
              strokeWidth={1.25}
            />
          );
        })}

        {/* Vertical strings (G C E A) */}
        {STRING_LABELS.map((label, sIdx) => {
          const x = padLeft + sIdx * stringSpacing;
          return (
            <g key={`str-${label}`}>
              <line
                x1={x}
                y1={padTop}
                x2={x}
                y2={padTop + gridH}
                stroke="#94a3b8"
                strokeWidth={1.3}
              />
              <text
                x={x}
                y={padTop + gridH + 15}
                textAnchor="middle"
                className="fill-slate-400 font-mono"
                style={{ fontSize: size === 'sm' ? 8 : 10 }}
              >
                {label}
              </text>
            </g>
          );
        })}

        {/* Barre indicators */}
        {voicing.barres?.map((barreFret) => {
          const relFret = barreFret - baseFret + 1;
          if (relFret < 1 || relFret > numFrets) return null;
          const y = padTop + (relFret - 0.5) * fretSpacing;
          return (
            <line
              key={`barre-${barreFret}`}
              x1={padLeft}
              y1={y}
              x2={padLeft + gridW}
              y2={y}
              stroke="#f59e0b"
              strokeWidth={dotRadius * 1.6}
              strokeLinecap="round"
              opacity={0.85}
            />
          );
        })}

        {/* Open/muted markers and fretted finger dots */}
        {voicing.frets.map((fret, sIdx) => {
          const x = padLeft + sIdx * stringSpacing;
          if (fret < 0) {
            return (
              <text
                key={`dot-${sIdx}`}
                x={x}
                y={padTop - 6}
                textAnchor="middle"
                className="fill-rose-400 font-bold"
                style={{ fontSize: size === 'sm' ? 9 : 11 }}
              >
                ×
              </text>
            );
          }
          if (fret === 0) {
            return (
              <circle
                key={`dot-${sIdx}`}
                cx={x}
                cy={padTop - 9}
                r={size === 'sm' ? 3 : 4}
                fill="none"
                stroke="#34d399"
                strokeWidth={1.5}
              />
            );
          }

          const relFret = fret - baseFret + 1;
          if (relFret < 1 || relFret > numFrets) return null;
          const y = padTop + (relFret - 0.5) * fretSpacing;
          const finger = voicing.fingers[sIdx];

          return (
            <g key={`dot-${sIdx}`}>
              <circle cx={x} cy={y} r={dotRadius} fill="#f59e0b" />
              {finger > 0 && (
                <text
                  x={x}
                  y={y + (size === 'sm' ? 3 : 3.5)}
                  textAnchor="middle"
                  className="fill-slate-950 font-bold"
                  style={{ fontSize: size === 'sm' ? 8 : 10 }}
                >
                  {finger}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {showName && (
        <span className="mt-0.5 text-xs text-slate-400">{voicing.name}</span>
      )}
    </div>
  );
}
