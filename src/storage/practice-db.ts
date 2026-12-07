/**
 * Local persistence layer backed by IndexedDB (`idb`) with transparent
 * in-memory fallback for environments without IndexedDB (e.g. jsdom tests).
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  AudioStemRole,
  CalibrationResult,
  DisplayStyle,
  MicConfig,
  PracticeSessionRecord,
  UkuSong,
} from '../contracts';
import type { TabZoomLevel } from '../engine/renderer/tab-engraving';
import type { TabThemeId } from '../engine/renderer/tab-theme';

interface UkuPracticeDBSchema extends DBSchema {
  sessions: {
    key: string;
    value: PracticeSessionRecord;
    indexes: {
      'by-song': string;
      'by-date': string;
    };
  };
  songs: {
    key: string;
    value: UkuSong;
  };
  settings: {
    key: string;
    value: unknown;
  };
  audioBlobs: {
    key: string;
    value: Blob;
  };
}

const DB_NAME = 'ukuplay-practice-db';
const DB_VERSION = 2;

// In-memory fallback store
const memSessions = new Map<string, PracticeSessionRecord>();
const memSongs = new Map<string, UkuSong>();
const memSettings = new Map<string, unknown>();
const memAudioBlobs = new Map<string, Blob>();

let dbPromise: Promise<IDBPDatabase<UkuPracticeDBSchema> | null> | null = null;

async function getDb(): Promise<IDBPDatabase<UkuPracticeDBSchema> | null> {
  if (typeof indexedDB === 'undefined') {
    return null;
  }
  if (!dbPromise) {
    dbPromise = openDB<UkuPracticeDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('sessions')) {
          const store = db.createObjectStore('sessions', { keyPath: 'id' });
          store.createIndex('by-song', 'songId');
          store.createIndex('by-date', 'completedAt');
        }
        if (!db.objectStoreNames.contains('songs')) {
          db.createObjectStore('songs', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
        if (!db.objectStoreNames.contains('audioBlobs')) {
          db.createObjectStore('audioBlobs');
        }
      },
    }).catch(() => null);
  }
  return dbPromise;
}

export async function savePracticeSession(
  record: PracticeSessionRecord
): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSessions.set(record.id, record);
    return;
  }
  await db.put('sessions', record);
}

export async function getPracticeSessions(
  songId?: string
): Promise<PracticeSessionRecord[]> {
  const db = await getDb();
  let list: PracticeSessionRecord[];
  if (!db) {
    list = Array.from(memSessions.values());
    if (songId) {
      list = list.filter((s) => s.songId === songId);
    }
  } else if (songId) {
    list = await db.getAllFromIndex('sessions', 'by-song', songId);
  } else {
    list = await db.getAll('sessions');
  }
  return list.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
}

export interface SongMasterySummary {
  readonly songId: string;
  readonly songTitle: string;
  readonly bestScore: number;
  readonly latestScore: number;
  readonly attempts: number;
  readonly totalDurationSec: number;
  readonly lastPlayedAt: string;
}

export async function getSongMasteryMap(): Promise<Record<string, SongMasterySummary>> {
  const sessions = await getPracticeSessions();
  const map: Record<string, SongMasterySummary> = {};

  for (const s of sessions) {
    const existing = map[s.songId];
    if (!existing) {
      map[s.songId] = {
        songId: s.songId,
        songTitle: s.songTitle,
        bestScore: s.overallScore,
        latestScore: s.overallScore,
        attempts: 1,
        totalDurationSec: s.durationSec,
        lastPlayedAt: s.completedAt,
      };
    } else {
      map[s.songId] = {
        songId: existing.songId,
        songTitle: existing.songTitle,
        bestScore: Math.max(existing.bestScore, s.overallScore),
        latestScore: existing.latestScore, // sessions sorted newest first
        attempts: existing.attempts + 1,
        totalDurationSec: existing.totalDurationSec + s.durationSec,
        lastPlayedAt: existing.lastPlayedAt,
      };
    }
  }

  return map;
}

export async function saveCustomSong(song: UkuSong): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSongs.set(song.id, song);
    return;
  }
  await db.put('songs', song);
}

export async function getCustomSongs(): Promise<UkuSong[]> {
  const db = await getDb();
  if (!db) {
    return Array.from(memSongs.values());
  }
  return db.getAll('songs');
}

export async function deleteCustomSong(songId: string): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSongs.delete(songId);
    await deleteSongAudioStems(songId);
    return;
  }
  await db.delete('songs', songId);
  await deleteSongAudioStems(songId);
}

const ALL_AUDIO_STEM_ROLES: readonly AudioStemRole[] = [
  'original',
  'vocals',
  'accompaniment',
  'drums',
  'bass',
];

export function audioStemBlobKey(songId: string, stem: AudioStemRole): string {
  return `${songId}:${stem}`;
}

export async function saveSongAudioStem(
  songId: string,
  stem: AudioStemRole,
  blob: Blob
): Promise<string> {
  const key = audioStemBlobKey(songId, stem);
  const db = await getDb();
  if (!db) {
    memAudioBlobs.set(key, blob);
    return key;
  }
  await db.put('audioBlobs', blob, key);
  return key;
}

export async function getSongAudioStem(
  songId: string,
  stem: AudioStemRole
): Promise<Blob | null> {
  const key = audioStemBlobKey(songId, stem);
  const db = await getDb();
  if (!db) {
    return memAudioBlobs.get(key) ?? null;
  }
  const val = await db.get('audioBlobs', key);
  return val ?? null;
}

export async function getAllSongAudioStems(
  songId: string
): Promise<Partial<Record<AudioStemRole, Blob>>> {
  const result: Partial<Record<AudioStemRole, Blob>> = {};
  for (const stem of ALL_AUDIO_STEM_ROLES) {
    const blob = await getSongAudioStem(songId, stem);
    if (blob) {
      result[stem] = blob;
    }
  }
  return result;
}

export async function deleteSongAudioStems(songId: string): Promise<void> {
  const keys = ALL_AUDIO_STEM_ROLES.map((stem) => audioStemBlobKey(songId, stem));
  const db = await getDb();
  if (!db) {
    for (const key of keys) {
      memAudioBlobs.delete(key);
    }
    return;
  }
  const tx = db.transaction('audioBlobs', 'readwrite');
  await Promise.all([...keys.map((k) => tx.store.delete(k)), tx.done]);
}

export async function saveCalibrationResult(
  result: CalibrationResult
): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSettings.set('calibrationResult', result);
    memSettings.set('calibrationOffsetMs', result.offsetMs);
    return;
  }
  const tx = db.transaction('settings', 'readwrite');
  await Promise.all([
    tx.store.put(result, 'calibrationResult'),
    tx.store.put(result.offsetMs, 'calibrationOffsetMs'),
    tx.done,
  ]);
}

export async function getCalibrationResult(): Promise<CalibrationResult | null> {
  const db = await getDb();
  if (!db) {
    return (memSettings.get('calibrationResult') as CalibrationResult | undefined) ?? null;
  }
  const val = await db.get('settings', 'calibrationResult');
  return (val as CalibrationResult | undefined) ?? null;
}

export async function getCalibrationOffsetMs(): Promise<number> {
  const db = await getDb();
  if (!db) {
    const val = memSettings.get('calibrationOffsetMs');
    return typeof val === 'number' ? val : 0;
  }
  const val = await db.get('settings', 'calibrationOffsetMs');
  return typeof val === 'number' ? val : 0;
}

export async function saveMicConfig(config: Partial<MicConfig>): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSettings.set('micConfig', config);
    return;
  }
  await db.put('settings', config, 'micConfig');
}

export async function getSavedMicConfig(): Promise<Partial<MicConfig> | null> {
  const db = await getDb();
  if (!db) {
    return (memSettings.get('micConfig') as Partial<MicConfig> | undefined) ?? null;
  }
  const val = await db.get('settings', 'micConfig');
  return (val as Partial<MicConfig> | undefined) ?? null;
}

export async function saveDisplayStyle(style: DisplayStyle): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSettings.set('displayStyle', style);
    return;
  }
  await db.put('settings', style, 'displayStyle');
}

export async function getSavedDisplayStyle(): Promise<DisplayStyle | null> {
  const db = await getDb();
  if (!db) {
    const val = memSettings.get('displayStyle');
    return val === 'chord-cards' || val === 'tab' ? val : null;
  }
  const val = await db.get('settings', 'displayStyle');
  return val === 'chord-cards' || val === 'tab' ? val : null;
}

export interface TabViewPrefs {
  readonly zoom: TabZoomLevel;
  readonly theme: TabThemeId;
  readonly showChordDiagrams: boolean;
  readonly showNumberedNotation: boolean;
  readonly showFingeringHints: boolean;
}

export const DEFAULT_TAB_VIEW_PREFS: TabViewPrefs = {
  zoom: 1,
  theme: 'paper',
  showChordDiagrams: true,
  showNumberedNotation: false,
  showFingeringHints: true,
};

function isValidTabZoom(val: unknown): val is TabZoomLevel {
  return val === 1 || val === 1.25 || val === 1.5 || val === 2;
}

function isValidTabTheme(val: unknown): val is TabThemeId {
  return val === 'paper' || val === 'dark';
}

function sanitizeTabViewPrefs(
  raw: unknown,
  base: TabViewPrefs = DEFAULT_TAB_VIEW_PREFS
): TabViewPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...base };
  }
  const rec = raw as Record<string, unknown>;
  return {
    zoom: isValidTabZoom(rec.zoom) ? rec.zoom : base.zoom,
    theme: isValidTabTheme(rec.theme) ? rec.theme : base.theme,
    showChordDiagrams:
      typeof rec.showChordDiagrams === 'boolean'
        ? rec.showChordDiagrams
        : base.showChordDiagrams,
    showNumberedNotation:
      typeof rec.showNumberedNotation === 'boolean'
        ? rec.showNumberedNotation
        : base.showNumberedNotation,
    showFingeringHints:
      typeof rec.showFingeringHints === 'boolean'
        ? rec.showFingeringHints
        : base.showFingeringHints,
  };
}

export async function getSavedTabPrefs(): Promise<TabViewPrefs> {
  const db = await getDb();
  const raw = db
    ? await db.get('settings', 'tabViewPrefs')
    : memSettings.get('tabViewPrefs');
  return sanitizeTabViewPrefs(raw, DEFAULT_TAB_VIEW_PREFS);
}

export async function saveTabPrefs(
  prefs: Partial<TabViewPrefs>
): Promise<TabViewPrefs> {
  const current = await getSavedTabPrefs();
  const merged = sanitizeTabViewPrefs(prefs, current);
  const db = await getDb();
  if (!db) {
    memSettings.set('tabViewPrefs', merged);
    return merged;
  }
  await db.put('settings', merged, 'tabViewPrefs');
  return merged;
}
