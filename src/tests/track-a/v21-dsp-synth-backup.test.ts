import { describe, expect, it, vi } from 'vitest';
import type { ChordEvent, PracticeSessionRecord, UkuSong } from '../../contracts';
import { getChordVoicing } from '../../data/chords-db';
import {
  computeCountInBeatDurationMs,
  getNextChordHint,
  getPreviewChordAtTime,
} from '../../engine/audio/count-in';
import { pluckStringPcm, synthesizeStrumPcm } from '../../engine/audio/karplus-strong';
import { MultiBusSynthEngine } from '../../engine/audio/synth-engine';
import {
  analyzePcmForChord,
  buildVoicingWeightedVector,
  matchChord,
} from '../../engine/mic/chord-matcher';
import {
  BiquadFilter,
  computeChroma,
  removeDcOffset,
  SpeakerPreprocessChain,
  SpectralFluxOnsetDetector,
} from '../../engine/mic/chroma-dsp';
import { ScoringEngine } from '../../engine/scoring';
import {
  parseAndValidateBackup,
  serializeBackup,
} from '../../storage/backup-codec';
import {
  DEFAULT_TAB_VIEW_PREFS,
  exportBackupData,
  getCalibrationOffsetMs,
  getCalibrationResult,
  getCustomSongs,
  getPracticeSessions,
  getSavedDisplayStyle,
  getSavedMicConfig,
  getSavedTabPrefs,
  getSongTranspose,
  importBackupData,
  saveCalibrationResult,
  saveCustomSong,
  saveDisplayStyle,
  saveMicConfig,
  savePracticeSession,
  saveSongTranspose,
  saveTabPrefs,
} from '../../storage/practice-db';
import { createWakeLockManager } from '../../utils/wake-lock';

const SAMPLE_RATE = 44100;
const OPEN_STRING_MIDI = [67, 60, 64, 69] as const;

function midiToFreq(midi: number, centsOffset = 0): number {
  return 440 * Math.pow(2, (midi - 69 + centsOffset / 100) / 12);
}

function rmsOf(buf: Float32Array, start = 0, end = buf.length): number {
  let sumSq = 0;
  const len = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    sumSq += buf[i] * buf[i];
  }
  return Math.sqrt(sumSq / len);
}

function makeSine(freqHz: number, length: number, amp = 0.5, sampleRate = SAMPLE_RATE): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function synthesizeChordPcm(
  frets: readonly [number, number, number, number],
  opts: { length?: number; centsOffset?: number; dcOffset?: number; noiseAmp?: number } = {}
): Float32Array {
  const length = opts.length ?? 4096;
  const cents = opts.centsOffset ?? 0;
  const dc = opts.dcOffset ?? 0;
  const noiseAmp = opts.noiseAmp ?? 0;
  const pcm = new Float32Array(length);
  let seed = 1234567;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296) * 2 - 1;
  };

  for (let s = 0; s < 4; s++) {
    const fret = frets[s];
    if (fret < 0) continue;
    const f0 = midiToFreq(OPEN_STRING_MIDI[s] + fret, cents);
    const phase = s * 0.7;
    for (let i = 0; i < length; i++) {
      const t = i / SAMPLE_RATE;
      pcm[i] +=
        0.22 * Math.sin(2 * Math.PI * f0 * t + phase) +
        0.09 * Math.sin(2 * Math.PI * f0 * 2 * t + phase) +
        0.04 * Math.sin(2 * Math.PI * f0 * 3 * t + phase);
    }
  }
  if (dc !== 0 || noiseAmp !== 0) {
    for (let i = 0; i < length; i++) {
      pcm[i] += dc + noiseAmp * nextRand();
    }
  }
  return pcm;
}

