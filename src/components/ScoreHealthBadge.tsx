import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  ScoreHealthCategory,
  ScoreHealthReport,
} from '../engine/score/score-health';

export interface ScoreHealthBadgeProps {
  readonly report: ScoreHealthReport;
  readonly defaultExpanded?: boolean;
  readonly className?: string;
}

const CATEGORY_LABELS: Readonly<Record<ScoreHealthCategory, string>> = {
  structure: '结构',
  chord: '和弦',
  rhythm: '节奏',
  tab: '指板',
  tempo: '拍速',
};

export function ScoreHealthBadge({
  report,
  defaultExpanded = false,
  className = '',
}: ScoreHealthBadgeProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const issueCount = report.issues.length;
  const badgeStyle =
    report.status === 'ready'
      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/20'
      : report.status === 'needs_tuning'
        ? 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
        : 'border-rose-500/50 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25';

  const pillText =
    report.status === 'ready'
      ? '体检通过·可练'
      : report.status === 'needs_tuning'
        ? `需微调 · ${issueCount} 项`
        : `资料不足 · ${issueCount} 项`;

  return (
    <div className={`inline-flex flex-col items-start ${className}`}>
      <button
        type="button"
        data-testid="score-health-badge"
        data-health-status={report.status}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition ${badgeStyle}`}
      >
        {report.status === 'ready' ? (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        ) : report.status === 'needs_tuning' ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        ) : (
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
        )}
        <span>{pillText}</span>
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 opacity-80" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 opacity-80" />
        )}
      </button>

      {expanded && (
        <div
          data-testid="score-health-details"
          className="mt-2 w-full min-w-[260px] max-w-xl rounded-xl border border-slate-700/80 bg-slate-950/95 p-3 text-xs shadow-lg"
        >
          <p className="font-semibold text-slate-200">{report.summary}</p>
          {report.issues.length > 0 && (
            <ul className="mt-2 space-y-2">
              {report.issues.map((issue) => (
                <li
                  key={issue.id}
                  className={`rounded-lg border p-2 ${
                    issue.severity === 'fatal'
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-100'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-100'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        issue.severity === 'fatal'
                          ? 'bg-rose-500/30 text-rose-200'
                          : 'bg-amber-500/25 text-amber-200'
                      }`}
                    >
                      {CATEGORY_LABELS[issue.category]}
                    </span>
                    {typeof issue.bar === 'number' && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        第 {issue.bar} 小节
                      </span>
                    )}
                    <span className="font-medium">{issue.message}</span>
                  </div>
                  {issue.suggestion && (
                    <p className="mt-1 text-[11px] text-slate-300">
                      建议：{issue.suggestion}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
