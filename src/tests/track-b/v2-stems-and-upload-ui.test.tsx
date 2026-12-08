import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_MIXER_STATE,
  type AudioStemRole,
  type SidecarHealth,
  type TranscriptionProgress,
  type TranscriptionResult,
  type UkuSong,
} from '../../contracts';
import { STARTER_SONGS } from '../../data/starter-songs';
import {
  AudioUploadPanel,
  scaleSongBpm,
  validateAudioFile,
} from '../../components/AudioUploadPanel';
import {
  MultiStemAudioPlayer,
  type StemMediaElement,
} from '../../engine/audio/stem-player';
import { toSynthMixer, useAudioEngine } from '../../engine/audio/useAudioEngine';
import { MultiBusSynthEngine } from '../../engine/audio/synth-engine';
import type { HybridTranscriptionService } from '../../engine/transcription';
import { PlayAlongPage } from '../../pages/PlayAlongPage';
import { SongsPage } from '../../pages/SongsPage';
import * as practiceDb from '../../storage/practice-db';

function makeMockStemElement(): StemMediaElement & {
  playCalls: number;
  pauseCalls: number;
} {
  const el = {
    src: '',
    currentTime: 0,
    playbackRate: 1,
    volume: 1,
    muted: false,
    preload: 'none',
    paused: true,
    preservesPitch: false,
    webkitPreservesPitch: false,
    mozPreservesPitch: false,
    playCalls: 0,
    pauseCalls: 0,
    play() {
      el.paused = false;
      el.playCalls += 1;
      return Promise.resolve();
    },
    pause() {
      el.paused = true;
      el.pauseCalls += 1;
    },
  };
  return el;
}

function makeAiStemSongFixture(): UkuSong {
  return {
    id: 'ai-song-v2-demo',
    meta: {
      title: '海风小调 AI Demo',
      artist: 'Local Audio',
      key: 'C',
      capo: 2,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 16,
      difficulty: 'beginner',
      playStyle: 'strum',
      tags: ['AI扒谱'],
      source: 'audio-ai',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'A段',
        startBar: 1,
        endBar: 8,
        startTimeSec: 0,
        endTimeSec: 16,
      },
    ],
    beatGrid: [
      { bar: 1, beat: 1, timeSec: 0, isDownbeat: true },
      { bar: 1, beat: 2, timeSec: 0.5 },
      { bar: 1, beat: 3, timeSec: 1.0 },
      { bar: 1, beat: 4, timeSec: 1.5 },
      { bar: 2, beat: 1, timeSec: 2.0, isDownbeat: true },
    ],
    chords: [
      {
        id: 'ch-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 4,
        durationSec: 2.0,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'island-4-4',
      },
      {
        id: 'ch-2',
        sectionId: 'sec-1',
        bar: 2,
        beat: 1,
        timeSec: 2.0,
        durationBeats: 4,
        durationSec: 2.0,
        symbol: 'G',
        voicingId: 'G-open',
        strumPatternId: 'island-4-4',
      },
    ],
    tabEvents: [
      {
        id: 'tab-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 2,
        durationSec: 1.0,
        notes: [{ stringIndex: 3, fret: 3, midi: 72 }],
        technique: 'strum_down',
        chordSymbol: 'C',
        scorable: true,
      },
    ],
    aiMeta: {
      engine: 'sidecar',
      stemsSeparated: true,
      lyricsAligned: true,
      suggestedCapo: 2,
      enginesUsed: ['htdemucs', 'beat_this', 'faster-whisper'],
    },
    tracks: {
      ukuleleRefNotes: [],
      audioStems: {
        originalKey: 'ai-song-v2-demo:original',
        vocalsKey: 'ai-song-v2-demo:vocals',
        accompanimentKey: 'ai-song-v2-demo:accompaniment',
        drumsKey: 'ai-song-v2-demo:drums',
        bassKey: 'ai-song-v2-demo:bass',
      },
    },
  };
}

function createStubCanvas2D() {
  const grad = { addColorStop: vi.fn() };
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    setLineDash: vi.fn(),
    setTransform: vi.fn(),
    createLinearGradient: vi.fn(() => grad),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    fillText: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;
}