function makeTestSong(id = 'v21-test-song'): UkuSong {
  const chords: ChordEvent[] = [
    {
      id: 'c1',
      sectionId: 'sec-1',
      bar: 1,
      beat: 1,
      timeSec: 0,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'C',
      voicingId: 'C-open',
      strumPatternId: 'island',
    },
    {
      id: 'c2',
      sectionId: 'sec-1',
      bar: 2,
      beat: 1,
      timeSec: 2,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'C',
      voicingId: 'C-open',
      strumPatternId: 'island',
    },
    {
      id: 'c3',
      sectionId: 'sec-1',
      bar: 3,
      beat: 1,
      timeSec: 4,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'G',
      voicingId: 'G-open',
      strumPatternId: 'island',
    },
    {
      id: 'c4',
      sectionId: 'sec-1',
      bar: 4,
      beat: 1,
      timeSec: 6,
      durationBeats: 4,
      durationSec: 2,
      symbol: 'G7',
      voicingId: 'G7-open',
      strumPatternId: 'island',
    },
  ];

  return {
    id,
    meta: {
      title: 'V2.1 Test Song',
      artist: 'Legion',
      key: 'C',
      capo: 0,
      tuning: 'high-g',
      bpm: 120,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 },
      durationSec: 8,
      difficulty: 'beginner',
      source: 'custom',
    },
    sections: [
      {
        id: 'sec-1',
        name: 'Section 1',
        startBar: 1,
        endBar: 4,
        startTimeSec: 0,
        endTimeSec: 8,
      },
    ],
    beatGrid: [],
    chords,
    tracks: { ukuleleRefNotes: [] },
  };
}

