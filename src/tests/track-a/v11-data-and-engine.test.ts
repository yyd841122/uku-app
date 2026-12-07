import { describe, expect, it, vi } from 'vitest';
import type { NoteDetectionEvent, TabEvent } from '../../contracts';
import { getChordVoicingById } from '../../data/chords-db';
import { FINGERSTYLE_SONGS } from '../../data/fingerstyle-songs';
import { STARTER_SONGS } from '../../data/starter-songs';
import { getStrumPattern } from '../../data/strum-patterns';
import {
  deriveBeatSyncedLyrics,
  deriveTabEventsFromSong,
  getSongLyrics,
  getSongTabEvents,
  stringIndexToTabRow,
  tabNoteToMidi,
} from '../../data/tab-utils';
import { MultiBusSynthEngine } from '../../engine/audio/synth-engine';
import { MicEngine } from '../../engine/mic/mic-manager';
import { matchPluckedNote } from '../../engine/mic/note-matcher';
import { ScoringEngine } from '../../engine/scoring/scoring-engine';
import { parseChordProToUkuSong } from '../../parsers/chordpro-parser';
import { searchSongs } from '../../parsers/song-search';
import { getSavedDisplayStyle, saveDisplayStyle } from '../../storage/practice-db';

function synthSinePcm(
  freqsHz: readonly number[],
  sampleRate = 44100,
  length = 2048,
  amplitude = 0.35
): Float32Array {
  const pcm = new Float32Array(length);
  const perToneAmp = amplitude / Math.max(1, freqsHz.length);
  for (let i = 0; i < length; i++) {
    let val = 0;
    for (const f of freqsHz) {
      val += Math.sin((2 * Math.PI * f * i) / sampleRate);
    }
    pcm[i] = val * perToneAmp;
  }
  return pcm;
}

