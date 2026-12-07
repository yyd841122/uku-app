import { useCallback, useEffect, useMemo, useState } from 'react';
import { Play, Search, Shuffle, Square, Volume2 } from 'lucide-react';
import type { DifficultyLevel, UkuleleVoicing } from '../contracts';
import { CHORDS_DB } from '../data/chords-db';
import { useAudioEngine } from '../engine/audio/useAudioEngine';
import { ChordDiagramSvg } from '../components/ChordDiagramSvg';

export interface ChordsPageProps {
  readonly initialSwitchChords?: readonly string[] | null;
  readonly onClearInitialSwitch?: () => void;
}

export function ChordsPage({
  initialSwitchChords,
  onClearInitialSwitch,
}: ChordsPageProps) {
  const [tab, setTab] = useState<'library' | 'switch'>(
    initialSwitchChords && initialSwitchChords.length >= 2 ? 'switch' : 'library'
  );
  const [search, setSearch] = useState('');
  const [difficulty, setDifficulty] = useState<'all' | DifficultyLevel>('all');
  const [activePreviewId, setActivePreviewId] = useState<string | null>(null);

  // Chord switch trainer state
  const defaultSelected = useMemo(() => {
    const preferred = ['C', 'G', 'Am', 'F'];
    const available = preferred.filter((sym) => CHORDS_DB.some((c) => c.symbol === sym));
    if (available.length >= 2) return available.slice(0, 2);
    return CHORDS_DB.slice(0, Math.min(2, CHORDS_DB.length)).map((c) => c.symbol);
  }, []);

  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(() =>
    initialSwitchChords && initialSwitchChords.length >= 2
      ? [...initialSwitchChords].slice(0, 4)
      : defaultSelected
  );
  const [bpm, setBpm] = useState(72);
  const [beatsPerChord, setBeatsPerChord] = useState<2 | 4>(4);
  const [trainerRunning, setTrainerRunning] = useState(false);
  const [currentChordIdx, setCurrentChordIdx] = useState(0);
  const [currentBeat, setCurrentBeat] = useState(1);

  const audioEngine = useAudioEngine(null);

  useEffect(() => {
    if (initialSwitchChords && initialSwitchChords.length >= 2) {
      setSelectedSymbols([...initialSwitchChords].slice(0, 4));
      setTab('switch');
      onClearInitialSwitch?.();
    }
  }, [initialSwitchChords, onClearInitialSwitch]);

  const previewChord = useCallback(
    (voicing: UkuleleVoicing) => {
      setActivePreviewId(voicing.id);
      void audioEngine.playChordPreview(voicing);
      window.setTimeout(() => {
        setActivePreviewId((cur) => (cur === voicing.id ? null : cur));
      }, 450);
    },
    [audioEngine]
  );

  // Deduplicated list of unique chord symbols for the switch trainer selector
  const uniqueSwitchChords = useMemo(() => {
    const seen = new Set<string>();
    const list: UkuleleVoicing[] = [];
    for (const v of CHORDS_DB) {
      if (!seen.has(v.symbol)) {
        seen.add(v.symbol);
        list.push(v);
      }
    }
    return list;
  }, []);

  const filteredChords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CHORDS_DB.filter((c) => {
      if (difficulty !== 'all' && c.difficulty !== difficulty) return false;
      if (!q) return true;
      return (
        c.symbol.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q)
      );
    });
  }, [search, difficulty]);

  const selectedVoicings = useMemo(() => {
    return selectedSymbols
      .map((sym) => CHORDS_DB.find((c) => c.symbol === sym))
      .filter((v): v is UkuleleVoicing => v !== undefined);
  }, [selectedSymbols]);

  const toggleSwitchChord = (symbol: string) => {
    setSelectedSymbols((prev) => {
      if (prev.includes(symbol)) {
        if (prev.length <= 2) return prev; // Keep at least 2 chords
        return prev.filter((s) => s !== symbol);
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), symbol];
      }
      return [...prev, symbol];
    });
  };

  // Metronome loop for chord switch trainer
  useEffect(() => {
    if (!trainerRunning || selectedVoicings.length === 0) return;

    const beatIntervalMs = Math.round((60 / bpm) * 1000);
    let beatCounter = 0;

    const tick = () => {
      const beatInBar = (beatCounter % beatsPerChord) + 1;
      const chordIdx =
        Math.floor(beatCounter / beatsPerChord) % selectedVoicings.length;

      setCurrentBeat(beatInBar);
      setCurrentChordIdx(chordIdx);

      const isAccent = beatInBar === 1;
      void audioEngine.playMetronomeClick(isAccent);
      if (isAccent) {
        void audioEngine.playChordPreview(selectedVoicings[chordIdx]);
      }

      beatCounter += 1;
    };

    tick();
    const timer = window.setInterval(tick, beatIntervalMs);
    return () => window.clearInterval(timer);
  }, [trainerRunning, bpm, beatsPerChord, selectedVoicings, audioEngine]);

  return (
    <div className="space-y-6">
      {/* Header & Mode Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-50">和弦库与切换专项训练</h1>
          <p className="mt-1 text-xs text-slate-400">
            收录 {CHORDS_DB.length} 个常用尤克里里指型，点击卡片试听和弦，或进入节拍器循环切换训练。
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setTrainerRunning(false);
              setTab('library');
            }}
            className={`rounded-lg px-3.5 py-1.5 transition ${
              tab === 'library'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            常用和弦库 ({CHORDS_DB.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('switch')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 transition ${
              tab === 'switch'
                ? 'bg-amber-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Shuffle className="h-3.5 w-3.5" />
            和弦切换专项训练
          </button>
        </div>
      </div>

      {tab === 'library' ? (
        <>
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选和弦（如 C, Am, G7, Dm）..."
                className="w-full rounded-xl border border-slate-700 bg-slate-900 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              {(
                [
                  ['all', '全部'],
                  ['beginner', '入门'],
                  ['intermediate', '进阶'],
                  ['advanced', '高级'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setDifficulty(key)}
                  className={`rounded-lg px-3 py-2 font-semibold transition ${
                    difficulty === key
                      ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Chord Grid */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredChords.map((voicing) => {
              const isPlaying = activePreviewId === voicing.id;
              return (
                <button
                  key={voicing.id}
                  type="button"
                  onClick={() => previewChord(voicing)}
                  className={`group flex flex-col items-center rounded-2xl border p-3 transition ${
                    isPlaying
                      ? 'border-amber-400 bg-amber-500/15 shadow-lg shadow-amber-500/10'
                      : 'border-slate-800 bg-slate-900/80 hover:border-amber-500/40 hover:bg-slate-900'
                  }`}
                >
                  <ChordDiagramSvg voicing={voicing} size="md" showName />
                  <span className="mt-2 inline-flex items-center gap-1 text-[11px] text-slate-400 group-hover:text-amber-300">
                    <Volume2 className="h-3 w-3" />
                    点击试听
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        /* Chord Switch Trainer */
        <div className="space-y-5">
          {/* Active Trainer Stage */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <div>
                  <label className="block text-xs text-slate-400">
                    节拍速度：<span className="font-mono font-bold text-amber-300">{bpm} BPM</span>
                  </label>
                  <input
                    type="range"
                    min={45}
                    max={140}
                    step={2}
                    value={bpm}
                    onChange={(e) => setBpm(Number(e.target.value))}
                    className="mt-1 w-40 accent-amber-500"
                  />
                </div>

                <div>
                  <span className="block text-xs text-slate-400">每和弦拍数</span>
                  <div className="mt-1 inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
                    {([2, 4] as const).map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setBeatsPerChord(n)}
                        className={`rounded-md px-3 py-1 font-semibold ${
                          beatsPerChord === n
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {n} 拍
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setTrainerRunning((v) => !v)}
                disabled={selectedVoicings.length === 0}
                className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold transition ${
                  trainerRunning
                    ? 'bg-rose-500 text-white hover:bg-rose-400'
                    : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                }`}
              >
                {trainerRunning ? (
                  <>
                    <Square className="h-4 w-4" />
                    停止训练
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" />
                    开始循环切换
                  </>
                )}
              </button>
            </div>

            {/* Beat Countdown Dots */}
            <div className="mt-5 flex items-center justify-center gap-3">
              {Array.from({ length: beatsPerChord }).map((_, idx) => {
                const beatNum = idx + 1;
                const active = trainerRunning && currentBeat === beatNum;
                return (
                  <div
                    key={beatNum}
                    className={`flex h-9 w-9 items-center justify-center rounded-full font-mono text-sm font-bold transition ${
                      active
                        ? beatNum === 1
                          ? 'scale-110 bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/30'
                          : 'scale-105 bg-emerald-400 text-slate-950'
                        : 'bg-slate-800 text-slate-500'
                    }`}
                  >
                    {beatNum}
                  </div>
                );
              })}
            </div>

            {/* Selected Chord Sequence */}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
              {selectedVoicings.map((voicing, idx) => {
                const isCurrent = trainerRunning && currentChordIdx === idx;
                const isNext =
                  trainerRunning &&
                  (currentChordIdx + 1) % selectedVoicings.length === idx;
                return (
                  <div
                    key={`${voicing.symbol}-${idx}`}
                    onClick={() => previewChord(voicing)}
                    className={`cursor-pointer rounded-2xl border p-4 transition ${
                      isCurrent
                        ? 'scale-105 border-amber-400 bg-amber-500/20 shadow-xl shadow-amber-500/20'
                        : isNext
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-slate-800 bg-slate-950/60'
                    }`}
                  >
                    <div className="mb-1 text-center text-[11px] font-semibold">
                      {isCurrent ? (
                        <span className="text-amber-300">当前弹奏</span>
                      ) : isNext ? (
                        <span className="text-emerald-300">下一个准备</span>
                      ) : (
                        <span className="text-slate-500">#{idx + 1}</span>
                      )}
                    </div>
                    <ChordDiagramSvg voicing={voicing} size="md" showName />
                  </div>
                );
              })}
            </div>
          </div>

          {/* Chord Selector Chips (Pick 2-4 Chords) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
            <h2 className="text-sm font-bold text-slate-200">
              选择 2–4 个需要循环切换的和弦（已选：{selectedSymbols.join(' → ')}）
            </h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {uniqueSwitchChords.map((voicing) => {
                const selected = selectedSymbols.includes(voicing.symbol);
                return (
                  <button
                    key={voicing.symbol}
                    type="button"
                    onClick={() => toggleSwitchChord(voicing.symbol)}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      selected
                        ? 'border-amber-400 bg-amber-500 text-slate-950'
                        : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-amber-500/40'
                    }`}
                  >
                    {voicing.symbol}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
