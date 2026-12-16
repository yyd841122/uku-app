/**
 * Score Health Gate (H4).
 * Evaluates any UkuSong (builtin, ChordPro import, or AI-transcribed) into a
 * 3-state health report ('ready' | 'needs_tuning' | 'insufficient') with
 * plain-Chinese diagnostics.
 */

import type { UkuSong } from '../../contracts';
import { getChordVoicing, getEnharmonicSymbol } from '../../data/chords-db';

export type ScoreHealthStatus = 'ready' | 'needs_tuning' | 'insufficient';
export type ScoreHealthSeverity = 'fatal' | 'warning';
export type ScoreHealthCategory = 'structure' | 'chord' | 'rhythm' | 'tab' | 'tempo';

export interface ScoreHealthIssue {
  readonly id: string;
  readonly severity: ScoreHealthSeverity;
  readonly category: ScoreHealthCategory;
  readonly bar?: number;
  readonly eventId?: string;
  readonly message: string;
  readonly suggestion?: string;
}

export interface ScoreHealthReport {
  readonly status: ScoreHealthStatus;
  readonly label: string;
  readonly summary: string;
  readonly issues: readonly ScoreHealthIssue[];
  readonly fatalCount: number;
  readonly warningCount: number;
}

const BEAT_CLOSURE_TOLERANCE = 0.25;

