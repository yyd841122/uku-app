import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_MIC_CONFIG,
  type ChordDetectionEvent,
  type IMicEngine,
  type MicConfig,
  type MicStatus,
  type NoteDetectionEvent,
  type StrumOnsetEvent,
  type TabEvent,
  type TunerReading,
} from '../../contracts';
import { computeChroma, SpectralFluxOnsetDetector } from './chroma-dsp';
import { matchChord } from './chord-matcher';
import { matchPluckedNote } from './note-matcher';
import { analyzeTunerFrame, MedianPitchFilter } from './tuner-mpm';

export interface MicEngineOptions {
  /** Optional supplier returning current song timeline position in seconds. */
  readonly getSongTimeSec?: () => number;
  readonly initialConfig?: Partial<MicConfig>;
}

/**
 * Concrete IMicEngine managing getUserMedia (speaker-first defaults),
 * AudioWorklet (with ScriptProcessorNode fallback), MPM tuner,
 * adaptive spectral-flux onset detection, and guided chord recognition.
 */
export class MicEngine implements IMicEngine {
  private _status: MicStatus = 'idle';
  private _config: MicConfig;
  private _errorMessage: string | null = null;

  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private startGeneration = 0;

  private readonly onsetDetector: SpectralFluxOnsetDetector;
  private readonly tunerFilter = new MedianPitchFilter();
  private readonly getSongTimeSec: () => number;

  private expectedChordSymbol: string | null = null;
  private expectedChordTimeSec: number | null = null;
  private songChords: readonly string[] | null = null;
  private expectedTabEvent: TabEvent | null = null;

  // Post-onset sustain capture: wait ~30ms past transient, then evaluate sustain frame
  private pendingOnset: {
    songTimeSec: number;
    expectedSymbol: string | null;
    expectedTimeSec: number | null;
    framesToWait: number;
  } | null = null;

  // Post-onset pluck capture: 1-hop transient skip for fingerstyle notes
  private pendingNoteOnset: {
    songTimeSec: number;
    expectedTabEvent: TabEvent | null;
    framesToWait: number;
  } | null = null;

  private lastContinuousNoteCheckMs = 0;
  private lastMatchedMidis: readonly number[] = [];
  private sustainGateActive = false;

  private readonly tunerListeners = new Set<(reading: TunerReading) => void>();
  private readonly onsetListeners = new Set<(event: StrumOnsetEvent) => void>();
  private readonly chordListeners = new Set<(event: ChordDetectionEvent) => void>();
  private readonly noteListeners = new Set<(event: NoteDetectionEvent) => void>();
  private readonly stateListeners = new Set<() => void>();

  constructor(options: MicEngineOptions = {}) {
    this._config = { ...DEFAULT_MIC_CONFIG, ...options.initialConfig };
    this.getSongTimeSec = options.getSongTimeSec ?? (() => performance.now() / 1000);
    this.onsetDetector = new SpectralFluxOnsetDetector({
      audioMode: this._config.audioMode,
    });
  }

  get status(): MicStatus {
    return this._status;
  }

  get config(): MicConfig {
    return this._config;
  }

