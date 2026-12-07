import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Hand } from 'lucide-react';
import type { TabEvent, TabTechnique, UkuleleVoicing, UkuSong } from '../contracts';
import { getChordVoicing, getChordVoicingById } from '../data/chords-db';
import { resolveSongTabEvents } from '../engine/renderer/tab-renderer';
import type { TabThemeId } from '../engine/renderer/tab-theme';

export interface FingeringHintStripProps {
  readonly song: UkuSong;
  readonly currentTimeSec: number;
  readonly theme?: TabThemeId;
  readonly waitingTabEventId?: string | null;
}

const STRING_NAMES: readonly ['G', 'C', 'E', 'A'] = ['G', 'C', 'E', 'A'];
const STRING_NUMBERS: readonly ['4弦', '3弦', '2弦', '1弦'] = ['4弦', '3弦', '2弦', '1弦'];

interface HintCardModel {
  readonly title: string;
  readonly frets: readonly [number | null, number | null, number | null, number | null];
  readonly baseFret: number;
  readonly fingers?: readonly [number, number, number, number];
  readonly readout: string;
  readonly cue: string;
}

function techniqueCue(technique?: TabTechnique, fingers?: readonly string[]): string {
  const fingerNote = fingers && fingers.length > 0 ? ` (${fingers.join('+')})` : '';
  switch (technique) {
    case 'strum_down':
      return `向下扫弦 ↓ (4→1弦)${fingerNote}`;
    case 'strum_up':
      return `向上扫弦 ↑ (1→4弦)${fingerNote}`;
    case 'chuck':
      return '切音闷音 ×';
    case 'slide':
      return `滑音 S${fingerNote}`;
    case 'hammer':
      return `击弦 H${fingerNote}`;
    case 'pull':
      return `勾弦 P${fingerNote}`;
    case 'pluck':
    default:
      return fingers && fingers.length > 0
        ? `右手拨弦 ${fingers.join(' + ')}`
        : '右手拨弦';
  }
}

function buildHintModelFromEvent(
  ev: TabEvent | null,
  song: UkuSong
): HintCardModel | null {
  if (!ev) return null;

  const frets: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  const rightFingers: string[] = [];
  const readoutParts: string[] = [];

  for (const n of ev.notes) {
    frets[n.stringIndex] = n.fret;
    if (n.finger && !rightFingers.includes(n.finger)) {
      rightFingers.push(n.finger);
    }
    const fretText = n.fret < 0 ? '闷音×' : n.fret === 0 ? '空弦' : `${n.fret}品`;
    readoutParts.push(`${STRING_NAMES[n.stringIndex]}(${STRING_NUMBERS[n.stringIndex]}) ${fretText}`);
  }

  let voicing: UkuleleVoicing | undefined;
  if (ev.chordSymbol) {
    const matchedChord = song.chords.find((c) => c.symbol === ev.chordSymbol);
    voicing =
      (matchedChord ? getChordVoicingById(matchedChord.voicingId) : undefined) ??
      getChordVoicing(ev.chordSymbol);
  }

  const positiveFrets = frets.filter((f): f is number => f !== null && f > 0);
  const minPositive = positiveFrets.length > 0 ? Math.min(...positiveFrets) : 1;
  const maxPositive = positiveFrets.length > 0 ? Math.max(...positiveFrets) : 1;
  const baseFret =
    voicing && maxPositive <= voicing.baseFret + 3
      ? voicing.baseFret
      : maxPositive <= 4
        ? 1
        : minPositive;

  return {
    title: ev.chordSymbol ? `${ev.chordSymbol} · 第${ev.bar}小节` : `第${ev.bar}小节 第${ev.beat}拍`,
    frets,
    baseFret,
    fingers: voicing?.fingers,
    readout: readoutParts.length > 0 ? readoutParts.join(' · ') : '休止',
    cue: techniqueCue(ev.technique, rightFingers),
  };
}