export function evaluateScoreHealth(song: UkuSong): ScoreHealthReport {
  const issues: ScoreHealthIssue[] = [];
  let seq = 0;
  const pushIssue = (issue: Omit<ScoreHealthIssue, 'id'>) => {
    seq += 1;
    issues.push({ id: `health-${seq}`, ...issue });
  };

  const chords = song.chords ?? [];
  const tabEvents = song.tabEvents ?? [];
  const bpm = song.meta?.bpm ?? 0;
  const durationSec = song.meta?.durationSec ?? 0;
  const beatsPerBar = song.meta?.timeSignature?.beatsPerBar ?? 0;

  // 1. Fatal structural checks
  if (chords.length === 0 && tabEvents.length === 0) {
    pushIssue({
      severity: 'fatal',
      category: 'structure',
      message: '曲谱里没有任何和弦或四线谱音符，无法进入跟练。',
      suggestion: '请检查导入文本或重新上传音频扒谱。',
    });
  }

  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    pushIssue({
      severity: 'fatal',
      category: 'structure',
      message: '曲谱总时长无效（小于或等于 0 秒）。',
      suggestion: '请重新生成或核对曲谱时长。',
    });
  }

  if (!Number.isFinite(bpm) || bpm <= 0) {
    pushIssue({
      severity: 'fatal',
      category: 'tempo',
      message: '曲谱拍速（BPM）无效，无法计算节拍对齐。',
      suggestion: '请设置 45–210 之间的合理 BPM。',
    });
  }

  if (!Number.isFinite(beatsPerBar) || beatsPerBar <= 0) {
    pushIssue({
      severity: 'fatal',
      category: 'structure',
      message: '曲谱拍号无效，无法划分小节。',
    });
  }

  // 2. Extreme BPM warning (half-time / double-time check)
  if (Number.isFinite(bpm) && bpm > 0 && (bpm < 45 || bpm > 210)) {
    pushIssue({
      severity: 'warning',
      category: 'tempo',
      message: `当前拍速为 ${Math.round(bpm)} BPM，超出常规范围（45–210）。`,
      suggestion: '建议核对 AI 扒谱是否误识别成了半速（×0.5）或倍速（×2）。',
    });
  }

  // 3. Unknown chords against 552-chord library
  for (const chord of chords) {
    const voicing = getChordVoicing(chord.symbol);
    if (!voicing) {
      const enh = getEnharmonicSymbol(chord.symbol);
      const enhFound = enh ? getChordVoicing(enh) : undefined;
      pushIssue({
        severity: 'warning',
        category: 'chord',
        bar: chord.bar,
        eventId: chord.id,
        message: `第 ${chord.bar} 小节出现陌生和弦「${chord.symbol}」，552 和弦库暂未收录。`,
        suggestion: enhFound
          ? `建议替换为等音和弦「${enhFound.symbol}」。`
          : '建议开启「点音微调」替换为常用和弦指型。',
      });
    }
  }

  // 4. Per-bar beat closure check (tolerance +-0.25 beats)
  if (Number.isFinite(beatsPerBar) && beatsPerBar > 0) {
    if (chords.length > 0) {
      const barSums = new Map<number, number>();
      for (const c of chords) {
        barSums.set(c.bar, (barSums.get(c.bar) ?? 0) + c.durationBeats);
      }
      for (const [bar, sum] of barSums.entries()) {
        if (Math.abs(sum - beatsPerBar) > BEAT_CLOSURE_TOLERANCE) {
          pushIssue({
            severity: 'warning',
            category: 'rhythm',
            bar,
            message: `第 ${bar} 小节和弦总拍数为 ${Math.round(sum * 100) / 100} 拍（本曲每小节应为 ${beatsPerBar} 拍）。`,
            suggestion: '小节拍长未闭合，跟弹滚谱可能轻微错拍，可点音微调。',
          });
        }
      }
    }

    if (tabEvents.length > 0) {
      const barSums = new Map<number, number>();
      for (const ev of tabEvents) {
        barSums.set(ev.bar, (barSums.get(ev.bar) ?? 0) + ev.durationBeats);
      }
      for (const [bar, sum] of barSums.entries()) {
        if (Math.abs(sum - beatsPerBar) > BEAT_CLOSURE_TOLERANCE) {
          pushIssue({
            severity: 'warning',
            category: 'rhythm',
            bar,
            message: `第 ${bar} 小节四线谱总拍数为 ${Math.round(sum * 100) / 100} 拍（本曲每小节应为 ${beatsPerBar} 拍）。`,
            suggestion: '建议用「点音微调」调整该小节音符拍位或时值。',
          });
        }
      }
    }
  }

  // 5. Tab fret bounds (-1..18) and same-string simultaneous collision
  for (const ev of tabEvents) {
    const seenStrings = new Set<number>();
    for (const note of ev.notes) {
      if (!Number.isFinite(note.fret) || note.fret < -1 || note.fret > 18) {
        pushIssue({
          severity: 'warning',
          category: 'tab',
          bar: ev.bar,
          eventId: ev.id,
          message: `第 ${ev.bar} 小节四线谱出现越界品位（${note.fret} 品，尤克里里常规为 0–18 品或 -1 闷音）。`,
          suggestion: '建议开启「点音微调」把该品位改回可弹范围。',
        });
      }
      if (seenStrings.has(note.stringIndex)) {
        const stringNum = 4 - note.stringIndex;
        pushIssue({
          severity: 'warning',
          category: 'tab',
          bar: ev.bar,
          eventId: ev.id,
          message: `第 ${ev.bar} 小节同一拍内第 ${stringNum} 弦出现重复音符冲突。`,
          suggestion: '同一根弦不能同时按两个品，建议删除多余音符或换弦。',
        });
      }
      seenStrings.add(note.stringIndex);
    }
  }

  // 6. Timeline monotonicity check
  for (let i = 1; i < chords.length; i++) {
    if (chords[i]!.timeSec < chords[i - 1]!.timeSec - 1e-4) {
      pushIssue({
        severity: 'warning',
        category: 'rhythm',
        bar: chords[i]!.bar,
        eventId: chords[i]!.id,
        message: `第 ${chords[i]!.bar} 小节和弦时间轴出现逆序，可能影响自动滚谱。`,
      });
    }
  }

  for (let i = 1; i < tabEvents.length; i++) {
    if (tabEvents[i]!.timeSec < tabEvents[i - 1]!.timeSec - 1e-4) {
      pushIssue({
        severity: 'warning',
        category: 'rhythm',
        bar: tabEvents[i]!.bar,
        eventId: tabEvents[i]!.id,
        message: `第 ${tabEvents[i]!.bar} 小节四线谱时间轴出现逆序，可能影响自动滚谱。`,
      });
    }
  }

  const fatalCount = issues.filter((i) => i.severity === 'fatal').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  if (fatalCount > 0) {
    return {
      status: 'insufficient',
      label: '资料不足',
      summary: `发现 ${fatalCount} 项结构缺失，暂无法正常跟练。`,
      issues,
      fatalCount,
      warningCount,
    };
  }

  if (warningCount > 0) {
    return {
      status: 'needs_tuning',
      label: '需微调',
      summary: `可进入跟练，但发现 ${warningCount} 处建议微调的小问题。`,
      issues,
      fatalCount,
      warningCount,
    };
  }

  return {
    status: 'ready',
    label: '体检通过·可练',
    summary: '结构、拍长、和弦与指法全部健康，可直接开始跟练。',
    issues,
    fatalCount: 0,
    warningCount: 0,
  };
}