  get errorMessage(): string | null {
    return this._errorMessage;
  }

  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private notifyState(): void {
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  async start(configPatch?: Partial<MicConfig>): Promise<void> {
    if (configPatch) {
      this._config = this.mergeConfig(this._config, configPatch);
      this.onsetDetector.setAudioMode(this._config.audioMode);
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      this._status = 'unsupported';
      this._errorMessage = '当前浏览器不支持麦克风采集，可使用无麦纯跟练模式。';
      this.notifyState();
      return;
    }

    this.stopInternal(false);
    const gen = this.startGeneration;
    this._status = 'requesting';
    this._errorMessage = null;
    this.notifyState();

    let stream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;

    const cleanupLocal = () => {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
        audioCtx = null;
      }
    };

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: this._config.echoCancellation,
          autoGainControl: this._config.autoGainControl,
          noiseSuppression: this._config.noiseSuppression,
        },
      });

      if (gen !== this.startGeneration) {
        cleanupLocal();
        return;
      }

      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

      if (!AudioCtxCtor) {
        cleanupLocal();
        this._status = 'unsupported';
        this._errorMessage = '当前浏览器不支持 Web Audio API。';
        this.notifyState();
        return;
      }

      audioCtx = new AudioCtxCtor();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
        if (gen !== this.startGeneration) {
          cleanupLocal();
          return;
        }
      }

      const source = audioCtx.createMediaStreamSource(stream);
      let workletAttached = false;
      if (audioCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
          await audioCtx.audioWorklet.addModule('/worklets/pcm-capture-processor.js');
          if (gen !== this.startGeneration) {
            source.disconnect();
            cleanupLocal();
            return;
          }
          const worklet = new AudioWorkletNode(audioCtx, 'pcm-capture-processor', {
            processorOptions: { frameSize: 2048, hopSize: 1024 },
          });
          const activeCtx = audioCtx;
          worklet.port.onmessage = (event: MessageEvent) => {
            const data = event.data as { type?: string; pcm?: Float32Array; sampleRate?: number };
            if (data?.type === 'pcm-frame' && data.pcm instanceof Float32Array) {
              this.handlePcmFrame(data.pcm, data.sampleRate ?? activeCtx.sampleRate);
            }
          };
          source.connect(worklet);
          // Connect to silent destination gain=0 so some browsers keep AudioWorklet active
          const silentGain = audioCtx.createGain();
          silentGain.gain.value = 0;
          worklet.connect(silentGain);
          silentGain.connect(audioCtx.destination);
          this.workletNode = worklet;
          workletAttached = true;
        } catch {
          if (gen !== this.startGeneration) {
            source.disconnect();
            cleanupLocal();
            return;
          }
          workletAttached = false;
        }
      }

      if (gen !== this.startGeneration) {
        source.disconnect();
        cleanupLocal();
        return;
      }

      this.mediaStream = stream;
      this.audioContext = audioCtx;
      this.sourceNode = source;
      this.onsetDetector.reset();
      this.tunerFilter.reset();

      if (!workletAttached) {
        // Graceful fallback for older browsers or test environments without AudioWorklet
        const activeCtx = audioCtx;
        const processor = activeCtx.createScriptProcessor(2048, 1, 1);
        processor.onaudioprocess = (e: AudioProcessingEvent) => {
          const input = e.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);
          this.handlePcmFrame(copy, activeCtx.sampleRate);
        };
        source.connect(processor);
        const silentGain = activeCtx.createGain();
        silentGain.gain.value = 0;
        processor.connect(silentGain);
        silentGain.connect(activeCtx.destination);
        this.fallbackProcessor = processor;
      }

      this._status = 'active';
      this._errorMessage = null;
      this.notifyState();
    } catch (err) {
      cleanupLocal();
      if (gen !== this.startGeneration) {
        return;
      }
      const domErr = err as { name?: string; message?: string };
      if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
        this._status = 'denied';
        this._errorMessage = '麦克风权限未授予，可在浏览器地址栏开启权限，或切换无麦纯跟练模式。';
      } else {
        this._status = 'error';
        this._errorMessage = domErr?.message ?? '麦克风启动失败。';
      }
      this.stopInternal(false);
      this.notifyState();
    }
  }

  stop(): void {
    this.stopInternal(true);
  }

  private stopInternal(resetStatus: boolean): void {
    this.startGeneration += 1;
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.fallbackProcessor) {
      this.fallbackProcessor.onaudioprocess = null;
      this.fallbackProcessor.disconnect();
      this.fallbackProcessor = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    this.pendingOnset = null;
    this.pendingNoteOnset = null;
    this.lastContinuousNoteCheckMs = 0;
    this.lastMatchedMidis = [];
    this.sustainGateActive = false;
    this.tunerFilter.reset();
    if (resetStatus) {
      this._status = 'idle';
      this.notifyState();
    }
  }

  async updateConfig(patch: Partial<MicConfig>): Promise<void> {
    const prev = this._config;
    const next = this.mergeConfig(prev, patch);
    this._config = next;
    this.onsetDetector.setAudioMode(next.audioMode);
    if (prev.tuning !== next.tuning || prev.a4Hz !== next.a4Hz) {
      this.tunerFilter.reset();
    }
    this.notifyState();

    const needsRestart =
      this._status === 'active' &&
      (prev.echoCancellation !== next.echoCancellation ||
        prev.autoGainControl !== next.autoGainControl ||
        prev.noiseSuppression !== next.noiseSuppression);

    if (needsRestart) {
      await this.start();
    }
  }

  private mergeConfig(base: MicConfig, patch: Partial<MicConfig>): MicConfig {
    const next: MicConfig = { ...base, ...patch };
    // Switching audioMode automatically aligns echoCancellation unless explicitly overridden
    if (patch.audioMode !== undefined && patch.echoCancellation === undefined) {
      return {
        ...next,
        echoCancellation: patch.audioMode === 'speaker',
      };
    }
    return next;
  }

  setExpectedChord(symbol: string | null, expectedTimeSec?: number): void {
    this.expectedChordSymbol = symbol;
    this.expectedChordTimeSec = expectedTimeSec ?? null;
  }

  setSongChords(symbols: readonly string[] | null): void {
    if (!symbols || symbols.length === 0) {
      this.songChords = null;
      return;
    }
    const dedup = Array.from(
      new Set(symbols.map((s) => s.trim()).filter((s) => s.length > 0))
    );
    this.songChords = dedup.length > 0 ? dedup : null;
  }

  setExpectedTabEvent(event: TabEvent | null): void {
    const prevId = this.expectedTabEvent?.id ?? null;
    const nextId = event?.id ?? null;
    this.expectedTabEvent = event;

    if (!event) {
      this.sustainGateActive = false;
      return;
    }

    if (nextId !== prevId) {
      const nextMidis = event.notes
        .filter((n) => n.fret >= 0 && n.midi > 0)
        .map((n) => n.midi);
      const overlapsRecentMatch =
        this.lastMatchedMidis.length > 0 &&
        nextMidis.some((m) => this.lastMatchedMidis.includes(m));
      this.sustainGateActive = overlapsRecentMatch;
    }
  }

  onTunerReading(listener: (reading: TunerReading) => void): () => void {
    this.tunerListeners.add(listener);
    return () => this.tunerListeners.delete(listener);
  }

  onStrumOnset(listener: (event: StrumOnsetEvent) => void): () => void {
    this.onsetListeners.add(listener);
    return () => this.onsetListeners.delete(listener);
  }

  onChordDetected(listener: (event: ChordDetectionEvent) => void): () => void {
    this.chordListeners.add(listener);
    return () => this.chordListeners.delete(listener);
  }

  onNoteDetected(listener: (event: NoteDetectionEvent) => void): () => void {
    this.noteListeners.add(listener);
    return () => this.noteListeners.delete(listener);
  }

  /**
   * Process a 2048-sample PCM frame (also callable directly in tests).
   */
  handlePcmFrame(pcm: Float32Array, sampleRate: number): void {
    const nowMs = performance.now();
    const rawTimeSec = this.getSongTimeSec();
    const compensatedSongTimeSec = Math.max(0, rawTimeSec - this._config.calibrationOffsetMs / 1000);

    // 1. Tuner analysis (only run if tuner listeners are subscribed)
    if (this.tunerListeners.size > 0) {
      const rawReading = analyzeTunerFrame(pcm, sampleRate, {
        tuning: this._config.tuning,
        a4Hz: this._config.a4Hz,
        timestampMs: nowMs,
      });
      if (rawReading.frequencyHz <= 0) {
        this.tunerFilter.pushAndGet(rawReading, {
          tuning: this._config.tuning,
          a4Hz: this._config.a4Hz,
        });
        for (const listener of this.tunerListeners) {
          listener(rawReading);
        }
      } else {
        const smoothed = this.tunerFilter.pushAndGet(rawReading, {
          tuning: this._config.tuning,
          a4Hz: this._config.a4Hz,
        });
        if (smoothed) {
          for (const listener of this.tunerListeners) {
            listener(smoothed);
          }
        }
      }
    }

    // 2. Spectral-flux onset detection (if onset, chord, or note listeners are active)
    if (
      this.onsetListeners.size > 0 ||
      this.chordListeners.size > 0 ||
      this.noteListeners.size > 0
    ) {
      const onsetCheck = this.onsetDetector.processFrame(pcm, sampleRate, nowMs);
      if (onsetCheck.isOnset) {
        const onsetEvent: StrumOnsetEvent = {
          songTimeSec: compensatedSongTimeSec,
          rawTimeSec,
          fluxStrength: Math.round(onsetCheck.flux * 1000) / 1000,
          rms: Math.round(onsetCheck.rms * 10000) / 10000,
        };
        for (const listener of this.onsetListeners) {
          listener(onsetEvent);
        }

        if (this.chordListeners.size > 0) {
          // Wait 2 hop frames (~42ms) to skip initial pick/finger transient before chroma extraction
          this.pendingOnset = {
            songTimeSec: compensatedSongTimeSec,
            expectedSymbol: this.expectedChordSymbol,
            expectedTimeSec: this.expectedChordTimeSec,
            framesToWait: 2,
          };
        }

        if (this.noteListeners.size > 0) {
          // Fresh onset clears any repeated-pitch sustain gate immediately
          this.sustainGateActive = false;
          // Wait 1 hop frame (~21ms) past pluck transient for crisp MPM pitch lock
          this.pendingNoteOnset = {
            songTimeSec: compensatedSongTimeSec,
            expectedTabEvent: this.expectedTabEvent,
            framesToWait: 1,
          };
        }
      } else {
        // Release repeated-pitch sustain gate once string energy decays below threshold
        if (this.sustainGateActive) {
          const minRms = this._config.audioMode === 'speaker' ? 0.008 : 0.005;
          if (onsetCheck.rms < minRms) {
            this.sustainGateActive = false;
            this.lastMatchedMidis = [];
          }
        }
        if (this.pendingOnset) {
          this.pendingOnset.framesToWait -= 1;
          if (this.pendingOnset.framesToWait <= 0) {
            const pending = this.pendingOnset;
            this.pendingOnset = null;

            const chroma = computeChroma(pcm, sampleRate);
            const match = matchChord(chroma, pending.expectedSymbol, 0.55, {
              allowedSymbols: this.songChords,
            });
            const timingOffsetMs =
              pending.expectedTimeSec !== null
                ? Math.round((pending.songTimeSec - pending.expectedTimeSec) * 1000)
                : 0;

            const chordEvent: ChordDetectionEvent = {
              songTimeSec: pending.songTimeSec,
              detectedSymbol: match.detectedSymbol,
              expectedSymbol: pending.expectedSymbol,
              confidence: match.confidence,
              chroma: Array.from(chroma),
              isMatch: match.isMatch,
              timingOffsetMs,
            };

            for (const listener of this.chordListeners) {
              listener(chordEvent);
            }
          }
        }

        if (this.pendingNoteOnset) {
          this.pendingNoteOnset.framesToWait -= 1;
          if (this.pendingNoteOnset.framesToWait <= 0) {
            const pending = this.pendingNoteOnset;
            this.pendingNoteOnset = null;
            this.emitPluckedNoteDetection(
              pcm,
              sampleRate,
              pending.songTimeSec,
              pending.expectedTabEvent,
              false
            );
            this.lastContinuousNoteCheckMs = nowMs;
          }
        }
      }

      // 3. Throttled continuous pitch detection (~120ms) when an expected TabEvent is set
      //    (enables Wait-for-Note step mode even on soft fingerstyle plucks)
      if (
        this.noteListeners.size > 0 &&
        this.expectedTabEvent !== null &&
        !this.pendingNoteOnset &&
        nowMs - this.lastContinuousNoteCheckMs >= 120
      ) {
        this.lastContinuousNoteCheckMs = nowMs;
        this.emitPluckedNoteDetection(
          pcm,
          sampleRate,
          compensatedSongTimeSec,
          this.expectedTabEvent,
          true
        );
      }
    }
  }

  private emitPluckedNoteDetection(
    pcm: Float32Array,
    sampleRate: number,
    songTimeSec: number,
    tabEvent: TabEvent | null,
    isContinuousPoll: boolean
  ): void {
    const expectedMidis = tabEvent
      ? tabEvent.notes.filter((n) => n.fret >= 0 && n.midi > 0).map((n) => n.midi)
      : [];

    const match = matchPluckedNote(pcm, sampleRate, expectedMidis, {
      audioMode: this._config.audioMode,
      tuning: this._config.tuning,
    });

    if (isContinuousPoll && this.sustainGateActive) {
      if (match.isMatch) {
        // Still ringing from previous identical note: suppress until decay or fresh onset
        return;
      }
      // Pitch lost or changed away from sustained note: release gate
      this.sustainGateActive = false;
      this.lastMatchedMidis = [];
    }

    if (match.detectedMidi === null && !match.isMatch) {
      return;
    }

    if (match.isMatch) {
      const matchedSet = new Set<number>(expectedMidis);
      if (match.detectedMidi !== null) {
        matchedSet.add(match.detectedMidi);
      }
      this.lastMatchedMidis = Array.from(matchedSet);
    }

    const timingOffsetMs = tabEvent
      ? Math.round((songTimeSec - tabEvent.timeSec) * 1000)
      : 0;

    const noteEvent: NoteDetectionEvent = {
      songTimeSec,
      detectedMidi: match.detectedMidi,
      detectedNoteName: match.detectedNoteName,
      expectedMidis,
      frequencyHz: match.frequencyHz,
      clarity: match.clarity,
      isMatch: match.isMatch,
      timingOffsetMs,
      centsOffset: match.centsOffset,
    };

    for (const listener of this.noteListeners) {
      listener(noteEvent);
    }
  }
}

