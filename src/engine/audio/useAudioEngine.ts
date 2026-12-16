import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_MIXER_STATE,
  type CountInState,
  type IAudioEngine,
  type LoopRange,
  type MixerState,
  type PlaybackState,
  type PlaybackStatus,
  type SongAudioStems,
  type TabEvent,
  type UkuSong,
  type UkuleleVoicing,
} from '../../contracts';
import { getChordVoicingById, getChordVoicing, voicingToMidiNotes } from '../../data/chords-db';
import { getAllSongAudioStems } from '../../storage/practice-db';
import { computeCountInBeatDurationMs, getPreviewChordAtTime } from './count-in';
import { LookaheadScheduler } from './lookahead-scheduler';
import { createAudioContextTimeSource, MasterClock } from './master-clock';
import { MultiStemAudioPlayer } from './stem-player';
import { MultiBusSynthEngine } from './synth-engine';

function songHasStoredAudioStems(song: UkuSong | null): boolean {
  const stems = song?.tracks.audioStems;
  if (!stems) return false;
  return Boolean(
    stems.originalKey ||
      stems.vocalsKey ||
      stems.accompanimentKey ||
      stems.drumsKey ||
      stems.bassKey
  );
}

function songHasSeparatedStems(song: UkuSong | null): boolean {
  const stems = song?.tracks.audioStems;
  if (!stems) return false;
  return Boolean(
    stems.vocalsKey ||
      stems.accompanimentKey ||
      stems.drumsKey ||
      stems.bassKey
  );
}

function initialMixerForSong(song: UkuSong | null): MixerState {
  return {
    ...DEFAULT_MIXER_STATE,
    originalEnabled: !songHasSeparatedStems(song),
  };
}

/**
 * Stable fingerprint of the IndexedDB stems a song refers to. Two song objects with the same id
 * and the same fingerprint are the same audio source, however much their notes differ.
 */
function getAudioStemsSignature(stems: SongAudioStems | undefined): string {
  if (!stems) return '';
  return JSON.stringify([
    stems.originalKey ?? null,
    stems.vocalsKey ?? null,
    stems.accompanimentKey ?? null,
    stems.drumsKey ?? null,
    stems.bassKey ?? null,
  ]);
}

/**
 * Maps UI mixer state to the Web Audio synth engine mixer.
 * For V2.0 audio-stem songs, decouples the synth ukulele guide (`synthGuideEnabled`)
 * from the `original` WAV stem toggle (`originalEnabled`) so muting `original`
 * never silences the synth guide, and vice versa.
 */
export function toSynthMixer(mixer: MixerState, hasAudioStems: boolean): MixerState {
  if (!hasAudioStems) return mixer;
  return {
    ...mixer,
    originalEnabled: mixer.synthGuideEnabled !== false,
    originalVolume: 0.75,
  };
}

function findActiveIds(
  song: UkuSong | null,
  timeSec: number
): { sectionId: string | null; chordEventId: string | null } {
  if (!song) return { sectionId: null, chordEventId: null };

  let sectionId: string | null = null;
  for (const sec of song.sections) {
    if (timeSec >= sec.startTimeSec && timeSec < sec.endTimeSec) {
      sectionId = sec.id;
      break;
    }
  }

  let chordEventId: string | null = null;
  for (const ev of song.chords) {
    if (timeSec >= ev.timeSec && timeSec < ev.timeSec + ev.durationSec) {
      chordEventId = ev.id;
      break;
    }
  }

  return { sectionId, chordEventId };
}

/**
 * Full `IAudioEngine` React hook combining MasterClock, LookaheadScheduler,
 * and MultiBusSynthEngine (Original Ukulele + 4-instrument Accompaniment + Metronome).
 */
