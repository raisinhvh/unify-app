/**
 * Soft chime when an agent needs the user (approval or question request), behind the
 * 'notifications.sound' feature. The sound is synthesized with WebAudio — no asset files —
 * so it can start the moment a request arrives without anything being loaded.
 */
import { onHostMessage } from './index';
import { feature } from './features';
import { playTones } from './tones';

/** Only one chime per this window, so a burst of requests does not stack into noise. */
const CHIME_INTERVAL_MS = 1500;

let lastChimeAt = 0;

/** Play the two-tone chime (A5 then E6-ish), unless one played very recently. */
function chime(): void {
  const now = Date.now();
  if (now - lastChimeAt < CHIME_INTERVAL_MS) return;
  lastChimeAt = now;

  playTones([660, 880]);
}

/**
 * Listen for host messages and chime when a NEW request needs the user. Returns the
 * unsubscribe function.
 */
export function startNotifySound(): () => void {
  return onHostMessage(message => {
    if (message.type !== 'approvalRequest' && message.type !== 'questionRequest') return;
    if (!feature<boolean>('notifications.sound')) return;
    chime();
  });
}
