/**
 * Web Push for the companion (C11, C13). The PC pushes with its own VAPID key (welcome.vapidPublicKey), so the
 * phone subscribes with that key and hands the subscription to the PC over the socket.
 *
 * iOS only allows push for a Home Screen app, so there the toggle is offered only when running standalone;
 * in Safari the Settings screen shows the Add to Home Screen hint instead.
 */
import { createSignal } from 'solid-js';
import { sendPushSubscription, vapidPublicKey } from './bridge/connection';

export const isIOS = (): boolean =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const isStandalone = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** Push can be offered here: supported, and on iOS only inside the Home Screen app. */
export const pushAvailable = (): boolean => pushSupported() && (!isIOS() || isStandalone());

const enabledKey = 'unify-companion:push';
const [pushEnabled, setPushEnabled] = createSignal(localStorage.getItem(enabledKey) === '1');
const [pushError, setPushError] = createSignal<string>();
export { pushEnabled, pushError };

function urlBase64ToBytes(base64url: string): Uint8Array {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4);
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

function remember(enabled: boolean): void {
  setPushEnabled(enabled);
  localStorage.setItem(enabledKey, enabled ? '1' : '0');
}

/** Must run from a tap: asks for permission, subscribes and sends the subscription to the PC. */
export async function enablePush(): Promise<void> {
  setPushError(undefined);
  try {
    const key = vapidPublicKey();
    if (!key) throw new Error('Connect to your PC first.');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Notifications are blocked for Unify in your phone settings.');
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ||
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(key) as BufferSource,
      }));
    const json = subscription.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) throw new Error('The browser returned an incomplete subscription.');
    if (!sendPushSubscription({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } })) {
      throw new Error('Not connected to your PC.');
    }
    remember(true);
  } catch (error) {
    remember(false);
    setPushError(error instanceof Error ? error.message : String(error));
  }
}

export async function disablePush(): Promise<void> {
  setPushError(undefined);
  sendPushSubscription(null);
  remember(false);
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
  } catch {
    // The PC already dropped this device; a stale local subscription does no harm.
  }
}
