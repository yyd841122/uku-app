/**
 * Pure TypeScript Browser DSP Audio-to-Ukulele Transcriber (Offline Fallback).
 * Reuses `chroma-dsp.ts` and `chord-matcher.ts` to estimate BPM, beatGrid,
 * Viterbi-smoothed ukulele chord progressions, Krumhansl key, suggested capo,
 * and playable `UkuSong` tablature with zero server or network dependencies.
 */

import type {
  BeatPoint,
  ChordEvent,
  IAudioTranscriptionProvider,
  RefNoteEvent,
  SongSection,
  TranscriptionOptions,
  TranscriptionProgress,
  TranscriptionResult,
  UkuSong,
} from '../../contracts';
import {
  getChordVoicing,
  optimizeChordVoicings,
  voicingToMidiNotes,
} from '../../data/chords-db';
import { deriveTabEventsFromSong } from '../../data/tab-utils';
import { saveSongAudioStem } from '../../storage/practice-db';
import { computeChroma, computeMagnitudeSpectrum } from '../mic/chroma-dsp';
import { parseChordSymbolToPitchClasses } from '../mic/chord-matcher';

const CHORD_VOCAB_24: readonly string[] = [
  'C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B',
  'Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'Abm', 'Am', 'Bbm', 'Bm',
];

const MAJOR_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
const MINOR_NAMES = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'Abm', 'Am', 'Bbm', 'Bm'] as const;

// Krumhansl-Schmuckler key profiles (C major & C minor)
const KRUMHANSL_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KRUMHANSL_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const EASY_OPEN_UKU_CHORDS = new Set([
  'C', 'G', 'F', 'Am', 'Dm', 'Em', 'D', 'A', 'G7', 'C7', 'A7', 'D7', 'E7',
]);

interface ChordTemplate24 {
  readonly symbol: string;
  readonly vector: Float32Array;
}

let cachedTemplates: ChordTemplate24[] | null = null;

function getTemplates24(): ChordTemplate24[] {
  if (cachedTemplates) return cachedTemplates;
  cachedTemplates = CHORD_VOCAB_24.map((symbol) => {
    const pcs = parseChordSymbolToPitchClasses(symbol) ?? [0, 4, 7];
    const vec = new Float32Array(12);
    for (let i = 0; i < pcs.length; i++) {
      const pc = ((pcs[i]! % 12) + 12) % 12;
      vec[pc] = i === 0 ? 1.15 : 1.0;
    }
    let normSq = 0;
    for (let i = 0; i < 12; i++) normSq += vec[i]! * vec[i]!;
    const norm = Math.sqrt(normSq) || 1;
    for (let i = 0; i < 12; i++) vec[i]! /= norm;
    return { symbol, vector: vec };
  });
  return cachedTemplates;
}

function dot12(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < 12; i++) s += a[i]! * b[i]!;
  return s;
}

function pearsonCorrelation(x: readonly number[], y: readonly number[]): number {
  const n = x.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i]!;
    my += y[i]!;
  }
  mx /= n;
  my /= n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i]! - mx;
    const b = y[i]! - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const denom = Math.sqrt(dx * dy);
  return denom > 1e-12 ? num / denom : 0;
}

/**
 * Estimates musical key (e.g. 'C', 'G', 'Am') via Krumhansl-Schmuckler profiles.
 */
export function estimateKeyFromChroma(globalChroma: Float32Array): string {
  let bestKey = 'C';
  let bestScore = -Infinity;

  for (let shift = 0; shift < 12; shift++) {
    const rotated = new Array<number>(12);
    for (let i = 0; i < 12; i++) {
      rotated[i] = globalChroma[(i + shift) % 12]!;
    }
    const majScore = pearsonCorrelation(rotated, KRUMHANSL_MAJOR);
    if (majScore > bestScore) {
      bestScore = majScore;
      bestKey = MAJOR_NAMES[shift]!;
    }
    const minScore = pearsonCorrelation(rotated, KRUMHANSL_MINOR);
    if (minScore > bestScore) {
      bestScore = minScore;
      bestKey = MINOR_NAMES[shift]!;
    }
  }
  return bestKey;
}

const ROOT_PC_MAP: Readonly<Record<string, number>> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

