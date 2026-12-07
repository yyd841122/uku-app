/**
 * Curated Built-in Fingerstyle Songs & Exercises (V1.1).
 * Every TabNote uses `tabNoteToMidi(...)` for 100% fret <-> MIDI accuracy.
 */

import type {
  BeatPoint,
  ChordEvent,
  DifficultyLevel,
  LyricBeatEvent,
  RefNoteEvent,
  RightHandFinger,
  SongSection,
  TabEvent,
  TabNote,
  TabTechnique,
  TimeSignature,
  UkuSong,
} from '../contracts';
import { getChordVoicing } from './chords-db';
import { deriveBeatSyncedLyrics, tabNoteToMidi } from './tab-utils';

interface NoteSpec {
  readonly s: 0 | 1 | 2 | 3;
  readonly f: number;
  readonly finger?: RightHandFinger;
}

interface BarTabEventSpec {
  /** 1-based beat within bar (e.g. 1, 1.5, 2, 2.5, 3, 3.5, 4). */
  readonly beat: number;
  readonly dur: number;
  readonly notes: readonly NoteSpec[];
  readonly technique?: TabTechnique;
  readonly chordSymbol?: string;
}

interface FingerstyleBarSpec {
  readonly chordSymbol: string;
  readonly lyric?: string;
  readonly events: readonly BarTabEventSpec[];
}

interface FingerstyleSectionSpec {
  readonly id: string;
  readonly name: string;
  readonly bars: readonly FingerstyleBarSpec[];
}

interface FingerstyleSongBlueprint {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly key: string;
  readonly bpm: number;
  readonly timeSignature: TimeSignature;
  readonly difficulty: DifficultyLevel;
  readonly strumPatternId: string;
  readonly tags: readonly string[];
  readonly sections: readonly FingerstyleSectionSpec[];
}

function buildFingerstyleSong(bp: FingerstyleSongBlueprint): UkuSong {
  const beatsPerBar = bp.timeSignature.beatsPerBar;
  const secPerBeat = 60 / bp.bpm;
  const secPerBar = beatsPerBar * secPerBeat;

  const sections: SongSection[] = [];
  const beatGrid: BeatPoint[] = [];
  const chords: ChordEvent[] = [];
  const tabEvents: TabEvent[] = [];
  const ukuleleRefNotes: RefNoteEvent[] = [];
  const bassNotes: RefNoteEvent[] = [];

  let currentBar = 1;
  let chordIdx = 0;
  let tabIdx = 0;

  for (const sec of bp.sections) {
    const startBar = currentBar;
    const endBar = currentBar + sec.bars.length - 1;
    const startTimeSec = (startBar - 1) * secPerBar;
    const endTimeSec = endBar * secPerBar;

    sections.push({
      id: sec.id,
      name: sec.name,
      startBar,
      endBar,
      startTimeSec,
      endTimeSec,
    });

    for (const bar of sec.bars) {
      const barStartSec = (currentBar - 1) * secPerBar;
      for (let beat = 1; beat <= beatsPerBar; beat++) {
        beatGrid.push({
          bar: currentBar,
          beat,
          timeSec: barStartSec + (beat - 1) * secPerBeat,
          isDownbeat: beat === 1,
        });
      }

      chordIdx += 1;
      const voicing = getChordVoicing(bar.chordSymbol);
      chords.push({
        id: `${bp.id}-ch-${chordIdx}`,
        sectionId: sec.id,
        bar: currentBar,
        beat: 1,
        timeSec: barStartSec,
        durationBeats: beatsPerBar,
        durationSec: secPerBar,
        symbol: bar.chordSymbol,
        voicingId: voicing?.id ?? 'C-open',
        strumPatternId: bp.strumPatternId,
        lyric: bar.lyric,
      });

      // Subtle bass foundation on downbeat
      const rootPc = voicing?.pitchClasses[0] ?? 0;
      bassNotes.push({
        timeSec: barStartSec,
        durationSec: Math.max(0.25, secPerBar * 0.85),
        midi: 48 + rootPc,
        velocity: 0.45,
      });

      for (const evSpec of bar.events) {
        tabIdx += 1;
        const timeSec = barStartSec + (evSpec.beat - 1) * secPerBeat;
        const durationSec = evSpec.dur * secPerBeat;
        const notes: TabNote[] = evSpec.notes.map((n) => ({
          stringIndex: n.s,
          fret: n.f,
          midi: tabNoteToMidi(n.s, n.f, 'high-g'),
          finger: n.finger,
        }));

        tabEvents.push({
          id: `${bp.id}-tab-${tabIdx}`,
          sectionId: sec.id,
          bar: currentBar,
          beat: evSpec.beat,
          timeSec,
          durationBeats: evSpec.dur,
          durationSec,
          notes,
          technique: evSpec.technique ?? 'pluck',
          chordSymbol: evSpec.chordSymbol ?? bar.chordSymbol,
          scorable: true,
        });

        for (const note of notes) {
          if (note.fret >= 0 && note.midi > 0) {
            ukuleleRefNotes.push({
              timeSec,
              durationSec: Math.max(0.18, durationSec * 0.92),
              midi: note.midi,
              velocity: 0.82,
              stringIndex: note.stringIndex,
              fret: note.fret,
            });
          }
        }
      }

      currentBar += 1;
    }
  }

  ukuleleRefNotes.sort((a, b) => a.timeSec - b.timeSec);
  bassNotes.sort((a, b) => a.timeSec - b.timeSec);

  const totalBars = currentBar - 1;
  const durationSec = totalBars * secPerBar;
  const lyrics: LyricBeatEvent[] = deriveBeatSyncedLyrics(
    chords,
    bp.bpm,
    bp.timeSignature
  );

  return {
    id: bp.id,
    meta: {
      title: bp.title,
      artist: bp.artist,
      key: bp.key,
      capo: 0,
      tuning: 'high-g',
      bpm: bp.bpm,
      timeSignature: bp.timeSignature,
      durationSec,
      difficulty: bp.difficulty,
      playStyle: 'fingerstyle',
      tags: bp.tags,
      source: 'builtin',
    },
    sections,
    beatGrid,
    chords,
    lyrics,
    tabEvents,
    tracks: {
      ukuleleRefNotes,
      bassNotes,
    },
  };
}

