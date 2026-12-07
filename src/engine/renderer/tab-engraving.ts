/**
 * Pure TypeScript Sheet-Music TAB Engraving Engine (zero external runtime deps).
 * Ports measure-gutter layout, piecewise-linear timeline anchoring, rhythm beaming,
 * rest/brush/connector analysis, viewport uniform scaling, and Jianpu derivation.
 */

import type { TabEvent, UkuSong } from '../../contracts';
import { stringIndexToTabRow } from '../../data/tab-utils';

export type TabZoomLevel = 1 | 1.25 | 1.5 | 2;

export const TAB_ZOOM_LEVELS: readonly TabZoomLevel[] = [1, 1.25, 1.5, 2];

export const MEASURE_LEFT_MARGIN_BASE = 32;
export const MEASURE_RIGHT_MARGIN_BASE = 24;

// ---------------------------------------------------------------------------
// Geometry & Viewport Fitting
// ---------------------------------------------------------------------------

export interface TabScoreGeometryOptions {
  readonly showChordDiagrams?: boolean;
  readonly showNumberedNotation?: boolean;
  readonly showLyrics?: boolean;
}

export interface TabScoreGeometry {
  readonly zoom: TabZoomLevel;
  readonly showChordDiagrams: boolean;
  readonly showNumberedNotation: boolean;
  readonly showLyrics: boolean;
  readonly chordScale: number;
  readonly chordTitleY: number;
  readonly chordDiagramTop: number;
  readonly chordDiagramBottom: number;
  readonly playheadTop: number;
  readonly playheadBottom: number;
  readonly rows: readonly [number, number, number, number];
  readonly rowSpacing: number;
  readonly staffTop: number;
  readonly staffBottom: number;
  readonly restY: number;
  readonly stemBottom: number;
  readonly beamSpacing: number;
  readonly fingerHintY: number;
  readonly numberedBaseline: number;
  readonly lyricTop: number;
  readonly lyricLineHeight: number;
  readonly timeTickY: number;
  readonly timeLabelY: number;
  readonly virtualHeight: number;
}

/**
 * Computes vertical score geometry in virtual coordinates for a given zoom level.
 * Dynamic headroom ensures the 4-string staff and playhead start cleanly below
 * chord diagrams at every zoom level (1x–2x).
 */
export function computeTabScoreGeometry(
  zoom: TabZoomLevel,
  opts: TabScoreGeometryOptions = {}
): TabScoreGeometry {
  const showChordDiagrams = opts.showChordDiagrams ?? true;
  const showNumberedNotation = opts.showNumberedNotation ?? false;
  const showLyrics = opts.showLyrics ?? true;

  const chordScale = 1.6 * zoom;
  const chordTitleY = showChordDiagrams ? 35 : 26;
  const chordDiagramTop = showChordDiagrams
    ? chordTitleY + 10 + 5 * chordScale
    : chordTitleY + 8;
  const chordDiagramBottom = showChordDiagrams
    ? chordDiagramTop + 32 * chordScale
    : chordTitleY + 14 * zoom;

  const baseStaffTop = showChordDiagrams ? 124 : 72;
  const minGapBelowChords = showChordDiagrams ? 20 : 16;
  const headroom = Math.max(
    (showChordDiagrams ? 32 : 16) * (zoom - 1),
    chordDiagramBottom + minGapBelowChords - baseStaffTop
  );

  const rowSpacing = 25 * zoom;
  const staffTop = baseStaffTop + headroom;
  const rows: readonly [number, number, number, number] = [
    staffTop,
    staffTop + rowSpacing,
    staffTop + 2 * rowSpacing,
    staffTop + 3 * rowSpacing,
  ];
  const staffBottom = rows[3];
  const restY = (staffTop + staffBottom) / 2;

  const stemBottom = staffBottom + 42 * zoom;
  const beamSpacing = 5.5 * zoom;
  const fingerHintY = stemBottom + 14 * zoom;

  const numberedSpace = showNumberedNotation ? 52 * zoom : 0;
  const numberedBaseline = stemBottom + 26 * zoom;

  const lyricLineHeight = 20 * zoom;
  const lyricSpace = showLyrics ? lyricLineHeight + 12 * zoom : 0;
  const lyricTop = stemBottom + (showNumberedNotation ? numberedSpace : 20 * zoom);

  const timeTickY = lyricTop + lyricSpace + 12;
  const timeLabelY = timeTickY + 11;
  const virtualHeight = Math.ceil(timeLabelY + 16);

  const playheadTop = showChordDiagrams
    ? chordDiagramBottom + 8
    : chordTitleY + 10;
  const playheadBottom = virtualHeight - 8;

  return {
    zoom,
    showChordDiagrams,
    showNumberedNotation,
    showLyrics,
    chordScale,
    chordTitleY,
    chordDiagramTop,
    chordDiagramBottom,
    playheadTop,
    playheadBottom,
    rows,
    rowSpacing,
    staffTop,
    staffBottom,
    restY,
    stemBottom,
    beamSpacing,
    fingerHintY,
    numberedBaseline,
    lyricTop,
    lyricLineHeight,
    timeTickY,
    timeLabelY,
    virtualHeight,
  };
}

export interface TabViewportFit {
  readonly scale: number;
  readonly offsetY: number;
}

/**
 * Uniform aspect-ratio viewport fitting so fret digits and chord grids never
 * squash vertically on compact screens.
 */
