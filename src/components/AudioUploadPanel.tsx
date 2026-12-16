import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AudioWaveform,
  CheckCircle2,
  Cpu,
  FileAudio,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  Upload,
  WifiOff,
} from 'lucide-react';
import type {
  BeatPoint,
  ChordEvent,
  LyricBeatEvent,
  PlayStyle,
  SidecarHealth,
  SongSection,
  TabEvent,
  TranscriptionProgress,
  TranscriptionResult,
  UkuSong,
} from '../contracts';
import { HybridTranscriptionService } from '../engine/transcription';
import { evaluateScoreHealth } from '../engine/score/score-health';
import { deleteSongAudioStems } from '../storage/practice-db';
import { ScoreHealthBadge } from './ScoreHealthBadge';

export interface AudioUploadPanelProps {
  readonly onSongReady: (song: UkuSong) => Promise<void>;
  readonly onCancel: () => void;
  /** Optional injected service for unit testing. */
  readonly transcriptionService?: HybridTranscriptionService;
}

const SUPPORTED_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac']);
const MAX_AUDIO_FILE_BYTES = 100 * 1024 * 1024; // 100 MB

export function validateAudioFile(file: File): string | null {
  const lower = file.name.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    return `不支持的音频格式（${ext || '未知'}），请上传 .mp3 / .wav / .m4a / .ogg / .flac 文件。`;
  }
  if (file.size <= 0) {
    return '所选音频文件为空，请选择有效的音频文件。';
  }
  if (file.size > MAX_AUDIO_FILE_BYTES) {
    return '音频文件超过 100MB 限制，请压缩或裁剪后再上传。';
  }
  return null;
}

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').trim();
}

/**
 * Applies half-time (0.5x) or double-time (2x) BPM correction during Pre-Save Review.
 * Preserves immutable real-world `timeSec` / `durationSec` so audio stems remain
 * 100% locked in sync while recomputing musical `beatGrid`, `sections`, `chords`,
 * `tabEvents`, and `lyrics` bar/beat coordinates.
 */
export function scaleSongBpm(song: UkuSong, multiplier: 0.5 | 2): UkuSong {
  const nextBpm = Math.round(Math.min(240, Math.max(40, song.meta.bpm * multiplier)));
  if (nextBpm === song.meta.bpm) return song;

  const beatsPerBar = Math.max(1, song.meta.timeSignature.beatsPerBar || 4);
  const secPerBeat = 60 / nextBpm;
  const phaseSec = song.beatGrid[0]?.timeSec ?? 0;
  const durationSec = Math.max(
    phaseSec + secPerBeat,
    song.meta.durationSec || phaseSec + secPerBeat * beatsPerBar
  );

  const totalBeats = Math.max(
    beatsPerBar,
    Math.ceil(Math.max(0, durationSec - phaseSec) / secPerBeat) + 1
  );
  const beatGrid: BeatPoint[] = [];
  for (let i = 0; i < totalBeats; i++) {
    const timeSec = Math.round((phaseSec + i * secPerBeat) * 1000) / 1000;
    if (timeSec > durationSec + 0.01) break;
    const bar = Math.floor(i / beatsPerBar) + 1;
    const beat = (i % beatsPerBar) + 1;
    beatGrid.push({
      bar,
      beat,
      timeSec,
      isDownbeat: beat === 1,
    });
  }

  const timeToBarBeat = (timeSec: number): { bar: number; beat: number } => {
    const totalBeatIdx = Math.max(0, (timeSec - phaseSec) / secPerBeat);
    const bar = Math.floor(totalBeatIdx / beatsPerBar) + 1;
    const beatRaw = (totalBeatIdx % beatsPerBar) + 1;
    const beat = Math.round(beatRaw * 4) / 4;
    if (beat > beatsPerBar) {
      return { bar: bar + 1, beat: 1 };
    }
    return { bar, beat };
  };

  const secToBeats = (sec: number): number => {
    const raw = Math.max(0.25, sec / secPerBeat);
    return Math.round(raw * 4) / 4;
  };

  const chords: ChordEvent[] = song.chords.map((ch) => {
    const pos = timeToBarBeat(ch.timeSec);
    return {
      ...ch,
      bar: pos.bar,
      beat: pos.beat,
      durationBeats: secToBeats(ch.durationSec),
    };
  });

  const tabEvents: TabEvent[] | undefined = song.tabEvents?.map((ev) => {
    const pos = timeToBarBeat(ev.timeSec);
    return {
      ...ev,
      bar: pos.bar,
      beat: pos.beat,
      durationBeats: secToBeats(ev.durationSec),
    };
  });

  const lyrics: LyricBeatEvent[] | undefined = song.lyrics?.map((l) => {
    const pos = timeToBarBeat(l.timeSec);
    return {
      ...l,
      bar: pos.bar,
      beat: pos.beat,
      durationBeats: secToBeats(l.durationSec),
    };
  });

  const maxBar = Math.max(1, beatGrid[beatGrid.length - 1]?.bar ?? 1);
  const sections: SongSection[] = song.sections.map((sec) => {
    const startBar = timeToBarBeat(sec.startTimeSec).bar;
    const endBar = Math.min(
      maxBar,
      Math.max(startBar, timeToBarBeat(Math.max(sec.startTimeSec, sec.endTimeSec - 0.01)).bar)
    );
    return {
      ...sec,
      startBar,
      endBar,
    };
  });

  return {
    ...song,
    meta: {
      ...song.meta,
      bpm: nextBpm,
    },
    sections,
    beatGrid,
    chords,
    ...(tabEvents ? { tabEvents } : {}),
    ...(lyrics ? { lyrics } : {}),
  };
}

