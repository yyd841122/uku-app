import { AlertTriangle, BarChart3, Clock, Flame, Trophy } from 'lucide-react';
import type { PracticeSessionRecord } from '../contracts';
import type { SongMasterySummary } from '../storage/practice-db';

export interface StatsPageProps {
  readonly sessions: readonly PracticeSessionRecord[];
  readonly masteryMap: Readonly<Record<string, SongMasterySummary>>;
}

function formatDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  if (mins === 0) return `${secs} 秒`;
  return `${mins} 分 ${secs} 秒`;
}

export function StatsPage({ sessions, masteryMap }: StatsPageProps) {
  const totalDurationSec = sessions.reduce((acc, s) => acc + s.durationSec, 0);
  const avgScore =
    sessions.length > 0
      ? Math.round(sessions.reduce((acc, s) => acc + s.overallScore, 0) / sessions.length)
      : 0;

  // Recent 12 sessions in chronological order for SVG trend line
  const trendSessions = [...sessions].slice(0, 12).reverse();

  // Aggregate frequent weak-spot sections across all sessions
  const weakSpotFreq = new Map<
    string,
    { label: string; songTitle: string; count: number; avgAccuracy: number }
  >();
  for (const s of sessions) {
    for (const sec of s.sectionScores) {
      if (!sec.isWeakSpot) continue;
      const key = `${s.songId}::${sec.sectionId}`;
      const hitPct =
        sec.totalEvents > 0 ? Math.round((sec.hitCount / sec.totalEvents) * 100) : 0;
      const existing = weakSpotFreq.get(key);
      if (!existing) {
        weakSpotFreq.set(key, {
          label: `${sec.sectionName} (第 ${sec.startBar}–${sec.endBar} 小节)`,
          songTitle: s.songTitle,
          count: 1,
          avgAccuracy: hitPct,
        });
      } else {
        const nextCount = existing.count + 1;
        existing.avgAccuracy = Math.round(
          (existing.avgAccuracy * existing.count + hitPct) / nextCount
        );
        existing.count = nextCount;
      }
    }
  }

  const topWeakSpots = Array.from(weakSpotFreq.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const masteryList = Object.values(masteryMap).sort((a, b) => b.bestScore - a.bestScore);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-50">练习统计与成长曲线</h1>
        <p className="mt-1 text-sm text-slate-400">
          所有练习记录本地保存在 IndexedDB 中，持续追踪曲目熟练度与高频弱项段落。
        </p>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Clock className="h-4 w-4 text-amber-400" />
            累计练习时长
          </div>
          <div className="mt-2 text-xl font-bold text-slate-100">
            {formatDuration(totalDurationSec)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Flame className="h-4 w-4 text-emerald-400" />
            练习次数
          </div>
          <div className="mt-2 text-xl font-bold text-slate-100">{sessions.length} 次</div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Trophy className="h-4 w-4 text-amber-400" />
            平均综合得分
          </div>
          <div className="mt-2 text-xl font-bold text-amber-300">{avgScore} 分</div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <BarChart3 className="h-4 w-4 text-sky-400" />
            已练曲目数
          </div>
          <div className="mt-2 text-xl font-bold text-slate-100">{masteryList.length} 首</div>
        </div>
      </div>

      {/* Lightweight SVG Score Trend Chart */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
        <h2 className="text-sm font-bold text-slate-200">近期综合得分趋势</h2>
        {trendSessions.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">
            暂无练习记录。前往「跟弹」页面完成一次演奏或点击「模拟一次演示演奏」即可生成数据。
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <svg viewBox="0 0 560 180" className="h-44 w-full min-w-[320px]">
              {/* Horizontal grid lines */}
              {[0, 25, 50, 75, 100].map((val) => {
                const y = 150 - (val / 100) * 125;
                return (
                  <g key={val}>
                    <line
                      x1="36"
                      y1={y}
                      x2="540"
                      y2={y}
                      stroke="#1e293b"
                      strokeDasharray="3 3"
                    />
                    <text x="28" y={y + 3} textAnchor="end" className="fill-slate-500 font-mono text-[10px]">
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* Polyline */}
              {trendSessions.length > 1 && (
                <polyline
                  fill="none"
                  stroke="#f59e0b"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  points={trendSessions
                    .map((s, idx) => {
                      const x =
                        50 + (idx / Math.max(1, trendSessions.length - 1)) * 470;
                      const y = 150 - (s.overallScore / 100) * 125;
                      return `${x},${y}`;
                    })
                    .join(' ')}
                />
              )}

              {/* Data points */}
              {trendSessions.map((s, idx) => {
                const x =
                  trendSessions.length === 1
                    ? 285
                    : 50 + (idx / (trendSessions.length - 1)) * 470;
                const y = 150 - (s.overallScore / 100) * 125;
                return (
                  <g key={s.id}>
                    <circle cx={x} cy={y} r="5" fill="#fbbf24" stroke="#0f172a" strokeWidth="2" />
                    <text
                      x={x}
                      y={y - 10}
                      textAnchor="middle"
                      className="fill-amber-200 font-mono text-[10px] font-bold"
                    >
                      {s.overallScore}
                    </text>
                    <text
                      x={x}
                      y={168}
                      textAnchor="middle"
                      className="fill-slate-500 font-mono text-[9px]"
                    >
                      #{idx + 1}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Song Mastery List */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
          <h2 className="text-sm font-bold text-slate-200">曲目熟练度排行</h2>
          {masteryList.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">暂无曲目熟练度数据。</p>
          ) : (
            <div className="mt-3 space-y-3">
              {masteryList.map((m) => (
                <div key={m.songId} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold text-slate-100">{m.songTitle}</span>
                    <span className="font-mono font-bold text-emerald-300">
                      最高 {m.bestScore} 分
                    </span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-400"
                      style={{ width: `${m.bestScore}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex justify-between text-[11px] text-slate-400">
                    <span>练习 {m.attempts} 次 · 累计 {formatDuration(m.totalDurationSec)}</span>
                    <span>最近得分 {m.latestScore}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Frequent Weak Spots */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-200">
            <AlertTriangle className="h-4 w-4 text-rose-400" />
            高频弱项段落汇总
          </h2>
          {topWeakSpots.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">
              当前暂无高频弱项段落记录，继续保持！
            </p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {topWeakSpots.map((ws, idx) => (
                <div
                  key={`${ws.songTitle}-${ws.label}-${idx}`}
                  className="flex items-center justify-between rounded-xl border border-rose-500/25 bg-rose-500/10 p-3"
                >
                  <div>
                    <div className="text-xs font-semibold text-amber-200">{ws.songTitle}</div>
                    <div className="text-xs text-slate-200">{ws.label}</div>
                  </div>
                  <div className="text-right font-mono text-xs">
                    <div className="font-bold text-rose-300">均命中 {ws.avgAccuracy}%</div>
                    <div className="text-[11px] text-slate-400">出现 {ws.count} 次</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
