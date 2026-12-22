/**
 * DEV ONLY. A fake `window.unify.companion` for the browser preview, so Settings > Mobile companion can be
 * screenshotted in every state without Electron.
 *
 *   ?companionMock=off | downloading | starting | online | error
 *   &cloudflareMock=disconnected | connecting | connected | error | publishError | outdated   (default disconnected)
 *
 * The mock also plays the real sequence when toggled: Downloading 0–100%, Starting, Online. Reset pairing drops
 * every device and draws a new code. The QR code is a stand-in pattern, not a scannable code.
 * Connect Cloudflare plays the connect steps, then connects; the token "bad" fails at the first step instead.
 */
import type { CompanionCloudflareStatus, CompanionPreloadApi, CompanionStatus } from '../../../main/companion/protocol';

type MockState = CompanionStatus['state'];
/** `publishError` is connected with a failed tunnel-URL publish (the warn caption while connected). */
type CloudflareMockState = CompanionCloudflareStatus['state'] | 'publishError' | 'outdated';

const mockStates: MockState[] = ['off', 'downloading', 'starting', 'online', 'error'];
const cloudflareMockStates: CloudflareMockState[] = ['disconnected', 'connecting', 'connected', 'error', 'publishError', 'outdated'];

/** The steps the real connect reports, in order. */
const cloudflareSteps = ['Checking token', 'Setting up workers.dev', 'Creating storage', 'Deploying relay'];
const cloudflareStepMs = 700;

/** The state named by `?companionMock=`, or undefined when the preview did not ask for the mock. */
export function requestedMockState(): MockState | undefined {
  const value = new URLSearchParams(location.search).get('companionMock');
  if (value === null) return undefined;
  return mockStates.includes(value as MockState) ? (value as MockState) : 'online';
}

/** The Cloudflare state named by `?cloudflareMock=`, disconnected when absent or unknown. */
function requestedCloudflareState(): CloudflareMockState {
  const value = new URLSearchParams(location.search).get('cloudflareMock');
  return cloudflareMockStates.includes(value as CloudflareMockState) ? (value as CloudflareMockState) : 'disconnected';
}

function connectedCloudflare(): CompanionCloudflareStatus {
  return {
    state: 'connected',
    accountName: "Alice's Account",
    relayUrl: 'https://unify-companion-relay.alice.workers.dev',
  };
}

function cloudflareFor(state: CloudflareMockState): CompanionCloudflareStatus {
  switch (state) {
    case 'disconnected':
      return { state: 'disconnected' };
    case 'connecting':
      return { state: 'connecting', step: cloudflareSteps[3] };
    case 'connected':
      return connectedCloudflare();
    case 'error':
      return { state: 'error', error: 'Cloudflare rejected the token. Check that it was copied in full and has not expired.' };
    case 'outdated':
      return { ...connectedCloudflare(), outdated: true };
    case 'publishError':
      return { ...connectedCloudflare(), error: 'Could not reach the relay to publish the new link. Retrying in a minute.' };
  }
}

