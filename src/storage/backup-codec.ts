/**
 * Pure JSON Backup Codec & Validator (H6).
 * Exports/imports customSongs, practice sessions, and user settings (excluding large WAV audioBlobs).
 */

import type {
  CalibrationResult,
  DisplayStyle,
  MicConfig,
  PracticeSessionRecord,
  UkuSong,
} from '../contracts';
import type { TabViewPrefs } from './practice-db';

export const BACKUP_APP_ID = 'uku-app';
export const BACKUP_SCHEMA_VERSION = 1;

export interface UkuBackupSettings {
  readonly calibrationResult?: CalibrationResult | null;
  readonly calibrationOffsetMs?: number;
  readonly micConfig?: Partial<MicConfig> | null;
  readonly displayStyle?: DisplayStyle | null;
  readonly tabViewPrefs?: TabViewPrefs | null;
  readonly songTransposes?: Readonly<Record<string, number>>;
}

export interface UkuBackupV1 {
  readonly app: typeof BACKUP_APP_ID;
  readonly version: typeof BACKUP_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly customSongs: readonly UkuSong[];
  readonly sessions: readonly PracticeSessionRecord[];
  readonly settings: UkuBackupSettings;
}

export type BackupParseResult =
  | { readonly ok: true; readonly data: UkuBackupV1 }
  | { readonly ok: false; readonly error: string };

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function validateSongRecord(item: unknown, index: number): string | null {
  if (!isPlainObject(item)) {
    return `第 ${index + 1} 首自定义曲目格式无效（应为对象）。`;
  }
  if (typeof item.id !== 'string' || item.id.trim().length === 0) {
    return `第 ${index + 1} 首自定义曲目缺少必填字段 id。`;
  }
  if (!isPlainObject(item.meta)) {
    return `第 ${index + 1} 首自定义曲目缺少必填对象 meta。`;
  }
  if (typeof item.meta.title !== 'string' || item.meta.title.trim().length === 0) {
    return `第 ${index + 1} 首自定义曲目缺少必填字段 meta.title。`;
  }
  if (typeof item.meta.bpm !== 'number' || !Number.isFinite(item.meta.bpm) || item.meta.bpm <= 0) {
    return `第 ${index + 1} 首自定义曲目缺少有效的正数 BPM（meta.bpm）。`;
  }
  if (
    typeof item.meta.durationSec !== 'number' ||
    !Number.isFinite(item.meta.durationSec) ||
    item.meta.durationSec < 0
  ) {
    return `第 ${index + 1} 首自定义曲目缺少有效的时长字段（meta.durationSec）。`;
  }
  if (
    !isPlainObject(item.meta.timeSignature) ||
    typeof item.meta.timeSignature.beatsPerBar !== 'number' ||
    !Number.isFinite(item.meta.timeSignature.beatsPerBar) ||
    item.meta.timeSignature.beatsPerBar <= 0 ||
    (item.meta.timeSignature.beatUnit !== 4 && item.meta.timeSignature.beatUnit !== 8)
  ) {
    return `第 ${index + 1} 首自定义曲目缺少有效的拍号配置（meta.timeSignature）。`;
  }
  if (!Array.isArray(item.chords)) {
    return `第 ${index + 1} 首自定义曲目缺少必填字段 chords 数组。`;
  }
  if (!Array.isArray(item.sections)) {
    return `第 ${index + 1} 首自定义曲目缺少必填字段 sections 数组。`;
  }
  if (!Array.isArray(item.beatGrid)) {
    return `第 ${index + 1} 首自定义曲目缺少必填字段 beatGrid 数组。`;
  }
  if (!isPlainObject(item.tracks) || !Array.isArray(item.tracks.ukuleleRefNotes)) {
    return `第 ${index + 1} 首自定义曲目缺少必填字段 tracks.ukuleleRefNotes 数组。`;
  }
  return null;
}

function validateSessionRecord(item: unknown, index: number): string | null {
  if (!isPlainObject(item)) {
    return `第 ${index + 1} 条练习记录格式无效（应为对象）。`;
  }
  if (typeof item.id !== 'string' || item.id.trim().length === 0) {
    return `第 ${index + 1} 条练习记录缺少必填字段 id。`;
  }
  if (typeof item.songId !== 'string' || item.songId.trim().length === 0) {
    return `第 ${index + 1} 条练习记录缺少必填字段 songId。`;
  }
  if (typeof item.songTitle !== 'string' || item.songTitle.trim().length === 0) {
    return `第 ${index + 1} 条练习记录缺少必填字段 songTitle。`;
  }
  if (typeof item.completedAt !== 'string' || item.completedAt.trim().length === 0) {
    return `第 ${index + 1} 条练习记录缺少必填字段 completedAt。`;
  }
  if (typeof item.overallScore !== 'number' || !Number.isFinite(item.overallScore)) {
    return `第 ${index + 1} 条练习记录缺少有效的数值字段 overallScore。`;
  }
  if (typeof item.chordScore !== 'number' || !Number.isFinite(item.chordScore)) {
    return `第 ${index + 1} 条练习记录缺少有效的数值字段 chordScore。`;
  }
  if (typeof item.rhythmScore !== 'number' || !Number.isFinite(item.rhythmScore)) {
    return `第 ${index + 1} 条练习记录缺少有效的数值字段 rhythmScore。`;
  }
  if (typeof item.continuityScore !== 'number' || !Number.isFinite(item.continuityScore)) {
    return `第 ${index + 1} 条练习记录缺少有效的数值字段 continuityScore。`;
  }
  if (!Array.isArray(item.sectionScores)) {
    return `第 ${index + 1} 条练习记录缺少必填字段 sectionScores 数组。`;
  }
  if (!Array.isArray(item.weakSpotSectionIds)) {
    return `第 ${index + 1} 条练习记录缺少必填字段 weakSpotSectionIds 数组。`;
  }
  return null;
}

