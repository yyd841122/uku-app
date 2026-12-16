import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Award,
  Gauge,
  LayoutGrid,
  ListMusic,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Music2,
  Pause,
  Pencil,
  Play,
  Repeat,
  RotateCcw,
  Sliders,
  Sparkles,
  StepForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AudioCaptureMode,
  CalibrationResult,
  DisplayStyle,
  EventJudgement,
  InstrumentId,
  LyricBeatEvent,
  PracticeSessionRecord,
  ReinforceConfig,
  TabEvent,
  UkuSong,
  WeakSpotReport,
} from '../contracts';
import { getChordVoicing, getChordVoicingById } from '../data/chords-db';
import { getSongLyrics, getSongTabEvents } from '../data/tab-utils';
import { getNextChordHint } from '../engine/audio/count-in';
import { useAudioEngine } from '../engine/audio/useAudioEngine';
import { cloneSongAsEditableCopy } from '../engine/score/score-editor';
import { evaluateScoreHealth } from '../engine/score/score-health';
import { PlayAlongCanvas } from '../engine/renderer/PlayAlongCanvas';
import { TAB_ZOOM_LEVELS, type TabZoomLevel } from '../engine/renderer/tab-engraving';
import type { TabThemeId } from '../engine/renderer/tab-theme';
import { useMicEngine } from '../engine/mic';
import { ScoringEngine } from '../engine/scoring';
import {
  DEFAULT_TAB_VIEW_PREFS,
  getCalibrationOffsetMs,
  getSavedDisplayStyle,
  getSavedMicConfig,
  getSavedTabPrefs,
  getSongTranspose,
  saveCalibrationResult,
  saveDisplayStyle,
  saveMicConfig,
  savePracticeSession,
  saveSongTranspose,
  saveTabPrefs,
  type TabViewPrefs,
} from '../storage/practice-db';
import { createWakeLockManager, type WakeLockManager } from '../utils/wake-lock';
import { ChordDiagramSvg } from '../components/ChordDiagramSvg';
import { FingeringHintStrip } from '../components/FingeringHintStrip';
import { LatencyCalibrationModal } from '../components/LatencyCalibrationModal';
import { PracticeReportModal } from '../components/PracticeReportModal';
import { ScoreEditDrawer, type ScoreEditSelection } from '../components/ScoreEditDrawer';
import { ScoreHealthBadge } from '../components/ScoreHealthBadge';

export interface PlayAlongPageProps {
  readonly song: UkuSong | null;
  readonly onGoToSongs: () => void;
  readonly onSessionSaved: () => Promise<void>;
  readonly onSongUpdated?: (song: UkuSong) => Promise<void> | void;
  readonly onPracticeChordSwitch: (fromSymbol: string, toSymbol: string) => void;
}

interface ScoreSaveRequest {
  readonly song: UkuSong;
  readonly editAfterSave: boolean;
}

const INSTRUMENTS: readonly { id: InstrumentId; label: string }[] = [
  { id: 'acoustic_guitar', label: '民谣吉他' },
  { id: 'grand_piano', label: '大钢琴' },
  { id: 'electric_piano', label: '电钢琴' },
  { id: 'strings', label: '弦乐' },
];

const STRING_INDEX_NAMES: readonly ['G', 'C', 'E', 'A'] = ['G', 'C', 'E', 'A'];

export const TAB_SCORING_WINDOW_SEC = 0.85;

/**
 * Single consistent target-selection helper for continuous fingerstyle play-along.
 * Picks the nearest scorable TabEvent within `maxWindowSec` (midpoint-centered
 * between adjacent notes so early attacks past midpoint cleanly target the upcoming note).
 */
export function findTargetTabEvent(
  events: readonly TabEvent[],
  timeSec: number,
  maxWindowSec: number = TAB_SCORING_WINDOW_SEC
): TabEvent | null {
  let closest: TabEvent | null = null;
  let minDist = Infinity;
  for (const ev of events) {
    const dist = Math.abs(ev.timeSec - timeSec);
    if (dist < minDist) {
      minDist = dist;
      closest = ev;
    }
  }
  return closest && minDist <= maxWindowSec ? closest : null;
}

function formatTabEventTarget(ev: TabEvent | null): string {
  if (!ev || ev.notes.length === 0) return '准备开始';
  return ev.notes
    .map((n) => {
      const strName = STRING_INDEX_NAMES[n.stringIndex];
      const fretLabel = n.fret < 0 ? '闷音×' : n.fret === 0 ? '空弦0' : `${n.fret}品`;
      const fingerLabel = n.finger ? `(${n.finger})` : '';
      return `${strName}弦 ${fretLabel}${fingerLabel}`;
    })
    .join(' + ');
}