function MiniFretboardSvg({
  model,
  isDark,
}: {
  readonly model: HintCardModel;
  readonly isDark: boolean;
}) {
  const gridStroke = isDark ? '#64748b' : '#71836a';
  const nutStroke = isDark ? '#e2e8f0' : '#412719';
  const dotFill = isDark ? '#38bdf8' : '#374d3a';
  const labelFill = isDark ? '#94a3b8' : '#765f4f';

  return (
    <svg
      viewBox="0 0 112 92"
      className="h-20 w-24 shrink-0"
      role="img"
      aria-label={`${model.title} 按弦图：${model.readout}`}
    >
      {/* String names G C E A */}
      {STRING_NAMES.map((name, idx) => (
        <text
          key={name}
          x={24 + idx * 22}
          y={11}
          textAnchor="middle"
          fontSize="9"
          fontWeight="700"
          fill={labelFill}
        >
          {name}
        </text>
      ))}

      {/* Horizontal fret lines */}
      {[0, 1, 2, 3, 4].map((f) => (
        <line
          key={`fret-${f}`}
          x1={24}
          x2={90}
          y1={24 + f * 15}
          y2={24 + f * 15}
          stroke={f === 0 && model.baseFret <= 1 ? nutStroke : gridStroke}
          strokeWidth={f === 0 && model.baseFret <= 1 ? 2.5 : 1}
        />
      ))}

      {/* Base fret indicator when shifted up the neck */}
      {model.baseFret > 1 && (
        <text
          x={18}
          y={35}
          textAnchor="end"
          fontSize="9"
          fontWeight="700"
          fill={labelFill}
        >
          {model.baseFret}品
        </text>
      )}

      {/* Vertical strings */}
      {[0, 1, 2, 3].map((s) => (
        <line
          key={`str-${s}`}
          x1={24 + s * 22}
          x2={24 + s * 22}
          y1={24}
          y2={84}
          stroke={gridStroke}
          strokeWidth={1}
        />
      ))}

      {/* Open / Muted / Fretted markers */}
      {model.frets.map((fret, s) => {
        if (fret === null) return null;
        const cx = 24 + s * 22;
        if (fret === 0) {
          return (
            <circle
              key={`dot-${s}`}
              cx={cx}
              cy={18.5}
              r={3}
              fill="none"
              stroke={dotFill}
              strokeWidth={1.4}
            />
          );
        }
        if (fret < 0) {
          return (
            <text
              key={`dot-${s}`}
              x={cx}
              y={21}
              textAnchor="middle"
              fontSize="9"
              fontWeight="700"
              fill={labelFill}
            >
              ×
            </text>
          );
        }
        const rel = fret - model.baseFret + 1;
        if (rel < 1 || rel > 4) return null;
        const cy = 24 + (rel - 0.5) * 15;
        const fingerNum = model.fingers?.[s];
        return (
          <g key={`dot-${s}`}>
            <circle cx={cx} cy={cy} r={5.5} fill={dotFill} />
            {fingerNum && fingerNum > 0 ? (
              <text
                x={cx}
                y={cy + 3}
                textAnchor="middle"
                fontSize="8"
                fontWeight="700"
                fill={isDark ? '#0f172a' : '#fffaf1'}
              >
                {fingerNum}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/**
 * Collapsible "按弦提示：现在与下一步" strip showing current + upcoming
 * chord/tab fingering diagram, string/fret readout, and strum/pluck cue.
 */
export function FingeringHintStrip({
  song,
  currentTimeSec,
  theme = 'paper',
  waitingTabEventId = null,
}: FingeringHintStripProps) {
  const [expanded, setExpanded] = useState(true);
  const isDark = theme === 'dark';

  const tabEvents = useMemo(() => resolveSongTabEvents(song), [song]);

  const { currentModel, nextModel } = useMemo(() => {
    if (tabEvents.length === 0) {
      return { currentModel: null, nextModel: null };
    }

    let currentIdx = -1;
    if (waitingTabEventId) {
      currentIdx = tabEvents.findIndex((e) => e.id === waitingTabEventId);
    }
    if (currentIdx < 0) {
      for (let i = 0; i < tabEvents.length; i++) {
        const ev = tabEvents[i]!;
        if (currentTimeSec >= ev.timeSec - 0.04) {
          currentIdx = i;
        } else {
          break;
        }
      }
    }
    if (currentIdx < 0) currentIdx = 0;

    const currentEv = tabEvents[currentIdx] ?? null;
    const nextEv = tabEvents[currentIdx + 1] ?? null;

    return {
      currentModel: buildHintModelFromEvent(currentEv, song),
      nextModel: buildHintModelFromEvent(nextEv, song),
    };
  }, [tabEvents, song, currentTimeSec, waitingTabEventId]);

  const wrapperClass = isDark
    ? 'rounded-2xl border border-slate-800 bg-slate-900/85 text-slate-100'
    : 'rounded-2xl border border-amber-200/80 bg-[#fffaf1] text-[#412719] shadow-sm';

  const cardClass = isDark
    ? 'flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3'
    : 'flex items-center gap-3 rounded-xl border border-[#e3d5be] bg-[#fffaf3] p-3';

  const nextCardClass = isDark
    ? 'flex items-center gap-3 rounded-xl border border-slate-800/70 bg-slate-950/40 p-3 opacity-90'
    : 'flex items-center gap-3 rounded-xl border border-[#eadcc6] bg-[#faf4e8]/75 p-3 opacity-90';

  return (
    <section
      data-testid="fingering-hint-strip"
      aria-label="按弦提示：现在与下一步"
      className={wrapperClass}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs font-bold"
      >
        <span className="inline-flex items-center gap-2">
          <Hand className={`h-4 w-4 ${isDark ? 'text-sky-400' : 'text-[#bc4037]'}`} />
          按弦提示：现在与下一步
        </span>
        <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${isDark ? 'text-slate-400' : 'text-[#765f4f]'}`}>
          {expanded ? '收起' : '展开'}
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      {expanded && (
        <div className="grid grid-cols-1 gap-3 px-4 pb-3.5 sm:grid-cols-2">
          {/* Current Action Card */}
          <div data-testid="fingering-hint-current" className={cardClass}>
            {currentModel ? (
              <>
                <MiniFretboardSvg model={currentModel} isDark={isDark} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isDark
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'bg-[#bc4037]/15 text-[#bc4037]'
                      }`}
                    >
                      现在
                    </span>
                    <span className="truncate text-xs font-bold">
                      {currentModel.title}
                    </span>
                  </div>
                  <p className={`text-xs font-medium ${isDark ? 'text-slate-200' : 'text-[#412719]'}`}>
                    {currentModel.readout}
                  </p>
                  <p className={`text-[11px] ${isDark ? 'text-slate-400' : 'text-[#765f4f]'}`}>
                    {currentModel.cue}
                  </p>
                </div>
              </>
            ) : (
              <p className={`text-xs ${isDark ? 'text-slate-400' : 'text-[#765f4f]'}`}>
                暂无当前按弦提示
              </p>
            )}
          </div>

          {/* Upcoming Action Card */}
          <div data-testid="fingering-hint-next" className={nextCardClass}>
            {nextModel ? (
              <>
                <MiniFretboardSvg model={nextModel} isDark={isDark} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isDark
                          ? 'bg-slate-800 text-slate-300'
                          : 'bg-[#f7e9d6] text-[#83360e]'
                      }`}
                    >
                      下一步
                    </span>
                    <span className="truncate text-xs font-bold">
                      {nextModel.title}
                    </span>
                  </div>
                  <p className={`text-xs font-medium ${isDark ? 'text-slate-300' : 'text-[#412719]'}`}>
                    {nextModel.readout}
                  </p>
                  <p className={`text-[11px] ${isDark ? 'text-slate-400' : 'text-[#765f4f]'}`}>
                    {nextModel.cue}
                  </p>
                </div>
              </>
            ) : (
              <p className={`text-xs ${isDark ? 'text-slate-400' : 'text-[#765f4f]'}`}>
                已到本曲末尾
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