function transposeChordSymbol(symbol: string, semitones: number): string {
  const m = /^([A-G][#b]?)(.*)$/.exec(symbol.trim());
  if (!m) return symbol;
  const pc = ROOT_PC_MAP[m[1]!];
  if (pc === undefined) return symbol;
  const nextPc = ((pc + semitones) % 12 + 12) % 12;
  return `${MAJOR_NAMES[nextPc]!}${m[2] ?? ''}`;
}

/**
 * Suggests the best ukulele capo fret (0..7) maximizing easy open-position chords.
 */
export function suggestUkuleleCapo(chordSymbols: readonly string[]): number {
  if (chordSymbols.length === 0) return 0;
  let bestCapo = 0;
  let bestScore = -Infinity;

  for (let capo = 0; capo <= 7; capo++) {
    let easyCount = 0;
    for (const sym of chordSymbols) {
      const shape = transposeChordSymbol(sym, -capo);
      if (EASY_OPEN_UKU_CHORDS.has(shape)) {
        easyCount += 1;
      }
    }
    // Slight preference for lower capo positions on ties
    const score = easyCount / chordSymbols.length - capo * 0.025;
    if (score > bestScore) {
      bestScore = score;
      bestCapo = capo;
    }
  }
  return bestCapo;
}

/**
 * Spectral flux onset envelope + autocorrelation BPM & beat phase detection (60-180 BPM).
 */
export function detectTempoAndPhase(
  pcm: Float32Array,
  sampleRate: number
): { bpm: number; phaseSec: number } {
  const frameSize = 1024;
  const hopSize = 512;
  const numFrames = Math.floor((pcm.length - frameSize) / hopSize);
  if (numFrames < 16) {
    return { bpm: 100, phaseSec: 0 };
  }

  const fps = sampleRate / hopSize;
  const flux = new Float32Array(numFrames);
  let prevMag: Float32Array | null = null;

  const binHz = sampleRate / frameSize;
  const minBin = Math.max(1, Math.floor(80 / binHz));
  const maxBin = Math.min(frameSize >> 1, Math.ceil(4000 / binHz));

  const frameBuf = new Float32Array(frameSize);
  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSize;
    frameBuf.set(pcm.subarray(start, start + frameSize));
    const { magnitudes } = computeMagnitudeSpectrum(frameBuf, frameSize);

    if (prevMag) {
      let sum = 0;
      for (let k = minBin; k <= maxBin; k++) {
        const diff = magnitudes[k]! - prevMag[k]!;
        if (diff > 0) sum += diff;
      }
      flux[f] = sum;
    }
    prevMag = magnitudes;
  }

  // Local moving-average subtraction & half-wave rectification
  const halfWin = Math.max(2, Math.round(fps * 0.08));
  const odf = new Float32Array(numFrames);
  let odfEnergy = 0;
  for (let i = 0; i < numFrames; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(numFrames - 1, i + halfWin);
    let localSum = 0;
    for (let j = lo; j <= hi; j++) localSum += flux[j]!;
    const mean = localSum / (hi - lo + 1);
    const val = Math.max(0, flux[i]! - mean);
    odf[i] = val;
    odfEnergy += val * val;
  }

  if (odfEnergy < 1e-10) {
    return { bpm: 100, phaseSec: 0 };
  }

  // Autocorrelation over [55..200 BPM]
  const minLag = Math.max(2, Math.floor((fps * 60) / 200));
  const maxLag = Math.min(numFrames - 2, Math.ceil((fps * 60) / 55));
  const ac = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const count = numFrames - lag;
    for (let i = 0; i < count; i++) {
      sum += odf[i]! * odf[i + lag]!;
    }
    ac[lag] = count > 0 ? sum / count : 0;
  }

  // Score candidate lags in [60..180 BPM] with harmonic reinforcement + gentle tempo prior
  const bpmMinLag = Math.max(minLag, Math.floor((fps * 60) / 180));
  const bpmMaxLag = Math.min(maxLag, Math.ceil((fps * 60) / 60));
  let bestLag = Math.round((fps * 60) / 100);
  let bestScore = -Infinity;

  for (let lag = bpmMinLag; lag <= bpmMaxLag; lag++) {
    const candBpm = (60 * fps) / lag;
    const doubleLag = lag * 2;
    const halfLag = Math.round(lag / 2);
    const harmonic =
      ac[lag]! +
      (doubleLag <= maxLag ? 0.35 * ac[doubleLag]! : 0) +
      (halfLag >= minLag ? 0.15 * ac[halfLag]! : 0);
    // Gentle log-normal prior around 108 BPM to avoid octave ambiguity
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(candBpm / 108) / 0.7, 2));
    const score = harmonic * prior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic interpolation around bestLag
  let refinedLag = bestLag;
  if (bestLag > bpmMinLag && bestLag < bpmMaxLag) {
    const y0 = ac[bestLag - 1]!;
    const y1 = ac[bestLag]!;
    const y2 = ac[bestLag + 1]!;
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const delta = 0.5 * ((y0 - y2) / denom);
      if (Math.abs(delta) <= 0.5) {
        refinedLag = bestLag + delta;
      }
    }
  }

  const bpm = Math.max(60, Math.min(180, Math.round((60 * fps) / refinedLag)));
  const beatFrames = (60 * fps) / bpm;

  // Estimate beat phase offset in [0, beatFrames)
  let bestPhase = 0;
  let bestPhaseScore = -Infinity;
  const phaseSteps = Math.max(4, Math.round(beatFrames));
  for (let p = 0; p < phaseSteps; p++) {
    let score = 0;
    for (let pos = p; pos < numFrames; pos += beatFrames) {
      const idx = Math.round(pos);
      if (idx >= 0 && idx < numFrames) {
        score += odf[idx]!;
      }
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhase = p;
    }
  }

  const rawPhaseSec = bestPhase / fps;
  // Snap tiny phase offsets (< 35ms) to 0 for clean bar-1 alignment
  const phaseSec = rawPhaseSec < 0.035 ? 0 : rawPhaseSec;

  return { bpm, phaseSec };
}

