/**
 * The one object every block of an interface page works with: its data, filters, controls, pending table edits and
 * the actions on them. Blocks read it inside effects or JSX (everything is reactive) and never post messages.
 *
 *   const model = createPageModel(() => project, () => item);   // in PageView, once per page on screen
 *   <ChartBlock model={model} block={block} />
 *
 *   chartData(block, model.scope())   rows for a chart; tableData and statData likewise (@engine/unify/pageScope)
 *   model.table('cards')              an evaluated table: columns, rows, pending and outdated cells
 *   model.edit('cards', 'Tanker', 'Attack', 200)
 *
 * A pending edit shows everywhere at once: model.table() and model.scope() already have it applied. model.savedScope()
 * is the same page as the file says it, for "before" values.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, type Accessor } from 'solid-js';
import { filterValues, inputFilters, type InterfacePage } from '@engine/unify/interfacePage';
import type { Scope } from '@engine/unify/pageExpression';
import { evaluateTable, pageScope, type EvaluatedTable, type PendingEdits } from '@engine/unify/pageScope';
import type {
  BlockLayout,
  FilterValues,
  PageScalar,
  PageSource,
  PageSourceState,
  ProjectInterface,
  TableEdit,
  WorkflowSource,
} from '../../../protocol';
import { createControlEditor, type ControlEditor } from '../../chats/TuningControlInput';
import { changeInterface } from '../state';
import {
  applyStatus,
  blockHtml,
  canRedo,
  canUndo,
  changePending,
  chooseFilter,
  chosenFilters,
  clearApplyResult,
  countEdits,
  markRunning,
  pendingEdits,
  postPage,
  redoPending,
  sourceKey,
  sourceStates,
  startApply,
  undoPending,
  withEdit,
  type ApplyStatus,
  type BlockHtml,
} from './store';

const minute = 60_000;
/** Data of a source with `refresh: 'open'` older than this is fetched again when the page opens, unless it says `every`. */
const openRefreshAge = 60 * minute;

const emptyPage: InterfacePage = {
  filters: [],
  sources: [],
  blocks: [],
};

export interface CellChange {
  row: string;
  field: string;
  /** Undefined takes the edit back. */
  value: PageScalar | undefined;
}

export interface PageModel {
  project: Accessor<string>;
  item: Accessor<ProjectInterface>;
  page: Accessor<InterfacePage>;
  /** False while the file is broken as a whole and the last working version shows: nothing can be changed. */
  editable: Accessor<boolean>;
  /** False until the engine has sent the page's saved data. */
  ready: Accessor<boolean>;

  filters: Accessor<FilterValues>;
  /** Also runs the workflows whose inputs use this filter. */
  setFilter: (filterId: string, value: string) => void;

  source: (sourceId: string) => PageSourceState | undefined;
  /** The data on screen was fetched with other filter values than the ones chosen now. */
  outOfDate: (sourceId: string) => boolean;
  /** Runs these sources, or every one. */
  refresh: (sourceIds?: string[]) => void;
  cancel: (sourceId: string) => void;
  /** Allows the workflow this source is waiting on, and runs it. */
  approve: (sourceId: string) => void;
  /** Any workflow of the page is running. */
  refreshing: Accessor<boolean>;
  /** The oldest data on the page, or undefined when nothing was fetched yet or the page has no workflow. */
  updatedAt: Accessor<number | undefined>;
  /** Now, moving every 30 seconds, for "5 min ago". */
  now: Accessor<number>;

  /** Where expressions run, with pending edits applied. */
  scope: Accessor<Scope>;
  /** The same without pending edits. */
  savedScope: Accessor<Scope>;
  /** An evaluated table source. Undefined until its file was read. */
  table: (sourceId: string) => EvaluatedTable | undefined;
  savedTable: (sourceId: string) => EvaluatedTable | undefined;

  /** Changes a cell without writing it. The value the file has, or undefined, takes the edit back. */
  edit: (sourceId: string, row: string, field: string, value: PageScalar | undefined) => void;
  /** Several cells as one undo step (paste, fill, scale a column). */
  editMany: (sourceId: string, changes: CellChange[]) => void;
  /** Keeps an edit whose cell changed in the file meanwhile: it now counts as an edit of the new value. */
  keepEdit: (sourceId: string, row: string, field: string) => void;
  discard: (sourceId: string) => void;
  undo: (sourceId: string) => void;
  canUndo: (sourceId: string) => boolean;
  redo: (sourceId: string) => void;
  canRedo: (sourceId: string) => boolean;
  pendingCount: (sourceId: string) => number;
  /** Writes the pending edits into the data file. */
  apply: (sourceId: string) => void;
  applyStatus: (sourceId: string) => ApplyStatus;
  clearApplyResult: (sourceId: string) => void;