function sanitizeSongTransposes(raw: unknown): Record<string, number> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [songId, val] of Object.entries(raw)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[songId] = Math.max(-6, Math.min(6, Math.round(val)));
    }
  }
  return out;
}

/**
 * Serialize a UkuBackupV1 payload into pretty-printed UTF-8 JSON.
 */
export function serializeBackup(
  input: Omit<UkuBackupV1, 'app' | 'version' | 'exportedAt'> & {
    readonly exportedAt?: string;
  }
): string {
  const doc: UkuBackupV1 = {
    app: BACKUP_APP_ID,
    version: BACKUP_SCHEMA_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    customSongs: input.customSongs,
    sessions: input.sessions,
    settings: input.settings,
  };
  return JSON.stringify(doc, null, 2);
}

/**
 * Parse and strictly validate a JSON backup string.
 * Returns a typed UkuBackupV1 on success or a human-readable Chinese error message on failure.
 */
export function parseAndValidateBackup(rawJson: string): BackupParseResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, error: '备份内容为空，请粘贴或选择有效的 JSON 备份文件。' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'JSON 格式有误，无法解析，请检查文件是否完整。' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: '备份文件内容应为 JSON 对象。' };
  }

  if (parsed.app !== BACKUP_APP_ID) {
    return {
      ok: false,
      error: `无法识别的备份来源（缺少或错误的 app 标识，期望 "${BACKUP_APP_ID}"）。`,
    };
  }

  if (
    typeof parsed.version !== 'number' ||
    !Number.isInteger(parsed.version) ||
    parsed.version < 1
  ) {
    return { ok: false, error: '备份文件缺少有效的版本号字段 version。' };
  }

  if (parsed.version > BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `备份文件版本（v${parsed.version}）高于当前应用支持的版本（v${BACKUP_SCHEMA_VERSION}），请升级应用后再导入。`,
    };
  }

  if (!Array.isArray(parsed.customSongs)) {
    return { ok: false, error: '备份文件缺少必填字段 customSongs（应为数组）。' };
  }

  if (!Array.isArray(parsed.sessions)) {
    return { ok: false, error: '备份文件缺少必填字段 sessions（应为数组）。' };
  }

  if (!isPlainObject(parsed.settings)) {
    return { ok: false, error: '备份文件缺少必填字段 settings（应为对象）。' };
  }

  for (let i = 0; i < parsed.customSongs.length; i++) {
    const err = validateSongRecord(parsed.customSongs[i], i);
    if (err) return { ok: false, error: err };
  }

  for (let i = 0; i < parsed.sessions.length; i++) {
    const err = validateSessionRecord(parsed.sessions[i], i);
    if (err) return { ok: false, error: err };
  }

  const rawSettings = parsed.settings;
  const settings: UkuBackupSettings = {
    calibrationResult: isPlainObject(rawSettings.calibrationResult)
      ? (rawSettings.calibrationResult as unknown as CalibrationResult)
      : rawSettings.calibrationResult === null
        ? null
        : undefined,
    calibrationOffsetMs:
      typeof rawSettings.calibrationOffsetMs === 'number' &&
      Number.isFinite(rawSettings.calibrationOffsetMs)
        ? rawSettings.calibrationOffsetMs
        : undefined,
    micConfig: isPlainObject(rawSettings.micConfig)
      ? (rawSettings.micConfig as Partial<MicConfig>)
      : rawSettings.micConfig === null
        ? null
        : undefined,
    displayStyle:
      rawSettings.displayStyle === 'chord-cards' || rawSettings.displayStyle === 'tab'
        ? rawSettings.displayStyle
        : rawSettings.displayStyle === null
          ? null
          : undefined,
    tabViewPrefs: isPlainObject(rawSettings.tabViewPrefs)
      ? (rawSettings.tabViewPrefs as unknown as TabViewPrefs)
      : rawSettings.tabViewPrefs === null
        ? null
        : undefined,
    songTransposes: sanitizeSongTransposes(rawSettings.songTransposes),
  };

  const exportedAt =
    typeof parsed.exportedAt === 'string' && parsed.exportedAt.trim().length > 0
      ? parsed.exportedAt
      : new Date().toISOString();

  return {
    ok: true,
    data: {
      app: BACKUP_APP_ID,
      version: BACKUP_SCHEMA_VERSION,
      exportedAt,
      customSongs: parsed.customSongs as UkuSong[],
      sessions: parsed.sessions as PracticeSessionRecord[],
      settings,
    },
  };
}