export function fitTabScoreViewport(
  virtualHeight: number,
  viewportHeight: number
): TabViewportFit {
  if (
    !Number.isFinite(virtualHeight) ||
    !Number.isFinite(viewportHeight) ||
    virtualHeight <= 0 ||
    viewportHeight <= 0
  ) {
    return { scale: 1, offsetY: 0 };
  }
  if (viewportHeight < virtualHeight) {
    return {
      scale: viewportHeight / virtualHeight,
      offsetY: 0,
    };
  }
  return {
    scale: 1,
    offsetY: Math.floor((viewportHeight - virtualHeight) / 2),
  };
}

// ---------------------------------------------------------------------------
// Engraving Data Structures
// ---------------------------------------------------------------------------

export interface TabEngravingMeasure {
  readonly index: number;
  /** 1-based bar number. */
  readonly bar: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
  readonly left: number;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly right: number;
  readonly leftMargin: number;
  readonly rightMargin: number;
}

export interface TabRhythmInfo {
  readonly eventId: string;
  /** Standard note denominator: 1 (whole), 2 (half), 4 (quarter), 8 (eighth), 16, 32. */
  readonly durationValue: 1 | 2 | 4 | 8 | 16 | 32;
  /** Total rhythmic flags/beams (0 for quarter/half/whole, 1 for 8th, 2 for 16th, 3 for 32nd). */
  readonly flags: number;
  /** Augmentation dots (0 or 1). */
  readonly dots: number;
  /** Whether a vertical rhythm stem should be drawn (false for whole notes). */
  readonly hasStem: boolean;
  /** Whether this event participates in a beam group. */
  readonly beamed: boolean;
  /** Flags to draw individually when not beamed (0 if beamed). */
  readonly unbeamedFlags: number;
}

export interface TabEngravingEvent {
  readonly event: TabEvent;
  readonly id: string;
  readonly bar: number;
  readonly measureIndex: number;
  readonly beat: number;
  readonly timeSec: number;
  readonly x: number;
  readonly brushOffset: number;
  readonly rhythm: TabRhythmInfo;
}

export interface TabBeamGroup {
  readonly id: string;
  readonly bar: number;
  readonly beatGroup: number;
  readonly eventIds: readonly string[];
  readonly fromEventId: string;
  readonly toEventId: string;
}

export interface TabBeamSegment {
  readonly fromEventId: string;
  readonly toEventId: string;
  readonly fromX: number;
  readonly toX: number;
  /** 1 = eighth beam, 2 = sixteenth beam, 3 = thirty-second beam. */
  readonly level: number;
  /** Present for partial secondary/tertiary beams (e.g. dotted-8th + 16th). */
  readonly hook?: 'left' | 'right';
}

export type TabRestKind = 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth';

export interface TabRestMarker {
  readonly id: string;
  readonly bar: number;
  readonly beat: number;
  readonly timeSec: number;
  readonly durationBeats: number;
  readonly x: number;
  readonly durationValue: 1 | 2 | 4 | 8 | 16;
  readonly dots: number;
  readonly kind: TabRestKind;
}

export interface TabBrushMarker {
  readonly eventId: string;
  readonly bar: number;
  /** X coordinate to draw the brush/arpeggio glyph (already offset right of fret digits). */
  readonly x: number;
  /** Clearance offset in virtual px to the right of event center X. */
  readonly offsetX: number;
  readonly kind: 'brush' | 'arpeggio';
  readonly direction: 'down' | 'up';
  readonly topRow: 0 | 1 | 2 | 3;
  readonly bottomRow: 0 | 1 | 2 | 3;
}

export type TabConnectorKind = 'slide' | 'hammer' | 'pull';

export interface TabConnectorMarker {
  readonly id: string;
  readonly fromEventId: string;
  readonly toEventId: string;
  readonly bar: number;
  readonly kind: TabConnectorKind;
  readonly label: 'S' | 'H' | 'P';
  readonly stringIndex: 0 | 1 | 2 | 3;
  readonly row: 0 | 1 | 2 | 3;
  readonly fromX: number;
  readonly toX: number;
  readonly fromFret: number;
  readonly toFret: number;
  readonly direction?: 'up' | 'down';
}

export interface TabEngraving {
  readonly zoom: TabZoomLevel;
  readonly pixelsPerSec: number;
  readonly leftMargin: number;
  readonly rightMargin: number;
  readonly durationSec: number;
  readonly totalWidth: number;
  readonly measures: readonly TabEngravingMeasure[];
  readonly events: readonly TabEngravingEvent[];
  readonly eventMap: Readonly<Record<string, TabEngravingEvent>>;
  readonly rhythms: Readonly<Record<string, TabRhythmInfo>>;
  readonly beamGroups: readonly TabBeamGroup[];
  readonly beamSegments: readonly TabBeamSegment[];
  readonly rests: readonly TabRestMarker[];
  readonly brushes: readonly TabBrushMarker[];
  readonly connectors: readonly TabConnectorMarker[];
  positionAt(timeSec: number): number;
  timeAt(virtualX: number): number;
}

// ---------------------------------------------------------------------------
// Rhythm & Width Helpers
// ---------------------------------------------------------------------------

interface RawRhythmSpec {
  readonly beats: number;
  readonly durationValue: 1 | 2 | 4 | 8 | 16 | 32;
  readonly flags: number;
  readonly dots: number;
  readonly hasStem: boolean;
}

