/** Mirrors COMPANION_RELAY_KEY_PREFIX (protocol.ts is type-only on the phone). */
const relayKeyPrefix = 'unify-relay:';
const tunnelUrlPattern = /^wss:\/\/[a-z0-9-]+\.trycloudflare\.com\/ws$/;

export async function relayKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(relayKeyPrefix + token));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function lookupRelay(relayUrl: string, token: string): Promise<string | undefined> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const key = await relayKey(token);
    const response = await fetch(`${relayUrl}/v1/hosts/${key}`, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) return undefined;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !('url' in data)) return undefined;
    const url = data.url;
    return typeof url === 'string' && tunnelUrlPattern.test(url) ? url : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}