function createMockAudioContext() {
  const createdOscillators: { started: boolean; stopped: boolean }[] = [];
  const makeAudioParam = (initial = 0) => ({
    value: initial,
    setValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const makeGainNode = () => ({
    gain: makeAudioParam(1),
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const mockCtx = {
    currentTime: 1.0,
    state: 'running',
    destination: { maxChannelCount: 2 },
    createGain: vi.fn(() => makeGainNode()),
    createOscillator: vi.fn(() => {
      const record = { started: false, stopped: false };
      return {
        type: 'sine',
        frequency: makeAudioParam(440),
        connect: vi.fn(),
        start: vi.fn(() => {
          record.started = true;
        }),
        stop: vi.fn(() => {
          record.stopped = true;
        }),
        _record: (createdOscillators.push(record), record),
      };
    }),
    createBiquadFilter: vi.fn(() => ({
      type: 'lowpass',
      Q: makeAudioParam(1),
      frequency: makeAudioParam(2000),
      connect: vi.fn(),
    })),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };

  return { ctx: mockCtx as unknown as AudioContext, createdOscillators };
}

describe('Track A — V1.1 Tab Utils, Beat-Synced Lyrics & Fingerstyle Data', () => {
  it('maps G-C-E-A stringIndex to top-to-bottom A-E-C-G tab rows and computes MIDI pitches accurately', () => {
    expect(stringIndexToTabRow(3)).toBe(0); // A -> row 0 (top)
    expect(stringIndexToTabRow(2)).toBe(1); // E -> row 1
    expect(stringIndexToTabRow(1)).toBe(2); // C -> row 2
    expect(stringIndexToTabRow(0)).toBe(3); // G -> row 3 (bottom)

    // High-G open strings: G4=67, C4=60, E4=64, A4=69
    expect(tabNoteToMidi(0, 0, 'high-g')).toBe(67);
    expect(tabNoteToMidi(1, 0, 'high-g')).toBe(60);
    expect(tabNoteToMidi(2, 0, 'high-g')).toBe(64);
    expect(tabNoteToMidi(3, 0, 'high-g')).toBe(69);
    // Low-G open G3=55
    expect(tabNoteToMidi(0, 0, 'low-g')).toBe(55);
    // Fretted note: A string fret 3 = C5 (72)
    expect(tabNoteToMidi(3, 3, 'high-g')).toBe(72);
    // Muted string -> 0
    expect(tabNoteToMidi(2, -1, 'high-g')).toBe(0);
  });

  it('populates all 10 strumming starter songs with beat-synced lyrics, tabEvents, and playStyle="strum"', () => {
    const strumSongs = STARTER_SONGS.filter(
      (s) => s.meta.playStyle === 'strum' && !s.id.startsWith('ms-')
    );
    expect(strumSongs.length).toBe(10);

    for (const song of strumSongs) {
      const lyrics = getSongLyrics(song);
      expect(lyrics.length, `Missing lyrics on ${song.id}`).toBeGreaterThan(0);
      for (let i = 1; i < lyrics.length; i++) {
        expect(lyrics[i]!.timeSec).toBeGreaterThanOrEqual(lyrics[i - 1]!.timeSec);
      }

      const tabs = getSongTabEvents(song);
      expect(tabs.length, `Missing tabEvents on ${song.id}`).toBeGreaterThan(0);
      for (let i = 1; i < tabs.length; i++) {
        expect(tabs[i]!.timeSec).toBeGreaterThanOrEqual(tabs[i - 1]!.timeSec);
      }
    }

    // Verify twinkle-star bar 3 explicit beat-aligned lyrics
    const twinkle = STARTER_SONGS.find((s) => s.id === 'twinkle-star')!;
    const bar3Lyrics = (twinkle.lyrics ?? []).filter((l) => l.bar === 3);
    expect(bar3Lyrics.map((l) => l.text)).toEqual(['一闪', '一闪', '亮晶', '晶']);
    expect(bar3Lyrics.map((l) => l.beat)).toEqual([1, 2, 3, 4]);

    // Verify farewell (arpeggio-4-4) derives single-string pluck events with p/i/m/a finger hints
    const farewell = STARTER_SONGS.find((s) => s.id === 'farewell')!;
    const derived = deriveTabEventsFromSong(farewell);
    expect(derived.length).toBeGreaterThan(0);
    expect(derived[0]!.technique).toBe('pluck');
    expect(derived[0]!.notes).toHaveLength(1);
    expect(derived[0]!.notes[0]!.finger).toBeDefined();
  });

  it('includes 4 pitch-verified built-in fingerstyle songs appended to STARTER_SONGS', () => {
    expect(FINGERSTYLE_SONGS).toHaveLength(4);
    expect(STARTER_SONGS.length).toBeGreaterThanOrEqual(14);

    const expectedIds = [
      'fs-pima-drill',
      'fs-twinkle-melody',
      'fs-ode-to-joy',
      'fs-romance-etude',
    ];
    expect(FINGERSTYLE_SONGS.map((s) => s.id)).toEqual(expectedIds);

    for (const song of FINGERSTYLE_SONGS) {
      expect(song.meta.playStyle).toBe('fingerstyle');
      expect(song.sections.length).toBeGreaterThanOrEqual(2);
      expect(song.tabEvents && song.tabEvents.length).toBeGreaterThan(0);
      expect(song.tracks.ukuleleRefNotes.length).toBeGreaterThan(0);
      expect(song.tracks.bassNotes && song.tracks.bassNotes.length).toBeGreaterThan(0);

      for (const chord of song.chords) {
        expect(getChordVoicingById(chord.voicingId)).toBeDefined();
        expect(getStrumPattern(chord.strumPatternId)).toBeDefined();
      }

      for (const tabEv of song.tabEvents ?? []) {
        for (const note of tabEv.notes) {
          expect(note.midi).toBe(tabNoteToMidi(note.stringIndex, note.fret, song.meta.tuning));
        }
      }
    }
  });

  it('parses ChordPro with | beat delimiters and auto-tokenization, and searches by playStyle', async () => {
    const chordPro = [
      '{title: 测试弹唱}',
      '{tempo: 100}',
      '{key: C}',
      '[C]一闪|一闪|亮晶|晶',
      '[G]Twinkle twinkle little star',
    ].join('\n');

    const parsed = parseChordProToUkuSong(chordPro);
    expect(parsed.meta.playStyle).toBe('strum');
    expect(parsed.tabEvents && parsed.tabEvents.length).toBeGreaterThan(0);

    const bar1Lyrics = (parsed.lyrics ?? []).filter((l) => l.bar === 1);
    expect(bar1Lyrics.map((l) => l.text)).toEqual(['一闪', '一闪', '亮晶', '晶']);
    expect(bar1Lyrics.map((l) => l.beat)).toEqual([1, 2, 3, 4]);

    const bar2Lyrics = (parsed.lyrics ?? []).filter((l) => l.bar === 2);
    expect(bar2Lyrics.map((l) => l.text)).toEqual([
      'Twinkle',
      'twinkle',
      'little',
      'star',
    ]);

    // Also test deriveBeatSyncedLyrics directly
    const direct = deriveBeatSyncedLyrics(
      parsed.chords,
      parsed.meta.bpm,
      parsed.meta.timeSignature
    );
    expect(direct.length).toBeGreaterThanOrEqual(2);

    // Search by fingerstyle / strum keywords
    const fsResults = await searchSongs('指弹', STARTER_SONGS, { includeRemote: false });
    expect(fsResults.length).toBeGreaterThanOrEqual(4);
    expect(fsResults.every((r) => r.song?.meta.playStyle === 'fingerstyle')).toBe(true);

    const fsEnResults = await searchSongs('fingerstyle', STARTER_SONGS, {
      includeRemote: false,
    });
    expect(fsEnResults.length).toBeGreaterThanOrEqual(4);
  });
});

describe('Track A — V1.1 Plucked Note Matcher, Fingerstyle Scoring, Audio & Storage', () => {
  it('matches monophonic A4/E4 waveforms and dyads via matchPluckedNote', () => {
    // A4 = 440Hz (MIDI 69)
    const a4Pcm = synthSinePcm([440], 44100, 2048, 0.35);
    const a4Hit = matchPluckedNote(a4Pcm, 44100, [69], { audioMode: 'speaker' });
    expect(a4Hit.isMatch).toBe(true);
    expect(a4Hit.detectedMidi).toBe(69);
    expect(a4Hit.detectedNoteName).toBe('A4');
    expect(Math.abs(a4Hit.centsOffset)).toBeLessThan(20);

    // E4 = 329.63Hz (MIDI 64) tested against wrong target A4 (69)
    const e4Pcm = synthSinePcm([329.627557], 44100, 2048, 0.35);
    const e4Wrong = matchPluckedNote(e4Pcm, 44100, [69], { audioMode: 'speaker' });
    expect(e4Wrong.isMatch).toBe(false);
    expect(e4Wrong.detectedMidi).toBe(64);
    expect(e4Wrong.detectedNoteName).toBe('E4');

    // E4 against expected E4 (64) -> match
    const e4Hit = matchPluckedNote(e4Pcm, 44100, [64], { audioMode: 'speaker' });
    expect(e4Hit.isMatch).toBe(true);

    // Dyad C4 (261.63Hz, MIDI 60) + E4 (329.63Hz, MIDI 64)
    const dyadPcm = synthSinePcm([261.625565, 329.627557], 44100, 2048, 0.4);
    const dyadHit = matchPluckedNote(dyadPcm, 44100, [60, 64], {
      audioMode: 'speaker',
    });
    expect(dyadHit.isMatch).toBe(true);
  });

  it('scores fingerstyle tabEvents and computes weak spots with 0.75x A-B loop ReinforceConfig', () => {
    const fsSong = FINGERSTYLE_SONGS[1]!; // fs-twinkle-melody
    const engine = new ScoringEngine(fsSong);
    const tabEvents = fsSong.tabEvents!;

    const firstSectionId = fsSong.sections[0]!.id;
    const secondSectionId = fsSong.sections[1]!.id;

    // Play section 1 accurately, miss/wrong-note section 2
    for (const ev of tabEvents) {
      if (ev.sectionId === firstSectionId) {
        const hit: NoteDetectionEvent = {
          songTimeSec: ev.timeSec + 0.03,
          detectedMidi: ev.notes[0]!.midi,
          detectedNoteName: 'C4',
          expectedMidis: ev.notes.map((n) => n.midi),
          frequencyHz: 261.63,
          clarity: 0.95,
          isMatch: true,
          timingOffsetMs: 30,
          centsOffset: 2,
        };
        const j = engine.recordNoteDetection(hit, ev);
        expect(j.grade).toBe('perfect');
        expect(j.tabEventId).toBe(ev.id);
      } else if (ev.sectionId === secondSectionId) {
        const wrong: NoteDetectionEvent = {
          songTimeSec: ev.timeSec + 0.05,
          detectedMidi: 61,
          detectedNoteName: 'C#4',
          expectedMidis: ev.notes.map((n) => n.midi),
          frequencyHz: 277.18,
          clarity: 0.9,
          isMatch: false,
          timingOffsetMs: 50,
          centsOffset: 100,
        };
        const j = engine.recordNoteDetection(wrong, ev);
        expect(j.grade).toBe('wrong_note');
      }
    }

    const report = engine.computeReport(fsSong);
    expect(report.sectionScores.length).toBe(2);
    expect(report.weakSpots.length).toBe(1);
    expect(report.weakSpots[0]!.sectionId).toBe(secondSectionId);
    expect(report.weakSpots[0]!.reinforceConfig.recommendedSpeed).toBe(0.75);
    expect(report.weakSpots[0]!.reinforceConfig.loopRange.enabled).toBe(true);
  });

  it('plays single-note and tab-event previews on MultiBusSynthEngine and persists displayStyle', async () => {
    const { ctx, createdOscillators } = createMockAudioContext();
    const synth = new MultiBusSynthEngine(ctx, { disableRemoteSoundfonts: true });

    synth.playNotePreview(69, 3);
    expect(createdOscillators.length).toBe(2); // fundamental + harmonic

    const sampleTab: TabEvent = {
      id: 'tab-preview-1',
      sectionId: 'sec-1',
      bar: 1,
      beat: 1,
      timeSec: 0,
      durationBeats: 1,
      durationSec: 0.6,
      notes: [
        { stringIndex: 1, fret: 0, midi: 60, finger: 'p' },
        { stringIndex: 2, fret: 0, midi: 64, finger: 'm' },
      ],
      technique: 'pluck',
      scorable: true,
    };
    const before = createdOscillators.length;
    synth.playTabEventPreview(sampleTab);
    expect(createdOscillators.length).toBe(before + 4);
    expect(createdOscillators.every((o) => o.started && o.stopped)).toBe(true);

    // Storage persistence for displayStyle
    await saveDisplayStyle('tab');
    expect(await getSavedDisplayStyle()).toBe('tab');
    await saveDisplayStyle('chord-cards');
    expect(await getSavedDisplayStyle()).toBe('chord-cards');
  });

  it('recomputes isMatch and timingOffsetMs in recordNoteDetection when event.expectedMidis mismatches tabEvent', () => {
    const fsSong = FINGERSTYLE_SONGS[1]!;
    const engine = new ScoringEngine(fsSong);

    const targetTab: TabEvent = {
      id: 'tab-mismatch-1',
      sectionId: fsSong.sections[0]!.id,
      bar: 1,
      beat: 2,
      timeSec: 1.0,
      durationBeats: 1,
      durationSec: 0.68,
      notes: [{ stringIndex: 3, fret: 0, midi: 69, finger: 'a' }], // expects A4 (69)
      technique: 'pluck',
      chordSymbol: 'C',
      scorable: true,
    };

    // Case 1: Event claimed isMatch=true for a different expected MIDI (60/C4) with stale timingOffsetMs=0
    const staleWrongEvent: NoteDetectionEvent = {
      songTimeSec: 1.05,
      detectedMidi: 60,
      detectedNoteName: 'C4',
      expectedMidis: [60],
      frequencyHz: 261.63,
      clarity: 0.95,
      isMatch: true,
      timingOffsetMs: 0,
      centsOffset: 0,
    };
    const jWrong = engine.recordNoteDetection(staleWrongEvent, targetTab);
    expect(jWrong.grade).toBe('wrong_note');
    expect(jWrong.timingOffsetMs).toBe(50);

    // Case 2: Event claimed isMatch=false for wrong expected MIDI (60), but detected A4 (69) on time for targetTab
    const staleHitEvent: NoteDetectionEvent = {
      songTimeSec: 1.04,
      detectedMidi: 69,
      detectedNoteName: 'A4',
      expectedMidis: [60],
      frequencyHz: 440,
      clarity: 0.96,
      isMatch: false,
      timingOffsetMs: 999,
      centsOffset: 0,
    };
    const jHit = engine.recordNoteDetection(staleHitEvent, targetTab);
    expect(jHit.grade).toBe('perfect');
    expect(jHit.timingOffsetMs).toBe(40);
  });

  it('gates continuous sustain on repeated identical pitches in MicEngine until decay or fresh onset', () => {
    let fakeNowMs = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNowMs);

    try {
      const mic = new MicEngine({ getSongTimeSec: () => fakeNowMs / 1000 });
      const detectedEvents: NoteDetectionEvent[] = [];
      mic.onNoteDetected((ev) => detectedEvents.push(ev));

      const note1: TabEvent = {
        id: 'repeat-1',
        sectionId: 'sec-1',
        bar: 1,
        beat: 1,
        timeSec: 1.0,
        durationBeats: 1,
        durationSec: 0.6,
        notes: [{ stringIndex: 1, fret: 0, midi: 60, finger: 'p' }],
        technique: 'pluck',
        scorable: true,
      };
      const note2: TabEvent = {
        ...note1,
        id: 'repeat-2',
        beat: 2,
        timeSec: 1.6,
      };

      const c4Pcm = synthSinePcm([261.625565], 44100, 2048, 0.35);
      const silencePcm = new Float32Array(2048);

      // Step 1: Match note1 via continuous pitch poll
      mic.setExpectedTabEvent(note1);
      fakeNowMs = 1200;
      mic.handlePcmFrame(c4Pcm, 44100);
      // Allow 1-hop pending onset (if triggered on first frame) or continuous poll
      fakeNowMs = 1350;
      mic.handlePcmFrame(c4Pcm, 44100);
      expect(detectedEvents.length).toBeGreaterThanOrEqual(1);
      expect(detectedEvents[detectedEvents.length - 1]!.isMatch).toBe(true);

      const countAfterNote1 = detectedEvents.length;

      // Step 2: Advance to repeated identical note2 while C4 is still continuously sustaining
      mic.setExpectedTabEvent(note2);
      fakeNowMs = 1550;
      mic.handlePcmFrame(c4Pcm, 44100);
      fakeNowMs = 1750;
      mic.handlePcmFrame(c4Pcm, 44100);
      // Sustain gate MUST suppress auto-matching note2 on continuous sustain
      expect(detectedEvents.length).toBe(countAfterNote1);

      // Step 3: String decays / mutes below minRms -> releases sustain gate
      fakeNowMs = 1900;
      mic.handlePcmFrame(silencePcm, 44100);

      // Step 4: Fresh pluck of C4 now matches note2 immediately
      fakeNowMs = 2100;
      mic.handlePcmFrame(c4Pcm, 44100);
      fakeNowMs = 2130;
      mic.handlePcmFrame(c4Pcm, 44100);
      expect(detectedEvents.length).toBeGreaterThan(countAfterNote1);
      expect(detectedEvents[detectedEvents.length - 1]!.isMatch).toBe(true);
    } finally {
      perfSpy.mockRestore();
    }
  });
});
