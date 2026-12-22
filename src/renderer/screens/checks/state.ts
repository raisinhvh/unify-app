/** Checks screen state shared by the list and the page: the open check and the form. */
import { createMemo, createRoot, createSignal } from 'solid-js';
import type { CheckScope, CheckSummary } from '@engine/checks/types';
import { readPersisted, writePersisted } from '../../persist';
import { checkItems } from './adapter';

const [selectedId, setSelectedId] = createSignal<string | undefined>(readPersisted<string | undefined>('checks.selected', undefined));
/** The open form: a new check (no id) or an edit. */
const [editing, setEditing] = createSignal<{ id?: string } | undefined>();
export { editing, selectedId };

export function selectCheck(id: string | undefined): void {
  setEditing(undefined);
  setSelectedId(id);
  writePersisted('checks.selected', id);
}

export function openForm(id?: string): void {
  setEditing({ id });
}

export function closeForm(): void {
  setEditing(undefined);
}

export const selectedCheck = createRoot(() =>
  createMemo<CheckSummary | undefined>(() => checkItems().find(item => item.id === selectedId())),
);

export const scopeLabels: Record<CheckScope, string> = {
  project: 'This project',
  global: 'Everywhere',
};
