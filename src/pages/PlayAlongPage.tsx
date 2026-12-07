import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Award,
  Gauge,
  Mic,
  MicOff,
  Music2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Sliders,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AudioCaptureMode,
  CalibrationResult,
  EventJudgement,
  InstrumentId,
  PracticeSessionRecord,
  ReinforceConfig,
  UkuSong,
  WeakSpotReport,
} from '../contracts';
import { useAudioEngine } from '../engine/audio/useAudioEngine';
import { PlayAlongCanvas } from '../engine/renderer/PlayAlongCanvas';
import { useMicEngine } from '../engine/mic';
import { ScoringEngine } from '../engine/scoring';
import {
  getCalibrationOffsetMs,
  getSavedMicConfig,
  saveCalibrationResult,
  saveMicConfig,
  savePracticeSession,
} from '../storage/practice-db';
import { LatencyCalibrationModal } from '../components/LatencyCalibrationModal';
import { PracticeReportModal } from '../components/PracticeReportModal';

export interface PlayAlongPageProps {
  readonly song: UkuSong | null;
  readonly onGoToSongs: () => void;
  readonly onSessionSaved: () => Promise<void>;
  readonly onPracticeChordSwitch: (fromSymbol: string, toSymbol: string) => void;
}

const INSTRUMENTS: readonly { id: InstrumentId; label: string }[] = [
  { id: 'acoustic_guitar', label: '民谣吉他' },
  { id: 'grand_piano', label: '大钢琴' },
  { id: 'electric_piano', label: '电钢琴' },
  { id: 'strings', label: '弦乐' },
];

