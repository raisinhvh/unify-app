/**
 * The one paired PC. The QR code opens `…/unify-companion/#pair=<base64url(JSON PairPayload)>`; the payload is kept
 * in localStorage and the fragment is stripped from the address bar straight away so it never lands in history.
 *
 * iOS keeps a Home Screen app's storage apart from Safari's, so a phone that paired in Safari and then added the
 * app to the Home Screen pairs again inside it (scan or paste the link in the app).
 */
import type { PairPayload } from '../main/companion/protocol';

const pairKey = 'unify-companion:pair';

/** Decodes a pair link, a bare `#pair=` fragment or the base64url payload itself. Undefined when it is not one. */
export function parsePairLink(text: string): PairPayload | undefined {
  const trimmed = text.trim();
  const match = /#pair=([A-Za-z0-9_-]+)/.exec(trimmed);
  const encoded = match ? match[1] : /^[A-Za-z0-9_-]{20,}$/.test(trimmed) ? trimmed : undefined;
  if (!encoded) return undefined;
  try {
    const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), character => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as Partial<PairPayload>;
    if (typeof payload.u !== 'string' || typeof payload.t !== 'string') return undefined;
    if (!/^wss?:\/\//.test(payload.u)) return undefined;
    return {
      u: payload.u,
      t: payload.t,
      n: typeof payload.n === 'string' && payload.n ? payload.n : 'Your PC',
      v: typeof payload.v === 'number' ? payload.v : 1,
      ...(typeof payload.r === 'string' && payload.r.startsWith('https://') ? { r: payload.r } : {}),
    };
  } catch {
    return undefined;
  }
}

export function storedPair(): PairPayload | undefined {
  try {
    const raw = localStorage.getItem(pairKey);
    return raw ? (JSON.parse(raw) as PairPayload) : undefined;
  } catch {
    return undefined;
  }
}

export function savePair(payload: PairPayload): void {
  localStorage.setItem(pairKey, JSON.stringify(payload));
}

export function updateStoredUrl(u: string): void {
  const current = storedPair();
  if (current) savePair({ ...current, u });
}

export function forgetPair(): void {
  localStorage.removeItem(pairKey);
}

/** Takes `#pair=` out of the URL (saving it), leaving any other fragment such as `#chat=<id>`. */
export function consumePairFragment(): PairPayload | undefined {
  const hash = window.location.hash;
  if (!hash.includes('pair=')) return undefined;
  const payload = parsePairLink(hash);
  if (payload) savePair(payload);
  history.replaceState(null, '', window.location.pathname + window.location.search);
  return payload;
}

/** `#chat=<id>` (a notification click), consumed once. */
export function consumeChatFragment(): string | undefined {
  const match = /#chat=([^&]+)/.exec(window.location.hash);
  if (!match) return undefined;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  return decodeURIComponent(match[1]);
}
