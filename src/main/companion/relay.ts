import { createHash, randomBytes } from 'node:crypto';
import { lookup, Resolver } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { COMPANION_RELAY_KEY_PREFIX, COMPANION_RELAY_SCRIPT, COMPANION_RELAY_VERSION } from './protocol';
import { RELAY_WORKER_SOURCE } from './relayWorker';

export function relayKey(token: string): string {
  return createHash('sha256').update(COMPANION_RELAY_KEY_PREFIX + token).digest('base64url');
}

export async function deployRelay(apiToken: string, onStep: (step: string) => void): Promise<{ accountId: string; accountName: string; relayUrl: string }> {
  const base = 'https://api.cloudflare.com/client/v4';
  async function api<T>(path: string, method = 'GET', body?: BodyInit, contentType?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${apiToken}` };
    if (contentType) headers['Content-Type'] = contentType;
    let response: Response;
    try { response = await fetch(base + path, { method, headers, body }); }
    catch { throw new Error('Could not reach Cloudflare. Check your connection.'); }
    let payload: { success?: boolean; result?: T; errors?: { message?: string }[] } = {};
    try { payload = await response.json() as typeof payload; } catch { /* Cloudflare may return an empty error body. */ }
    if (!response.ok || payload.success === false) {
      const reason = payload.errors?.[0]?.message?.replaceAll(apiToken, '[redacted]');
      const summary = response.status === 401 || response.status === 403
        ? 'Cloudflare rejected that token. Check its account permissions.'
        : 'Cloudflare could not set up the companion relay.';
      const failure = new Error(reason ? `${summary} ${reason}` : summary) as Error & { status?: number };
      failure.status = response.status;
      throw failure;
    }
    return payload.result as T;
  }
  onStep('Checking token');
  const accounts = await api<{ id: string; name: string }[]>('/accounts');
  const account = accounts?.[0];
  if (!account) throw new Error('No Cloudflare account found. Create the token with "All accounts" under Account Resources.');
  const prefix = `/accounts/${encodeURIComponent(account.id)}`;
  onStep('Setting up workers.dev');
  let subdomain: string | undefined;
  try {
    const result = await api<{ subdomain?: string }>(`${prefix}/workers/subdomain`);
    subdomain = result?.subdomain;
  } catch (error) {
    // An unregistered workers.dev name often returns 404; do not hide permission failures.
    if ((error as { status?: number }).status !== 404) throw error;
  }
  if (!subdomain) {
    subdomain = `unify-${randomBytes(6).toString('hex').slice(0, 8)}`;
    const result = await api<{ subdomain?: string }>(`${prefix}/workers/subdomain`, 'PUT', JSON.stringify({ subdomain }), 'application/json');
    subdomain = result?.subdomain || subdomain;
  }
  onStep('Creating storage');
  const namespaces = await api<{ id: string; title: string }[]>(`${prefix}/storage/kv/namespaces?per_page=100`);
  let namespaceId = namespaces?.find(namespace => namespace.title === COMPANION_RELAY_SCRIPT)?.id;
  if (!namespaceId) {
    const created = await api<{ id: string }>(`${prefix}/storage/kv/namespaces`, 'POST', JSON.stringify({ title: COMPANION_RELAY_SCRIPT }), 'application/json');
    namespaceId = created?.id;
  }
  if (!namespaceId) throw new Error('Cloudflare did not return a storage namespace ID.');
  onStep('Deploying relay');
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ main_module: 'worker.js', compatibility_date: '2025-01-01', bindings: [{ type: 'kv_namespace', name: 'HOSTS', namespace_id: namespaceId }] })], { type: 'application/json' }), 'metadata.json');
  form.append('worker.js', new Blob([RELAY_WORKER_SOURCE], { type: 'application/javascript+module' }), 'worker.js');
  const script = `${prefix}/workers/scripts/${COMPANION_RELAY_SCRIPT}`;
  await api(script, 'PUT', form);
  await api(`${script}/subdomain`, 'POST', JSON.stringify({ enabled: true, previews_enabled: false }), 'application/json');
  // Do not poll the new address here: a fresh workers.dev name can take minutes to get DNS and a
  // certificate, and early lookups get cached as "not found" by home routers. publish() retries instead.
  const relayUrl = `https://${COMPANION_RELAY_SCRIPT}.${subdomain}.workers.dev`;
  return { accountId: account.id, accountName: account.name, relayUrl };
}

const cloudflareResolver = new Resolver({ timeout: 4000, tries: 2 });
cloudflareResolver.setServers(['1.1.1.1', '1.0.0.1']);

/** System DNS first; if it says the name does not exist (often a stale negative cache), ask 1.1.1.1. */
const relayLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, options, (error, address, family) => {
    if (!error) {
      (callback as (...args: unknown[]) => void)(null, address, family);
      return;
    }
    cloudflareResolver.resolve4(hostname, (fallbackError, addresses) => {
      if (fallbackError || !addresses.length) {
        callback(error, '', 4);
        return;
      }
      if (options.all) (callback as (...args: unknown[]) => void)(null, addresses.map(value => ({ address: value, family: 4 })));
      else callback(null, addresses[0], 4);
    });
  });
};

export interface RelayRequestOptions {
  body?: string;
  headers?: Record<string, string>;
  /** Longest answer accepted, in bytes. */
  maxBytes?: number;
  /** Total time allowed, in ms; 10 s without any traffic also ends it. */
  deadline?: number;
}
export type RelayRequest = (url: string, method: string, options?: RelayRequestOptions) => Promise<{ status: number; body: string }>;

export const relayRequest: RelayRequest = (url, method, { body, headers = {}, maxBytes = 64 * 1024, deadline = 20000 } = {}) => {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, {
      method,
      lookup: relayLookup,
      timeout: 10000,
      headers: body ? { ...headers, 'Content-Length': Buffer.byteLength(body) } : headers,
    }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) request.destroy(new Error('The relay answer is too large.'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    const timer = setTimeout(() => request.destroy(new Error('Timed out reaching the relay.')), deadline);
    request.on('timeout', () => request.destroy(new Error('Timed out reaching the relay.')));
    request.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    request.end(body);
  });
};

export async function publishRelay(relayUrl: string, token: string, wsUrl: string): Promise<void> {
  const { status } = await relayRequest(`${relayUrl}/v1/hosts/${relayKey(token)}`, 'PUT', { body: JSON.stringify({ url: wsUrl, token }), headers: { 'Content-Type': 'application/json' } });
  if (status < 200 || status >= 300) throw new Error(`Relay rejected the tunnel URL (HTTP ${status}).`);
}

/** Whether the deployed Worker predates this app's; undefined when that cannot be told right now. */
export async function relayOutdated(relayUrl: string, request: RelayRequest = relayRequest): Promise<boolean | undefined> {
  try {
    const { status, body } = await request(`${relayUrl}/v1/version`, 'GET');
    if (status === 404) return true;
    if (status !== 200) return undefined;
    const version = (JSON.parse(body) as { version?: unknown }).version;
    return typeof version === 'number' ? version < COMPANION_RELAY_VERSION : undefined;
  } catch {
    return undefined;
  }
}
