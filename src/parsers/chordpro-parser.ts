import type {
  BeatPoint,
  ChordEvent,
  SongSection,
  TimeSignature,
  UkuSong,
} from '../contracts';
import {
  getChordVoicing,
  normalizeChordSymbol,
  optimizeChordVoicings,
} from '../data/chords-db';
import { generateRefNotesForChords } from '../data/starter-songs';
import { deriveBeatSyncedLyrics, deriveTabEventsFromSong } from '../data/tab-utils';

const CHORD_TOKEN_RE =
  /^[A-G][#b]?(?:m|min|maj|dim|aug|sus[24]?|add\d+)?\d*(?:\/[A-G][#b]?)?$/;

const SECTION_HEADER_RE = /^\[(Intro|Verse(?:\s*\d+)?|Chorus(?:\s*\d+)?|Bridge(?:\s*\d+)?|Outro|Pre-Chorus|主歌(?:\s*\d+)?|副歌(?:\s*\d+)?|前奏|间奏|尾奏)\]$/i;

interface ParsedChordSlot {
  readonly sectionId: string;
  readonly sectionName: string;
  readonly symbol: string;
  readonly lyric: string;
}

function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'section';
}

function isChordOnlyLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.includes('[') || trimmed.includes('{')) return false;
  const tokens = trimmed.split(/\s+/);
  if (tokens.length === 0) return false;
  return tokens.every((tok) => CHORD_TOKEN_RE.test(tok));
}

function parseTimeSignature(raw: string): TimeSignature {
  const m = raw.trim().match(/^(\d+)\s*\/\s*(4|8)$/);
  if (!m) return { beatsPerBar: 4, beatUnit: 4 };
  const beatsPerBar = Math.max(2, Math.min(12, Number(m[1])));
  const beatUnit = Number(m[2]) === 8 ? 8 : 4;
  return { beatsPerBar, beatUnit };
}

function extractInlineChordPro(
  line: string,
  sectionId: string,
  sectionName: string
): ParsedChordSlot[] {
  const regex = /\[([^\]]+)\]/g;
  const matches: { symbol: string; index: number; end: number }[] = [];
  let match: RegExpExecArray | null = regex.exec(line);
  while (match !== null) {
    matches.push({
      symbol: match[1]!.trim(),
      index: match.index,
      end: match.index + match[0].length,
    });
    match = regex.exec(line);
  }

  if (matches.length === 0) return [];

  const slots: ParsedChordSlot[] = [];
  for (let i = 0; i < matches.length; i++) {
    const curr = matches[i]!;
    const nextStart = i + 1 < matches.length ? matches[i + 1]!.index : line.length;
    const lyric = line.slice(curr.end, nextStart).trim();
    slots.push({
      sectionId,
      sectionName,
      symbol: normalizeChordSymbol(curr.symbol),
      lyric,
    });
  }
  return slots;
}

function extractChordOverLyricPair(
  chordLine: string,
  lyricLine: string,
  sectionId: string,
  sectionName: string
): ParsedChordSlot[] {
  const tokenRegex = /\S+/g;
  const chords: { symbol: string; col: number }[] = [];
  let m: RegExpExecArray | null = tokenRegex.exec(chordLine);
  while (m !== null) {
    chords.push({ symbol: normalizeChordSymbol(m[0]), col: m.index });
    m = tokenRegex.exec(chordLine);
  }

  return chords.map((c, idx) => {
    const nextCol = idx + 1 < chords.length ? chords[idx + 1]!.col : lyricLine.length;
    const lyricSlice =
      c.col < lyricLine.length ? lyricLine.slice(c.col, nextCol).trim() : '';
    return {
      sectionId,
      sectionName,
      symbol: c.symbol,
      lyric: lyricSlice,
    };
  });
}

/**
 * Parse ChordPro or plain-text "chords above lyrics" into a fully populated, valid `UkuSong`.
 * Uses DP voicing optimization (`optimizeChordVoicings`) to minimize left-hand displacement.
 */
