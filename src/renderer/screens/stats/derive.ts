/**
 * Pure derivations from UsageStats: the selected range's days (gaps filled with zero days), KPI figures,
 * the series colours per model, the current streak and the heatmap grid. No reactivity here; the screen
 * wraps these in memos.
 */
import type { UsageStats, UsageStatsDay, UsageTokens } from '@engine/unify/requests/stats';
import { addDays, dateKey, parseDateKey } from './format';

export type RangeId = '7' | '30' | '90' | 'all';

export const rangeOptions: { value: RangeId; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];

/** Series slots for the daily chart and the model list. Colour follows the model (all-time rank), not the range. */
export const seriesCount = 4;
export const otherSeries = 'Other';

export interface SeriesInfo {
  name: string;
  /** CSS class carrying the colour: stats-series-1..4, stats-series-other. */
  colorClass: string;
}

/** The all-time top models get their own colour; everything else folds into Other. */
export function seriesFor(stats: UsageStats): SeriesInfo[] {
  const top = stats.models.slice(0, seriesCount).map((model, index) => ({
    name: model.model,
    colorClass: `stats-series-${index + 1}`,
  }));
  if (stats.models.length > seriesCount) {
    top.push({
      name: otherSeries,
      colorClass: 'stats-series-other',
    });
  }
  return top;
}

export function seriesClassFor(stats: UsageStats, model: string): string {
  const index = stats.models.findIndex(entry => entry.model === model);
  return index >= 0 && index < seriesCount ? `stats-series-${index + 1}` : 'stats-series-other';
}

/** A day of the range; days without usage are filled in with zeros. */
export interface RangeDay {
  date: Date;
  key: string;
  day: UsageStatsDay | undefined;
}

function emptyTokens(): UsageTokens {
  return {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    total: 0,
  };
}

/** How many days the range spans, ending today. "All" reaches back to the first logged day (at least 7). */
export function rangeLength(stats: UsageStats, range: RangeId, today: Date): number {
  if (range !== 'all') return Number(range);
  const first = stats.days[0];
  if (!first) return 7;
  const span = Math.round((today.getTime() - parseDateKey(first.date).getTime()) / 86400000) + 1;
  return Math.max(7, span);
}

/** The last `length` days ending today, oldest first, with zero days filled in. */
export function denseDays(stats: UsageStats, length: number, today: Date): RangeDay[] {
  const byKey = new Map(stats.days.map(day => [day.date, day]));
  const list: RangeDay[] = [];
  for (let offset = length - 1; offset >= 0; offset -= 1) {
    const date = addDays(today, -offset);
    const key = dateKey(date);
    list.push({
      date,
      key,
      day: byKey.get(key),
    });
  }
  return list;
}

export interface RangeSummary extends UsageTokens {
  turns: number;
  activeDays: number;
  /** Total tokens per model in the range, most first. */
  models: { model: string; total: number }[];
  busiest: UsageStatsDay | undefined;
}

export function summarize(days: RangeDay[]): RangeSummary {
  const summary: RangeSummary = {
    ...emptyTokens(),
    turns: 0,
    activeDays: 0,
    models: [],
    busiest: undefined,
  };
  const models = new Map<string, number>();
  for (const { day } of days) {
    if (!day) continue;
    summary.input += day.input;
    summary.cacheRead += day.cacheRead;
    summary.cacheWrite += day.cacheWrite;
    summary.output += day.output;
    summary.total += day.total;
    summary.turns += day.turns;
    summary.activeDays += 1;
    if (!summary.busiest || day.total > summary.busiest.total) summary.busiest = day;
    for (const [model, total] of Object.entries(day.byModel)) models.set(model, (models.get(model) ?? 0) + total);
  }
  summary.models = [...models.entries()]
    .map(([model, total]) => ({ model, total }))
    .sort((a, b) => b.total - a.total);
  return summary;
}

/** Consecutive days with usage ending today, or ending yesterday when today has none yet. */
export function currentStreak(stats: UsageStats, today: Date): number {
  const active = new Set(stats.days.map(day => day.date));
  let cursor = active.has(dateKey(today)) ? today : addDays(today, -1);
  let streak = 0;
  while (active.has(dateKey(cursor))) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

// ---------------------------------------------------------------------------------------------------------------
// Heatmap

export const heatmapWeeks = 53;

export type HeatmapMetric = 'total' | 'output';

export interface HeatmapCell {
  key: string;
  date: Date;
  week: number;
  /** 0 = Sunday. */
  weekday: number;
  day: UsageStatsDay | undefined;
}

export interface HeatmapGrid {
  cells: HeatmapCell[];
  months: { week: number; label: string }[];
}

/** 53 weeks ending with today's week, weeks starting Sunday. Days after today are left out. */
export function heatmapGrid(stats: UsageStats, today: Date, monthLabel: (date: Date) => string): HeatmapGrid {
  const byKey = new Map(stats.days.map(day => [day.date, day]));
  const start = addDays(today, -today.getDay() - (heatmapWeeks - 1) * 7);
  const cells: HeatmapCell[] = [];
  const months: { week: number; label: string }[] = [];
  let previousMonth = -1;
  for (let week = 0; week < heatmapWeeks; week += 1) {
    const weekStart = addDays(start, week * 7);
    // A month is labelled on the first week that starts in it.
    if (weekStart.getMonth() !== previousMonth) {
      months.push({
        week,
        label: monthLabel(weekStart),
      });
      previousMonth = weekStart.getMonth();
    }
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const date = addDays(weekStart, weekday);
      if (date.getTime() > today.getTime()) break;
      const key = dateKey(date);
      cells.push({
        key,
        date,
        week,
        weekday,
        day: byKey.get(key),
      });
    }
  }
  // A label squeezed into the first column or two would collide with the next one.
  if (months.length > 1 && months[1].week - months[0].week < 3) months.shift();
  return {
    cells,
    months,
  };
}

/** Thresholds for levels 2..4 from the quartiles of the non-zero values, so one huge day doesn't wash out the rest. */
export function levelThresholds(values: number[]): number[] {
  const sorted = values.filter(value => value > 0).sort((a, b) => a - b);
  if (!sorted.length) return [0, 0, 0];
  const quantile = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return [quantile(0.25), quantile(0.5), quantile(0.75)];
}

/** 0 = no usage, 1..4 = intensity. */
export function levelFor(value: number, thresholds: number[]): number {
  if (value <= 0) return 0;
  if (value < thresholds[0]) return 1;
  if (value < thresholds[1]) return 2;
  if (value < thresholds[2]) return 3;
  return 4;
}

/** The model with the most tokens on a day. */
export function topModel(day: UsageStatsDay): string | undefined {
  let best: string | undefined;
  let bestTotal = -1;
  for (const [model, total] of Object.entries(day.byModel)) {
    if (total > bestTotal) {
      best = model;
      bestTotal = total;
    }
  }
  return best;
}

export const kindLabels: Record<string, string> = {
  main: 'Main',
  subagent: 'Subagents',
  explorer: 'Explorer',
  keepalive: 'Keep-alive',
  oneshot: 'One-shot',
};