describe('V2.1 Track A — H1 Speaker DSP, Dual Notch & Closed-Set Chord Matching', () => {
  it('attenuates 880Hz and 1320Hz pure sines by >= 40 dB while preserving ukulele strum', () => {
    const chain880 = new SpeakerPreprocessChain(SAMPLE_RATE);
    const sine880 = makeSine(880, SAMPLE_RATE, 0.5);
    const filtered880 = chain880.process(sine880, SAMPLE_RATE);
    // Measure steady-state after initial 100ms filter transient
    const inRms880 = rmsOf(sine880, 4410);
    const outRms880 = rmsOf(filtered880, 4410);
    const attenDb880 = 20 * Math.log10(inRms880 / Math.max(1e-12, outRms880));
    expect(attenDb880).toBeGreaterThanOrEqual(40);
    expect(outRms880 / inRms880).toBeLessThan(0.01);

    const chain1320 = new SpeakerPreprocessChain(SAMPLE_RATE);
    const sine1320 = makeSine(1320, SAMPLE_RATE, 0.5);
    const filtered1320 = chain1320.process(sine1320, SAMPLE_RATE);
    const inRms1320 = rmsOf(sine1320, 4410);
    const outRms1320 = rmsOf(filtered1320, 4410);
    const attenDb1320 = 20 * Math.log10(inRms1320 / Math.max(1e-12, outRms1320));
    expect(attenDb1320).toBeGreaterThanOrEqual(40);
    expect(outRms1320 / inRms1320).toBeLessThan(0.01);

    // Ukulele C chord strum passes through with strong energy
    const chainStrum = new SpeakerPreprocessChain(SAMPLE_RATE);
    const strum = synthesizeChordPcm([0, 0, 0, 3], { length: 4096, dcOffset: 0.2 });
    const filteredStrum = chainStrum.process(strum, SAMPLE_RATE);
    expect(rmsOf(filteredStrum)).toBeGreaterThan(0.15);

    // removeDcOffset zeroes mean without mutating input
    const dcFree = removeDcOffset(strum);
    let mean = 0;
    for (let i = 0; i < dcFree.length; i++) mean += dcFree[i];
    expect(Math.abs(mean / dcFree.length)).toBeLessThan(1e-6);

    // Direct BiquadFilter highpass attenuates 50Hz rumble
    const hp = BiquadFilter.highpass(150, SAMPLE_RATE, 0.707);
    const rumble = makeSine(50, 8192, 0.5);
    const hpOut = hp.process(rumble);
    expect(rmsOf(hpOut, 2048)).toBeLessThan(rmsOf(rumble, 2048) * 0.2);
  });

  it('rejects 880/1320Hz metronome clicks and <10ms impulse spikes while detecting real strums in speaker mode', () => {
    const detector = new SpectralFluxOnsetDetector({ audioMode: 'speaker' });
    const quiet = new Float32Array(2048);
    for (let i = 0; i < 6; i++) {
      expect(detector.processFrame(quiet, SAMPLE_RATE, i * 25).isOnset).toBe(false);
    }

    // Pure-tone 880Hz metronome click (4ms soft attack + exponential decay)
    const click880 = new Float32Array(2048);
    const atkSamples = Math.round(0.004 * SAMPLE_RATE);
    for (let i = 0; i < Math.round(0.035 * SAMPLE_RATE); i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.exp(-t / 0.006);
      const atk = i < atkSamples ? 0.5 * (1 - Math.cos((Math.PI * i) / atkSamples)) : 1;
      click880[i] = 0.5 * env * atk * Math.sin(2 * Math.PI * 880 * t);
    }
    expect(detector.processFrame(click880, SAMPLE_RATE, 200).isOnset).toBe(false);

    // Short < 10ms broadband impulse spike in first sub-window only (300 samples ~ 6.8ms)
    const spike = new Float32Array(2048);
    for (let i = 0; i < 300; i++) {
      spike[i] = 0.6 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    }
    expect(detector.processFrame(spike, SAMPLE_RATE, 400).isOnset).toBe(false);

    // Real ukulele strum triggers onset cleanly
    const strum = synthesizeChordPcm([0, 0, 0, 3], { length: 2048 });
    const res = detector.processFrame(strum, SAMPLE_RATE, 600);
    expect(res.isOnset).toBe(true);
  });

  it('uses 4-string multiplicity templates, Gaussian soft chroma for +-20 cents detuning, and closed-set matching', () => {
    // 4-string multiplicity for C [0,0,0,3] -> G4(7), C4(0), E4(4), C5(0): C=2, E=1, G=1
    const cVec = buildVoicingWeightedVector('C', 'high-g');
    expect(cVec).not.toBeNull();
    expect(cVec![0]).toBeCloseTo(2 / Math.sqrt(6), 5);
    expect(cVec![4]).toBeCloseTo(1 / Math.sqrt(6), 5);
    expect(cVec![7]).toBeCloseTo(1 / Math.sqrt(6), 5);

    // +-20 cents detuned C chord still recognized accurately
    const sharpC = synthesizeChordPcm([0, 0, 0, 3], { centsOffset: 20, dcOffset: 0.15 });
    const flatC = synthesizeChordPcm([0, 0, 0, 3], { centsOffset: -20, dcOffset: -0.1 });
    expect(analyzePcmForChord(sharpC, SAMPLE_RATE, 'C').isMatch).toBe(true);
    expect(analyzePcmForChord(flatC, SAMPLE_RATE, 'C').isMatch).toBe(true);

    // Closed-set ['C', 'G', 'G7'] protects noisy C chord from out-of-song Cmaj7 / Am7
    const noisyC = synthesizeChordPcm([0, 0, 0, 3], { noiseAmp: 0.08 });
    // Inject slight B4 (major 7th bleed) that could tempt Cmaj7 in open-set
    for (let i = 0; i < noisyC.length; i++) {
      noisyC[i] += 0.12 * Math.sin((2 * Math.PI * 493.88 * i) / SAMPLE_RATE);
    }
    const closedRes = analyzePcmForChord(noisyC, SAMPLE_RATE, 'C', 0.55, {
      allowedSymbols: ['C', 'G', 'G7'],
    });
    expect(closedRes.isMatch).toBe(true);
    expect(closedRes.detectedSymbol).toBe('C');
    expect(closedRes.topCandidates.every((c) => ['C', 'G', 'G7'].includes(c.symbol))).toBe(true);

    // Compute chroma returns unit-L2 vector for non-silent signal
    const chroma = computeChroma(sharpC, SAMPLE_RATE);
    let normSq = 0;
    for (let i = 0; i < 12; i++) normSq += chroma[i] * chroma[i];
    expect(Math.sqrt(normSq)).toBeCloseTo(1, 4);

    // Direct matchChord closed-set check on G with slight F bleed stays G
    const gChroma = new Float32Array(12);
    gChroma[7] = 0.72; // G
    gChroma[2] = 0.48; // D
    gChroma[11] = 0.48; // B
    gChroma[5] = 0.12; // weak F noise
    const gRes = matchChord(gChroma, 'G', 0.55, { allowedSymbols: ['C', 'G', 'G7'] });
    expect(gRes.isMatch).toBe(true);
    expect(gRes.detectedSymbol).toBe('G');
  });
});

