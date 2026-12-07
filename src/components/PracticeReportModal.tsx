import { AlertTriangle, Award, Flame, Repeat, Shuffle, X } from 'lucide-react';
import type { PlayStyle, ReinforceConfig, WeakSpotReport } from '../contracts';

export interface PracticeReportModalProps {
  readonly open: boolean;
  readonly songTitle: string;
  readonly playStyle?: PlayStyle;
  readonly report: WeakSpotReport | null;
  readonly onReinforceSection: (config: ReinforceConfig) => void;
  readonly onPracticeChordSwitch: (fromSymbol: string, toSymbol: string) => void;
  readonly onClose: () => void;
}

export function PracticeReportModal({
  open,
  songTitle,
  playStyle = 'strum',
  report,
  onReinforceSection,
  onPracticeChordSwitch,
  onClose,
}: PracticeReportModalProps) {
  if (!open || !report) return null;

  const scoreColor =
    report.overallScore >= 85
      ? 'text-emerald-400'
      : report.overallScore >= 70
        ? 'text-amber-300'
        : 'text-rose-400';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="演奏评分与弱项诊断报告"
    >
      <div className="my-6 w-full max-w-2xl rounded-2xl border border-slate-700/80 bg-slate-900 p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-amber-400">
              <Award className="h-4 w-4" />
              演奏评分报告
            </div>
            <h2 className="mt-1 text-xl font-bold text-slate-100">{songTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            aria-label="关闭报告"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Overall + 3 Sub-scores (55 / 35 / 10) */}
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-center">
            <div className="text-xs text-slate-400">综合得分</div>
            <div className={`mt-1 text-3xl font-extrabold ${scoreColor}`}>
              {report.overallScore}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-center">
            <div className="text-xs text-slate-400">
              {playStyle === 'fingerstyle' ? '音符准确度 (55%)' : '和弦准确度 (55%)'}
            </div>
            <div className="mt-1 text-2xl font-bold text-slate-100">{report.chordScore}%</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-center">
            <div className="text-xs text-slate-400">节奏精准度 (35%)</div>
            <div className="mt-1 text-2xl font-bold text-slate-100">{report.rhythmScore}%</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 text-center">
            <div className="text-xs text-slate-400">完整连贯度 (10%)</div>
            <div className="mt-1 text-2xl font-bold text-slate-100">
              {report.continuityScore}%
            </div>
          </div>
        </div>

        {/* Section Heatmap */}
        {report.sectionScores.length > 0 && (
          <div className="mt-6">
            <h3 className="text-sm font-semibold text-slate-200">段落表现热力图</h3>
            <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
              {report.sectionScores.map((sec) => {
                const hitPct =
                  sec.totalEvents > 0
                    ? Math.round((sec.hitCount / sec.totalEvents) * 100)
                    : 0;
                const barColor = sec.isWeakSpot
                  ? 'bg-rose-500'
                  : hitPct >= 85
                    ? 'bg-emerald-500'
                    : 'bg-amber-400';

                return (
                  <div
                    key={sec.sectionId}
                    className={`rounded-xl border p-3 ${
                      sec.isWeakSpot
                        ? 'border-rose-500/40 bg-rose-500/10'
                        : 'border-slate-800 bg-slate-950/50'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-100">
                        {sec.sectionName}{' '}
                        <span className="font-normal text-slate-400">
                          (第 {sec.startBar}–{sec.endBar} 小节)
                        </span>
                      </span>
                      <span
                        className={`font-mono font-bold ${
                          sec.isWeakSpot ? 'text-rose-300' : 'text-emerald-300'
                        }`}
                      >
                        {hitPct}%
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${barColor}`}
                        style={{ width: `${hitPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Weak Spots & One-click Reinforcement */}
        <div className="mt-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            {report.weakSpots.length > 0 ? (
              <>
                <AlertTriangle className="h-4 w-4 text-rose-400" />
                需加强练习段落（自动诊断）
              </>
            ) : (
              <>
                <Flame className="h-4 w-4 text-emerald-400" />
                整曲发挥稳定，暂无明显弱项段落！
              </>
            )}
          </h3>

          {report.weakSpots.length > 0 && (
            <div className="mt-2.5 space-y-3">
              {report.weakSpots.map((ws) => (
                <div
                  key={ws.sectionId}
                  className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-amber-200">
                        {ws.sectionName}（第 {ws.startBar}–{ws.endBar} 小节）
                      </div>
                      <p className="mt-1 text-xs text-slate-300">{ws.reason}</p>
                    </div>
                    <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 font-mono text-xs font-semibold text-rose-300">
                      命中率 {ws.accuracy}%
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => onReinforceSection(ws.reinforceConfig)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400"
                    >
                      <Repeat className="h-3.5 w-3.5" />
                      一键 75% 降速循环强化该段落
                    </button>

                    {ws.reinforceConfig.focusTransition && (
                      <button
                        type="button"
                        onClick={() =>
                          onPracticeChordSwitch(
                            ws.reinforceConfig.focusTransition!.fromSymbol,
                            ws.reinforceConfig.focusTransition!.toSymbol
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-slate-800"
                      >
                        <Shuffle className="h-3.5 w-3.5" />
                        去练该组和弦切换 ({ws.reinforceConfig.focusTransition.fromSymbol} ↔{' '}
                        {ws.reinforceConfig.focusTransition.toSymbol})
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-700 bg-slate-800 px-5 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-700"
          >
            关闭报告
          </button>
        </div>
      </div>
    </div>
  );
}
