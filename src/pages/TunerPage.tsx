import { useCallback, useRef, useState } from 'react';
import { Mic, MicOff, Volume2 } from 'lucide-react';
import type { TuningMode } from '../contracts';
import { UKULELE_STRINGS, useMicEngine } from '../engine/mic';

export function TunerPage() {
  const [tuning, setTuning] = useState<TuningMode>('high-g');
  const [playingStringIdx, setPlayingStringIdx] = useState<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const mic = useMicEngine({ initialConfig: { tuning } });

  const handleToggleTuning = async (next: TuningMode) => {
    setTuning(next);
    await mic.updateConfig({ tuning: next });
  };

  const handleToggleMic = async () => {
    if (mic.status === 'active') {
      mic.stop();
    } else {
      await mic.start({ tuning });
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
  const strings = UKULELE_STRINGS[tuning];

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-50">尤克里里调音器</h1>
          <p className="mt-1 text-xs text-slate-400">
            高精度 MPM 音高检测（±5 cents 准音指示），点击下方琴弦按钮可试听标准参考音。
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

            return (
              <button
                key={spec.name}
                type="button"
                onClick={() => playReferenceTone(spec.frequencyHz, spec.index)}
                className={`flex flex-col items-center rounded-xl border p-3.5 transition ${
                  isDetected && reading.inTune
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                    : isDetected || isPlaying
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700/80 bg-slate-950/70 text-slate-200 hover:border-amber-500/50'
                }`}
              >
                <span className="text-[11px] text-slate-400">
                  第 {4 - spec.index} 弦
                </span>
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