const RHYTHM_TABLE: readonly RawRhythmSpec[] = [
  { beats: 4, durationValue: 1, flags: 0, dots: 0, hasStem: false },
  { beats: 3, durationValue: 2, flags: 0, dots: 1, hasStem: true },
  { beats: 2, durationValue: 2, flags: 0, dots: 0, hasStem: true },
  { beats: 1.5, durationValue: 4, flags: 0, dots: 1, hasStem: true },
  { beats: 1, durationValue: 4, flags: 0, dots: 0, hasStem: true },
  { beats: 0.75, durationValue: 8, flags: 1, dots: 1, hasStem: true },
  { beats: 0.5, durationValue: 8, flags: 1, dots: 0, hasStem: true },
  { beats: 0.375, durationValue: 16, flags: 2, dots: 1, hasStem: true },
  { beats: 0.25, durationValue: 16, flags: 2, dots: 0, hasStem: true },
  { beats: 0.125, durationValue: 32, flags: 3, dots: 0, hasStem: true },
];

function classifyDurationBeats(durationBeats: number): RawRhythmSpec {
  const safe = Math.max(0.125, Number.isFinite(durationBeats) ? durationBeats : 1);
  let best = RHYTHM_TABLE[4]!; // quarter note fallback
  let bestDist = Infinity;
  for (const spec of RHYTHM_TABLE) {
    const dist = Math.abs(Math.log2(safe / spec.beats));
    if (dist < bestDist) {
      bestDist = dist;
      best = spec;
    }
  }
  return best;
}

/**
 * Width-aware brush/arpeggio offset so strum arrows never collide with
 * single-digit or double-digit fret numerals.
 */
function computeBrushOffset(event: TabEvent, zoom: TabZoomLevel): number {
  const hasDoubleDigitFret = event.notes.some((n) => n.fret >= 10);
  const baseOffset = hasDoubleDigitFret ? 22 : 17;
  return baseOffset * zoom;
}

interface TimelineAnchor {
  readonly time: number;
  readonly x: number;
}

function buildRestMarkersForGap(
  bar: number,
  gapStartBeat: number,
  gapEndBeat: number,
  measure: TabEngravingMeasure,
  secPerBeat: number,
  pixelsPerSec: number,
  beatsPerBar: number,
  nextId: () => string
): TabRestMarker[] {
  const markers: TabRestMarker[] = [];
  let cursor = gapStartBeat;
  const eps = 1e-3;

  // Full empty bar -> single whole rest (or matching bar duration)
  if (Math.abs(gapStartBeat - 1) < eps && Math.abs(gapEndBeat - (1 + beatsPerBar)) < eps) {
    const timeSec = measure.startSec;
    const x = measure.contentLeft;
    markers.push({
      id: nextId(),
      bar,
      beat: 1,
      timeSec,
      durationBeats: beatsPerBar,
      x,
      durationValue: 1,
      dots: 0,
      kind: 'whole',
    });
    return markers;
  }

  const restSteps: readonly {
    beats: number;
    durationValue: 1 | 2 | 4 | 8 | 16;
    dots: number;
    kind: TabRestKind;
    requireWholeBeat?: boolean;
  }[] = [
    { beats: 4, durationValue: 1, dots: 0, kind: 'whole', requireWholeBeat: true },
    { beats: 2, durationValue: 2, dots: 0, kind: 'half', requireWholeBeat: true },
    { beats: 1, durationValue: 4, dots: 0, kind: 'quarter', requireWholeBeat: true },
    { beats: 0.5, durationValue: 8, dots: 0, kind: 'eighth' },
    { beats: 0.25, durationValue: 16, dots: 0, kind: 'sixteenth' },
  ];

  let guard = 0;
  while (gapEndBeat - cursor >= 0.25 - eps && guard++ < 32) {
    const remaining = gapEndBeat - cursor;
    const frac = Math.abs(cursor - Math.round(cursor));
    const isOnWholeBeat = frac < eps;

    // Prefer aligning to the next whole beat boundary first if starting mid-beat
    const chosen =
      restSteps.find(
        (step) =>
          step.beats <= remaining + eps &&
          (!step.requireWholeBeat || isOnWholeBeat)
      ) ?? restSteps[restSteps.length - 1]!;

    const relBeat = cursor - 1;
    const timeSec = measure.startSec + relBeat * secPerBeat;
    const relTime = Math.max(0, Math.min(measure.durationSec, timeSec - measure.startSec));
    const x = measure.contentLeft + relTime * pixelsPerSec;

    markers.push({
      id: nextId(),
      bar,
      beat: Math.round(cursor * 1000) / 1000,
      timeSec,
      durationBeats: chosen.beats,
      x,
      durationValue: chosen.durationValue,
      dots: chosen.dots,
      kind: chosen.kind,
    });

    cursor += chosen.beats;
  }

  return markers;
}

// ---------------------------------------------------------------------------
// Main Engraving Factory
// ---------------------------------------------------------------------------

export interface CreateTabEngravingOptions {
  readonly pixelsPerSec: number;
  readonly zoom: TabZoomLevel;
}

/**
 * Builds the complete sheet-music engraving layout for a song + tab events.
 * Guarantees:
 * - Measure gutters: leftMargin = 32 * zoom, rightMargin = 24 * zoom per bar.
 * - Strictly monotonic, continuous `positionAt(t)` and exact inverse `timeAt(x)`.
 * - Beat-grouped beams, multi-level beam segments + directional hooks, unbeamed flags,
 *   augmentation dots, rest markers, width-aware brush offsets, and slide/hammer/pull connectors.
 */