export function PlayAlongPage({
  song,
  onGoToSongs,
  onSessionSaved,
  onPracticeChordSwitch,
}: PlayAlongPageProps) {
  const audio = useAudioEngine(song);
  const mic = useMicEngine({
    getSongTimeSec: () => audio.getCurrentTimeSec(),
  });

  const scoringRef = useRef<ScoringEngine>(new ScoringEngine());
  const sessionStartRef = useRef<string>(new Date().toISOString());
  const hasReportedEndedRunRef = useRef<boolean>(false);

  const [judgements, setJudgements] = useState<Readonly<Record<string, EventJudgement>>>({});
  const [noMicPracticeMode, setNoMicPracticeMode] = useState(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [calibrationOffsetMs, setCalibrationOffsetMs] = useState(0);
  const [reportOpen, setReportOpen] = useState(false);
  const [latestReport, setLatestReport] = useState<WeakSpotReport | null>(null);
  const [activeReinforce, setActiveReinforce] = useState<ReinforceConfig | null>(null);
  const [showMicSettings, setShowMicSettings] = useState(false);

  // Load persisted calibration offset and saved micConfig on mount
  useEffect(() => {
    let cancelled = false;
    void Promise.all([getCalibrationOffsetMs(), getSavedMicConfig()]).then(
      ([offset, savedMic]) => {
        if (!cancelled) {
          setCalibrationOffsetMs(offset);
          void mic.updateConfig({
            ...(savedMic ?? {}),
            calibrationOffsetMs: offset,
          });
        }
      }
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reset scoring whenever song changes
  useEffect(() => {
    if (song) {
      scoringRef.current.reset(song);
      hasReportedEndedRunRef.current = false;
      setJudgements({});
      setActiveReinforce(null);
      setLatestReport(null);
      sessionStartRef.current = new Date().toISOString();
    }
  }, [song]);

  // Reset ended-run guard whenever playback restarts
  useEffect(() => {
    if (audio.state.status === 'playing') {
      hasReportedEndedRunRef.current = false;
    }
  }, [audio.state.status]);

  // Keep mic expected chord synced to active chord during playback
  useEffect(() => {
    if (!song || audio.state.status !== 'playing') {
      mic.setExpectedChord(null);
      return;
    }
    const activeChord =
      song.chords.find((c) => c.id === audio.state.activeChordEventId) ??
      song.chords.find(
        (c) =>
          audio.state.currentTimeSec >= c.timeSec - 0.15 &&
          audio.state.currentTimeSec < c.timeSec + c.durationSec
      );
    if (activeChord) {
      mic.setExpectedChord(activeChord.symbol, activeChord.timeSec);
    } else {
      mic.setExpectedChord(null);
    }
  }, [
    song,
    audio.state.status,
    audio.state.activeChordEventId,
    audio.state.currentTimeSec,
    mic,
  ]);

  // Subscribe to real-time chord detections when mic scoring is active
  useEffect(() => {
    if (!song || noMicPracticeMode || mic.status !== 'active') return;
    const unsub = mic.onChordDetected((event) => {
      // Find nearest chord event around detected songTimeSec
      let closest = song.chords[0];
      let minDist = Infinity;
      for (const c of song.chords) {
        const dist = Math.abs(c.timeSec - event.songTimeSec);
        if (dist < minDist) {
          minDist = dist;
          closest = c;
        }
      }
      if (closest && minDist <= 1.2) {
        scoringRef.current.recordDetection(event, closest);
        setJudgements({ ...scoringRef.current.getJudgementMap() });
      }
    });
    return unsub;
  }, [song, noMicPracticeMode, mic]);

  const persistAndShowReport = useCallback(
    async (targetSong: UkuSong, usedMic: boolean) => {
      const report = scoringRef.current.computeReport(targetSong);
      setLatestReport(report);
      setReportOpen(true);

      const record: PracticeSessionRecord = {
        id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        songId: targetSong.id,
        songTitle: targetSong.meta.title,
        startedAt: sessionStartRef.current,
        completedAt: new Date().toISOString(),
        durationSec: Math.max(15, Math.round(targetSong.meta.durationSec || 60)),
        playbackRate: audio.state.playbackRate,
        audioMode: mic.config.audioMode,
        usedMic,
        overallScore: report.overallScore,
        chordScore: report.chordScore,
        rhythmScore: report.rhythmScore,
        continuityScore: report.continuityScore,
        sectionScores: report.sectionScores,
        weakSpotSectionIds: report.weakSpots.map((w) => w.sectionId),
      };

      await savePracticeSession(record);
      await onSessionSaved();
    },
    [audio.state.playbackRate, mic.config.audioMode, onSessionSaved]
  );

  // Trigger report exactly once when playback naturally ends with recorded judgements
  useEffect(() => {
    if (
      song &&
      audio.state.status === 'ended' &&
      !hasReportedEndedRunRef.current &&
      scoringRef.current.getJudgements().length > 0
    ) {
      hasReportedEndedRunRef.current = true;
      void persistAndShowReport(song, !noMicPracticeMode && mic.status === 'active');
    }
  }, [song, audio.state.status, noMicPracticeMode, mic.status, persistAndShowReport]);

  const handleToggleMic = async () => {
    if (noMicPracticeMode) {
      setNoMicPracticeMode(false);
    }
    if (mic.status === 'active') {
      mic.stop();
    } else {
      await mic.start({ calibrationOffsetMs });
    }
  };

  const handleSwitchAudioMode = async (mode: AudioCaptureMode) => {
    await mic.updateConfig({
      audioMode: mode,
      echoCancellation: mode === 'speaker',
    });
    await saveMicConfig({
      audioMode: mode,
      echoCancellation: mode === 'speaker',
    });
  };

  const handleCalibrationComplete = async (result: CalibrationResult) => {
    setCalibrationOffsetMs(result.offsetMs);
    await mic.updateConfig({ calibrationOffsetMs: result.offsetMs });
    await saveCalibrationResult(result);
  };

  const handleSelectSectionLoop = (sectionId: string) => {
    if (!song) return;
    const sec = song.sections.find((s) => s.id === sectionId);
    if (!sec) return;

    const alreadyLooping =
      audio.state.loopRange?.enabled && audio.state.loopRange.sectionId === sectionId;

    if (alreadyLooping) {
      audio.setLoopRange(null);
      setActiveReinforce(null);
    } else {
      audio.setLoopRange({
        enabled: true,
        startSec: sec.startTimeSec,
        endSec: sec.endTimeSec,
        sectionId: sec.id,
        label: sec.name,
      });
      audio.seek(sec.startTimeSec);
    }
  };

  const handleReinforceSection = (config: ReinforceConfig) => {
    audio.setLoopRange(config.loopRange);
    audio.setPlaybackRate(config.recommendedSpeed);
    audio.seek(config.loopRange.startSec);
    setActiveReinforce(config);
    setReportOpen(false);
    void audio.play();
  };

  /**
   * Simulate a complete practice run so users without a physical ukulele
   * can immediately experience real-time scoring, weak-spot detection,
   * IndexedDB persistence, and one-click 0.75x reinforcement.
   */
  const handleSimulateDemoRun = async () => {
    if (!song) return;
    scoringRef.current.reset(song);
    sessionStartRef.current = new Date().toISOString();

    const chords = song.chords;
    if (chords.length === 0) {
      // Fallback synthetic event if song is a minimal stub
      setReportOpen(true);
      return;
    }

    const secondSectionId = song.sections[1]?.id ?? song.sections[0]?.id;

    chords.forEach((chord, idx) => {
      const inWeakSection = chord.sectionId === secondSectionId;
      if (!inWeakSection) {
        // High accuracy in non-weak sections
        scoringRef.current.recordDetection(
          {
            songTimeSec: chord.timeSec + 0.03,
            detectedSymbol: chord.symbol,
            expectedSymbol: chord.symbol,
            confidence: 0.94,
            chroma: new Array(12).fill(0),
            isMatch: true,
            timingOffsetMs: 30,
          },
          chord
        );
      } else {
        // Realistic mistakes & late transitions in the weak section
        if (idx % 2 === 0) {
          scoringRef.current.recordDetection(
            {
              songTimeSec: chord.timeSec + 0.28,
              detectedSymbol: chord.symbol,
              expectedSymbol: chord.symbol,
              confidence: 0.8,
              chroma: new Array(12).fill(0),
              isMatch: true,
              timingOffsetMs: 280,
            },
            chord
          );
        } else if (idx % 4 === 1) {
          scoringRef.current.recordDetection(
            {
              songTimeSec: chord.timeSec + 0.21,
              detectedSymbol: chord.symbol === 'G' ? 'C' : 'Am',
              expectedSymbol: chord.symbol,
              confidence: 0.62,
              chroma: new Array(12).fill(0),
              isMatch: false,
              timingOffsetMs: 210,
            },
            chord
          );
        } else {
          scoringRef.current.recordDetection(
            {
              songTimeSec: chord.timeSec + 0.08,
              detectedSymbol: chord.symbol,
              expectedSymbol: chord.symbol,
              confidence: 0.9,
              chroma: new Array(12).fill(0),
              isMatch: true,
              timingOffsetMs: 80,
            },
            chord
          );
        }
      }
    });

    setJudgements({ ...scoringRef.current.getJudgementMap() });
    await persistAndShowReport(song, false);
  };

  if (!song) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/50 p-12 text-center">
        <Music2 className="h-12 w-12 text-amber-400/70" />
        <h2 className="mt-4 text-lg font-bold text-slate-100">请先选择一首曲目</h2>
        <p className="mt-1 text-sm text-slate-400">
          前往「选歌与成谱」挑选内置弹唱曲目，或粘贴 ChordPro 一键生成曲谱。
        </p>
        <button
          type="button"
          onClick={onGoToSongs}
          className="mt-5 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-400"
        >
          去选歌
        </button>
      </div>
    );
  }

  const isPlaying = audio.state.status === 'playing';
  const { mixer } = audio.state;

  return (
    <div className="space-y-4">
      {/* Top Song Header & Transport */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-xl font-extrabold text-slate-50">
              {song.meta.title}
            </h1>
            <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-xs text-amber-300">
              {song.meta.key} 调 · {song.meta.bpm} BPM
            </span>
          </div>
          <p className="text-xs text-slate-400">{song.meta.artist}</p>
        </div>

        {/* Transport Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (isPlaying ? audio.pause() : void audio.play())}
            className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-amber-500/20 hover:bg-amber-400"
          >
            {isPlaying ? (
              <>
                <Pause className="h-4 w-4" />
                暂停
              </>
            ) : (
              <>
                <Play className="h-4 w-4" />
                播放跟弹
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              audio.stop();
              scoringRef.current.reset(song);
              hasReportedEndedRunRef.current = false;
              setJudgements({});
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            <RotateCcw className="h-4 w-4" />
            重置
          </button>

          <button
            type="button"
            onClick={() => void handleSimulateDemoRun()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
          >
            <Sparkles className="h-4 w-4" />
            模拟一次演示演奏
          </button>

          {latestReport && (
            <button
              type="button"
              onClick={() => setReportOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20"
            >
              <Award className="h-4 w-4" />
              查看报告 ({latestReport.overallScore}分)
            </button>
          )}
        </div>
      </div>

      {/* Active Reinforcement Mode Banner */}
      {activeReinforce && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-xs text-amber-100">
          <div className="flex items-center gap-2">
            <Repeat className="h-4 w-4 text-amber-400" />
            <span>
              <strong>弱项强化循环中：</strong>
              {activeReinforce.sectionName} · {Math.round(audio.state.playbackRate * 100)}% 倍速
              （达标 {activeReinforce.targetAccuracy}% 自动提速 +
              {Math.round(activeReinforce.speedStepUp * 100)}%）
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              audio.setLoopRange(null);
              audio.setPlaybackRate(1);
              setActiveReinforce(null);
            }}
            className="rounded-lg bg-slate-900/80 px-2.5 py-1 font-semibold text-amber-200 hover:bg-slate-900"
          >
            退出强化循环
          </button>
        </div>
      )}

      {/* 60fps Highway Canvas */}
      <PlayAlongCanvas
        song={song}
        getCurrentTimeSec={audio.getCurrentTimeSec}
        isPlaying={isPlaying}
        loopRange={audio.state.loopRange}
        judgements={judgements}
        onSeek={audio.seek}
        className="h-64 w-full rounded-2xl border border-slate-800 bg-slate-900 sm:h-72"
      />

      {/* Section Quick Selector & A-B Loop Pills */}
      {song.sections.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400">
            <Repeat className="h-3.5 w-3.5 text-amber-400" />
            段落 A-B 循环：
          </span>
          {song.sections.map((sec) => {
            const isLooped =
              audio.state.loopRange?.enabled &&
              audio.state.loopRange.sectionId === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => handleSelectSectionLoop(sec.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  isLooped
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {sec.name} ({sec.startBar}–{sec.endBar})
              </button>
            );
          })}
          {audio.state.loopRange?.enabled && (
            <button
              type="button"
              onClick={() => {
                audio.setLoopRange(null);
                setActiveReinforce(null);
              }}
              className="ml-auto text-xs text-rose-300 hover:underline"
            >
              取消循环
            </button>
          )}
        </div>
      )}

      {/* Real-time Mic Scoring Control Bar (Speaker-first, NO forced headphone prompt) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleToggleMic()}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
                !noMicPracticeMode && mic.status === 'active'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
              }`}
            >
              {!noMicPracticeMode && mic.status === 'active' ? (
                <>
                  <Mic className="h-4 w-4" />
                  麦克风实时评分中
                </>
              ) : (
                <>
                  <MicOff className="h-4 w-4 text-amber-400" />
                  开启麦克风实时评分
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setCalibrationOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-amber-500/40"
            >
              <Gauge className="h-3.5 w-3.5 text-amber-400" />
              延迟校准 ({calibrationOffsetMs}ms)
            </button>

            <button
              type="button"
              onClick={() => setShowMicSettings((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-amber-500/40"
            >
              <Sliders className="h-3.5 w-3.5 text-slate-400" />
              麦克风设置
            </button>
          </div>

          {/* Live Detection Pill */}
          <div className="flex items-center gap-2 text-xs">
            {noMicPracticeMode ? (
              <span className="rounded-full bg-slate-800 px-3 py-1 text-slate-300">
                无麦纯跟练模式
              </span>
            ) : mic.status === 'active' && mic.latestChord ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono font-semibold ${
                  mic.latestChord.isMatch
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                识别：{mic.latestChord.detectedSymbol ?? '--'} (
                {Math.round(mic.latestChord.confidence * 100)}%)
              </span>
            ) : (
              <span className="text-slate-400">
                默认外放拾音即可，支持直接喇叭播放跟弹
              </span>
            )}
          </div>
        </div>

        {/* Quiet Optional Mic Mode & No-Mic Toggle Drawer */}
        {showMicSettings && (
          <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-slate-800 pt-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-400">麦克风模式：</span>
              <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                <button
                  type="button"
                  onClick={() => void handleSwitchAudioMode('speaker')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    mic.config.audioMode === 'speaker'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  默认外放
                </button>
                <button
                  type="button"
                  onClick={() => void handleSwitchAudioMode('headphones')}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    mic.config.audioMode === 'headphones'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  耳机模式
                </button>
              </div>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={noMicPracticeMode}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setNoMicPracticeMode(checked);
                  if (checked && mic.status === 'active') {
                    mic.stop();
                  }
                }}
                className="h-4 w-4 rounded accent-amber-500"
              />
              无麦纯跟练模式（仅看谱跟弹，不启用评分）
            </label>
          </div>
        )}

        {mic.errorMessage && !noMicPracticeMode && (
          <p className="mt-2 text-xs text-rose-400">{mic.errorMessage}</p>
        )}
      </div>

      {/* Multi-Bus Audio Mixer Console */}
      <div className="grid gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-4 md:grid-cols-3">
        {/* Bus 1: Original Demo */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-200">原曲 / 尤克里里示范</span>
            <button
              type="button"
              onClick={() => audio.updateMixer({ originalEnabled: !mixer.originalEnabled })}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                mixer.originalEnabled
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-slate-800 text-slate-500'
              }`}
            >
              {mixer.originalEnabled ? (
                <>
                  <Volume2 className="h-3.5 w-3.5" /> 开启
                </>
              ) : (
                <>
                  <VolumeX className="h-3.5 w-3.5" /> 静音
                </>
              )}
            </button>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={mixer.originalVolume}
            onChange={(e) =>
              audio.updateMixer({ originalVolume: Number(e.target.value) })
            }
            aria-label="原曲示范音量"
            className="mt-3 w-full accent-amber-500"
          />
        </div>

        {/* Bus 2: Accompaniment + 4 Instruments */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-200">伴奏音轨</span>
            <button
              type="button"
              onClick={() =>
                audio.updateMixer({ accompanimentEnabled: !mixer.accompanimentEnabled })
              }
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                mixer.accompanimentEnabled
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-slate-800 text-slate-500'
              }`}
            >
              {mixer.accompanimentEnabled ? (
                <>
                  <Volume2 className="h-3.5 w-3.5" /> 开启
                </>
              ) : (
                <>
                  <VolumeX className="h-3.5 w-3.5" /> 静音
                </>
              )}
            </button>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={mixer.accompanimentVolume}
            onChange={(e) =>
              audio.updateMixer({ accompanimentVolume: Number(e.target.value) })
            }
            aria-label="伴奏音量"
            className="mt-2.5 w-full accent-amber-500"
          />
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            {INSTRUMENTS.map((inst) => (
              <button
                key={inst.id}
                type="button"
                onClick={() =>
                  audio.updateMixer({ accompanimentInstrument: inst.id })
                }
                className={`rounded-lg px-2 py-1 text-[11px] font-semibold transition ${
                  mixer.accompanimentInstrument === inst.id
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {inst.label}
              </button>
            ))}
          </div>
        </div>

        {/* Bus 3: Speed & Metronome */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-200">
              播放倍速{' '}
              <span className="font-mono text-amber-300">
                {audio.state.playbackRate.toFixed(2)}x
              </span>
            </span>
            <button
              type="button"
              onClick={() =>
                audio.updateMixer({ metronomeEnabled: !mixer.metronomeEnabled })
              }
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                mixer.metronomeEnabled
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'bg-slate-800 text-slate-400'
              }`}
            >
              节拍器 {mixer.metronomeEnabled ? '开' : '关'}
            </button>
          </div>
          <input
            type="range"
            min={0.5}
            max={1.25}
            step={0.05}
            value={audio.state.playbackRate}
            onChange={(e) => audio.setPlaybackRate(Number(e.target.value))}
            aria-label="播放倍速"
            className="mt-3 w-full accent-amber-500"
          />
          <div className="mt-2 flex justify-between gap-1">
            {[0.5, 0.75, 1.0, 1.25].map((rate) => (
              <button
                key={rate}
                type="button"
                onClick={() => audio.setPlaybackRate(rate)}
                className={`flex-1 rounded-md py-1 font-mono text-[11px] font-semibold ${
                  Math.abs(audio.state.playbackRate - rate) < 0.01
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {rate}x
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Latency Calibration Wizard Modal */}
      <LatencyCalibrationModal
        open={calibrationOpen}
        currentOffsetMs={calibrationOffsetMs}
        micEngine={mic}
        playMetronomeClick={audio.playMetronomeClick}
        onComplete={(res) => void handleCalibrationComplete(res)}
        onClose={() => setCalibrationOpen(false)}
      />

      {/* Post-Practice Scoring & Weak-Spot Report Modal */}
      <PracticeReportModal
        open={reportOpen}
        songTitle={song.meta.title}
        report={latestReport}
        onReinforceSection={handleReinforceSection}
        onPracticeChordSwitch={(from, to) => {
          setReportOpen(false);
          onPracticeChordSwitch(from, to);
        }}
        onClose={() => setReportOpen(false)}
      />
    </div>
  );
}
