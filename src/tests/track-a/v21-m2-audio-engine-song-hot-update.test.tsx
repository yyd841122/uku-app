import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoopRange, UkuSong } from '../../contracts';
import { LookaheadScheduler } from '../../engine/audio/lookahead-scheduler';
import { MasterClock } from '../../engine/audio/master-clock';
import { MultiStemAudioPlayer } from '../../engine/audio/stem-player';
import { useAudioEngine } from '../../engine/audio/useAudioEngine';
import { editChordEvent } from '../../engine/score/score-editor';
import * as practiceDb from '../../storage/practice-db';

const SONG_ID = 'm2-hot-update-song';

/** 8 two-second chords in 4 bars (two chords per 8-beat bar), with stored audio stems. */
function makeStemSongFixture(): UkuSong {
  const chordSymbols = ['C', 'G', 'Am', 'F', 'D', 'Em', 'C', 'G'];
  const chordVoicingIds = [
    'C-open',
    'G-open',
    'Am-open',
    'F-open',
    'D-open',
    'Em-open',
    'C-open',
    'G-open',
  ];

  return {
    id: SONG_ID,
    meta: {
      title: 'M2 Hot Update Song',
      artist: 'Legion',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 8, beatUnit: 4 },
      durationSec: 16,
      difficulty: 'beginner',
      playStyle: 'strum',
      source: 'audio-ai',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'A段',
        startBar: 1,
        endBar: 4,
        startTimeSec: 0,
        endTimeSec: 16,
      },
    ],
    beatGrid: [],
    chords: chordSymbols.map((symbol, i) => ({
      id: `ch-${i + 1}`,
      sectionId: 'sec-1',
      bar: Math.floor(i / 2) + 1,
      beat: (i % 2) * 4 + 1,
      timeSec: i * 2,
      durationBeats: 4,
      durationSec: 2,
      symbol,
      voicingId: chordVoicingIds[i]!,
      strumPatternId: 'island-4-4',
    })),
    tabEvents: chordSymbols.map((symbol, i) => ({
      id: `tab-${i + 1}`,
      sectionId: 'sec-1',
      bar: Math.floor(i / 2) + 1,
      beat: (i % 2) * 4 + 1,
      timeSec: i * 2,
      durationBeats: 4,
      durationSec: 2,
      notes: [{ stringIndex: 2 as const, fret: 0, midi: 64 }],
      technique: 'pluck' as const,
      chordSymbol: symbol,
      scorable: true,
    })),
    tracks: {
      ukuleleRefNotes: [],
      audioStems: {
        originalKey: `${SONG_ID}:original`,
        vocalsKey: `${SONG_ID}:vocals`,
        accompanimentKey: `${SONG_ID}:accompaniment`,
      },
    },
  };
}

const AB_LOOP: LoopRange = {
  enabled: true,
  startSec: 4,
  endSec: 8,
  sectionId: 'sec-1',
  label: 'A-B',
};

const CUSTOM_MIXER = {
  vocalsVolume: 0.3,
  drumsEnabled: false,
  originalVolume: 0.5,
};

/**
 * A real tap-to-edit result: deleting chord `ch-5` (8s-10s) lets `ch-6` absorb the slot,
 * so `ch-6` now covers 8s-12s. Same song id, brand-new song object.
 */
function makeEditedSong(song: UkuSong): UkuSong {
  const edited = editChordEvent(song, 'ch-5', { remove: true });
  if (!edited.ok) throw new Error(edited.error);
  return edited.song;
}

let restoreAudioContext: (() => void) | null = null;

