import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_MIXER_STATE,
  type IAudioEngine,
  type LoopRange,
  type MixerState,
  type PlaybackState,
  type TabEvent,
  type UkuSong,
  type UkuleleVoicing,
} from '../../contracts';
import { getChordVoicingById, getChordVoicing, voicingToMidiNotes } from '../../data/chords-db';
import { getAllSongAudioStems } from '../../storage/practice-db';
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
  }));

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
    clock.setLoopRange(loopRef.current);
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
          note.midi,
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
        const midiNotes = voicingToMidiNotes(voicing, 'high-g');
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
        synth.scheduleBassNote(note.midi, whenCtx, durSec, note.velocity);
      },
      onScheduleMetronome: (beat, whenCtx) => {
        synth.scheduleMetronomeClick(whenCtx, beat.isDownbeat ?? beat.beat === 1);
      },
      onEnded: () => {
        isPlayingRef.current = false;
        stemPlayerRef.current?.pause();
        setState((prev) => ({
          ...prev,
          status: 'ended',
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
  }, []);

  // Reset playback state & hydrate multi-stem audio player whenever song changes
  useEffect(() => {
    let cancelled = false;
    isPlayingRef.current = false;
    pendingSeekRef.current = 0;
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

        // If playback already started while IndexedDB stems were hydrating, join immediately
        if (isPlayingRef.current && player.hasStems()) {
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
      isPlayingRef.current = false;
      stemPlayerRef.current?.dispose();
      stemPlayerRef.current = null;
      hasLoadedStemsRef.current = false;
    };
  }, [song]);

  // Low-frequency UI clock sync (~10Hz) while playing — Canvas uses getCurrentTimeSec() at 60fps
  useEffect(() => {
    if (state.status !== 'playing') return;
    const id = setInterval(() => {
      const clock = clockRef.current;
      if (!clock) return;
      const t = clock.getSongTimeSec();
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
      schedulerRef.current?.stop();
      stemPlayerRef.current?.dispose();
      stemPlayerRef.current = null;
      hasLoadedStemsRef.current = false;
      synthRef.current?.dispose();
      if (ctxRef.current && typeof ctxRef.current.close === 'function') {
        void ctxRef.current.close();
      }
    };
  }, []);

  const play = useCallback(async () => {
    const engine = ensureEngine();
    if (!engine || !songRef.current) return;

    if (engine.ctx.state === 'suspended') {
      await engine.ctx.resume();
    }
    engine.synth.ensureInstrumentLoaded(engine.synth.getMixerState().accompanimentInstrument);
    isPlayingRef.current = true;
    engine.clock.play();
    engine.scheduler.start();
    if (stemPlayerRef.current?.hasStems()) {
      void stemPlayerRef.current.play(engine.clock.getSongTimeSec(), rateRef.current);
    }

    setState((prev) => ({
      ...prev,
      status: 'playing',
      usingFallbackSynth: hasLoadedStemsRef.current
        ? false
        : engine.synth.isUsingFallbackSynth(),
    }));
  }, [ensureEngine]);

  const pause = useCallback(() => {
    isPlayingRef.current = false;
    schedulerRef.current?.stop();
    stemPlayerRef.current?.pause();
    clockRef.current?.pause();
    const t = clockRef.current?.getSongTimeSec() ?? 0;
    setState((prev) => ({
      ...prev,
      status: prev.status === 'idle' ? 'idle' : 'paused',
      currentTimeSec: t,
    }));
  }, []);

  const stop = useCallback(() => {
    isPlayingRef.current = false;
    pendingSeekRef.current = 0;
    schedulerRef.current?.stop();
    stemPlayerRef.current?.stop();
    clockRef.current?.stop();
    const t = clockRef.current?.getSongTimeSec() ?? 0;
    const { sectionId, chordEventId } = findActiveIds(songRef.current, t);
    setState((prev) => ({
      ...prev,
      status: songRef.current ? 'ready' : 'idle',
      currentTimeSec: t,
      activeSectionId: sectionId,
      activeChordEventId: chordEventId,
    }));
  }, []);

  const seek = useCallback((timeSec: number) => {
    const duration = songRef.current?.meta.durationSec ?? 0;
    const clamped =
      duration > 0 ? Math.min(duration, Math.max(0, timeSec)) : Math.max(0, timeSec);
    pendingSeekRef.current = clamped;
    clockRef.current?.seek(clamped);
    const t = clockRef.current?.getSongTimeSec() ?? clamped;
    schedulerRef.current?.resetCursor(t);
    stemPlayerRef.current?.seek(t);
    const { sectionId, chordEventId } = findActiveIds(songRef.current, t);
    setState((prev) => ({
      ...prev,
      currentTimeSec: t,
      activeSectionId: sectionId,
      activeChordEventId: chordEventId,
    }));
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    const clamped = Math.min(1.25, Math.max(0.5, rate));
    rateRef.current = clamped;
    clockRef.current?.setPlaybackRate(clamped);
    stemPlayerRef.current?.setPlaybackRate(clamped);
    setState((prev) => ({ ...prev, playbackRate: clamped }));
  }, []);

  const setLoopRange = useCallback((range: LoopRange | null) => {
    loopRef.current = range;
    clockRef.current?.setLoopRange(range);
    const t = clockRef.current?.getSongTimeSec() ?? 0;
    schedulerRef.current?.resetCursor(t);
    stemPlayerRef.current?.seek(t);
    setState((prev) => ({
      ...prev,
      loopRange: range,
      currentTimeSec: t,
    }));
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
      engine.synth.playChordPreview(voicing);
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
      engine.synth.playNotePreview(midi, stringIndex);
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
      engine.synth.playTabEventPreview(event);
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
