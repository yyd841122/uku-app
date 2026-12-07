import { describe, expect, it, vi } from 'vitest';
import type { TranscriptionProgress, UkuSong } from '../../contracts';
import { getChordVoicingById } from '../../data/chords-db';
import {
  createTabEngraving,
  deriveJianpuEntries,
} from '../../engine/renderer/tab-engraving';
import {
  BrowserTranscriptionProvider,
  HybridTranscriptionService,
  SidecarTranscriptionProvider,
  suggestUkuleleCapo,
  transcribePcmToUkuSong,
} from '../../engine/transcription';
import {
  deleteCustomSong,
  deleteSongAudioStems,
  getAllSongAudioStems,
  getCustomSongs,
  getSongAudioStem,
  saveCustomSong,
  saveSongAudioStem,
} from '../../storage/practice-db';

function synthesizeChordPcm(bpm = 100, sampleRate = 22050): Float32Array {
  const secPerBeat = 60 / bpm;
  // 4 bars: C -> G -> Am -> F (4 beats per chord)
  const progression: readonly (readonly number[])[] = [
    [60, 64, 67, 72], // C
    [67, 71, 74, 62], // G
    [69, 60, 64, 72], // Am
    [65, 69, 60, 72], // F
  ];
  const totalBeats = progression.length * 4;
  const totalSamples = Math.round(totalBeats * secPerBeat * sampleRate);
  const pcm = new Float32Array(totalSamples);

  for (let bar = 0; bar < progression.length; bar++) {
    const midis = progression[bar]!;
    const freqs = midis.map((m) => 440 * Math.pow(2, (m - 69) / 12));
    for (let beatInBar = 0; beatInBar < 4; beatInBar++) {
      const beatIdx = bar * 4 + beatInBar;
      const start = Math.round(beatIdx * secPerBeat * sampleRate);
      const end = Math.min(totalSamples, Math.round((beatIdx + 1) * secPerBeat * sampleRate));
      for (let i = start; i < end; i++) {
        const tLocal = (i - start) / sampleRate;
        const env = Math.exp(-tLocal * 5.2) * Math.min(1, tLocal / 0.008);
        let s = 0;
        for (const f of freqs) {
          s += Math.sin(2 * Math.PI * f * (i / sampleRate));
        }
        pcm[i] = (s / freqs.length) * env * 0.75;
      }
    }
  }
  return pcm;
}

