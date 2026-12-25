/**
 * Axis arithmetic for the page charts: round tick values, ticks on calendar days and months, and tick text that says
 * no more digits than the step needs.
 *
 *   niceScale(0, 1130, 4)                      { min: 0, max: 1200, ticks: [0, 300, 600, 900, 1200] }
 *   tickTexts([0, 0.5, 1], { unit: 's' })      ["0 s", "0.5 s", "1 s"]
 *   timeTicks(start, end, 6)                   at most 6 days, weeks or months
 */
import type { BlockFormat } from '../../../../protocol';
import { formatDate, formatValue } from '../format';

export interface Domain {
  min: number;
  max: number;
}

export interface NiceScale extends Domain {
  ticks: number[];
}

export const hour = 3_600_000;
export const day = 24 * hour;

const roundSteps = [1, 2, 2.5, 3, 5, 10];
/** Seconds that read well as a duration. */
const durationSteps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400];

function clean(value: number): number {
  return Number(value.toPrecision(12));
}

function niceStep(rough: number, duration: boolean): number {
  if (duration && rough > 0.5 && rough <= 86_400) {
    return durationSteps.find(step => step >= rough) ?? 86_400;
  }
  const base = 10 ** Math.floor(Math.log10(rough));
  const factor = roundSteps.find(step => step * base >= rough * 0.999) ?? 10;
  return clean(factor * base);
}

export interface NiceOptions {
  duration?: boolean;
  /** Counts: never a step below 1. */
  whole?: boolean;
}

/** Round limits around min..max with at most about `count` steps between them. */
export function niceScale(min: number, max: number, count: number, options: NiceOptions = {}): NiceScale {
  let low = min;
  let high = max;
  if (low === high) {
    const room = Math.abs(low) * 0.1 || 1;
    low = low === 0 ? 0 : low - room;
    high += room;
  }
  const nice = niceStep((high - low) / Math.max(1, count), Boolean(options.duration));
  const step = options.whole ? Math.max(1, Math.ceil(nice)) : nice;
  const first = Math.floor(clean(low / step));
  const last = Math.max(first + 1, Math.ceil(clean(high / step)));
  const ticks = Array.from({ length: last - first + 1 }, (_, index) => clean((first + index) * step));
  return {
    min: ticks[0],
    max: ticks[ticks.length - 1],
    ticks,
  };
}

/** Where a value lies between two pixels. */
export function project(value: number, domain: Domain, start: number, end: number): number {
  const span = domain.max - domain.min;
  return span ? start + (value - domain.min) / span * (end - start) : (start + end) / 2;
}

function decimals(value: number): number {
  for (let digits = 0; digits < 8; digits++) {
    const factor = 10 ** digits;
    if (Math.abs(Math.round(value * factor) / factor - value) < Math.abs(value) * 1e-6) {
      return digits;
    }
  }
  return 8;
}

/** Units longer than this would repeat a word on every tick; the chart says them once above the axis. */
const longestTickUnit = 2;

export function axisUnit(format: BlockFormat): string | undefined {
  return format.unit && format.unit.length > longestTickUnit ? format.unit : undefined;
}

/** Ticks as text: short for large numbers, and only the decimals their step needs. */
export function tickTexts(ticks: readonly number[], format: BlockFormat): string[] {
  if (format.format === 'duration') {
    return ticks.map(tick => (tick === 0 ? '0' : formatValue(tick, { format: 'duration' })));
  }
  const percent = format.format === 'percent';
  const largest = Math.max(...ticks.map(Math.abs));
  const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : largest;
  const compact = !percent && largest >= 10_000;
  const scale = compact ? 1000 ** Math.min(4, Math.floor(Math.log10(largest) / 3)) : 1;
  const wide = compact ? 'compact' : 'number';
  return ticks.map(tick => formatValue(tick, {
    format: percent ? 'percent' : wide,
    digits: decimals(step / scale),
    prefix: format.prefix,
    unit: axisUnit(format) ? undefined : format.unit,
  }));
}

export interface TimeTick {
  time: number;
  text: string;
}

const daySteps = [hour, 3 * hour, 6 * hour, 12 * hour, day, 2 * day, 4 * day, 7 * day, 14 * day];
const monthSteps = [1, 2, 3, 6, 12, 24, 60, 120];

function clockText(time: number): string {
  return new Date(time).toISOString().slice(11, 16);
}

function isMidnight(time: number): boolean {
  return time % day === 0;
}

function monthText(time: number, step: number): string {
  const date = new Date(time);
  if (step >= 12) {
    return String(date.getUTCFullYear());
  }
  const month = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short' }).format(time);
  return date.getUTCMonth() === 0 ? `${month} ${date.getUTCFullYear()}` : month;
}

function monthTicks(start: number, end: number, step: number): TimeTick[] {
  const first = new Date(start);
  const ticks: TimeTick[] = [];
  for (let month = Math.ceil((first.getUTCFullYear() * 12 + first.getUTCMonth()) / step) * step; ; month += step) {
    const time = Date.UTC(Math.floor(month / 12), month % 12, 1);
    if (time > end) {
      return ticks;
    }
    if (time >= start) {
      ticks.push({ time, text: monthText(time, step) });
    }
  }
}

/** Ticks from `start` on, no closer than `smallest` (the data's own spacing), at most `count`. */
export function timeTicks(start: number, end: number, count: number, smallest = 0): TimeTick[] {
  const span = end - start;
  // A step longer than the whole span would leave one lone label.
  const step = daySteps.find(candidate => (
    candidate >= smallest * 0.99
    && span / candidate + 1 <= count
    && (candidate <= span || !span)
  ));
  if (step) {
    return Array.from({ length: Math.floor(span / step) + 1 }, (_, index) => {
      const time = start + index * step;
      return {
        time,
        text: isMidnight(time) || step >= day ? formatDate(time) : clockText(time),
      };
    });
  }
  const months = span / (30.44 * day);
  const wanted = monthSteps.find(candidate => months / candidate <= count) ?? monthSteps[monthSteps.length - 1];
  const ticks = monthTicks(start, end, wanted);
  // Room for one or two labels only: the first and last day say more than a lone month.
  return ticks.length > 1 ? ticks : [start, end].map(time => ({ time, text: formatDate(time) }));
}

/** The full name of a moment, for tooltips. */
export function momentText(time: number): string {
  return isMidnight(time) ? formatDate(time, true) : `${formatDate(time, true)}, ${clockText(time)}`;
}
