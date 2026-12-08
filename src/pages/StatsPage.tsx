import { useMemo, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Download,
  Flame,
  Trophy,
  Upload,
} from 'lucide-react';
import type { PracticeSessionRecord } from '../contracts';
import { parseAndValidateBackup, serializeBackup } from '../storage/backup-codec';
import {
  exportBackupData,
  importBackupData,
  type BackupImportMode,
  type SongMasterySummary,
} from '../storage/practice-db';

export interface StatsPageProps {
  readonly sessions: readonly PracticeSessionRecord[];
  readonly masteryMap: Readonly<Record<string, SongMasterySummary>>;
  readonly onDataRestored?: () => Promise<void> | void;
}

function formatDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  if (mins === 0) return `${secs} 秒`;
  return `${mins} 分 ${secs} 秒`;
}

export function StatsPage({ sessions, masteryMap, onDataRestored }: StatsPageProps) {
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [importText, setImportText] = useState('');
  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const parsedBackup = useMemo(() => {
    if (!importText.trim()) return null;
    return parseAndValidateBackup(importText);
  }, [importText]);

  const handleExportBackup = async () => {
    setExportStatus(null);
    try {
      const payload = await exportBackupData();
      const jsonStr = serializeBackup(payload);
      if (
        typeof document !== 'undefined' &&
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function'
      ) {
        const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const dateStamp = new Date().toISOString().slice(0, 10);
        link.href = url;
        link.download = `ukuplay-backup-${dateStamp}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      }
      setExportStatus(
        `已导出备份：${payload.customSongs.length} 首自定义曲谱 · ${payload.sessions.length} 条练习记录（不含大体积 WAV 音频分轨）`
      );
    } catch {
      setExportStatus('导出失败，请稍后重试。');
    }
  };

  const handleBackupFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFeedback(null);
    try {
      const text =
        typeof file.text === 'function'
          ? await file.text()
          : await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result ?? ''));
              reader.onerror = () => reject(new Error('read failed'));
              reader.readAsText(file);
            });
      setImportText(text);
    } catch {
      setImportFeedback({ ok: false, message: '读取备份文件失败，请确认文件可读。' });
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (!parsedBackup || !parsedBackup.ok || importing) return;
    setImporting(true);
    setImportFeedback(null);
    try {
      const result = await importBackupData(parsedBackup.data, importMode);
      await onDataRestored?.();
      setImportFeedback({
        ok: true,
        message: `恢复成功（${importMode === 'replace' ? '覆盖恢复' : '合并导入'}）：已导入 ${result.songsImported} 首曲谱 · ${result.sessionsImported} 条练习记录。`,
      });
      setImportText('');
    } catch {
      setImportFeedback({ ok: false, message: '导入恢复失败，现有数据未被破坏。' });
    } finally {
      setImporting(false);
    }
  };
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

      {/* H6 Local JSON Backup & Restore Card */}
      <section
        data-testid="backup-restore-section"
        className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-100">数据备份与恢复（JSON）</h2>
            <p className="mt-1 text-xs text-slate-400">
              备份包含自定义/AI 曲谱结构、练习历史与偏好设置（不含本地大体积 WAV
              音频分轨，恢复后自动用内置真弦音色跟弹）。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400"
          >
            <Download className="h-4 w-4" />
            导出 JSON 备份
          </button>
        </div>

        {exportStatus && (
          <div
            data-testid="backup-export-status"
            className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{exportStatus}</span>
          </div>
        )}

        <div className="mt-4 space-y-3 border-t border-slate-800 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold text-slate-200" htmlFor="backup-json-textarea">
              导入 JSON 备份
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-amber-500/50">
              <Upload className="h-3.5 w-3.5 text-amber-400" />
              选择 .json 文件
              <input
                type="file"
                accept=".json,application/json"
                aria-label="选择 JSON 备份文件"
                onChange={(e) => void handleBackupFileChange(e)}
                className="sr-only"
              />
            </label>
          </div>

          <textarea
            id="backup-json-textarea"
            aria-label="粘贴 JSON 备份内容"
            rows={4}
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportFeedback(null);
            }}
            placeholder='粘贴备份 JSON 内容，或点击右上角选择 .json 备份文件...'
            className="w-full rounded-xl border border-slate-700 bg-slate-950/80 p-3 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
          />

          {parsedBackup && !parsedBackup.ok && (
            <div
              role="alert"
              data-testid="backup-parse-error"
              className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300"
            >
              {parsedBackup.error}
            </div>
          )}

          {parsedBackup && parsedBackup.ok && (
            <div
              data-testid="backup-import-preview"
              className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-200"
            >
              校验通过，待导入：<strong>{parsedBackup.data.customSongs.length} 首曲谱</strong> ·{' '}
              <strong>{parsedBackup.data.sessions.length} 条记录</strong>（版本 v
              {parsedBackup.data.version}）
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs"
              role="group"
              aria-label="备份导入模式"
            >
              <button
                type="button"
                aria-pressed={importMode === 'merge'}
                onClick={() => setImportMode('merge')}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  importMode === 'merge'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                合并导入（默认）
              </button>
              <button
                type="button"
                aria-pressed={importMode === 'replace'}
                onClick={() => setImportMode('replace')}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  importMode === 'replace'
                    ? 'bg-rose-500 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                覆盖恢复
              </button>
            </div>

            <button
              type="button"
              disabled={!parsedBackup || !parsedBackup.ok || importing}
              onClick={() => void handleConfirmImport()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Upload className="h-3.5 w-3.5" />
              {importing ? '正在恢复...' : '确认导入恢复'}
            </button>
          </div>

          {importFeedback && (
            <div
              data-testid="backup-import-feedback"
              role={importFeedback.ok ? 'status' : 'alert'}
              className={`rounded-xl border px-3.5 py-2 text-xs ${
                importFeedback.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
              }`}
            >
              {importFeedback.message}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
