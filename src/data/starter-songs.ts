import type {
  BeatPoint,
  ChordEvent,
  DifficultyLevel,
  RefNoteEvent,
  SongSection,
  TimeSignature,
  UkuSong,
} from '../contracts';
import {
  getChordVoicing,
  optimizeChordVoicings,
  voicingToMidiNotes,
} from './chords-db';
import { getStrumPattern } from './strum-patterns';
import { deriveBeatSyncedLyrics, deriveTabEventsFromSong } from './tab-utils';
import { FINGERSTYLE_SONGS } from './fingerstyle-songs';
import { MUSICSCORE_SONGS } from './musicscore-songs';

interface SectionBlueprint {
  readonly id: string;
  readonly name: string;
  readonly bars: readonly {
    readonly chords: readonly {
      readonly symbol: string;
      readonly durationBeats: number;
      readonly lyric?: string;
    }[];
  }[];
}

interface SongBlueprint {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly key: string;
  readonly capo?: number;
  readonly bpm: number;
  readonly timeSignature: TimeSignature;
  readonly difficulty: DifficultyLevel;
  readonly strumPatternId: string;
  readonly tags: readonly string[];
  readonly sections: readonly SectionBlueprint[];
}

export function generateRefNotesForChords(
  chords: readonly ChordEvent[],
  bpm: number
): { ukuleleRefNotes: RefNoteEvent[]; bassNotes: RefNoteEvent[] } {
  const secPerBeat = 60 / bpm;
  const ukuleleRefNotes: RefNoteEvent[] = [];
  const bassNotes: RefNoteEvent[] = [];

  for (const event of chords) {
    const voicing = getChordVoicing(event.symbol);
    if (!voicing) continue;
    const midiNotes = voicingToMidiNotes(voicing, 'high-g');
    if (midiNotes.length === 0) continue;

    // Bass root note (one octave below lowest chord tone, clamped to comfortable range 40..55)
    const rootPc = voicing.pitchClasses[0] ?? 0;
    const bassMidi = 48 + rootPc;
    bassNotes.push({
      timeSec: event.timeSec,
      durationSec: Math.max(0.2, event.durationSec * 0.9),
      midi: bassMidi,
      velocity: 0.62,
    });

    const pattern = getStrumPattern(event.strumPatternId);
    const activeSteps =
      pattern?.steps.filter(
        (s) => s.direction !== '-' && s.beatOffset < event.durationBeats
      ) ?? [{ subdivisionIndex: 0, beatOffset: 0, direction: 'D' as const, accent: true }];

    for (const step of activeSteps) {
      const stepTime = event.timeSec + step.beatOffset * secPerBeat;
      const isUp = step.direction === 'U';
      const isChuck = step.direction === 'X';
      const ordered = isUp ? [...midiNotes].reverse() : midiNotes;
      const baseVelocity = isChuck ? 0.35 : step.accent ? 0.78 : 0.6;
      const noteDur = isChuck ? 0.08 : Math.min(0.45, secPerBeat * 0.75);

      ordered.forEach((midi, idx) => {
        ukuleleRefNotes.push({
          timeSec: stepTime + idx * 0.012,
          durationSec: noteDur,
          midi,
          velocity: baseVelocity,
          stringIndex: (isUp ? 3 - idx : idx) as 0 | 1 | 2 | 3,
        });
      });
    }
  }

  ukuleleRefNotes.sort((a, b) => a.timeSec - b.timeSec);
  bassNotes.sort((a, b) => a.timeSec - b.timeSec);
  return { ukuleleRefNotes, bassNotes };
}