/**
 * Viterbi-smoothed chord sequence decoding over beat-synchronous chromagrams.
 */
function decodeChordsViterbi(
  beatChromas: readonly Float32Array[],
  beatsPerBar: number
): string[] {
  const templates = getTemplates24();
  const numStates = templates.length;
  const numBeats = beatChromas.length;
  if (numBeats === 0) return ['C'];

  const dp: Float32Array[] = Array.from({ length: numBeats }, () => new Float32Array(numStates));
  const backptr: Int16Array[] = Array.from({ length: numBeats }, () => new Int16Array(numStates));

  // Initial beat
  for (let s = 0; s < numStates; s++) {
    dp[0]![s] = dot12(beatChromas[0]!, templates[s]!.vector);
  }

  for (let t = 1; t < numBeats; t++) {
    const isBarStart = t % beatsPerBar === 0;
    // Stronger self-transition inside a bar, lighter across barlines to encourage bar-aligned changes
    const stayBonus = isBarStart ? 0.1 : 0.28;
    const chroma = beatChromas[t]!;

    for (let curr = 0; curr < numStates; curr++) {
      const emit = dot12(chroma, templates[curr]!.vector);
      let bestPrev = 0;
      let bestVal = -Infinity;
      for (let prev = 0; prev < numStates; prev++) {
        const trans = prev === curr ? stayBonus : 0;
        const val = dp[t - 1]![prev]! + trans;
        if (val > bestVal) {
          bestVal = val;
          bestPrev = prev;
        }
      }
      dp[t]![curr] = bestVal + emit;
      backptr[t]![curr] = bestPrev;
    }
  }

  // Backtrack
  let bestLast = 0;
  let bestLastVal = -Infinity;
  for (let s = 0; s < numStates; s++) {
    if (dp[numBeats - 1]![s]! > bestLastVal) {
      bestLastVal = dp[numBeats - 1]![s]!;
      bestLast = s;
    }
  }

  const states = new Array<number>(numBeats);
  states[numBeats - 1] = bestLast;
  for (let t = numBeats - 2; t >= 0; t--) {
    states[t] = backptr[t + 1]![states[t + 1]!]!;
  }

  return states.map((idx) => templates[idx]!.symbol);
}

/**
 * Pure-TS offline audio-to-UkuSong transcriber operating directly on mono PCM.
 */
