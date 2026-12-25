/**
 * What the charts share before drawing: points with a stable key and a place on the horizontal axis, value limits, and
 * the colours of series and groups.
 */
import type { ChartPoint } from '@engine/unify/pageScope';
import type { BlockFormat } from '../../../../protocol';
import { dateValue, formatDate, formatValue } from '../format';
import { day, momentText, type Domain, type NiceOptions } from './scale';

export type AxisKind = 'time' | 'number' | 'category';

export interface PlotPoint {
  /** Same key, same mark: it moves instead of being redrawn. */
  key: string;
  /** Milliseconds, a number, or the index of the category. */
  position: number;
  /** Short name on the axis. */
  text: string;
  /** Full name in the tooltip. */
  title: string;
  values: readonly (number | undefined)[];
}

export interface Plot {
  kind: AxisKind;
  points: PlotPoint[];
  /** The usual distance between neighbours, so a larger one is known to be a gap. */
  step: number;
}

const colorCount = 6;

/** Series and groups past the sixth share a neutral colour; a seventh hue could not be told apart. */
export function colorOf(index: number): string {
  return index < colorCount ? `var(--chart-${index + 1})` : 'var(--text3)';
}

/** ISO text, or a plain number so large that it can only be a moment (2001 to 2286 in milliseconds). */
export function momentOf(value: unknown): number | undefined {
  if (typeof value === 'number' && (value < 1e12 || value >= 1e13)) {
    return undefined;
  }
  return dateValue(value);
}

/** Unique keys for names that may repeat. */
export function uniqueKeys(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map(name => {
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return count ? `${name}#${count}` : name;
  });
}

function stepsBetween(positions: readonly number[]): number[] {
  return positions.slice(1).map((position, index) => position - positions[index]);
}

function middleStep(positions: readonly number[]): number {
  const steps = stepsBetween(positions).filter(step => step > 0).sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)] ?? day;
}

function smallestStep(positions: readonly number[]): number {
  return positions.length > 1 ? Math.min(...stepsBetween(positions)) : day;
}

/** Bars need a slot per step; irregular moments would leave slivers, so past this they stand side by side. */
const mostBarSlots = 400;

/** Bars sorted by something else than their date keep that order, as categories. */
function barsFollowTime(positions: readonly number[]): boolean {
  if (stepsBetween(positions).some(step => step <= 0)) {
    return false;
  }
  return (positions[positions.length - 1] - positions[0]) / smallestStep(positions) < mostBarSlots;
}

function xText(value: unknown): string {
  const moment = momentOf(value);
  return moment === undefined ? formatValue(value) : formatDate(moment);
}

function toPlotPoints(
  points: readonly ChartPoint[],
  position: (point: ChartPoint, index: number) => number,
  title: (point: ChartPoint) => string,
): PlotPoint[] {
  const keys = uniqueKeys(points.map(point => String(point.x)));
  return points.map((point, index) => ({
    key: keys[index],
    position: position(point, index),
    text: xText(point.x),
    title: title(point),
    values: point.values,
  }));
}

function byPosition(points: PlotPoint[]): PlotPoint[] {
  return points.sort((a, b) => a.position - b.position);
}

/** Points of a line or bar chart. Dates keep their true distance, so days without data stay visible as gaps. */
export function plotPoints(points: readonly ChartPoint[], chart: 'line' | 'bar'): Plot {
  const known = points.filter(point => point.x !== undefined && point.x !== null && point.x !== '');
  const moments = known.map(point => momentOf(point.x)).filter((moment): moment is number => moment !== undefined);
  const allMoments = known.length > 0 && moments.length === known.length;
  if (allMoments && (chart === 'line' || barsFollowTime(moments))) {
    const inTime = byPosition(toPlotPoints(known, point => momentOf(point.x) ?? 0, point => momentText(momentOf(point.x) ?? 0)));
    const positions = inTime.map(point => point.position);
    return {
      kind: 'time',
      points: inTime,
      step: chart === 'line' ? middleStep(positions) : smallestStep(positions),
    };
  }
  if (chart === 'line' && known.length && known.every(point => Number.isFinite(point.x))) {
    return {
      kind: 'number',
      points: byPosition(toPlotPoints(known, point => Number(point.x), point => formatValue(point.x))),
      // Numbers rarely come at even steps, so a wide one is never called a gap.
      step: Infinity,
    };
  }
  return {
    kind: 'category',
    points: toPlotPoints(known, (_point, index) => index, point => xText(point.x)),
    step: 1,
  };
}

/** Limits of the values, with zero where it belongs: always for bars, for the rest unless they stay far from it. */
export function valueLimits(values: readonly number[], withZero: boolean): Domain {
  if (!values.length) {
    return { min: 0, max: 1 };
  }
  // Not Math.min(...values): a long list would run out of arguments.
  const min = values.reduce((low, value) => Math.min(low, value), Infinity);
  const max = values.reduce((high, value) => Math.max(high, value), -Infinity);
  const nearZero = min >= 0 ? min <= max * 0.6 : max < 0 && max >= min * 0.6;
  if (withZero || nearZero) {
    return { min: Math.min(0, min), max: Math.max(0, max) };
  }
  return { min, max };
}

export function niceOptions(values: readonly number[], format: BlockFormat): NiceOptions {
  const duration = format.format === 'duration';
  return {
    duration,
    whole: !duration && values.every(Number.isInteger),
  };
}
