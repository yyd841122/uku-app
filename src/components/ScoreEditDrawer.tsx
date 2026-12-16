import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Search,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { UkuSong, UkuleleVoicing } from '../contracts';
import {
  COMMON_CHORD_SYMBOLS,
  getChordVoicing,
  getEnharmonicSymbol,
  getUniqueChordSymbols,
} from '../data/chords-db';
import { getSongTabEvents } from '../data/tab-utils';
import {
  computeMidiForStringFret,
  deleteTabEvent,
  editChordEvent,
  editTabNote,
  getTabEventNudgeLimits,
  nudgeTabEventBeat,
} from '../engine/score/score-editor';
import { ChordDiagramSvg } from './ChordDiagramSvg';

export type ScoreEditSelection =
  | { readonly kind: 'tab'; readonly eventId: string; readonly noteIndex: number }
  | { readonly kind: 'chord'; readonly eventId: string };

export interface ScoreEditDrawerProps {
  readonly song: UkuSong;
  readonly selection: ScoreEditSelection | null;
  readonly onApplySong: (
    nextSong: UkuSong,
    nextSelection?: ScoreEditSelection | null
  ) => void;
  readonly onPreviewNote: (
    midi: number,
    stringIndex?: 0 | 1 | 2 | 3
  ) => Promise<void> | void;
  readonly onPreviewChord: (voicing: UkuleleVoicing) => Promise<void> | void;
  readonly onClose: () => void;
}

const STRING_BUTTONS: readonly {
  readonly index: 0 | 1 | 2 | 3;
  readonly label: string;
}[] = [
  { index: 0, label: '④G弦' },
  { index: 1, label: '③C弦' },
  { index: 2, label: '②E弦' },
  { index: 3, label: '①A弦' },
];

