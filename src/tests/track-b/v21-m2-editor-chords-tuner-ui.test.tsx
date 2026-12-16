import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_MIC_CONFIG,
  DEFAULT_MIXER_STATE,
  type IAudioEngine,
  type IMicEngine,
  type PlaybackState,
  type TunerReading,
  type UkuSong,
} from '../../contracts';
import { evaluateScoreHealth } from '../../engine/score/score-health';
import * as practiceDb from '../../storage/practice-db';
import { ScoreHealthBadge } from '../../components/ScoreHealthBadge';
import { ScoreEditDrawer } from '../../components/ScoreEditDrawer';
import { PlayAlongCanvas } from '../../engine/renderer/PlayAlongCanvas';
import App from '../../App';

// Controllable mock hooks for PlayAlongPage, ChordsPage, and TunerPage
const mockAudioRef: { current: IAudioEngine | null } = { current: null };
const mockMicRef: {
  current: (IMicEngine & {
    latestChord: null;
    latestNote: null;
    latestTuner: TunerReading | null;
  }) | null;
} = { current: null };

vi.mock('../../engine/audio/useAudioEngine', () => ({
  useAudioEngine: () => {
    if (!mockAudioRef.current) {
      throw new Error('mockAudioRef not initialized');
    }
    return mockAudioRef.current;
  },
}));

vi.mock('../../engine/mic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../engine/mic')>();
  return {
    ...actual,
    useMicEngine: () => {
      if (!mockMicRef.current) {
        throw new Error('mockMicRef not initialized');
      }
      return mockMicRef.current;
    },
  };
});

import { PlayAlongPage } from '../../pages/PlayAlongPage';
import { ChordsPage } from '../../pages/ChordsPage';
import { TunerPage } from '../../pages/TunerPage';

function makeEditableSongFixture(source: 'builtin' | 'custom' = 'custom'): UkuSong {
  return {
    id: source === 'builtin' ? 'starter-readonly-1' : 'custom-edit-1',
    meta: {
      title: source === 'builtin' ? '内置小星星' : '自建微调曲',
      artist: 'Test',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 4,
      difficulty: 'beginner',
      playStyle: 'fingerstyle',
      tags: ['测试'],
      source,
    },
    sections: [
      {
        id: 'sec-1',
        name: 'A段',
        startBar: 1,
        endBar: 2,
        startTimeSec: 0,
        endTimeSec: 4,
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
        durationSec: 2,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'down-4',
      },
      {
        id: 'ch-2',
        sectionId: 'sec-1',
        bar: 2,
        beat: 1,
        timeSec: 2,
        durationBeats: 4,
        durationSec: 2,
        symbol: 'G',
        voicingId: 'G-open',
        strumPatternId: 'down-4',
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
        durationSec: 1,
        technique: 'pluck',
        notes: [
          { stringIndex: 1, fret: 0, midi: 60 },
          { stringIndex: 2, fret: 0, midi: 64 },
        ],
      },
      {
        id: 'tab-2',
        sectionId: 'sec-1',
        bar: 1,
        beat: 3,
        timeSec: 1,
        durationBeats: 2,
        durationSec: 1,
        technique: 'pluck',
        notes: [{ stringIndex: 3, fret: 3, midi: 72 }],
      },
    ],
    tracks: {
      ukuleleRefNotes: [],
    },
  };
}

function createMockAudio(overrides: Partial<PlaybackState> = {}): IAudioEngine {
  const state: PlaybackState = {
    status: 'ready',
    currentTimeSec: 0,
    durationSec: 4,
    playbackRate: 1,
    loopRange: null,
    mixer: { ...DEFAULT_MIXER_STATE },
    activeSectionId: 'sec-1',
    activeChordEventId: 'ch-1',
    usingFallbackSynth: true,
    transposeSemitones: 0,
    countIn: null,
    loopCountInEnabled: true,
    fullSongLoopEnabled: false,
    ...overrides,
  };
  return {
    state,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setPlaybackRate: vi.fn(),
    setLoopRange: vi.fn(),
    setTransposeSemitones: vi.fn(),
    setLoopCountInEnabled: vi.fn(),
    setFullSongLoopEnabled: vi.fn(),
    updateMixer: vi.fn(),
    getCurrentTimeSec: vi.fn(() => state.currentTimeSec),
    getAudioContextTimeSec: vi.fn(() => 0),
    playChordPreview: vi.fn().mockResolvedValue(undefined),
    playNotePreview: vi.fn().mockResolvedValue(undefined),
    playTabEventPreview: vi.fn().mockResolvedValue(undefined),
    playMetronomeClick: vi.fn().mockResolvedValue(undefined),
  };
}