export function createTabEngraving(
  song: UkuSong,
  tabEvents: readonly TabEvent[],
  opts: CreateTabEngravingOptions
): TabEngraving {
  const zoom = opts.zoom;
  const pixelsPerSec = Math.max(10, opts.pixelsPerSec);
  const leftMargin = MEASURE_LEFT_MARGIN_BASE * zoom;
  const rightMargin = MEASURE_RIGHT_MARGIN_BASE * zoom;

  const bpm = Math.max(20, song.meta.bpm || 100);
  const beatsPerBar = Math.max(1, song.meta.timeSignature.beatsPerBar || 4);
  const beatUnit = song.meta.timeSignature.beatUnit || 4;
  const secPerBeat = 60 / bpm;
  const secPerBar = beatsPerBar * secPerBeat;

  const sortedTabEvents = [...tabEvents].sort((a, b) => {
    if (a.timeSec !== b.timeSec) return a.timeSec - b.timeSec;
    if (a.bar !== b.bar) return a.bar - b.bar;
    return a.beat - b.beat;
  });

  // Determine total measure count
  let totalBars = Math.max(1, Math.ceil((song.meta.durationSec || secPerBar) / secPerBar - 1e-6));
  for (const bp of song.beatGrid) {
    if (bp.bar > totalBars) totalBars = bp.bar;
  }
  for (const sec of song.sections) {
    if (sec.endBar > totalBars) totalBars = sec.endBar;
  }
  for (const ch of song.chords) {
    if (ch.bar > totalBars) totalBars = ch.bar;
  }
  for (const ev of sortedTabEvents) {
    if (ev.bar > totalBars) totalBars = ev.bar;
  }

  // Extract bar downbeat times from beatGrid when available
  const barStartByNumber = new Map<number, number>();
  for (const bp of song.beatGrid) {
    if ((bp.isDownbeat ?? bp.beat === 1) && !barStartByNumber.has(bp.bar)) {
      barStartByNumber.set(bp.bar, bp.timeSec);
    }
  }

  // Build measures with guaranteed left/right gutters
  const measures: TabEngravingMeasure[] = [];
  let cursorLeft = 0;
  for (let bar = 1; bar <= totalBars; bar++) {
    const index = bar - 1;
    const startSec = barStartByNumber.get(bar) ?? index * secPerBar;
    const nextStartSec =
      bar < totalBars
        ? (barStartByNumber.get(bar + 1) ?? bar * secPerBar)
        : Math.max(startSec + secPerBar, song.meta.durationSec || startSec + secPerBar);
    const durationSec = Math.max(1e-3, nextStartSec - startSec);
    const left = cursorLeft;
    const contentLeft = left + leftMargin;
    const contentRight = contentLeft + durationSec * pixelsPerSec;
    const right = contentRight + rightMargin;

    measures.push({
      index,
      bar,
      startSec,
      endSec: startSec + durationSec,
      durationSec,
      left,
      contentLeft,
      contentRight,
      right,
      leftMargin,
      rightMargin,
    });
    cursorLeft = right;
  }

  const lastMeasure = measures[measures.length - 1]!;
  const totalDurationSec = Math.max(
    lastMeasure.endSec,
    song.meta.durationSec || 0,
    sortedTabEvents.length > 0 ? sortedTabEvents[sortedTabEvents.length - 1]!.timeSec + 1e-3 : 0
  );
  const totalWidth = lastMeasure.right;

  // Position events inside their measures
  const provisionalEvents: {
    event: TabEvent;
    measureIndex: number;
    x: number;
    brushOffset: number;
    rawRhythm: RawRhythmSpec;
  }[] = [];

  for (const ev of sortedTabEvents) {
    const measureIndex = Math.max(0, Math.min(measures.length - 1, (ev.bar || 1) - 1));
    const measure = measures[measureIndex]!;
    const relTime = Math.max(0, Math.min(measure.durationSec, ev.timeSec - measure.startSec));
    const x = measure.contentLeft + relTime * pixelsPerSec;
    provisionalEvents.push({
      event: ev,
      measureIndex,
      x,
      brushOffset: computeBrushOffset(ev, zoom),
      rawRhythm: classifyDurationBeats(ev.durationBeats),
    });
  }

  // Build beat-grouped beams & multi-level beam segments
  const groupSizeBeats = beatUnit === 8 && beatsPerBar % 3 === 0 ? 3 : 1;
  const beatGroupOf = (beat: number) => Math.floor((beat - 1 + 1e-6) / groupSizeBeats);

  const adjacentPairs: [number, number][] = [];
  for (let i = 1; i < provisionalEvents.length; i++) {
    const a = provisionalEvents[i - 1]!;
    const b = provisionalEvents[i]!;
    if (
      a.measureIndex === b.measureIndex &&
      a.event.notes.length > 0 &&
      b.event.notes.length > 0 &&
      a.rawRhythm.flags >= 1 &&
      b.rawRhythm.flags >= 1 &&
      beatGroupOf(a.event.beat) === beatGroupOf(b.event.beat)
    ) {
      // Ensure no rest gap separates a and b within the beat group
      const gapBeats = b.event.beat - (a.event.beat + a.event.durationBeats);
      if (gapBeats < 0.125 - 1e-3) {
        adjacentPairs.push([i - 1, i]);
      }
    }
  }

  // Group contiguous adjacent pairs into TabBeamGroup instances
  const beamedIndexSet = new Set<number>();
  const beamGroups: TabBeamGroup[] = [];
  let currentGroupIndices: number[] = [];

  const flushBeamGroup = () => {
    if (currentGroupIndices.length < 2) {
      currentGroupIndices = [];
      return;
    }
    const first = provisionalEvents[currentGroupIndices[0]!]!;
    const last = provisionalEvents[currentGroupIndices[currentGroupIndices.length - 1]!]!;
    const eventIds = currentGroupIndices.map((idx) => provisionalEvents[idx]!.event.id);
    for (const idx of currentGroupIndices) {
      beamedIndexSet.add(idx);
    }
    beamGroups.push({
      id: `beam-${first.event.bar}-${beatGroupOf(first.event.beat)}-${beamGroups.length + 1}`,
      bar: first.event.bar,
      beatGroup: beatGroupOf(first.event.beat),
      eventIds,
      fromEventId: first.event.id,
      toEventId: last.event.id,
    });
    currentGroupIndices = [];
  };

  for (const [idxA, idxB] of adjacentPairs) {
    if (currentGroupIndices.length === 0) {
      currentGroupIndices = [idxA, idxB];
    } else if (currentGroupIndices[currentGroupIndices.length - 1] === idxA) {
      currentGroupIndices.push(idxB);
    } else {
      flushBeamGroup();
      currentGroupIndices = [idxA, idxB];
    }
  }
  flushBeamGroup();

  // Build multi-level beam segments (level=1 8th, level=2 16th, level=3 32nd) + directional hooks
  const beamSegments: TabBeamSegment[] = [];
  for (const [idxA, idxB] of adjacentPairs) {
    const a = provisionalEvents[idxA]!;
    const b = provisionalEvents[idxB]!;
    const sharedLevels = Math.min(a.rawRhythm.flags, b.rawRhythm.flags);
    for (let level = 1; level <= sharedLevels; level++) {
      beamSegments.push({
        fromEventId: a.event.id,
        toEventId: b.event.id,
        fromX: a.x,
        toX: b.x,
        level,
      });
    }
  }

  // Add directional hooks for higher beam levels (e.g. dotted-8th + 16th -> left/right hook)
  for (let i = 0; i < provisionalEvents.length; i++) {
    if (!beamedIndexSet.has(i)) continue;
    const item = provisionalEvents[i]!;
    if (item.rawRhythm.flags < 2) continue;

    const connected = adjacentPairs.filter(([a, b]) => a === i || b === i);
    if (connected.length === 0) continue;

    for (let level = 2; level <= item.rawRhythm.flags; level++) {
      const hasFullSegment = beamSegments.some(
        (seg) =>
          seg.level === level &&
          !seg.hook &&
          (seg.fromEventId === item.event.id || seg.toEventId === item.event.id)
      );
      if (hasFullSegment) continue;

      const rightPair = connected.find(([a]) => a === i);
      const chosenPair = rightPair ?? connected[0]!;
      const neighborIdx = chosenPair[0] === i ? chosenPair[1] : chosenPair[0];
      const neighbor = provisionalEvents[neighborIdx]!;
      const hook: 'left' | 'right' = chosenPair[0] === i ? 'right' : 'left';

      beamSegments.push({
        fromEventId: item.event.id,
        toEventId: neighbor.event.id,
        fromX: item.x,
        toX: neighbor.x,
        level,
        hook,
      });
    }
  }

  // Finalize TabEngravingEvent and TabRhythmInfo
  const events: TabEngravingEvent[] = [];
  const eventMap: Record<string, TabEngravingEvent> = {};
  const rhythms: Record<string, TabRhythmInfo> = {};

  for (let i = 0; i < provisionalEvents.length; i++) {
    const item = provisionalEvents[i]!;
    const isBeamed = beamedIndexSet.has(i);
    const rhythm: TabRhythmInfo = {
      eventId: item.event.id,
      durationValue: item.rawRhythm.durationValue,
      flags: item.rawRhythm.flags,
      dots: item.rawRhythm.dots,
      hasStem: item.rawRhythm.hasStem,
      beamed: isBeamed,
      unbeamedFlags: isBeamed ? 0 : item.rawRhythm.flags,
    };
    const engEvent: TabEngravingEvent = {
      event: item.event,
      id: item.event.id,
      bar: item.event.bar,
      measureIndex: item.measureIndex,
      beat: item.event.beat,
      timeSec: item.event.timeSec,
      x: item.x,
      brushOffset: item.brushOffset,
      rhythm,
    };
    events.push(engEvent);
    eventMap[engEvent.id] = engEvent;
    rhythms[engEvent.id] = rhythm;
  }

  // Build Rest Markers for empty beats in each bar
  const rests: TabRestMarker[] = [];
  let restSeq = 0;
  const nextRestId = () => `rest-${++restSeq}`;

  const eventsByBar = new Map<number, TabEngravingEvent[]>();
  for (const ev of events) {
    const list = eventsByBar.get(ev.bar);
    if (list) list.push(ev);
    else eventsByBar.set(ev.bar, [ev]);
  }

  for (const measure of measures) {
    const barEvents = eventsByBar.get(measure.bar) ?? [];
    if (barEvents.length === 0) {
      rests.push(
        ...buildRestMarkersForGap(
          measure.bar,
          1,
          1 + beatsPerBar,
          measure,
          secPerBeat,
          pixelsPerSec,
          beatsPerBar,
          nextRestId
        )
      );
      continue;
    }

    let beatCursor = 1;
    const barEndBeat = 1 + beatsPerBar;
    for (const ev of barEvents) {
      if (ev.beat - beatCursor >= 0.25 - 1e-3) {
        rests.push(
          ...buildRestMarkersForGap(
            measure.bar,
            beatCursor,
            ev.beat,
            measure,
            secPerBeat,
            pixelsPerSec,
            beatsPerBar,
            nextRestId
          )
        );
      }
      beatCursor = Math.max(beatCursor, ev.beat + ev.event.durationBeats);
    }
    if (barEndBeat - beatCursor >= 0.25 - 1e-3) {
      rests.push(
        ...buildRestMarkersForGap(
          measure.bar,
          beatCursor,
          barEndBeat,
          measure,
          secPerBeat,
          pixelsPerSec,
          beatsPerBar,
          nextRestId
        )
      );
    }
  }

  // Build Brush & Arpeggio Markers (placed to the RIGHT / after fret digits)
  const brushes: TabBrushMarker[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    const tech = ev.event.technique;
    const notes = ev.event.notes;
    if (notes.length === 0) continue;

    let kind: 'brush' | 'arpeggio' | null = null;
    let direction: 'down' | 'up' = 'down';

    if (tech === 'strum_down') {
      kind = 'brush';
      direction = 'down';
    } else if (tech === 'strum_up') {
      kind = 'brush';
      direction = 'up';
    } else if (tech === 'pluck' && notes.length >= 3) {
      kind = 'arpeggio';
      direction = 'down';
    }

    if (!kind) continue;

    const rows = notes.map((n) => stringIndexToTabRow(n.stringIndex));
    const topRow = Math.min(...rows) as 0 | 1 | 2 | 3;
    const bottomRow = Math.max(...rows) as 0 | 1 | 2 | 3;

    // Keep brush cleanly to the right of fret digits while respecting bar rightMargin & next note
    const measure = measures[ev.measureIndex]!;
    const hasDoubleDigit = notes.some((n) => n.fret >= 10);
    const minClearance = (hasDoubleDigit ? 15 : 11) * zoom;
    const maxBarX = measure.right - 4 * zoom;
    const nextEv = i + 1 < events.length && events[i + 1]!.bar === ev.bar ? events[i + 1] : undefined;
    const nextClearLeft = nextEv
      ? nextEv.x - (nextEv.event.notes.some((n) => n.fret >= 10) ? 13 : 9) * zoom
      : maxBarX;
    const maxAllowedX = Math.min(maxBarX, nextClearLeft);
    const rawTargetX = ev.x + ev.brushOffset;
    const brushX = Math.max(ev.x + minClearance, Math.min(rawTargetX, maxAllowedX));
    const effectiveOffset = brushX - ev.x;

    brushes.push({
      eventId: ev.id,
      bar: ev.bar,
      x: brushX,
      offsetX: effectiveOffset,
      kind,
      direction,
      topRow,
      bottomRow,
    });
  }

  // Build Slide / Hammer-On / Pull-Off Connectors
  const connectors: TabConnectorMarker[] = [];
  const seenConnectorKeys = new Set<string>();
  const CONNECTOR_LABELS: Record<TabConnectorKind, 'S' | 'H' | 'P'> = {
    slide: 'S',
    hammer: 'H',
    pull: 'P',
  };

  for (let i = 0; i < events.length; i++) {
    const curr = events[i]!;
    const tech = curr.event.technique;
    if (tech !== 'slide' && tech !== 'hammer' && tech !== 'pull') continue;

    const kind: TabConnectorKind = tech;
    const prev = i > 0 ? events[i - 1] : undefined;
    const next = i + 1 < events.length ? events[i + 1] : undefined;

    let matchedFromPrev = false;
    if (prev) {
      for (const currNote of curr.event.notes) {
        if (currNote.fret < 0) continue;
        const prevNote = prev.event.notes.find(
          (n) => n.stringIndex === currNote.stringIndex && n.fret >= 0
        );
        if (!prevNote) continue;
        matchedFromPrev = true;
        const key = `${prev.id}->${curr.id}:s${currNote.stringIndex}`;
        if (seenConnectorKeys.has(key)) continue;
        seenConnectorKeys.add(key);

        connectors.push({
          id: `conn-${connectors.length + 1}`,
          fromEventId: prev.id,
          toEventId: curr.id,
          bar: curr.bar,
          kind,
          label: CONNECTOR_LABELS[kind],
          stringIndex: currNote.stringIndex,
          row: stringIndexToTabRow(currNote.stringIndex),
          fromX: prev.x,
          toX: curr.x,
          fromFret: prevNote.fret,
          toFret: currNote.fret,
          direction:
            kind === 'slide'
              ? currNote.fret >= prevNote.fret
                ? 'up'
                : 'down'
              : undefined,
        });
      }
    }

    // Fallback when the technique tag was authored on the origin event instead of destination
    if (!matchedFromPrev && next) {
      for (const currNote of curr.event.notes) {
        if (currNote.fret < 0) continue;
        const nextNote = next.event.notes.find(
          (n) => n.stringIndex === currNote.stringIndex && n.fret >= 0
        );
        if (!nextNote) continue;
        const key = `${curr.id}->${next.id}:s${currNote.stringIndex}`;
        if (seenConnectorKeys.has(key)) continue;
        seenConnectorKeys.add(key);

        connectors.push({
          id: `conn-${connectors.length + 1}`,
          fromEventId: curr.id,
          toEventId: next.id,
          bar: curr.bar,
          kind,
          label: CONNECTOR_LABELS[kind],
          stringIndex: currNote.stringIndex,
          row: stringIndexToTabRow(currNote.stringIndex),
          fromX: curr.x,
          toX: next.x,
          fromFret: currNote.fret,
          toFret: nextNote.fret,
          direction:
            kind === 'slide'
              ? nextNote.fret >= currNote.fret
                ? 'up'
                : 'down'
              : undefined,
        });
      }
    }
  }

  // Build strictly monotonic piecewise-linear anchors for positionAt / timeAt
  const rawAnchors: TimelineAnchor[] = [];
  for (const measure of measures) {
    const barEvents = eventsByBar.get(measure.bar);
    if (!barEvents || barEvents.length === 0) {
      rawAnchors.push({ time: measure.startSec, x: measure.contentLeft });
    } else {
      for (const ev of barEvents) {
        rawAnchors.push({ time: ev.timeSec, x: ev.x });
      }
    }
  }
  rawAnchors.sort((a, b) => a.time - b.time || a.x - b.x);

  const anchors: TimelineAnchor[] = [];
  const pushAnchor = (time: number, x: number) => {
    if (anchors.length === 0) {
      anchors.push({ time, x });
      return;
    }
    const prev = anchors[anchors.length - 1]!;
    if (time > prev.time + 1e-9 && x > prev.x + 1e-9) {
      anchors.push({ time, x });
    }
  };

  const firstMeasure = measures[0]!;
  if (rawAnchors.length === 0 || rawAnchors[0]!.time > 1e-9) {
    pushAnchor(0, firstMeasure.contentLeft);
  }
  for (const a of rawAnchors) {
    pushAnchor(a.time, a.x);
  }
  const lastAnchor = anchors[anchors.length - 1]!;
  if (totalDurationSec > lastAnchor.time + 1e-9) {
    const finalX = Math.max(lastMeasure.right, lastAnchor.x + 1);
    pushAnchor(totalDurationSec, finalX);
  } else if (anchors.length === 1) {
    anchors.push({
      time: lastAnchor.time + Math.max(secPerBar, 1),
      x: Math.max(lastMeasure.right, lastAnchor.x + pixelsPerSec),
    });
  }

  const minTime = anchors[0]!.time;
  const maxTime = anchors[anchors.length - 1]!.time;
  const minX = anchors[0]!.x;
  const maxX = anchors[anchors.length - 1]!.x;

  const positionAt = (timeSec: number): number => {
    const t = Math.max(minTime, Math.min(maxTime, timeSec));
    let low = 0;
    let high = anchors.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (anchors[mid]!.time <= t) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    const a = anchors[low]!;
    const b = anchors[Math.min(low + 1, anchors.length - 1)]!;
    if (a === b || b.time === a.time) return a.x;
    return a.x + ((b.x - a.x) * (t - a.time)) / (b.time - a.time);
  };

  const timeAt = (virtualX: number): number => {
    const x = Math.max(minX, Math.min(maxX, virtualX));
    let low = 0;
    let high = anchors.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (anchors[mid]!.x <= x) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    const a = anchors[low]!;
    const b = anchors[Math.min(low + 1, anchors.length - 1)]!;
    if (a === b || b.x === a.x) return a.time;
    return a.time + ((b.time - a.time) * (x - a.x)) / (b.x - a.x);
  };

  return {
    zoom,
    pixelsPerSec,
    leftMargin,
    rightMargin,
    durationSec: totalDurationSec,
    totalWidth,
    measures,
    events,
    eventMap,
    rhythms,
    beamGroups,
    beamSegments,
    rests,
    brushes,
    connectors,
    positionAt,
    timeAt,
  };
}