function pimaBar(
  chordSymbol: string,
  frets: readonly [number, number, number, number],
  lyric?: string
): FingerstyleBarSpec {
  // Classic 8-step P-I-M-A arpeggio: G(p) C(i) E(m) A(a) E(m) C(i) E(m) A(a)
  const pattern: readonly { beat: number; s: 0 | 1 | 2 | 3; finger: RightHandFinger }[] = [
    { beat: 1, s: 0, finger: 'p' },
    { beat: 1.5, s: 1, finger: 'i' },
    { beat: 2, s: 2, finger: 'm' },
    { beat: 2.5, s: 3, finger: 'a' },
    { beat: 3, s: 2, finger: 'm' },
    { beat: 3.5, s: 1, finger: 'i' },
    { beat: 4, s: 2, finger: 'm' },
    { beat: 4.5, s: 3, finger: 'a' },
  ];
  return {
    chordSymbol,
    lyric,
    events: pattern.map((step) => ({
      beat: step.beat,
      dur: 0.5,
      notes: [{ s: step.s, f: frets[step.s]!, finger: step.finger }],
      technique: 'pluck',
      chordSymbol,
    })),
  };
}

function romanceBar(
  chordSymbol: string,
  melodyFrets: readonly [number, number, number],
  eFret: number,
  cFret: number
): FingerstyleBarSpec {
  // 3/4 classic a-m-i arpeggio feel: 6 eighth-note slots (1, 1.5, 2, 2.5, 3, 3.5)
  return {
    chordSymbol,
    events: [
      { beat: 1, dur: 0.5, notes: [{ s: 3, f: melodyFrets[0], finger: 'a' }], technique: 'pluck', chordSymbol },
      { beat: 1.5, dur: 0.5, notes: [{ s: 2, f: eFret, finger: 'm' }], technique: 'pluck', chordSymbol },
      { beat: 2, dur: 0.5, notes: [{ s: 3, f: melodyFrets[1], finger: 'a' }], technique: 'pluck', chordSymbol },
      { beat: 2.5, dur: 0.5, notes: [{ s: 1, f: cFret, finger: 'i' }], technique: 'pluck', chordSymbol },
      { beat: 3, dur: 0.5, notes: [{ s: 3, f: melodyFrets[2], finger: 'a' }], technique: 'pluck', chordSymbol },
      { beat: 3.5, dur: 0.5, notes: [{ s: 2, f: eFret, finger: 'm' }], technique: 'pluck', chordSymbol },
    ],
  };
}