describe('V2.1 Track A — H3 Karplus-Strong & Pure-Tone Metronome Synth', () => {
  it('synthesizes finite, decaying, zero-ended single plucks and ordered down/up strums', () => {
    const a1 = pluckStringPcm(440, SAMPLE_RATE, { durationSec: 0.6, seed: 42 });
    const a2 = pluckStringPcm(440, SAMPLE_RATE, { durationSec: 0.6, seed: 42 });
    expect(a1.length).toBe(Math.round(0.6 * SAMPLE_RATE));
    expect(a1[0]).toBe(a2[0]); // deterministic with seed

    let peak = 0;
    for (let i = 0; i < a1.length; i++) {
      expect(Number.isFinite(a1[i])).toBe(true);
      if (Math.abs(a1[i]) > peak) peak = Math.abs(a1[i]);
    }
    expect(peak).toBeCloseTo(0.95, 2);
    expect(Math.abs(a1[a1.length - 1])).toBe(0); // tail faded to 0
    // Natural decay: first 100ms louder than last 100ms
    expect(rmsOf(a1, 0, 4410)).toBeGreaterThan(rmsOf(a1, a1.length - 4410, a1.length));

    const cMidis = [67, 60, 64, 72]; // G4, C4, E4, C5
    const down = synthesizeStrumPcm(cMidis, { direction: 'down', seed: 7 });
    const up = synthesizeStrumPcm(cMidis, { direction: 'up', seed: 7 });
    expect(down.length).toBe(up.length);
    expect(down.length).toBeGreaterThan(0);
    expect(Math.abs(down[down.length - 1])).toBe(0);
    // First 20ms of down-strum is G4 (392Hz) while up-strum starts with C5 (523Hz) -> waveforms differ
    let diffEnergy = 0;
    for (let i = 0; i < 882; i++) {
      diffEnergy += Math.abs(down[i] - up[i]);
    }
    expect(diffEnergy).toBeGreaterThan(10);
  });

  it('uses Karplus-Strong AudioBuffer cache when AudioContext supports it and pure fixed-freq metronome', () => {
    const createdBuffers: { length: number; sampleRate: number }[] = [];
    const createdSources: { startedAt: number[] }[] = [];
    const oscFreqRamps: number[] = [];
    const oscFreqValues: number[] = [];

    const makeParam = (initial = 0) => ({
      value: initial,
      setValueAtTime: vi.fn((v: number) => oscFreqValues.push(v)),
      setTargetAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn((v: number) => oscFreqRamps.push(v)),
    });

    const ctx = {
      currentTime: 2.0,
      sampleRate: 44100,
      state: 'running',
      destination: {},
      createGain: vi.fn(() => ({
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          setTargetAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      })),
      createBuffer: vi.fn((_ch: number, length: number, sampleRate: number) => {
        const data = new Float32Array(length);
        createdBuffers.push({ length, sampleRate });
        return {
          length,
          sampleRate,
          getChannelData: () => data,
          copyToChannel: (src: Float32Array) => data.set(src),
        };
      }),
      createBufferSource: vi.fn(() => {
        const rec = { startedAt: [] as number[] };
        createdSources.push(rec);
        return {
          buffer: null,
          connect: vi.fn(),
          start: vi.fn((t: number) => rec.startedAt.push(t)),
        };
      }),
      createOscillator: vi.fn(() => ({
        type: 'sine',
        frequency: makeParam(440),
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      })),
    } as unknown as AudioContext;

    const synth = new MultiBusSynthEngine(ctx, { disableRemoteSoundfonts: true });
    // Trigger same note twice -> buffer created once (cached), 2 sources played
    synth.scheduleUkuleleNote(69, 2.0, 0.5, 0.8, 3);
    synth.scheduleUkuleleNote(69, 2.5, 0.5, 0.8, 3);
    expect(createdBuffers.length).toBe(1);
    expect(createdSources.length).toBe(2);

    // Chord preview with transposition uses Karplus-Strong buffers
    const cVoicing = getChordVoicing('C')!;
    const beforePreviewSources = createdSources.length;
    synth.playChordPreview(cVoicing, 2);
    expect(createdSources.length).toBe(beforePreviewSources + 4);

    // Metronome click: fixed 1320Hz (accent) & 880Hz (normal), NO frequency slide
    synth.playImmediateMetronomeClick(true);
    synth.playImmediateMetronomeClick(false);
    expect(oscFreqValues).toContain(1320);
    expect(oscFreqValues).toContain(880);
    expect(oscFreqRamps.length).toBe(0);
  });
});