function createMockMic(
  status: IMicEngine['status'] = 'idle',
  latestTuner: TunerReading | null = null
) {
  return {
    status,
    config: { ...DEFAULT_MIC_CONFIG },
    errorMessage: null,
    latestChord: null,
    latestNote: null,
    latestTuner,
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
    updateConfig: vi.fn().mockResolvedValue(undefined),
    setExpectedChord: vi.fn(),
    setSongChords: vi.fn(),
    setExpectedTabEvent: vi.fn(),
    onTunerReading: vi.fn(() => () => {}),
    onStrumOnset: vi.fn(() => () => {}),
    onChordDetected: vi.fn(() => () => {}),
    onNoteDetected: vi.fn(() => () => {}),
  };
}

function makeTunerReading(stringIdx: 0 | 1 | 2 | 3, timestampMs: number): TunerReading {
  return {
    frequencyHz: 440,
    clarity: 0.96,
    rms: 0.12,
    noteName: 'A4',
    centsOffset: 0.4,
    targetStringIndex: stringIdx,
    targetStringName: ['G4', 'C4', 'E4', 'A4'][stringIdx]!,
    inTune: true,
    timestampMs,
  };
}

describe('V2.1 Milestone 2 — Health Badge, Score Editor, 552 Chords & Tuner UI (Track B)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAudioRef.current = createMockAudio();
    mockMicRef.current = createMockMic('idle', null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('H4: ScoreHealthBadge renders 3 states and expands plain-Chinese diagnostics', () => {
    const cleanSong = makeEditableSongFixture('custom');
    const cleanReport = evaluateScoreHealth(cleanSong);
    const { rerender } = render(<ScoreHealthBadge report={cleanReport} />);
    expect(screen.getByTestId('score-health-badge').getAttribute('data-health-status')).toBe('ready');
    expect(screen.getByTestId('score-health-badge').textContent).toContain('体检通过·可练');

    const badChordSong: UkuSong = {
      ...cleanSong,
      chords: [{ ...cleanSong.chords[0]!, symbol: 'Z99weird' }],
    };
    const warnReport = evaluateScoreHealth(badChordSong);
    rerender(<ScoreHealthBadge report={warnReport} />);
    const badge = screen.getByTestId('score-health-badge');
    expect(badge.getAttribute('data-health-status')).toBe('needs_tuning');
    expect(badge.textContent).toContain('需微调');

    fireEvent.click(badge);
    expect(screen.getByTestId('score-health-details').textContent).toContain('Z99weird');
  });

  it('H4: ScoreEditDrawer edits tab fret/beat, rejects same-string collision, and edits chords with 552 search', () => {
    const song = makeEditableSongFixture('custom');
    const onApplySong = vi.fn();
    const onPreviewNote = vi.fn();
    const onPreviewChord = vi.fn();

    const { rerender } = render(
      <ScoreEditDrawer
        song={song}
        selection={{ kind: 'tab', eventId: 'tab-1', noteIndex: 0 }}
        onApplySong={onApplySong}
        onPreviewNote={onPreviewNote}
        onPreviewChord={onPreviewChord}
        onClose={() => {}}
      />
    );

    // 1. Increment fret (0 -> 1) -> updates song and previews note
    fireEvent.click(screen.getByLabelText('升高品位'));
    expect(onApplySong).toHaveBeenCalledTimes(1);
    const updatedAfterFret = onApplySong.mock.calls[0]![0] as UkuSong;
    expect(updatedAfterFret.tabEvents![0]!.notes[0]!.fret).toBe(1);
    expect(updatedAfterFret.tabEvents![0]!.notes[0]!.midi).toBe(61);
    expect(onPreviewNote).toHaveBeenCalledWith(61, 1);

    // 2. Attempt same-string collision (note 0 is on C string 1, note 1 is on E string 2 -> click ②E弦)
    fireEvent.click(screen.getByRole('button', { name: '②E弦' }));
    expect(screen.getByTestId('score-edit-error').textContent).toContain('一根弦不能同时按两个品');
    expect(onApplySong).toHaveBeenCalledTimes(1);

    // 3. Switch to chord editing, search enharmonic F#m, apply chord replacement
    rerender(
      <ScoreEditDrawer
        song={song}
        selection={{ kind: 'chord', eventId: 'ch-1' }}
        onApplySong={onApplySong}
        onPreviewNote={onPreviewNote}
        onPreviewChord={onPreviewChord}
        onClose={() => {}}
      />
    );

    const chordSearch = screen.getByLabelText('搜索替换和弦');
    fireEvent.change(chordSearch, { target: { value: 'F#m' } });
    fireEvent.click(screen.getByRole('button', { name: 'F#m' }));
    expect(onApplySong).toHaveBeenCalledTimes(2);
    const updatedAfterChord = onApplySong.mock.calls[1]![0] as UkuSong;
    expect(updatedAfterChord.chords[0]!.symbol).toBe('F#m');
    expect(onPreviewChord).toHaveBeenCalledTimes(1);
  });

  it('H4: PlayAlongPage protects read-only builtin songs via one-click clone, and PlayAlongCanvas respects editMode', async () => {
    const builtinSong = makeEditableSongFixture('builtin');
    const onSongUpdated = vi.fn().mockResolvedValue(undefined);

    render(
      <PlayAlongPage
        song={builtinSong}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onSongUpdated={onSongUpdated}
        onPracticeChordSwitch={() => {}}
      />
    );

    // Health badge present in PlayAlongPage header
    expect(screen.getByTestId('score-health-badge')).toBeTruthy();

    // Clicking 点音微调 on builtin song shows clone prompt without mutating builtinSong
    fireEvent.click(screen.getByRole('button', { name: /点音微调/ }));
    expect(screen.getByTestId('readonly-clone-banner')).toBeTruthy();
    expect(mockAudioRef.current!.pause).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '克隆为自建副本并微调' }));
    await waitFor(() => {
      expect(onSongUpdated).toHaveBeenCalledTimes(1);
    });
    const cloned = onSongUpdated.mock.calls[0]![0] as UkuSong;
    expect(cloned.id).not.toBe(builtinSong.id);
    expect(cloned.meta.source).toBe('custom');
    expect(builtinSong.meta.source).toBe('builtin');

    // PlayAlongCanvas seek vs editMode isolation
    const onSeek = vi.fn();
    const onSelectChord = vi.fn();
    cleanup();
    const { rerender } = render(
      <PlayAlongCanvas
        song={builtinSong}
        getCurrentTimeSec={() => 0}
        isPlaying={false}
        loopRange={null}
        judgements={{}}
        displayStyle="chord-cards"
        onSeek={onSeek}
        editMode={false}
        onSelectChordEvent={onSelectChord}
      />
    );

    fireEvent.pointerDown(screen.getByTestId('play-along-canvas'), { clientX: 200, clientY: 80 });
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSelectChord).not.toHaveBeenCalled();

    rerender(
      <PlayAlongCanvas
        song={builtinSong}
        getCurrentTimeSec={() => 0}
        isPlaying={false}
        loopRange={null}
        judgements={{}}
        displayStyle="chord-cards"
        onSeek={onSeek}
        editMode={true}
        onSelectChordEvent={onSelectChord}
      />
    );
    fireEvent.pointerDown(screen.getByTestId('play-along-canvas'), { clientX: 200, clientY: 80 });
    expect(onSeek).toHaveBeenCalledTimes(1); // Did not seek in editMode
    expect(onSelectChord).toHaveBeenCalledTimes(1);
  });

  it('H4: shows the score health badge when a song is loaded after an empty selection', () => {
    const props = {
      onGoToSongs: vi.fn(),
      onSessionSaved: vi.fn().mockResolvedValue(undefined),
      onPracticeChordSwitch: vi.fn(),
    };
    const { rerender } = render(<PlayAlongPage {...props} song={null} />);
    expect(screen.getByText('请先选择一首曲目')).toBeTruthy();

    rerender(<PlayAlongPage {...props} song={makeEditableSongFixture()} />);
    expect(screen.getByTestId('score-health-badge')).toBeTruthy();

    rerender(<PlayAlongPage {...props} song={null} />);
    expect(screen.getByText('请先选择一首曲目')).toBeTruthy();
  });

  it('H4: reports a failed score save and retries the same copy until it is saved', async () => {
    const saveSong = vi.spyOn(practiceDb, 'saveCustomSong')
      .mockRejectedValueOnce(new Error('disk write rejected'))
      .mockRejectedValueOnce(new Error('disk write rejected'))
      .mockResolvedValue(undefined);
    render(<App />);
    fireEvent.click(screen.getAllByRole('button', { name: '流水跟弹' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: '点音微调' }));
    fireEvent.click(screen.getByRole('button', { name: '克隆为自建副本并微调' }));

    expect(await screen.findByText('曲谱保存失败，请重试。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    await waitFor(() => expect(saveSong).toHaveBeenCalledTimes(2));
    await screen.findByText('曲谱保存失败，请重试。');
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));

    await waitFor(() => {
      expect(saveSong).toHaveBeenCalledTimes(3);
      expect(screen.queryByText('曲谱保存失败，请重试。')).toBeNull();
      expect(screen.getByRole('button', { name: '退出微调' })).toBeTruthy();
    });
    expect(saveSong.mock.calls[1]![0]).toBe(saveSong.mock.calls[0]![0]);
    expect(saveSong.mock.calls[2]![0]).toBe(saveSong.mock.calls[0]![0]);
  });

  it('H4: clears a failed edit when switching songs, even if its pending retry later fails', async () => {
    let rejectRetry!: (error: Error) => void;
    const pendingRetry = new Promise<void>((_resolve, reject) => { rejectRetry = reject; });
    const onSongUpdated = vi.fn()
      .mockRejectedValueOnce(new Error('disk write rejected'))
      .mockReturnValueOnce(pendingRetry);
    const song = makeEditableSongFixture();
    const props = {
      onGoToSongs: vi.fn(),
      onSessionSaved: vi.fn().mockResolvedValue(undefined),
      onPracticeChordSwitch: vi.fn(),
      onSongUpdated,
    };
    const { rerender } = render(<PlayAlongPage {...props} song={song} />);
    fireEvent.click(screen.getByRole('button', { name: '和弦卡片流' }));
    fireEvent.click(screen.getByRole('button', { name: '点音微调' }));
    fireEvent.pointerDown(screen.getByTestId('play-along-canvas'), { clientX: 200, clientY: 80 });
    fireEvent.change(screen.getByLabelText('搜索替换和弦'), { target: { value: 'F#m' } });
    fireEvent.click(screen.getByRole('button', { name: 'F#m' }));

    await screen.findByText('曲谱保存失败，请重试。');
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    expect(onSongUpdated.mock.calls[1]![0]).toBe(onSongUpdated.mock.calls[0]![0]);
    expect(screen.getByText('正在保存曲谱…')).toBeTruthy();

    rerender(<PlayAlongPage {...props} song={makeEditableSongFixture('builtin')} />);
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();
    await act(async () => rejectRetry(new Error('disk write rejected again')));
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();
  });

  it('H5: ChordsPage defaults to common 25 with pitfall tips, switches to 552 with pagination, searches rare/enharmonic chords & switches voicings', () => {
    render(<ChordsPage />);

    // Default scope is 常用 25 和弦 (fast initial render)
    const grid = screen.getByTestId('chords-grid');
    expect(grid.children.length).toBe(25);

    // Displays plain-Chinese tip & pitfall on C chord card
    const cCard = screen.getByTestId('chord-card-C');
    expect(cCard.textContent).toContain('按法：');
    expect(cCard.textContent).toContain('避坑：');

    // Switch C chord alternate voicing (把位 1/N -> 把位 2/N)
    expect(cCard.textContent).toContain('把位 1/');
    fireEvent.click(screen.getByLabelText('C 下一个指型'));
    expect(cCard.textContent).toContain('把位 2/');

    // Switch to 全部 552+ 和弦 -> paginated at 60 with 加载更多 button
    fireEvent.click(screen.getByRole('button', { name: /全部 \d+ 和弦/ }));
    expect(screen.getByTestId('chords-grid').children.length).toBe(60);
    expect(screen.getByRole('button', { name: /加载更多/ })).toBeTruthy();

    // Search enharmonic / rare chord across 552 library
    const searchInput = screen.getByLabelText('搜索和弦');
    fireEvent.change(searchInput, { target: { value: 'Bbmaj7' } });
    expect(screen.getByTestId('chord-card-Bbmaj7')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'F#m' } });
    expect(screen.getByTestId('chords-grid').children.length).toBeGreaterThanOrEqual(1);
  });

  it('H5: TunerPage supports 430-450Hz A4 calibration persistence and 4-string green completion banner', async () => {
    vi.spyOn(practiceDb, 'getSavedTunerA4Hz').mockResolvedValue(442);
    const saveA4Spy = vi.spyOn(practiceDb, 'saveTunerA4Hz').mockResolvedValue(443);

    mockMicRef.current = createMockMic('active', null);
    const { rerender } = render(<TunerPage />);

    // Saved A4=442Hz loaded and reflected on A4 string reference button
    await waitFor(() => {
      expect(screen.getByTestId('tuner-a4-value').textContent).toBe('442 Hz');
      expect(screen.getByTestId('tuner-string-3').textContent).toContain('442.0 Hz');
    });

    // Step up A4 -> 443 Hz persists via saveTunerA4Hz
    fireEvent.click(screen.getByLabelText('升高 A4 基准频率'));
    await waitFor(() => {
      expect(saveA4Spy).toHaveBeenCalledWith(443);
      expect(screen.getByTestId('tuner-a4-value').textContent).toBe('443 Hz');
    });

    // Feed 3 consecutive in-tune frames for each of the 4 strings (0, 1, 2, 3)
    let ts = 1000;
    for (const sIdx of [0, 1, 2, 3] as const) {
      for (let f = 0; f < 3; f++) {
        ts += 50;
        mockMicRef.current = createMockMic('active', makeTunerReading(sIdx, ts));
        rerender(<TunerPage />);
      }
      expect(screen.getByTestId(`tuner-string-${sIdx}`).getAttribute('data-tuned')).toBe('true');
    }

    // All 4 strings tuned -> celebration banner visible
    expect(screen.getByTestId('tuner-all-tuned-banner').textContent).toContain(
      '四根弦已全部调准'
    );

    // Clicking 重新调音 resets all 4 strings
    fireEvent.click(screen.getByRole('button', { name: /重新调音/ }));
    expect(screen.queryByTestId('tuner-all-tuned-banner')).toBeNull();
    expect(screen.getByTestId('tuner-string-0').getAttribute('data-tuned')).toBe('false');
  });

  const interruptionReading = makeTunerReading(0, 6);
  it.each([
    ['silence', 'active', { ...interruptionReading, frequencyHz: 0 }],
    ['no reading', 'active', null],
    ['no target string', 'active', { ...interruptionReading, targetStringIndex: null }],
    ['a different string', 'active', makeTunerReading(1, 6)],
    ['an out-of-tune reading for a different string', 'active', {
      ...makeTunerReading(1, 6),
      inTune: false,
    }],
    ['stopping the mic', 'idle', null],
  ] as const)('H5: %s resets unfinished tuner streaks and preserves green checks', async (
    _interruption,
    status,
    reading
  ) => {
    vi.spyOn(practiceDb, 'getSavedTunerA4Hz').mockResolvedValue(442);
    mockMicRef.current = createMockMic('active', null);
    const { rerender } = render(<TunerPage />);
    await screen.findByText('442 Hz', { exact: true });

    const showFrame = (nextStatus: IMicEngine['status'], nextReading: TunerReading | null) => {
      mockMicRef.current = createMockMic(nextStatus, nextReading);
      rerender(<TunerPage />);
    };
    const priorString = screen.getByTestId('tuner-string-3');
    const currentString = screen.getByTestId('tuner-string-0');
    for (const timestampMs of [1, 2, 3]) showFrame('active', makeTunerReading(3, timestampMs));
    expect(priorString.getAttribute('data-tuned')).toBe('true');

    showFrame('active', makeTunerReading(0, 4));
    showFrame('active', makeTunerReading(0, 5));
    showFrame(status, reading);
    showFrame('active', makeTunerReading(0, 7));
    expect(currentString.getAttribute('data-tuned')).toBe('false');
    showFrame('active', makeTunerReading(0, 8));
    expect(currentString.getAttribute('data-tuned')).toBe('false');
    showFrame('active', makeTunerReading(0, 9));
    expect(currentString.getAttribute('data-tuned')).toBe('true');
    expect(priorString.getAttribute('data-tuned')).toBe('true');
  });
});
