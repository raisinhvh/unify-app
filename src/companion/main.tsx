/**
 * Companion entry. Order matters: the pairing fragment is read and stripped first, then the phone bridge is
 * installed with setBridge, and only then are the app modules (which read persisted state through the bridge as
 * they load) imported.
 */
import { setBridge } from '../renderer/bridge';
import { companionBridge, setTransportFactory } from './bridge/connection';
import { consumePairFragment, savePair } from './pairing';

async function boot(): Promise<void> {
  consumePairFragment();
  const params = new URLSearchParams(window.location.search);
  if (import.meta.env.DEV && params.has('mock')) {
    const { createMockTransportFactory } = await import('./bridge/mock');
    setTransportFactory(await createMockTransportFactory({
      state: params.get('state') || undefined,
      creatives: params.get('creatives'),
      scheduler: params.get('scheduler'),
      apps: params.get('apps'),
    }));
    if (params.get('state') !== 'unpaired') savePair({ u: 'wss://mock.trycloudflare.com/ws', t: 'mock-token', n: 'Studio PC', v: 1 });
    else localStorage.removeItem('unify-companion:pair');
  }
  setBridge(companionBridge);
  const root = document.getElementById('root');
  if (!root) throw new Error('#root is missing from index.html');
  const { applyAccessibility } = await import('../renderer/theme/accessibility');
  applyAccessibility();
  const { watchViewport } = await import('./viewport');
  watchViewport();
  const { startCompanion } = await import('./App');
  startCompanion(root);
  registerServiceWorker();
}

function registerServiceWorker(): void {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(error => {
    console.warn('[companion] service worker', error);
  });
}

void boot();
