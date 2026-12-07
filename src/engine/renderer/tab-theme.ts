/**
 * Theme palettes for the Sheet-Music TAB Canvas 2D renderer.
 * Default theme is `'paper'` (warm cream sheet-music aesthetic) with an
 * optional `'dark'` studio slate toggle.
 */

import type { JudgementGrade } from '../../contracts';

export type TabThemeId = 'paper' | 'dark';

export interface TabGradeColor {
  readonly fill: string;
  readonly border: string;
  readonly text: string;
}

export interface TabThemePalette {
  readonly id: TabThemeId;
  readonly isDark: boolean;

  // Surfaces & Gutters
  readonly paperBg: string;
  readonly paperBgEnd: string;
  readonly surface: string;
  readonly softBg: string;
  readonly gutterBg: string;
  readonly gutterFade: string;
  readonly gutterBorder: string;

  // Ink & Typography
  readonly ink: string;
  readonly inkMuted: string;
  readonly fretHalo: string;
  readonly fretText: string;
  readonly fretActive: string;
  readonly barNumber: string;
  readonly beatLabel: string;
  readonly timeTick: string;
  readonly fingerHint: string;
  readonly fingerHintActive: string;

  // Staff & Barlines
  readonly staffLine: string;
  readonly staffLineOuter: string;
  readonly barLine: string;
  readonly beatLine: string;

  // Rhythm, Beams, Rests, Brushes & Connectors
  readonly stem: string;
  readonly stemActive: string;
  readonly beam: string;
  readonly rest: string;
  readonly restActive: string;
  readonly brush: string;
  readonly connector: string;

  // Chord Diagrams & Section Pills
  readonly chordName: string;
  readonly chordNameActive: string;
  readonly chordGrid: string;
  readonly chordDot: string;
  readonly chordOpen: string;
  readonly chordFretLabel: string;
  readonly sectionPillBg: string;
  readonly sectionPillBorder: string;
  readonly sectionPillText: string;

  // Playhead & Loop Range
  readonly playhead: string;
  readonly playheadGlow: string;
  readonly playheadLabelBg: string;
  readonly loopBandBg: string;
  readonly loopBorder: string;

  // Jianpu (Numbered Notation)
  readonly jianpuText: string;
  readonly jianpuActive: string;
  readonly jianpuUnderline: string;

  // Lyric Lane
  readonly lyricText: string;
  readonly lyricActive: string;
  readonly lyricBg: string;

  // Scoring & Wait-for-Note
  readonly wait: TabGradeColor;
  readonly grades: Readonly<Record<JudgementGrade, TabGradeColor>>;
}

const PAPER_THEME: TabThemePalette = {
  id: 'paper',
  isDark: false,

  paperBg: '#fffaf1',
  paperBgEnd: '#faf4e8',
  surface: '#fffaf3',
  softBg: '#f7e9d6',
  gutterBg: '#fffaf1',
  gutterFade: 'rgba(255, 250, 241, 0)',
  gutterBorder: '#e3d5be',

  ink: '#412719',
  inkMuted: '#765f4f',
  fretHalo: '#fffaf1',
  fretText: '#412719',
  fretActive: '#bc4037',
  barNumber: '#8d9682',
  beatLabel: '#8b9686',
  timeTick: '#9ca793',
  fingerHint: '#765f4f',
  fingerHintActive: '#bc4037',

  staffLine: '#9ba692',
  staffLineOuter: '#7e8c75',
  barLine: '#6e7c67',
  beatLine: 'rgba(139, 150, 134, 0.28)',

  stem: '#5c4b3c',
  stemActive: '#bc4037',
  beam: '#412719',
  rest: '#5c4b3c',
  restActive: '#bc4037',
  brush: '#6e7c67',
  connector: '#765f4f',

  chordName: '#412719',
  chordNameActive: '#bc4037',
  chordGrid: '#71836a',
  chordDot: '#374d3a',
  chordOpen: '#6d8067',
  chordFretLabel: '#765f4f',
  sectionPillBg: '#f7e9d6',
  sectionPillBorder: '#e2ccb0',
  sectionPillText: '#83360e',

  playhead: '#bc4037',
  playheadGlow: 'rgba(188, 64, 55, 0.16)',
  playheadLabelBg: '#fff9f2',
  loopBandBg: 'rgba(170, 74, 24, 0.10)',
  loopBorder: 'rgba(170, 74, 24, 0.55)',

  jianpuText: '#412719',
  jianpuActive: '#bc4037',
  jianpuUnderline: '#5c4b3c',

  lyricText: '#412719',
  lyricActive: '#bc4037',
  lyricBg: 'rgba(247, 233, 214, 0.55)',

  wait: {
    fill: 'rgba(217, 119, 6, 0.18)',
    border: '#d97706',
    text: '#92400e',
  },
  grades: {
    perfect: {
      fill: 'rgba(22, 163, 74, 0.18)',
      border: '#15803d',
      text: '#166534',
    },
    good: {
      fill: 'rgba(2, 132, 199, 0.16)',
      border: '#0369a1',
      text: '#075985',
    },
    early: {
      fill: 'rgba(217, 119, 6, 0.18)',
      border: '#b45309',
      text: '#92400e',
    },
    late: {
      fill: 'rgba(217, 119, 6, 0.18)',
      border: '#b45309',
      text: '#92400e',
    },
    wrong_chord: {
      fill: 'rgba(190, 18, 60, 0.15)',
      border: '#be123c',
      text: '#9f1239',
    },
    wrong_note: {
      fill: 'rgba(190, 18, 60, 0.15)',
      border: '#be123c',
      text: '#9f1239',
    },
    miss: {
      fill: 'rgba(190, 18, 60, 0.14)',
      border: '#be123c',
      text: '#9f1239',
    },
  },
};

