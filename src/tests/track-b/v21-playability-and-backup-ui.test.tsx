import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  DEFAULT_MIC_CONFIG,
  DEFAULT_MIXER_STATE,
  type ChordDetectionEvent,
  type CountInState,
  type IAudioEngine,
  type IMicEngine,
  type NoteDetectionEvent,
  type PlaybackState,
  type UkuSong,
  type WeakSpotReport,
} from '../../contracts';
import { serializeBackup } from '../../storage/backup-codec';
import * as practiceDb from '../../storage/practice-db';
import { PracticeReportModal } from '../../components/PracticeReportModal';
import { StatsPage } from '../../pages/StatsPage';

// Controllable mock hooks for PlayAlongPage tests
const mockAudioRef: { current: IAudioEngine | null } = { current: null };
const mockMicRef: {
  current: (IMicEngine & {
    latestChord: ChordDetectionEvent | null;
    latestNote: NoteDetectionEvent | null;
    emitChord: (ev: ChordDetectionEvent) => void;
    emitNote: (ev: NoteDetectionEvent) => void;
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

vi.mock('../../engine/mic', () => ({
  useMicEngine: () => {
    if (!mockMicRef.current) {
      throw new Error('mockMicRef not initialized');
    }
    return mockMicRef.current;
  },
}));

// Import PlayAlongPage AFTER vi.mock declarations
import { PlayAlongPage } from '../../pages/PlayAlongPage';

function makeStrumSongFixture(options?: { withStems?: boolean }): UkuSong {
  return {
    id: options?.withStems ? 'song-v21-stems' : 'song-v21-strum',
    meta: {
      title: options?.withStems ? '分轨移调测试曲' : '真琴手感测试曲',
      artist: 'UkuPlay Test',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 100,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 12,
      difficulty: 'beginner',
      playStyle: 'strum',
      tags: ['测试'],
      source: options?.withStems ? 'audio-ai' : 'builtin',
    },
    sections: [
      {
        id: 'sec-a',
        name: 'A段',
        startBar: 1,
        endBar: 3,
        startTimeSec: 0,
        endTimeSec: 7.2,
      },
    ],
    beatGrid: [
      { bar: 1, beat: 1, timeSec: 0, isDownbeat: true },
      { bar: 1, beat: 2, timeSec: 0.6 },
      { bar: 1, beat: 3, timeSec: 1.2 },
      { bar: 1, beat: 4, timeSec: 1.8 },
      { bar: 2, beat: 1, timeSec: 2.4, isDownbeat: true },
      { bar: 3, beat: 1, timeSec: 4.8, isDownbeat: true },
    ],
    chords: [
      {
        id: 'ch-1',
        sectionId: 'sec-a',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 4,
        durationSec: 2.4,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'down-4',
        lyric: '第一小节',
      },
      {
        id: 'ch-2',
        sectionId: 'sec-a',
        bar: 2,
        beat: 1,
        timeSec: 2.4,
        durationBeats: 4,
        durationSec: 2.4,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'down-4',
        lyric: '保持同和弦',
      },
      {
        id: 'ch-3',
        sectionId: 'sec-a',
        bar: 3,
        beat: 1,
        timeSec: 4.8,
        durationBeats: 4,
        durationSec: 2.4,
        symbol: 'G',
        voicingId: 'G-open',
        strumPatternId: 'down-4',
        lyric: '切换到G',
      },
    ],
    tracks: {
      ukuleleRefNotes: [],
      audioStems: options?.withStems
        ? {
            originalKey: 'blob-orig',
            vocalsKey: 'blob-vox',
            accompanimentKey: 'blob-acc',
          }
        : undefined,
    },
  };
}

function createMockAudio(overrides: Partial<PlaybackState> = {}): IAudioEngine {
  const state: PlaybackState = {
    status: 'ready',
    currentTimeSec: 0,
    durationSec: 12,
    playbackRate: 1,
    loopRange: null,
    mixer: { ...DEFAULT_MIXER_STATE },
    activeSectionId: 'sec-a',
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

function createMockMic(status: IMicEngine['status'] = 'idle') {
  const chordListeners = new Set<(ev: ChordDetectionEvent) => void>();
  const noteListeners = new Set<(ev: NoteDetectionEvent) => void>();
  return {
    status,
    config: { ...DEFAULT_MIC_CONFIG },
    errorMessage: null,
    latestChord: null as ChordDetectionEvent | null,
    latestNote: null as NoteDetectionEvent | null,
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
    updateConfig: vi.fn().mockResolvedValue(undefined),
    setExpectedChord: vi.fn(),
    setSongChords: vi.fn(),
    setExpectedTabEvent: vi.fn(),
    onTunerReading: vi.fn(() => () => {}),
    onStrumOnset: vi.fn(() => () => {}),
    onChordDetected: vi.fn((cb: (ev: ChordDetectionEvent) => void) => {
      chordListeners.add(cb);
      return () => {
        chordListeners.delete(cb);
      };
    }),
    onNoteDetected: vi.fn((cb: (ev: NoteDetectionEvent) => void) => {
      noteListeners.add(cb);
      return () => {
        noteListeners.delete(cb);
      };
    }),
    emitChord(ev: ChordDetectionEvent) {
      for (const cb of chordListeners) cb(ev);
    },
    emitNote(ev: NoteDetectionEvent) {
      for (const cb of noteListeners) cb(ev);
    },
  };
}

describe('V2.1 Playability, Scoring Report & Backup UI (Track B)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAudioRef.current = createMockAudio();
    mockMicRef.current = createMockMic('idle');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('H1: syncs deduplicated song chords to mic.setSongChords and clears on unmount', () => {
    const song = makeStrumSongFixture();
    const { unmount } = render(
      <PlayAlongPage
        song={song}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onPracticeChordSwitch={() => {}}
      />
    );

    expect(mockMicRef.current!.setSongChords).toHaveBeenCalledWith(['C', 'G']);
    // 3A-speaker compliance: no forced headphone prompt
    expect(screen.queryByText(/请佩戴耳机/)).toBeNull();
    expect(screen.queryByText(/请戴耳机/)).toBeNull();

    unmount();
    expect(mockMicRef.current!.setSongChords).toHaveBeenLastCalledWith(null);
  });

  it('H2: renders count-in overlay with chord diagram, hides on end, and gates mic scoring during count-in', () => {
    const song = makeStrumSongFixture();
    const activeCountIn: CountInState = {
      active: true,
      reason: 'start',
      currentBeat: 2,
      totalBeats: 4,
      previewChordSymbol: 'C',
      previewVoicingId: 'C-open',
    };
    mockAudioRef.current = createMockAudio({
      status: 'ready',
      countIn: activeCountIn,
    });
    mockMicRef.current = createMockMic('active');

    const { rerender } = render(
      <PlayAlongPage
        song={song}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onPracticeChordSwitch={() => {}}
      />
    );

    const overlay = screen.getByTestId('count-in-overlay');
    expect(overlay.textContent).toContain('预备拍');
    expect(screen.getByTestId('count-in-beat-number').textContent).toBe('2');
    expect(screen.getByTestId('count-in-preview-chord').textContent).toContain('C');
    expect(screen.getByLabelText('C chord diagram')).toBeTruthy();

    // Emit a wrong-chord mic event during count-in -> must be strictly ignored
    mockMicRef.current.emitChord({
      songTimeSec: 0,
      detectedSymbol: 'Am',
      expectedSymbol: 'C',
      confidence: 0.9,
      chroma: new Array(12).fill(0),
      isMatch: false,
      timingOffsetMs: 0,
    });

    // End count-in and transition to ended -> if anything had been recorded, report would auto-open
    mockAudioRef.current = createMockAudio({
      status: 'ended',
      countIn: null,
    });
    rerender(
      <PlayAlongPage
        song={song}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onPracticeChordSwitch={() => {}}
      />
    );

    expect(screen.queryByTestId('count-in-overlay')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '演奏评分与弱项诊断报告' })).toBeNull();
  });

  it('H2: displays hold hint for repeated chord, change hint for next chord, and toggles loop options', () => {
    const song = makeStrumSongFixture();
    mockAudioRef.current = createMockAudio({
      activeChordEventId: 'ch-1',
      loopCountInEnabled: true,
      fullSongLoopEnabled: false,
    });

    const { rerender } = render(
      <PlayAlongPage
        song={song}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onPracticeChordSwitch={() => {}}
      />
    );

    // ch-1 (C) -> ch-2 (C) => hold
    const holdHint = screen.getByTestId('next-chord-hint');
    expect(holdHint.getAttribute('data-hint-kind')).toBe('hold');
    expect(holdHint.textContent).toContain('保持当前和弦（C）');

    // Toggle loop count-in & full-song loop
    fireEvent.click(screen.getByRole('button', { name: /循环过渡拍/ }));
    expect(mockAudioRef.current.setLoopCountInEnabled).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: /整曲循环/ }));
    expect(mockAudioRef.current.setFullSongLoopEnabled).toHaveBeenCalledWith(true);

    // ch-2 (C) -> ch-3 (G) => change
    mockAudioRef.current = createMockAudio({ activeChordEventId: 'ch-2' });
    rerender(
      <PlayAlongPage
        song={song}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onPracticeChordSwitch={() => {}}
      />
    );
    const changeHint = screen.getByTestId('next-chord-hint');
    expect(changeHint.getAttribute('data-hint-kind')).toBe('change');
    expect(changeHint.textContent).toContain('准备换 G');
  });

  it('H3: loads/saves virtual capo transpose and shows non-blocking hint for V2.0 audio stems', async () => {
    const getTransposeSpy = vi.spyOn(practiceDb, 'getSongTranspose').mockResolvedValue(2);
    const saveTransposeSpy = vi.spyOn(practiceDb, 'saveSongTranspose').mockResolvedValue(3);

    const stemSong = makeStrumSongFixture({ withStems: true });
    mockAudioRef.current = createMockAudio({ transposeSemitones: 2 });

    render(
      <PlayAlongPage
        song={stemSong}
        onGoToSongs={() => {}}
        onSessionSaved={async () => {}}
        onPracticeChordSwitch={() => {}}
      />
    );

    await waitFor(() => {
      expect(getTransposeSpy).toHaveBeenCalledWith(stemSong.id);
      expect(mockAudioRef.current!.setTransposeSemitones).toHaveBeenCalledWith(2);
    });

    expect(screen.getByTestId('transpose-value').textContent).toBe('+2 半音');
    expect(screen.getByTestId('stem-transpose-hint').textContent).toContain(
      '原曲分轨保持原调，移调仅作用于示范琴声'
    );

    fireEvent.click(screen.getByLabelText('升高半音'));
    expect(mockAudioRef.current!.setTransposeSemitones).toHaveBeenCalledWith(3);
    expect(saveTransposeSpy).toHaveBeenCalledWith(stemSong.id, 3);

    fireEvent.click(screen.getByRole('button', { name: '归零' }));
    expect(mockAudioRef.current!.setTransposeSemitones).toHaveBeenCalledWith(0);
    expect(saveTransposeSpy).toHaveBeenCalledWith(stemSong.id, 0);
  });

  it('H6: toggles fullscreen focus mode (with Esc exit) and acquires/releases WakeLock safely', async () => {
    const releaseMock = vi.fn().mockResolvedValue(undefined);
    const requestMock = vi.fn().mockResolvedValue({
      released: false,
      release: releaseMock,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const originalWakeLock = (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestMock },
      configurable: true,
    });

    try {
      const song = makeStrumSongFixture();
      mockAudioRef.current = createMockAudio({ status: 'playing' });

      const { rerender, unmount } = render(
        <PlayAlongPage
          song={song}
          onGoToSongs={() => {}}
          onSessionSaved={async () => {}}
          onPracticeChordSwitch={() => {}}
        />
      );

      await waitFor(() => {
        expect(requestMock).toHaveBeenCalledWith('screen');
      });

      // Toggle fullscreen on, then exit via Escape
      const root = screen.getByTestId('play-along-root');
      expect(root.getAttribute('data-fullscreen')).toBe('false');
      fireEvent.click(screen.getByRole('button', { name: /全屏专注/ }));
      expect(root.getAttribute('data-fullscreen')).toBe('true');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(root.getAttribute('data-fullscreen')).toBe('false');

      // Pause releases WakeLock
      mockAudioRef.current = createMockAudio({ status: 'paused', countIn: null });
      rerender(
        <PlayAlongPage
          song={song}
          onGoToSongs={() => {}}
          onSessionSaved={async () => {}}
          onPracticeChordSwitch={() => {}}
        />
      );
      await waitFor(() => {
        expect(releaseMock).toHaveBeenCalled();
      });

      unmount();
    } finally {
      Object.defineProperty(navigator, 'wakeLock', {
        value: originalWakeLock,
        configurable: true,
      });
    }
  });

  it('H6: PracticeReportModal separates passRate vs coverageRate and renders all-wrong section as red 0%', () => {
    const report: WeakSpotReport = {
      songId: 'song-1',
      overallScore: 42,
      chordScore: 50,
      rhythmScore: 60,
      continuityScore: 100,
      passRate: 50,
      coverageRate: 100,
      gradeCounts: {
        perfect: 2,
        good: 1,
        early: 1,
        late: 0,
        wrong: 4,
        miss: 0,
      },
      sectionScores: [
        {
          sectionId: 'sec-ok',
          sectionName: '主歌 A',
          startBar: 1,
          endBar: 4,
          totalEvents: 4,
          hitCount: 4,
          chordAccuracy: 100,
          rhythmAccuracy: 95,
          overallScore: 98,
          maxConsecutiveErrors: 0,
          isWeakSpot: false,
          coveredCount: 4,
          coverageRate: 100,
          passCount: 4,
          passRate: 100,
          wrongCount: 0,
          missCount: 0,
        },
        {
          sectionId: 'sec-all-wrong',
          sectionName: '副歌 B',
          startBar: 5,
          endBar: 8,
          totalEvents: 4,
          hitCount: 0,
          chordAccuracy: 0,
          rhythmAccuracy: 50,
          overallScore: 20,
          maxConsecutiveErrors: 4,
          isWeakSpot: true,
          coveredCount: 4,
          coverageRate: 100,
          passCount: 0,
          passRate: 0,
          wrongCount: 4,
          missCount: 0,
        },
      ],
      weakSpots: [],
      bottlenecks: [],
    };

    render(
      <PracticeReportModal
        open={true}
        songTitle="小星星"
        report={report}
        onReinforceSection={() => {}}
        onPracticeChordSwitch={() => {}}
        onClose={() => {}}
      />
    );

    expect(screen.getByTestId('report-pass-rate').textContent).toBe('50%');
    expect(screen.getByTestId('report-coverage-rate').textContent).toBe('100%');

    const grades = screen.getByTestId('report-grade-counts').textContent ?? '';
    expect(grades).toContain('准 2');
    expect(grades).toContain('良 1');
    expect(grades).toContain('早 1');
    expect(grades).toContain('错 4');
    expect(grades).toContain('漏 0');

    const wrongCard = screen.getByTestId('section-card-sec-all-wrong');
    expect(wrongCard.textContent).toContain('合格 0% · 覆盖 100%');
    const wrongBar = screen.getByTestId('section-bar-sec-all-wrong');
    expect(wrongBar.className).toContain('bg-rose-500');
    expect(wrongBar.getAttribute('style')).toContain('width: 0%');
  });

  it('H6: StatsPage supports JSON backup export, error validation, and merge/replace import with onDataRestored', async () => {
    const sampleSong = makeStrumSongFixture();
    const validBackupJson = serializeBackup({
      customSongs: [sampleSong],
      sessions: [
        {
          id: 'sess-1',
          songId: sampleSong.id,
          songTitle: sampleSong.meta.title,
          startedAt: '2026-12-08T00:00:00.000Z',
          completedAt: '2026-12-08T00:02:00.000Z',
          durationSec: 120,
          playbackRate: 1,
          audioMode: 'speaker',
          usedMic: true,
          overallScore: 91,
          chordScore: 92,
          rhythmScore: 90,
          continuityScore: 95,
          sectionScores: [],
          weakSpotSectionIds: [],
        },
      ],
      settings: {
        songTransposes: { [sampleSong.id]: 2 },
      },
    });

    const exportSpy = vi.spyOn(practiceDb, 'exportBackupData').mockResolvedValue({
      app: 'uku-app',
      version: 1,
      exportedAt: '2026-12-08T00:00:00.000Z',
      customSongs: [sampleSong],
      sessions: [],
      settings: {},
    });
    const importSpy = vi
      .spyOn(practiceDb, 'importBackupData')
      .mockResolvedValue({ songsImported: 1, sessionsImported: 1 });
    const onDataRestored = vi.fn().mockResolvedValue(undefined);

    render(
      <StatsPage
        sessions={[]}
        masteryMap={{}}
        onDataRestored={onDataRestored}
      />
    );

    // 1. Export JSON backup
    fireEvent.click(screen.getByRole('button', { name: /导出 JSON 备份/ }));
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('backup-export-status').textContent).toContain(
        '1 首自定义曲谱'
      );
    });

    // 2. Invalid JSON -> Chinese error + confirm button disabled
    const textarea = screen.getByLabelText('粘贴 JSON 备份内容');
    const confirmBtn = screen.getByRole('button', { name: /确认导入恢复/ });

    fireEvent.change(textarea, { target: { value: '{broken json' } });
    expect(screen.getByTestId('backup-parse-error').textContent).toContain('JSON 格式有误');
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);

    // 3. Future schema version -> Chinese error + confirm button disabled
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          app: 'uku-app',
          version: 99,
          customSongs: [],
          sessions: [],
          settings: {},
        }),
      },
    });
    expect(screen.getByTestId('backup-parse-error').textContent).toContain('高于当前应用支持的版本');
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);

    // 4. Valid JSON -> preview shown, switch to replace mode, confirm triggers importBackupData + onDataRestored
    fireEvent.change(textarea, { target: { value: validBackupJson } });
    expect(screen.getByTestId('backup-import-preview').textContent).toContain('1 首曲谱');
    expect(screen.getByTestId('backup-import-preview').textContent).toContain('1 条记录');
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '覆盖恢复' }));
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledWith(
        expect.objectContaining({ app: 'uku-app', version: 1 }),
        'replace'
      );
      expect(onDataRestored).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('backup-import-feedback').textContent).toContain('恢复成功');
    });
  });
});
