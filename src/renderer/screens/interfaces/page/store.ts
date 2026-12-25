/**
 * What the renderer remembers about interface pages, shared by every place that shows the same page (two panes, a
 * pane and the full-width screen). Blocks do not use this file; they go through the PageModel in model.ts.
 *
 *   source states   merged from `interfaceDataEvent` (fields left out of an update keep their earlier value)
 *   block html      from `interfaceBlockEvent`
 *   filters         the user's choice per page, persisted
 *   pending edits   table cells changed but not applied, persisted, so closing the app does not lose them
 *   apply           whether an apply is running and how the last one ended
 */
import { createRoot, createSignal } from 'solid-js';
import type { PendingEdits } from '@engine/unify/pageScope';
import { post } from '../../../bridge';
import { readPersisted, writePersisted } from '../../../persist';
import type {
  BlockLayout,
  FilterValues,
  PageScalar,
  PageSourceState,
  SidebarWebviewMessage,
  TableConflict,
  TableEdit,
  TableRow,
} from '../../../protocol';
import { onHostMessage } from '../../../store';

type PageMessage =
  | { type: 'interfaceOpen'; project: string; interfaceId: string }
  | { type: 'interfaceRefresh'; project: string; interfaceId: string; sources?: string[]; filters: FilterValues; approve?: string }
  | { type: 'interfaceCancel'; project: string; interfaceId: string; sourceId: string }
  | { type: 'interfaceLayout'; project: string; interfaceId: string; layouts: Record<string, BlockLayout> }
  | { type: 'interfaceTableApply'; project: string; interfaceId: string; sourceId: string; edits: TableEdit[] };

/** The cast: protocol.ts widens outgoing messages with `project?: SidebarProject`, see ../state.ts. */
export function postPage(message: PageMessage): void {
  post(message as unknown as SidebarWebviewMessage);
}

export interface BlockHtml {
  html?: string;
  error?: string;
}

export interface ApplyStatus {
  busy: boolean;
  /** Cells written by the last apply. */
  applied?: number;
  conflicts?: TableConflict[];
  error?: string;
  /** When the last apply ended (ms). */
  finishedAt?: number;
}

export const pageKey = (project: string, interfaceId: string): string => `${project}\n${interfaceId}`;
export const sourceKey = (project: string, interfaceId: string, sourceId: string): string => `${pageKey(project, interfaceId)}\n${sourceId}`;

const filtersKey = 'interfaces.filters';
const pendingKey = 'interfaces.pending';
/** Undo steps kept per table. */
const historyLimit = 100;

const signals = createRoot(() => ({
  states: createSignal<ReadonlyMap<string, readonly PageSourceState[]>>(new Map()),
  blocks: createSignal<ReadonlyMap<string, BlockHtml>>(new Map()),
  filters: createSignal<Record<string, FilterValues>>(readPersisted(filtersKey, {})),
  pending: createSignal<Record<string, PendingEdits>>(readPersisted(pendingKey, {})),
  history: createSignal<ReadonlyMap<string, readonly PendingEdits[]>>(new Map()),
  undone: createSignal<ReadonlyMap<string, readonly PendingEdits[]>>(new Map()),
  apply: createSignal<ReadonlyMap<string, ApplyStatus>>(new Map()),
}));

const [states, setStates] = signals.states;
const [blocks, setBlocks] = signals.blocks;
const [filters, setFilters] = signals.filters;
const [pending, setPending] = signals.pending;
const [history, setHistory] = signals.history;
const [undone, setUndone] = signals.undone;
const [applies, setApplies] = signals.apply;

function withEntry<Value>(map: ReadonlyMap<string, Value>, key: string, value: Value): ReadonlyMap<string, Value> {
  const next = new Map(map);
  next.set(key, value);
  return next;
}

/** Undefined until the engine has answered `interfaceOpen`. */
export function sourceStates(project: string, interfaceId: string): readonly PageSourceState[] | undefined {
  return states().get(pageKey(project, interfaceId));
}

export function blockHtml(project: string, interfaceId: string, blockId: string): BlockHtml | undefined {
  return blocks().get(sourceKey(project, interfaceId, blockId));
}

export function chosenFilters(project: string, interfaceId: string): FilterValues {
  return filters()[pageKey(project, interfaceId)] ?? {};
}

export function chooseFilter(project: string, interfaceId: string, filterId: string, value: string): void {
  const key = pageKey(project, interfaceId);
  const next = {
    ...filters(),
    [key]: { ...filters()[key], [filterId]: value },
  };
  setFilters(next);
  writePersisted(filtersKey, next);
}

const none: PendingEdits = {};

export function pendingEdits(project: string, interfaceId: string, sourceId: string): PendingEdits {
  return pending()[sourceKey(project, interfaceId, sourceId)] ?? none;
}

export function countEdits(edits: PendingEdits): number {
  return Object.values(edits).reduce((total, row) => total + Object.keys(row).length, 0);
}

function storePending(key: string, edits: PendingEdits): void {
  const next = { ...pending() };
  if (countEdits(edits)) {
    next[key] = edits;
  } else {
    delete next[key];
  }
  setPending(next);
  writePersisted(pendingKey, next);
}

