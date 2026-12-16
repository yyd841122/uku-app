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
import {
  BACKUP_APP_ID,
  BACKUP_SCHEMA_VERSION,
  type UkuBackupV1,
} from './backup-codec';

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

function clampTranspose(semitones: number): number {
  if (!Number.isFinite(semitones)) return 0;
  return Math.max(-6, Math.min(6, Math.round(semitones)));
}

async function getAllSongTransposes(): Promise<Record<string, number>> {
  const db = await getDb();
  const raw = db
    ? await db.get('settings', 'songTransposes')
    : memSettings.get('songTransposes');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = clampTranspose(v);
    }
  }
  return out;
}

async function saveAllSongTransposes(map: Record<string, number>): Promise<void> {
  const db = await getDb();
  if (!db) {
    memSettings.set('songTransposes', { ...map });
    return;
  }
  await db.put('settings', { ...map }, 'songTransposes');
}

export async function getSongTranspose(songId: string): Promise<number> {
  const all = await getAllSongTransposes();
  return all[songId] ?? 0;
}

export async function saveSongTranspose(
  songId: string,
  semitones: number
): Promise<number> {
  const clamped = clampTranspose(semitones);
  const all = await getAllSongTransposes();
  if (clamped === 0) {
    delete all[songId];
  } else {
    all[songId] = clamped;
  }
  await saveAllSongTransposes(all);
  return clamped;
}

function clampTunerA4Hz(hz: number): number {
  if (!Number.isFinite(hz)) return 440;
  return Math.max(430, Math.min(450, Math.round(hz * 10) / 10));
}

export async function getSavedTunerA4Hz(): Promise<number> {
  const db = await getDb();
  const raw = db ? await db.get('settings', 'tunerA4Hz') : memSettings.get('tunerA4Hz');
  return typeof raw === 'number' && Number.isFinite(raw) ? clampTunerA4Hz(raw) : 440;
}

export async function saveTunerA4Hz(a4Hz: number): Promise<number> {
  const clamped = clampTunerA4Hz(a4Hz);
  const db = await getDb();
  if (!db) {
    memSettings.set('tunerA4Hz', clamped);
    return clamped;
  }
  await db.put('settings', clamped, 'tunerA4Hz');
  return clamped;
}

/**
 * Export customSongs, sessions, and user settings as a UkuBackupV1 payload.
 * Intentionally excludes large binary WAV `audioBlobs` so the backup stays lightweight JSON.
 */
export async function exportBackupData(): Promise<UkuBackupV1> {
  const [
    customSongs,
    sessions,
    calibrationResult,
    calibrationOffsetMs,
    micConfig,
    displayStyle,
    tabViewPrefs,
    songTransposes,
  ] = await Promise.all([
    getCustomSongs(),
    getPracticeSessions(),
    getCalibrationResult(),
    getCalibrationOffsetMs(),
    getSavedMicConfig(),
    getSavedDisplayStyle(),
    getSavedTabPrefs(),
    getAllSongTransposes(),
  ]);

  return {
    app: BACKUP_APP_ID,
    version: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    customSongs,
    sessions,
    settings: {
      calibrationResult,
      calibrationOffsetMs,
      micConfig,
      displayStyle,
      tabViewPrefs,
      songTransposes,
    },
  };
}

export type BackupImportMode = 'merge' | 'replace';

function sanitizeSongTransposeRecord(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      const clamped = clampTranspose(v);
      if (clamped !== 0) {
        out[k] = clamped;
      }
    }
  }
  return out;
}