const FINGERSTYLE_BLUEPRINTS: readonly FingerstyleSongBlueprint[] = [
  // 1. 右手 P-I-M-A 分解入门 (Beginner, C调, 4/4, 76 BPM)
  {
    id: 'fs-pima-drill',
    title: '右手 P-I-M-A 分解入门',
    artist: 'UkuPlay 指弹训练',
    key: 'C',
    bpm: 76,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'arpeggio-4-4',
    tags: ['指弹', '入门', 'PIMA', 'C调', '4/4'],
    sections: [
      {
        id: 'drill-a',
        name: 'A段 · C–Am 基础分解',
        bars: [
          pimaBar('C', [0, 0, 0, 3], 'P-I|M-A|M-I|M-A'),
          pimaBar('C', [0, 0, 0, 3], '稳住|右手|四指|交替'),
          pimaBar('Am', [2, 0, 0, 0], '换到|Am|中指|按稳'),
          pimaBar('Am', [2, 0, 0, 0], '颗粒|均匀|清晰|发声'),
        ],
      },
      {
        id: 'drill-b',
        name: 'B段 · F–G 经典进行',
        bars: [
          pimaBar('F', [2, 0, 1, 0], '换到|F弦|食指|加按'),
          pimaBar('G', [0, 2, 3, 2], '换到|G弦|三角|按法'),
          pimaBar('C', [0, 0, 0, 3], '回到|C弦|放松|呼吸'),
          {
            chordSymbol: 'C',
            lyric: '收尾|轻扫',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 0, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 0, finger: 'i' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'i' }, { s: 3, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
        ],
      },
    ],
  },

  // 2. 小星星指弹独奏版 (Beginner, C调, 4/4, 88 BPM)
  {
    id: 'fs-twinkle-melody',
    title: '小星星指弹独奏版',
    artist: '传统儿歌 · 指弹改编',
    key: 'C',
    bpm: 88,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'arpeggio-4-4',
    tags: ['指弹', '入门', '儿歌', 'C调', '4/4'],
    sections: [
      {
        id: 'melody-a',
        name: 'A段 · 主旋律',
        bars: [
          // C4 C4 G4 G4
          {
            chordSymbol: 'C',
            lyric: '一闪|一闪|亮晶|晶',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
          // A4 A4 G4 - (with C bass on beat 1)
          {
            chordSymbol: 'F',
            lyric: '满天|都是|小星|星',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 0, f: 2, finger: 'p' }, { s: 3, f: 0, finger: 'a' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 3, f: 0, finger: 'a' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
          // F4 F4 E4 E4
          {
            chordSymbol: 'F',
            lyric: '挂在|天空|放光|明',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 2, f: 1, finger: 'i' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 1, finger: 'i' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
            ],
          },
          // D4 D4 C4 -
          {
            chordSymbol: 'G7',
            lyric: '好像|许多|小眼|睛',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 2, finger: 'p' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 2, finger: 'p' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'i' }], technique: 'pluck' },
            ],
          },
        ],
      },
      {
        id: 'melody-b',
        name: 'B段 · 中段与再现',
        bars: [
          // G4 G4 F4 F4
          {
            chordSymbol: 'C',
            lyric: '高高|挂在|蓝天|上',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 1, finger: 'i' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 1, finger: 'i' }], technique: 'pluck' },
            ],
          },
          // E4 E4 D4 -
          {
            chordSymbol: 'G7',
            lyric: '眨着|眼睛|闪亮|亮',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 1, f: 2, finger: 'p' }], technique: 'pluck' },
            ],
          },
          // C4 C4 G4 G4
          {
            chordSymbol: 'C',
            lyric: '一闪|一闪|亮晶|晶',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
          // D4 D4 C4 -
          {
            chordSymbol: 'C',
            lyric: '晚安|小小|星星|',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 2, finger: 'p' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 2, finger: 'p' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'i' }, { s: 3, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
        ],
      },
    ],
  },

  // 3. 欢乐颂指弹版 (Beginner, C调, 4/4, 92 BPM)
  {
    id: 'fs-ode-to-joy',
    title: '欢乐颂指弹版',
    artist: 'Beethoven · 指弹改编',
    key: 'C',
    bpm: 92,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'basic-quarter-4-4',
    tags: ['指弹', '古典', '入门', 'C调', '4/4'],
    sections: [
      {
        id: 'ode-a',
        name: 'A段 · 主题句',
        bars: [
          // E4(s2 f0) E4 F4(s2 f1) G4(s2 f3) with C4+E4 double-stop on beat 1
          {
            chordSymbol: 'C',
            lyric: '青天|高高|白云|飘',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 1, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
          // G4 F4 E4 D4(s1 f2)
          {
            chordSymbol: 'G',
            lyric: '太阳|公公|在微|笑',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 0, f: 0, finger: 'p' }, { s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 1, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
            ],
          },
          // C4 C4 D4 E4
          {
            chordSymbol: 'C',
            lyric: '枝头|小鸟|轻轻|唱',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
            ],
          },
          // E4 D4 D4 -
          {
            chordSymbol: 'G',
            lyric: '欢声|笑语|满大|地',
            events: [
              { beat: 1, dur: 1.5, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 2.5, dur: 0.5, notes: [{ s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 0, f: 0, finger: 'p' }, { s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
            ],
          },
        ],
      },
      {
        id: 'ode-b',
        name: 'B段 · 终结句',
        bars: [
          {
            chordSymbol: 'C',
            lyric: '欢乐|女神|圣洁|美',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 1, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
          {
            chordSymbol: 'G',
            lyric: '灿烂|光芒|照大|地',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 0, f: 0, finger: 'p' }, { s: 2, f: 3, finger: 'm' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 1, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
            ],
          },
          {
            chordSymbol: 'F',
            lyric: '心中|充满|爱与|光',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 0, f: 2, finger: 'p' }, { s: 1, f: 0, finger: 'i' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 1, f: 0, finger: 'i' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
              { beat: 4, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
            ],
          },
          {
            chordSymbol: 'C',
            lyric: '温暖|欢喜|永相|随',
            events: [
              { beat: 1, dur: 1.5, notes: [{ s: 1, f: 2, finger: 'i' }], technique: 'pluck' },
              { beat: 2.5, dur: 0.5, notes: [{ s: 1, f: 0, finger: 'p' }], technique: 'pluck' },
              { beat: 3, dur: 2, notes: [{ s: 1, f: 0, finger: 'p' }, { s: 2, f: 0, finger: 'i' }, { s: 3, f: 3, finger: 'm' }], technique: 'pluck' },
            ],
          },
        ],
      },
    ],
  },

  // 4. 爱的罗曼史指弹练习曲 (Intermediate, Am调, 3/4, 80 BPM)
  {
    id: 'fs-romance-etude',
    title: '爱的罗曼史指弹练习曲',
    artist: 'Spanish Folk · 指弹改编',
    key: 'Am',
    bpm: 80,
    timeSignature: { beatsPerBar: 3, beatUnit: 4 },
    difficulty: 'intermediate',
    strumPatternId: 'waltz-3-4',
    tags: ['指弹', '进阶', '古典', 'Am调', '3/4'],
    sections: [
      {
        id: 'romance-a',
        name: 'A段 · 经典下行分解',
        bars: [
          // Am: A-string melody E5(7) E5(7) E5(7), E-str 0, C-str 0
          romanceBar('Am', [7, 7, 7], 0, 0),
          // Am: E5(7) D5(5) C5(3)
          romanceBar('Am', [7, 5, 3], 0, 0),
          // Dm: C5(3) B4(2) A4(0), E-str 1, C-str 2
          romanceBar('Dm', [3, 2, 0], 1, 2),
          // Am: A4(0) C5(3) E5(7)
          romanceBar('Am', [0, 3, 7], 0, 0),
        ],
      },
      {
        id: 'romance-b',
        name: 'B段 · 高音起伏与收尾',
        bars: [
          // F: A5-feel adapted comfortably to F5(8) E5(7) D5(5) or C5(3) D5(5) E5(7)
          romanceBar('F', [5, 5, 5], 1, 0),
          // Dm: D5(5) C5(3) B4(2)
          romanceBar('Dm', [5, 3, 2], 1, 2),
          // E7: B4(2) D5(5) B4(2), E-str 0, C-str 2
          romanceBar('E7', [2, 5, 2], 0, 2),
          // Am resolution
          {
            chordSymbol: 'Am',
            events: [
              { beat: 1, dur: 1, notes: [{ s: 0, f: 2, finger: 'p' }, { s: 3, f: 0, finger: 'a' }], technique: 'pluck' },
              { beat: 2, dur: 1, notes: [{ s: 2, f: 0, finger: 'm' }], technique: 'pluck' },
              { beat: 3, dur: 1, notes: [{ s: 1, f: 0, finger: 'i' }, { s: 3, f: 0, finger: 'a' }], technique: 'pluck' },
            ],
          },
        ],
      },
    ],
  },
];

export const FINGERSTYLE_SONGS: UkuSong[] = FINGERSTYLE_BLUEPRINTS.map(buildFingerstyleSong);