export function AudioUploadPanel({
  onSongReady,
  onCancel,
  transcriptionService,
}: AudioUploadPanelProps) {
  const service = useMemo(
    () => transcriptionService ?? new HybridTranscriptionService(),
    [transcriptionService]
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [health, setHealth] = useState<SidecarHealth | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  // Transcription options
  const [playStyle, setPlayStyle] = useState<PlayStyle>('strum');
  const [separateStems, setSeparateStems] = useState(true);
  const [alignLyrics, setAlignLyrics] = useState(true);

  // Run state
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<TranscriptionProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Pre-Save Review state
  const [result, setResult] = useState<TranscriptionResult | null>(null);
  const [reviewedSong, setReviewedSong] = useState<UkuSong | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void service.checkSidecarHealth().then((h) => {
      if (!cancelled) setHealth(h);
    });
    return () => {
      cancelled = true;
    };
  }, [service]);

  const handleSelectFile = (file: File | null) => {
    if (!file) return;
    const err = validateAudioFile(file);
    if (err) {
      setError(err);
      setSelectedFile(null);
      return;
    }
    setError(null);
    setSelectedFile(file);
    setResult(null);
    setReviewedSong(null);
    setProgress(null);
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    handleSelectFile(e.target.files?.[0] ?? null);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    handleSelectFile(e.dataTransfer.files?.[0] ?? null);
  };

  const handleStartTranscription = async () => {
    if (!selectedFile) {
      setError('请先选择一个本地音频文件。');
      return;
    }
    setError(null);
    setRunning(true);
    setProgress({
      stage: 'uploading',
      percent: 5,
      message: '正在准备音频文件...',
    });

    try {
      const res = await service.transcribe(
        selectedFile,
        {
          title: stripExtension(selectedFile.name),
          playStyle,
          separateStems,
          alignLyrics,
          mode: 'auto',
        },
        (p) => setProgress(p)
      );
      setResult(res);
      setReviewedSong(res.song);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : '音频 AI 扒谱失败，请检查文件或重试。'
      );
    } finally {
      setRunning(false);
    }
  };

  const handleApplyBpmScale = (multiplier: 0.5 | 2) => {
    setReviewedSong((prev) => (prev ? scaleSongBpm(prev, multiplier) : prev));
  };

  const handleDiscardReview = (closePanel = false) => {
    if (reviewedSong) {
      void deleteSongAudioStems(reviewedSong.id);
    }
    setResult(null);
    setReviewedSong(null);
    setProgress(null);
    setError(null);
    if (closePanel) {
      onCancel();
    }
  };

  const handleSaveAndPlay = async () => {
    if (!reviewedSong) return;
    setSaving(true);
    setError(null);
    try {
      await onSongReady(reviewedSong);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存曲谱失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  const chordPreview = useMemo(() => {
    if (!reviewedSong) return [];
    const seq: string[] = [];
    for (const ch of reviewedSong.chords) {
      if (seq[seq.length - 1] !== ch.symbol) {
        seq.push(ch.symbol);
      }
      if (seq.length >= 12) break;
    }
    return seq;
  }, [reviewedSong]);

  const reviewedHealth = useMemo(
    () => (reviewedSong ? evaluateScoreHealth(reviewedSong) : null),
    [reviewedSong]
  );

  return (
    <section
      data-testid="audio-upload-panel"
      aria-label="上传音频 AI 扒谱面板"
      className="rounded-2xl border border-sky-500/35 bg-slate-900/95 p-5 shadow-xl"
    >
      {/* Header + Live Sidecar Status Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-sky-200">
          <AudioWaveform className="h-4 w-4 text-sky-400" />
          上传本地音频 · AI 智能扒谱与 4 轨分离
        </h2>

        <span
          data-testid="sidecar-status-badge"
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
            health?.online
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
          }`}
        >
          {health?.online ? (
            <>
              <Cpu className="h-3.5 w-3.5" />
              GPU AI 引擎就绪{health.gpuName ? ` (${health.gpuName})` : ''}
            </>
          ) : (
            <>
              <WifiOff className="h-3.5 w-3.5" />
              浏览器离线解析
            </>
          )}
        </span>
      </div>

      {/* Step 1: File Picker & Options (hidden once Pre-Save Review is active) */}
      {!reviewedSong && (
        <>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition ${
              dragActive
                ? 'border-sky-400 bg-sky-500/10'
                : 'border-slate-700 bg-slate-950/60 hover:border-sky-500/60'
            }`}
          >
            <input
              ref={fileInputRef}
              data-testid="audio-file-input"
              type="file"
              accept=".mp3,.wav,.m4a,.ogg,.flac,audio/*"
              onChange={handleFileInputChange}
              className="hidden"
            />
            {selectedFile ? (
              <div className="flex items-center gap-2.5 text-sm font-semibold text-sky-200">
                <FileAudio className="h-5 w-5 text-sky-400" />
                <span>{selectedFile.name}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-400">
                  {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
                </span>
              </div>
            ) : (
              <>
                <Upload className="h-7 w-7 text-sky-400/80" />
                <p className="mt-2 text-sm font-semibold text-slate-200">
                  点击选择或拖拽音频文件到此处
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  支持 .mp3 / .wav / .m4a / .ogg / .flac（最大 100MB）
                </p>
              </>
            )}
          </div>

          {/* Options Row */}
          <div className="mt-4 flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-400">目标风格：</span>
              <div
                className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5"
                role="group"
                aria-label="扒谱风格选择"
              >
                <button
                  type="button"
                  aria-pressed={playStyle === 'strum'}
                  onClick={() => setPlayStyle('strum')}
                  className={`rounded-md px-2.5 py-1 font-semibold transition ${
                    playStyle === 'strum'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  弹唱
                </button>
                <button
                  type="button"
                  aria-pressed={playStyle === 'fingerstyle'}
                  onClick={() => setPlayStyle('fingerstyle')}
                  className={`rounded-md px-2.5 py-1 font-semibold transition ${
                    playStyle === 'fingerstyle'
                      ? 'bg-violet-500 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  指弹
                </button>
              </div>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="checkbox"
                checked={separateStems}
                onChange={(e) => setSeparateStems(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-500"
              />
              AI 4轨分离（人声/伴奏/鼓/贝斯）
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-200">
              <input
                type="checkbox"
                checked={alignLyrics}
                onChange={(e) => setAlignLyrics(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-500"
              />
              歌词识别
            </label>
          </div>

          {/* Stage Progress Bar */}
          {progress && (
            <div
              data-testid="transcription-progress"
              className="mt-4 rounded-xl border border-slate-800 bg-slate-950/80 p-3"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-sky-200">
                  {running && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {progress.message}
                </span>
                <span className="font-mono text-slate-400">
                  {Math.round(progress.percent)}%
                </span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(0, progress.percent))}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <p
              data-testid="audio-upload-error"
              className="mt-3 text-xs font-medium text-rose-400"
            >
              {error}
            </p>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={running}
              className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleStartTranscription()}
              disabled={running || !selectedFile}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-5 py-2 text-sm font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              {running ? 'AI 解析中...' : '开始 AI 扒谱'}
            </button>
          </div>
        </>
      )}

      {/* Step 2: Pre-Save Review Step */}
      {reviewedSong && result && (
        <div data-testid="audio-review-step" className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>
                解析完成（引擎：{result.engineUsed === 'sidecar' ? 'GPU Sidecar' : '浏览器离线 DSP'}
                ，已缓存 {result.stemsSaved.length} 条音轨）— 请确认曲目信息后保存：
              </span>
            </div>
            {reviewedHealth && <ScoreHealthBadge report={reviewedHealth} />}
          </div>

          {/* Editable Title & Artist */}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">歌名</span>
              <input
                type="text"
                aria-label="审核歌名"
                value={reviewedSong.meta.title}
                onChange={(e) =>
                  setReviewedSong({
                    ...reviewedSong,
                    meta: { ...reviewedSong.meta, title: e.target.value },
                  })
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">艺人</span>
              <input
                type="text"
                aria-label="审核艺人"
                value={reviewedSong.meta.artist}
                onChange={(e) =>
                  setReviewedSong({
                    ...reviewedSong,
                    meta: { ...reviewedSong.meta, artist: e.target.value },
                  })
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </label>
          </div>

          {/* BPM x0.5 / x2 + Key / Capo Summary */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="review-bpm-value"
                className="rounded-lg bg-slate-800 px-2.5 py-1 font-mono font-bold text-amber-300"
              >
                {reviewedSong.meta.bpm} BPM
              </span>
              <button
                type="button"
                onClick={() => handleApplyBpmScale(0.5)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono font-semibold text-slate-200 hover:border-sky-400"
              >
                ×0.5
              </button>
              <button
                type="button"
                onClick={() => handleApplyBpmScale(2)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono font-semibold text-slate-200 hover:border-sky-400"
              >
                ×2
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-slate-300">
              <span className="rounded-lg bg-slate-800 px-2.5 py-1">
                调性：{reviewedSong.meta.key}
              </span>
              <span className="rounded-lg bg-slate-800 px-2.5 py-1">
                建议变调夹：Capo {reviewedSong.aiMeta?.suggestedCapo ?? reviewedSong.meta.capo}
              </span>
            </div>
          </div>

          {/* Chord Progression Preview */}
          {chordPreview.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-xs text-slate-400">识别和弦进行预览：</span>
              <div className="flex flex-wrap gap-1.5">
                {chordPreview.map((sym, idx) => (
                  <span
                    key={`${sym}-${idx}`}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs font-bold text-sky-200"
                  >
                    {sym}
                  </span>
                ))}
              </div>
            </div>
          )}

          {error && (
            <p
              data-testid="audio-upload-error"
              className="text-xs font-medium text-rose-400"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => handleDiscardReview(true)}
              className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => handleDiscardReview(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
            >
              <RotateCcw className="h-4 w-4" />
              重新上传
            </button>
            <button
              type="button"
              onClick={() => void handleSaveAndPlay()}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              {saving ? '保存中...' : '保存并开始跟弹'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
