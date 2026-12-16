import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Mic, MicOff, RotateCcw, Volume2 } from 'lucide-react';
import type { TuningMode } from '../contracts';
import { clampA4Hz, getUkuleleStrings, useMicEngine } from '../engine/mic';
import { getSavedTunerA4Hz, saveTunerA4Hz } from '../storage/practice-db';

const STABLE_IN_TUNE_FRAMES = 3;

export function TunerPage() {
  const [tuning, setTuning] = useState<TuningMode>('high-g');
  const [a4Hz, setA4Hz] = useState<number>(440);
  const [playingStringIdx, setPlayingStringIdx] = useState<number | null>(null);
  const [tunedStrings, setTunedStrings] = useState<Readonly<Record<number, boolean>>>({});
  const inTuneStreakRef = useRef<Record<number, number>>({});
  const audioCtxRef = useRef<AudioContext | null>(null);

  const mic = useMicEngine({ initialConfig: { tuning, a4Hz } });

  const resetTunedProgress = useCallback(() => {
    inTuneStreakRef.current = {};
    setTunedStrings({});
  }, []);

  // Load saved A4 reference pitch on mount
  useEffect(() => {
    let cancelled = false;
    void getSavedTunerA4Hz().then((saved) => {
      if (!cancelled) {
        const clamped = clampA4Hz(saved);
        setA4Hz(clamped);
        void mic.updateConfig({ a4Hz: clamped });
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Count consecutive in-tune frames for the same string.
  useEffect(() => {
    const reading = mic.latestTuner;
    if (
      mic.status !== 'active' ||
      !reading ||
      reading.frequencyHz <= 0 ||
      reading.targetStringIndex === null ||
      !reading.inTune
    ) {
      inTuneStreakRef.current = {};
      return;
    }
    const idx = reading.targetStringIndex;
    const nextStreak = (inTuneStreakRef.current[idx] ?? 0) + 1;
    inTuneStreakRef.current = { [idx]: nextStreak };
    if (nextStreak === STABLE_IN_TUNE_FRAMES) {
      setTunedStrings((prev) => (prev[idx] ? prev : { ...prev, [idx]: true }));
    }
  }, [mic.status, mic.latestTuner]);

  const handleToggleTuning = async (next: TuningMode) => {
    setTuning(next);
    resetTunedProgress();
    await mic.updateConfig({ tuning: next });
  };

  const handleChangeA4 = async (nextHz: number) => {
    const clamped = clampA4Hz(nextHz);
    setA4Hz(clamped);
    resetTunedProgress();
    await Promise.all([
      saveTunerA4Hz(clamped),
      mic.updateConfig({ a4Hz: clamped }),
    ]);
  };

  const handleToggleMic = async () => {
    if (mic.status === 'active') {
      mic.stop();
    } else {
      await mic.start({ tuning, a4Hz });
    }
  };

  const playReferenceTone = useCallback((freqHz: number, index: number) => {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new Ctx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freqHz * 2, now);

    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.18, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.32, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.4);

    osc.connect(gain);
    osc2.connect(g2);
    g2.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + 1.45);
    osc2.stop(now + 1.45);

    setPlayingStringIdx(index);
    window.setTimeout(() => {
      setPlayingStringIdx((cur) => (cur === index ? null : cur));
    }, 900);
  }, []);

  const reading = mic.latestTuner;
  const hasSignal = mic.status === 'active' && reading !== null && reading.frequencyHz > 0;
  const cents = hasSignal ? reading.centsOffset : 0;
  // Map -50..+50 cents to -65..+65 deg needle angle
  const needleAngle = Math.max(-65, Math.min(65, (cents / 50) * 65));
  const strings = useMemo(() => getUkuleleStrings(tuning, a4Hz), [tuning, a4Hz]);
  const allFourTuned =
    Boolean(tunedStrings[0]) &&
    Boolean(tunedStrings[1]) &&
    Boolean(tunedStrings[2]) &&
    Boolean(tunedStrings[3]);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-50">尤克里里调音器</h1>
            <p className="mt-1 text-xs text-slate-400">
              5 帧中位数防抖 MPM 音高检测（±5 cents 准音指示），点击下方琴弦按钮可试听标准参考音。
            </p>
          </div>

          {/* High-G / Low-G Toggle */}
          <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => void handleToggleTuning('high-g')}
              className={`rounded-lg px-3 py-1.5 transition ${
                tuning === 'high-g'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              High-G (标准)
            </button>
            <button
              type="button"
              onClick={() => void handleToggleTuning('low-g')}
              className={`rounded-lg px-3 py-1.5 transition ${
                tuning === 'low-g'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Low-G
            </button>
          </div>
        </div>

        {/* H5 A4 Reference Pitch Calibration (430-450Hz) & Reset */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-400">A4 基准频率：</span>
            <div className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5">
              <button
                type="button"
                aria-label="降低 A4 基准频率"
                disabled={a4Hz <= 430}
                onClick={() => void handleChangeA4(a4Hz - 1)}
                className="rounded-md px-2.5 py-1 font-mono font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-35"
              >
                -
              </button>
              <span
                data-testid="tuner-a4-value"
                className="min-w-[4.5rem] px-2 text-center font-mono font-bold text-amber-300"
              >
                {a4Hz} Hz
              </span>
              <button
                type="button"
                aria-label="升高 A4 基准频率"
                disabled={a4Hz >= 450}
                onClick={() => void handleChangeA4(a4Hz + 1)}
                className="rounded-md px-2.5 py-1 font-mono font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-35"
              >
                +
              </button>
            </div>
            {a4Hz !== 440 && (
              <button
                type="button"
                onClick={() => void handleChangeA4(440)}
                className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 font-semibold text-slate-200 hover:bg-slate-700"
              >
                重置 440Hz
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={resetTunedProgress}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-semibold text-slate-300 hover:border-amber-500/50 hover:text-amber-200"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重新调音
          </button>
        </div>
      </div>

      {/* All 4 Strings Tuned Celebration Banner */}
      {allFourTuned && (
        <div
          data-testid="tuner-all-tuned-banner"
          role="status"
          className="flex items-center justify-center gap-2 rounded-2xl border border-emerald-400/50 bg-emerald-500/15 px-4 py-3 text-sm font-bold text-emerald-200 shadow-lg shadow-emerald-500/10"
        >
          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          <span>🎉 四根弦已全部调准，可以开始弹唱啦！</span>
        </div>
      )}

      {/* Gauge Card */}
      <div className="flex flex-col items-center rounded-2xl border border-slate-800 bg-slate-900/90 p-6">
        {/* Semicircle SVG Cents Meter */}
        <svg viewBox="0 0 280 155" className="w-full max-w-xs overflow-visible">
          {/* Background arc */}
          <path
            d="M 30 140 A 110 110 0 0 1 250 140"
            fill="none"
            stroke="#1e293b"
            strokeWidth="14"
            strokeLinecap="round"
          />
          {/* Green center zone (-5..+5 cents) */}
          <path
            d="M 129 30.5 A 110 110 0 0 1 151 30.5"
            fill="none"
            stroke="#10b981"
            strokeWidth="14"
            strokeLinecap="round"
          />
          {/* Tick labels */}
          <text x="26" y="154" textAnchor="middle" className="fill-slate-500 font-mono text-[10px]">
            -50¢
          </text>
          <text x="140" y="18" textAnchor="middle" className="fill-emerald-400 font-mono text-[11px] font-bold">
            0¢
          </text>
          <text x="254" y="154" textAnchor="middle" className="fill-slate-500 font-mono text-[10px]">
            +50¢
          </text>

          {/* Needle */}
          <g
            transform={`rotate(${needleAngle} 140 140)`}
            style={{ transition: 'transform 80ms ease-out' }}
          >
            <line
              x1="140"
              y1="140"
              x2="140"
              y2="42"
              stroke={hasSignal && reading.inTune ? '#34d399' : '#f59e0b'}
              strokeWidth="4"
              strokeLinecap="round"
            />
            <circle cx="140" cy="140" r="8" fill="#e2e8f0" />
          </g>
        </svg>

        {/* Note & Cents Readout */}
        <div className="mt-2 text-center">
          <div
            className={`text-5xl font-black tracking-tight ${
              hasSignal
                ? reading.inTune
                  ? 'text-emerald-400'
                  : 'text-amber-300'
                : 'text-slate-600'
            }`}
          >
            {hasSignal ? reading.noteName : '--'}
          </div>
          <div className="mt-2 flex items-center justify-center gap-3 font-mono text-sm text-slate-300">
            <span>{hasSignal ? `${reading.frequencyHz.toFixed(1)} Hz` : '0.0 Hz'}</span>
            <span className="text-slate-600">|</span>
            <span
              className={
                hasSignal
                  ? reading.inTune
                    ? 'font-bold text-emerald-400'
                    : 'text-amber-300'
                  : 'text-slate-500'
              }
            >
              {hasSignal
                ? reading.inTune
                  ? '已准音 ✓'
                  : `${cents > 0 ? '+' : ''}${cents.toFixed(1)} cents (${cents > 0 ? '偏高' : '偏低'})`
                : '请拨响琴弦'}
            </span>
          </div>
        </div>

        {/* Mic Start / Stop */}
        <button
          type="button"
          onClick={() => void handleToggleMic()}
          className={`mt-6 inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold transition ${
            mic.status === 'active'
              ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40 hover:bg-rose-500/30'
              : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
          }`}
        >
          {mic.status === 'active' ? (
            <>
              <MicOff className="h-4 w-4" />
              停止调音监听
            </>
          ) : (
            <>
              <Mic className="h-4 w-4" />
              开启麦克风调音
            </>
          )}
        </button>

        {mic.errorMessage && (
          <p className="mt-3 text-center text-xs text-rose-400">{mic.errorMessage}</p>
        )}
      </div>

      {/* 4 Target String Reference Buttons */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">
            四弦标准音试听（4弦 → 1弦）
          </h2>
          <span className="text-xs text-slate-400">点击播放参考音</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {strings.map((spec) => {
            const isDetected = hasSignal && reading.targetStringIndex === spec.index;
            const isPlaying = playingStringIdx === spec.index;
            const isTuned = Boolean(tunedStrings[spec.index]);

            return (
              <button
                key={spec.name}
                type="button"
                data-testid={`tuner-string-${spec.index}`}
                data-tuned={isTuned ? 'true' : 'false'}
                onClick={() => playReferenceTone(spec.frequencyHz, spec.index)}
                className={`flex flex-col items-center rounded-xl border p-3.5 transition ${
                  isTuned || (isDetected && reading.inTune)
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                    : isDetected || isPlaying
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700/80 bg-slate-950/70 text-slate-200 hover:border-amber-500/50'
                }`}
              >
                <div className="flex w-full items-center justify-between text-[11px]">
                  <span className="text-slate-400">第 {4 - spec.index} 弦</span>
                  {isTuned && (
                    <span className="rounded-full bg-emerald-500/30 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200">
                      ✓ 已准
                    </span>
                  )}
                </div>
                <span className="mt-1 text-xl font-extrabold">{spec.name}</span>
                <span className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-slate-400">
                  <Volume2 className="h-3 w-3" />
                  {spec.frequencyHz.toFixed(1)} Hz
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