function buildSongFromBlueprint(bp: SongBlueprint): UkuSong {
  const beatsPerBar = bp.timeSignature.beatsPerBar;
  const secPerBeat = 60 / bp.bpm;
  const secPerBar = beatsPerBar * secPerBeat;

  // Flatten symbols for DP voicing optimization
  const allSymbols: string[] = [];
  for (const sec of bp.sections) {
    for (const bar of sec.bars) {
      for (const c of bar.chords) {
        allSymbols.push(c.symbol);
      }
    }
  }
  const optimizedVoicings = optimizeChordVoicings(allSymbols);

  const sections: SongSection[] = [];
  const beatGrid: BeatPoint[] = [];
  const chords: ChordEvent[] = [];

  let currentBar = 1;
  let chordIdx = 0;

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

      let beatCursor = 1;
      for (const c of bar.chords) {
        const voicing = optimizedVoicings[chordIdx] ?? getChordVoicing(c.symbol);
        const timeSec = barStartSec + (beatCursor - 1) * secPerBeat;
        const durationSec = c.durationBeats * secPerBeat;

        chords.push({
          id: `${bp.id}-ev-${chordIdx + 1}`,
          sectionId: sec.id,
          bar: currentBar,
          beat: beatCursor,
          timeSec,
          durationBeats: c.durationBeats,
          durationSec,
          symbol: c.symbol,
          voicingId: voicing?.id ?? 'C-open',
          strumPatternId: bp.strumPatternId,
          lyric: c.lyric,
        });

        beatCursor += c.durationBeats;
        chordIdx += 1;
      }

      currentBar += 1;
    }
  }

  const totalBars = currentBar - 1;
  const durationSec = totalBars * secPerBar;
  const { ukuleleRefNotes, bassNotes } = generateRefNotesForChords(chords, bp.bpm);
  const lyrics = deriveBeatSyncedLyrics(chords, bp.bpm, bp.timeSignature);
  const cleanChords: ChordEvent[] = chords.map((ev) => ({
    ...ev,
    lyric: ev.lyric ? ev.lyric.replace(/\|/g, '') : undefined,
  }));

  const baseSong: UkuSong = {
    id: bp.id,
    meta: {
      title: bp.title,
      artist: bp.artist,
      key: bp.key,
      capo: bp.capo ?? 0,
      tuning: 'high-g',
      bpm: bp.bpm,
      timeSignature: bp.timeSignature,
      durationSec,
      difficulty: bp.difficulty,
      playStyle: 'strum',
      tags: bp.tags,
      source: 'builtin',
    },
    sections,
    beatGrid,
    chords: cleanChords,
    lyrics,
    tracks: {
      ukuleleRefNotes,
      bassNotes,
    },
  };

  return {
    ...baseSong,
    tabEvents: deriveTabEventsFromSong(baseSong),
  };
}

