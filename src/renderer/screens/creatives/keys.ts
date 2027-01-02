/**
 * The editor's keys. They work while the picture or the list has the keyboard, never while the user is typing. In a picture
 * the arrows move the chosen layer. In a video they move the playhead, as in every player, and with Alt the chosen layer.
 */
import { onCleanup, type Accessor } from 'solid-js';
import {
  cancel,
  cropping,
  duplicateLayer,
  flush,
  isHeld,
  nudge,
  redo,
  removeLayer,
  select,
  selectedLayer,
  selection,
  setCropping,
  undo,
} from './editor';
import { setGuided } from './director';
import { frame, length, seek, toggle } from './player';
import { splitAtPlayhead } from './timelineActions';

const arrows: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const typing = 'input, textarea, select, [contenteditable="true"]';
/** These use Space themselves. */
const ownSpace = `${typing}, button, a, summary, [role="slider"], [role="menu"], [role="tab"]`;
/** These use the arrow keys themselves. */
const ownArrows = `${typing}, [role="slider"], [role="menu"], .creative-strip, .creative-card-open`;

/**
 * Whether a key pressed on `target` is meant for Creatives. With nothing focused it is, unless Creatives stands in a
 * workspace pane and another pane is the one in use.
 */
export function belongsHere(target: EventTarget | null): target is Element {
  if (!(target instanceof Element)) return false;
  if (target !== document.body) return !!target.closest('.creatives');
  const pane = document.querySelector('.creatives')?.closest('.pane');
  const inUse = document.querySelector('.pane.focused');
  return !pane || !inUse || pane === inUse;
}

/** What a key does to the time of a video; nothing when it means something else. */
function timeKey(event: KeyboardEvent, target: Element): (() => void) | undefined {
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (command) return key === 'k' ? splitAtPlayhead : undefined;
  if (event.altKey) return undefined;
  if (key === ' ') return target.closest(ownSpace) ? undefined : toggle;
  if (key === 's') return splitAtPlayhead;
  if (target.closest(ownArrows)) return undefined;
  const step = event.shiftKey ? 10 : 1;
  if (key === 'arrowleft') return () => seek(frame() - step);
  if (key === 'arrowright') return () => seek(Math.min(length(), frame() + step));
  if (key === 'home') return () => seek(0);
  // The last picture, not the empty moment after it.
  if (key === 'end') return () => seek(Math.max(0, length() - 1));
  return undefined;
}

/** `inTime`: a video with a timeline is shown. */
export function editorKeys(enabled: Accessor<boolean>, inTime: Accessor<boolean>): void {
  const onKeyDown = (event: KeyboardEvent) => {
    const { target } = event;
    if (event.defaultPrevented || !belongsHere(target) || target.closest(typing)) return;
    const inTimeNow = inTime();
    const action = inTimeNow ? timeKey(event, target) : undefined;
    if (action) {
      event.preventDefault();
      action();
      return;
    }
    if (!enabled()) return;
    const layer = selectedLayer();
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const run = (action: () => void) => {
      event.preventDefault();
      action();
    };
    if (command && key === 'z') run(event.shiftKey ? redo : undo);
    else if (command && key === 'y') run(redo);
    else if (command && key === 'd' && layer) run(() => duplicateLayer(layer.id));
    else if (command || (event.altKey && !(inTimeNow && arrows[event.key]))) return;
    else if (event.key === 'Escape') {
      flush();
      if (isHeld()) run(cancel);
      else if (cropping()) run(() => setCropping(false));
      else if (selection() !== undefined) run(() => select(undefined));
      else setGuided(undefined);
    } else if (event.key === 'Enter' && cropping()) run(() => setCropping(false));
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (layer && !target.closest('[role="menu"]')) run(() => removeLayer(layer.id));
    } else if (arrows[event.key] && (event.altKey || !inTimeNow) && layer && layer.content.type !== 'audio' && !cropping() && !target.closest(ownArrows)) {
      const [x, y] = arrows[event.key];
      const step = event.shiftKey ? 10 : 1;
      run(() => nudge(layer, x * step, y * step));
    }
  };
  window.addEventListener('keydown', onKeyDown);
  onCleanup(() => window.removeEventListener('keydown', onKeyDown));
}