export function ScoreEditDrawer({
  song,
  selection,
  onApplySong,
  onPreviewNote,
  onPreviewChord,
  onClose,
}: ScoreEditDrawerProps) {
  const [error, setError] = useState<string | null>(null);
  const [chordQuery, setChordQuery] = useState('');

  useEffect(() => {
    setError(null);
    setChordQuery('');
  }, [selection?.kind, selection?.eventId, selection?.kind === 'tab' ? selection.noteIndex : -1]);

  // Materialize tabEvents if editing a song whose tab events are derived from chords
  const songWithTabEvents = useMemo<UkuSong>(() => {
    if (song.tabEvents && song.tabEvents.length > 0) return song;
    return { ...song, tabEvents: getSongTabEvents(song) };
  }, [song]);

  const allUniqueSymbols = useMemo(() => getUniqueChordSymbols(), []);

  const filteredChordSymbols = useMemo(() => {
    const q = chordQuery.trim();
    if (!q) return COMMON_CHORD_SYMBOLS;
    const qLower = q.toLowerCase();
    const enh = getEnharmonicSymbol(q)?.toLowerCase() ?? null;
    const matches: string[] = [];
    for (const sym of allUniqueSymbols) {
      const sl = sym.toLowerCase();
      if (sl.includes(qLower) || (enh && sl.includes(enh))) {
        matches.push(sym);
        if (matches.length >= 32) break;
      }
    }
    return matches;
  }, [chordQuery, allUniqueSymbols]);

  if (!selection) return null;

  if (selection.kind === 'tab') {
    const tabEvent = (songWithTabEvents.tabEvents ?? []).find(
      (e) => e.id === selection.eventId
    );
    const note = tabEvent?.notes[selection.noteIndex];
    if (!tabEvent || !note) {
      return null;
    }

    const nudgeLimits = getTabEventNudgeLimits(songWithTabEvents, tabEvent.id);
    const tuning = song.meta.tuning ?? 'high-g';

    const applyTabPatch = (patch: {
      stringIndex?: 0 | 1 | 2 | 3;
      fret?: number;
      remove?: boolean;
    }) => {
      const res = editTabNote(
        songWithTabEvents,
        tabEvent.id,
        selection.noteIndex,
        patch
      );
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError(null);
      if (patch.remove) {
        const updatedEv = (res.song.tabEvents ?? []).find(
          (e) => e.id === tabEvent.id
        );
        onApplySong(
          res.song,
          updatedEv
            ? {
                kind: 'tab',
                eventId: tabEvent.id,
                noteIndex: Math.min(
                  selection.noteIndex,
                  updatedEv.notes.length - 1
                ),
              }
            : null
        );
      } else {
        const nextStr = patch.stringIndex ?? note.stringIndex;
        const nextFret = patch.fret ?? note.fret;
        if (nextFret >= 0) {
          void onPreviewNote(
            computeMidiForStringFret(nextStr, nextFret, tuning),
            nextStr
          );
        }
        onApplySong(res.song, selection);
      }
    };

    const handleNudge = (deltaBeats: number) => {
      const res = nudgeTabEventBeat(songWithTabEvents, tabEvent.id, deltaBeats);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError(null);
      onApplySong(res.song, selection);
    };

    const handleDeleteWholeEvent = () => {
      const res = deleteTabEvent(songWithTabEvents, tabEvent.id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError(null);
      onApplySong(res.song, null);
    };

    return (
      <section
        data-testid="score-edit-drawer"
        aria-label="四线谱点音微调面板"
        className="rounded-2xl border border-amber-500/45 bg-slate-900/95 p-4 shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 font-bold text-amber-300">
              点音微调 · 四线谱
            </span>
            <span className="font-mono text-slate-300">
              第 {tabEvent.bar} 小节 · 第 {tabEvent.beat} 拍（时值{' '}
              {tabEvent.durationBeats} 拍）
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭微调面板"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {/* String Selector */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-semibold text-slate-400">选择琴弦</div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              {STRING_BUTTONS.map((s) => (
                <button
                  key={s.index}
                  type="button"
                  aria-pressed={note.stringIndex === s.index}
                  onClick={() => applyTabPatch({ stringIndex: s.index })}
                  className={`rounded-lg px-2 py-1.5 text-xs font-bold transition ${
                    note.stringIndex === s.index
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* Fret Stepper */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] font-semibold text-slate-400">品位调节（0–18）</div>
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                aria-label="降低品位"
                disabled={note.fret <= -1}
                onClick={() => applyTabPatch({ fret: Math.max(-1, note.fret - 1) })}
                className="rounded-lg bg-slate-800 px-2.5 py-1.5 font-mono text-xs font-bold text-slate-100 hover:bg-slate-700 disabled:opacity-35"
              >
                -
              </button>
              <span
                data-testid="edit-drawer-fret-value"
                className="min-w-[4rem] text-center font-mono text-sm font-extrabold text-amber-300"
              >
                {note.fret < 0 ? '闷音 ×' : note.fret === 0 ? '空弦 0' : `${note.fret} 品`}
              </span>
              <button
                type="button"
                aria-label="升高品位"
                disabled={note.fret >= 18}
                onClick={() => applyTabPatch({ fret: Math.min(18, note.fret + 1) })}
                className="rounded-lg bg-slate-800 px-2.5 py-1.5 font-mono text-xs font-bold text-slate-100 hover:bg-slate-700 disabled:opacity-35"
              >
                +
              </button>
            </div>
            <div className="mt-2 flex gap-1.5">
              <button
                type="button"
                onClick={() => applyTabPatch({ fret: 0 })}
                className="flex-1 rounded-md border border-slate-700 bg-slate-900 py-1 text-[11px] font-semibold text-slate-300 hover:border-amber-500/50"
              >
                空弦 0
              </button>
              <button
                type="button"
                onClick={() => applyTabPatch({ fret: -1 })}
                className="flex-1 rounded-md border border-slate-700 bg-slate-900 py-1 text-[11px] font-semibold text-slate-300 hover:border-amber-500/50"
              >
                闷音 ×
              </button>
            </div>
          </div>

          {/* Beat Nudge + Preview + Delete */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div>
              <div className="text-[11px] font-semibold text-slate-400">
                小节内拍位微移（保持拍长闭合）
              </div>
              <div className="mt-2 flex gap-1.5">
                <button
                  type="button"
                  disabled={!nudgeLimits.canNudgeLeft}
                  onClick={() => handleNudge(-0.25)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-800 px-2 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-35"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  -0.25拍
                </button>
                <button
                  type="button"
                  disabled={!nudgeLimits.canNudgeRight}
                  onClick={() => handleNudge(0.25)}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-800 px-2 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-35"
                >
                  +0.25拍
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={note.fret < 0}
                onClick={() =>
                  void onPreviewNote(
                    computeMidiForStringFret(note.stringIndex, note.fret, tuning),
                    note.stringIndex
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-35"
              >
                <Volume2 className="h-3.5 w-3.5" />
                试听
              </button>
              <button
                type="button"
                onClick={() => applyTabPatch({ remove: true })}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删此音
              </button>
              {tabEvent.notes.length > 1 && (
                <button
                  type="button"
                  onClick={handleDeleteWholeEvent}
                  className="rounded-lg border border-rose-500/30 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20"
                >
                  删整组
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            data-testid="score-edit-error"
            className="mt-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300"
          >
            {error}
          </p>
        )}
      </section>
    );
  }

  // Chord event editor
  const chordEvent = song.chords.find((c) => c.id === selection.eventId);
  if (!chordEvent) return null;

  const currentVoicing = getChordVoicing(chordEvent.symbol);

  const handleSelectChord = (symbol: string) => {
    const res = editChordEvent(song, chordEvent.id, { symbol });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    const v = getChordVoicing(symbol);
    if (v) {
      void onPreviewChord(v);
    }
    onApplySong(res.song, selection);
  };

  const handleDeleteChord = () => {
    const res = editChordEvent(song, chordEvent.id, { remove: true });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    onApplySong(res.song, null);
  };

  return (
    <section
      data-testid="score-edit-drawer"
      aria-label="和弦事件微调面板"
      className="rounded-2xl border border-amber-500/45 bg-slate-900/95 p-4 shadow-2xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 font-bold text-amber-300">
            点音微调 · 和弦替换
          </span>
          <span className="font-mono text-slate-300">
            第 {chordEvent.bar} 小节 · 第 {chordEvent.beat} 拍 · 当前：
            <strong className="text-amber-200">{chordEvent.symbol}</strong>
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭微调面板"
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-3 sm:flex-row">
        {/* Current chord diagram preview & actions */}
        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-slate-950/70 p-3 sm:w-40">
          {currentVoicing ? (
            <ChordDiagramSvg voicing={currentVoicing} size="sm" />
          ) : (
            <span className="py-6 font-mono text-lg font-bold text-amber-300">
              {chordEvent.symbol}
            </span>
          )}
          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              disabled={!currentVoicing}
              onClick={() => currentVoicing && void onPreviewChord(currentVoicing)}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-35"
            >
              <Volume2 className="h-3 w-3" />
              试听
            </button>
            <button
              type="button"
              onClick={handleDeleteChord}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
            >
              <Trash2 className="h-3 w-3" />
              删除
            </button>
          </div>
        </div>

        {/* 552-chord searchable picker */}
        <div className="flex-1 space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="搜索替换和弦"
              value={chordQuery}
              onChange={(e) => setChordQuery(e.target.value)}
              placeholder="搜索 552 和弦（如 G7, F#m, Bbmaj7）..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
            {filteredChordSymbols.map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() => handleSelectChord(sym)}
                className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-bold transition ${
                  sym === chordEvent.symbol
                    ? 'border-amber-400 bg-amber-500 text-slate-950'
                    : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-amber-400/60'
                }`}
              >
                {sym}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          data-testid="score-edit-error"
          className="mt-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300"
        >
          {error}
        </p>
      )}
    </section>
  );
}