const DARK_THEME: TabThemePalette = {
  id: 'dark',
  isDark: true,

  paperBg: '#0b1120',
  paperBgEnd: '#0f172a',
  surface: '#111827',
  softBg: '#1e293b',
  gutterBg: '#0b1120',
  gutterFade: 'rgba(11, 17, 32, 0)',
  gutterBorder: 'rgba(71, 85, 105, 0.65)',

  ink: '#e2e8f0',
  inkMuted: '#94a3b8',
  fretHalo: '#0b1120',
  fretText: '#f1f5f9',
  fretActive: '#38bdf8',
  barNumber: '#94a3b8',
  beatLabel: '#64748b',
  timeTick: '#64748b',
  fingerHint: '#a78bfa',
  fingerHintActive: '#7dd3fc',

  staffLine: 'rgba(148, 163, 184, 0.34)',
  staffLineOuter: 'rgba(148, 163, 184, 0.50)',
  barLine: 'rgba(148, 163, 184, 0.52)',
  beatLine: 'rgba(148, 163, 184, 0.15)',

  stem: '#94a3b8',
  stemActive: '#38bdf8',
  beam: '#cbd5e1',
  rest: '#94a3b8',
  restActive: '#38bdf8',
  brush: '#94a3b8',
  connector: '#cbd5e1',

  chordName: '#e2e8f0',
  chordNameActive: '#fde68a',
  chordGrid: '#64748b',
  chordDot: '#e2e8f0',
  chordOpen: '#94a3b8',
  chordFretLabel: '#94a3b8',
  sectionPillBg: 'rgba(30, 41, 59, 0.9)',
  sectionPillBorder: 'rgba(71, 85, 105, 0.7)',
  sectionPillText: '#cbd5e1',

  playhead: '#38bdf8',
  playheadGlow: 'rgba(56, 189, 248, 0.22)',
  playheadLabelBg: '#0f172a',
  loopBandBg: 'rgba(99, 102, 241, 0.14)',
  loopBorder: 'rgba(129, 140, 248, 0.65)',

  jianpuText: '#e2e8f0',
  jianpuActive: '#38bdf8',
  jianpuUnderline: '#94a3b8',

  lyricText: '#e2e8f0',
  lyricActive: '#38bdf8',
  lyricBg: 'rgba(15, 23, 42, 0.75)',

  wait: {
    fill: 'rgba(245, 158, 11, 0.28)',
    border: '#fbbf24',
    text: '#fef3c7',
  },
  grades: {
    perfect: {
      fill: 'rgba(16, 185, 129, 0.26)',
      border: '#10b981',
      text: '#34d399',
    },
    good: {
      fill: 'rgba(56, 189, 248, 0.24)',
      border: '#38bdf8',
      text: '#7dd3fc',
    },
    early: {
      fill: 'rgba(245, 158, 11, 0.24)',
      border: '#f59e0b',
      text: '#fbbf24',
    },
    late: {
      fill: 'rgba(245, 158, 11, 0.24)',
      border: '#f59e0b',
      text: '#fbbf24',
    },
    wrong_chord: {
      fill: 'rgba(244, 63, 94, 0.26)',
      border: '#f43f5e',
      text: '#fb7185',
    },
    wrong_note: {
      fill: 'rgba(244, 63, 94, 0.26)',
      border: '#f43f5e',
      text: '#fb7185',
    },
    miss: {
      fill: 'rgba(244, 63, 94, 0.18)',
      border: '#e11d48',
      text: '#fda4af',
    },
  },
};

export function getTabTheme(id: TabThemeId): TabThemePalette {
  return id === 'dark' ? DARK_THEME : PAPER_THEME;
}