describe('V2.0 Track B — MultiStemAudioPlayer, AudioUploadPanel, SongsPage & 5-Stem Mixer', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
      createStubCanvas2D()
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('MultiStemAudioPlayer syncs stems, routes 5-stem mute/volume, preserves pitch at 0.5x-1.25x, corrects >40ms drift & A-B loop wrap, and revokes ObjectURLs', async () => {
    const elementsByRole: Partial<Record<AudioStemRole, ReturnType<typeof makeMockStemElement>>> =
      {};
    const createdOrder: AudioStemRole[] = [];
    const roles: AudioStemRole[] = ['original', 'vocals', 'accompaniment', 'drums', 'bass'];
    let urlSeq = 0;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];

    const player = new MultiStemAudioPlayer({
      createAudioElement: () => {
        const role = roles[createdOrder.length % roles.length]!;
        const el = makeMockStemElement();
        elementsByRole[role] = el;
        createdOrder.push(role);
        return el;
      },
      createObjectURL: () => {
        const u = `blob:stem-${++urlSeq}`;
        createdUrls.push(u);
        return u;
      },
      revokeObjectURL: (u) => {
        revokedUrls.push(u);
      },
    });

    const blob = new Blob(['fake-audio'], { type: 'audio/wav' });
    player.loadFromStems({
      original: blob,
      vocals: blob,
      accompaniment: blob,
      drums: blob,
      bass: blob,
    });

    expect(player.hasStems()).toBe(true);
    expect(player.getTrackCount()).toBe(5);
    expect(createdUrls).toHaveLength(5);

    // Pitch preservation & playbackRate clamping across 0.5x - 1.25x
    await player.play(2.5, 0.75);
    for (const r of roles) {
      const el = elementsByRole[r]!;
      expect(el.currentTime).toBe(2.5);
      expect(el.playbackRate).toBe(0.75);
      expect(el.preservesPitch).toBe(true);
      expect(el.webkitPreservesPitch).toBe(true);
      expect(el.mozPreservesPitch).toBe(true);
      expect(el.playCalls).toBe(1);
    }

    player.setPlaybackRate(1.25);
    expect(elementsByRole.vocals!.playbackRate).toBe(1.25);
    expect(elementsByRole.vocals!.preservesPitch).toBe(true);
    player.setPlaybackRate(0.2); // clamps to 0.5
    expect(elementsByRole.vocals!.playbackRate).toBe(0.5);

    // Per-stem mute & volume routing
    player.applyMixer({
      ...DEFAULT_MIXER_STATE,
      originalEnabled: false,
      originalVolume: 0.9,
      vocalsEnabled: true,
      vocalsVolume: 0.4,
      drumsEnabled: false,
      bassEnabled: true,
      bassVolume: 0.65,
    });
    expect(elementsByRole.original!.muted).toBe(true);
    expect(elementsByRole.original!.volume).toBe(0);
    expect(elementsByRole.vocals!.muted).toBe(false);
    expect(elementsByRole.vocals!.volume).toBeCloseTo(0.4, 4);
    expect(elementsByRole.drums!.muted).toBe(true);
    expect(elementsByRole.bass!.volume).toBeCloseTo(0.65, 4);

    // 40ms drift correction: 20ms drift untouched, 80ms drift snapped, A-B loop wrap snapped
    elementsByRole.vocals!.currentTime = 5.02;
    elementsByRole.drums!.currentTime = 5.09;
    player.syncTick(5.0);
    expect(elementsByRole.vocals!.currentTime).toBe(5.02); // <= 40ms untouched
    expect(elementsByRole.drums!.currentTime).toBe(5.0); // > 40ms snapped

    // Seamless A-B loop wraparound from 8.0s back to 2.0s
    elementsByRole.vocals!.currentTime = 8.0;
    player.syncTick(2.0);
    expect(elementsByRole.vocals!.currentTime).toBe(2.0);

    // Pause, stop, and dispose revokes all 5 ObjectURLs
    player.pause();
    expect(elementsByRole.vocals!.pauseCalls).toBeGreaterThanOrEqual(1);
    player.stop();
    expect(elementsByRole.vocals!.currentTime).toBe(0);

    player.dispose();
    expect(player.hasStems()).toBe(false);
    expect(revokedUrls).toEqual(createdUrls);
  });

  it('AudioUploadPanel validates file format, shows live Sidecar badge, renders progress, adjusts BPM x0.5/x2, and saves reviewed song', async () => {
    const aiSong = makeAiStemSongFixture();
    const onSongReady = vi.fn<(song: UkuSong) => Promise<void>>(async () => {});

    // Unit check: validateAudioFile
    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    expect(validateAudioFile(badFile)).toContain('不支持的音频格式');

    // Unit check: scaleSongBpm preserves non-zero beat phase & timeSec while scaling BPM & beats
    const phasedSong: UkuSong = {
      ...aiSong,
      beatGrid: [
        { bar: 1, beat: 1, timeSec: 0.25, isDownbeat: true },
        { bar: 1, beat: 2, timeSec: 0.75 },
      ],
    };
    const halved = scaleSongBpm(phasedSong, 0.5);
    expect(halved.meta.bpm).toBe(60);
    expect(halved.beatGrid[0]!.timeSec).toBe(0.25);
    expect(halved.beatGrid[1]!.timeSec).toBe(1.25);
    expect(halved.chords[1]!.timeSec).toBe(2.0);
    expect(halved.chords[0]!.durationBeats).toBe(2);
    const doubled = scaleSongBpm(aiSong, 2);
    expect(doubled.meta.bpm).toBe(240);
    expect(doubled.chords[0]!.durationBeats).toBe(8);

    // Rounded beat overflow carries into next bar (bar + 1, beat: 1)
    const overflowSong: UkuSong = {
      ...aiSong,
      meta: { ...aiSong.meta, bpm: 120, durationSec: 8 },
      beatGrid: [{ bar: 1, beat: 1, timeSec: 0, isDownbeat: true }],
      chords: [
        {
          ...aiSong.chords[0]!,
          timeSec: 3.95, // at 60 BPM (1s/beat, 4 beats/bar), 3.95s rounds to beat 5 -> bar 2, beat 1
          durationSec: 2.0,
        },
      ],
    };
    const overflowHalved = scaleSongBpm(overflowSong, 0.5);
    expect(overflowHalved.chords[0]!.bar).toBe(2);
    expect(overflowHalved.chords[0]!.beat).toBe(1);

    const mockHealth: SidecarHealth = {
      online: true,
      url: 'http://127.0.0.1:8787',
      gpuName: 'RTX 4060 Ti',
      cudaAvailable: true,
    };

    const mockService = {
      checkSidecarHealth: vi.fn(async () => mockHealth),
      transcribe: vi.fn(
        async (
          _file: File | Blob,
          _opts: unknown,
          onProgress?: (p: TranscriptionProgress) => void
        ): Promise<TranscriptionResult> => {
          onProgress?.({
            stage: 'separating_stems',
            percent: 55,
            message: '正在进行 4 轨音频分离...',
          });
          onProgress?.({
            stage: 'done',
            percent: 100,
            message: 'GPU AI 识谱与分轨完成',
          });
          return {
            song: aiSong,
            engineUsed: 'sidecar',
            stemsSaved: ['original', 'vocals', 'accompaniment', 'drums', 'bass'],
            elapsedMs: 1200,
          };
        }
      ),
    } as unknown as HybridTranscriptionService;

    render(
      <AudioUploadPanel
        onSongReady={onSongReady}
        onCancel={vi.fn()}
        transcriptionService={mockService}
      />
    );

    // Live Sidecar status badge shows GPU ready
    await waitFor(() => {
      expect(screen.getByTestId('sidecar-status-badge').textContent).toContain(
        'GPU AI 引擎就绪'
      );
    });

    // Reject unsupported file format
    const input = screen.getByTestId('audio-file-input');
    fireEvent.change(input, { target: { files: [badFile] } });
    expect(screen.getByTestId('audio-upload-error').textContent).toContain(
      '不支持的音频格式'
    );

    // Upload valid .mp3 file & run transcription
    const mp3File = new File([new Uint8Array(1024)], 'beach-breeze.mp3', {
      type: 'audio/mpeg',
    });
    fireEvent.change(input, { target: { files: [mp3File] } });
    fireEvent.click(screen.getByRole('button', { name: /开始 AI 扒谱/ }));

    // Pre-Save Review step appears
    await waitFor(() => {
      expect(screen.getByTestId('audio-review-step')).toBeInTheDocument();
    });
    expect(screen.getByTestId('review-bpm-value').textContent).toContain('120 BPM');

    // Click x0.5 half-time correction -> 60 BPM, then x2 -> 120 BPM
    fireEvent.click(screen.getByRole('button', { name: '×0.5' }));
    expect(screen.getByTestId('review-bpm-value').textContent).toContain('60 BPM');

    // Edit title & save
    fireEvent.change(screen.getByLabelText('审核歌名'), {
      target: { value: '海风小调（已校对）' },
    });
    fireEvent.click(screen.getByRole('button', { name: /保存并开始跟弹/ }));

    await waitFor(() => {
      expect(onSongReady).toHaveBeenCalledTimes(1);
    });
    const savedSong = onSongReady.mock.calls[0][0] as UkuSong;
    expect(savedSong.meta.title).toBe('海风小调（已校对）');
    expect(savedSong.meta.bpm).toBe(60);
  });

  it('SongsPage exposes 上传音频 AI 扒谱 panel toggle and renders AI 扒谱 / 含分轨 badges', async () => {
    const aiSong = makeAiStemSongFixture();
    const combinedSongs: UkuSong[] = [aiSong, ...STARTER_SONGS];

    render(
      <SongsPage
        songs={combinedSongs}
        masteryMap={{}}
        onSelectSong={vi.fn()}
        onImportCustomSong={vi.fn(async () => {})}
        onDeleteCustomSong={vi.fn(async () => {})}
      />
    );

    await waitFor(() => {
      expect(screen.getByText(aiSong.meta.title)).toBeInTheDocument();
    });

    // AI 扒谱 and 含分轨 badges visible on audio-ai song card
    expect(screen.getByText('AI 扒谱')).toBeInTheDocument();
    expect(screen.getByText('含分轨')).toBeInTheDocument();

    // Open AudioUploadPanel via 上传音频 AI 扒谱 button
    fireEvent.click(screen.getByRole('button', { name: /上传音频 AI 扒谱/ }));
    expect(screen.getByTestId('audio-upload-panel')).toBeInTheDocument();
  });

  it('PlayAlongPage renders 5-stem mixer for audioStems songs and preserves 3-bus mixer for non-stem songs', () => {
    const aiSong = makeAiStemSongFixture();
    const builtinSong = STARTER_SONGS[0];

    const { rerender } = render(
      <PlayAlongPage
        song={aiSong}
        onGoToSongs={vi.fn()}
        onSessionSaved={vi.fn(async () => {})}
        onPracticeChordSwitch={vi.fn()}
      />
    );

    const stemMixer = screen.getByTestId('multi-stem-mixer');
    expect(stemMixer).toBeInTheDocument();
    expect(screen.getByLabelText('原曲音量')).toBeInTheDocument();
    expect(screen.getByLabelText('人声音量')).toBeInTheDocument();
    expect(screen.getByLabelText('伴奏音量')).toBeInTheDocument();
    expect(screen.getByLabelText('鼓组音量')).toBeInTheDocument();
    expect(screen.getByLabelText('贝斯音量')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /合成示范/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /节拍器/ })).toBeInTheDocument();

    // Toggle vocals mute button cleanly
    const vocalsToggle = screen.getByRole('button', { name: '人声开关' });
    expect(vocalsToggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(vocalsToggle);
    expect(vocalsToggle).toHaveAttribute('aria-pressed', 'false');

    // Separated 4-stem song defaults originalEnabled to false (avoid double-playing original over stems)
    const originalToggle = screen.getByRole('button', { name: '原曲开关' });
    expect(originalToggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(originalToggle);
    expect(originalToggle).toHaveAttribute('aria-pressed', 'true');

    // Browser-fallback song with ONLY originalKey defaults originalEnabled to true
    const originalOnlySong: UkuSong = {
      ...aiSong,
      id: 'ai-song-original-only',
      aiMeta: {
        engine: 'browser',
        stemsSeparated: false,
        lyricsAligned: false,
        suggestedCapo: 0,
        enginesUsed: ['browser-dsp'],
      },
      tracks: {
        ukuleleRefNotes: [],
        audioStems: {
          originalKey: 'ai-song-original-only:original',
        },
      },
    };
    rerender(
      <PlayAlongPage
        song={originalOnlySong}
        onGoToSongs={vi.fn()}
        onSessionSaved={vi.fn(async () => {})}
        onPracticeChordSwitch={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: '原曲开关' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // 3A-speaker compliance: zero forced headphone modal/popup
    expect(screen.queryByText(/请佩戴耳机/)).not.toBeInTheDocument();

    // Switch to builtin non-stem song -> reverts cleanly to V1 3-bus synth mixer
    rerender(
      <PlayAlongPage
        song={builtinSong}
        onGoToSongs={vi.fn()}
        onSessionSaved={vi.fn(async () => {})}
        onPracticeChordSwitch={vi.fn()}
      />
    );
    expect(screen.queryByTestId('multi-stem-mixer')).not.toBeInTheDocument();
    expect(screen.getByText('原曲 / 尤克里里示范')).toBeInTheDocument();
  });

  it('useAudioEngine starts stems immediately if play() began before IndexedDB stem hydration resolved, and AudioUploadPanel cleans orphaned blobs on re-upload', async () => {
    const aiSong = makeAiStemSongFixture();

    // 1. Hydration race test: defer getAllSongAudioStems until AFTER play() is called
    let resolveStems!: (stems: Partial<Record<AudioStemRole, Blob>>) => void;
    const stemsPromise = new Promise<Partial<Record<AudioStemRole, Blob>>>((res) => {
      resolveStems = res;
    });
    vi.spyOn(practiceDb, 'getAllSongAudioStems').mockReturnValue(stemsPromise);
    const playSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'play')
      .mockResolvedValue(undefined);
    const loadSpy = vi
      .spyOn(MultiStemAudioPlayer.prototype, 'loadFromStems')
      .mockImplementation(() => undefined);
    vi.spyOn(MultiStemAudioPlayer.prototype, 'hasStems').mockReturnValue(true);

    const fakeGain = {
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    const fakeFilter = {
      type: 'lowpass',
      frequency: { value: 2000, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      Q: { value: 1 },
      connect: vi.fn(),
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
    const origAudioCtx = (window as unknown as { AudioContext?: unknown }).AudioContext;
    (window as unknown as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

    function EngineHarness({ song }: { readonly song: UkuSong }) {
      const engine = useAudioEngine(song);
      return (
        <button type="button" onClick={() => void engine.play()}>
          Trigger Play
        </button>
      );
    }

    try {
      render(<EngineHarness song={aiSong} />);
      // User clicks Play BEFORE IndexedDB hydration finishes
      fireEvent.click(screen.getByRole('button', { name: 'Trigger Play' }));
      expect(playSpy).not.toHaveBeenCalled();

      // Now IndexedDB hydration resolves during the 4-beat count-in:
      // stems load immediately, must NOT jump the gun during count-in, and start once count-in finishes.
      const blob = new Blob(['stem'], { type: 'audio/wav' });
      resolveStems({ vocals: blob, accompaniment: blob });

      await waitFor(() => {
        expect(loadSpy).toHaveBeenCalledTimes(1);
      });
      expect(playSpy).not.toHaveBeenCalled();

      await waitFor(
        () => {
          expect(playSpy).toHaveBeenCalledTimes(1);
        },
        { timeout: 3500 }
      );
    } finally {
      (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioCtx;
    }

    cleanup();

    // 2. Orphaned blob cleanup on 重新上传 in AudioUploadPanel
    const deleteStemsSpy = vi
      .spyOn(practiceDb, 'deleteSongAudioStems')
      .mockResolvedValue(undefined);
    const mockService = {
      checkSidecarHealth: vi.fn(async () => ({
        online: false,
        url: 'http://127.0.0.1:8787',
      })),
      transcribe: vi.fn(async () => ({
        song: aiSong,
        engineUsed: 'browser' as const,
        stemsSaved: ['original' as const],
        elapsedMs: 100,
      })),
    } as unknown as HybridTranscriptionService;

    render(
      <AudioUploadPanel
        onSongReady={vi.fn(async () => {})}
        onCancel={vi.fn()}
        transcriptionService={mockService}
      />
    );
    const mp3 = new File([new Uint8Array(64)], 'discard-me.mp3', { type: 'audio/mpeg' });
    fireEvent.change(screen.getByTestId('audio-file-input'), {
      target: { files: [mp3] },
    });
    fireEvent.click(screen.getByRole('button', { name: /开始 AI 扒谱/ }));
    await waitFor(() => {
      expect(screen.getByTestId('audio-review-step')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /重新上传/ }));
    expect(deleteStemsSpy).toHaveBeenCalledWith(aiSong.id);
  });

  it('decouples synthGuideEnabled from originalEnabled on separated-stem songs', async () => {
    const aiSong = makeAiStemSongFixture();

    // Pure helper checks
    const stemMappedOn = toSynthMixer(
      { ...DEFAULT_MIXER_STATE, originalEnabled: false, synthGuideEnabled: true },
      true
    );
    expect(stemMappedOn.originalEnabled).toBe(true);
    expect(stemMappedOn.originalVolume).toBe(0.75);

    const stemMappedOff = toSynthMixer(
      { ...DEFAULT_MIXER_STATE, originalEnabled: true, synthGuideEnabled: false },
      true
    );
    expect(stemMappedOff.originalEnabled).toBe(false);

    const v1Passthrough = toSynthMixer(
      { ...DEFAULT_MIXER_STATE, originalEnabled: false, originalVolume: 0.4 },
      false
    );
    expect(v1Passthrough.originalEnabled).toBe(false);
    expect(v1Passthrough.originalVolume).toBe(0.4);

    // End-to-end hook check: synth engine receives originalEnabled=true while UI mixer keeps originalEnabled=false
    vi.spyOn(practiceDb, 'getAllSongAudioStems').mockResolvedValue({});
    const synthUpdateSpy = vi.spyOn(MultiBusSynthEngine.prototype, 'updateMixer');

    const fakeGain = {
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    const fakeFilter = {
      type: 'lowpass',
      frequency: { value: 2000, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      Q: { value: 1 },
      connect: vi.fn(),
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
      currentTime = 0;
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createGain = vi.fn(() => fakeGain);
      createBiquadFilter = vi.fn(() => fakeFilter);
      createOscillator = vi.fn(() => fakeOsc);
    }
    const origAudioCtx = (window as unknown as { AudioContext?: unknown }).AudioContext;
    (window as unknown as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

    function SynthGuideHarness({ song }: { readonly song: UkuSong }) {
      const engine = useAudioEngine(song);
      return (
        <div>
          <span data-testid="ui-orig">{String(engine.state.mixer.originalEnabled)}</span>
          <span data-testid="ui-guide">
            {String(engine.state.mixer.synthGuideEnabled !== false)}
          </span>
          <button type="button" onClick={() => void engine.play()}>
            Play
          </button>
          <button
            type="button"
            onClick={() => engine.updateMixer({ synthGuideEnabled: false })}
          >
            Mute Guide
          </button>
        </div>
      );
    }

    try {
      render(<SynthGuideHarness song={aiSong} />);
      expect(screen.getByTestId('ui-orig').textContent).toBe('false');
      expect(screen.getByTestId('ui-guide').textContent).toBe('true');

      // Start engine -> synth receives originalEnabled: true (guide audible even though original WAV is muted)
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      await waitFor(() => {
        expect(synthUpdateSpy).toHaveBeenCalled();
      });
      expect(synthUpdateSpy.mock.calls[0]?.[0]).toMatchObject({
        originalEnabled: true,
        originalVolume: 0.75,
      });

      // Toggle synthGuideEnabled: false -> synth receives originalEnabled: false while UI originalEnabled stays false
      fireEvent.click(screen.getByRole('button', { name: 'Mute Guide' }));
      expect(screen.getByTestId('ui-orig').textContent).toBe('false');
      expect(screen.getByTestId('ui-guide').textContent).toBe('false');
      const lastCall = synthUpdateSpy.mock.calls[synthUpdateSpy.mock.calls.length - 1]?.[0];
      expect(lastCall).toMatchObject({ originalEnabled: false });
    } finally {
      (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioCtx;
    }
  });
});