export function useAudioEngine(song: UkuSong | null): IAudioEngine {
  const ctxRef = useRef<AudioContext | null>(null);
  const clockRef = useRef<MasterClock | null>(null);
  const synthRef = useRef<MultiBusSynthEngine | null>(null);
  const schedulerRef = useRef<LookaheadScheduler | null>(null);
  const stemPlayerRef = useRef<MultiStemAudioPlayer | null>(null);
  const hasLoadedStemsRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  const songRef = useRef<UkuSong | null>(song);
  songRef.current = song;
  const mixerRef = useRef<MixerState>(initialMixerForSong(song));
  const rateRef = useRef<number>(1.0);
  const loopRef = useRef<LoopRange | null>(null);
  const pendingSeekRef = useRef<number>(0);
  const transposeRef = useRef<number>(0);
  const loopCountInEnabledRef = useRef<boolean>(true);
  const fullSongLoopEnabledRef = useRef<boolean>(false);
  const countInTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countInGenRef = useRef<number>(0);
  const countInActiveRef = useRef<boolean>(false);
  const statusRef = useRef<PlaybackStatus>(song ? 'ready' : 'idle');
  const prevClockTimeRef = useRef<number>(0);

  // Which song is playing is decided by its identity, not its object: tap-to-edit hands over a new
  // object for the same song on every click and must not be mistaken for a song switch.
  const songId = song?.id ?? null;
  const audioStemsSignature = getAudioStemsSignature(song?.tracks.audioStems);
  // Set before the first run and by the reset effect's cleanup (song switch / remount); the hot-update
  // effect consumes it, so a hot update never lands on top of a full reset.
  const hotUpdateSkipOnceRef = useRef(true);

  const [state, setState] = useState<PlaybackState>(() => ({
    status: song ? 'ready' : 'idle',
    currentTimeSec: 0,
    durationSec: song?.meta.durationSec ?? 0,
    playbackRate: 1.0,
    loopRange: null,
    mixer: initialMixerForSong(song),
    activeSectionId: song?.sections[0]?.id ?? null,
    activeChordEventId: song?.chords[0]?.id ?? null,
    usingFallbackSynth: true,
    transposeSemitones: 0,
    countIn: null,
    loopCountInEnabled: true,
    fullSongLoopEnabled: false,
  }));

  const cancelCountIn = useCallback(() => {
    countInGenRef.current += 1;
    countInActiveRef.current = false;
    if (countInTimerRef.current !== null) {
      clearTimeout(countInTimerRef.current);
      countInTimerRef.current = null;
    }
    setState((prev) => (prev.countIn ? { ...prev, countIn: null } : prev));
  }, []);

  const startCountIn = useCallback(
    (
      reason: 'start' | 'loop',
      targetStartSec: number,
      onComplete: () => void
    ) => {
      countInGenRef.current += 1;
      const gen = countInGenRef.current;
      if (countInTimerRef.current !== null) {
        clearTimeout(countInTimerRef.current);
        countInTimerRef.current = null;
      }

      const activeSong = songRef.current;
      const totalBeats = Math.max(
        1,
        Math.min(8, activeSong?.meta.timeSignature.beatsPerBar ?? 4)
      );
      const beatMs = computeCountInBeatDurationMs(
        activeSong?.meta.bpm ?? 100,
        rateRef.current
      );
      const preview = getPreviewChordAtTime(activeSong, targetStartSec);
      countInActiveRef.current = true;

      const scheduleBeat = (beat: number) => {
        if (gen !== countInGenRef.current) return;

        const nextCountIn: CountInState = {
          active: true,
          reason,
          currentBeat: beat,
          totalBeats,
          previewChordSymbol: preview?.symbol ?? null,
          previewVoicingId: preview?.voicingId ?? null,
        };
        setState((prev) => ({
          ...prev,
          status: 'playing',
          countIn: nextCountIn,
        }));
        synthRef.current?.playImmediateMetronomeClick(beat === 1);

        countInTimerRef.current = setTimeout(() => {
          if (gen !== countInGenRef.current) return;
          if (beat < totalBeats) {
            scheduleBeat(beat + 1);
          } else {
            countInTimerRef.current = null;
            countInActiveRef.current = false;
            setState((prev) => ({ ...prev, countIn: null }));
            onComplete();
          }
        }, beatMs);
      };

      scheduleBeat(1);
    },
    []
  );

  const syncClockLoopBoundary = useCallback((clock: MasterClock | null) => {
    if (!clock) return;
    const songDur = songRef.current?.meta.durationSec ?? 0;
    const loop = loopRef.current;
    if (
      loop &&
      loop.enabled &&
      loop.endSec > loop.startSec &&
      loopCountInEnabledRef.current
    ) {
      // Let MasterClock run cleanly up to loop.endSec without seamless wraparound so
      // LookaheadScheduler never pre-schedules the next cycle before the transition count-in
      // and never truncates the tail of the loop.
      clock.setLoopRange(null);
      clock.setDuration(loop.endSec);
      const cur = clock.getSongTimeSec();
      if (cur < loop.startSec || cur >= loop.endSec) {
        clock.seek(loop.startSec);
      }
    } else {
      clock.setDuration(songDur);
      clock.setLoopRange(loop);
    }
  }, []);

  const ensureEngine = useCallback((): {
    ctx: AudioContext;
    clock: MasterClock;
    synth: MultiBusSynthEngine;
    scheduler: LookaheadScheduler;
  } | null => {
    if (ctxRef.current && clockRef.current && synthRef.current && schedulerRef.current) {
      return {
        ctx: ctxRef.current,
        clock: clockRef.current,
        synth: synthRef.current,
        scheduler: schedulerRef.current,
      };
    }

    const AudioCtxCtor =
      typeof window !== 'undefined'
        ? window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext
        : undefined;
    if (!AudioCtxCtor) return null;

    const ctx = new AudioCtxCtor();
    const clock = new MasterClock(
      createAudioContextTimeSource(ctx),
      songRef.current?.meta.durationSec ?? 0
    );
    clock.setPlaybackRate(rateRef.current);
    syncClockLoopBoundary(clock);
    if (pendingSeekRef.current > 0) {
      clock.seek(pendingSeekRef.current);
    }
    const synth = new MultiBusSynthEngine(ctx);
    synth.updateMixer(
      toSynthMixer(mixerRef.current, songHasStoredAudioStems(songRef.current))
    );

    const scheduler = new LookaheadScheduler(clock, {
      onScheduleRefNote: (note, whenCtx, durSec) => {
        if (hasLoadedStemsRef.current && mixerRef.current.synthGuideEnabled === false) {
          return;
        }
        synth.scheduleUkuleleNote(
          note.midi + transposeRef.current,
          whenCtx,
          durSec,
          note.velocity,
          note.stringIndex
        );
      },
      onScheduleAccompanimentChord: (chord, whenCtx, durSec) => {
        if (hasLoadedStemsRef.current) return;
        const voicing =
          getChordVoicingById(chord.voicingId) ?? getChordVoicing(chord.symbol);
        if (!voicing) return;
        const shift = transposeRef.current;
        const midiNotes = voicingToMidiNotes(voicing, 'high-g').map((m) => m + shift);
        const isFingerstyle = songRef.current?.meta.playStyle === 'fingerstyle';
        synth.scheduleAccompanimentChord(
          midiNotes,
          whenCtx,
          durSec,
          isFingerstyle ? 0.35 : 0.68
        );
      },
      onScheduleBassNote: (note, whenCtx, durSec) => {
        if (hasLoadedStemsRef.current) return;
        synth.scheduleBassNote(
          note.midi + transposeRef.current,
          whenCtx,
          durSec,
          note.velocity
        );
      },
      onScheduleMetronome: (beat, whenCtx) => {
        synth.scheduleMetronomeClick(whenCtx, beat.isDownbeat ?? beat.beat === 1);
      },
      onEnded: () => {
        stemPlayerRef.current?.pause();

        // AB loop with transition count-in: reached exact loop.endSec cleanly
        const activeLoop = loopRef.current;
        if (
          activeLoop &&
          activeLoop.enabled &&
          activeLoop.endSec > activeLoop.startSec &&
          loopCountInEnabledRef.current &&
          songRef.current
        ) {
          const loopStart = activeLoop.startSec;
          clock.seek(loopStart);
          scheduler.resetCursor(loopStart);
          stemPlayerRef.current?.seek(loopStart);
          prevClockTimeRef.current = loopStart;

          startCountIn('loop', loopStart, () => {
            if (!isPlayingRef.current || !clockRef.current || !schedulerRef.current) {
              return;
            }
            const nextStart = loopRef.current?.enabled
              ? loopRef.current.startSec
              : loopStart;
            syncClockLoopBoundary(clockRef.current);
            clockRef.current.seek(nextStart);
            prevClockTimeRef.current = nextStart;
            clockRef.current.play();
            schedulerRef.current.resetCursor(nextStart);
            schedulerRef.current.start();
            if (stemPlayerRef.current?.hasStems()) {
              void stemPlayerRef.current.play(nextStart, rateRef.current);
            }
            const { sectionId, chordEventId } = findActiveIds(songRef.current, nextStart);
            setState((prev) => ({
              ...prev,
              status: 'playing',
              currentTimeSec: nextStart,
              activeSectionId: sectionId,
              activeChordEventId: chordEventId,
            }));
          });
          return;
        }

        if (fullSongLoopEnabledRef.current && songRef.current) {
          const restartFromStart = () => {
            if (!isPlayingRef.current || !clockRef.current || !schedulerRef.current) {
              return;
            }
            clockRef.current.seek(0);
            prevClockTimeRef.current = 0;
            clockRef.current.play();
            schedulerRef.current.resetCursor(0);
            schedulerRef.current.start();
            if (stemPlayerRef.current?.hasStems()) {
              void stemPlayerRef.current.play(0, rateRef.current);
            }
            const { sectionId, chordEventId } = findActiveIds(songRef.current, 0);
            setState((prev) => ({
              ...prev,
              status: 'playing',
              currentTimeSec: 0,
              activeSectionId: sectionId,
              activeChordEventId: chordEventId,
            }));
          };

          if (loopCountInEnabledRef.current) {
            clock.seek(0);
            prevClockTimeRef.current = 0;
            startCountIn('loop', 0, restartFromStart);
          } else {
            restartFromStart();
          }
          return;
        }

        isPlayingRef.current = false;
        statusRef.current = 'ended';
        setState((prev) => ({
          ...prev,
          status: 'ended',
          countIn: null,
          currentTimeSec: songRef.current?.meta.durationSec ?? prev.durationSec,
        }));
      },
    });

    if (songRef.current) {
      scheduler.setSong(songRef.current);
    }

    ctxRef.current = ctx;
    clockRef.current = clock;
    synthRef.current = synth;
    schedulerRef.current = scheduler;

    return { ctx, clock, synth, scheduler };
  }, [startCountIn, syncClockLoopBoundary]);

  // Reset playback state & hydrate multi-stem audio player whenever the song identity changes.
  // Keyed on identity (not the object), so it reads the newest object through songRef.
  useEffect(() => {
    let cancelled = false;
    const song = songRef.current;
    cancelCountIn();
    isPlayingRef.current = false;
    statusRef.current = song ? 'ready' : 'idle';
    pendingSeekRef.current = 0;
    prevClockTimeRef.current = 0;
    loopRef.current = null;
    schedulerRef.current?.stop();
    clockRef.current?.stop();
    stemPlayerRef.current?.dispose();
    stemPlayerRef.current = null;
    hasLoadedStemsRef.current = false;

    const nextMixer = initialMixerForSong(song);
    mixerRef.current = nextMixer;
    synthRef.current?.updateMixer(
      toSynthMixer(nextMixer, songHasStoredAudioStems(song))
    );

    clockRef.current?.setDuration(song?.meta.durationSec ?? 0);
    clockRef.current?.setLoopRange(null);
    schedulerRef.current?.setSong(song);

    setState((prev) => ({
      ...prev,
      status: song ? 'ready' : 'idle',
      currentTimeSec: 0,
      durationSec: song?.meta.durationSec ?? 0,
      loopRange: null,
      countIn: null,
      mixer: nextMixer,
      activeSectionId: song?.sections[0]?.id ?? null,
      activeChordEventId: song?.chords[0]?.id ?? null,
    }));

    if (song && songHasStoredAudioStems(song)) {
      void getAllSongAudioStems(song.id).then((stems) => {
        if (cancelled) return;
        if (Object.keys(stems).length === 0) return;
        const player = new MultiStemAudioPlayer({
          audioContext: ctxRef.current,
        });
        player.loadFromStems(stems);
        player.setPlaybackRate(rateRef.current);
        player.applyMixer(mixerRef.current);
        stemPlayerRef.current = player;
        hasLoadedStemsRef.current = player.hasStems();

        // If playback already started (and is not in count-in) while IndexedDB stems were hydrating, join immediately
        if (isPlayingRef.current && !countInActiveRef.current && player.hasStems()) {
          const startSec =
            clockRef.current?.getSongTimeSec() ?? pendingSeekRef.current;
          void player.play(startSec, rateRef.current);
        }

        setState((prev) => ({
          ...prev,
          usingFallbackSynth: !player.hasStems(),
        }));
      });
    }

    return () => {
      cancelled = true;
      hotUpdateSkipOnceRef.current = true;
      cancelCountIn();
      isPlayingRef.current = false;
      stemPlayerRef.current?.dispose();
      stemPlayerRef.current = null;
      hasLoadedStemsRef.current = false;
    };
  }, [songId, audioStemsSignature, cancelCountIn]);

  // Lightweight same-song hot update (a tap-to-edit revision of the current song): refresh only
  // what an edit can change. Playhead, A-B loop, mixer and the stems already loaded stay as they are.
  useEffect(() => {
    if (hotUpdateSkipOnceRef.current) {
      hotUpdateSkipOnceRef.current = false;
      return;
    }
    if (!song) return;

    // While a transition count-in guards an A-B loop, syncClockLoopBoundary pins the clock to the
    // loop end so playback "ends" there; the song duration must not overwrite that.
    const loop = loopRef.current;
    const loopPinsClockEnd =
      loop !== null &&
      loop.enabled &&
      loop.endSec > loop.startSec &&
      loopCountInEnabledRef.current;
    if (!loopPinsClockEnd) {
      clockRef.current?.setDuration(song.meta.durationSec);
    }
    schedulerRef.current?.setSong(song);

    const durationSec = song.meta.durationSec;
    setState((prev) => {
      const t = clockRef.current?.getSongTimeSec() ?? prev.currentTimeSec;
      const { sectionId, chordEventId } = findActiveIds(song, t);
      if (
        prev.durationSec === durationSec &&
        prev.activeSectionId === sectionId &&
        prev.activeChordEventId === chordEventId
      ) {
        return prev;
      }
      return {
        ...prev,
        durationSec,
        activeSectionId: sectionId,
        activeChordEventId: chordEventId,
      };
    });
  }, [song]);

  // Low-frequency UI clock sync (~10Hz) while playing — Canvas uses getCurrentTimeSec() at 60fps
  useEffect(() => {
    if (state.status !== 'playing') return;
    const id = setInterval(() => {
      if (countInActiveRef.current) return;
      const clock = clockRef.current;
      if (!clock || !clock.getIsPlaying()) return;
      const t = clock.getSongTimeSec();

      prevClockTimeRef.current = t;
      stemPlayerRef.current?.syncTick(t);
      const { sectionId, chordEventId } = findActiveIds(songRef.current, t);
      const usingFallback = hasLoadedStemsRef.current
        ? false
        : (synthRef.current?.isUsingFallbackSynth() ?? true);

      setState((prev) => ({
        ...prev,
        currentTimeSec: t,
        activeSectionId: sectionId,
        activeChordEventId: chordEventId,
        usingFallbackSynth: usingFallback,
      }));
    }, 100);
    return () => clearInterval(id);
  }, [state.status]);

  // Teardown on unmount
  useEffect(() => {
    return () => {
      cancelCountIn();
      schedulerRef.current?.stop();
      stemPlayerRef.current?.dispose();
      stemPlayerRef.current = null;
      hasLoadedStemsRef.current = false;
      synthRef.current?.dispose();
      if (ctxRef.current && typeof ctxRef.current.close === 'function') {
        void ctxRef.current.close();
      }
    };
  }, [cancelCountIn]);

  const play = useCallback(async () => {
    if (countInActiveRef.current || isPlayingRef.current) return;
    const engine = ensureEngine();
    if (!engine || !songRef.current) return;

    const prevStatus = statusRef.current;
    isPlayingRef.current = true;
    statusRef.current = 'playing';

    if (engine.ctx.state === 'suspended') {
      await engine.ctx.resume();
      if (!isPlayingRef.current) return;
    }
    engine.synth.ensureInstrumentLoaded(engine.synth.getMixerState().accompanimentInstrument);

    const shouldCountIn =
      prevStatus === 'ready' || prevStatus === 'ended' || prevStatus === 'idle';

    const startPlaybackNow = (targetSec?: number) => {
      if (!isPlayingRef.current) return;
      syncClockLoopBoundary(engine.clock);
      if (targetSec !== undefined) {
        engine.clock.seek(targetSec);
      }
      const startSec = engine.clock.getSongTimeSec();
      prevClockTimeRef.current = startSec;
      engine.clock.play();
      engine.scheduler.start();
      if (stemPlayerRef.current?.hasStems()) {
        void stemPlayerRef.current.play(startSec, rateRef.current);
      }
      setState((prev) => ({
        ...prev,
        status: 'playing',
        currentTimeSec: startSec,
        usingFallbackSynth: hasLoadedStemsRef.current
          ? false
          : engine.synth.isUsingFallbackSynth(),
      }));
    };

    if (shouldCountIn) {
      syncClockLoopBoundary(engine.clock);
      const targetStartSec =
        prevStatus === 'ended'
          ? (loopRef.current?.enabled ? loopRef.current.startSec : 0)
          : engine.clock.getSongTimeSec();
      engine.clock.seek(targetStartSec);
      prevClockTimeRef.current = targetStartSec;
      setState((prev) => ({
        ...prev,
        status: 'playing',
        currentTimeSec: targetStartSec,
        usingFallbackSynth: hasLoadedStemsRef.current
          ? false
          : engine.synth.isUsingFallbackSynth(),
      }));
      startCountIn('start', targetStartSec, () => startPlaybackNow(targetStartSec));
      return;
    }

    startPlaybackNow();
  }, [ensureEngine, startCountIn, syncClockLoopBoundary]);

  const pause = useCallback(() => {
    cancelCountIn();
    isPlayingRef.current = false;
    statusRef.current = statusRef.current === 'idle' ? 'idle' : 'paused';
    schedulerRef.current?.stop();
    stemPlayerRef.current?.pause();
    clockRef.current?.pause();
    const t = clockRef.current?.getSongTimeSec() ?? 0;
    prevClockTimeRef.current = t;
    setState((prev) => ({
      ...prev,
      status: prev.status === 'idle' ? 'idle' : 'paused',
      countIn: null,
      currentTimeSec: t,
    }));
  }, [cancelCountIn]);

  const stop = useCallback(() => {
    cancelCountIn();
    isPlayingRef.current = false;
    statusRef.current = songRef.current ? 'ready' : 'idle';
    pendingSeekRef.current = 0;
    schedulerRef.current?.stop();
    stemPlayerRef.current?.stop();
    clockRef.current?.stop();
    const t = clockRef.current?.getSongTimeSec() ?? 0;
    prevClockTimeRef.current = t;
    const { sectionId, chordEventId } = findActiveIds(songRef.current, t);
    setState((prev) => ({
      ...prev,
      status: songRef.current ? 'ready' : 'idle',
      countIn: null,
      currentTimeSec: t,
      activeSectionId: sectionId,
      activeChordEventId: chordEventId,
    }));
  }, [cancelCountIn]);

  const seek = useCallback(
    (timeSec: number) => {
      const wasCountingIn = countInActiveRef.current;
      cancelCountIn();
      const duration = songRef.current?.meta.durationSec ?? 0;
      const clamped =
        duration > 0 ? Math.min(duration, Math.max(0, timeSec)) : Math.max(0, timeSec);
      pendingSeekRef.current = clamped;
      prevClockTimeRef.current = clamped;
      clockRef.current?.seek(clamped);
      const t = clockRef.current?.getSongTimeSec() ?? clamped;
      schedulerRef.current?.resetCursor(t);
      stemPlayerRef.current?.seek(t);
      if (wasCountingIn && isPlayingRef.current) {
        clockRef.current?.play();
        schedulerRef.current?.start();
        if (stemPlayerRef.current?.hasStems()) {
          void stemPlayerRef.current.play(t, rateRef.current);
        }
      }
      const { sectionId, chordEventId } = findActiveIds(songRef.current, t);
      setState((prev) => ({
        ...prev,
        countIn: null,
        currentTimeSec: t,
        activeSectionId: sectionId,
        activeChordEventId: chordEventId,
      }));
    },
    [cancelCountIn]
  );

  const setPlaybackRate = useCallback((rate: number) => {
    const clamped = Math.min(1.25, Math.max(0.5, rate));
    rateRef.current = clamped;
    clockRef.current?.setPlaybackRate(clamped);
    stemPlayerRef.current?.setPlaybackRate(clamped);
    setState((prev) => ({ ...prev, playbackRate: clamped }));
  }, []);

  const setLoopRange = useCallback(
    (range: LoopRange | null) => {
      loopRef.current = range;
      syncClockLoopBoundary(clockRef.current);
      const t = clockRef.current?.getSongTimeSec() ?? 0;
      prevClockTimeRef.current = t;
      schedulerRef.current?.resetCursor(t);
      stemPlayerRef.current?.seek(t);
      setState((prev) => ({
        ...prev,
        loopRange: range,
        currentTimeSec: t,
      }));
    },
    [syncClockLoopBoundary]
  );

  const setTransposeSemitones = useCallback((semitones: number) => {
    const clamped = Math.max(-6, Math.min(6, Math.round(semitones)));
    transposeRef.current = clamped;
    setState((prev) => ({ ...prev, transposeSemitones: clamped }));
  }, []);

  const setLoopCountInEnabled = useCallback(
    (enabled: boolean) => {
      loopCountInEnabledRef.current = enabled;
      syncClockLoopBoundary(clockRef.current);
      setState((prev) => ({ ...prev, loopCountInEnabled: enabled }));
    },
    [syncClockLoopBoundary]
  );

  const setFullSongLoopEnabled = useCallback((enabled: boolean) => {
    fullSongLoopEnabledRef.current = enabled;
    setState((prev) => ({ ...prev, fullSongLoopEnabled: enabled }));
  }, []);

  const updateMixer = useCallback(
    (patch: Partial<MixerState>) => {
      const nextMixer: MixerState = { ...mixerRef.current, ...patch };
      mixerRef.current = nextMixer;
      synthRef.current?.updateMixer(
        toSynthMixer(nextMixer, songHasStoredAudioStems(songRef.current))
      );
      stemPlayerRef.current?.applyMixer(nextMixer);
      setState((prev) => ({
        ...prev,
        mixer: nextMixer,
      }));
    },
    []
  );

  const getCurrentTimeSec = useCallback(() => {
    return clockRef.current ? clockRef.current.getSongTimeSec() : state.currentTimeSec;
  }, [state.currentTimeSec]);

  const getAudioContextTimeSec = useCallback(() => {
    return clockRef.current ? clockRef.current.getRawAudioTimeSec() : 0;
  }, []);

  const playChordPreview = useCallback(
    async (voicing: UkuleleVoicing) => {
      const engine = ensureEngine();
      if (!engine) return;
      if (engine.ctx.state === 'suspended') {
        await engine.ctx.resume();
      }
      engine.synth.playChordPreview(voicing, transposeRef.current);
    },
    [ensureEngine]
  );

  const playNotePreview = useCallback(
    async (midi: number, stringIndex?: 0 | 1 | 2 | 3) => {
      const engine = ensureEngine();
      if (!engine) return;
      if (engine.ctx.state === 'suspended') {
        await engine.ctx.resume();
      }
      engine.synth.playNotePreview(midi, stringIndex, transposeRef.current);
    },
    [ensureEngine]
  );

  const playTabEventPreview = useCallback(
    async (event: TabEvent) => {
      const engine = ensureEngine();
      if (!engine) return;
      if (engine.ctx.state === 'suspended') {
        await engine.ctx.resume();
      }
      engine.synth.playTabEventPreview(event, transposeRef.current);
    },
    [ensureEngine]
  );

  const playMetronomeClick = useCallback(
    async (accent = false) => {
      const engine = ensureEngine();
      if (!engine) return;
      if (engine.ctx.state === 'suspended') {
        await engine.ctx.resume();
      }
      engine.synth.playImmediateMetronomeClick(accent);
    },
    [ensureEngine]
  );

  return useMemo<IAudioEngine>(
    () => ({
      state,
      play,
      pause,
      stop,
      seek,
      setPlaybackRate,
      setLoopRange,
      setTransposeSemitones,
      setLoopCountInEnabled,
      setFullSongLoopEnabled,
      updateMixer,
      getCurrentTimeSec,
      getAudioContextTimeSec,
      playChordPreview,
      playNotePreview,
      playTabEventPreview,
      playMetronomeClick,
    }),
    [
      state,
      play,
      pause,
      stop,
      seek,
      setPlaybackRate,
      setLoopRange,
      setTransposeSemitones,
      setLoopCountInEnabled,
      setFullSongLoopEnabled,
      updateMixer,
      getCurrentTimeSec,
      getAudioContextTimeSec,
      playChordPreview,
      playNotePreview,
      playTabEventPreview,
      playMetronomeClick,
    ]
  );
}