export function transcribePcmToUkuSong(
  pcm: Float32Array,
  sampleRate: number,
  options: TranscriptionOptions = {}
): UkuSong {
  const durationSec = Math.max(1, pcm.length / Math.max(1, sampleRate));
  const { bpm, phaseSec } = detectTempoAndPhase(pcm, sampleRate);
  const beatsPerBar = 4;
  const secPerBeat = 60 / bpm;
  const secPerBar = beatsPerBar * secPerBeat;

  const totalBeats = Math.max(beatsPerBar, Math.round((durationSec - phaseSec) / secPerBeat));
  const totalBars = Math.max(1, Math.ceil(totalBeats / beatsPerBar));
  const alignedDurationSec = phaseSec + totalBars * secPerBar;

  // Build beatGrid
  const beatGrid: BeatPoint[] = [];
  for (let bar = 1; bar <= totalBars; bar++) {
    for (let beat = 1; beat <= beatsPerBar; beat++) {
      const idx = (bar - 1) * beatsPerBar + (beat - 1);
      beatGrid.push({
        bar,
        beat,
        timeSec: phaseSec + idx * secPerBeat,
        isDownbeat: beat === 1,
      });
    }
  }

  // Compute beat-synchronous chromagrams & global chroma
  const beatChromas: Float32Array[] = [];
  const globalChroma = new Float32Array(12);
  const winLen = Math.min(4096, Math.max(1024, Math.round(sampleRate * 0.12)));

  for (let i = 0; i < beatGrid.length; i++) {
    const startSec = beatGrid[i]!.timeSec;
    const endSec = Math.min(durationSec, startSec + secPerBeat);
    const startSample = Math.max(0, Math.floor(startSec * sampleRate));
    const endSample = Math.min(pcm.length, Math.floor(endSec * sampleRate));

    const avg = new Float32Array(12);
    if (endSample > startSample + 256) {
      const midSample = Math.floor((startSample + endSample) / 2);
      const winStart = Math.max(0, Math.min(pcm.length - winLen, midSample - (winLen >> 1)));
      const slice = pcm.subarray(winStart, Math.min(pcm.length, winStart + winLen));
      if (slice.length >= 256) {
        const c = computeChroma(slice, sampleRate, {
          minFreqHz: 110,
          maxFreqHz: 2400,
          minFftSize: 4096,
        });
        for (let k = 0; k < 12; k++) {
          avg[k] = c[k]!;
          globalChroma[k] += c[k]!;
        }
      }
    }
    beatChromas.push(avg);
  }

  // Viterbi chord decoding per beat
  const perBeatChords = decodeChordsViterbi(beatChromas, beatsPerBar);

  // Build sections (>= 2 sections when >= 4 bars)
  const barsPerSection = totalBars <= 4 ? Math.max(1, Math.ceil(totalBars / 2)) : totalBars <= 16 ? 4 : 8;
  const songId = `ai-audio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const sections: SongSection[] = [];
  for (let startBar = 1; startBar <= totalBars; startBar += barsPerSection) {
    const endBar = Math.min(totalBars, startBar + barsPerSection - 1);
    const idx = sections.length + 1;
    sections.push({
      id: `${songId}-sec-${idx}`,
      name: `Part ${idx} (第 ${startBar}-${endBar} 小节)`,
      startBar,
      endBar,
      startTimeSec: phaseSec + (startBar - 1) * secPerBar,
      endTimeSec: phaseSec + endBar * secPerBar,
    });
  }

  const sectionForBar = (bar: number): string => {
    const sec = sections.find((s) => bar >= s.startBar && bar <= s.endBar);
    return sec?.id ?? sections[0]!.id;
  };

  // Merge consecutive identical chords within bars into ChordEvent spans
  const rawChordSpans: { bar: number; beat: number; durationBeats: number; symbol: string; timeSec: number }[] = [];
  for (let bar = 1; bar <= totalBars; bar++) {
    const baseIdx = (bar - 1) * beatsPerBar;
    let beatCursor = 0;
    while (beatCursor < beatsPerBar) {
      const sym = perBeatChords[baseIdx + beatCursor] ?? 'C';
      let run = 1;
      while (
        beatCursor + run < beatsPerBar &&
        perBeatChords[baseIdx + beatCursor + run] === sym
      ) {
        run += 1;
      }
      rawChordSpans.push({
        bar,
        beat: beatCursor + 1,
        durationBeats: run,
        symbol: sym,
        timeSec: phaseSec + (baseIdx + beatCursor) * secPerBeat,
      });
      beatCursor += run;
    }
  }

  const playStyle = options.playStyle ?? 'strum';
  const strumPatternId = playStyle === 'fingerstyle' ? 'arpeggio-4-4' : 'basic-quarter-4-4';
  const optimizedVoicings = optimizeChordVoicings(rawChordSpans.map((c) => c.symbol));

  const chords: ChordEvent[] = rawChordSpans.map((span, idx) => {
    const voicing = optimizedVoicings[idx] ?? getChordVoicing(span.symbol);
    return {
      id: `${songId}-ch-${idx + 1}`,
      sectionId: sectionForBar(span.bar),
      bar: span.bar,
      beat: span.beat,
      timeSec: span.timeSec,
      durationBeats: span.durationBeats,
      durationSec: span.durationBeats * secPerBeat,
      symbol: voicing?.symbol ?? span.symbol,
      voicingId: voicing?.id ?? 'C-open',
      strumPatternId,
    };
  });

  // Build ukuleleRefNotes from chord voicings
  const ukuleleRefNotes: RefNoteEvent[] = [];
  for (const ch of chords) {
    const voicing = getChordVoicing(ch.symbol);
    if (!voicing) continue;
    const midis = voicingToMidiNotes(voicing, 'high-g');
    for (let s = 0; s < midis.length; s++) {
      const midi = midis[s]!;
      if (midi <= 0) continue;
      ukuleleRefNotes.push({
        timeSec: ch.timeSec,
        durationSec: Math.max(0.2, ch.durationSec * 0.9),
        midi,
        velocity: 0.72,
      });
    }
  }

  const key = estimateKeyFromChroma(globalChroma);
  const suggestedCapo = suggestUkuleleCapo(chords.map((c) => c.symbol));

  const baseSong: UkuSong = {
    id: songId,
    meta: {
      title: options.title?.trim() || 'AI 识谱曲目',
      artist: options.artist?.trim() || '本地音频识别',
      key,
      capo: 0,
      tuning: 'high-g',
      bpm,
      timeSignature: { beatsPerBar, beatUnit: 4 },
      durationSec: Math.max(durationSec, alignedDurationSec),
      difficulty: 'intermediate',
      playStyle,
      tags: ['AI识谱', 'audio-ai', playStyle === 'fingerstyle' ? '指弹' : '弹唱'],
      source: 'audio-ai',
    },
    sections,
    beatGrid,
    chords,
    aiMeta: {
      engine: 'browser',
      stemsSeparated: false,
      lyricsAligned: false,
      suggestedCapo,
      enginesUsed: ['browser-dsp-fft', 'viterbi-chords', 'krumhansl-key'],
    },
    tracks: {
      ukuleleRefNotes,
    },
  };

  const tabEvents = deriveTabEventsFromSong(baseSong);
  return {
    ...baseSong,
    tabEvents,
  };
}

function mixToMono(audioBuffer: AudioBuffer): Float32Array {
  const length = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;
  if (numChannels <= 1) {
    return new Float32Array(audioBuffer.getChannelData(0));
  }
  const mono = new Float32Array(length);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i]! += data[i]! / numChannels;
    }
  }
  return mono;
}

/**
 * Browser-side offline transcription provider using Web Audio `decodeAudioData`
 * + pure-TS DSP (`transcribePcmToUkuSong`) + IndexedDB original blob persistence.
 */
export class BrowserTranscriptionProvider implements IAudioTranscriptionProvider {
  readonly kind = 'browser' as const;

  async transcribe(
    file: File | Blob,
    options: TranscriptionOptions = {},
    onProgress?: (progress: TranscriptionProgress) => void
  ): Promise<TranscriptionResult> {
    const startMs = Date.now();
    const emit = (stage: TranscriptionProgress['stage'], percent: number, message: string) => {
      onProgress?.({ stage, percent, message });
    };

    emit('decoding', 15, '正在浏览器本地解码音频...');
    const arrayBuffer = await file.arrayBuffer();

    const AudioCtx =
      (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
        .AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtx) {
      throw new Error('Web Audio AudioContext is unavailable in this environment');
    }

    const ctx = new AudioCtx();
    let mono: Float32Array;
    let sampleRate: number;
    try {
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
      mono = mixToMono(audioBuffer);
      sampleRate = audioBuffer.sampleRate;
    } finally {
      if (typeof ctx.close === 'function') {
        await ctx.close().catch(() => undefined);
      }
    }

    emit('detecting_beats', 45, '正在分析节拍与速度 (BPM)...');
    emit('detecting_chords', 70, '正在提取和弦与尤克里里指法...');

    const inferredTitle =
      options.title ??
      ('name' in file && typeof file.name === 'string'
        ? file.name.replace(/\.[^.]+$/, '')
        : 'AI 识谱曲目');

    const song = transcribePcmToUkuSong(mono, sampleRate, {
      ...options,
      title: inferredTitle,
    });

    emit('saving_stems', 90, '正在保存原曲音频到本地曲库...');
    const originalKey = await saveSongAudioStem(song.id, 'original', file);
    const finalSong: UkuSong = {
      ...song,
      tracks: {
        ...song.tracks,
        audioStems: {
          ...song.tracks.audioStems,
          originalKey,
        },
      },
    };

    emit('done', 100, '本地离线识谱完成');
    return {
      song: finalSong,
      engineUsed: 'browser',
      stemsSaved: ['original'],
      elapsedMs: Date.now() - startMs,
    };
  }
}
