/**
 * Client for the Local Python GPU AI Sidecar (`ai-worker/server.py`) and
 * `HybridTranscriptionService` with transparent Browser DSP fallback.
 */

import type {
  AudioStemRole,
  IAudioTranscriptionProvider,
  SidecarHealth,
  SongAudioStems,
  TranscriptionOptions,
  TranscriptionProgress,
  TranscriptionResult,
  TranscriptionStage,
  UkuSong,
} from '../../contracts';
import { saveSongAudioStem } from '../../storage/practice-db';
import { BrowserTranscriptionProvider } from './browser-transcriber';

export const DEFAULT_SIDECAR_URL = 'http://127.0.0.1:8787';

export interface SidecarClientConfig {
  readonly baseUrl?: string;
  readonly pollIntervalMs?: number;
  readonly healthTimeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

interface SidecarJobStatusResponse {
  readonly jobId: string;
  readonly status: 'queued' | 'running' | 'done' | 'error';
  readonly stage?: TranscriptionStage;
  readonly percent?: number;
  readonly message?: string;
  readonly error?: string;
  readonly availableStems?: readonly AudioStemRole[];
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const STEM_TO_KEY_FIELD: Readonly<Record<AudioStemRole, keyof SongAudioStems>> = {
  original: 'originalKey',
  vocals: 'vocalsKey',
  accompaniment: 'accompanimentKey',
  drums: 'drumsKey',
  bass: 'bassKey',
};

export class SidecarTranscriptionProvider implements IAudioTranscriptionProvider {
  readonly kind = 'sidecar' as const;
  private readonly baseUrl: string;
  private readonly pollIntervalMs: number;
  private readonly healthTimeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: SidecarClientConfig = {}) {
    const defaultUrl =
      typeof window !== 'undefined' && /^https?:/.test(window.location?.protocol ?? '')
        ? ''
        : DEFAULT_SIDECAR_URL;
    this.baseUrl = normalizeBaseUrl(config.baseUrl ?? defaultUrl);
    this.pollIntervalMs = config.pollIntervalMs ?? 500;
    this.healthTimeoutMs = config.healthTimeoutMs ?? 2000;
    this.fetchFn = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async checkHealth(overrideUrl?: string): Promise<SidecarHealth> {
    const url = normalizeBaseUrl(overrideUrl ?? this.baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.healthTimeoutMs);
    try {
      const res = await this.fetchFn(`${url}/api/ai/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        return { online: false, url, error: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as Record<string, unknown>;
      return {
        online: true,
        url,
        version: typeof data.version === 'string' ? data.version : undefined,
        device: typeof data.device === 'string' ? data.device : undefined,
        cudaAvailable: Boolean(data.cudaAvailable ?? data.cuda_available),
        gpuName: typeof data.gpuName === 'string' ? data.gpuName : undefined,
        capabilities:
          data.capabilities && typeof data.capabilities === 'object'
            ? (data.capabilities as SidecarHealth['capabilities'])
            : undefined,
      };
    } catch (err) {
      return {
        online: false,
        url,
        error: err instanceof Error ? err.message : 'Sidecar unreachable',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async transcribe(
    file: File | Blob,
    options: TranscriptionOptions = {},
    onProgress?: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptionResult> {
    const startMs = Date.now();
    const url = normalizeBaseUrl(options.sidecarUrl ?? this.baseUrl);
    const emit = (stage: TranscriptionStage, percent: number, message: string) => {
      onProgress?.({ stage, percent, message });
    };

    emit('uploading', 5, '正在上传音频到本地 GPU AI 引擎...');

    const form = new FormData();
    const filename =
      'name' in file && typeof file.name === 'string' && file.name
        ? file.name
        : 'upload.wav';
    form.append('file', file, filename);
    if (options.title) form.append('title', options.title);
    if (options.artist) form.append('artist', options.artist);
    if (options.playStyle) form.append('playStyle', options.playStyle);
    form.append('separateStems', String(options.separateStems ?? true));
    form.append('alignLyrics', String(options.alignLyrics ?? false));
    if (options.language) form.append('language', options.language);

    const submitRes = await this.fetchFn(`${url}/api/ai/transcribe`, {
      method: 'POST',
      body: form,
      signal: options.signal,
    });
    if (!submitRes.ok) {
      throw new Error(`Sidecar transcribe request failed: HTTP ${submitRes.status}`);
    }
    const submitData = (await submitRes.json()) as { jobId?: string; job_id?: string };
    const jobId = submitData.jobId ?? submitData.job_id;
    if (!jobId) {
      throw new Error('Sidecar transcribe response missing jobId');
    }

    // Poll job status until done or error
    let availableStems: readonly AudioStemRole[] = [];
    for (let attempt = 0; attempt < 1800; attempt++) {
      const pollRes = await this.fetchFn(`${url}/api/ai/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        signal: options.signal,
      });
      if (!pollRes.ok) {
        throw new Error(`Sidecar job poll failed: HTTP ${pollRes.status}`);
      }
      const status = (await pollRes.json()) as SidecarJobStatusResponse;
      if (status.status === 'error') {
        throw new Error(status.error || 'Sidecar transcription failed');
      }
      if (status.status === 'done') {
        availableStems = status.availableStems ?? [];
        break;
      }
      emit(
        status.stage ?? 'separating_stems',
        Math.min(88, Math.max(10, status.percent ?? 25)),
        status.message ?? '本地 GPU 正在分离音轨与 AI 识谱...'
      );
      await sleepMs(this.pollIntervalMs, options.signal);
    }

    emit('building_song', 90, '正在获取 AI 乐谱结果...');
    const resultRes = await this.fetchFn(
      `${url}/api/ai/jobs/${encodeURIComponent(jobId)}/result`,
      { method: 'GET', signal: options.signal }
    );
    if (!resultRes.ok) {
      throw new Error(`Sidecar result download failed: HTTP ${resultRes.status}`);
    }
    const song = (await resultRes.json()) as UkuSong;

    // Persist original audio + any separated stems into IndexedDB `audioBlobs`
    emit('saving_stems', 94, '正在缓存分轨音频到本地曲库...');
    const stemKeys: Record<string, string> = {};
    const stemsSaved: AudioStemRole[] = [];

    const origKey = await saveSongAudioStem(song.id, 'original', file);
    stemKeys[STEM_TO_KEY_FIELD.original] = origKey;
    stemsSaved.push('original');

    for (const stem of availableStems) {
      if (stem === 'original') continue;
      const stemRes = await this.fetchFn(
        `${url}/api/ai/jobs/${encodeURIComponent(jobId)}/stems/${encodeURIComponent(stem)}`,
        { method: 'GET', signal: options.signal }
      );
      if (!stemRes.ok) continue;
      const blob = await stemRes.blob();
      const key = await saveSongAudioStem(song.id, stem, blob);
      const field = STEM_TO_KEY_FIELD[stem];
      if (field) stemKeys[field] = key;
      stemsSaved.push(stem);
    }

    const finalSong: UkuSong = {
      ...song,
      tracks: {
        ...song.tracks,
        audioStems: {
          ...song.tracks.audioStems,
          ...stemKeys,
        },
      },
    };

    emit('done', 100, 'GPU AI 识谱与分轨完成');
    return {
      song: finalSong,
      engineUsed: 'sidecar',
      stemsSaved,
      elapsedMs: Date.now() - startMs,
    };
  }
}

export class HybridTranscriptionService {
  private readonly sidecar: SidecarTranscriptionProvider;
  private readonly browser: BrowserTranscriptionProvider;

