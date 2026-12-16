import { useEffect, useMemo, useState } from 'react';
import {
  AudioWaveform,
  FileText,
  Globe,
  Music,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Trophy,
} from 'lucide-react';
import { AudioUploadPanel } from '../components/AudioUploadPanel';
import { ScoreHealthBadge } from '../components/ScoreHealthBadge';
import type { SongSearchResult, UkuSong } from '../contracts';
import { evaluateScoreHealth } from '../engine/score/score-health';
import { parseChordProToUkuSong } from '../parsers/chordpro-parser';
import { searchSongs } from '../parsers/song-search';
import type { SongMasterySummary } from '../storage/practice-db';

export interface SongsPageProps {
  readonly songs: readonly UkuSong[];
  readonly masteryMap: Readonly<Record<string, SongMasterySummary>>;
  readonly onSelectSong: (song: UkuSong) => void;
  readonly onImportCustomSong: (song: UkuSong) => Promise<void>;
  readonly onDeleteCustomSong: (songId: string) => Promise<void>;
}

const SAMPLE_CHORDPRO = `{title: 小星星弹唱示例}
{artist: 传统儿歌}
{key: C}
{tempo: 100}

{start_of_verse: 主歌 Verse}
[C]一闪一闪[F]亮晶[C]晶
[F]满天都[C]是小[G7]星[C]星
{end_of_verse}

{start_of_chorus: 副歌 Chorus}
[C]挂在天[F]空放光[C]明
[F]好像许[C]多小[G7]眼[C]睛
{end_of_chorus}`;