/** Small deterministic generator, so the same seed always draws the same code. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A QR-looking 29×29 grid with the three finder squares, drawn as one SVG path. */
function sampleQrSvg(seed: number): string {
  const size = 29;
  const random = seededRandom(seed);
  const inFinder = (x: number, y: number) => {
    const corners = [[0, 0], [size - 7, 0], [0, size - 7]];
    return corners.some(([left, top]) => x >= left - 1 && x <= left + 7 && y >= top - 1 && y <= top + 7);
  };
  const cells: string[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!inFinder(x, y) && random() < 0.5) cells.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  const finders = [[0, 0], [size - 7, 0], [0, size - 7]]
    .map(([left, top]) => `M${left} ${top}h7v7h-7zM${left + 1} ${top + 1}v5h5v-5zM${left + 2} ${top + 2}h3v3h-3z`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${size + 4} ${size + 4}" shape-rendering="crispEdges">`
    + `<path fill="#000" fill-rule="evenodd" d="${finders}${cells.join('')}"/></svg>`;
}

const minute = 60_000;

function sampleDevices(): CompanionStatus['devices'] {
  return [
    { id: 'phone-1', name: 'iPhone 15', connectedAt: Date.now() - 2 * minute },
    { id: 'phone-2', name: 'Pixel 8', connectedAt: Date.now() - 3 * 60 * minute },
  ];
}

function onlineStatus(seed: number, devices: CompanionStatus['devices']): Omit<CompanionStatus, 'cloudflare'> {
  return {
    enabled: true,
    state: 'online',
    publicUrl: 'https://lantern-pine-orbit.trycloudflare.com',
    pairUrl: `https://raisinhvh.github.io/unify-companion/#pair=eyJ1Ijoid3NzOi8vbGFudGVybi1waW5lLW9yYml0LnRyeWNsb3VkZmxhcmUuY29tL3dzIiwidCI6Im${seed}`,
    qrSvg: sampleQrSvg(seed),
    devices,
  };
}

function statusFor(state: MockState): Omit<CompanionStatus, 'cloudflare'> {
  switch (state) {
    case 'off':
      return { enabled: false, state: 'off', devices: [] };
    case 'downloading':
      return { enabled: true, state: 'downloading', downloadPercent: 42, devices: [] };
    case 'starting':
      return { enabled: true, state: 'starting', devices: [] };
    case 'online':
      return onlineStatus(7, sampleDevices());
    case 'error':
      return { enabled: true, state: 'error', error: 'The tunnel did not start: cloudflared exited with code 1.', devices: [] };
  }
}

export function createCompanionMock(initial: MockState): CompanionPreloadApi {
  let cloudflare = cloudflareFor(requestedCloudflareState());
  let status: CompanionStatus = { ...statusFor(initial), cloudflare };
  let seed = 7;
  let timers: number[] = [];
  let cloudflareTimers: number[] = [];
  const listeners = new Set<(status: CompanionStatus) => void>();

  /** Every status carries the current Cloudflare state, like the real main process. */
  const publish = (next: Omit<CompanionStatus, 'cloudflare'>) => {
    status = { ...next, cloudflare };
    for (const listener of listeners) listener(status);
  };

  const publishCloudflare = (next: CompanionCloudflareStatus) => {
    cloudflare = next;
    publish(status);
  };

  const stopCloudflare = () => {
    for (const timer of cloudflareTimers) window.clearTimeout(timer);
    cloudflareTimers = [];
  };

  const stopTimers = () => {
    for (const timer of timers) window.clearTimeout(timer);
    timers = [];
  };

  const later = (delay: number, run: () => void) => {
    timers.push(window.setTimeout(run, delay));
  };

  const playStart = () => {
    stopTimers();
    for (let step = 0; step <= 10; step += 1) {
      later(step * 160, () => publish({ enabled: true, state: 'downloading', downloadPercent: step * 10, devices: [] }));
    }
    later(1900, () => publish({ enabled: true, state: 'starting', devices: [] }));
    later(3000, () => publish(onlineStatus(seed, [])));
    later(5200, () => publish(onlineStatus(seed, sampleDevices().slice(0, 1))));
  };

  return {
    getStatus: async () => status,
    setEnabled: async enabled => {
      if (enabled) playStart();
      else {
        stopTimers();
        publish({ enabled: false, state: 'off', devices: [] });
      }
      return status;
    },
    connectCloudflare: apiToken => {
      stopCloudflare();
      const failing = apiToken.trim() === 'bad';
      const steps = failing ? cloudflareSteps.slice(0, 1) : cloudflareSteps;
      return new Promise(resolve => {
        steps.forEach((step, index) => {
          cloudflareTimers.push(window.setTimeout(() => publishCloudflare({ state: 'connecting', step }), index * cloudflareStepMs));
        });
        cloudflareTimers.push(window.setTimeout(() => {
          publishCloudflare(failing
            ? { state: 'error', error: 'Cloudflare rejected the token. Check that it was copied in full and has not expired.' }
            : connectedCloudflare());
          resolve(status);
        }, steps.length * cloudflareStepMs));
      });
    },
    disconnectCloudflare: async () => {
      stopCloudflare();
      publishCloudflare({ state: 'disconnected' });
      return status;
    },
    resetPairing: async () => {
      seed += 1;
      if (status.state === 'online') publish(onlineStatus(seed, []));
      return status;
    },
    onStatus: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