export async function importBackupData(
  data: UkuBackupV1,
  mode: BackupImportMode = 'merge'
): Promise<{ readonly songsImported: number; readonly sessionsImported: number }> {
  const db = await getDb();
  const { settings } = data;

  if (!db) {
    // Atomic-style snapshot update for in-memory fallback
    if (mode === 'replace') {
      memSongs.clear();
      memSessions.clear();
    }
    for (const song of data.customSongs) {
      memSongs.set(song.id, song);
    }
    for (const session of data.sessions) {
      memSessions.set(session.id, session);
    }

    // Settings restore (in 'replace' mode, null/missing fields clear stale device values)
    if (settings.calibrationResult) {
      memSettings.set('calibrationResult', settings.calibrationResult);
      memSettings.set('calibrationOffsetMs', settings.calibrationResult.offsetMs);
    } else if (typeof settings.calibrationOffsetMs === 'number') {
      if (mode === 'replace') {
        memSettings.delete('calibrationResult');
      }
      memSettings.set('calibrationOffsetMs', settings.calibrationOffsetMs);
    } else if (mode === 'replace') {
      memSettings.delete('calibrationResult');
      memSettings.delete('calibrationOffsetMs');
    }

    if (settings.micConfig) {
      memSettings.set('micConfig', settings.micConfig);
    } else if (mode === 'replace') {
      memSettings.delete('micConfig');
    }

    if (settings.displayStyle) {
      memSettings.set('displayStyle', settings.displayStyle);
    } else if (mode === 'replace') {
      memSettings.delete('displayStyle');
    }

    if (settings.tabViewPrefs) {
      const basePrefs =
        mode === 'replace'
          ? DEFAULT_TAB_VIEW_PREFS
          : sanitizeTabViewPrefs(memSettings.get('tabViewPrefs'), DEFAULT_TAB_VIEW_PREFS);
      memSettings.set('tabViewPrefs', sanitizeTabViewPrefs(settings.tabViewPrefs, basePrefs));
    } else if (mode === 'replace') {
      memSettings.delete('tabViewPrefs');
    }

    if (settings.songTransposes) {
      const base =
        mode === 'replace'
          ? {}
          : sanitizeSongTransposeRecord(memSettings.get('songTransposes'));
      const merged: Record<string, number> = { ...base };
      for (const [songId, semi] of Object.entries(settings.songTransposes)) {
        const clamped = clampTranspose(semi);
        if (clamped === 0) {
          delete merged[songId];
        } else {
          merged[songId] = clamped;
        }
      }
      memSettings.set('songTransposes', merged);
    } else if (mode === 'replace') {
      memSettings.delete('songTransposes');
    }

    return {
      songsImported: data.customSongs.length,
      sessionsImported: data.sessions.length,
    };
  }

  // Single atomic readwrite transaction across songs, sessions, and settings
  const tx = db.transaction(['songs', 'sessions', 'settings'], 'readwrite');
  const songsStore = tx.objectStore('songs');
  const sessionsStore = tx.objectStore('sessions');
  const settingsStore = tx.objectStore('settings');

  const existingTabPrefsRaw =
    mode === 'merge' ? await settingsStore.get('tabViewPrefs') : undefined;
  const existingTransposesRaw =
    mode === 'merge' ? await settingsStore.get('songTransposes') : undefined;

  const ops: Promise<unknown>[] = [];

  if (mode === 'replace') {
    ops.push(songsStore.clear());
    ops.push(sessionsStore.clear());
  }

  for (const song of data.customSongs) {
    ops.push(songsStore.put(song));
  }
  for (const session of data.sessions) {
    ops.push(sessionsStore.put(session));
  }

  if (settings.calibrationResult) {
    ops.push(settingsStore.put(settings.calibrationResult, 'calibrationResult'));
    ops.push(settingsStore.put(settings.calibrationResult.offsetMs, 'calibrationOffsetMs'));
  } else if (typeof settings.calibrationOffsetMs === 'number') {
    if (mode === 'replace') {
      ops.push(settingsStore.delete('calibrationResult'));
    }
    ops.push(settingsStore.put(settings.calibrationOffsetMs, 'calibrationOffsetMs'));
  } else if (mode === 'replace') {
    ops.push(settingsStore.delete('calibrationResult'));
    ops.push(settingsStore.delete('calibrationOffsetMs'));
  }

  if (settings.micConfig) {
    ops.push(settingsStore.put(settings.micConfig, 'micConfig'));
  } else if (mode === 'replace') {
    ops.push(settingsStore.delete('micConfig'));
  }

  if (settings.displayStyle) {
    ops.push(settingsStore.put(settings.displayStyle, 'displayStyle'));
  } else if (mode === 'replace') {
    ops.push(settingsStore.delete('displayStyle'));
  }

  if (settings.tabViewPrefs) {
    const basePrefs =
      mode === 'replace'
        ? DEFAULT_TAB_VIEW_PREFS
        : sanitizeTabViewPrefs(existingTabPrefsRaw, DEFAULT_TAB_VIEW_PREFS);
    ops.push(
      settingsStore.put(sanitizeTabViewPrefs(settings.tabViewPrefs, basePrefs), 'tabViewPrefs')
    );
  } else if (mode === 'replace') {
    ops.push(settingsStore.delete('tabViewPrefs'));
  }

  if (settings.songTransposes) {
    const base =
      mode === 'replace' ? {} : sanitizeSongTransposeRecord(existingTransposesRaw);
    const merged: Record<string, number> = { ...base };
    for (const [songId, semi] of Object.entries(settings.songTransposes)) {
      const clamped = clampTranspose(semi);
      if (clamped === 0) {
        delete merged[songId];
      } else {
        merged[songId] = clamped;
      }
    }
    ops.push(settingsStore.put(merged, 'songTransposes'));
  } else if (mode === 'replace') {
    ops.push(settingsStore.delete('songTransposes'));
  }

  await Promise.all([...ops, tx.done]);

  return {
    songsImported: data.customSongs.length,
    sessionsImported: data.sessions.length,
  };
}