describe('V2.1 Track A — H2 Count-In & Same-Chord Hold Helpers', () => {
  it('computes preview chord, hold/change/end hints, and clamped beat durations', () => {
    const song = makeTestSong();
    expect(getPreviewChordAtTime(song, 0)?.symbol).toBe('C');
    expect(getPreviewChordAtTime(song, 4.2)?.symbol).toBe('G');

    const holdHint = getNextChordHint(song, 'c1');
    expect(holdHint.kind).toBe('hold');
    expect(holdHint.label).toContain('保持');
    expect(holdHint.label).toContain('C');

    const changeHint = getNextChordHint(song, 'c2');
    expect(changeHint.kind).toBe('change');
    expect(changeHint.nextSymbol).toBe('G');

    const endHint = getNextChordHint(song, 'c4');
    expect(endHint.kind).toBe('end');

    expect(computeCountInBeatDurationMs(120, 1.0)).toBe(500);
    expect(computeCountInBeatDurationMs(120, 0.5)).toBe(1000);
    expect(computeCountInBeatDurationMs(0, 1.0)).toBe(600); // falls back to 100 BPM
  });
});

describe('V2.1 Track A — H6 PassRate vs CoverageRate, JSON Backup, Transpose & WakeLock', () => {
  it('separates passRate from coverageRate so 100% wrong section has 100% coverage and 0% passRate', () => {
    const song = makeTestSong('v21-scoring-song');
    const engine = new ScoringEngine(song);

    // Play every chord on time, but ALL wrong chords
    for (const c of song.chords) {
      engine.recordDetection(
        {
          songTimeSec: c.timeSec + 0.02,
          detectedSymbol: 'Dm',
          expectedSymbol: c.symbol,
          confidence: 0.7,
          chroma: new Array(12).fill(0),
          isMatch: false,
          timingOffsetMs: 20,
        },
        c
      );
    }

    const report = engine.computeReport(song);
    expect(report.coverageRate).toBe(100);
    expect(report.passRate).toBe(0);
    expect(report.gradeCounts).toEqual({
      perfect: 0,
      good: 0,
      early: 0,
      late: 0,
      wrong: 4,
      miss: 0,
    });
    expect(report.sectionScores[0].coverageRate).toBe(100);
    expect(report.sectionScores[0].passRate).toBe(0);
    expect(report.sectionScores[0].wrongCount).toBe(4);
    expect(report.sectionScores[0].missCount).toBe(0);
  });

  it('persists per-song transpose, round-trips JSON backup (merge/replace), and rejects malformed backups in Chinese', async () => {
    const songA = makeTestSong('backup-song-a');
    await saveCustomSong(songA);
    expect(await saveSongTranspose(songA.id, 12)).toBe(6); // clamped to +6
    expect(await getSongTranspose(songA.id)).toBe(6);
    expect(await saveSongTranspose(songA.id, -9)).toBe(-6); // clamped to -6
    expect(await saveSongTranspose(songA.id, -2)).toBe(-2);

    const sessionA: PracticeSessionRecord = {
      id: 'backup-sess-a',
      songId: songA.id,
      songTitle: songA.meta.title,
      startedAt: '2026-12-08T00:00:00Z',
      completedAt: '2026-12-08T00:02:00Z',
      durationSec: 120,
      playbackRate: 1,
      audioMode: 'speaker',
      usedMic: true,
      overallScore: 92,
      chordScore: 95,
      rhythmScore: 88,
      continuityScore: 90,
      sectionScores: [],
      weakSpotSectionIds: [],
    };
    await savePracticeSession(sessionA);

    const exported = await exportBackupData();
    const json = serializeBackup(exported);
    const parsed = parseAndValidateBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.settings.songTransposes?.[songA.id]).toBe(-2);

    // Replace import with a different song/session
    const songB = makeTestSong('backup-song-b');
    const jsonB = serializeBackup({
      customSongs: [songB],
      sessions: [{ ...sessionA, id: 'backup-sess-b', songId: songB.id }],
      settings: { songTransposes: { [songB.id]: 3 } },
    });
    const parsedB = parseAndValidateBackup(jsonB);
    expect(parsedB.ok).toBe(true);
    if (!parsedB.ok) return;

    await importBackupData(parsedB.data, 'replace');
    expect((await getCustomSongs()).map((s) => s.id)).toEqual(['backup-song-b']);
    expect((await getPracticeSessions()).map((s) => s.id)).toEqual(['backup-sess-b']);
    expect(await getSongTranspose(songB.id)).toBe(3);
    expect(await getSongTranspose(songA.id)).toBe(0);

    // Merge import restores songA without removing songB
    await importBackupData(parsed.data, 'merge');
    const mergedIds = (await getCustomSongs()).map((s) => s.id);
    expect(mergedIds).toContain('backup-song-a');
    expect(mergedIds).toContain('backup-song-b');

    // Invalid inputs return clear Chinese error messages
    const badJson = parseAndValidateBackup('{broken');
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error).toContain('JSON');

    const futureVer = parseAndValidateBackup(
      JSON.stringify({ app: 'uku-app', version: 99, customSongs: [], sessions: [], settings: {} })
    );
    expect(futureVer.ok).toBe(false);
    if (!futureVer.ok) expect(futureVer.error).toContain('高于当前应用支持的版本');

    const missingFields = parseAndValidateBackup(
      JSON.stringify({ app: 'uku-app', version: 1, customSongs: [{ id: '' }], sessions: [], settings: {} })
    );
    expect(missingFields.ok).toBe(false);
    if (!missingFields.ok) expect(missingFields.error).toContain('缺少必填字段');

    // Missing song structural fields (meta.bpm / meta.timeSignature / tracks.ukuleleRefNotes)
    const missingSongTracks = parseAndValidateBackup(
      JSON.stringify({
        app: 'uku-app',
        version: 1,
        customSongs: [
          {
            id: 'bad-song-1',
            meta: { title: 'No Tracks', bpm: 120, durationSec: 10, timeSignature: { beatsPerBar: 4, beatUnit: 4 } },
            sections: [],
            beatGrid: [],
            chords: [],
          },
        ],
        sessions: [],
        settings: {},
      })
    );
    expect(missingSongTracks.ok).toBe(false);
    if (!missingSongTracks.ok) expect(missingSongTracks.error).toContain('ukuleleRefNotes');

    const missingSongBpm = parseAndValidateBackup(
      JSON.stringify({
        app: 'uku-app',
        version: 1,
        customSongs: [
          {
            id: 'bad-song-2',
            meta: { title: 'Bad BPM', bpm: 0, durationSec: 10, timeSignature: { beatsPerBar: 4, beatUnit: 4 } },
            sections: [],
            beatGrid: [],
            chords: [],
            tracks: { ukuleleRefNotes: [] },
          },
        ],
        sessions: [],
        settings: {},
      })
    );
    expect(missingSongBpm.ok).toBe(false);
    if (!missingSongBpm.ok) expect(missingSongBpm.error).toContain('BPM');

    // Missing session structural fields (songTitle / chordScore / sectionScores / weakSpotSectionIds)
    const missingSessionFields = parseAndValidateBackup(
      JSON.stringify({
        app: 'uku-app',
        version: 1,
        customSongs: [],
        sessions: [
          {
            id: 'bad-sess-1',
            songId: 's1',
            songTitle: 'Song 1',
            completedAt: '2026-12-08T00:00:00Z',
            overallScore: 80,
            chordScore: 80,
            rhythmScore: 80,
            continuityScore: 80,
            sectionScores: [],
            // missing weakSpotSectionIds
          },
        ],
        settings: {},
      })
    );
    expect(missingSessionFields.ok).toBe(false);
    if (!missingSessionFields.ok) expect(missingSessionFields.error).toContain('weakSpotSectionIds');

    // Replace mode clears stale device settings when absent/null in backup
    await saveCalibrationResult({
      offsetMs: 85,
      samplesMs: [80, 85, 90],
      confidence: 0.9,
      completedAt: '2026-12-08T00:00:00Z',
    });
    await saveMicConfig({ audioMode: 'headphones', echoCancellation: false });
    await saveDisplayStyle('tab');
    await saveTabPrefs({ zoom: 1.5, theme: 'dark' });
    await saveSongTranspose('stale-song', 4);

    const emptyBackupParsed = parseAndValidateBackup(
      serializeBackup({
        customSongs: [],
        sessions: [],
        settings: {},
      })
    );
    expect(emptyBackupParsed.ok).toBe(true);
    if (!emptyBackupParsed.ok) return;

    await importBackupData(emptyBackupParsed.data, 'replace');
    expect(await getCalibrationResult()).toBeNull();
    expect(await getCalibrationOffsetMs()).toBe(0);
    expect(await getSavedMicConfig()).toBeNull();
    expect(await getSavedDisplayStyle()).toBeNull();
    expect(await getSavedTabPrefs()).toEqual(DEFAULT_TAB_VIEW_PREFS);
    expect(await getSongTranspose('stale-song')).toBe(0);
  });

  it('acquires/releases WakeLock safely and degrades without error when unsupported', async () => {
    const origWakeLock = (navigator as unknown as { wakeLock?: unknown }).wakeLock;

    // 1. Unsupported environment -> returns false with 0 errors
    Object.defineProperty(navigator, 'wakeLock', {
      value: undefined,
      configurable: true,
    });
    const unsupportedMgr = createWakeLockManager();
    expect(await unsupportedMgr.acquire()).toBe(false);
    expect(unsupportedMgr.isActive()).toBe(false);
    await expect(unsupportedMgr.release()).resolves.toBeUndefined();

    // 2. Supported environment -> acquires, releases, and cleans up
    const releaseSpy = vi.fn(async () => {});
    const requestSpy = vi.fn(async () => ({
      released: false,
      release: releaseSpy,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestSpy },
      configurable: true,
    });

    try {
      const mgr = createWakeLockManager();
      expect(await mgr.acquire()).toBe(true);
      expect(requestSpy).toHaveBeenCalledWith('screen');
      expect(mgr.isActive()).toBe(true);

      await mgr.release();
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      expect(mgr.isActive()).toBe(false);
      mgr.dispose();
    } finally {
      Object.defineProperty(navigator, 'wakeLock', {
        value: origWakeLock,
        configurable: true,
      });
    }
  });
});