export interface UseMicEngineResult extends IMicEngine {
  readonly latestTuner: TunerReading | null;
  readonly latestChord: ChordDetectionEvent | null;
  readonly latestOnset: StrumOnsetEvent | null;
  readonly latestNote: NoteDetectionEvent | null;
}

/**
 * React Hook wrapping MicEngine with reactive state and automatic cleanup.
 */
export function useMicEngine(options: MicEngineOptions = {}): UseMicEngineResult {
  const getSongTimeRef = useRef(options.getSongTimeSec);
  getSongTimeRef.current = options.getSongTimeSec;

  const engineRef = useRef<MicEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new MicEngine({
      getSongTimeSec: () =>
        getSongTimeRef.current ? getSongTimeRef.current() : performance.now() / 1000,
      initialConfig: options.initialConfig,
    });
  }

  const [, setVersion] = useState(0);
  const [latestTuner, setLatestTuner] = useState<TunerReading | null>(null);
  const [latestChord, setLatestChord] = useState<ChordDetectionEvent | null>(null);
  const [latestOnset, setLatestOnset] = useState<StrumOnsetEvent | null>(null);
  const [latestNote, setLatestNote] = useState<NoteDetectionEvent | null>(null);

  useEffect(() => {
    const engine = engineRef.current!;
    const unsubState = engine.onStateChange(() => setVersion((v) => v + 1));
    const unsubTuner = engine.onTunerReading((r) => setLatestTuner(r));
    const unsubOnset = engine.onStrumOnset((e) => setLatestOnset(e));
    const unsubChord = engine.onChordDetected((e) => setLatestChord(e));
    const unsubNote = engine.onNoteDetected((e) => setLatestNote(e));

    return () => {
      unsubState();
      unsubTuner();
      unsubOnset();
      unsubChord();
      unsubNote();
      engine.stop();
    };
  }, []);

  const start = useCallback(async (cfg?: Partial<MicConfig>) => {
    await engineRef.current!.start(cfg);
  }, []);

  const stop = useCallback(() => {
    engineRef.current!.stop();
  }, []);

  const updateConfig = useCallback(async (patch: Partial<MicConfig>) => {
    await engineRef.current!.updateConfig(patch);
  }, []);

  const setExpectedChord = useCallback((symbol: string | null, expectedTimeSec?: number) => {
    engineRef.current!.setExpectedChord(symbol, expectedTimeSec);
  }, []);

  const setSongChords = useCallback((symbols: readonly string[] | null) => {
    engineRef.current!.setSongChords(symbols);
  }, []);

  const setExpectedTabEvent = useCallback((event: TabEvent | null) => {
    engineRef.current!.setExpectedTabEvent(event);
  }, []);

  const onTunerReading = useCallback((listener: (reading: TunerReading) => void) => {
    return engineRef.current!.onTunerReading(listener);
  }, []);

  const onStrumOnset = useCallback((listener: (event: StrumOnsetEvent) => void) => {
    return engineRef.current!.onStrumOnset(listener);
  }, []);

  const onChordDetected = useCallback((listener: (event: ChordDetectionEvent) => void) => {
    return engineRef.current!.onChordDetected(listener);
  }, []);

  const onNoteDetected = useCallback((listener: (event: NoteDetectionEvent) => void) => {
    return engineRef.current!.onNoteDetected(listener);
  }, []);

  const engine = engineRef.current;

  return useMemo<UseMicEngineResult>(
    () => ({
      status: engine.status,
      config: engine.config,
      errorMessage: engine.errorMessage,
      latestTuner,
      latestChord,
      latestOnset,
      latestNote,
      start,
      stop,
      updateConfig,
      setExpectedChord,
      setSongChords,
      setExpectedTabEvent,
      onTunerReading,
      onStrumOnset,
      onChordDetected,
      onNoteDetected,
    }),
    [
      engine.status,
      engine.config,
      engine.errorMessage,
      latestTuner,
      latestChord,
      latestOnset,
      latestNote,
      start,
      stop,
      updateConfig,
      setExpectedChord,
      setSongChords,
      setExpectedTabEvent,
      onTunerReading,
      onStrumOnset,
      onChordDetected,
      onNoteDetected,
    ]
  );
}
