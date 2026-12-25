/**
 * The app's side of a custom block's sandboxed iframe (the other side is public/block-frame.html).
 *
 *   const end = connectBlockFrame(iframe, { model, html, onStop: reason => ... });   // before the iframe loads
 *
 * The html comes from an agent and is not trusted. The frame says `ready` once; from then on everything goes through a
 * message channel that ends with the document it was given to, so a page the frame moves to never gets data. What
 * arrives is checked for shape and size here, and for known ids before it reaches the model.
 */
import { createComputed, createRoot, on } from 'solid-js';
import { normaliseValue } from '@engine/unify/tuning';
import type { PageScalar } from '../../../../protocol';
import { appliedLook } from '../../../../theme';
import type { CellChange, PageModel } from '../model';

export type StopReason = 'left' | 'flooded' | 'silent';

/** Messages a frame may send in a second. More are ignored, and far more stop the block. */
const messagesPerSecond = 40;
const floodPerSecond = 400;
/** Entries in one message, and characters in one id or text value. */
const maxEntries = 500;
const maxIdLength = 200;
const maxTextLength = 10_000;
/** Time between two refreshes: short after a click or key, long when the block asks by itself. */
const refreshGap = 1000;
const unaskedRefreshGap = 60_000;
/** How long the frame may take to load. */
const readyTimeout = 10_000;

const themeVariables = [
  '--text',
  '--text2',
  '--text3',
  '--surface',
  '--border',
  '--accent',
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5',
  '--chart-6',
  '--font-ui',
];

interface FrameCalls {
  controls: [id: string, value: PageScalar][];
  cells: [source: string, row: string, field: string, value: PageScalar][];
  refresh: boolean;
}

function isType(message: unknown, type: string): boolean {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === type;
}

