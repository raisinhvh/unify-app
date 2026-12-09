/**
 * Settings tab (C11).
 *
 *   Paired PC       the PC, its state, the link it uses, Forget this PC (confirmed)
 *   Notifications   one Push switch (the PC decides which events push: approvals, questions, finished turns).
 *                   In iOS Safari it is replaced by the Add to Home Screen hint, as iOS only pushes to Home Screen apps.
 *   About           companion and desktop versions, Home Screen help
 */
import { createSignal, Show, type JSX } from 'solid-js';
import { Icon, Toggle } from '../../renderer/components';
import { disconnect, hostInfo, isOnline, pairedHostName, reconnectNow, status } from '../bridge/connection';
import { forgetPair } from '../pairing';
import { disablePush, enablePush, isIOS, isStandalone, pushAvailable, pushEnabled, pushError, pushSupported } from '../push';
import { Glyph } from '../ui/Glyph';
import { ConnectionLabel } from '../ui/HostHeader';
import { setHintOpen } from '../ui/HomeScreenHint';
import { Sheet } from '../ui/Sheet';

export function SettingsScreen(): JSX.Element {
  const [confirmForget, setConfirmForget] = createSignal(false);
  const [pushBusy, setPushBusy] = createSignal(false);
  const forget = () => {
    setConfirmForget(false);
    void disablePush();
    forgetPair();
    disconnect();
  };
  const togglePush = async (next: boolean) => {
    setPushBusy(true);
    await (next ? enablePush() : disablePush());
    setPushBusy(false);
  };

  return (
    <div class="screen settings-screen">
      <header class="screen-header">
        <h1 class="screen-title">Settings</h1>
      </header>

      <section class="list-section">
        <div class="section-head">Paired PC</div>
        <div class="group-card">
          <div class="group-row static">
            <Icon name="terminal" size={16} />
            <span class="row-text">
              <span class="row-title">{pairedHostName() || 'Your PC'}</span>
              <span class="row-subtitle">Paired with this phone only</span>
            </span>
            <ConnectionLabel />
          </div>
          <Show when={!isOnline() && status() !== 'connecting'}>
            <button type="button" class="group-row" onClick={reconnectNow}>
              <Icon name="refresh" size={16} />
              <span class="row-title">Reconnect now</span>
            </button>
          </Show>
          <div class="group-row static">
            <span class="row-title">Connection</span>
            <span class="row-value">Cloudflare tunnel</span>
          </div>
          <button type="button" class="group-row danger" onClick={() => setConfirmForget(true)}>
            <Icon name="trash" size={16} />
            <span class="row-title">Forget this PC</span>
          </button>
        </div>
      </section>

      <section class="list-section">
        <div class="section-head">Notifications</div>
        <div class="group-card">
          <Show
            when={pushAvailable()}
            fallback={
              <Show
                when={isIOS() && !isStandalone()}
                fallback={
                  <div class="group-row static">
                    <span class="row-text">
                      <span class="row-title">Push notifications</span>
                      <span class="row-subtitle">{pushSupported() ? 'Unavailable here' : 'This browser cannot receive push notifications'}</span>
                    </span>
                  </div>
                }
              >
                <button type="button" class="group-row" onClick={() => setHintOpen(true)}>
                  <Icon name="download" size={16} />
                  <span class="row-text">
                    <span class="row-title">Add Unify to your Home Screen</span>
                    <span class="row-subtitle">iPhone sends push notifications only to Home Screen apps</span>
                  </span>
                  <Icon name="chevronRight" size={12} />
                </button>
              </Show>
            }
          >
            <div class="group-row static">
              <Glyph name="bell" />
              <span class="row-text">
                <span class="row-title">Push notifications</span>
                <span class="row-subtitle">Approvals, questions and finished turns while the app is closed</span>
              </span>
              <Toggle
                checked={pushEnabled()}
                disabled={pushBusy() || (!pushEnabled() && !isOnline())}
                label="Push notifications"
                onChange={next => void togglePush(next)}
              />
            </div>
          </Show>
        </div>
        <Show when={pushError()}>
          <div class="section-note warn">{pushError()}</div>
        </Show>
      </section>

      <section class="list-section">
        <div class="section-head">About</div>
        <div class="group-card">
          <div class="group-row static">
            <span class="row-title">Unify Companion</span>
            <span class="row-value type-mono">{__COMPANION_VERSION__}</span>
          </div>
          <Show when={hostInfo()}>
            <div class="group-row static">
              <span class="row-title">Unify on {hostInfo()!.name}</span>
              <span class="row-value type-mono">{hostInfo()!.version}</span>
            </div>
          </Show>
          <Show when={isIOS()}>
            <button type="button" class="group-row" onClick={() => setHintOpen(true)}>
              <span class="row-title row-grow">Add to Home Screen help</span>
              <Icon name="chevronRight" size={12} />
            </button>
          </Show>
        </div>
      </section>

      <Sheet open={confirmForget()} onClose={() => setConfirmForget(false)} bare>
        <div class="confirm-body">
          <div class="confirm-title">Forget {pairedHostName() || 'this PC'}?</div>
          <div class="confirm-text">This phone stops connecting to it. Scan a new QR code in Unify on your PC to pair again.</div>
        </div>
        <button type="button" class="group-card cancel-card danger" onClick={forget}>
          Forget this PC
        </button>
        <button type="button" class="group-card cancel-card" onClick={() => setConfirmForget(false)}>
          Cancel
        </button>
      </Sheet>
    </div>
  );
}
