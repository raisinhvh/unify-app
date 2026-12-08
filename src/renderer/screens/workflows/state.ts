/**
 * Workflows screen state shared by the panel and the page: scope tab, open folders and the selected workflow
 * (and file inside it). UI choices persist through persist.ts, like Knowledge.
 */
import { createMemo, createSignal } from 'solid-js';
import type { WorkflowScope, WorkflowSummary } from '@engine/workflows/types';
import { readPersisted, writePersisted } from '../../persist';
import { workflowItems } from './adapter';

const [scope, setScopeSignal] = createSignal<WorkflowScope>(readPersisted('workflows.scope', 'global'));
export { scope };

export function setScope(next: WorkflowScope): void {
  setScopeSignal(next);
  writePersisted('workflows.scope', next);
}

const [openFolders, setOpenFolders] = createSignal<string[]>(readPersisted('workflows.open', []));
export { openFolders };

export function setFolderOpen(key: string, open: boolean): void {
  const next = openFolders().filter(item => item !== key);
  if (open) next.push(key);
  setOpenFolders(next);
  writePersisted('workflows.open', next);
}

export interface WorkflowSelection {
  id: string;
  /** A file inside the workflow folder; none shows the workflow page. */
  file?: string;
}

const [workflowSelection, setSelectionSignal] = createSignal<WorkflowSelection | undefined>(
  readPersisted<WorkflowSelection | undefined>('workflows.selected', undefined),
);
export { workflowSelection };

export function selectWorkflow(next: WorkflowSelection | undefined): void {
  setSelectionSignal(next);
  writePersisted('workflows.selected', next);
}

export const selectedWorkflow = createMemo<WorkflowSummary | undefined>(() => {
  const current = workflowSelection();
  return current ? workflowItems().find(item => item.id === current.id) : undefined;
});

export const scopeLabels: Record<WorkflowScope, string> = {
  global: 'Global',
  project: 'This project',
};

/** The workflow's folder name (last part of the id), used when the manifest is missing. */
export function workflowName(item: WorkflowSummary): string {
  return item.manifest?.name ?? item.id.slice(item.id.indexOf(':') + 1).split('/').pop() ?? item.id;
}
