/**
 * Companion service worker (built to /unify-companion/sw.js).
 *
 *   shell     install caches the start page, manifest and icons; hashed /assets/ files are cached as they load.
 *             Pages are network-first with the cached shell as fallback, so offline the app still opens (and
 *             shows "PC offline" once its socket fails). Assets are cache-first (their names change per build).
 *   push      payload = CompanionPushPayload JSON → one notification per chat (tag), replacing the older one
 *   click     focuses an open app and asks it to show the chat, or opens the app at `#chat=<id>`
 *
 * Self-contained on purpose (no imports): the WebWorker lib clashes with DOM in one tsconfig, so the few worker
 * types used are declared here.
 */
import type { CompanionPushPayload } from '../main/companion/protocol';

interface WorkerClient {
  url: string;
  focus(): Promise<WorkerClient>;
  postMessage(message: unknown): void;
  navigate?(url: string): Promise<WorkerClient | null>;
}
interface ExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
}
interface PushEvent extends ExtendableEvent {
  data: { json(): unknown; text(): string } | null;
}
interface NotificationEvent extends ExtendableEvent {
  notification: Notification & { data?: { chatId?: string } };
}
interface WorkerScope {
  registration: ServiceWorkerRegistration;
  location: Location;
  clients: {
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<WorkerClient[]>;
    openWindow(url: string): Promise<WorkerClient | null>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
  addEventListener(type: 'push', listener: (event: PushEvent) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: NotificationEvent) => void): void;
}

const worker = self as unknown as WorkerScope;
const cacheName = 'unify-companion-v1';
const scope = new URL('./', worker.location.href).href;
const shell = ['./', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'].map(
  path => new URL(path, scope).href,
);

/** The built index.html names its hashed scripts and styles; cache them now so the first offline open works. */
async function precacheShell(): Promise<void> {
  const cache = await caches.open(cacheName);
  await cache.addAll(shell);
  const index = await cache.match(scope);
  if (!index) return;
  const html = await index.text();
  const assetUrls = Array.from(html.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g), match => new URL(match[1], scope).href);
  await cache.addAll(Array.from(new Set(assetUrls)));
}

worker.addEventListener('install', event => {
  event.waitUntil(precacheShell().then(() => worker.skipWaiting()));
});

worker.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(key => key !== cacheName).map(key => caches.delete(key))))
      .then(() => worker.clients.claim()),
  );
});

worker.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  if (request.mode === 'navigate') {
    event.respondWith(
      // no-cache: revalidate with the server, so a deploy shows up on the next open instead of after Pages' 10 min max-age.
      fetch(request, { cache: 'no-cache' })
        .then(response => {
          const copy = response.clone();
          void caches.open(cacheName).then(cache => cache.put(scope, copy));
          return response;
        })
        .catch(async () => (await caches.match(scope)) || Response.error()),
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(
      cached =>
        cached ||
        fetch(request).then(response => {
          if (response.ok && new URL(request.url).pathname.includes('/assets/')) {
            const copy = response.clone();
            void caches.open(cacheName).then(cache => cache.put(request, copy));
          }
          return response;
        }),
    ),
  );
});

function readPayload(event: PushEvent): CompanionPushPayload | undefined {
  try {
    return event.data?.json() as CompanionPushPayload;
  } catch {
    const text = event.data?.text();
    return text ? { title: 'Unify', body: text, chatId: '', kind: 'done' } : undefined;
  }
}

worker.addEventListener('push', event => {
  const payload = readPayload(event);
  if (!payload) return;
  event.waitUntil(
    worker.registration.showNotification(payload.title || 'Unify', {
      body: payload.body,
      tag: payload.chatId ? `chat:${payload.chatId}` : undefined,
      icon: new URL('./icons/icon-192.png', scope).href,
      badge: new URL('./icons/icon-192.png', scope).href,
      data: { chatId: payload.chatId },
    }),
  );
});

worker.addEventListener('notificationclick', event => {
  event.notification.close();
  const chatId = event.notification.data?.chatId;
  const target = chatId ? `${scope}#chat=${encodeURIComponent(chatId)}` : scope;
  event.waitUntil(
    worker.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
      const open = clients.find(client => client.url.startsWith(scope));
      if (open) {
        await open.focus();
        if (chatId) open.postMessage({ type: 'openChat', chatId });
        return;
      }
      await worker.clients.openWindow(target);
    }),
  );
});