export function parseChordProToUkuSong(
  input: string,
  metaOverride?: Partial<UkuSong['meta']>
): UkuSong {
  const lines = input.replace(/\r\n/g, '\n').split('\n');

  let title = metaOverride?.title ?? '';
  let artist = metaOverride?.artist ?? '';
  let key = metaOverride?.key ?? '';
  let bpm = metaOverride?.bpm ?? 100;
  let capo = metaOverride?.capo ?? 0;
  let timeSignature: TimeSignature = metaOverride?.timeSignature ?? {
    beatsPerBar: 4,
    beatUnit: 4,
  };

  let currentSectionName = 'Verse 1';
  let currentSectionId = 'verse-1';
  let sectionCounter = 1;

  const slots: ParsedChordSlot[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // ChordPro directive: {key: value} or {soc}/{eoc}
    const directiveMatch = trimmed.match(/^\{([a-zA-Z_]+)(?:\s*:\s*(.*))?\}$/);
    if (directiveMatch) {
      const tag = directiveMatch[1]!.toLowerCase();
      const val = (directiveMatch[2] ?? '').trim();

      if ((tag === 'title' || tag === 't') && !metaOverride?.title) {
        title = val;
      } else if (
        (tag === 'artist' || tag === 'subtitle' || tag === 'st') &&
        !metaOverride?.artist
      ) {
        artist = val;
      } else if ((tag === 'tempo' || tag === 'bpm') && !metaOverride?.bpm) {
        const parsedBpm = Number(val);
        if (Number.isFinite(parsedBpm) && parsedBpm >= 40 && parsedBpm <= 240) {
          bpm = Math.round(parsedBpm);
        }
      } else if (tag === 'key' && !metaOverride?.key) {
        key = val;
      } else if (tag === 'capo' && metaOverride?.capo === undefined) {
        const parsedCapo = Number(val);
        if (Number.isFinite(parsedCapo) && parsedCapo >= 0 && parsedCapo <= 12) {
          capo = Math.round(parsedCapo);
        }
      } else if (tag === 'time' && !metaOverride?.timeSignature) {
        timeSignature = parseTimeSignature(val);
      } else if (tag === 'soc' || tag === 'start_of_chorus') {
        sectionCounter += 1;
        currentSectionName = val || 'Chorus';
        currentSectionId = `${slugify(currentSectionName)}-${sectionCounter}`;
      } else if (tag === 'sov' || tag === 'start_of_verse') {
        sectionCounter += 1;
        currentSectionName = val || 'Verse';
        currentSectionId = `${slugify(currentSectionName)}-${sectionCounter}`;
      } else if (tag === 'eoc' || tag === 'end_of_chorus' || tag === 'eov' || tag === 'end_of_verse') {
        sectionCounter += 1;
        currentSectionName = `Verse ${sectionCounter}`;
        currentSectionId = `verse-${sectionCounter}`;
      } else if ((tag === 'c' || tag === 'comment') && val) {
        sectionCounter += 1;
        currentSectionName = val;
        currentSectionId = `${slugify(val)}-${sectionCounter}`;
      }
      continue;
    }

    // Section header like [Chorus] or [Verse 1]
    const secHeader = trimmed.match(SECTION_HEADER_RE);
    if (secHeader) {
      sectionCounter += 1;
      currentSectionName = secHeader[1]!;
      currentSectionId = `${slugify(currentSectionName)}-${sectionCounter}`;
      continue;
    }

    // Inline ChordPro syntax: [C]lyrics [G]lyrics
    if (/\[[^\]]+\]/.test(trimmed)) {
      const inlineSlots = extractInlineChordPro(
        trimmed,
        currentSectionId,
        currentSectionName
      );
      slots.push(...inlineSlots);
      continue;
    }

    // Plain-text chords-over-lyrics
    if (isChordOnlyLine(rawLine)) {
      const nextLine = lines[i + 1] ?? '';
      const hasLyricBelow =
        nextLine.trim().length > 0 &&
        !isChordOnlyLine(nextLine) &&
        !nextLine.trim().startsWith('{') &&
        !SECTION_HEADER_RE.test(nextLine.trim());

      const pairSlots = extractChordOverLyricPair(
        rawLine,
        hasLyricBelow ? nextLine : '',
        currentSectionId,
        currentSectionName
      );
      slots.push(...pairSlots);
      if (hasLyricBelow) {
        i += 1; // consume lyric line
      }
    }
  }

  // Fallback if input had no recognizable chords
  if (slots.length === 0) {
    slots.push(
      { sectionId: 'verse-1', sectionName: 'Verse 1', symbol: 'C', lyric: trimmedPreview(input) },
      { sectionId: 'verse-1', sectionName: 'Verse 1', symbol: 'G', lyric: '' },
      { sectionId: 'verse-1', sectionName: 'Verse 1', symbol: 'Am', lyric: '' },
      { sectionId: 'verse-1', sectionName: 'Verse 1', symbol: 'F', lyric: '' }
    );
  }

  const beatsPerBar = timeSignature.beatsPerBar;
  const secPerBeat = 60 / bpm;
  const secPerBar = beatsPerBar * secPerBeat;
  const defaultStrumPatternId = beatsPerBar === 3 ? 'waltz-3-4' : 'island-4-4';

  const optimizedVoicings = optimizeChordVoicings(slots.map((s) => s.symbol));
  const resolvedKey = key || slots[0]?.symbol || 'C';
  const resolvedTitle = title || '未命名弹唱谱';
  const resolvedArtist = artist || '自定义导入';

  const songId = `chordpro-${slugify(resolvedTitle)}-${slots.length}`;

  // Place each chord slot on 1 full bar (or beatsPerBar beats) for clean play-along spacing
  const chords: ChordEvent[] = [];
  const sectionMap = new Map<
    string,
    { id: string; name: string; startBar: number; endBar: number }
  >();
  const sectionOrder: string[] = [];

  for (let idx = 0; idx < slots.length; idx++) {
    const slot = slots[idx]!;
    const bar = idx + 1;
    const timeSec = (bar - 1) * secPerBar;
    const voicing = optimizedVoicings[idx] ?? getChordVoicing(slot.symbol);

    chords.push({
      id: `${songId}-ev-${idx + 1}`,
      sectionId: slot.sectionId,
      bar,
      beat: 1,
      timeSec,
      durationBeats: beatsPerBar,
      durationSec: secPerBar,
      symbol: slot.symbol,
      voicingId: voicing?.id ?? 'C-open',
      strumPatternId: defaultStrumPatternId,
      lyric: slot.lyric || undefined,
    });

    const existing = sectionMap.get(slot.sectionId);
    if (!existing) {
      sectionMap.set(slot.sectionId, {
        id: slot.sectionId,
        name: slot.sectionName,
        startBar: bar,
        endBar: bar,
      });
      sectionOrder.push(slot.sectionId);
    } else {
      existing.endBar = bar;
    }
  }

  const totalBars = slots.length;
  const durationSec = totalBars * secPerBar;

  const beatGrid: BeatPoint[] = [];
  for (let bar = 1; bar <= totalBars; bar++) {
    const barStart = (bar - 1) * secPerBar;
    for (let beat = 1; beat <= beatsPerBar; beat++) {
      beatGrid.push({
        bar,
        beat,
        timeSec: barStart + (beat - 1) * secPerBeat,
        isDownbeat: beat === 1,
      });
    }
  }

  const sections: SongSection[] = sectionOrder.map((secId) => {
    const sec = sectionMap.get(secId)!;
    return {
      id: sec.id,
      name: sec.name,
      startBar: sec.startBar,
      endBar: sec.endBar,
      startTimeSec: (sec.startBar - 1) * secPerBar,
      endTimeSec: sec.endBar * secPerBar,
    };
  });

  const { ukuleleRefNotes, bassNotes } = generateRefNotesForChords(chords, bpm);
  const lyrics = deriveBeatSyncedLyrics(chords, bpm, timeSignature);
  const cleanChords: ChordEvent[] = chords.map((ev) => ({
    ...ev,
    lyric: ev.lyric ? ev.lyric.replace(/\|/g, '') : undefined,
  }));

  const baseSong: UkuSong = {
    id: songId,
    meta: {
      title: resolvedTitle,
      artist: resolvedArtist,
      key: resolvedKey,
      capo,
      tuning: metaOverride?.tuning ?? 'high-g',
      bpm,
      timeSignature,
      durationSec,
      difficulty: metaOverride?.difficulty ?? 'beginner',
      playStyle: metaOverride?.playStyle ?? 'strum',
      tags: metaOverride?.tags ?? ['ChordPro', `${resolvedKey}调`],
      source: metaOverride?.source ?? 'chordpro',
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

function trimmedPreview(input: string): string {
  const clean = input.trim().split('\n')[0] ?? '';
  return clean.slice(0, 32);
}
