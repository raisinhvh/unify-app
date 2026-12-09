/**
 * "Add Unify to your Home Screen" (C01b). Shown once after pairing in iOS Safari, and from Settings › About.
 * The Home Screen app opens full screen and is the only place iOS allows push notifications.
 */
import { createSignal, For, type JSX } from 'solid-js';
import { Button, Icon } from '../../renderer/components';
import { isIOS, isStandalone } from '../push';
import { Sheet } from './Sheet';

const [hintOpen, setHintOpen] = createSignal(false);
export { hintOpen, setHintOpen };

const seenKey = 'unify-companion:home-hint-seen';

/** Opens the hint once, in iOS Safari only. */
export function offerHomeScreenHint(): void {
  if (!isIOS() || isStandalone() || localStorage.getItem(seenKey)) return;
  localStorage.setItem(seenKey, '1');
  setHintOpen(true);
}

const steps = [
  { text: 'Tap Share in the Safari toolbar', icon: 'upload' as const },
  { text: 'Choose Add to Home Screen', icon: 'plus' as const },
  { text: 'Open Unify from your Home Screen', icon: undefined },
];

export function HomeScreenHint(): JSX.Element {
  const close = () => setHintOpen(false);
  return (
    <Sheet open={hintOpen()} onClose={close} bare>
      <div class="hint-head">
        <img class="app-icon small" src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" />
        <div>
          <div class="hint-title">Add Unify to your Home Screen</div>
          <div class="hint-text">Opens full screen and can send you push notifications.</div>
        </div>
      </div>
      <ol class="group-card steps-card">
        <For each={steps}>
          {(step, index) => (
            <li class="step-row">
              <span class="step-number">{index() + 1}</span>
              <span class="step-text">{step.text}</span>
              {step.icon ? (
                <Icon name={step.icon} size={16} />
              ) : (
                <img class="app-icon tiny" src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" />
              )}
            </li>
          )}
        </For>
      </ol>
      <Button variant="primary" class="wide-button" onClick={close}>
        Got it
      </Button>
      <Button variant="text" class="wide-button" onClick={close}>
        Not now
      </Button>
    </Sheet>
  );
}