const DIFFICULTY_LABEL: Readonly<Record<string, { label: string; badge: string }>> = {
  beginner: { label: '入门', badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' },
  intermediate: { label: '进阶', badge: 'bg-amber-500/20 text-amber-300 border-amber-500/30' },
  advanced: { label: '挑战', badge: 'bg-rose-500/20 text-rose-300 border-rose-500/30' },
};

export function SongsPage({
  songs,
  masteryMap,
  onSelectSong,
  onImportCustomSong,
  onDeleteCustomSong,
}: SongsPageProps) {
  const [query, setQuery] = useState('');
  const [styleFilter, setStyleFilter] = useState<'all' | 'strum' | 'fingerstyle'>('all');
  const [results, setResults] = useState<SongSearchResult[]>([]);
  const [showImporter, setShowImporter] = useState(false);
  const [showAudioUploader, setShowAudioUploader] = useState(false);

  const [chordProText, setChordProText] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [customArtist, setCustomArtist] = useState('');
  const [customBpm, setCustomBpm] = useState(100);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void searchSongs(query, [...songs]).then((res) => {
      if (!cancelled) setResults(res);
    });
    return () => {
      cancelled = true;
    };
  }, [query, songs]);

  const handleGenerateSong = async () => {
    if (!chordProText.trim()) {
      setImportError('请先粘贴 ChordPro 或带和弦标记的歌词文本（如 [C]一闪一闪[F]亮晶晶）。');
      return;
    }
    setImportError(null);
    setImporting(true);
    try {
      const parsed = parseChordProToUkuSong(chordProText, {
        title: customTitle.trim() || undefined,
        artist: customArtist.trim() || undefined,
        bpm: Number.isFinite(customBpm) ? Math.min(200, Math.max(50, customBpm)) : 100,
        source: 'chordpro',
      });
      await onImportCustomSong(parsed);
      setChordProText('');
      setCustomTitle('');
      setCustomArtist('');
      setShowImporter(false);
      onSelectSong(parsed);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '曲谱解析失败，请检查文本格式。');
    } finally {
      setImporting(false);
    }
  };

  const handleImportRemoteResult = async (item: SongSearchResult) => {
    const sourceText =
      item.previewChordPro?.trim() ||
      `{title: ${item.title}}\n{artist: ${item.artist}}\n{key: ${item.key ?? 'C'}}\n{tempo: ${item.bpm ?? 100}}\n\n{start_of_verse: Verse}\n[C]${item.title} [G]${item.artist}\n[Am]跟着节奏弹唱 [F]轻松入门\n{end_of_verse}`;
    setImporting(true);
    try {
      const parsed = parseChordProToUkuSong(sourceText, {
        title: item.title,
        artist: item.artist,
        key: item.key,
        bpm: item.bpm ?? 100,
        difficulty: item.difficulty ?? 'beginner',
        source: 'chordpro',
      });
      await onImportCustomSong(parsed);
      onSelectSong(parsed);
    } finally {
      setImporting(false);
    }
  };

  const handlePrefillRemoteResult = (item: SongSearchResult) => {
    setCustomTitle(item.title);
    setCustomArtist(item.artist);
    setCustomBpm(item.bpm ?? 100);
    setChordProText(
      item.previewChordPro?.trim() ||
        `{title: ${item.title}}\n{artist: ${item.artist}}\n[C]请在此粘贴或编辑和弦与歌词 [G]...\n`
    );
    setImportError(null);
    setShowImporter(true);
  };

  const filteredResults = results.filter((item) => {
    if (styleFilter === 'all') return true;
    const itemStyle = item.song?.meta.playStyle ?? 'strum';
    if (styleFilter === 'fingerstyle') {
      return Boolean(item.song) && itemStyle === 'fingerstyle';
    }
    return itemStyle === 'strum';
  });

  const previewHealth = useMemo(() => {
    if (!showImporter || !chordProText.trim()) return null;
    try {
      const parsed = parseChordProToUkuSong(chordProText, {
        title: customTitle.trim() || undefined,
        artist: customArtist.trim() || undefined,
        bpm: customBpm,
      });
      return evaluateScoreHealth(parsed);
    } catch {
      return null;
    }
  }, [showImporter, chordProText, customTitle, customArtist, customBpm]);

  return (
    <div className="space-y-6">
      {/* Top Hero & Search */}
      <div className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-amber-950/30 p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-50">
              选歌与一键成谱
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              浏览内置弹唱曲库，或粘贴 ChordPro / 歌词和弦文本，一键生成可跟弹流水谱。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setShowAudioUploader((v) => !v);
                setShowImporter(false);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-sky-500/20 hover:bg-sky-400"
            >
              <AudioWaveform className="h-4 w-4" />
              {showAudioUploader ? '收起音频扒谱' : '上传音频 AI 扒谱'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowImporter((v) => !v);
                setShowAudioUploader(false);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-amber-500/20 hover:bg-amber-400"
            >
              <Plus className="h-4 w-4" />
              {showImporter ? '收起成谱面板' : '粘贴 ChordPro 一键成谱'}
            </button>
          </div>
        </div>

        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索歌名、艺人或风格..."
            aria-label="搜索曲库"
            className="w-full rounded-xl border border-slate-700/80 bg-slate-950/70 py-2.5 pl-10 pr-4 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
          />
        </div>

        {/* Category Filter Pills */}
        <div
          className="mt-3 flex flex-wrap items-center gap-2"
          role="group"
          aria-label="曲目风格筛选"
        >
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'strum', label: '和弦弹唱' },
              { id: 'fingerstyle', label: '指弹练习' },
            ] as const
          ).map((tab) => {
            const active = styleFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setStyleFilter(tab.id)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? tab.id === 'fingerstyle'
                      ? 'bg-violet-500 text-white shadow-sm shadow-violet-500/30'
                      : 'bg-amber-500 text-slate-950 shadow-sm shadow-amber-500/30'
                    : 'border border-slate-700/80 bg-slate-950/60 text-slate-300 hover:border-slate-600 hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Local Audio Upload -> AI Transcription Panel */}
      {showAudioUploader && (
        <AudioUploadPanel
          onSongReady={async (aiSong) => {
            await onImportCustomSong(aiSong);
            setShowAudioUploader(false);
            onSelectSong(aiSong);
          }}
          onCancel={() => setShowAudioUploader(false)}
        />
      )}

      {/* ChordPro Importer Panel */}
      {showImporter && (
        <section
          aria-label="ChordPro 一键成谱表单"
          className="rounded-2xl border border-amber-500/30 bg-slate-900/90 p-5 shadow-xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-bold text-amber-200">
              <FileText className="h-4 w-4" />
              粘贴 ChordPro / 歌词和弦一键生成曲谱
            </h2>
            <button
              type="button"
              onClick={() => {
                setChordProText(SAMPLE_CHORDPRO);
                setCustomTitle('小星星弹唱示例');
                setCustomArtist('传统儿歌');
                setCustomBpm(100);
                setImportError(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入示例 ChordPro
            </button>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="歌名（留空则自动从文本提取）"
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
            <input
              type="text"
              value={customArtist}
              onChange={(e) => setCustomArtist(e.target.value)}
              placeholder="艺人（选填）"
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
            <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2">
              <span className="text-xs text-slate-400">BPM</span>
              <input
                type="number"
                min={50}
                max={200}
                value={customBpm}
                onChange={(e) => setCustomBpm(Number(e.target.value))}
                className="w-full bg-transparent text-sm text-slate-100 focus:outline-none"
              />
            </div>
          </div>

          <textarea
            rows={7}
            value={chordProText}
            onChange={(e) => setChordProText(e.target.value)}
            placeholder="粘贴 ChordPro（例如 [C]一闪一闪[F]亮晶[C]晶）或带和弦的歌词..."
            className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
          />
          <p className="mt-1.5 text-xs text-slate-400">
            提示：可用 <code className="rounded bg-slate-800 px-1 py-0.5 text-amber-300">|</code> 手动标注歌词节拍对齐，例如{' '}
            <code className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
              [C]一闪|一闪|亮晶|晶
            </code>
            ，留空则自动按拍切分。
          </p>

          {previewHealth && (
            <div className="mt-3" data-testid="chordpro-health-preview">
              <ScoreHealthBadge report={previewHealth} />
            </div>
          )}

          {importError && (
            <p className="mt-2 text-xs font-medium text-rose-400">{importError}</p>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowImporter(false)}
              className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleGenerateSong}
              disabled={importing}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              {importing ? '生成中...' : '生成曲谱并开始跟弹'}
            </button>
          </div>
        </section>
      )}

      {/* Song Grid */}
      {filteredResults.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
          <Music className="mx-auto h-10 w-10 text-slate-600" />
          <p className="mt-3 text-sm text-slate-400">
            没有找到匹配的曲目，试试切换分类或使用上方「粘贴 ChordPro 一键成谱」！
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredResults.map((item) => {
            const song = item.song;
            if (!song) {
              // Remote metadata search result (no local UkuSong yet)
              const diff =
                DIFFICULTY_LABEL[item.difficulty ?? 'beginner'] ??
                DIFFICULTY_LABEL.beginner;
              return (
                <div
                  key={item.id}
                  className="group flex flex-col justify-between rounded-2xl border border-sky-500/30 bg-slate-900/80 p-4 transition hover:border-sky-400/60 hover:bg-slate-900"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-base font-bold text-slate-100 group-hover:text-sky-200">
                          {item.title}
                        </h3>
                        <p className="truncate text-xs text-slate-400">{item.artist}</p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
                        <Globe className="h-3 w-3" />
                        在线元信息
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-300">
                      {item.key && (
                        <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono">
                          调性 {item.key}
                        </span>
                      )}
                      {item.bpm && (
                        <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono">
                          {item.bpm} BPM
                        </span>
                      )}
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${diff.badge}`}
                      >
                        {diff.label}
                      </span>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
                    <button
                      type="button"
                      onClick={() => handlePrefillRemoteResult(item)}
                      className="rounded-xl border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
                    >
                      编辑曲谱
                    </button>
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => void handleImportRemoteResult(item)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      一键生成曲谱
                    </button>
                  </div>
                </div>
              );
            }
            const mastery = masteryMap[song.id];
            const diff = DIFFICULTY_LABEL[song.meta.difficulty] ?? DIFFICULTY_LABEL.beginner;
            const isCustom = song.meta.source !== 'builtin';
            const isAudioAi = song.meta.source === 'audio-ai';
            const hasSeparatedStems = Boolean(
              song.aiMeta?.stemsSeparated ||
                song.tracks.audioStems?.vocalsKey ||
                song.tracks.audioStems?.accompanimentKey ||
                song.tracks.audioStems?.drumsKey ||
                song.tracks.audioStems?.bassKey
            );
            const isFingerstyle = song.meta.playStyle === 'fingerstyle';

            return (
              <div
                key={song.id}
                className="group flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/80 p-4 transition hover:border-amber-500/50 hover:bg-slate-900"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-bold text-slate-100 group-hover:text-amber-200">
                        {song.meta.title}
                      </h3>
                      <p className="truncate text-xs text-slate-400">{song.meta.artist}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                          isFingerstyle
                            ? 'border-violet-500/40 bg-violet-500/20 text-violet-300'
                            : 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {isFingerstyle ? '指弹' : '弹唱'}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${diff.badge}`}
                      >
                        {diff.label}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-300">
                    <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono">
                      调性 {song.meta.key}
                    </span>
                    <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono">
                      {song.meta.bpm} BPM
                    </span>
                    <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono">
                      {song.meta.timeSignature.beatsPerBar}/{song.meta.timeSignature.beatUnit}
                    </span>
                    {isAudioAi ? (
                      <span className="rounded-md bg-sky-500/20 px-2 py-0.5 font-semibold text-sky-300">
                        AI 扒谱
                      </span>
                    ) : (
                      isCustom && (
                        <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-amber-300">
                          自建谱
                        </span>
                      )
                    )}
                    {hasSeparatedStems && (
                      <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                        含分轨
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-3">
                  <div className="flex items-center gap-1.5 text-xs">
                    {mastery ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-300">
                        <Trophy className="h-3.5 w-3.5 text-amber-400" />
                        最高 {mastery.bestScore} 分 · {mastery.attempts} 次
                      </span>
                    ) : (
                      <span className="text-slate-500">尚未练习</span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isCustom && (
                      <button
                        type="button"
                        onClick={() => void onDeleteCustomSong(song.id)}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                        aria-label={`删除自建曲谱 ${song.meta.title}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onSelectSong(song)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/90 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                    >
                      <Play className="h-3.5 w-3.5" />
                      开始跟弹
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
