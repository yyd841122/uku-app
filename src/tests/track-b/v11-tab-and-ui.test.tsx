import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EventJudgement, NoteDetectionEvent, UkuSong } from '../../contracts';
import { STARTER_SONGS } from '../../data/starter-songs';
import { MicEngine } from '../../engine/mic/mic-manager';
import { renderHighwayFrame } from '../../engine/renderer/highway-renderer';
import { PlayAlongCanvas } from '../../engine/renderer/PlayAlongCanvas';
import {
  computeTabScoreGeometry,
  createTabEngraving,
  fitTabScoreViewport,
} from '../../engine/renderer/tab-engraving';
import {
  computeTabPixelsPerSec,
  renderTabFrame,
  resolveSongTabEvents,
} from '../../engine/renderer/tab-renderer';
import { getTabTheme } from '../../engine/renderer/tab-theme';
import { ScoringEngine } from '../../engine/scoring';
import { PlayAlongPage, findTargetTabEvent } from '../../pages/PlayAlongPage';
import { SongsPage } from '../../pages/SongsPage';
import {
  DEFAULT_TAB_VIEW_PREFS,
  getSavedDisplayStyle,
  getSavedTabPrefs,
  saveDisplayStyle,
  saveTabPrefs,
} from '../../storage/practice-db';

