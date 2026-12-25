/**
 * Moves a chart's numbers to their new values together: positions, values and axis limits, all in data units, so a
 * resize never animates but new data and pending edits do.
 *
 *   const drawn = createGlide(() => new Map([['p:Tank', [650, 7.2]], ['#y', [0, 40]]]));
 *   drawn('p:Tank')    the numbers to draw in this frame
 *
 * One spring runs the whole change. A change during a change starts from what is on screen.
 */
import { createEffect, createMemo, createSignal, on, untrack, type Accessor } from 'solid-js';
import { driveSpring, useSpring } from '../../../../motion';

export type GlideNumbers = readonly (number | undefined)[];
export type GlideValues = ReadonlyMap<string, GlideNumbers>;

/** Slow enough for the eye to follow one dot among many. */
const glideToken = { period: 0.45, damping: 1 };

function sameValues(a: GlideValues, b: GlideValues): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [key, numbers] of a) {
    const other = b.get(key);
    if (!other || other.length !== numbers.length || numbers.some((value, index) => value !== other[index])) {
      return false;
    }
  }
  return true;
}

function mix(before: GlideNumbers, after: GlideNumbers, progress: number): GlideNumbers {
  return after.map((value, index) => {
    const start = before[index];
    return value === undefined || start === undefined ? value : start + (value - start) * progress;
  });
}

export function createGlide(
  source: Accessor<GlideValues>,
  /** What a new entry starts from, e.g. a bar at zero. Left out: it appears in place. */
  enter: (key: string, numbers: GlideNumbers) => GlideNumbers = (_key, numbers) => numbers,
): (key: string) => GlideNumbers {
  const target = createMemo(source, undefined, { equals: sameValues });
  const entered = (values: GlideValues, shown: GlideValues): GlideValues => (
    new Map([...values].map(([key, numbers]) => [key, shown.get(key) ?? enter(key, numbers)]))
  );
  let from: GlideValues = new Map();
  let to = untrack(target);
  const [frame, setFrame] = createSignal(entered(to, from));
  const spring = useSpring(1, glideToken);

  spring.onChange(progress => {
    setFrame(progress === 1 ? to : new Map([...to].map(([key, numbers]) => [key, mix(from.get(key) ?? numbers, numbers, progress)])));
  });

  createEffect(on(target, next => {
    from = entered(next, frame());
    to = next;
    spring.jump(0);
    driveSpring(spring, 1);
  }));

  return key => frame().get(key) ?? target().get(key) ?? [];
}
