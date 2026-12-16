/**
 * Curated plain-Chinese fingering & mute-pitfall tips for the 25 most common ukulele chords,
 * plus automatic shape-based tips for all 552+ chords and alternate voicings.
 */

import type { UkuleleVoicing } from '../contracts';
import { getChordVoicing } from './chords-db';

export interface ChordTip {
  /** Concise plain-Chinese fingering guide ("怎么按"). */
  readonly howTo: string;
  /** Most common beginner mistake / string-muting pitfall ("避坑口诀"). */
  readonly pitfall: string;
}

export const CURATED_CHORD_TIPS: Readonly<Record<string, ChordTip>> = {
  C: {
    howTo: '④G、③C、②E弦空，无名指按 ①A弦 3 品。',
    pitfall: '无名指没立直蹭到 ②E弦造成闷音——指尖垂直立在品丝正后方。',
  },
  C7: {
    howTo: '只按 ①A弦 1 品（食指），其余全空，比 C 还好按。',
    pitfall: '食指倾斜蹭到 ②E弦，②E弦会发闷。',
  },
  Cm: {
    howTo: '④G弦空，食指按 ③C弦 3 品，中指按 ②E弦 3 品，无名指按 ①A弦 3 品。',
    pitfall: '三指都挤在 3 品容易互蹭——指尖立起、指与指留缝，逐弦拨响检查。',
  },
  Cmaj7: {
    howTo: '只按 ①A弦 2 品（中指），其余全空。',
    pitfall: '中指指腹摊平蹭到 ②E弦。',
  },
  D: {
    howTo: '食指按 ④G弦 2 品，中指按 ③C弦 2 品，无名指按 ②E弦 2 品，①A弦空。',
    pitfall: '三根手指挤成一团压到 ①A弦——先逐弦按实再一起抬指练切换。',
  },
  Dm: {
    howTo: '食指按 ②E弦 1 品，中指按 ④G弦 2 品，无名指按 ③C弦 2 品，①A弦空。',
    pitfall: '食指没立直压到 ①A弦；先把 ②E弦按响再落其余两指。',
  },
  D7: {
    howTo: '食指横按 ④G、③C、②E弦的 2 品，中指按 ①A弦 3 品。',
    pitfall: '横按里的 ③C弦容易松，逐弦拨响检查。',
  },
  Em: {
    howTo: '④G弦空，食指按 ①A弦 2 品，中指按 ②E弦 3 品，无名指按 ③C弦 4 品。',
    pitfall: '按弦位置要贴在品丝正后方，离品丝太远既费力又容易走音。',
  },
  E: {
    howTo: '食指按 ①A弦 2 品，中指、无名指、小指依次按 ④G、③C、②E弦的 4 品。',
    pitfall: '三指挤在 4 品容易碰哑 ①A弦——手腕稍微往前送，指尖立直逐弦试响。',
  },
  E7: {
    howTo: '食指按 ④G弦 1 品，中指按 ③C弦 2 品，无名指按 ①A弦 2 品，②E弦空。',
    pitfall: '中指蹭到 ②E弦把空弦压哑了。',
  },
  Em7: {
    howTo: '食指按 ③C弦 2 品，中指按 ①A弦 2 品，④G、②E弦空。',
    pitfall: '两根 2 品弦按不实时先单练 ③C弦，再加 ①A弦。',
  },
  F: {
    howTo: '食指按 ②E弦 1 品，中指按 ④G弦 2 品，③C、①A弦空。',
    pitfall: '④G弦或 ③C弦发闷是初学最常见问题——中指指尖立直、指根别靠着琴颈。',
  },
  F7: {
    howTo: '食指按 ②E弦 1 品，中指按 ④G弦 2 品，无名指按 ③C弦 3 品，小指按 ①A弦 3 品。',
    pitfall: '四个手指全用上、跨度较大——慢练先求每根弦清亮，别急。',
  },
  Fmaj7: {
    howTo: '按图上标出的品位落指，空弦完全放开不碰。',
    pitfall: '注意手指别蹭到相邻空弦，逐根拨响确认清亮。',
  },
  G: {
    howTo: '④G弦空，食指按 ③C弦 2 品，中指按 ①A弦 2 品，无名指按 ②E弦 3 品。',
    pitfall: '②E弦 3 品按不实会走音——无名指指尖立直贴近品丝。',
  },
  G7: {
    howTo: '④G弦空，食指按 ②E弦 1 品，中指按 ③C弦 2 品，无名指按 ①A弦 2 品。',
    pitfall: 'G 和 G7 只差 ②E弦一个音（3 品 ↔ 1 品），但三根手指分工轮换——别沿用 G 的手型硬拧。',
  },
  Gm: {
    howTo: '④G弦空，食指按 ①A弦 1 品，中指按 ③C弦 2 品，无名指按 ②E弦 3 品。',
    pitfall: '无名指容易蹭到 ③C弦或 ①A弦；指尖立直留出空隙。',
  },
  Gmaj7: {
    howTo: '④G弦空，食指按 ③C弦 2 品，中指按 ②E弦 2 品，无名指按 ①A弦 2 品。',
    pitfall: '三指并排容易互相挤压——让指尖立起来，指与指之间留一点缝。',
  },
  A: {
    howTo: '食指按 ③C弦 1 品，中指按 ④G弦 2 品，②E、①A弦空。',
    pitfall: '食指倾斜蹭到 ②E弦；两根空弦要完全放开。',
  },
  A7: {
    howTo: '只按 ③C弦 1 品（食指），其余三根空弦。',
    pitfall: '食指倾斜蹭到 ②E弦，②E弦会发闷。',
  },
  Am: {
    howTo: '只按 ④G弦 2 品（中指），其余全空。',
    pitfall: '中指指腹摊平压到 ③C弦——指尖立直。',
  },
  Am7: {
    howTo: '四根弦全部空弦，什么都不用按。',
    pitfall: '别怀疑——真的全空。手腕放松扫下来就是 Am7。',
  },
  B7: {
    howTo: '食指横按 2 品（覆盖 ④G、②E、①A弦），中指按 ③C弦 3 品。',
    pitfall: '横按偏松导致边上的弦发闷——用食指侧面压弦，借手臂自然重量。',
  },
  Bm: {
    howTo: '食指横按 ③C、②E、①A弦的 2 品，无名指按 ④G弦 4 品。',
    pitfall: '新手大坎：横按按实了手上很快会累，练 30 秒休息一下，别硬顶。',
  },
  Bb: {
    howTo: '食指横按 ②E、①A弦的 1 品，中指按 ③C弦 2 品，无名指按 ④G弦 3 品。',
    pitfall: '食指横按只盖两根弦——斜过手腕用食指侧面压，比正面省力得多。',
  },
};

