/**
 * Numbers and dates of an interface page as text (docs/contracts/interface-pages.md, "Formats"), used by every block so
 * the same value reads the same in a stat, a chart axis and a table.
 *
 *   formatValue(1234.5, { format: 'number', digits: 0 })   "1,235"
 *   formatValue(12.5, { format: 'percent' })               "12.5%"
 *   formatValue(undefined, {})                             noValue
 */
import type { BlockFormat } from '../../../protocol';

/** Shown where there is nothing to show. A hyphen, not a dash. */
export const noValue = '-';

const locale = 'en-US';

function plain(value: number, digits: number | undefined, compact: boolean): string {
  return new Intl.NumberFormat(locale, {
    notation: compact ? 'compact' : 'standard',
    minimumFractionDigits: 0,
    maximumFractionDigits: digits ?? (compact ? 1 : 2),
  }).format(value);
}

/** 3725 → "1h 2m", 65 → "1m 5s", 4.25 → "4.3s". */
function duration(seconds: number, digits: number | undefined): string {
  const sign = seconds < 0 ? '-' : '';
  const total = Math.abs(seconds);
  if (total < 60) {
    return `${sign}${plain(total, digits ?? 1, false)}s`;
  }
  const whole = Math.round(total);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return `${sign}${days}d${hours % 24 ? ` ${hours % 24}h` : ''}`;
  }
  if (hours) {
    return `${sign}${hours}h${minutes ? ` ${minutes}m` : ''}`;
  }
  return `${sign}${minutes}m${rest ? ` ${rest}s` : ''}`;
}

/** Milliseconds for ISO text, a plain day, or a time in ms; undefined when it is not a date. */
export function dateValue(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}/.test(value)) {
    return undefined;
  }
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

/** Days are UTC, as analytics report them, so a day never slips to its neighbour in another time zone. */
export function formatDate(time: number, withYear = false): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
  }).format(time);
}

export function formatValue(value: unknown, options: BlockFormat = {}): string {
  if (value === undefined || value === null || value === '') {
    return noValue;
  }
  if (options.format === 'date') {
    const time = dateValue(value);
    return time === undefined ? String(value) : formatDate(time);
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  if (typeof value !== 'number') {
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  if (!Number.isFinite(value)) {
    return noValue;
  }
  if (options.format === 'text') {
    return String(value);
  }
  if (options.format === 'duration') {
    return duration(value, options.digits);
  }
  const text = `${value < 0 ? '-' : ''}${options.prefix ?? ''}${plain(Math.abs(value), options.digits, options.format === 'compact')}`;
  if (options.format === 'percent') {
    return `${text}%`;
  }
  if (!options.unit) {
    return text;
  }
  const attached = /^[%x×°]/.test(options.unit);
  return `${text}${attached ? '' : ' '}${options.unit}`;
}

/** "just now", "5 min ago", "3 h ago", then the date: when a page's data was read. */
export function formatAge(time: number, now: number): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  if (minutes < 24 * 60) {
    return `${Math.floor(minutes / 60)} h ago`;
  }
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(time);
}
