/**
 * The encrypted copy of the waiting changes on the user's relay (main/companion/protocol.ts "Mailbox"), so the PC can
 * apply them with the phone closed. Written only while the PC is unreachable; nothing secret goes in a URL or a log.
 */
import { createSignal } from 'solid-js';
import { idbDelete, idbGet, idbSet } from './idb';
import { mailboxKeys, mailboxLimit, sealBox, type MailboxKeys, type StoredOp } from './offlineCore';
import { markExposed, onOutboxChange, ops } from './outbox';
import { uuid } from './uuid';

export type MailboxState = 'idle' | 'stored' | 'too-big' | 'outdated' | 'no-internet' | 'no-relay';

const debounceFor = 3000;
const retryAfter = 60_000;
/** Workers KV can be this far behind, so a younger box may be missing from a read without having been taken. */
const relayLag = 60_000;
const deviceKey = 'unify-companion:device';
/** A box that could not be deleted when the PC was forgotten; `auth` is derived, never the token. */
const leftoverKey = 'unify-companion:delete-box';
const writtenKey = 'mailbox';

const [mailboxState, setMailboxState] = createSignal<MailboxState>('idle');
export { mailboxState };

interface Relay {
  url: string;
  keys: Promise<MailboxKeys>;
}

let relay: Relay | undefined;
let paired = false;
let unreachable: () => boolean = () => true;
let timer: number | undefined;
let chain: Promise<void> = Promise.resolve();

function device(): string {
  try {
    let id = localStorage.getItem(deviceKey);
    if (!id) {
      id = uuid();
      localStorage.setItem(deviceKey, id);
    }
    return id;
  } catch {
    return (sessionDevice ??= uuid());
  }
}
let sessionDevice: string | undefined;

async function call(url: string, keys: MailboxKeys, init: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    cache: 'no-store',
    headers: { authorization: `Bearer ${keys.auth}` },
  });
}

/** When the box was last written, or undefined when there is none. */
async function writtenAt(id: string): Promise<number | undefined> {
  const saved = await idbGet<{ id: string; at: number }>(writtenKey);
  return saved?.id === id ? saved.at : undefined;
}

/** The oldest waiting ops that fit in one box; order matters, so nothing is skipped over. */
async function fit(keys: MailboxKeys, list: StoredOp[]): Promise<{ body?: string; included: StoredOp[] }> {
  let size = 64;
  let count = 0;
  for (const op of list) {
    size += new TextEncoder().encode(JSON.stringify(op)).length + 1;
    if (size * 4 / 3 > mailboxLimit) break;
    count += 1;
  }
  const included = list.slice(0, count);
  return { body: included.length ? await sealBox(keys.key, included) : undefined, included };
}

async function sync(): Promise<void> {
  if (!paired) return;
  const list = ops();
  if (!relay) {
    setMailboxState(list.length ? 'no-relay' : 'idle');
    return;
  }
  const { url } = relay;
  const keys = await relay.keys;
  const box = `${url}/v1/mail/${keys.id}/${device()}`;
  const written = await writtenAt(keys.id);
  const remove = async (): Promise<void> => {
    const response = await call(box, keys, { method: 'DELETE' });
    if (!response.ok) throw new Error(`relay ${response.status}`);
    await idbDelete(writtenKey);
  };
  try {
    if (!list.length) {
      if (written !== undefined) await remove();
      setMailboxState('idle');
      return;
    }
    // With the PC connected the ops go straight to it; an existing box is still kept in step after acks.
    if (!unreachable() && written === undefined) {
      setMailboxState('idle');
      return;
    }
    const version = await fetch(`${url}/v1/version`, { cache: 'no-store' });
    if (version.status === 404) {
      setMailboxState('outdated');
      return;
    }
    if (!version.ok) throw new Error(`relay ${version.status}`);
    const { body, included } = await fit(keys, list);
    if (!body) {
      if (written !== undefined) await remove();
      setMailboxState('too-big');
      return;
    }
    await markExposed(included.map(op => op.id));
    await idbSet(writtenKey, { id: keys.id, at: Date.now() });
    const response = await call(box, keys, { method: 'PUT', body, keepalive: body.length < 60_000 });
    if (response.status === 413) {
      await remove();
      setMailboxState('too-big');
      return;
    }
    if (!response.ok) throw new Error(`relay ${response.status}`);
    setMailboxState(included.length < list.length ? 'too-big' : 'stored');
  } catch {
    setMailboxState('no-internet');
    window.clearTimeout(timer);
    timer = window.setTimeout(flushMailbox, retryAfter);
  }
}

/** Write (or delete) now. */
export function flushMailbox(): void {
  window.clearTimeout(timer);
  timer = undefined;
  chain = chain.then(sync).catch(error => console.warn('[companion] mailbox', error instanceof Error ? error.name : ''));
}

export function scheduleMailbox(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(flushMailbox, debounceFor);
}

async function deleteLeftover(): Promise<void> {
  try {
    const raw = localStorage.getItem(leftoverKey);
    if (!raw) return;
    const { url, auth } = JSON.parse(raw) as { url: string; auth: string };
    const response = await fetch(url, { method: 'DELETE', headers: { authorization: `Bearer ${auth}` } });
    if (response.ok) localStorage.removeItem(leftoverKey);
  } catch {
    // Still no internet; the box expires on the relay after 30 days anyway.
  }
}

export function startMailbox(relayUrl: string | undefined, token: string, isUnreachable: () => boolean): void {
  paired = true;
  unreachable = isUnreachable;
  relay = relayUrl ? { url: relayUrl.replace(/\/+$/, ''), keys: mailboxKeys(token) } : undefined;
  setMailboxState('idle');
  void deleteLeftover();
  if (ops().length) scheduleMailbox();
}

/** "Forget this PC": take the box off the relay, now or as soon as there is internet. */
export function wipeMailbox(): void {
  const current = relay;
  const id = device();
  relay = undefined;
  paired = false;
  window.clearTimeout(timer);
  setMailboxState('idle');
  if (!current) return;
  chain = chain.then(async () => {
    const keys = await current.keys;
    if (await writtenAt(keys.id) === undefined) return;
    try {
      localStorage.setItem(leftoverKey, JSON.stringify({ url: `${current.url}/v1/mail/${keys.id}/${id}`, auth: keys.auth }));
    } catch {
      // Storage unavailable: the delete below is the only try.
    }
    await idbDelete(writtenKey);
    await deleteLeftover();
  }).catch(() => undefined);
}

/** False once the PC has evidently taken the box; undefined when that cannot be told. */
export async function boxStillWaiting(): Promise<boolean | undefined> {
  if (!relay) return undefined;
  try {
    const keys = await relay.keys;
    const at = await writtenAt(keys.id);
    if (at === undefined || Date.now() - at < relayLag) return undefined;
    const response = await call(`${relay.url}/v1/mail/${keys.id}`, keys, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return undefined;
    const { boxes } = await response.json() as { boxes: { device: string }[] };
    return boxes.some(box => box.device === device());
  } catch {
    return undefined;
  }
}

onOutboxChange(scheduleMailbox);
window.addEventListener('online', () => {
  void deleteLeftover();
  flushMailbox();
});
window.addEventListener('pagehide', () => {
  if (timer !== undefined) flushMailbox();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && timer !== undefined) flushMailbox();
});