/** Minimal Web Audio stub so `useAudioEngine` builds its real MasterClock + LookaheadScheduler. */
function installFakeAudioContext(): void {
  const fakeGain = {
    gain: {
      value: 1,
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const fakeFilter = {
    type: 'lowpass',
    frequency: { value: 2000, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
    Q: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const fakeOsc = {
    type: 'triangle',
    frequency: { value: 440, setValueAtTime: vi.fn() },
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
  class FakeAudioContext {
    state = 'running';
    currentTime = 1.25;
    destination = {};
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {});
    createGain = vi.fn(() => fakeGain);
    createBiquadFilter = vi.fn(() => fakeFilter);
    createOscillator = vi.fn(() => fakeOsc);
  }
  const host = window as unknown as { AudioContext?: unknown };
  const original = host.AudioContext;
  host.AudioContext = FakeAudioContext;
  restoreAudioContext = () => {
    host.AudioContext = original;
  };
}

/** Builds the engine (clock + synth + scheduler) without starting playback or a count-in. */
async function startEngine(result: { current: ReturnType<typeof useAudioEngine> }): Promise<void> {
  await act(async () => {
    await result.current.playMetronomeClick();
  });
}

function renderEngineHook(song: UkuSong) {
  return renderHook(({ song }: { readonly song: UkuSong }) => useAudioEngine(song), {
    initialProps: { song },
    // The app mounts under <StrictMode> (src/main.tsx), which runs mount effects twice in development.
    reactStrictMode: true,
  });
}

afterEach(() => {
  cleanup();
  restoreAudioContext?.();
  restoreAudioContext = null;
  vi.restoreAllMocks();
});

describe('V2.1 M2 Track A — useAudioEngine same-song hot update (Posca R2 #1)', () => {
  it('keeps progress, A-B loop and mixer and does not reload stems when the same song arrives as an edited object', async () => {
    const song = makeStemSongFixture();
    const blob = new Blob(['stem'], { type: 'audio/wav' });
    const stemsSpy = vi
      .spyOn(practiceDb, 'getAllSongAudioStems')
      .mockResolvedValue({ vocals: blob, accompaniment: blob });
    const loadSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'loadFromStems')
      .mockImplementation(() => undefined);
    vi.spyOn(MultiStemAudioPlayer.prototype, 'hasStems').mockReturnValue(true);
    const disposeSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'dispose')
      .mockImplementation(() => undefined);

    const { result, rerender } = renderEngineHook(song);
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(1));
    const stemFetchesAfterMount = stemsSpy.mock.calls.length;

    // The user is 9 seconds into the song with an A-B loop and a custom mixer
    // (loop first: setting a loop re-reads the playhead, which is 0s before the engine exists)
    act(() => {
      result.current.setLoopRange(AB_LOOP);
      result.current.updateMixer(CUSTOM_MIXER);
      result.current.seek(9);
    });
    expect(result.current.state).toMatchObject({
      currentTimeSec: 9,
      loopRange: AB_LOOP,
      usingFallbackSynth: false,
    });

    const edited = makeEditedSong(song);
    expect(edited.id).toBe(song.id);
    rerender({ song: edited });
    await act(async () => {});

    // Regression (Posca R2 #1): the player used to jump back to 0s, drop the loop, reset the
    // mixer and dispose + reload the IndexedDB stems on every single edit.
    expect(result.current.state).toMatchObject({
      status: 'ready',
      currentTimeSec: 9,
      loopRange: AB_LOOP,
      mixer: { ...CUSTOM_MIXER, vocalsEnabled: true },
      usingFallbackSynth: false,
    });
    expect(stemsSpy.mock.calls.length).toBe(stemFetchesAfterMount);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(disposeSpy).not.toHaveBeenCalled();
  });

  it('still fully resets and reloads stems when the song id changes', async () => {
    const song = makeStemSongFixture();
    const blob = new Blob(['stem'], { type: 'audio/wav' });
    const stemsSpy = vi
      .spyOn(practiceDb, 'getAllSongAudioStems')
      .mockResolvedValue({ vocals: blob, accompaniment: blob });
    const loadSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'loadFromStems')
      .mockImplementation(() => undefined);
    vi.spyOn(MultiStemAudioPlayer.prototype, 'hasStems').mockReturnValue(true);
    const disposeSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'dispose')
      .mockImplementation(() => undefined);

    const { result, rerender } = renderEngineHook(song);
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.setLoopRange(AB_LOOP);
      result.current.updateMixer(CUSTOM_MIXER);
      result.current.seek(9);
    });
    expect(result.current.state).toMatchObject({
      currentTimeSec: 9,
      loopRange: AB_LOOP,
      mixer: { ...CUSTOM_MIXER, vocalsEnabled: true },
    });

    const otherSong: UkuSong = {
      ...song,
      id: 'm2-other-song',
      tracks: {
        ...song.tracks,
        audioStems: { vocalsKey: 'm2-other-song:vocals' },
      },
    };
    rerender({ song: otherSong });
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(2));

    expect(result.current.state).toMatchObject({
      status: 'ready',
      currentTimeSec: 0,
      loopRange: null,
      activeChordEventId: 'ch-1',
      mixer: { vocalsVolume: 0.85, drumsEnabled: true, originalVolume: 0.85 },
    });
    expect(stemsSpy).toHaveBeenLastCalledWith('m2-other-song');
    expect(disposeSpy).toHaveBeenCalled();
  });

  it('reloads stems when the stored stems a song refers to change under the same song id', async () => {
    const song = makeStemSongFixture();
    const blob = new Blob(['stem'], { type: 'audio/wav' });
    const stemsSpy = vi
      .spyOn(practiceDb, 'getAllSongAudioStems')
      .mockResolvedValue({ vocals: blob, accompaniment: blob });
    const loadSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'loadFromStems')
      .mockImplementation(() => undefined);
    vi.spyOn(MultiStemAudioPlayer.prototype, 'hasStems').mockReturnValue(true);
    vi.spyOn(MultiStemAudioPlayer.prototype, 'dispose').mockImplementation(() => undefined);

    const { result, rerender } = renderEngineHook(song);
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.seek(9);
      result.current.updateMixer(CUSTOM_MIXER);
    });

    // Forward-compatibility guard: today's writers key stems by song id and AI song ids are unique
    // per transcription, so this cannot happen yet. If stems are ever replaced under an existing
    // id, the player must throw away the old stems and reload instead of keeping them.
    const retranscribed: UkuSong = {
      ...song,
      tracks: {
        ...song.tracks,
        audioStems: {
          originalKey: `${SONG_ID}:original:v2`,
          vocalsKey: `${SONG_ID}:vocals:v2`,
          accompanimentKey: `${SONG_ID}:accompaniment:v2`,
        },
      },
    };
    rerender({ song: retranscribed });
    await waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(2));

    expect(result.current.state).toMatchObject({
      currentTimeSec: 0,
      mixer: { vocalsVolume: 0.85, drumsEnabled: true, originalVolume: 0.85 },
    });
    expect(stemsSpy).toHaveBeenLastCalledWith(SONG_ID);
  });

  it('leaves the initial highlight to the full reset on mount and on a song switch', async () => {
    vi.spyOn(practiceDb, 'getAllSongAudioStems').mockResolvedValue({});

    // Pickup: the first chord only starts at 0.5s, so a time lookup at 0s finds no active chord.
    // The full reset deliberately highlights the first section/chord instead.
    const withPickup = (song: UkuSong): UkuSong => ({
      ...song,
      chords: song.chords.map((c, i) => (i === 0 ? { ...c, timeSec: 0.5 } : c)),
    });

    const { result, rerender } = renderEngineHook(withPickup(makeStemSongFixture()));
    expect(result.current.state).toMatchObject({
      currentTimeSec: 0,
      activeSectionId: 'sec-1',
      activeChordEventId: 'ch-1',
    });

    rerender({ song: { ...withPickup(makeStemSongFixture()), id: 'm2-other-song' } });
    expect(result.current.state).toMatchObject({
      currentTimeSec: 0,
      activeSectionId: 'sec-1',
      activeChordEventId: 'ch-1',
    });
  });

  it('pushes the edit into the live clock and scheduler without stopping them', async () => {
    installFakeAudioContext();
    vi.spyOn(practiceDb, 'getAllSongAudioStems').mockResolvedValue({});
    const song = makeStemSongFixture();
    const { result, rerender } = renderEngineHook(song);
    await startEngine(result);

    const setDurationSpy = vi.spyOn(MasterClock.prototype, 'setDuration');
    const setSongSpy = vi.spyOn(LookaheadScheduler.prototype, 'setSong');
    const clockStopSpy = vi.spyOn(MasterClock.prototype, 'stop');
    const schedulerStopSpy = vi.spyOn(LookaheadScheduler.prototype, 'stop');

    // 9s sits on chord ch-5 (8s-10s)
    act(() => result.current.seek(9));
    expect(result.current.state.activeChordEventId).toBe('ch-5');

    const edited = makeEditedSong(song);
    // Pretend the edit also trimmed the song tail so the duration refresh is observable
    const trimmed: UkuSong = { ...edited, meta: { ...edited.meta, durationSec: 20 } };
    rerender({ song: trimmed });

    expect(setSongSpy).toHaveBeenCalledWith(trimmed);
    expect(setDurationSpy).toHaveBeenCalledWith(20);
    expect(setDurationSpy).toHaveBeenCalledTimes(1);
    expect(clockStopSpy).not.toHaveBeenCalled();
    expect(schedulerStopSpy).not.toHaveBeenCalled();
    // Progress is kept and the highlight now points at the chord that absorbed the deleted one
    expect(result.current.state).toMatchObject({
      currentTimeSec: 9,
      durationSec: 20,
      activeSectionId: 'sec-1',
      activeChordEventId: 'ch-6',
    });
    expect(result.current.getCurrentTimeSec()).toBe(9);
  });

  it('keeps the clock pinned to the loop end while a count-in-guarded A-B loop is active', async () => {
    installFakeAudioContext();
    vi.spyOn(practiceDb, 'getAllSongAudioStems').mockResolvedValue({});
    const song = makeStemSongFixture();
    const { result, rerender } = renderEngineHook(song);
    await startEngine(result);

    const setDurationSpy = vi.spyOn(MasterClock.prototype, 'setDuration');

    // Loop count-in is on by default: the clock must "end" at the loop end so the transition count-in can run
    act(() => result.current.setLoopRange(AB_LOOP));
    expect(setDurationSpy).toHaveBeenCalledTimes(1);
    expect(setDurationSpy).toHaveBeenLastCalledWith(AB_LOOP.endSec);

    const trimmed: UkuSong = {
      ...makeEditedSong(song),
      meta: { ...song.meta, durationSec: 20 },
    };
    rerender({ song: trimmed });

    // The song duration must not overwrite the loop end the loop logic pinned
    expect(setDurationSpy).toHaveBeenCalledTimes(1);
    expect(result.current.state.loopRange).toEqual(AB_LOOP);
    act(() => result.current.seek(30));
    expect(result.current.state.currentTimeSec).toBe(AB_LOOP.endSec);
  });
});
