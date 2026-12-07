/**
 * Multi-Stem Audio Player for V2.0 AI-Separated Ukulele Play-Along.
 *
 * Plays up to 5 IndexedDB Blob stems (`original`, `vocals`, `accompaniment`,
 * `drums`, `bass`) in tight sync with `MasterClock`:
 * - Pitch-preserved time stretching (`preservesPitch = true` + webkit/moz compat)
 *   across 0.5x–1.25x playback speeds.
 * - Routes through Web Audio `GainNode`s when AudioContext supports
 *   `createMediaElementSource`, with transparent fallback to `HTMLAudioElement.volume`/`muted`.
 * - 40ms drift correction & seamless A-B loop wraparound in `syncTick()`.
 * - Deterministic `URL.revokeObjectURL` cleanup on reload and `dispose()`.
 */

import {
  DEFAULT_MIXER_STATE,
  type AudioStemRole,
  type MixerState,
} from '../../contracts';

export interface StemMediaElement {
  src: string;
  currentTime: number;
  playbackRate: number;
  volume: number;
  muted: boolean;
  preload: string;
  paused?: boolean;
  preservesPitch?: boolean;
  webkitPreservesPitch?: boolean;
  mozPreservesPitch?: boolean;
  play(): Promise<void> | void;
  pause(): void;
  load?(): void;
}

export interface MultiStemPlayerOptions {
  readonly audioContext?: AudioContext | null;
  readonly createAudioElement?: () => StemMediaElement;
  readonly createObjectURL?: (blob: Blob) => string;
  readonly revokeObjectURL?: (url: string) => void;
  /** Maximum tolerated drift in seconds before snapping stem currentTime (default 0.04s). */
  readonly driftThresholdSec?: number;
}

interface LoadedStemTrack {
  readonly role: AudioStemRole;
  readonly url: string;
  readonly element: StemMediaElement;
  readonly sourceNode?: MediaElementAudioSourceNode;
  readonly gainNode?: GainNode;
}

const DEFAULT_DRIFT_THRESHOLD_SEC = 0.04;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function applyPitchPreservation(el: StemMediaElement): void {
  el.preservesPitch = true;
  el.webkitPreservesPitch = true;
  el.mozPreservesPitch = true;
}

function resolveStemGain(role: AudioStemRole, mixer: MixerState): number {
  switch (role) {
    case 'original':
      return mixer.originalEnabled ? clamp(mixer.originalVolume, 0, 1) : 0;
    case 'vocals':
      return (mixer.vocalsEnabled ?? true)
        ? clamp(mixer.vocalsVolume ?? 0.85, 0, 1)
        : 0;
    case 'accompaniment':
      return mixer.accompanimentEnabled ? clamp(mixer.accompanimentVolume, 0, 1) : 0;
    case 'drums':
      return (mixer.drumsEnabled ?? true)
        ? clamp(mixer.drumsVolume ?? 0.8, 0, 1)
        : 0;
    case 'bass':
      return (mixer.bassEnabled ?? true)
        ? clamp(mixer.bassVolume ?? 0.8, 0, 1)
        : 0;
  }
}

export class MultiStemAudioPlayer {
  private readonly tracks = new Map<AudioStemRole, LoadedStemTrack>();
  private readonly createAudioElement: () => StemMediaElement;
  private readonly createObjectURLFn: (blob: Blob) => string;
  private readonly revokeObjectURLFn: (url: string) => void;
  private readonly driftThresholdSec: number;
  private audioContext: AudioContext | null;
  private mixer: MixerState = { ...DEFAULT_MIXER_STATE };
  private playbackRate = 1.0;
  private isPlaying = false;

  constructor(options: MultiStemPlayerOptions = {}) {
    this.audioContext = options.audioContext ?? null;
    this.driftThresholdSec =
      options.driftThresholdSec ?? DEFAULT_DRIFT_THRESHOLD_SEC;
    this.createAudioElement =
      options.createAudioElement ??
      (() => {
        const audio = new Audio();
        return audio as unknown as StemMediaElement;
      });
    this.createObjectURLFn =
      options.createObjectURL ??
      ((blob: Blob) => URL.createObjectURL(blob));
    this.revokeObjectURLFn =
      options.revokeObjectURL ??
      ((url: string) => URL.revokeObjectURL(url));
  }

  /** Attach or update the AudioContext (safe to call before loadFromStems). */
  setAudioContext(ctx: AudioContext | null): void {
    this.audioContext = ctx;
  }