// ---------------------------------------------------------------------------
// Jianpu (Numbered Musical Notation) Derivation
// ---------------------------------------------------------------------------

export interface JianpuEntry {
  readonly eventId: string;
  readonly bar: number;
  readonly beat: number;
  readonly timeSec: number;
  readonly durationBeats: number;
  readonly midi: number;
  /** Scale degree '1'..'7', '0' for rest, or 'X' for muted/chuck. */
  readonly degree: string;
  /** Accidental prefix: '', '#', or 'b'. */
  readonly accidental: '' | '#' | 'b';
  /** Display label combining accidental + degree (e.g. '1', '#4', 'b7', 'X'). */
  readonly label: string;
  /** Relative octave offset (0 = middle octave, >0 dots above, <0 dots below). */
  readonly octave: number;
  readonly octaveDotsAbove: number;
  readonly octaveDotsBelow: number;
  /** Rhythm underlines (0 = quarter+, 1 = 8th, 2 = 16th, 3 = 32nd). */
  readonly underlines: number;
  /** Augmentation dots (0 or 1). */
  readonly dots: number;
  /** Trailing sustain dashes for half/whole notes (0, 1, 2, or 3). */
  readonly dashCount: number;
}

const NATURAL_SEMITONES: readonly number[] = [0, 2, 4, 5, 7, 9, 11];
const SHARP_ORDER: readonly number[] = [3, 0, 4, 1, 5, 2, 6];
const FLAT_ORDER: readonly number[] = [6, 2, 5, 1, 4, 0, 3];

