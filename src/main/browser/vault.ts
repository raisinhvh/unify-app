import { app, ipcMain, safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { VaultEntry, VaultSave } from '../../engine/browser/contract';

interface StoredEntry extends VaultEntry {
  password: string;
}

function path(): string {
  return join(app.getPath('userData'), 'browser-vault.json');
}

function origin(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Enter a site origin.');
  const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only HTTP and HTTPS sites are supported.');
  return url.origin;
}

async function entries(): Promise<StoredEntry[]> {
  try {
    const data = JSON.parse(await readFile(path(), 'utf8')) as { version: number; entries: StoredEntry[] };
    if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('Unsupported browser vault format.');
    return data.entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function persist(items: StoredEntry[]): Promise<void> {
  const temporary = `${path()}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, entries: items }), { mode: 0o600 });
  await rename(temporary, path());
}

function publicEntry(entry: StoredEntry): VaultEntry {
  const { password: _password, ...visible } = entry;
  return visible;
}

/** Whether OS-backed encryption is available for browser logins. */
export function available(): boolean {
  return safeStorage.isEncryptionAvailable();
}

/** List saved logins without exposing their passwords. */
export async function list(): Promise<VaultEntry[]> {
  return (await entries()).map(publicEntry);
}

/** Encrypt and atomically save a login; omitted passwords on updates stay unchanged. */
export async function save(input: VaultSave): Promise<VaultEntry> {
  if (!available()) throw new Error('Secure password storage is unavailable.');
  const normalizedOrigin = origin(input.origin);
  if (typeof input.username !== 'string' || !input.username.trim()) throw new Error('Enter a username.');
  const items = await entries();
  const previous = input.id ? items.find(item => item.id === input.id) : undefined;
  if (input.id && !previous) throw new Error('Saved login not found.');
  if (!previous && !input.password) throw new Error('Enter a password.');
  const entry: StoredEntry = {
    id: previous?.id || randomUUID(),
    origin: normalizedOrigin,
    username: input.username.trim(),
    label: input.label,
    updatedAt: Date.now(),
    password: input.password === undefined && previous
      ? previous.password
      : safeStorage.encryptString(input.password || '').toString('base64'),
  };
  if (previous) items[items.indexOf(previous)] = entry;
  else items.push(entry);
  await persist(items);
  return publicEntry(entry);
}

/** Remove a saved login by id. */
export async function remove(id: string): Promise<void> {
  await persist((await entries()).filter(entry => entry.id !== id));
}

/** Decrypt a login only inside Electron main for explicit user operations. */
export async function decrypt(id: string): Promise<{ entry: VaultEntry; password: string }> {
  const entry = (await entries()).find(item => item.id === id);
  if (!entry) throw new Error('Saved login not found.');
  if (!available()) throw new Error('Secure password storage is unavailable.');
  return {
    entry: publicEntry(entry),
    password: safeStorage.decryptString(Buffer.from(entry.password, 'base64')),
  };
}

/** Check that a page host is the login host or its subdomain. */
export function hostMatches(pageUrl: string, entryOrigin: string): boolean {
  try {
    const page = new URL(pageUrl);
    const entry = new URL(entryOrigin);
    return (page.protocol === 'http:' || page.protocol === 'https:')
      && (page.hostname === entry.hostname || page.hostname.endsWith(`.${entry.hostname}`));
  } catch {
    return false;
  }
}

/** List logins applicable to the active page of a chat. */
export async function matches(chatId: string, currentUrl: (chatId: string) => string): Promise<VaultEntry[]> {
  const url = currentUrl(chatId);
  return (await list()).filter(entry => hostMatches(url, entry.origin));
}

/** Register the Settings and browser-card vault IPC methods. */
export function registerVaultIpc(currentUrl: (chatId: string) => string): void {
  ipcMain.handle('unify:vault-available', () => available());
  ipcMain.handle('unify:vault-list', () => list());
  ipcMain.handle('unify:vault-save', (_event, input: VaultSave) => save(input));
  ipcMain.handle('unify:vault-remove', (_event, id: string) => remove(id));
  ipcMain.handle('unify:vault-reveal', async (_event, id: string) => (await decrypt(id)).password);
  ipcMain.handle('unify:vault-matches', (_event, chatId: string) => matches(chatId, currentUrl));
}
