/** Which app is open in the Apps screen; kept per window, so Apps comes back the way it was left. */
import { createSignal } from 'solid-js';
import { bridge, popoutChatId } from '../../bridge';
import { readPersisted, writePersisted } from '../../persist';
import { navigate } from '../../router';
import { appEnabled, findApp } from './registry';

const openKey = 'apps.open';

// Creatives was a screen of its own before Apps.
const firstOpen = readPersisted<string | undefined>('route', undefined) === 'creatives'
  ? 'creatives'
  : readPersisted<string>(openKey, '');

const [openAppId, setOpenAppId] = createSignal(firstOpen);

export { openAppId };

export function openApp(id: string): void {
  setOpenAppId(id);
  writePersisted(openKey, id);
}

/** Back to the list of apps. */
export function closeApp(): void {
  openApp('');
}

/** Shows apps in a shell of its own instead of the Apps screen: the phone (src/companion/nav.ts). */
export interface AppHost {
  /** Whether apps can be asked for anything. An older Unify on the PC cannot pass it on. */
  reachable: () => boolean;
  canOpen: (appId: string) => boolean;
  open: (appId: string, itemId: string) => void;
}

let appHost: AppHost | undefined;

export function setAppHost(host: AppHost): void {
  appHost = host;
}

/** False where a card can only show what came with the chat. Only the phone sends input to the browser. */
export function appsReachable(): boolean {
  return appHost ? appHost.reachable() : !bridge().browser?.input;
}

/** True for an app that is on, where the window can show it: not in a pop-out window of one chat. */
export function canOpenApp(id: string): boolean {
  if (!findApp(id) || !appEnabled(id) || !appsReachable()) return false;
  return appHost ? appHost.canOpen(id) : !popoutChatId();
}

/** Opens an app at one of its items (AppCard.id). When the item cannot be shown the app opens as it was left. */
export async function openAppAt(appId: string, itemId: string): Promise<void> {
  if (appHost) {
    appHost.open(appId, itemId);
    return;
  }
  try {
    // Chosen first, so the screen never shows another item for a moment.
    await findApp(appId)?.openItem?.(itemId);
  } catch (error) {
    console.error(`Could not show ${itemId} in ${appId}`, error);
  }
  openApp(appId);
  navigate('apps');
}