export function PlayAlongPage({
  song,
  onGoToSongs,
  onSessionSaved,
  onSongUpdated,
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
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editSelection, setEditSelection] = useState<ScoreEditSelection | null>(null);
  const [showReadOnlyCloneBanner, setShowReadOnlyCloneBanner] = useState(false);
  const latestScoreSaveRef = useRef<ScoreSaveRequest | null>(null);
  const [scoreSaveFailure, setScoreSaveFailure] = useState<{
    request: ScoreSaveRequest;
    saving: boolean;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wakeLockRef = useRef<WakeLockManager | null>(null);
  if (!wakeLockRef.current) {
    wakeLockRef.current = createWakeLockManager();
  }

  const isFingerstyle = song?.meta.playStyle === 'fingerstyle';
  const savedDisplayStyleRef = useRef<DisplayStyle>('chord-cards');
  const [displayStyle, setDisplayStyle] = useState<DisplayStyle>(
    song?.meta.playStyle === 'fingerstyle' ? 'tab' : 'chord-cards'
  );
  const [tabPrefs, setTabPrefs] = useState<TabViewPrefs>(DEFAULT_TAB_VIEW_PREFS);
  const tabPrefsRef = useRef<TabViewPrefs>(DEFAULT_TAB_VIEW_PREFS);
  tabPrefsRef.current = tabPrefs;
  const [fingerstyleMode, setFingerstyleMode] = useState<'play-along' | 'wait-for-note'>(
    'play-along'
  );
  const [waitStepIndex, setWaitStepIndex] = useState(0);

  const scorableTabEvents = useMemo<readonly TabEvent[]>(() => {
    if (!song) return [];
    return getSongTabEvents(song).filter(
      (ev) => ev.scorable !== false && ev.notes.length > 0
    );
  }, [song]);

  const songLyrics = useMemo<readonly LyricBeatEvent[]>(() => {
    if (!song) return [];
    const explicit = getSongLyrics(song);
    if (explicit.length > 0) return explicit;
    const fallback: LyricBeatEvent[] = [];
    for (const ch of song.chords) {
      if (!ch.lyric) continue;
      fallback.push({
        id: `fallback-lyric-${ch.id}`,
        sectionId: ch.sectionId,
        bar: ch.bar,
        beat: ch.beat,
        timeSec: ch.timeSec,
        durationBeats: ch.durationBeats,
        durationSec: ch.durationSec,
        text: ch.lyric,
        chordEventId: ch.id,
      });
    }
    return fallback;
  }, [song]);

  // Load persisted calibration offset, saved micConfig, saved displayStyle, and saved tabPrefs on mount
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getCalibrationOffsetMs(),
      getSavedMicConfig(),
      getSavedDisplayStyle(),
      getSavedTabPrefs(),
    ]).then(([offset, savedMic, savedStyle, savedTabPrefs]) => {
      if (!cancelled) {
        setCalibrationOffsetMs(offset);
        void mic.updateConfig({
          ...(savedMic ?? {}),
          calibrationOffsetMs: offset,
        });
        setTabPrefs(savedTabPrefs);
        if (savedStyle) {
          savedDisplayStyleRef.current = savedStyle;
          if (song?.meta.playStyle !== 'fingerstyle') {
            setDisplayStyle(savedStyle);
          }
        }
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reset scoring & smart-default view style whenever song changes
  useEffect(() => {
    if (song) {
      scoringRef.current.reset(song);
      hasReportedEndedRunRef.current = false;
      setJudgements({});
      setActiveReinforce(null);
      setLatestReport(null);
      setFingerstyleMode('play-along');
      setWaitStepIndex(0);
      setEditSelection(null);
      setShowReadOnlyCloneBanner(false);
      if (song.meta.source === 'builtin') {
        setEditMode(false);
      }
      setDisplayStyle(
        song.meta.playStyle === 'fingerstyle' ? 'tab' : savedDisplayStyleRef.current
      );
      sessionStartRef.current = new Date().toISOString();
    }
  }, [song?.id]);

  const songId = song?.id;
  useEffect(() => {
    // Keep the request when App selects the editable copy during its first save.
    if (latestScoreSaveRef.current?.song.id !== songId) {
      latestScoreSaveRef.current = null;
      setScoreSaveFailure(null);
    }
  }, [songId]);

  const handleChangeDisplayStyle = useCallback((nextStyle: DisplayStyle) => {
    setDisplayStyle(nextStyle);
    savedDisplayStyleRef.current = nextStyle;
    void saveDisplayStyle(nextStyle);
  }, []);

  const handleUpdateTabPrefs = useCallback((patch: Partial<TabViewPrefs>) => {
    const next: TabViewPrefs = { ...tabPrefsRef.current, ...patch };
    tabPrefsRef.current = next;
    setTabPrefs(next);
    void saveTabPrefs(next);
  }, []);

  // H1: Sync closed-set song chords to mic matcher whenever song changes; clear on unmount
  useEffect(() => {
    if (!song) {
      mic.setSongChords(null);
      return;
    }
    const uniqueSymbols = Array.from(
      new Set(song.chords.map((c) => c.symbol).filter((s) => s.trim().length > 0))
    );
    mic.setSongChords(uniqueSymbols.length > 0 ? uniqueSymbols : null);
    return () => {
      mic.setSongChords(null);
    };
  }, [song, mic]);

  // H3: Load persisted per-song virtual capo transpose semitones with race guard
  useEffect(() => {
    if (!song) {
      audio.setTransposeSemitones(0);
      return;
    }
    let cancelled = false;
    void getSongTranspose(song.id).then((savedSemitones) => {
      if (!cancelled) {
        audio.setTransposeSemitones(savedSemitones);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song?.id]);

  // H6: Screen WakeLock during playback or count-in; release on pause/stop/unmount
  const isPlayingOrCountingIn =
    audio.state.status === 'playing' || Boolean(audio.state.countIn?.active);

  useEffect(() => {
    const manager = wakeLockRef.current;
    if (!manager) return;
    if (isPlayingOrCountingIn) {
      void manager.acquire();
    } else {
      void manager.release();
    }
  }, [isPlayingOrCountingIn]);

  useEffect(() => {
    return () => {
      wakeLockRef.current?.dispose();
    };
  }, []);

  // H6: Fullscreen focus mode (Esc key + browser fullscreenchange sync)
  const handleToggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      if (next) {
        const el = containerRef.current;
        if (el && typeof el.requestFullscreen === 'function') {
          void el.requestFullscreen().catch(() => {});
        }
      } else if (
        typeof document !== 'undefined' &&
        document.fullscreenElement &&
        typeof document.exitFullscreen === 'function'
      ) {
        void document.exitFullscreen().catch(() => {});
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isFullscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
        if (
          typeof document !== 'undefined' &&
          document.fullscreenElement &&
          typeof document.exitFullscreen === 'function'
        ) {
          void document.exitFullscreen().catch(() => {});
        }
      }
    };
    const handleFsChange = () => {
      if (typeof document !== 'undefined' && !document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('fullscreenchange', handleFsChange);
    };
  }, [isFullscreen]);

  const handleChangeTranspose = useCallback(
    (nextSemitones: number) => {
      const clamped = Math.max(-6, Math.min(6, Math.round(nextSemitones)));
      audio.setTransposeSemitones(clamped);
      if (song) {
        void saveSongTranspose(song.id, clamped);
      }
    },
    [audio, song]
  );

  // Keep live playback status & count-in flag in refs so mic listeners never read stale closures
  const playbackStatusRef = useRef(audio.state.status);
  playbackStatusRef.current = audio.state.status;
  const countInActiveRef = useRef(Boolean(audio.state.countIn?.active));
  countInActiveRef.current = Boolean(audio.state.countIn?.active);

  // Reset ended-run guard whenever playback restarts
  useEffect(() => {
    if (audio.state.status === 'playing') {
      hasReportedEndedRunRef.current = false;
    }
  }, [audio.state.status]);

  // Active & waiting tab events for fingerstyle practice
  const waitingTabEvent: TabEvent | null =
    isFingerstyle && fingerstyleMode === 'wait-for-note'
      ? (scorableTabEvents[waitStepIndex] ?? null)
      : null;

  const playAlongTargetTabEvent: TabEvent | null = useMemo(() => {
    if (!isFingerstyle || scorableTabEvents.length === 0) return null;
    return findTargetTabEvent(scorableTabEvents, audio.state.currentTimeSec);
  }, [isFingerstyle, scorableTabEvents, audio.state.currentTimeSec]);

  const activeTabEvent: TabEvent | null = useMemo(() => {
    if (!isFingerstyle || scorableTabEvents.length === 0) return null;
    if (waitingTabEvent) return waitingTabEvent;
    if (playAlongTargetTabEvent) return playAlongTargetTabEvent;
    const t = audio.state.currentTimeSec;
    return (
      scorableTabEvents.find((ev) => ev.timeSec >= t) ??
      scorableTabEvents[scorableTabEvents.length - 1]
    );
  }, [
    isFingerstyle,
    scorableTabEvents,
    waitingTabEvent,
    playAlongTargetTabEvent,
    audio.state.currentTimeSec,
  ]);

  // Keep mic expected chord / tab event synced during playback or Wait-for-Note
  useEffect(() => {
    if (!song || audio.state.countIn?.active) {
      mic.setExpectedChord(null);
      mic.setExpectedTabEvent(null);
      return;
    }

    if (isFingerstyle) {
      mic.setExpectedChord(null);
      if (fingerstyleMode === 'wait-for-note') {
        mic.setExpectedTabEvent(waitingTabEvent);
      } else if (audio.state.status === 'playing') {
        mic.setExpectedTabEvent(playAlongTargetTabEvent);
      } else {
        mic.setExpectedTabEvent(null);
      }
      return;
    }

    mic.setExpectedTabEvent(null);
    if (audio.state.status !== 'playing') {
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
    isFingerstyle,
    fingerstyleMode,
    waitingTabEvent,
    playAlongTargetTabEvent,
    audio.state.status,
    audio.state.countIn?.active,
    audio.state.activeChordEventId,
    audio.state.currentTimeSec,
    mic,
  ]);

  // Subscribe to real-time chord detections when mic scoring is active (strum songs)
  useEffect(() => {
    if (!song || isFingerstyle || noMicPracticeMode || mic.status !== 'active') return;
    const unsub = mic.onChordDetected((event) => {
      // H2 invariant: strictly skip mic scoring during count-in / loop transition countdown
      if (countInActiveRef.current) return;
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
  }, [song, isFingerstyle, noMicPracticeMode, mic]);

  // Subscribe to real-time note detections for fingerstyle play-along & Wait-for-Note
  useEffect(() => {
    if (!song || !isFingerstyle || noMicPracticeMode || mic.status !== 'active') return;
    const unsub = mic.onNoteDetected((event) => {
      // H2 invariant: strictly skip mic scoring during count-in / loop transition countdown
      if (countInActiveRef.current) return;
      if (fingerstyleMode === 'wait-for-note') {
        if (!waitingTabEvent || event.expectedMidis.length === 0) return;
        scoringRef.current.recordNoteDetection(event, waitingTabEvent);
        setJudgements({ ...scoringRef.current.getJudgementMap() });
        if (event.isMatch && scorableTabEvents.length > 0) {
          const nextIdx = (waitStepIndex + 1) % scorableTabEvents.length;
          setWaitStepIndex(nextIdx);
          const nextEv = scorableTabEvents[nextIdx];
          if (nextEv) {
            audio.seek(nextEv.timeSec);
          }
        }
        return;
      }

      // Continuous play-along: ignore detections while paused/idle or without an active target
      if (playbackStatusRef.current !== 'playing') return;
      if (event.expectedMidis.length === 0) return;

      const target = findTargetTabEvent(scorableTabEvents, event.songTimeSec);
      if (target) {
        scoringRef.current.recordNoteDetection(event, target);
        setJudgements({ ...scoringRef.current.getJudgementMap() });
      }
    });
    return unsub;
  }, [
    song,
    isFingerstyle,
    noMicPracticeMode,
    mic,
    fingerstyleMode,
    waitingTabEvent,
    waitStepIndex,
    scorableTabEvents,
    audio,
  ]);

  const handleSelectFingerstyleMode = (mode: 'play-along' | 'wait-for-note') => {
    setFingerstyleMode(mode);
    if (mode === 'wait-for-note' && scorableTabEvents.length > 0) {
      audio.pause();
      const now = audio.getCurrentTimeSec();
      const idx = Math.max(
        0,
        scorableTabEvents.findIndex((ev) => ev.timeSec >= now - 0.05)
      );
      setWaitStepIndex(idx);
      audio.seek(scorableTabEvents[idx].timeSec);
    }
  };

  const handleWaitStepNext = () => {
    if (scorableTabEvents.length === 0) return;
    const nextIdx = (waitStepIndex + 1) % scorableTabEvents.length;
    setWaitStepIndex(nextIdx);
    const nextEv = scorableTabEvents[nextIdx];
    if (nextEv) {
      audio.seek(nextEv.timeSec);
    }
  };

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

    const secondSectionId = song.sections[1]?.id ?? song.sections[0]?.id;

    // Fingerstyle demo simulation over TabEvents
    if (song.meta.playStyle === 'fingerstyle' && scorableTabEvents.length > 0) {
      scorableTabEvents.forEach((ev, idx) => {
        const expectedMidis = ev.notes
          .map((n) => n.midi)
          .filter((m) => m > 0);
        const primaryMidi = expectedMidis[0] ?? 69;
        const primaryHz = 440 * Math.pow(2, (primaryMidi - 69) / 12);
        const inWeakSection = ev.sectionId === secondSectionId;

        if (!inWeakSection) {
          scoringRef.current.recordNoteDetection(
            {
              songTimeSec: ev.timeSec + 0.025,
              detectedMidi: primaryMidi,
              detectedNoteName: ev.chordSymbol ?? `M${primaryMidi}`,
              expectedMidis,
              frequencyHz: primaryHz,
              clarity: 0.94,
              isMatch: true,
              timingOffsetMs: 25,
              centsOffset: 4,
            },
            ev
          );
        } else if (idx % 3 === 0) {
          scoringRef.current.recordNoteDetection(
            {
              songTimeSec: ev.timeSec + 0.26,
              detectedMidi: primaryMidi,
              detectedNoteName: ev.chordSymbol ?? `M${primaryMidi}`,
              expectedMidis,
              frequencyHz: primaryHz,
              clarity: 0.84,
              isMatch: true,
              timingOffsetMs: 260,
              centsOffset: 15,
            },
            ev
          );
        } else if (idx % 3 === 1) {
          scoringRef.current.recordNoteDetection(
            {
              songTimeSec: ev.timeSec + 0.18,
              detectedMidi: primaryMidi + 2,
              detectedNoteName: `M${primaryMidi + 2}`,
              expectedMidis,
              frequencyHz: primaryHz * Math.pow(2, 2 / 12),
              clarity: 0.78,
              isMatch: false,
              timingOffsetMs: 180,
              centsOffset: 200,
            },
            ev
          );
        } else {
          scoringRef.current.recordNoteDetection(
            {
              songTimeSec: ev.timeSec + 0.08,
              detectedMidi: primaryMidi,
              detectedNoteName: ev.chordSymbol ?? `M${primaryMidi}`,
              expectedMidis,
              frequencyHz: primaryHz,
              clarity: 0.9,
              isMatch: true,
              timingOffsetMs: 80,
              centsOffset: 8,
            },
            ev
          );
        }
      });

      setJudgements({ ...scoringRef.current.getJudgementMap() });
      await persistAndShowReport(song, false);
      return;
    }

    const chords = song.chords;
    if (chords.length === 0) {
      // Fallback synthetic event if song is a minimal stub
      setReportOpen(true);
      return;
    }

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

  const scoreHealth = useMemo(() => (song ? evaluateScoreHealth(song) : null), [song]);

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
  const countIn = audio.state.countIn;
  const transposeSemitones = audio.state.transposeSemitones;
  const { mixer } = audio.state;
  const hasAudioStems = Boolean(
    song.tracks.audioStems &&
      (song.tracks.audioStems.originalKey ||
        song.tracks.audioStems.vocalsKey ||
        song.tracks.audioStems.accompanimentKey ||
        song.tracks.audioStems.drumsKey ||
        song.tracks.audioStems.bassKey)
  );

  const countInPreviewVoicing =
    countIn?.active && (countIn.previewVoicingId || countIn.previewChordSymbol)
      ? (countIn.previewVoicingId
          ? getChordVoicingById(countIn.previewVoicingId)
          : undefined) ??
        (countIn.previewChordSymbol
          ? getChordVoicing(countIn.previewChordSymbol)
          : undefined)
      : undefined;

  const nextChordHint = getNextChordHint(song, audio.state.activeChordEventId);
  const isBuiltinSong = song.meta.source === 'builtin';

  const handleToggleEditMode = () => {
    if (editMode) {
      setEditMode(false);
      setEditSelection(null);
      setShowReadOnlyCloneBanner(false);
      return;
    }
    audio.pause();
    if (isBuiltinSong) {
      setShowReadOnlyCloneBanner(true);
      return;
    }
    setShowReadOnlyCloneBanner(false);
    setEditMode(true);
  };

  const saveEditedScore = async (nextSong: UkuSong, editAfterSave = false) => {
    const request = { song: nextSong, editAfterSave };
    latestScoreSaveRef.current = request;
    setScoreSaveFailure((failure) => failure && { ...failure, saving: true });
    try {
      await onSongUpdated?.(nextSong);
    } catch {
      if (latestScoreSaveRef.current === request) {
        setScoreSaveFailure({ request, saving: false });
      }
      return;
    }
    if (latestScoreSaveRef.current === request) {
      setScoreSaveFailure(null);
      if (editAfterSave) setEditMode(true);
    }
  };

  const handleCloneAndEdit = () => {
    const cloned = cloneSongAsEditableCopy(song);
    setShowReadOnlyCloneBanner(false);
    void saveEditedScore(cloned, true);
  };

  const handleApplyEditedSong = (
    nextSong: UkuSong,
    nextSelection?: ScoreEditSelection | null
  ) => {
    if (nextSelection !== undefined) {
      setEditSelection(nextSelection);
    }
    void saveEditedScore(nextSong);
  };

  // Active-beat karaoke indicator data
  const nowSec = audio.state.currentTimeSec;
  let currentBar = 1;
  let currentBeat = 1;
  for (const bp of song.beatGrid) {
    if (bp.timeSec <= nowSec + 0.05) {
      currentBar = bp.bar;
      currentBeat = bp.beat;
    } else {
      break;
    }
  }
  const activeLyric =
    songLyrics.find(
      (l) => nowSec >= l.timeSec - 0.04 && nowSec < l.timeSec + Math.max(0.08, l.durationSec)
    ) ?? null;
  const upcomingLyric =
    songLyrics.find((l) => l.timeSec > (activeLyric ? activeLyric.timeSec : nowSec)) ??
    null;

  return (
    <div
      ref={containerRef}
      data-testid="play-along-root"
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      className={
        isFullscreen
          ? 'fixed inset-0 z-40 space-y-4 overflow-y-auto bg-slate-950 p-4 sm:p-6'
          : 'space-y-4'
      }
    >
      {/* Top Song Header, View Switcher & Transport */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-extrabold text-slate-50">
              {song.meta.title}
            </h1>
            {isFingerstyle && (
              <span className="rounded-full border border-violet-500/40 bg-violet-500/20 px-2 py-0.5 text-[11px] font-semibold text-violet-300">
                指弹练习
              </span>
            )}
            <span className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-xs text-amber-300">
              {song.meta.key} 调 · {song.meta.bpm} BPM
            </span>
            {scoreHealth && <ScoreHealthBadge report={scoreHealth} />}
          </div>
          <p className="text-xs text-slate-400">{song.meta.artist}</p>
        </div>

        {/* View Switcher (和弦卡片流 | 四线谱) */}
        <div
          className="inline-flex rounded-xl border border-slate-700/80 bg-slate-950/80 p-1"
          role="group"
          aria-label="曲谱视图切换"
        >
          <button
            type="button"
            aria-pressed={displayStyle === 'chord-cards'}
            onClick={() => handleChangeDisplayStyle('chord-cards')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              displayStyle === 'chord-cards'
                ? 'bg-amber-500 text-slate-950 shadow-sm'
                : 'text-slate-300 hover:text-slate-100'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            和弦卡片流
          </button>
          <button
            type="button"
            aria-pressed={displayStyle === 'tab'}
            onClick={() => handleChangeDisplayStyle('tab')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              displayStyle === 'tab'
                ? 'bg-sky-400 text-slate-950 shadow-sm'
                : 'text-slate-300 hover:text-slate-100'
            }`}
          >
            <ListMusic className="h-3.5 w-3.5" />
            四线谱
          </button>
        </div>

        {/* Transport Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (isPlayingOrCountingIn ? audio.pause() : void audio.play())}
            className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-amber-500/20 hover:bg-amber-400"
          >
            {isPlayingOrCountingIn ? (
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

          <button
            type="button"
            aria-pressed={editMode}
            onClick={handleToggleEditMode}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
              editMode
                ? 'border-amber-400 bg-amber-500 text-slate-950'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <Pencil className="h-3.5 w-3.5" />
            {editMode ? '退出微调' : '点音微调'}
          </button>

          <button
            type="button"
            aria-pressed={isFullscreen}
            onClick={handleToggleFullscreen}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
              isFullscreen
                ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-4 w-4" />
                退出全屏
              </>
            ) : (
              <>
                <Maximize2 className="h-4 w-4" />
                全屏专注
              </>
            )}
          </button>
        </div>
      </div>

      {scoreSaveFailure && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/45 bg-rose-500/15 px-4 py-3 text-sm text-rose-100"
        >
          <span>{scoreSaveFailure.saving ? '正在保存曲谱…' : '曲谱保存失败，请重试。'}</span>
          <button
            type="button"
            disabled={scoreSaveFailure.saving}
            onClick={() => {
              const { request } = scoreSaveFailure;
              void saveEditedScore(request.song, request.editAfterSave);
            }}
            className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-50"
          >
            重试保存
          </button>
        </div>
      )}

      {/* H4 Read-only Builtin Song Clone Prompt */}
      {showReadOnlyCloneBanner && isBuiltinSong && (
        <div
          data-testid="readonly-clone-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/45 bg-amber-500/15 px-4 py-3 text-xs text-amber-100"
        >
          <span>
            内置曲目为只读模板（不会篡改原曲），可一键克隆为自建副本后自由点音微调。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCloneAndEdit()}
              className="rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-slate-950 hover:bg-amber-400"
            >
              克隆为自建副本并微调
            </button>
            <button
              type="button"
              onClick={() => setShowReadOnlyCloneBanner(false)}
              className="rounded-lg bg-slate-900/80 px-2.5 py-1.5 font-semibold text-slate-300 hover:bg-slate-900"
            >
              取消
            </button>
          </div>
        </div>
      )}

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

      {/* Fingerstyle Practice Panel */}
      {isFingerstyle && (
        <div
          data-testid="fingerstyle-practice-panel"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-500/35 bg-violet-950/25 px-4 py-3"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="rounded-full border border-violet-400/40 bg-violet-500/20 px-2.5 py-0.5 text-xs font-bold text-violet-200">
              指弹练习
            </span>

            {/* Practice Mode Toggle: 跟弹模式 vs 等待音符 */}
            <div
              className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs"
              role="group"
              aria-label="指弹练习模式"
            >
              <button
                type="button"
                aria-pressed={fingerstyleMode === 'play-along'}
                onClick={() => handleSelectFingerstyleMode('play-along')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  fingerstyleMode === 'play-along'
                    ? 'bg-violet-500 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                跟弹模式
              </button>
              <button
                type="button"
                aria-pressed={fingerstyleMode === 'wait-for-note'}
                onClick={() => handleSelectFingerstyleMode('wait-for-note')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  fingerstyleMode === 'wait-for-note'
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                等待音符
              </button>
            </div>

            {/* Current Target Note Chip */}
            <div
              data-testid="fingerstyle-target-chip"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-1 font-mono text-xs text-amber-200"
            >
              <span className="text-slate-400">目标音：</span>
              <strong>{formatTabEventTarget(activeTabEvent)}</strong>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!activeTabEvent}
              onClick={() => {
                if (activeTabEvent) {
                  void audio.playTabEventPreview(activeTabEvent);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <Volume2 className="h-3.5 w-3.5" />
              试听该音
            </button>

            {fingerstyleMode === 'wait-for-note' && (
              <>
                <span className="font-mono text-xs text-slate-400">
                  {scorableTabEvents.length > 0
                    ? `${waitStepIndex + 1} / ${scorableTabEvents.length}`
                    : '0 / 0'}
                </span>
                <button
                  type="button"
                  disabled={scorableTabEvents.length === 0}
                  onClick={handleWaitStepNext}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  <StepForward className="h-3.5 w-3.5" />
                  下一音 (步进)
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Compact Single-Row Sheet-Music TAB Toolbar */}
      {displayStyle === 'tab' && (
        <div
          data-testid="tab-toolbar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 px-3.5 py-2 text-xs"
        >
          {/* Zoom Controls (100% / 125% / 150% / 200%) */}
          <div className="flex items-center gap-1.5" role="group" aria-label="四线谱缩放">
            <span className="text-slate-400">缩放：</span>
            <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950 p-0.5">
              {TAB_ZOOM_LEVELS.map((z: TabZoomLevel) => (
                <button
                  key={z}
                  type="button"
                  aria-pressed={tabPrefs.zoom === z}
                  onClick={() => handleUpdateTabPrefs({ zoom: z })}
                  className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition ${
                    tabPrefs.zoom === z
                      ? 'bg-sky-400 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {Math.round(z * 100)}%
                </button>
              ))}
            </div>
          </div>

          {/* Theme Toggle (纸谱 / 暗夜) */}
          <div className="flex items-center gap-1.5" role="group" aria-label="四线谱主题">
            <span className="text-slate-400">主题：</span>
            <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950 p-0.5">
              {(
                [
                  { id: 'paper', label: '纸谱' },
                  { id: 'dark', label: '暗夜' },
                ] as readonly { id: TabThemeId; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={tabPrefs.theme === opt.id}
                  onClick={() => handleUpdateTabPrefs({ theme: opt.id })}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    tabPrefs.theme === opt.id
                      ? opt.id === 'paper'
                        ? 'bg-amber-200 text-amber-950'
                        : 'bg-sky-400 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Feature Toggles (和弦图, 简谱, 按弦提示) */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="四线谱显示选项">
            <button
              type="button"
              aria-pressed={tabPrefs.showChordDiagrams}
              onClick={() =>
                handleUpdateTabPrefs({
                  showChordDiagrams: !tabPrefs.showChordDiagrams,
                })
              }
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                tabPrefs.showChordDiagrams
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
              }`}
            >
              和弦图
            </button>
            <button
              type="button"
              aria-pressed={tabPrefs.showNumberedNotation}
              onClick={() =>
                handleUpdateTabPrefs({
                  showNumberedNotation: !tabPrefs.showNumberedNotation,
                })
              }
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                tabPrefs.showNumberedNotation
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
              }`}
            >
              简谱
            </button>
            <button
              type="button"
              aria-pressed={tabPrefs.showFingeringHints}
              onClick={() =>
                handleUpdateTabPrefs({
                  showFingeringHints: !tabPrefs.showFingeringHints,
                })
              }
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                tabPrefs.showFingeringHints
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
              }`}
            >
              按弦提示
            </button>
          </div>
        </div>
      )}

      {/* 60fps Play-Along Canvas + H2 Count-In Overlay */}
      <div className="relative">
        <PlayAlongCanvas
          song={song}
          getCurrentTimeSec={audio.getCurrentTimeSec}
          isPlaying={isPlaying}
          loopRange={audio.state.loopRange}
          judgements={judgements}
          displayStyle={displayStyle}
          waitingTabEventId={waitingTabEvent?.id ?? null}
          tabZoom={tabPrefs.zoom}
          tabTheme={tabPrefs.theme}
          showTabChords={tabPrefs.showChordDiagrams}
          showNumberedNotation={tabPrefs.showNumberedNotation}
          onSeek={audio.seek}
          editMode={editMode}
          selectedEventId={editSelection?.eventId ?? null}
          onSelectTabNote={(hit) =>
            setEditSelection({
              kind: 'tab',
              eventId: hit.event.id,
              noteIndex: hit.noteIndex,
            })
          }
          onSelectChordEvent={(ev) =>
            setEditSelection({ kind: 'chord', eventId: ev.id })
          }
          className={
            displayStyle === 'tab'
              ? `h-72 w-full rounded-2xl border sm:h-80 md:h-[360px] ${
                  tabPrefs.theme === 'paper'
                    ? 'border-amber-200/80 bg-[#fffaf1]'
                    : 'border-slate-800 bg-slate-950'
                }`
              : 'h-64 w-full rounded-2xl border border-slate-800 bg-slate-900 sm:h-72'
          }
        />

        {countIn?.active && (
          <div
            data-testid="count-in-overlay"
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-slate-950/70 p-4 backdrop-blur-[2px]"
          >
            <div className="flex flex-wrap items-center justify-center gap-5 rounded-2xl border border-amber-400/50 bg-slate-900/95 px-6 py-4 shadow-2xl">
              <div className="flex flex-col items-center">
                <span className="rounded-full bg-amber-500/20 px-3 py-0.5 text-xs font-bold text-amber-300">
                  {countIn.reason === 'loop' ? '循环过渡拍' : '预备拍'}
                </span>
                <div
                  data-testid="count-in-beat-number"
                  className="mt-1 font-mono text-5xl font-black leading-none text-amber-400"
                >
                  {countIn.currentBeat}
                </div>
                <div className="mt-1 text-xs font-semibold text-slate-300">
                  第 {countIn.currentBeat} / {countIn.totalBeats} 拍
                </div>
                <div className="mt-2 flex items-center gap-1.5" aria-hidden="true">
                  {Array.from({ length: countIn.totalBeats }).map((_, idx) => {
                    const beatNum = idx + 1;
                    const active = beatNum === countIn.currentBeat;
                    const passed = beatNum < countIn.currentBeat;
                    return (
                      <span
                        key={beatNum}
                        className={`h-2.5 w-2.5 rounded-full transition ${
                          active
                            ? 'scale-125 bg-amber-400 shadow-sm shadow-amber-400/70'
                            : passed
                              ? 'bg-emerald-400/70'
                              : 'bg-slate-700'
                        }`}
                      />
                    );
                  })}
                </div>
              </div>

              {countIn.previewChordSymbol && (
                <div
                  data-testid="count-in-preview-chord"
                  className="flex flex-col items-center border-l border-slate-700/80 pl-5"
                >
                  <span className="text-[11px] font-semibold text-slate-400">
                    {countIn.reason === 'loop' ? '回跳起点和弦' : '首小节和弦'}
                  </span>
                  <span className="mt-0.5 text-lg font-extrabold text-amber-200">
                    {countIn.previewChordSymbol}
                  </span>
                  {countInPreviewVoicing && (
                    <ChordDiagramSvg voicing={countInPreviewVoicing} size="sm" className="mt-1" />
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* H4 Lightweight Tap-to-Edit Drawer */}
      {editMode && editSelection && (
        <ScoreEditDrawer
          song={song}
          selection={editSelection}
          onApplySong={handleApplyEditedSong}
          onPreviewNote={audio.playNotePreview}
          onPreviewChord={audio.playChordPreview}
          onClose={() => setEditSelection(null)}
        />
      )}
      {editMode && !editSelection && (
        <div
          data-testid="edit-mode-hint"
          className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2 text-xs text-amber-200"
        >
          微调模式已开启：点击上方谱面中的任意音符或和弦即可改弦、改品、微移拍位或替换和弦。
        </div>
      )}

      {/* Collapsible Fingering Hint Strip (Current + Next Action) */}
      {displayStyle === 'tab' && tabPrefs.showFingeringHints && (
        <FingeringHintStrip
          song={song}
          currentTimeSec={nowSec}
          theme={tabPrefs.theme}
          waitingTabEventId={waitingTabEvent?.id ?? null}
        />
      )}

      {/* Active-Beat Karaoke Indicator (mobile-friendly bar/beat + lyric readout) */}
      <div
        data-testid="karaoke-indicator"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/75 px-4 py-2 text-xs"
      >
        <span className="shrink-0 rounded-md bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-sky-300">
          第 {currentBar} 小节 · 第 {currentBeat} 拍
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {activeLyric ? (
            <span className="truncate rounded-md bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-200">
              {activeLyric.text}
            </span>
          ) : (
            <span className="text-slate-500">
              {songLyrics.length > 0 ? '间奏 / 准备演唱' : '纯乐器练习'}
            </span>
          )}
          {upcomingLyric && (
            <span className="truncate text-slate-400">
              下一拍：{upcomingLyric.text}
            </span>
          )}
        </div>
        {song.chords.length > 0 && (
          <span
            data-testid="next-chord-hint"
            data-hint-kind={nextChordHint.kind}
            className={`shrink-0 rounded-md px-2.5 py-0.5 text-[11px] font-bold ${
              nextChordHint.kind === 'hold'
                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : nextChordHint.kind === 'change'
                  ? 'border border-amber-500/40 bg-amber-500/15 text-amber-200'
                  : 'bg-slate-800 text-slate-400'
            }`}
          >
            {nextChordHint.label}
          </span>
        )}
      </div>

      {/* Section Quick Selector, Loop Options & H3 Virtual Capo */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {song.sections.length > 0 && (
            <>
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
                  className="text-xs text-rose-300 hover:underline"
                >
                  取消循环
                </button>
              )}
            </>
          )}

          {/* H2 Loop Count-In & Full-Song Loop Toggles */}
          <button
            type="button"
            aria-pressed={audio.state.loopCountInEnabled}
            onClick={() =>
              audio.setLoopCountInEnabled(!audio.state.loopCountInEnabled)
            }
            className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
              audio.state.loopCountInEnabled
                ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            循环过渡拍 {audio.state.loopCountInEnabled ? '开' : '关'}
          </button>
          <button
            type="button"
            aria-pressed={audio.state.fullSongLoopEnabled}
            onClick={() =>
              audio.setFullSongLoopEnabled(!audio.state.fullSongLoopEnabled)
            }
            className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
              audio.state.fullSongLoopEnabled
                ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
            }`}
          >
            整曲循环 {audio.state.fullSongLoopEnabled ? '开' : '关'}
          </button>
        </div>

        {/* H3 Virtual Capo (±6 semitones) */}
        <div
          data-testid="virtual-capo-control"
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <span className="font-semibold text-slate-400">变调夹：</span>
          <div className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5">
            <button
              type="button"
              aria-label="降低半音"
              disabled={transposeSemitones <= -6}
              onClick={() => handleChangeTranspose(transposeSemitones - 1)}
              className="rounded-md px-2 py-0.5 font-mono text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-35"
            >
              -
            </button>
            <span
              data-testid="transpose-value"
              className={`min-w-[4.5rem] px-2 text-center font-mono text-[11px] font-bold ${
                transposeSemitones === 0 ? 'text-slate-300' : 'text-amber-300'
              }`}
            >
              {transposeSemitones === 0
                ? '原调'
                : `${transposeSemitones > 0 ? '+' : ''}${transposeSemitones} 半音`}
            </span>
            <button
              type="button"
              aria-label="升高半音"
              disabled={transposeSemitones >= 6}
              onClick={() => handleChangeTranspose(transposeSemitones + 1)}
              className="rounded-md px-2 py-0.5 font-mono text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-35"
            >
              +
            </button>
          </div>
          {transposeSemitones !== 0 && (
            <button
              type="button"
              onClick={() => handleChangeTranspose(0)}
              className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-700"
            >
              归零
            </button>
          )}
          {hasAudioStems && transposeSemitones !== 0 && (
            <span
              data-testid="stem-transpose-hint"
              className="text-[11px] text-sky-300"
            >
              原曲分轨保持原调，移调仅作用于示范琴声
            </span>
          )}
        </div>
      </div>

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
            ) : mic.status === 'active' && isFingerstyle && mic.latestNote ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-mono font-semibold ${
                  mic.latestNote.isMatch
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                识别：{mic.latestNote.detectedNoteName ?? '--'} (
                {Math.round(mic.latestNote.frequencyHz)}Hz)
                {mic.latestNote.isMatch ? ' ✓' : ''}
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

      {/* Multi-Bus / 5-Stem Audio Mixer Console */}
      {hasAudioStems ? (
        <div
          data-testid="multi-stem-mixer"
          className="space-y-3 rounded-2xl border border-sky-500/30 bg-slate-900/85 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-sky-200">
              AI 5 轨音频调音台（实时静音 / 独立音量）
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={mixer.synthGuideEnabled !== false}
                onClick={() =>
                  audio.updateMixer({
                    synthGuideEnabled: mixer.synthGuideEnabled === false,
                  })
                }
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                  mixer.synthGuideEnabled !== false
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                合成示范 {mixer.synthGuideEnabled !== false ? '开' : '关'}
              </button>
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
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {(
              [
                {
                  key: 'original',
                  label: '原曲',
                  enabled: mixer.originalEnabled,
                  volume: mixer.originalVolume,
                  onToggle: () =>
                    audio.updateMixer({ originalEnabled: !mixer.originalEnabled }),
                  onVolume: (v: number) => audio.updateMixer({ originalVolume: v }),
                },
                {
                  key: 'vocals',
                  label: '人声',
                  enabled: mixer.vocalsEnabled ?? true,
                  volume: mixer.vocalsVolume ?? 0.85,
                  onToggle: () =>
                    audio.updateMixer({ vocalsEnabled: !(mixer.vocalsEnabled ?? true) }),
                  onVolume: (v: number) => audio.updateMixer({ vocalsVolume: v }),
                },
                {
                  key: 'accompaniment',
                  label: '伴奏',
                  enabled: mixer.accompanimentEnabled,
                  volume: mixer.accompanimentVolume,
                  onToggle: () =>
                    audio.updateMixer({
                      accompanimentEnabled: !mixer.accompanimentEnabled,
                    }),
                  onVolume: (v: number) => audio.updateMixer({ accompanimentVolume: v }),
                },
                {
                  key: 'drums',
                  label: '鼓组',
                  enabled: mixer.drumsEnabled ?? true,
                  volume: mixer.drumsVolume ?? 0.8,
                  onToggle: () =>
                    audio.updateMixer({ drumsEnabled: !(mixer.drumsEnabled ?? true) }),
                  onVolume: (v: number) => audio.updateMixer({ drumsVolume: v }),
                },
                {
                  key: 'bass',
                  label: '贝斯',
                  enabled: mixer.bassEnabled ?? true,
                  volume: mixer.bassVolume ?? 0.8,
                  onToggle: () =>
                    audio.updateMixer({ bassEnabled: !(mixer.bassEnabled ?? true) }),
                  onVolume: (v: number) => audio.updateMixer({ bassVolume: v }),
                },
              ] as const
            ).map((stem) => (
              <div
                key={stem.key}
                className="rounded-xl border border-slate-800 bg-slate-950/65 p-3"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold text-slate-200">{stem.label}</span>
                  <button
                    type="button"
                    aria-label={`${stem.label}开关`}
                    aria-pressed={stem.enabled}
                    onClick={stem.onToggle}
                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                      stem.enabled
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-slate-800 text-slate-500'
                    }`}
                  >
                    {stem.enabled ? (
                      <>
                        <Volume2 className="h-3 w-3" /> 开
                      </>
                    ) : (
                      <>
                        <VolumeX className="h-3 w-3" /> 静音
                      </>
                    )}
                  </button>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={stem.volume}
                  onChange={(e) => stem.onVolume(Number(e.target.value))}
                  aria-label={`${stem.label}音量`}
                  className="mt-2.5 w-full accent-sky-400"
                />
              </div>
            ))}
          </div>

          {/* Pitch-preserved Speed Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5">
            <span className="text-xs font-bold text-slate-200">
              变速不变调{' '}
              <span className="font-mono text-amber-300">
                {audio.state.playbackRate.toFixed(2)}x
              </span>
            </span>
            <input
              type="range"
              min={0.5}
              max={1.25}
              step={0.05}
              value={audio.state.playbackRate}
              onChange={(e) => audio.setPlaybackRate(Number(e.target.value))}
              aria-label="播放倍速"
              className="w-40 accent-amber-500 sm:w-56"
            />
            <div className="flex gap-1">
              {[0.5, 0.75, 1.0, 1.25].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => audio.setPlaybackRate(rate)}
                  className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold ${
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
      ) : (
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
      )}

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
        playStyle={song.meta.playStyle}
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