/** Replaces a table's pending edits. `remember` makes it one undo step. */
export function changePending(key: string, edits: PendingEdits, remember = true): void {
  if (remember) {
    const steps = [...(history().get(key) ?? []), pending()[key] ?? none].slice(-historyLimit);
    setHistory(current => withEntry(current, key, steps));
    setUndone(current => withEntry(current, key, []));
  }
  storePending(key, edits);
}

export function canUndo(key: string): boolean {
  return (history().get(key)?.length ?? 0) > 0;
}

export function undoPending(key: string): void {
  const steps = history().get(key) ?? [];
  const previous = steps.at(-1);
  if (!previous) {
    return;
  }
  setHistory(current => withEntry(current, key, steps.slice(0, -1)));
  setUndone(current => withEntry(current, key, [...(current.get(key) ?? []), pending()[key] ?? none]));
  storePending(key, previous);
}

export function canRedo(key: string): boolean {
  return (undone().get(key)?.length ?? 0) > 0;
}

export function redoPending(key: string): void {
  const steps = undone().get(key) ?? [];
  const next = steps.at(-1);
  if (!next) {
    return;
  }
  setUndone(current => withEntry(current, key, steps.slice(0, -1)));
  setHistory(current => withEntry(current, key, [...(current.get(key) ?? []), pending()[key] ?? none]));
  storePending(key, next);
}

/** `edits` with one cell set, or removed when the value is back to what the file says. */
export function withEdit(edits: PendingEdits, row: string, field: string, from: PageScalar, to: PageScalar | undefined): PendingEdits {
  const cells = { ...(edits[row] ?? {}) };
  if (to === undefined || to === from) {
    delete cells[field];
  } else {
    cells[field] = { from, to };
  }
  const next = { ...edits, [row]: cells };
  if (!Object.keys(cells).length) {
    delete next[row];
  }
  return next;
}

/** Drops edits the file already says, and edits of cells that are gone or are now calculated in code. */
function prunePending(key: string, rows: readonly TableRow[]): void {
  const edits = pending()[key];
  if (!edits) {
    return;
  }
  const next: PendingEdits = {};
  for (const row of rows) {
    if (!Object.hasOwn(edits, row.key)) {
      continue;
    }
    const kept = Object.entries(edits[row.key]).filter(([field, edit]) => {
      const cell = Object.hasOwn(row.cells, field) ? row.cells[field] : undefined;
      return cell?.editable && cell.value !== edit.to;
    });
    if (kept.length) {
      next[row.key] = Object.fromEntries(kept);
    }
  }
  if (countEdits(next) !== countEdits(edits)) {
    // The earlier steps describe a file that no longer exists.
    setHistory(current => withEntry(current, key, []));
    setUndone(current => withEntry(current, key, []));
    storePending(key, next);
  }
}

export function applyStatus(key: string): ApplyStatus {
  return applies().get(key) ?? { busy: false };
}

export function startApply(key: string): void {
  setApplies(current => withEntry(current, key, { busy: true }));
}

/** Forgets how the last apply ended (its message was closed or a new edit started). */
export function clearApplyResult(key: string): void {
  const current = applies().get(key);
  if (current && !current.busy) {
    setApplies(map => withEntry(map, key, { busy: false }));
  }
}

/** Shows a refresh as running at once, before the engine confirms it. */
export function markRunning(project: string, interfaceId: string, sourceIds: readonly string[]): void {
  const key = pageKey(project, interfaceId);
  const marked = (states().get(key) ?? []).map((state): PageSourceState => {
    if (!sourceIds.includes(state.sourceId)) {
      return state;
    }
    return {
      ...state,
      state: 'running',
      error: undefined,
      approval: undefined,
    };
  });
  setStates(current => withEntry(current, key, marked));
}

function mergeStates(current: readonly PageSourceState[], updates: readonly PageSourceState[]): PageSourceState[] {
  const next = [...current];
  for (const update of updates) {
    const index = next.findIndex(state => state.sourceId === update.sourceId);
    if (index < 0) {
      next.push(update);
      continue;
    }
    const earlier = next[index];
    next[index] = {
      ...update,
      data: update.data ?? earlier.data,
      rows: update.rows ?? earlier.rows,
      fetchedAt: update.fetchedAt ?? earlier.fetchedAt,
      filters: update.filters ?? earlier.filters,
    };
  }
  return next;
}

onHostMessage(message => {
  switch (message.type) {
    case 'interfaceDataEvent': {
      const key = pageKey(message.project, message.interfaceId);
      setStates(current => withEntry(current, key, mergeStates(current.get(key) ?? [], message.sources)));
      for (const state of message.sources) {
        if (state.rows) {
          prunePending(sourceKey(message.project, message.interfaceId, state.sourceId), state.rows);
        }
      }
      return;
    }
    case 'interfaceBlockEvent':
      setBlocks(current => withEntry(current, sourceKey(message.project, message.interfaceId, message.blockId), {
        html: message.html,
        error: message.error,
      }));
      return;
    case 'interfaceApplyResult':
      setApplies(current => withEntry(current, sourceKey(message.project, message.interfaceId, message.sourceId), {
        busy: false,
        applied: message.applied,
        conflicts: message.conflicts,
        error: message.error,
        finishedAt: Date.now(),
      }));
      return;
    default:
  }
});