  /** Shared by all controls blocks. */
  controls: ControlEditor;
  blockHtml: (blockId: string) => BlockHtml | undefined;
  /** Blocks the user moved or resized. */
  saveLayout: (layouts: Record<string, BlockLayout>) => void;
}

function isWorkflow(source: PageSource): source is WorkflowSource {
  return source.type === 'workflow';
}

/** Call inside a component; it opens the page in the engine and runs its automatic refreshes until it unmounts. */
export function createPageModel(project: Accessor<string>, item: Accessor<ProjectInterface>): PageModel {
  const interfaceId = createMemo(() => item().interfaceId);
  const page = createMemo(() => item().page ?? emptyPage);
  const editable = () => item().stale !== true;
  const states = createMemo(() => sourceStates(project(), interfaceId()));
  const source = (sourceId: string) => states()?.find(state => state.sourceId === sourceId);
  const filters = createMemo(() => filterValues(page().filters, chosenFilters(project(), interfaceId())));
  const keyOf = (sourceId: string) => sourceKey(project(), interfaceId(), sourceId);

  const controls = createControlEditor({
    controls: () => item().controls,
    editable,
    send: values => changeInterface(project(), interfaceId(), values),
  });
  const controlValues = createMemo(() => Object.fromEntries(item().controls.map(control => [control.id, controls.valueOf(control)])));

  /* ---------- Evaluation ---------- */

  /** Workflow outputs first, so a table's formulas can use them; a table cannot use another table. */
  const outputs = createMemo(() => {
    const values: Record<string, unknown> = {};
    for (const entry of page().sources) {
      if (isWorkflow(entry)) {
        values[entry.id] = source(entry.id)?.data;
      }
    }
    return values;
  });

  const evaluateTables = (pendingFor: (sourceId: string) => PendingEdits) => {
    const scope = pageScope(page(), outputs(), filters(), controlValues());
    const tables = new Map<string, EvaluatedTable>();
    for (const entry of page().sources) {
      const rows = entry.type === 'table' ? source(entry.id)?.rows : undefined;
      if (entry.type === 'table' && rows) {
        tables.set(entry.id, evaluateTable(entry, rows, pendingFor(entry.id), scope));
      }
    }
    return tables;
  };
  const tables = createMemo(() => evaluateTables(sourceId => pendingEdits(project(), interfaceId(), sourceId)));
  const savedTables = createMemo(() => evaluateTables(() => ({})));

  const scopeWith = (evaluated: ReadonlyMap<string, EvaluatedTable>) => {
    const values: Record<string, unknown> = { ...outputs() };
    evaluated.forEach((table, id) => {
      values[id] = table.rows.map(row => row.values);
    });
    return pageScope(page(), values, filters(), controlValues());
  };
  const scope = createMemo(() => scopeWith(tables()));
  const savedScope = createMemo(() => scopeWith(savedTables()));

  /* ---------- Refreshing ---------- */

  const workflows = createMemo(() => page().sources.filter(isWorkflow));
  const isStale = (entry: WorkflowSource) => {
    const fetchedWith = source(entry.id)?.filters;
    if (!fetchedWith) {
      return false;
    }
    return inputFilters(entry.inputs).some(id => Object.hasOwn(filters(), id) && fetchedWith[id] !== filters()[id]);
  };
  const outOfDate = (sourceId: string) => {
    const entry = workflows().find(candidate => candidate.id === sourceId);
    return entry !== undefined && isStale(entry);
  };

  const refresh = (sourceIds?: string[], approve?: string) => {
    const ids = sourceIds ?? page().sources.map(entry => entry.id);
    if (!ids.length) {
      return;
    }
    const running = workflows().filter(entry => ids.includes(entry.id)).map(entry => entry.id);
    markRunning(project(), interfaceId(), running);
    postPage({
      type: 'interfaceRefresh',
      project: project(),
      interfaceId: interfaceId(),
      sources: ids,
      filters: filters(),
      approve,
    });
  };

  const setFilter = (filterId: string, value: string) => {
    if (filters()[filterId] === value) {
      return;
    }
    chooseFilter(project(), interfaceId(), filterId, value);
    const affected = workflows().filter(entry => inputFilters(entry.inputs).includes(filterId)).map(entry => entry.id);
    if (affected.length) {
      refresh(affected);
    }
  };

  const approve = (sourceId: string) => {
    const waiting = source(sourceId)?.approval;
    if (!waiting) {
      return;
    }
    // Other sources waiting on the same workflow run with the same answer.
    const ids = (states() ?? []).filter(state => state.approval?.hash === waiting.hash).map(state => state.sourceId);
    refresh(ids, waiting.hash);
  };

  const [now, setNow] = createSignal(Date.now());
  /** Automatic runs that are due: on opening, and every `every` minutes. A failed or unapproved source waits for the user. */
  const runDue = (opening: boolean) => {
    const due = workflows().filter(entry => {
      const state = source(entry.id);
      if (!state || state.state !== 'idle') {
        return false;
      }
      const age = Date.now() - (state.fetchedAt ?? 0);
      if (opening && entry.refresh === 'open') {
        return isStale(entry) || age >= (entry.every ? entry.every * minute : openRefreshAge);
      }
      return entry.every !== undefined && state.fetchedAt !== undefined && age >= entry.every * minute;
    });
    if (due.length) {
      refresh(due.map(entry => entry.id));
    }
  };

  createEffect(on(() => [project(), interfaceId()] as const, ([folder, id]) => {
    postPage({
      type: 'interfaceOpen',
      project: folder,
      interfaceId: id,
    });
  }));
  const ready = () => states() !== undefined;
  const openedPage = createMemo(() => (ready() ? keyOf('') : undefined));
  createEffect(on(openedPage, opened => {
    if (opened) {
      runDue(true);
    }
  }));
  onMount(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === 'visible') {
        runDue(false);
      }
    }, 30_000);
    onCleanup(() => clearInterval(timer));
  });

  const updatedAt = createMemo(() => {
    const times = workflows().map(entry => source(entry.id)?.fetchedAt).filter((time): time is number => time !== undefined);
    return times.length ? Math.min(...times) : undefined;
  });

  /* ---------- Editing tables ---------- */

  const fileValue = (sourceId: string, row: string, field: string): PageScalar | undefined => {
    const cells = source(sourceId)?.rows?.find(candidate => candidate.key === row)?.cells;
    const cell = cells && Object.hasOwn(cells, field) ? cells[field] : undefined;
    return cell?.editable ? cell.value : undefined;
  };

  const editMany = (sourceId: string, changes: CellChange[]) => {
    if (!editable()) {
      return;
    }
    const before = pendingEdits(project(), interfaceId(), sourceId);
    let next = before;
    for (const change of changes) {
      const current = fileValue(sourceId, change.row, change.field);
      const already = before[change.row]?.[change.field]?.to ?? current;
      if (current !== undefined && change.value !== already) {
        next = withEdit(next, change.row, change.field, current, change.value);
      }
    }
    if (next !== before) {
      clearApplyResult(keyOf(sourceId));
      changePending(keyOf(sourceId), next);
    }
  };

  const keepEdit = (sourceId: string, row: string, field: string) => {
    const edits = pendingEdits(project(), interfaceId(), sourceId);
    const edit = edits[row]?.[field];
    const current = fileValue(sourceId, row, field);
    if (edit && current !== undefined) {
      changePending(keyOf(sourceId), withEdit(edits, row, field, current, edit.to), false);
    }
  };

  const apply = (sourceId: string) => {
    const edits: TableEdit[] = [];
    for (const [row, cells] of Object.entries(pendingEdits(project(), interfaceId(), sourceId))) {
      for (const [field, edit] of Object.entries(cells)) {
        edits.push({
          row,
          field,
          from: edit.from,
          to: edit.to,
        });
      }
    }
    if (!edits.length || !editable() || applyStatus(keyOf(sourceId)).busy) {
      return;
    }
    startApply(keyOf(sourceId));
    postPage({
      type: 'interfaceTableApply',
      project: project(),
      interfaceId: interfaceId(),
      sourceId,
      edits,
    });
  };

  return {
    project,
    item,
    page,
    editable,
    ready,
    filters,
    setFilter,
    source,
    outOfDate,
    refresh: sourceIds => refresh(sourceIds),
    cancel: sourceId => postPage({
      type: 'interfaceCancel',
      project: project(),
      interfaceId: interfaceId(),
      sourceId,
    }),
    approve,
    refreshing: () => workflows().some(entry => source(entry.id)?.state === 'running'),
    updatedAt,
    now,
    scope,
    savedScope,
    table: sourceId => tables().get(sourceId),
    savedTable: sourceId => savedTables().get(sourceId),
    edit: (sourceId, row, field, value) => editMany(sourceId, [{ row, field, value }]),
    editMany,
    keepEdit,
    discard: sourceId => {
      clearApplyResult(keyOf(sourceId));
      changePending(keyOf(sourceId), {});
    },
    undo: sourceId => undoPending(keyOf(sourceId)),
    canUndo: sourceId => canUndo(keyOf(sourceId)),
    redo: sourceId => redoPending(keyOf(sourceId)),
    canRedo: sourceId => canRedo(keyOf(sourceId)),
    pendingCount: sourceId => countEdits(pendingEdits(project(), interfaceId(), sourceId)),
    apply,
    applyStatus: sourceId => applyStatus(keyOf(sourceId)),
    clearApplyResult: sourceId => clearApplyResult(keyOf(sourceId)),
    controls,
    blockHtml: blockId => blockHtml(project(), interfaceId(), blockId),
    saveLayout: layouts => postPage({
      type: 'interfaceLayout',
      project: project(),
      interfaceId: interfaceId(),
      layouts,
    }),
  };
}
