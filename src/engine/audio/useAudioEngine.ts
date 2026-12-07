import { useCallback, useMemo, useState } from 'react';
import {
  DEFAULT_MIXER_STATE,
  type IAudioEngine,
  type LoopRange,
  type MixerState,
  type PlaybackState,
  type UkuSong,
  type UkuleleVoicing,
} from '../../contracts';

/**
 * Step 0 stub — Track A will replace this with the Master Clock + Lookahead Scheduler + Multi-Bus Synth hook.
 */
export function useAudioEngine(song: UkuSong | null): IAudioEngine {
  const [state, setState] = useState<PlaybackState>(() => ({
    status: song ? 'ready' : 'idle',
    currentTimeSec: 0,
    durationSec: song?.meta.durationSec ?? 0,
    playbackRate: 1,
    loopRange: null,
    mixer: DEFAULT_MIXER_STATE,
    activeSectionId: null,
    activeChordEventId: null,
    usingFallbackSynth: true,
  }));

  const play = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'playing' }));
  }, []);

  const pause = useCallback(() => {
    setState((prev) => ({ ...prev, status: 'paused' }));
  }, []);

  const stop = useCallback(() => {
    setState((prev) => ({ ...prev, status: 'ready', currentTimeSec: 0 }));
  }, []);

  const seek = useCallback((timeSec: number) => {
    setState((prev) => ({ ...prev, currentTimeSec: Math.max(0, timeSec) }));
  }, []);

  const setPlaybackRate = useCallback((rate: number) => {
    const clamped = Math.min(1.25, Math.max(0.5, rate));
    setState((prev) => ({ ...prev, playbackRate: clamped }));
  }, []);

  const setLoopRange = useCallback((range: LoopRange | null) => {
    setState((prev) => ({ ...prev, loopRange: range }));
  }, []);

  const updateMixer = useCallback((patch: Partial<MixerState>) => {
    setState((prev) => ({
      ...prev,
      mixer: { ...prev.mixer, ...patch },
    }));
  }, []);

  const getCurrentTimeSec = useCallback(() => state.currentTimeSec, [state.currentTimeSec]);
  const getAudioContextTimeSec = useCallback(() => 0, []);
  const playChordPreview = useCallback(async (_voicing: UkuleleVoicing) => {}, []);
  const playMetronomeClick = useCallback(async (_accent?: boolean) => {}, []);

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
      playMetronomeClick,
    ]
  );
}
