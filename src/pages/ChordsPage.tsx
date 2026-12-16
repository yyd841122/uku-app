import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Lightbulb, Play, Search, Shuffle, Square, Volume2 } from 'lucide-react';
import type { DifficultyLevel, UkuleleVoicing } from '../contracts';
import {
  CHORD_SYMBOL_COUNT,
  CHORDS_DB,
  COMMON_CHORD_SYMBOLS,
  getAllVoicingsForSymbol,
  getChordVoicing,
  getEnharmonicSymbol,
  getUniqueChordSymbols,
} from '../data/chords-db';
import { getChordTip } from '../data/chord-tips';
import { useAudioEngine } from '../engine/audio/useAudioEngine';
import { ChordDiagramSvg } from '../components/ChordDiagramSvg';

const PAGE_SIZE = 60;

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
  const [libraryScope, setLibraryScope] = useState<'common' | 'all'>('common');
  const [search, setSearch] = useState('');
  const [difficulty, setDifficulty] = useState<'all' | DifficultyLevel>('all');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [voicingIndexBySymbol, setVoicingIndexBySymbol] = useState<Record<string, number>>({});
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

  // Deduplicated list of common chord symbols (+ any selected) for the switch trainer selector
  const uniqueSwitchChords = useMemo(() => {
    const symbols = Array.from(new Set([...COMMON_CHORD_SYMBOLS, ...selectedSymbols]));
    return symbols
      .map((sym) => getChordVoicing(sym))
      .filter((v): v is UkuleleVoicing => v !== undefined);
  }, [selectedSymbols]);

  const allUniqueSymbols = useMemo(() => getUniqueChordSymbols(), []);

  // Reset pagination when filters change
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [libraryScope, search, difficulty]);

  // Group by unique chord symbol so 552+ chords never stall SVG rendering
  const filteredChordGroups = useMemo(() => {
    const qRaw = search.trim();
    const q = qRaw.toLowerCase();
    const enhQ = qRaw ? getEnharmonicSymbol(qRaw)?.toLowerCase() ?? null : null;
    // When user types a search query, search across ALL 552 chords automatically
    const sourceSymbols = q || libraryScope === 'all' ? allUniqueSymbols : COMMON_CHORD_SYMBOLS;

    const groups: { readonly symbol: string; readonly voicings: readonly UkuleleVoicing[] }[] = [];
    for (const sym of sourceSymbols) {
      const voicings = getAllVoicingsForSymbol(sym);
      if (voicings.length === 0) continue;
      if (difficulty !== 'all' && !voicings.some((v) => v.difficulty === difficulty)) {
        continue;
      }
      if (q) {
        const symLower = sym.toLowerCase();
        const nameLower = voicings[0].name.toLowerCase();
        const matches =
          symLower.includes(q) ||
          nameLower.includes(q) ||
          (enhQ !== null && symLower.includes(enhQ));
        if (!matches) continue;
      }
      groups.push({ symbol: sym, voicings });
    }
    return groups;
  }, [libraryScope, search, difficulty, allUniqueSymbols]);

  const visibleChordGroups = useMemo(
    () => filteredChordGroups.slice(0, visibleLimit),
    [filteredChordGroups, visibleLimit]
  );

  const selectedVoicings = useMemo(() => {
    return selectedSymbols
      .map((sym) => getChordVoicing(sym))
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
            收录 {CHORD_SYMBOL_COUNT} 种和弦 / {CHORDS_DB.length} 个指型把位（含 25 个常用和弦避坑口诀），点击卡片试听扫弦或进入切换训练。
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
            和弦全库 ({CHORD_SYMBOL_COUNT})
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
          {/* Scope + Filter Bar */}
          <div className="flex flex-wrap items-center gap-3">
            <div
              className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-1 text-xs font-semibold"
              role="group"
              aria-label="和弦库范围切换"
            >
              <button
                type="button"
                aria-pressed={libraryScope === 'common'}
                onClick={() => setLibraryScope('common')}
                className={`rounded-lg px-3 py-1.5 transition ${
                  libraryScope === 'common'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                常用 {COMMON_CHORD_SYMBOLS.length} 和弦
              </button>
              <button
                type="button"
                aria-pressed={libraryScope === 'all'}
                onClick={() => setLibraryScope('all')}
                className={`rounded-lg px-3 py-1.5 transition ${
                  libraryScope === 'all'
                    ? 'bg-sky-400 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                全部 {CHORD_SYMBOL_COUNT} 和弦
              </button>
            </div>

            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="搜索和弦"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索任意和弦（支持等音，如 C, F#m, Gbm, Bbmaj7）..."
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

          {/* Chord Grid (Grouped by unique symbol with multi-voicing switcher + tips) */}
          <div
            data-testid="chords-grid"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4"
          >
            {visibleChordGroups.map(({ symbol, voicings }) => {
              const curIdx = (voicingIndexBySymbol[symbol] ?? 0) % voicings.length;
              const voicing = voicings[curIdx]!;
              const isPlaying = activePreviewId === voicing.id;
              const tip = getChordTip(symbol, voicing);

              return (
                <div
                  key={symbol}
                  data-testid={`chord-card-${symbol}`}
                  className={`flex flex-col justify-between rounded-2xl border p-3.5 transition ${
                    isPlaying
                      ? 'border-amber-400 bg-amber-500/15 shadow-lg shadow-amber-500/10'
                      : 'border-slate-800 bg-slate-900/80 hover:border-amber-500/40 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex flex-col items-center">
                    <button
                      type="button"
                      onClick={() => previewChord(voicing)}
                      className="group flex flex-col items-center focus:outline-none"
                    >
                      <ChordDiagramSvg voicing={voicing} size="md" showName />
                      <span className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-slate-400 group-hover:text-amber-300">
                        <Volume2 className="h-3 w-3" />
                        点击试听
                      </span>
                    </button>

                    {voicings.length > 1 && (
                      <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 py-0.5 text-[11px] text-slate-300">
                        <button
                          type="button"
                          aria-label={`${symbol} 上一个指型`}
                          onClick={() =>
                            setVoicingIndexBySymbol((prev) => ({
                              ...prev,
                              [symbol]: (curIdx - 1 + voicings.length) % voicings.length,
                            }))
                          }
                          className="rounded p-0.5 hover:bg-slate-800 hover:text-amber-300"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <span className="font-mono font-semibold">
                          把位 {curIdx + 1}/{voicings.length}
                        </span>
                        <button
                          type="button"
                          aria-label={`${symbol} 下一个指型`}
                          onClick={() =>
                            setVoicingIndexBySymbol((prev) => ({
                              ...prev,
                              [symbol]: (curIdx + 1) % voicings.length,
                            }))
                          }
                          className="rounded p-0.5 hover:bg-slate-800 hover:text-amber-300"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Plain-Chinese Fingering & Mute-Pitfall Tip */}
                  <div className="mt-3 space-y-1 rounded-xl border border-slate-800/90 bg-slate-950/65 p-2.5 text-[11px] leading-relaxed">
                    <p className="text-slate-300">
                      <span className="font-semibold text-sky-300">按法：</span>
                      {tip.howTo}
                    </p>
                    <p className="text-amber-200/90">
                      <span className="inline-flex items-center gap-0.5 font-semibold text-amber-400">
                        <Lightbulb className="h-3 w-3" />
                        避坑：
                      </span>
                      {tip.pitfall}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {filteredChordGroups.length > visibleChordGroups.length && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                className="rounded-xl border border-slate-700 bg-slate-900 px-5 py-2 text-xs font-bold text-amber-300 hover:border-amber-500/60 hover:bg-slate-800"
              >
                加载更多（剩余 {filteredChordGroups.length - visibleChordGroups.length} 个和弦）
              </button>
            </div>
          )}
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