  /**
   * Loads a map of IndexedDB stem blobs, revoking any previously held ObjectURLs.
   */
  loadFromStems(stems: Partial<Record<AudioStemRole, Blob>>): void {
    this.dispose();

    const entries = Object.entries(stems) as Array<[AudioStemRole, Blob | undefined]>;
    for (const [role, blob] of entries) {
      if (!blob) continue;

      const url = this.createObjectURLFn(blob);
      const element = this.createAudioElement();
      element.preload = 'auto';
      element.src = url;
      element.playbackRate = this.playbackRate;
      applyPitchPreservation(element);

      let sourceNode: MediaElementAudioSourceNode | undefined;
      let gainNode: GainNode | undefined;

      if (
        this.audioContext &&
        typeof this.audioContext.createMediaElementSource === 'function' &&
        typeof this.audioContext.createGain === 'function' &&
        typeof HTMLMediaElement !== 'undefined' &&
        element instanceof HTMLMediaElement
      ) {
        try {
          sourceNode = this.audioContext.createMediaElementSource(element);
          gainNode = this.audioContext.createGain();
          sourceNode.connect(gainNode);
          gainNode.connect(this.audioContext.destination);
        } catch {
          // Fallback transparently to HTMLAudioElement.volume/muted
          sourceNode = undefined;
          gainNode = undefined;
        }
      }

      this.tracks.set(role, {
        role,
        url,
        element,
        sourceNode,
        gainNode,
      });
    }

    this.applyMixer(this.mixer);
  }

  hasStems(): boolean {
    return this.tracks.size > 0;
  }

  getLoadedRoles(): AudioStemRole[] {
    return Array.from(this.tracks.keys());
  }

  getTrackCount(): number {
    return this.tracks.size;
  }

  /**
   * Starts all loaded stems aligned to `startSec` at `rate` (with preservesPitch).
   */
  async play(startSec: number, rate: number = this.playbackRate): Promise<void> {
    this.isPlaying = true;
    this.setPlaybackRate(rate);
    const safeStart = Math.max(0, startSec);

    const playPromises: Promise<void>[] = [];
    for (const track of this.tracks.values()) {
      track.element.currentTime = safeStart;
      applyPitchPreservation(track.element);
      try {
        const res = track.element.play();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          playPromises.push((res as Promise<void>).catch(() => undefined));
        }
      } catch {
        // Ignore autoplay or jsdom stub errors
      }
    }

    if (playPromises.length > 0) {
      await Promise.all(playPromises);
    }
  }

  pause(): void {
    this.isPlaying = false;
    for (const track of this.tracks.values()) {
      try {
        track.element.pause();
      } catch {
        // Ignore stub errors
      }
    }
  }

  stop(): void {
    this.isPlaying = false;
    for (const track of this.tracks.values()) {
      try {
        track.element.pause();
      } catch {
        // Ignore stub errors
      }
      track.element.currentTime = 0;
    }
  }

  seek(timeSec: number): void {
    const safe = Math.max(0, timeSec);
    for (const track of this.tracks.values()) {
      track.element.currentTime = safe;
    }
  }

  setPlaybackRate(rate: number): void {
    const clamped = clamp(rate, 0.5, 1.25);
    this.playbackRate = clamped;
    for (const track of this.tracks.values()) {
      track.element.playbackRate = clamped;
      applyPitchPreservation(track.element);
    }
  }

  applyMixer(mixerState: MixerState): void {
    this.mixer = { ...mixerState };
    for (const track of this.tracks.values()) {
      const gain = resolveStemGain(track.role, this.mixer);
      if (track.gainNode) {
        if (
          this.audioContext &&
          typeof track.gainNode.gain.setValueAtTime === 'function'
        ) {
          track.gainNode.gain.setValueAtTime(gain, this.audioContext.currentTime);
        } else {
          track.gainNode.gain.value = gain;
        }
        // Keep media element unmuted at full level so GainNode controls amplitude
        track.element.muted = false;
        track.element.volume = 1;
      } else {
        track.element.volume = gain;
        track.element.muted = gain <= 0.0001;
      }
    }
  }

  /**
   * Keeps all stems locked to `MasterClock` (40ms drift correction & seamless A-B loop wrap).
   */
  syncTick(masterTimeSec: number): void {
    if (!this.isPlaying || this.tracks.size === 0) return;
    const target = Math.max(0, masterTimeSec);
    for (const track of this.tracks.values()) {
      const drift = Math.abs(track.element.currentTime - target);
      if (drift > this.driftThresholdSec) {
        track.element.currentTime = target;
      }
    }
  }

  /**
   * Stops playback, disconnects Web Audio nodes, and revokes all created ObjectURLs.
   */
  dispose(): void {
    this.isPlaying = false;
    for (const track of this.tracks.values()) {
      try {
        track.element.pause();
      } catch {
        // Ignore stub errors
      }
      try {
        track.sourceNode?.disconnect();
        track.gainNode?.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      track.element.src = '';
      try {
        this.revokeObjectURLFn(track.url);
      } catch {
        // Ignore revoke errors in constrained environments
      }
    }
    this.tracks.clear();
  }
}