const FINGER_NAMES = ['食指', '中指', '无名指', '小指'] as const;

/**
 * Generate a plain-Chinese fingering tip from any voicing shape (used for long-tail chords
 * and alternate high-position voicings).
 */
export function buildGenericChordTip(voicing: UkuleleVoicing): ChordTip {
  const parts: string[] = [];
  const barres = voicing.barres ?? [];

  if (barres.length > 0) {
    const barreFret = barres[0]!;
    let finger = 1;
    for (let i = 0; i < voicing.frets.length; i++) {
      if (voicing.frets[i] === barreFret && (voicing.fingers[i] ?? 0) > 0) {
        finger = voicing.fingers[i]!;
        break;
      }
    }
    const fingerName = FINGER_NAMES[Math.max(0, Math.min(3, finger - 1))] ?? '食指';
    parts.push(`${fingerName}横按第 ${barreFret} 品标出的弦，用${fingerName}侧面压弦更省力。`);
  }

  if (voicing.baseFret > 1) {
    parts.push(`此指型从第 ${voicing.baseFret} 品起按（高把位）。`);
  }

  const mutedCount = voicing.frets.filter((f) => f === -1).length;
  if (mutedCount > 0) {
    parts.push(`标 × 的 ${mutedCount} 根弦不要弹响。`);
  }

  parts.push('按图中手指编号逐弦按实，每根都拨响确认清亮再提速。');

  const pitfall =
    barres.length > 0
      ? '横按最容易中间弦发闷——手指贴紧品丝后方，借手臂自然下拉而不是死捏大拇指。'
      : '逐弦拨响检查：哪根发闷，就把相邻手指指尖立直、避免蹭到空弦。';

  return {
    howTo: parts.join(''),
    pitfall,
  };
}

/**
 * Look up curated fingering & pitfall tip for a chord symbol, or auto-generate one from its voicing.
 */
export function getChordTip(symbol: string, voicing?: UkuleleVoicing): ChordTip {
  const trimmed = symbol.trim();
  const curated = CURATED_CHORD_TIPS[trimmed];
  const primary = getChordVoicing(trimmed);

  // Use curated tip when no specific alternate voicing is requested, or when voicing is the primary one
  if (curated && (!voicing || !primary || voicing.id === primary.id)) {
    return curated;
  }

  const targetVoicing = voicing ?? primary;
  if (targetVoicing) {
    return buildGenericChordTip(targetVoicing);
  }

  return {
    howTo: '按指法图逐弦按实，贴近品丝后方落指。',
    pitfall: '逐弦拨响：哪根发闷，就调整那根手指的位置与力度。',
  };
}