/** Maps song key strings to circle-of-fifths key signatures (-7..+7). Minor keys use relative major. */
const KEY_TO_FIFTHS: Readonly<Record<string, number>> = {
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  'F#': 6,
  Gb: -6,
  'C#': 7,
  Db: -5,
  F: -1,
  Bb: -2,
  Eb: -3,
  Ab: -4,
  Cb: -7,
  // Relative minor keys
  Am: 0,
  Em: 1,
  Bm: 2,
  'F#m': 3,
  'C#m': 4,
  'G#m': 5,
  'D#m': 6,
  Ebm: -6,
  Dm: -1,
  Gm: -2,
  Cm: -3,
  Fm: -4,
  Bbm: -5,
  Abm: -7,
};

function modulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function parseKeySignatureFifths(keyString: string | undefined): number {
  if (!keyString) return 0;
  const trimmed = keyString.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (trimmed in KEY_TO_FIFTHS) {
    return KEY_TO_FIFTHS[trimmed]!;
  }
  const match = trimmed.match(/^([A-Ga-g])([#b]?)(m|min|minor)?/i);
  if (!match) return 0;
  const root = match[1]!.toUpperCase() + (match[2] ?? '');
  const isMinor = Boolean(match[3]);
  const normalized = isMinor ? `${root}m` : root;
  return KEY_TO_FIFTHS[normalized] ?? 0;
}

function midiToJianpuPitch(
  midi: number,
  keySignature: number
): { degree: string; accidental: '' | '#' | 'b'; label: string; octave: number } {
  const key = Number.isInteger(keySignature) && Math.abs(keySignature) <= 7 ? keySignature : 0;
  const signature = (key < 0 ? FLAT_ORDER : SHARP_ORDER).slice(0, Math.abs(key));
  const keyOffset = (deg: number) => (signature.includes(deg) ? Math.sign(key) : 0);

  // Jianpu uses relative major as 1
  const tonic = modulo(key * 4, 7);
  const tonicMidi = 60 + NATURAL_SEMITONES[tonic]! + keyOffset(tonic);

  const candidates = NATURAL_SEMITONES.map((semitone, deg) => ({
    deg,
    offset: modulo(midi - semitone + 6, 12) - 6,
  })).filter((c) => Math.abs(c.offset) <= 2);

  const preferred = candidates.find(({ deg, offset }) => offset === keyOffset(deg));
  const chosen =
    preferred ??
    candidates.find((c) => c.offset === 0) ??
    candidates.find((c) => c.offset === (key < 0 ? -1 : 1)) ??
    candidates[0]!;

  const difference = chosen.offset - keyOffset(chosen.deg);
  const accidental: '' | '#' | 'b' =
    difference > 0 ? '#' : difference < 0 ? 'b' : '';
  const degree = String(modulo(chosen.deg - tonic, 7) + 1);
  const octave = Math.floor((midi - difference - tonicMidi) / 12);

  return {
    degree,
    accidental,
    label: `${accidental}${degree}`,
    octave,
  };
}

/**
 * Derives key-signature-aware Jianpu (numbered notation) entries for each TabEvent.
 * Uses the highest sounding MIDI note in each event as the melody pitch, preserving
 * octave dots, #/b accidentals, rhythm underlines, augmentation dots, and sustain dashes.
 */
export function deriveJianpuEntries(
  song: UkuSong,
  tabEvents: readonly TabEvent[]
): JianpuEntry[] {
  const keySignature = parseKeySignatureFifths(song.meta.key);
  const sorted = [...tabEvents].sort((a, b) => a.timeSec - b.timeSec);
  const entries: JianpuEntry[] = [];

  for (const ev of sorted) {
    const rhythm = classifyDurationBeats(ev.durationBeats);
    const pitchedNotes = ev.notes.filter((n) => n.fret >= 0 && n.midi > 0);
    const isMuted = ev.technique === 'chuck' || (ev.notes.length > 0 && pitchedNotes.length === 0);

    // Sustain dashes for half / dotted-half / whole notes (>= 2 beats)
    const dashCount =
      ev.durationBeats >= 2 - 1e-3 ? Math.max(0, Math.round(ev.durationBeats) - 1) : 0;
    // In Jianpu, dotted half (3 beats) uses 2 dashes (`1 - -`) rather than a dot
    const dots = dashCount > 0 ? 0 : rhythm.dots;

    if (pitchedNotes.length === 0) {
      const degree = isMuted ? 'X' : '0';
      entries.push({
        eventId: ev.id,
        bar: ev.bar,
        beat: ev.beat,
        timeSec: ev.timeSec,
        durationBeats: ev.durationBeats,
        midi: 0,
        degree,
        accidental: '',
        label: degree,
        octave: 0,
        octaveDotsAbove: 0,
        octaveDotsBelow: 0,
        underlines: rhythm.flags,
        dots,
        dashCount,
      });
      continue;
    }

    const melodyMidi = Math.max(...pitchedNotes.map((n) => n.midi));
    const pitch = midiToJianpuPitch(melodyMidi, keySignature);

    entries.push({
      eventId: ev.id,
      bar: ev.bar,
      beat: ev.beat,
      timeSec: ev.timeSec,
      durationBeats: ev.durationBeats,
      midi: melodyMidi,
      degree: pitch.degree,
      accidental: pitch.accidental,
      label: pitch.label,
      octave: pitch.octave,
      octaveDotsAbove: Math.max(0, pitch.octave),
      octaveDotsBelow: Math.max(0, -pitch.octave),
      underlines: rhythm.flags,
      dots,
      dashCount,
    });
  }

  return entries;
}