  constructor(
    sidecar?: SidecarTranscriptionProvider,
    browser?: BrowserTranscriptionProvider
  ) {
    this.sidecar = sidecar ?? new SidecarTranscriptionProvider();
    this.browser = browser ?? new BrowserTranscriptionProvider();
  }

  async checkSidecarHealth(overrideUrl?: string): Promise<SidecarHealth> {
    return this.sidecar.checkHealth(overrideUrl);
  }

  async transcribe(
    file: File | Blob,
    options: TranscriptionOptions = {},
    onProgress?: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptionResult> {
    const mode = options.mode ?? 'auto';
    if (mode === 'browser') {
      return this.browser.transcribe(file, options, onProgress);
    }

    const health = await this.sidecar.checkHealth(options.sidecarUrl);
    if (health.online) {
      try {
        return await this.sidecar.transcribe(file, options, onProgress);
      } catch (err) {
        if (mode === 'sidecar') {
          throw err;
        }
        // In 'auto' mode, fall back transparently to browser DSP
      }
    } else if (mode === 'sidecar') {
      throw new Error(
        `Local AI Sidecar is offline (${health.error ?? 'unreachable'}). Start ai-worker or switch to browser mode.`
      );
    }

    return this.browser.transcribe(file, options, onProgress);
  }
}
