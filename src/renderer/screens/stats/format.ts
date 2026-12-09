/**
 * Number and date formatting for the Stats screen, plus the local-date helpers the heatmap and charts share.
 * Dates are local `YYYY-MM-DD` keys, the same clock the engine buckets days with.
 */

const compactUnits: { size: number; suffix: string }[] = [
  { size: 1e12, suffix: 'T' },
  { size: 1e9, suffix: 'B' },
  { size: 1e6, suffix: 'M' },
  { size: 1e3, suffix: 'K' },
];

function threeDigits(value: number): string {
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1).replace(/\.0$/, '');
  return value.toFixed(2).replace(/\.?0+$/, '');
}

/** 3.38B, 211M, 12.4K, 950. Three significant digits at most. */
export function compactNumber(value: number): string {
  const magnitude = Math.abs(value);
  for (let index = 0; index < compactUnits.length; index += 1) {
    const unit = compactUnits[index];
    if (magnitude < unit.size) continue;
    const scaled = magnitude / unit.size;
    // 999.7K rounds to "1000K": show it as the next unit up instead.
    if (index > 0 && Number(threeDigits(scaled)) >= 1000) {
      return `${value < 0 ? '-' : ''}${threeDigits(magnitude / compactUnits[index - 1].size)}${compactUnits[index - 1].suffix}`;
    }
    return `${value < 0 ? '-' : ''}${threeDigits(scaled)}${unit.suffix}`;
  }
  return Math.round(value).toLocaleString('en-US');
}

/** The exact figure for tooltips: 3,381,204,551. */
export function exactNumber(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

/** 0.952 → "95%", 0.004 → "0.4%", 0 → "0%". */
export function percent(share: number): string {
  const value = share * 100;
  if (value === 0) return '0%';
  if (value < 1) return `${value.toFixed(1)}%`;
  return `${Math.round(value)}%`;
}

/** Local `YYYY-MM-DD` for a Date. */
export function dateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** A `YYYY-MM-DD` key as a local Date at midnight. */
export function parseDateKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** A local date moved by whole days (DST-safe: works on calendar fields, not milliseconds). */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function startOfToday(now = Date.now()): Date {
  const today = new Date(now);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate());
}

/** "Dec 8, 2026" */
export function longDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** "Dec 8" */
export function shortDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export function monthName(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short' });
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", "Nov 2". */
export function relativeTime(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round((startOfToday(now).getTime() - startOfToday(at).getTime()) / 86400000);
  if (days <= 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const date = new Date(at);
  return date.getFullYear() === new Date(now).getFullYear() ? shortDate(date) : longDate(date);
}

/** "14:00" for an hour index. */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/** Clean axis ticks from 0 to at least `max`: 0 / 50M / 100M / 150M. */
export function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0];
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(candidate => candidate >= rough) ?? 10 * power;
  const ticks: number[] = [];
  for (let value = 0; value <= max + step * 0.0001; value += step) ticks.push(value);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}