const BLUEPRINTS: readonly SongBlueprint[] = [
  // 1. 小星星 (4/4, C)
  {
    id: 'twinkle-star',
    title: '小星星 (Twinkle Twinkle Little Star)',
    artist: '传统儿歌',
    key: 'C',
    bpm: 100,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'basic-quarter-4-4',
    tags: ['入门', '儿歌', 'C调', '4/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '前奏...' }] },
          { chords: [{ symbol: 'G7', durationBeats: 4, lyric: '准备开始' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '一闪|一闪|亮晶|晶' }] },
          {
            chords: [
              { symbol: 'F', durationBeats: 2, lyric: '满|天' },
              { symbol: 'C', durationBeats: 2, lyric: '都是|小星星' },
            ],
          },
          {
            chords: [
              { symbol: 'F', durationBeats: 2, lyric: '挂|在' },
              { symbol: 'C', durationBeats: 2, lyric: '天空|放光明' },
            ],
          },
          {
            chords: [
              { symbol: 'G7', durationBeats: 2, lyric: '好|像' },
              { symbol: 'C', durationBeats: 2, lyric: '许多|小眼睛' },
            ],
          },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          {
            chords: [
              { symbol: 'C', durationBeats: 2, lyric: '一|闪' },
              { symbol: 'F', durationBeats: 2, lyric: '一闪|亮晶晶' },
            ],
          },
          {
            chords: [
              { symbol: 'C', durationBeats: 2, lyric: '满|天' },
              { symbol: 'G7', durationBeats: 2, lyric: '都是|小星星' },
            ],
          },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '闪耀|在|夜|空' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '晚安|小小|星|星' }] },
        ],
      },
    ],
  },

  // 2. 欢乐颂 (4/4, C)
  {
    id: 'ode-to-joy',
    title: '欢乐颂 (Ode to Joy)',
    artist: 'Beethoven',
    key: 'C',
    bpm: 108,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'basic-quarter-4-4',
    tags: ['古典', '入门', 'C调', '4/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '前奏' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '预备' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '青天高高白云飘飘' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '太阳公公在微笑' }] },
          {
            chords: [
              { symbol: 'C', durationBeats: 2, lyric: '枝头' },
              { symbol: 'F', durationBeats: 2, lyric: '小鸟' },
            ],
          },
          {
            chords: [
              { symbol: 'G', durationBeats: 2, lyric: '轻轻' },
              { symbol: 'C', durationBeats: 2, lyric: '歌唱' },
            ],
          },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '欢乐女神圣洁美丽' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '灿烂光芒照大地' }] },
          {
            chords: [
              { symbol: 'F', durationBeats: 2, lyric: '心中' },
              { symbol: 'G7', durationBeats: 2, lyric: '充满' },
            ],
          },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '温暖与欢喜' }] },
        ],
      },
    ],
  },

  // 3. 送别 (4/4, C)
  {
    id: 'farewell',
    title: '送别 (Farewell)',
    artist: '李叔同 / J.P. Ordway',
    key: 'C',
    bpm: 82,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'arpeggio-4-4',
    tags: ['民谣', '抒情', 'C调', '4/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '前奏' }] },
          { chords: [{ symbol: 'Am', durationBeats: 4, lyric: '静静起拍' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '长亭外 古道边' }] },
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '芳草碧连天' }] },
          {
            chords: [
              { symbol: 'C', durationBeats: 2, lyric: '晚风' },
              { symbol: 'Am', durationBeats: 2, lyric: '拂柳' },
            ],
          },
          { chords: [{ symbol: 'G7', durationBeats: 4, lyric: '笛声残 夕阳山外山' }] },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '天之涯 地之角' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '知交半零落' }] },
          {
            chords: [
              { symbol: 'Dm', durationBeats: 2, lyric: '一壶' },
              { symbol: 'G7', durationBeats: 2, lyric: '浊酒尽余欢' },
            ],
          },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '今宵别梦寒' }] },
        ],
      },
    ],
  },

  // 4. 茉莉花 (4/4, F)
  {
    id: 'jasmine-flower',
    title: '茉莉花 (Jasmine Flower)',
    artist: '江苏民歌',
    key: 'F',
    bpm: 92,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'intermediate',
    strumPatternId: 'island-4-4',
    tags: ['民歌', '中国风', 'F调', '4/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '前奏' }] },
          { chords: [{ symbol: 'C7', durationBeats: 4, lyric: '轻扫入拍' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '好一朵美丽的茉莉花' }] },
          { chords: [{ symbol: 'Bb', durationBeats: 4, lyric: '好一朵美丽的茉莉花' }] },
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '芬芳美丽满枝桠' }] },
          { chords: [{ symbol: 'C7', durationBeats: 4, lyric: '又香又白人人夸' }] },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'Dm', durationBeats: 4, lyric: '让我来将你摘下' }] },
          { chords: [{ symbol: 'Bb', durationBeats: 4, lyric: '送给别人家' }] },
          { chords: [{ symbol: 'C7', durationBeats: 4, lyric: '茉莉花呀' }] },
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '茉莉花' }] },
        ],
      },
    ],
  },

  // 5. Amazing Grace (3/4, G)
  {
    id: 'amazing-grace',
    title: 'Amazing Grace (奇异恩典)',
    artist: 'Traditional',
    key: 'G',
    bpm: 84,
    timeSignature: { beatsPerBar: 3, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'waltz-3-4',
    tags: ['经典', '华尔兹', 'G调', '3/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'Intro' }] },
          { chords: [{ symbol: 'D7', durationBeats: 3, lyric: '1-2-3' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'Amazing grace' }] },
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: 'how sweet the sound' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'That saved a wretch' }] },
          { chords: [{ symbol: 'D7', durationBeats: 3, lyric: 'like me' }] },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'I once was lost' }] },
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: 'but now am found' }] },
          {
            chords: [
              { symbol: 'G', durationBeats: 2, lyric: 'Was blind' },
              { symbol: 'D7', durationBeats: 1, lyric: 'but' },
            ],
          },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'now I see' }] },
        ],
      },
    ],
  },

  // 6. Scarborough Fair (3/4, Am)
  {
    id: 'scarborough-fair',
    title: 'Scarborough Fair (斯卡布罗集市)',
    artist: 'English Folk',
    key: 'Am',
    bpm: 96,
    timeSignature: { beatsPerBar: 3, beatUnit: 4 },
    difficulty: 'intermediate',
    strumPatternId: 'waltz-3-4',
    tags: ['英伦民谣', 'Am调', '3/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'Intro' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: '...' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'Are you going to' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'Scarborough Fair' }] },
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'Parsley sage' }] },
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: 'rosemary and thyme' }] },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: 'Remember me' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'to one who lives there' }] },
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'She once was a' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'true love of mine' }] },
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: '(Outro)' }] },
        ],
      },
    ],
  },

  // 7. Greensleeves (3/4, Am)
  {
    id: 'greensleeves',
    title: 'Greensleeves (绿袖子)',
    artist: 'Traditional English',
    key: 'Am',
    bpm: 90,
    timeSignature: { beatsPerBar: 3, beatUnit: 4 },
    difficulty: 'intermediate',
    strumPatternId: 'waltz-3-4',
    tags: ['古典民谣', 'Am调', '3/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'Intro' }] },
          { chords: [{ symbol: 'E7', durationBeats: 3, lyric: '...' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'Alas my love' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'you do me wrong' }] },
          { chords: [{ symbol: 'F', durationBeats: 3, lyric: 'To cast me off' }] },
          { chords: [{ symbol: 'E7', durationBeats: 3, lyric: 'discourteously' }] },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: 'Greensleeves was' }] },
          { chords: [{ symbol: 'G', durationBeats: 3, lyric: 'all my joy' }] },
          { chords: [{ symbol: 'F', durationBeats: 3, lyric: 'Greensleeves was' }] },
          { chords: [{ symbol: 'E7', durationBeats: 3, lyric: 'my delight' }] },
          { chords: [{ symbol: 'Am', durationBeats: 3, lyric: 'Lady Greensleeves' }] },
        ],
      },
    ],
  },

  // 8. 生日快乐 (3/4, C)
  {
    id: 'happy-birthday',
    title: '生日快乐 (Happy Birthday)',
    artist: 'Traditional',
    key: 'C',
    bpm: 108,
    timeSignature: { beatsPerBar: 3, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'waltz-3-4',
    tags: ['派对', '入门', 'C调', '3/4'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [{ chords: [{ symbol: 'C', durationBeats: 3, lyric: '预备起' }] }],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: '祝你生日快乐' }] },
          { chords: [{ symbol: 'G7', durationBeats: 3, lyric: '祝你生日快乐' }] },
          { chords: [{ symbol: 'G7', durationBeats: 3, lyric: '祝你生日快乐' }] },
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: '亲爱的朋友' }] },
        ],
      },
      {
        id: 'chorus',
        name: 'Chorus',
        bars: [
          { chords: [{ symbol: 'C7', durationBeats: 3, lyric: '祝你生日' }] },
          { chords: [{ symbol: 'F', durationBeats: 3, lyric: '快乐呀' }] },
          { chords: [{ symbol: 'G7', durationBeats: 3, lyric: '祝你永远' }] },
          { chords: [{ symbol: 'C', durationBeats: 3, lyric: '幸福安康' }] },
        ],
      },
    ],
  },

  // 9. 阳光海风 (原创 C 调流行弹唱, 4/4)
  {
    id: 'sunny-sea-breeze',
    title: '阳光海风 (Sunny Sea Breeze)',
    artist: 'UkuPlay 原创示范',
    key: 'C',
    bpm: 112,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'beginner',
    strumPatternId: 'island-4-4',
    tags: ['原创', '流行弹唱', 'C调', '海岛扫弦'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '海浪轻轻拍打' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '阳光洒满沙滩' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '微风吹过椰林树影' }] },
          { chords: [{ symbol: 'Am', durationBeats: 4, lyric: '抱着琴唱起夏天的歌' }] },
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '每个和弦都闪着光' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '把烦恼都交给远方' }] },
        ],
      },
      {
        id: 'chorus-1',
        name: 'Chorus 1',
        bars: [
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: 'Oh 阳光海风陪我弹唱' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '四根琴弦奏出自由方向' }] },
          { chords: [{ symbol: 'Am', durationBeats: 4, lyric: '别怕节拍偶尔会慌张' }] },
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '笑着跟着节拍继续向前' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '直到整首歌完美绽放' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '海风记住我们的旋律' }] },
        ],
      },
      {
        id: 'outro',
        name: 'Outro',
        bars: [
          { chords: [{ symbol: 'F', durationBeats: 4, lyric: '慢慢收尾' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '海风晚安' }] },
        ],
      },
    ],
  },

  // 10. 夏夜微风 (原创 G 调民谣切音, 4/4)
  {
    id: 'summer-night-breeze',
    title: '夏夜微风 (Summer Night Breeze)',
    artist: 'UkuPlay 原创示范',
    key: 'G',
    bpm: 104,
    timeSignature: { beatsPerBar: 4, beatUnit: 4 },
    difficulty: 'intermediate',
    strumPatternId: 'chuck-pop-4-4',
    tags: ['原创', '民谣', 'G调', '切音扫弦'],
    sections: [
      {
        id: 'intro',
        name: 'Intro',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '夏夜蝉鸣' }] },
          { chords: [{ symbol: 'D', durationBeats: 4, lyric: '微风轻拂' }] },
        ],
      },
      {
        id: 'verse-1',
        name: 'Verse 1',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '路灯亮起在街角尽头' }] },
          { chords: [{ symbol: 'Em', durationBeats: 4, lyric: '吉他与尤克里里轻声应和' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '星光落进清澈眼眸' }] },
          { chords: [{ symbol: 'D', durationBeats: 4, lyric: '旋律在指尖慢慢流淌' }] },
        ],
      },
      {
        id: 'chorus-1',
        name: 'Chorus 1',
        bars: [
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '夏夜微风吹散所有疲惫' }] },
          { chords: [{ symbol: 'D', durationBeats: 4, lyric: '每一次切音都清脆干脆' }] },
          { chords: [{ symbol: 'Em', durationBeats: 4, lyric: '从 C 到 D 再回到 G' }] },
          { chords: [{ symbol: 'C', durationBeats: 4, lyric: '让心跳跟上这温柔节拍' }] },
        ],
      },
      {
        id: 'outro',
        name: 'Outro',
        bars: [
          { chords: [{ symbol: 'D', durationBeats: 4, lyric: '星河渐淡' }] },
          { chords: [{ symbol: 'G', durationBeats: 4, lyric: '晚风轻停' }] },
        ],
      },
    ],
  },
];

export const STARTER_SONGS: UkuSong[] = [
  ...BLUEPRINTS.map(buildSongFromBlueprint),
  ...FINGERSTYLE_SONGS,
  ...MUSICSCORE_SONGS,
];