describe('V2.0 Track A — Browser DSP Transcriber, Sidecar Client, Hybrid Service & IndexedDB v2', () => {
  describe('Browser DSP transcribePcmToUkuSong', () => {
    it('recovers 100 +/- 3 BPM, >= 75% target chords (C -> G -> Am -> F), and emits a schema-valid UkuSong', () => {
      const sampleRate = 22050;
      const pcm = synthesizeChordPcm(100, sampleRate);
      const song = transcribePcmToUkuSong(pcm, sampleRate, {
        title: 'Synthetic Pop Loop',
        artist: 'DSP Bench',
        playStyle: 'strum',
      });

      expect(song.meta.source).toBe('audio-ai');
      expect(song.meta.title).toBe('Synthetic Pop Loop');
      expect(song.meta.bpm).toBeGreaterThanOrEqual(97);
      expect(song.meta.bpm).toBeLessThanOrEqual(103);
      expect(song.meta.key).toBeTruthy();
      expect(song.aiMeta).toMatchObject({
        engine: 'browser',
        stemsSeparated: false,
        lyricsAligned: false,
      });

      expect(song.sections.length).toBeGreaterThanOrEqual(1);
      expect(song.beatGrid.length).toBeGreaterThanOrEqual(16);
      expect(song.chords.length).toBeGreaterThanOrEqual(4);
      expect(song.tabEvents && song.tabEvents.length).toBeGreaterThan(0);
      expect(song.tracks.ukuleleRefNotes.length).toBeGreaterThan(0);

      for (const ch of song.chords) {
        expect(getChordVoicingById(ch.voicingId)).toBeDefined();
      }

      // Check >= 75% (at least 3 of 4) target chords detected
      const detected = new Set(song.chords.map((c) => c.symbol));
      const targets = ['C', 'G', 'Am', 'F'];
      const hits = targets.filter((t) => detected.has(t)).length;
      expect(hits).toBeGreaterThanOrEqual(3);

      // Engraving + Jianpu invariants
      const eng = createTabEngraving(song, song.tabEvents!, { pixelsPerSec: 150, zoom: 1 });
      expect(eng.measures.length).toBeGreaterThanOrEqual(4);
      const jianpu = deriveJianpuEntries(song, song.tabEvents!);
      expect(jianpu.length).toBe(song.tabEvents!.length);
    });

    it('suggests capo 0 for open-chord keys and capo 1 for Db/Ab/Bbm/F# progressions', () => {
      expect(suggestUkuleleCapo(['C', 'G', 'Am', 'F'])).toBe(0);
      expect(suggestUkuleleCapo(['Db', 'Ab', 'Bbm', 'F#'])).toBe(1);
    });
  });

  describe('SidecarTranscriptionProvider & HybridTranscriptionService', () => {
    it('runs full mocked Sidecar job lifecycle and persists downloaded stem Blobs into IndexedDB', async () => {
      const sampleRate = 22050;
      const sampleSong = transcribePcmToUkuSong(synthesizeChordPcm(100, sampleRate), sampleRate, {
        title: 'Sidecar Track',
      });
      const sidecarSong: UkuSong = {
        ...sampleSong,
        id: 'sidecar-test-song-1',
        aiMeta: {
          engine: 'sidecar',
          stemsSeparated: true,
          lyricsAligned: false,
          suggestedCapo: 0,
          enginesUsed: ['htdemucs', 'dsp-onset-bpm', 'viterbi-chords'],
        },
      };

      let pollCount = 0;
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/ai/health')) {
          return new Response(
            JSON.stringify({
              status: 'ok',
              version: '2.0.0',
              device: 'cuda',
              cudaAvailable: true,
              gpuName: 'NVIDIA GeForce RTX 4060 Ti',
              capabilities: { htdemucs: true, beatThis: true, basicPitch: true, fasterWhisper: true },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.endsWith('/api/ai/transcribe')) {
          return new Response(JSON.stringify({ jobId: 'job-mock-001' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/api/ai/jobs/job-mock-001')) {
          pollCount += 1;
          if (pollCount === 1) {
            return new Response(
              JSON.stringify({
                jobId: 'job-mock-001',
                status: 'running',
                stage: 'separating_stems',
                percent: 40,
                message: 'Separating stems',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({
              jobId: 'job-mock-001',
              status: 'done',
              stage: 'done',
              percent: 100,
              availableStems: ['vocals', 'accompaniment', 'drums', 'bass'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.endsWith('/api/ai/jobs/job-mock-001/result')) {
          return new Response(JSON.stringify(sidecarSong), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/ai/jobs/job-mock-001/stems/')) {
          return new Response(new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }), {
            status: 200,
            headers: { 'Content-Type': 'audio/wav' },
          });
        }
        return new Response('Not Found', { status: 404 });
      }) as unknown as typeof fetch;

      const sidecar = new SidecarTranscriptionProvider({
        baseUrl: 'http://127.0.0.1:8787',
        pollIntervalMs: 5,
        fetchImpl: mockFetch,
      });
      const hybrid = new HybridTranscriptionService(sidecar);

      const health = await hybrid.checkSidecarHealth();
      expect(health.online).toBe(true);
      expect(health.cudaAvailable).toBe(true);

      const progressEvents: TranscriptionProgress[] = [];
      const uploadBlob = new Blob([new Uint8Array([9, 8, 7, 6])], { type: 'audio/wav' });
      const res = await hybrid.transcribe(
        uploadBlob,
        { mode: 'auto', title: 'Sidecar Track', separateStems: true },
        (p) => progressEvents.push(p)
      );

      expect(res.engineUsed).toBe('sidecar');
      expect(res.song.id).toBe('sidecar-test-song-1');
      expect(res.stemsSaved).toEqual(['original', 'vocals', 'accompaniment', 'drums', 'bass']);
      expect(res.song.tracks.audioStems?.vocalsKey).toBe('sidecar-test-song-1:vocals');
      expect(res.song.tracks.audioStems?.accompanimentKey).toBe('sidecar-test-song-1:accompaniment');
      expect(progressEvents.some((p) => p.stage === 'done')).toBe(true);

      // Verify stems persisted in storage
      const savedStems = await getAllSongAudioStems('sidecar-test-song-1');
      expect(Object.keys(savedStems).sort()).toEqual([
        'accompaniment',
        'bass',
        'drums',
        'original',
        'vocals',
      ]);

      await deleteSongAudioStems('sidecar-test-song-1');
    });

    it('falls back transparently to BrowserTranscriptionProvider when sidecar is unreachable', async () => {
      const offlineFetch = vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch;

      const sidecar = new SidecarTranscriptionProvider({
        baseUrl: 'http://127.0.0.1:18787',
        healthTimeoutMs: 100,
        fetchImpl: offlineFetch,
      });

      const pcm = synthesizeChordPcm(100, 22050);
      const fakeBrowser = new BrowserTranscriptionProvider();
      const fakeSong = transcribePcmToUkuSong(pcm, 22050, { title: 'Fallback Song' });
      vi.spyOn(fakeBrowser, 'transcribe').mockResolvedValue({
        song: fakeSong,
        engineUsed: 'browser',
        stemsSaved: ['original'],
        elapsedMs: 12,
      });

      const hybrid = new HybridTranscriptionService(sidecar, fakeBrowser);
      const result = await hybrid.transcribe(new Blob([new Uint8Array([1, 2])]), {
        mode: 'auto',
        title: 'Fallback Song',
      });

      expect(result.engineUsed).toBe('browser');
      expect(result.song.meta.title).toBe('Fallback Song');
    });
  });

  describe('IndexedDB v2 audioBlobs CRUD & cascade deletion', () => {
    it('saves, reads, lists, and cascade-deletes audioBlobs when deleting a custom song', async () => {
      const songId = 'v2-cascade-test-song';
      const song = transcribePcmToUkuSong(synthesizeChordPcm(100, 22050), 22050, {
        title: 'Cascade Test',
      });
      const customSong: UkuSong = { ...song, id: songId };

      await saveCustomSong(customSong);
      const origBlob = new Blob([new Uint8Array([10, 20, 30])], { type: 'audio/wav' });
      const vocalBlob = new Blob([new Uint8Array([40, 50, 60])], { type: 'audio/wav' });

      const k1 = await saveSongAudioStem(songId, 'original', origBlob);
      const k2 = await saveSongAudioStem(songId, 'vocals', vocalBlob);
      expect(k1).toBe(`${songId}:original`);
      expect(k2).toBe(`${songId}:vocals`);

      const fetchedOrig = await getSongAudioStem(songId, 'original');
      expect(fetchedOrig).not.toBeNull();
      expect(fetchedOrig!.size).toBe(3);

      const all = await getAllSongAudioStems(songId);
      expect(Object.keys(all).sort()).toEqual(['original', 'vocals']);

      // Cascade delete via deleteCustomSong
      await deleteCustomSong(songId);
      const remainingSongs = await getCustomSongs();
      expect(remainingSongs.some((s) => s.id === songId)).toBe(false);
      expect(await getSongAudioStem(songId, 'original')).toBeNull();
      expect(await getSongAudioStem(songId, 'vocals')).toBeNull();
      expect(await getAllSongAudioStems(songId)).toEqual({});
    });
  });
});