interface RecordedTextCall {
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

function createMockCanvasContext() {
  const texts: RecordedTextCall[] = [];
  const gradient = { addColorStop: vi.fn() };

  const ctx = {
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
    createLinearGradient: vi.fn(() => gradient),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    fillText: vi.fn((text: string, x: number, y: number) => {
      texts.push({ text: String(text), x, y });
    }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;

  return { ctx, texts };
}

function makeFingerstyleFixture(): UkuSong {
  return {
    id: 'test-fs-pima',
    meta: {
      title: '测试指弹练习曲',
      artist: 'UkuPlay 指弹教室',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 80,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 12,
      difficulty: 'beginner',
      playStyle: 'fingerstyle',
      tags: ['指弹', 'PIMA'],
      source: 'builtin',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'A段 分解入门',
        startBar: 1,
        endBar: 2,
        startTimeSec: 0,
        endTimeSec: 6,
      },
      {
        id: 'sec-2',
        name: 'B段 旋律进阶',
        startBar: 3,
        endBar: 4,
        startTimeSec: 6,
        endTimeSec: 12,
      },
    ],
    beatGrid: [
      { bar: 1, beat: 1, timeSec: 0, isDownbeat: true },
      { bar: 1, beat: 2, timeSec: 0.75 },
      { bar: 1, beat: 3, timeSec: 1.5 },
      { bar: 1, beat: 4, timeSec: 2.25 },
      { bar: 2, beat: 1, timeSec: 3.0, isDownbeat: true },
      { bar: 3, beat: 1, timeSec: 6.0, isDownbeat: true },
      { bar: 4, beat: 1, timeSec: 9.0, isDownbeat: true },
    ],
    chords: [
      {
        id: 'ch-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 4,
        durationSec: 3,
        symbol: 'C',
        voicingId: 'C-open',
        strumPatternId: 'arpeggio-4-4',
        lyric: '一闪|一闪|亮晶|晶',
      },
      {
        id: 'ch-2',
        sectionId: 'sec-2',
        bar: 3,
        beat: 1,
        timeSec: 6,
        durationBeats: 4,
        durationSec: 3,
        symbol: 'G7',
        voicingId: 'G7-open',
        strumPatternId: 'arpeggio-4-4',
        lyric: '满天|都是|小星|星',
      },
    ],
    lyrics: [
      {
        id: 'lyr-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 1,
        durationSec: 0.75,
        text: '一闪',
        chordEventId: 'ch-1',
      },
      {
        id: 'lyr-2',
        sectionId: 'sec-1',
        bar: 1,
        beat: 2,
        timeSec: 0.75,
        durationBeats: 1,
        durationSec: 0.75,
        text: '亮晶',
        chordEventId: 'ch-1',
      },
      {
        id: 'lyr-3',
        sectionId: 'sec-2',
        bar: 3,
        beat: 1,
        timeSec: 6,
        durationBeats: 1,
        durationSec: 0.75,
        text: '满天',
        chordEventId: 'ch-2',
      },
    ],
    tabEvents: [
      {
        id: 'tab-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 0,
        durationBeats: 1,
        durationSec: 0.75,
        notes: [{ stringIndex: 1, fret: 0, midi: 60, finger: 'p' }],
        technique: 'pluck',
        chordSymbol: 'C',
        scorable: true,
      },
      {
        id: 'tab-2',
        sectionId: 'sec-1',
        bar: 1,
        beat: 2,
        timeSec: 0.75,
        durationBeats: 1,
        durationSec: 0.75,
        notes: [{ stringIndex: 2, fret: 0, midi: 64, finger: 'i' }],
        technique: 'pluck',
        chordSymbol: 'C',
        scorable: true,
      },
      {
        id: 'tab-3',
        sectionId: 'sec-1',
        bar: 1,
        beat: 3,
        timeSec: 1.5,
        durationBeats: 1,
        durationSec: 0.75,
        notes: [{ stringIndex: 3, fret: 3, midi: 72, finger: 'a' }],
        technique: 'pluck',
        chordSymbol: 'C',
        scorable: true,
      },
      {
        id: 'tab-4',
        sectionId: 'sec-2',
        bar: 3,
        beat: 1,
        timeSec: 6.0,
        durationBeats: 1,
        durationSec: 0.75,
        notes: [{ stringIndex: 0, fret: 2, midi: 69, finger: 'p' }],
        technique: 'pluck',
        chordSymbol: 'G7',
        scorable: true,
      },
      {
        id: 'tab-5',
        sectionId: 'sec-2',
        bar: 3,
        beat: 2,
        timeSec: 6.75,
        durationBeats: 1,
        durationSec: 0.75,
        notes: [{ stringIndex: 3, fret: 2, midi: 71, finger: 'a' }],
        technique: 'pluck',
        chordSymbol: 'G7',
        scorable: true,
      },
      {
        id: 'tab-6',
        sectionId: 'sec-2',
        bar: 3,
        beat: 3,
        timeSec: 7.5,
        durationBeats: 1,
        durationSec: 0.75,
        notes: [{ stringIndex: 2, fret: 1, midi: 65, finger: 'm' }],
        technique: 'pluck',
        chordSymbol: 'G7',
        scorable: true,
      },
    ],
    tracks: {
      ukuleleRefNotes: [
        { timeSec: 0, durationSec: 0.75, midi: 60, velocity: 0.8, stringIndex: 1, fret: 0 },
        { timeSec: 0.75, durationSec: 0.75, midi: 64, velocity: 0.8, stringIndex: 2, fret: 0 },
        { timeSec: 1.5, durationSec: 0.75, midi: 72, velocity: 0.85, stringIndex: 3, fret: 3 },
      ],
    },
  };
}

describe('V1.1 Track B — 4-String Tab Renderer, Lyric Lane, View Switcher & Fingerstyle UI', () => {
  beforeEach(async () => {
    await saveDisplayStyle('chord-cards');
    await saveTabPrefs(DEFAULT_TAB_VIEW_PREFS);
    // Stub canvas 2D context for jsdom component renders
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      return createMockCanvasContext().ctx;
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renderTabFrame draws A-E-C-G string labels top-to-bottom and fret numbers for both strum and fingerstyle songs', () => {
    const fsSong = makeFingerstyleFixture();
    const { ctx: fsCtx, texts: fsTexts } = createMockCanvasContext();

    const judgements: Record<string, EventJudgement> = {
      'tab-1': {
        chordEventId: 'tab-1',
        tabEventId: 'tab-1',
        sectionId: 'sec-1',
        expectedSymbol: 'C',
        detectedSymbol: 'C4',
        grade: 'perfect',
        timingOffsetMs: 12,
        confidence: 0.95,
        evaluatedAtSec: 0.01,
      },
    };

    renderTabFrame(fsCtx, {
      song: fsSong,
      currentTimeSec: 0.5,
      width: 800,
      height: 260,
      loopRange: null,
      judgements,
      waitingTabEventId: 'tab-2',
    });

    // Verify A, E, C, G gutter labels exist in strict top-to-bottom vertical order
    const gutterLabels = ['A', 'E', 'C', 'G'].map((lbl) =>
      fsTexts.find((t) => t.text === lbl && t.x < 34)
    );
    expect(gutterLabels.every(Boolean)).toBe(true);
    expect(gutterLabels[0]!.y).toBeLessThan(gutterLabels[1]!.y);
    expect(gutterLabels[1]!.y).toBeLessThan(gutterLabels[2]!.y);
    expect(gutterLabels[2]!.y).toBeLessThan(gutterLabels[3]!.y);

    // Verify fret numbers, finger hints, and beat-synced lyrics were rendered
    const allStrings = fsTexts.map((t) => t.text);
    expect(allStrings).toContain('0');
    expect(allStrings).toContain('3');
    expect(allStrings).toContain('p');
    expect(allStrings).toContain('i');
    expect(allStrings).toContain('a');
    expect(allStrings).toContain('一闪');
    expect(allStrings).toContain('亮晶');

    // Also verify renderTabFrame works on a real starter strum song
    const strumSong = STARTER_SONGS[0];
    const { ctx: strumCtx, texts: strumTexts } = createMockCanvasContext();
    renderTabFrame(strumCtx, {
      song: strumSong,
      currentTimeSec: 0.5,
      width: 800,
      height: 260,
      loopRange: null,
      judgements: {},
    });
    const strumAllStrings = strumTexts.map((t) => t.text);
    expect(strumAllStrings).toContain('A');
    expect(strumAllStrings).toContain('E');
    expect(strumAllStrings).toContain('C');
    expect(strumAllStrings).toContain('G');
    expect(strumAllStrings.some((s) => /^\d+$/.test(s))).toBe(true);
  });

  it('renderHighwayFrame renders beat-synced lyric tokens via lyric lane', () => {
    const fsSong = makeFingerstyleFixture();
    const { ctx, texts } = createMockCanvasContext();

    renderHighwayFrame(ctx, {
      song: fsSong,
      currentTimeSec: 0.5,
      width: 800,
      height: 260,
      loopRange: null,
      judgements: {},
    });

    const renderedTexts = texts.map((t) => t.text);
    expect(renderedTexts).toContain('一闪');
    expect(renderedTexts).toContain('亮晶');
    expect(renderedTexts).toContain('C');
  });

  it('SongsPage filters by 全部 / 和弦弹唱 / 指弹练习 and shows 指弹 badge & ChordPro beat-lyric hint', async () => {
    const fsFixture = makeFingerstyleFixture();
    const combinedSongs: UkuSong[] = [...STARTER_SONGS, fsFixture];

    render(
      <SongsPage
        songs={combinedSongs}
        masteryMap={{}}
        onSelectSong={vi.fn()}
        onImportCustomSong={vi.fn(async () => {})}
        onDeleteCustomSong={vi.fn(async () => {})}
      />
    );

    // Wait for async searchSongs effect to populate initial results
    await waitFor(() => {
      expect(screen.getByText(fsFixture.meta.title)).toBeInTheDocument();
      expect(screen.getByText(STARTER_SONGS[0].meta.title)).toBeInTheDocument();
    });

    // Fingerstyle badge is visible
    expect(screen.getAllByText('指弹').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('弹唱').length).toBeGreaterThanOrEqual(1);

    // Filter to 指弹练习
    fireEvent.click(screen.getByRole('button', { name: '指弹练习' }));
    expect(screen.getByText(fsFixture.meta.title)).toBeInTheDocument();
    expect(screen.queryByText(STARTER_SONGS[0].meta.title)).not.toBeInTheDocument();

    // Filter to 和弦弹唱
    fireEvent.click(screen.getByRole('button', { name: '和弦弹唱' }));
    expect(screen.queryByText(fsFixture.meta.title)).not.toBeInTheDocument();
    expect(screen.getByText(STARTER_SONGS[0].meta.title)).toBeInTheDocument();

    // Filter back to 全部
    fireEvent.click(screen.getByRole('button', { name: '全部' }));
    expect(screen.getByText(fsFixture.meta.title)).toBeInTheDocument();
    expect(screen.getByText(STARTER_SONGS[0].meta.title)).toBeInTheDocument();

    // Open ChordPro importer and verify | beat-lyric separator hint
    fireEvent.click(screen.getByRole('button', { name: /粘贴 ChordPro 一键成谱/ }));
    expect(screen.getByText(/\[C\]一闪\|一闪\|亮晶\|晶/)).toBeInTheDocument();
  });

  it('PlayAlongPage switches views, persists preference, auto-selects tab for fingerstyle, supports Wait-for-Note & fingerstyle report without forced headphone modal', async () => {
    const strumSong = STARTER_SONGS[0];
    const fsSong = makeFingerstyleFixture();
    const onSessionSaved = vi.fn(async () => {});

    const { rerender } = render(
      <PlayAlongPage
        song={strumSong}
        onGoToSongs={vi.fn()}
        onSessionSaved={onSessionSaved}
        onPracticeChordSwitch={vi.fn()}
      />
    );

    const canvasContainer = screen.getByTestId('play-along-canvas-container');
    expect(canvasContainer).toHaveAttribute('data-display-style', 'chord-cards');

    // Switch to 四线谱 and verify persistence
    fireEvent.click(screen.getByRole('button', { name: '四线谱' }));
    expect(canvasContainer).toHaveAttribute('data-display-style', 'tab');
    await waitFor(async () => {
      expect(await getSavedDisplayStyle()).toBe('tab');
    });

    // Switch back to 和弦卡片流 and verify persistence
    fireEvent.click(screen.getByRole('button', { name: '和弦卡片流' }));
    expect(canvasContainer).toHaveAttribute('data-display-style', 'chord-cards');
    await waitFor(async () => {
      expect(await getSavedDisplayStyle()).toBe('chord-cards');
    });

    // Load a fingerstyle song -> auto-switches to 'tab'
    rerender(
      <PlayAlongPage
        song={fsSong}
        onGoToSongs={vi.fn()}
        onSessionSaved={onSessionSaved}
        onPracticeChordSwitch={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('play-along-canvas-container')).toHaveAttribute(
        'data-display-style',
        'tab'
      );
    });

    // Fingerstyle Practice Panel is visible
    expect(screen.getByTestId('fingerstyle-practice-panel')).toBeInTheDocument();
    const targetChip = screen.getByTestId('fingerstyle-target-chip');
    expect(targetChip.textContent).toContain('C弦 空弦0(p)');

    // Click 试听该音 (should not throw even without real WebAudio)
    fireEvent.click(screen.getByRole('button', { name: /试听该音/ }));

    // Toggle Wait-for-Note mode & step to next note
    fireEvent.click(screen.getByRole('button', { name: '等待音符' }));
    const nextStepBtn = screen.getByRole('button', { name: /下一音 \(步进\)/ });
    expect(nextStepBtn).toBeInTheDocument();
    fireEvent.click(nextStepBtn);
    await waitFor(() => {
      expect(screen.getByTestId('fingerstyle-target-chip').textContent).toContain(
        'E弦 空弦0(i)'
      );
    });

    // Run fingerstyle demo simulation -> opens PracticeReportModal with "音符准确度 (55%)"
    fireEvent.click(screen.getByRole('button', { name: /模拟一次演示演奏/ }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '演奏评分与弱项诊断报告' })).toBeInTheDocument();
      expect(screen.getByText('音符准确度 (55%)')).toBeInTheDocument();
    });

    // Verify 3A-speaker compliance: zero forced headphone modal/popup
    expect(screen.queryByText(/请佩戴耳机/)).not.toBeInTheDocument();
    expect(screen.queryByText(/必须使用耳机/)).not.toBeInTheDocument();
  });

  it('ignores NoteDetectionEvent while paused/idle in fingerstyle play-along mode (no judgements recorded)', () => {
    const fsSong = makeFingerstyleFixture();
    const noteListeners: Array<(ev: NoteDetectionEvent) => void> = [];

    vi.spyOn(MicEngine.prototype, 'status', 'get').mockReturnValue('active');
    vi.spyOn(MicEngine.prototype, 'onNoteDetected').mockImplementation((listener) => {
      noteListeners.push(listener);
      return () => {
        const idx = noteListeners.indexOf(listener);
        if (idx >= 0) noteListeners.splice(idx, 1);
      };
    });
    const setExpectedSpy = vi.spyOn(MicEngine.prototype, 'setExpectedTabEvent');
    const recordNoteSpy = vi.spyOn(ScoringEngine.prototype, 'recordNoteDetection');

    render(
      <PlayAlongPage
        song={fsSong}
        onGoToSongs={vi.fn()}
        onSessionSaved={vi.fn(async () => {})}
        onPracticeChordSwitch={vi.fn()}
      />
    );

    // While paused/ready (not playing), expected tab event must be cleared
    expect(setExpectedSpy).toHaveBeenLastCalledWith(null);

    // Simulate mic emitting a note detection while paused/idle
    const noteEvent: NoteDetectionEvent = {
      songTimeSec: 0.05,
      detectedMidi: 60,
      detectedNoteName: 'C4',
      expectedMidis: [60],
      frequencyHz: 261.63,
      clarity: 0.92,
      isMatch: true,
      timingOffsetMs: 50,
      centsOffset: 3,
    };

    act(() => {
      for (const l of noteListeners) l(noteEvent);
    });

    // Zero judgements recorded while paused/idle
    expect(recordNoteSpy).not.toHaveBeenCalled();
  });

  it('matches and scores against the exact same TabEvent in continuous play-along (including early attacks past midpoint)', async () => {
    const fsSong = makeFingerstyleFixture();
    const tabEvents = fsSong.tabEvents!;

    // Unit check: tab-1 is at 0.0s, tab-2 is at 0.75s (midpoint 0.375s).
    // At 0.55s (past midpoint), findTargetTabEvent targets upcoming tab-2!
    expect(findTargetTabEvent(tabEvents, 0.2)?.id).toBe('tab-1');
    expect(findTargetTabEvent(tabEvents, 0.55)?.id).toBe('tab-2');
    expect(findTargetTabEvent(tabEvents, 3.5)).toBeNull(); // outside scoring window

    // Provide a minimal AudioContext stub so useAudioEngine enters 'playing' state cleanly
    const fakeGain = {
      gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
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

    try {
      const noteListeners: Array<(ev: NoteDetectionEvent) => void> = [];
      vi.spyOn(MicEngine.prototype, 'status', 'get').mockReturnValue('active');
      vi.spyOn(MicEngine.prototype, 'onNoteDetected').mockImplementation((listener) => {
        noteListeners.push(listener);
        return () => {
          const idx = noteListeners.indexOf(listener);
          if (idx >= 0) noteListeners.splice(idx, 1);
        };
      });
      const setExpectedSpy = vi.spyOn(MicEngine.prototype, 'setExpectedTabEvent');
      const recordNoteSpy = vi.spyOn(ScoringEngine.prototype, 'recordNoteDetection');

      render(
        <PlayAlongPage
          song={fsSong}
          onGoToSongs={vi.fn()}
          onSessionSaved={vi.fn(async () => {})}
          onPracticeChordSwitch={vi.fn()}
        />
      );

      // Start playback
      fireEvent.click(screen.getByRole('button', { name: /播放跟弹/ }));
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /暂停/ })).toBeInTheDocument();
      });

      // Seek past midpoint between tab-1 (0.0s) and tab-2 (0.75s) via canvas pointer click
      // At t=0, width=800, playheadX=176, pxPerSec=80 -> x = 176 + 0.55 * 80 = 220
      const canvas = screen.getByTestId('play-along-canvas');
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 800,
        bottom: 260,
        width: 800,
        height: 260,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      fireEvent.pointerDown(canvas, { clientX: 220 });
      fireEvent.pointerUp(canvas);

      // Both setExpectedTabEvent and onNoteDetected must agree on tab-2!
      await waitFor(() => {
        const calls = setExpectedSpy.mock.calls;
        const lastExpected = calls[calls.length - 1]?.[0];
        expect(lastExpected?.id).toBe('tab-2');
      });

      // Event with empty expectedMidis must be ignored even while playing
      act(() => {
        for (const l of noteListeners) {
          l({
            songTimeSec: 0.55,
            detectedMidi: 64,
            detectedNoteName: 'E4',
            expectedMidis: [],
            frequencyHz: 329.63,
            clarity: 0.9,
            isMatch: false,
            timingOffsetMs: -200,
            centsOffset: 0,
          });
        }
      });
      expect(recordNoteSpy).not.toHaveBeenCalled();

      // Valid early attack at 0.55s targets tab-2 — identical to setExpectedTabEvent!
      const earlyAttack: NoteDetectionEvent = {
        songTimeSec: 0.55,
        detectedMidi: 64,
        detectedNoteName: 'E4',
        expectedMidis: [64],
        frequencyHz: 329.63,
        clarity: 0.93,
        isMatch: true,
        timingOffsetMs: -200,
        centsOffset: 2,
      };
      act(() => {
        for (const l of noteListeners) l(earlyAttack);
      });

      expect(recordNoteSpy).toHaveBeenCalledTimes(1);
      expect(recordNoteSpy.mock.calls[0][1].id).toBe('tab-2');
    } finally {
      (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioCtx;
    }
  });

  it('renderTabFrame draws inline chord diagrams, playhead pill, rhythm beams/stems, Jianpu row, and switches between Paper and Dark themes', () => {
    const baseSong = makeFingerstyleFixture();
    // Add beamed 8th notes + slide + strum_down to exercise full sheet-music engraving path
    const richSong: UkuSong = {
      ...baseSong,
      tabEvents: [
        {
          id: 'ev-8a',
          sectionId: 'sec-1',
          bar: 1,
          beat: 1,
          timeSec: 0,
          durationBeats: 0.5,
          durationSec: 0.375,
          notes: [{ stringIndex: 1, fret: 0, midi: 60, finger: 'p' }],
          technique: 'strum_down',
          chordSymbol: 'C',
          scorable: true,
        },
        {
          id: 'ev-8b',
          sectionId: 'sec-1',
          bar: 1,
          beat: 1.5,
          timeSec: 0.375,
          durationBeats: 0.5,
          durationSec: 0.375,
          notes: [{ stringIndex: 2, fret: 0, midi: 64, finger: 'i' }],
          technique: 'pluck',
          chordSymbol: 'C',
          scorable: true,
        },
        {
          id: 'ev-slide',
          sectionId: 'sec-1',
          bar: 1,
          beat: 2,
          timeSec: 0.75,
          durationBeats: 1,
          durationSec: 0.75,
          notes: [{ stringIndex: 2, fret: 2, midi: 66, finger: 'm' }],
          technique: 'slide',
          chordSymbol: 'C',
          scorable: true,
        },
        {
          id: 'ev-dotted',
          sectionId: 'sec-1',
          bar: 1,
          beat: 3,
          timeSec: 1.5,
          durationBeats: 1.5,
          durationSec: 1.125,
          notes: [{ stringIndex: 3, fret: 3, midi: 72, finger: 'a' }],
          technique: 'pluck',
          chordSymbol: 'C',
          scorable: true,
        },
      ],
    };

    // 1. Warm Paper theme with inline chord diagrams + Jianpu enabled
    const paperStops: string[] = [];
    const { ctx: paperCtx, texts: paperTexts } = createMockCanvasContext();
    (paperCtx.createLinearGradient as ReturnType<typeof vi.fn>).mockImplementation(() => ({
      addColorStop: vi.fn((_offset: number, color: string) => {
        paperStops.push(color);
      }),
    }));

    renderTabFrame(paperCtx, {
      song: richSong,
      currentTimeSec: 0.2,
      width: 900,
      height: 360,
      loopRange: null,
      judgements: {},
      zoom: 1,
      theme: 'paper',
      showChordDiagrams: true,
      showNumberedNotation: true,
    });

    const paperTheme = getTabTheme('paper');
    expect(paperStops).toContain(paperTheme.paperBg);
    expect(paperStops).toContain(paperTheme.paperBgEnd);

    const paperStrings = paperTexts.map((t) => t.text);
    expect(paperStrings).toContain('现在弹这里');
    expect(paperStrings).toContain('C');
    expect(paperStrings).toContain('S'); // slide connector label
    expect(paperStrings).toContain('1'); // Jianpu degree 1 for C4 in C major
    expect(paperStrings).toContain('3'); // Jianpu degree 3 for E4 in C major
    // Inline chord diagram draws open-string circles & fretted dots via ctx.arc
    const paperArcCount = (paperCtx.arc as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(paperArcCount).toBeGreaterThan(3);

    // 2. Dark theme with chord diagrams hidden -> fewer arc calls & dark gradient stops
    const darkStops: string[] = [];
    const { ctx: darkCtx, texts: darkTexts } = createMockCanvasContext();
    (darkCtx.createLinearGradient as ReturnType<typeof vi.fn>).mockImplementation(() => ({
      addColorStop: vi.fn((_offset: number, color: string) => {
        darkStops.push(color);
      }),
    }));

    renderTabFrame(darkCtx, {
      song: richSong,
      currentTimeSec: 0.2,
      width: 900,
      height: 360,
      loopRange: null,
      judgements: {},
      zoom: 1.25,
      theme: 'dark',
      showChordDiagrams: false,
      showNumberedNotation: false,
    });

    const darkTheme = getTabTheme('dark');
    expect(darkStops).toContain(darkTheme.paperBg);
    expect(darkStops).toContain(darkTheme.paperBgEnd);
    expect(darkTexts.map((t) => t.text)).toContain('现在弹这里');
    expect((darkCtx.arc as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThan(
      paperArcCount
    );
  });

  it('PlayAlongPage renders TAB toolbar, persists zoom/theme/Jianpu/chord/fingering prefs, and collapses FingeringHintStrip', async () => {
    const fsSong = makeFingerstyleFixture();

    render(
      <PlayAlongPage
        song={fsSong}
        onGoToSongs={vi.fn()}
        onSessionSaved={vi.fn(async () => {})}
        onPracticeChordSwitch={vi.fn()}
      />
    );

    // TAB toolbar & FingeringHintStrip visible by default for fingerstyle song
    const toolbar = screen.getByTestId('tab-toolbar');
    expect(toolbar).toBeInTheDocument();
    const container = screen.getByTestId('play-along-canvas-container');
    expect(container).toHaveAttribute('data-tab-theme', 'paper');
    expect(container).toHaveAttribute('data-tab-zoom', '1');
    expect(screen.getByTestId('fingering-hint-strip')).toBeInTheDocument();
    expect(screen.getByTestId('fingering-hint-current')).toBeInTheDocument();
    expect(screen.getByTestId('fingering-hint-next')).toBeInTheDocument();

    // Collapse & re-expand FingeringHintStrip
    const collapseBtn = screen.getByRole('button', { name: /按弦提示：现在与下一步/ });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(collapseBtn);
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('fingering-hint-current')).not.toBeInTheDocument();
    fireEvent.click(collapseBtn);
    expect(screen.getByTestId('fingering-hint-current')).toBeInTheDocument();

    // Switch Zoom to 150%, Theme to 暗夜, enable 简谱, toggle 和弦图 OFF, toggle 按弦提示 OFF
    fireEvent.click(screen.getByRole('button', { name: '150%' }));
    fireEvent.click(screen.getByRole('button', { name: '暗夜' }));
    fireEvent.click(screen.getByRole('button', { name: '简谱' }));
    fireEvent.click(screen.getByRole('button', { name: '和弦图' }));
    fireEvent.click(screen.getByRole('button', { name: '按弦提示' }));

    expect(container).toHaveAttribute('data-tab-zoom', '1.5');
    expect(container).toHaveAttribute('data-tab-theme', 'dark');
    expect(screen.queryByTestId('fingering-hint-strip')).not.toBeInTheDocument();

    await waitFor(async () => {
      const saved = await getSavedTabPrefs();
      expect(saved).toEqual({
        zoom: 1.5,
        theme: 'dark',
        showChordDiagrams: false,
        showNumberedNotation: true,
        showFingeringHints: false,
      });
    });
  });

  it('PlayAlongCanvas in TAB mode seeks accurately across measure gutters via engraving.timeAt', () => {
    const fsSong = makeFingerstyleFixture();
    const onSeek = vi.fn();
    const width = 800;
    const height = 360;

    render(
      <PlayAlongCanvas
        song={fsSong}
        getCurrentTimeSec={() => 0}
        isPlaying={false}
        loopRange={null}
        judgements={{}}
        displayStyle="tab"
        tabZoom={1}
        tabTheme="paper"
        showTabChords={true}
        showNumberedNotation={false}
        onSeek={onSeek}
      />
    );

    const canvas = screen.getByTestId('play-along-canvas');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Compute exact screen X of bar 2 downbeat (t = 3.0s), which sits after bar 1's right gutter + bar 2's left gutter
    const engraving = createTabEngraving(fsSong, resolveSongTabEvents(fsSong), {
      pixelsPerSec: computeTabPixelsPerSec(width, 1),
      zoom: 1,
    });
    const geom = computeTabScoreGeometry(1, {
      showChordDiagrams: true,
      showNumberedNotation: false,
      showLyrics: true,
    });
    const fit = fitTabScoreViewport(geom.virtualHeight, height);
    const playheadX = width * 0.22;
    const bar2ScreenX =
      playheadX + (engraving.positionAt(3.0) - engraving.positionAt(0)) * fit.scale;

    fireEvent.pointerDown(canvas, { clientX: bar2ScreenX });
    fireEvent.pointerUp(canvas);

    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek.mock.calls[0][0]).toBeCloseTo(3.0, 2);
  });
});