function isScalar(value: unknown): value is PageScalar {
  if (typeof value === 'string') {
    return value.length <= maxTextLength;
  }
  return typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

/** A list of entries that are `ids` ids followed by one value. */
function isEntryList(value: unknown, ids: number): boolean {
  return Array.isArray(value) && value.length <= maxEntries && value.every(entry => (
    Array.isArray(entry)
    && entry.length === ids + 1
    && entry.slice(0, ids).every(id => typeof id === 'string' && id.length <= maxIdLength)
  ));
}

/** The message as calls, without the entries whose value is not plain; undefined when it is anything else. */
function readCalls(message: unknown): FrameCalls | undefined {
  if (typeof message !== 'object' || message === null) {
    return undefined;
  }
  const { type, controls, cells, refresh } = message as Record<string, unknown>;
  if (type !== 'calls' || !isEntryList(controls, 1) || !isEntryList(cells, 3) || typeof refresh !== 'boolean') {
    return undefined;
  }
  return {
    controls: (controls as FrameCalls['controls']).filter(entry => isScalar(entry[1])),
    cells: (cells as FrameCalls['cells']).filter(entry => isScalar(entry[3])),
    refresh,
  };
}

function setControl(model: PageModel, id: string, value: PageScalar): void {
  const control = model.item().controls.find(candidate => candidate.id === id);
  if (!control) {
    return;
  }
  try {
    const next = normaliseValue(control, value);
    if (next !== model.controls.valueOf(control)) {
      model.controls.commit(control, next);
    }
  } catch {
    // Not a value this control can have.
  }
}

/** All edits of one message are one undo step per table. The model leaves out cells that cannot be edited. */
function editCells(model: PageModel, cells: FrameCalls['cells']): void {
  const bySource = new Map<string, CellChange[]>();
  for (const [sourceId, row, field, value] of cells) {
    const inFile = model.source(sourceId)?.rows?.find(candidate => candidate.key === row)?.cells;
    if (!inFile || !Object.hasOwn(inFile, field) || typeof inFile[field]?.value !== typeof value) {
      continue;
    }
    const changes = bySource.get(sourceId) ?? [];
    changes.push({ row, field, value });
    bySource.set(sourceId, changes);
  }
  bySource.forEach((changes, sourceId) => model.editMany(sourceId, changes));
}

function themeValues(): Record<string, string> {
  const styles = getComputedStyle(document.documentElement);
  return Object.fromEntries(themeVariables.map(name => [name, styles.getPropertyValue(name).trim()]));
}

/** Everything the block gets, each time only with the sources that changed since the last call. */
function createFrameData(model: PageModel) {
  const sent = new Map<string, unknown>();
  return () => {
    const sourceIds = model.page().sources.map(source => source.id);
    const sources: Record<string, unknown> = {};
    for (const id of sourceIds) {
      const table = model.table(id);
      const value = table ?? model.source(id)?.data;
      if (!sent.has(id) || sent.get(id) !== value) {
        sent.set(id, value);
        sources[id] = table ? table.rows.map(row => row.values) : value;
      }
    }
    for (const id of sent.keys()) {
      if (!sourceIds.includes(id)) {
        sent.delete(id);
      }
    }
    return {
      sourceIds,
      sources,
      filters: { ...model.filters() },
      controls: Object.fromEntries(model.item().controls.map(control => [control.id, model.controls.valueOf(control)])),
      theme: themeValues(),
      scheme: appliedLook().scheme,
    };
  };
}

/** Connects a frame that is about to load. Returns what ends the connection. */
export function connectBlockFrame(
  frame: HTMLIFrameElement,
  options: { model: PageModel; html: string; onStop: (reason: StopReason) => void },
): () => void {
  const { model } = options;
  let port: MessagePort | undefined;
  let disposeData: (() => void) | undefined;
  let lastRefresh = -Infinity;
  let secondStart = 0;
  let messagesThisSecond = 0;

  const end = () => {
    clearTimeout(timeout);
    window.removeEventListener('message', onWindowMessage);
    disposeData?.();
    port?.close();
  };
  const stop = (reason: StopReason) => {
    end();
    options.onStop(reason);
  };
  const timeout = setTimeout(() => stop('silent'), readyTimeout);

  /** Counts a message; false when it must be ignored. */
  const allowMessage = () => {
    const now = performance.now();
    if (now - secondStart >= 1000) {
      secondStart = now;
      messagesThisSecond = 0;
    }
    messagesThisSecond++;
    if (messagesThisSecond > floodPerSecond) {
      stop('flooded');
      return false;
    }
    return messagesThisSecond <= messagesPerSecond;
  };

  const refresh = () => {
    const gap = navigator.userActivation.isActive ? refreshGap : unaskedRefreshGap;
    if (!model.refreshing() && performance.now() - lastRefresh >= gap) {
      lastRefresh = performance.now();
      model.refresh();
    }
  };

  const onPortMessage = (event: MessageEvent<unknown>) => {
    if (!allowMessage()) {
      return;
    }
    if (isType(event.data, 'left')) {
      stop('left');
      return;
    }
    const calls = readCalls(event.data);
    if (!calls) {
      return;
    }
    calls.controls.forEach(([id, value]) => setControl(model, id, value));
    editCells(model, calls.cells);
    if (calls.refresh) {
      refresh();
    }
  };

  const start = () => {
    clearTimeout(timeout);
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = onPortMessage;
    createRoot(dispose => {
      disposeData = dispose;
      let isFirst = true;
      createComputed(on(createFrameData(model), data => {
        if (!isFirst) {
          port?.postMessage(data);
          return;
        }
        isFirst = false;
        // The frame's origin is opaque, so it cannot be named here. So far it has only loaded our own page.
        frame.contentWindow?.postMessage({ type: 'start', html: options.html, data }, '*', [channel.port2]);
      }));
    });
  };

  function onWindowMessage(event: MessageEvent<unknown>): void {
    if (event.source !== frame.contentWindow || !allowMessage()) {
      return;
    }
    if (!isType(event.data, 'ready')) {
      return;
    }
    if (port) {
      // It loaded itself again.
      stop('left');
      return;
    }
    start();
  }
  window.addEventListener('message', onWindowMessage);
  return end;
}
