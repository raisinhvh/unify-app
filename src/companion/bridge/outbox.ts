/** The changes waiting for the PC, kept in IndexedDB so they survive the app being killed. */
import { createSignal } from 'solid-js';
import type { SidebarWebviewMessage } from '../../renderer/protocol';
import { idbDelete, idbGet, idbSet } from './idb';
import { ack, editPrompt, squash, type StoredOp } from './offlineCore';
import { uuid } from './uuid';

const outboxKey = 'outbox';
/** How long an acked op keeps overlaying the PC's state, until that state shows it. */
const recentFor = 8000;

const [ops, setOps] = createSignal<StoredOp[]>([]);
const [recent, setRecent] = createSignal<StoredOp[]>([]);
export { ops, recent };

let owner: string | undefined;
let loaded: Promise<void> = Promise.resolve();
let saving: Promise<void> = Promise.resolve();
let askedPersist = false;
const changeListeners = new Set<() => void>();

/** Called after the user adds, edits or cancels a waiting op, and after acks. */
export function onOutboxChange(listener: () => void): void {
  changeListeners.add(listener);
}

function persist(): Promise<void> {
  saving = saving
    .then(() => loaded)
    .then(() => (owner ? idbSet(outboxKey, { owner, ops: ops() }) : undefined))
    .catch(error => console.warn('[companion] could not save waiting changes', error));
  return saving;
}

function changed(): void {
  void persist();
  for (const listener of changeListeners) listener();
}

/** Reads the ops kept for this pairing; ops kept for another PC are dropped, never sent to this one. */
export function loadOutbox(nextOwner: Promise<string>): Promise<void> {
  loaded = nextOwner.then(async id => {
    if (owner && owner !== id) {
      setOps([]);
      setRecent([]);
    }
    owner = id;
    const saved = await idbGet<{ owner: string; ops: StoredOp[] }>(outboxKey);
    if (saved?.owner !== id) return;
    const known = new Set(saved.ops.map(op => op.id));
    setOps(current => [...saved.ops, ...current.filter(op => !known.has(op.id))]);
  });
  return loaded;
}

export function addOp(message: SidebarWebviewMessage, isLeaf: (project: string, itemId: string) => boolean): void {
  if (!askedPersist) {
    askedPersist = true;
    void navigator.storage?.persist?.().catch(() => undefined);
  }
  setOps(current => squash(current, { id: uuid(), at: Date.now(), message }, isLeaf));
  changed();
}

export function ackOps(ids: string[]): void {
  const { kept, done } = ack(ops(), ids);
  if (!done.length) return;
  setRecent(current => [...current, ...done]);
  setOps(kept);
  window.setTimeout(() => settleRecent(op => done.includes(op)), recentFor);
  changed();
}

/** Stops overlaying the acked ops the PC's state now shows. */
export function settleRecent(shown: (op: StoredOp) => boolean): void {
  if (recent().some(shown)) setRecent(current => current.filter(op => !shown(op)));
}

export function cancelOp(id: string): void {
  setOps(current => current.filter(op => op.id !== id));
  changed();
}

export function editOp(id: string, prompt: string): void {
  setOps(current => editPrompt(current, id, prompt));
  changed();
}

/** These are about to leave the phone. Resolves once that is on disk, so a kill cannot forget it. */
export function markExposed(ids: string[]): Promise<void> {
  const leaving = new Set(ids);
  setOps(current => current.map(op => (leaving.has(op.id) && !op.exposed ? { ...op, exposed: true } : op)));
  return persist();
}

export async function clearOutbox(): Promise<void> {
  owner = undefined;
  loaded = Promise.resolve();
  setOps([]);
  setRecent([]);
  await saving;
  await idbDelete(outboxKey);
}
