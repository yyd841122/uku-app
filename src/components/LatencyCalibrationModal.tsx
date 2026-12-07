import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Hand, Mic, RotateCcw, X } from 'lucide-react';
import type { CalibrationResult, IMicEngine } from '../contracts';
import { LatencyCalibrator } from '../engine/mic/latency-calibrator';

export interface LatencyCalibrationModalProps {
  readonly open: boolean;
  readonly currentOffsetMs: number;
  readonly micEngine: IMicEngine;
  readonly playMetronomeClick: (accent?: boolean) => Promise<void>;
  readonly onComplete: (result: CalibrationResult) => void;
  readonly onClose: () => void;
}

const TOTAL_BEATS = 4;
const BEAT_INTERVAL_MS = 750; // 80 BPM

export function LatencyCalibrationModal({
  open,
  currentOffsetMs,
  micEngine,
  playMetronomeClick,
  onComplete,
  onClose,
}: LatencyCalibrationModalProps) {
  const [phase, setPhase] = useState<'ready' | 'running' | 'done'>('ready');
  const [activeBeat, setActiveBeat] = useState<number>(-1);
  const [capturedCount, setCapturedCount] = useState(0);
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [manualOffset, setManualOffset] = useState<number>(currentOffsetMs);

  const calibratorRef = useRef(new LatencyCalibrator());
  const timersRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => {
    setManualOffset(currentOffsetMs);
  }, [currentOffsetMs]);

  useEffect(() => {
    if (!open) {
      clearTimers();
      setPhase('ready');
      setActiveBeat(-1);
      setCapturedCount(0);
      setResult(null);
    }
  }, [open, clearTimers]);

  // Listen to microphone strum/clap onsets while running
  useEffect(() => {
    if (!open || phase !== 'running') return;
    const unsub = micEngine.onStrumOnset(() => {
      const pair = calibratorRef.current.recordOnset(performance.now());
      if (pair) {
        setCapturedCount(calibratorRef.current.getPairs().length);
      }
    });
    return unsub;
  }, [open, phase, micEngine]);

  const handleManualTap = useCallback(() => {
    if (phase !== 'running') return;
    const pair = calibratorRef.current.recordOnset(performance.now());
    if (pair) {
      setCapturedCount(calibratorRef.current.getPairs().length);
    }
  }, [phase]);

  // Allow Spacebar tap during calibration
  useEffect(() => {
    if (!open || phase !== 'running') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        handleManualTap();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, phase, handleManualTap]);

  const startCalibration = useCallback(async () => {
    clearTimers();
    calibratorRef.current.reset();
    setCapturedCount(0);
    setResult(null);
    setPhase('running');

    if (micEngine.status !== 'active') {
      // Try activating mic quietly; if user denies or no mic, manual tap still works
      void micEngine.start().catch(() => {});
    }

    for (let i = 0; i < TOTAL_BEATS; i++) {
      const id = window.setTimeout(() => {
        setActiveBeat(i);
        calibratorRef.current.recordBeat(performance.now());
        void playMetronomeClick(i === 0);
      }, 400 + i * BEAT_INTERVAL_MS);
      timersRef.current.push(id);
    }

    const finishId = window.setTimeout(() => {
      const computed = calibratorRef.current.computeResult();
      setActiveBeat(-1);
      setResult(computed);
      setManualOffset(computed.offsetMs);
      setPhase('done');
    }, 400 + TOTAL_BEATS * BEAT_INTERVAL_MS + 450);
    timersRef.current.push(finishId);
  }, [clearTimers, micEngine, playMetronomeClick]);

  const handleApply = () => {
    const finalResult: CalibrationResult = result
      ? { ...result, offsetMs: manualOffset }
      : {
          offsetMs: manualOffset,
          samplesMs: [manualOffset],
          confidence: 0.9,
          completedAt: new Date().toISOString(),
        };
    onComplete(finalResult);
    onClose();
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="延迟校准向导"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-amber-200">4 拍音频延迟校准</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            aria-label="关闭校准弹窗"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mt-2 text-sm text-slate-300">
          跟着 4 声节拍器轻拍琴身、击掌或点击下方按钮（也可按空格键），系统将自动计算并补偿扬声器与麦克风之间的往返延迟。
        </p>

        {/* 4 Beat Dots */}
        <div className="my-6 flex items-center justify-center gap-4">
          {Array.from({ length: TOTAL_BEATS }).map((_, idx) => {
            const isActive = activeBeat === idx;
            const isPast = activeBeat > idx || phase === 'done';
            return (
              <div
                key={idx}
                className={`flex h-12 w-12 items-center justify-center rounded-full border-2 text-sm font-bold transition-all ${
                  isActive
                    ? 'scale-110 border-amber-400 bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/30'
                    : isPast
                      ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                      : 'border-slate-700 bg-slate-800 text-slate-400'
                }`}
              >
                {idx + 1}
              </div>
            );
          })}
        </div>

        {phase === 'running' && (
          <div className="mb-4 flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={handleManualTap}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-base font-bold text-slate-950 active:scale-95"
            >
              <Hand className="h-5 w-5" />
              随拍点击这里（或直接击掌/拍琴身）
            </button>
            <span className="text-xs text-slate-400">
              已采集有效节拍样本：{capturedCount} / {TOTAL_BEATS}
            </span>
          </div>
        )}

        {phase === 'done' && result && (
          <div className="mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
            <div className="flex items-center gap-2 text-emerald-300">
              <CheckCircle2 className="h-5 w-5" />
              <span className="font-semibold">
                {result.samplesMs.length > 0
                  ? `测得建议延迟补偿：${result.offsetMs} ms`
                  : '未检测到击掌信号，可重试或手动微调'}
              </span>
            </div>
            {result.samplesMs.length > 0 && (
              <p className="mt-1 text-xs text-slate-300">
                有效样本：{result.samplesMs.join('ms, ')}ms（可信度{' '}
                {Math.round(result.confidence * 100)}%）
              </p>
            )}
          </div>
        )}

        {/* Fine-tune slider */}
        <div className="mb-5 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="flex items-center justify-between text-xs text-slate-300">
            <span>手动微调补偿值</span>
            <span className="font-mono font-semibold text-amber-300">{manualOffset} ms</span>
          </div>
          <input
            type="range"
            min={0}
            max={300}
            step={5}
            value={manualOffset}
            onChange={(e) => setManualOffset(Number(e.target.value))}
            className="mt-2 w-full accent-amber-500"
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={startCalibration}
            disabled={phase === 'running'}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-100 hover:bg-slate-700 disabled:opacity-50"
          >
            {phase === 'done' ? (
              <>
                <RotateCcw className="h-4 w-4" />
                重新校准
              </>
            ) : (
              <>
                <Mic className="h-4 w-4 text-amber-400" />
                开始 4 拍校准
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleApply}
            disabled={phase === 'running'}
            className="flex-1 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            保存补偿值 ({manualOffset}ms)
          </button>
        </div>
      </div>
    </div>
  );
}
