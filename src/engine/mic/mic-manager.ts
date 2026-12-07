import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_MIC_CONFIG,
  type ChordDetectionEvent,
  type IMicEngine,
  type MicConfig,
  type MicStatus,
  type StrumOnsetEvent,
  type TunerReading,
} from '../../contracts';
import { computeChroma, SpectralFluxOnsetDetector } from './chroma-dsp';
import { matchChord } from './chord-matcher';
import { analyzeTunerFrame } from './tuner-mpm';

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
  private readonly getSongTimeSec: () => number;

  private expectedChordSymbol: string | null = null;
  private expectedChordTimeSec: number | null = null;

  // Post-onset sustain capture: wait ~30ms past transient, then evaluate sustain frame
  private pendingOnset: {
    songTimeSec: number;
    expectedSymbol: string | null;
    expectedTimeSec: number | null;
    framesToWait: number;
  } | null = null;

  private readonly tunerListeners = new Set<(reading: TunerReading) => void>();
  private readonly onsetListeners = new Set<(event: StrumOnsetEvent) => void>();
  private readonly chordListeners = new Set<(event: ChordDetectionEvent) => void>();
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

  /**
   * Process a 2048-sample PCM frame (also callable directly in tests).
   */
  handlePcmFrame(pcm: Float32Array, sampleRate: number): void {
    const nowMs = performance.now();
    const rawTimeSec = this.getSongTimeSec();
    const compensatedSongTimeSec = Math.max(0, rawTimeSec - this._config.calibrationOffsetMs / 1000);

    // 1. Tuner analysis (only run if tuner listeners are subscribed)
    if (this.tunerListeners.size > 0) {
      const reading = analyzeTunerFrame(pcm, sampleRate, {
        tuning: this._config.tuning,
        timestampMs: nowMs,
      });
      for (const listener of this.tunerListeners) {
        listener(reading);
      }
    }

    // 2. Spectral-flux onset detection (if onset or chord listeners are active)
    if (this.onsetListeners.size > 0 || this.chordListeners.size > 0) {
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
      } else if (this.pendingOnset) {
        this.pendingOnset.framesToWait -= 1;
        if (this.pendingOnset.framesToWait <= 0) {
          const pending = this.pendingOnset;
          this.pendingOnset = null;

          const chroma = computeChroma(pcm, sampleRate);
          const match = matchChord(chroma, pending.expectedSymbol);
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
    }
  }
}

export interface UseMicEngineResult extends IMicEngine {
  readonly latestTuner: TunerReading | null;
  readonly latestChord: ChordDetectionEvent | null;
  readonly latestOnset: StrumOnsetEvent | null;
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

  useEffect(() => {
    const engine = engineRef.current!;
    const unsubState = engine.onStateChange(() => setVersion((v) => v + 1));
    const unsubTuner = engine.onTunerReading((r) => setLatestTuner(r));
    const unsubOnset = engine.onStrumOnset((e) => setLatestOnset(e));
    const unsubChord = engine.onChordDetected((e) => setLatestChord(e));

    return () => {
      unsubState();
      unsubTuner();
      unsubOnset();
      unsubChord();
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

  const onTunerReading = useCallback((listener: (reading: TunerReading) => void) => {
    return engineRef.current!.onTunerReading(listener);
  }, []);

  const onStrumOnset = useCallback((listener: (event: StrumOnsetEvent) => void) => {
    return engineRef.current!.onStrumOnset(listener);
  }, []);

  const onChordDetected = useCallback((listener: (event: ChordDetectionEvent) => void) => {
    return engineRef.current!.onChordDetected(listener);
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
      start,
      stop,
      updateConfig,
      setExpectedChord,
      onTunerReading,
      onStrumOnset,
      onChordDetected,
    }),
    [
      engine.status,
      engine.config,
      engine.errorMessage,
      latestTuner,
      latestChord,
      latestOnset,
      start,
      stop,
      updateConfig,
      setExpectedChord,
      onTunerReading,
      onStrumOnset,
      onChordDetected,
    ]
  );
}
