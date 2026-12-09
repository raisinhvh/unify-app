/**
 * Settings, Passwords: the built-in browser's login vault (src/engine/browser/contract.ts, `window.unify.vault`).
 *
 *   explainer    encrypted by the OS, filled only by the user (the browser card's key button), never seen by agents
 *   notice       when the OS offers no secure storage: saving is turned off
 *   list         one row per login: host initial, label or host, username, edit and delete (delete asks first)
 *   form         add or edit: site, username, password (show/hide; existing ones are revealed on demand), label.
 *                On edit an empty password keeps the stored one. Errors from save() show under the form.
 */
import { createSignal, For, onMount, Show, type JSX } from 'solid-js';
import type { VaultEntry, VaultSave } from '@engine/browser/contract';
import { Button, IconButton } from '../../components';
import { Collapse } from '../../motion';
import { hostOf, vaultApi, vaultErrorText } from '../chats/browser/browserStore';
import { InfoRow, SectionHead } from './parts';

/** "https://github.com" from what the user typed ("github.com", a full URL, an origin). Undefined when unusable. */
function normalizeOrigin(typed: string): string | undefined {
  const text = typed.trim();
  if (!text) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    return url.host ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function entryTitle(entry: VaultEntry): string {
  return entry.label || hostOf(entry.origin) || entry.origin;
}

/** The first letter of the site, as a quiet favicon stand-in. */
function HostInitial(props: { origin: string }): JSX.Element {
  const letter = () => (hostOf(props.origin) || props.origin).replace(/^[^a-z0-9]+/i, '').charAt(0).toUpperCase() || '?';
  return (
    <span class="vault-initial" aria-hidden="true">
      {letter()}
    </span>
  );
}

/** A small lock in the icon set's stroke style (no lock icon in the Figma set yet). */
function LockGlyph(): JSX.Element {
  return (
    <svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect
        x="3"
        y="7.33333"
        width="10"
        height="7"
        rx="1.33333"
        stroke="currentColor"
        stroke-width="1.33333"
      />
      <path
        d="M5.33333 7.33333V5.33333C5.33333 3.86057 6.52724 2.66667 8 2.66667C9.47276 2.66667 10.6667 3.86057 10.6667 5.33333V7.33333"
        stroke="currentColor"
        stroke-width="1.33333"
        stroke-linecap="round"
      />
    </svg>
  );
}

export function PasswordsPage(): JSX.Element {
  const [available, setAvailable] = createSignal<boolean | undefined>(undefined);
  const [entries, setEntries] = createSignal<VaultEntry[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const [loadError, setLoadError] = createSignal('');
  /** 'new' while the add form is open, an entry id while that entry is being edited. */
  const [editing, setEditing] = createSignal<string | undefined>(undefined);
  const [confirmingDelete, setConfirmingDelete] = createSignal<string | undefined>(undefined);

  const vault = vaultApi();

  const reload = async () => {
    if (!vault) return;
    try {
      const list = await vault.list();
      setEntries([...list].sort((first, second) => entryTitle(first).localeCompare(entryTitle(second))));
      setLoadError('');
    } catch (error) {
      setLoadError(vaultErrorText(error));
    }
    setLoaded(true);
  };

  onMount(() => {
    if (!vault) return;
    void vault.available().then(setAvailable, () => setAvailable(false));
    void reload();
  });

  const canSave = () => available() === true;

  const startAdd = () => {
    setConfirmingDelete(undefined);
    setEditing('new');
  };

  const startEdit = (id: string) => {
    setConfirmingDelete(undefined);
    setEditing(current => (current === id ? undefined : id));
  };

  const remove = async (id: string) => {
    if (!vault) return;
    try {
      await vault.remove(id);
      setLoadError('');
    } catch (error) {
      setLoadError(vaultErrorText(error));
    }
    setConfirmingDelete(undefined);
    if (editing() === id) setEditing(undefined);
    await reload();
  };

  const saved = async () => {
    setEditing(undefined);
    await reload();
  };

  return (
    <Show
      when={vault}
      fallback={<p class="settings-empty type-caption">Saved logins need the Unify desktop app.</p>}
    >
      <div class="vault-explainer">
        <span class="vault-explainer-icon">
          <LockGlyph />
        </span>
        <p class="type-caption">
          Logins are encrypted by your operating system and stay on this device. Only you can fill them into a page,
          with the key button in the browser. Agents never see them.
        </p>
      </div>
      <Collapse open={available() === false}>
        <InfoRow
          label={<span class="warn">Secure storage is not available</span>}
          caption="This system offers no encryption for saved passwords, so saving is turned off."
        />
      </Collapse>
      <div class="settings-gap" />
      <SectionHead title="Saved logins">
        <Button variant="text" icon="plus" disabled={!canSave() || editing() === 'new'} onClick={startAdd}>
          Add login
        </Button>
      </SectionHead>
      <Collapse open={editing() === 'new'}>
        <LoginForm
          canSave={canSave()}
          onCancel={() => setEditing(undefined)}
          onSaved={() => void saved()}
        />
      </Collapse>
      <For
        each={entries()}
        fallback={
          <Show when={loaded() && editing() !== 'new'}>
            <p class="settings-empty type-caption">No saved logins yet.</p>
          </Show>
        }
      >
        {entry => (
          <>
            <InfoRow
              leading={<HostInitial origin={entry.origin} />}
              label={<span class="vault-entry-title">{entryTitle(entry)}</span>}
              caption={
                <span class="setting-caption-parts">
                  <span>{entry.username}</span>
                  <Show when={entry.label}>
                    <span class="setting-caption-muted">{hostOf(entry.origin)}</span>
                  </Show>
                </span>
              }
            >
              <Show
                when={confirmingDelete() === entry.id}
                fallback={
                  <>
                    <IconButton
                      icon="edit"
                      label="Edit login"
                      size="small"
                      active={editing() === entry.id}
                      onClick={() => startEdit(entry.id)}
                    />
                    <IconButton
                      icon="trash"
                      label="Delete login"
                      size="small"
                      tooltipPlacement="bottom-end"
                      onClick={() => setConfirmingDelete(entry.id)}
                    />
                  </>
                }
              >
                <span class="vault-confirm-text type-caption">Delete this login?</span>
                <Button variant="text" onClick={() => setConfirmingDelete(undefined)}>
                  Cancel
                </Button>
                <Button variant="text" class="vault-delete" onClick={() => void remove(entry.id)}>
                  Delete
                </Button>
              </Show>
            </InfoRow>
            <Collapse open={editing() === entry.id}>
              <LoginForm
                entry={entry}
                canSave={canSave()}
                onCancel={() => setEditing(undefined)}
                onSaved={() => void saved()}
              />
            </Collapse>
          </>
        )}
      </For>
      <Collapse open={!!loadError()}>
        <p class="settings-error type-caption">{loadError()}</p>
      </Collapse>
    </Show>
  );
}

/** Add (no entry) or edit one login. Only the parent's list changes after a save; this form closes. */
function LoginForm(props: {
  entry?: VaultEntry;
  canSave: boolean;
  onCancel: () => void;
  onSaved: () => void;
}): JSX.Element {
  const [site, setSite] = createSignal(props.entry?.origin ?? '');
  const [username, setUsername] = createSignal(props.entry?.username ?? '');
  const [password, setPassword] = createSignal('');
  const [label, setLabel] = createSignal(props.entry?.label ?? '');
  const [showPassword, setShowPassword] = createSignal(false);
  const [revealing, setRevealing] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal('');

  const editingExisting = () => !!props.entry;

  const toggleShow = async () => {
    if (showPassword()) {
      setShowPassword(false);
      return;
    }
    const vault = vaultApi();
    // An existing login with nothing typed yet: show the stored password.
    if (props.entry && !password() && vault) {
      setRevealing(true);
      try {
        setPassword(await vault.reveal(props.entry.id));
        setError('');
      } catch (revealError) {
        setError(vaultErrorText(revealError));
        setRevealing(false);
        return;
      }
      setRevealing(false);
    }
    setShowPassword(true);
  };

  const submit = async () => {
    const vault = vaultApi();
    if (!vault || saving() || !props.canSave) return;
    const origin = normalizeOrigin(site());
    if (!origin) {
      setError('Enter the site’s address, like github.com.');
      return;
    }
    const request: VaultSave = {
      origin,
      username: username().trim(),
    };
    if (props.entry) request.id = props.entry.id;
    if (password()) request.password = password();
    if (label().trim()) request.label = label().trim();
    setSaving(true);
    try {
      await vault.save(request);
      setError('');
      setSaving(false);
      props.onSaved();
    } catch (saveError) {
      setError(vaultErrorText(saveError));
      setSaving(false);
    }
  };

  const onFieldKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      props.onCancel();
    }
  };

  return (
    <form
      class="vault-form"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <div class="vault-form-grid">
        <label class="vault-form-field">
          <span class="vault-form-label type-caption">Site</span>
          <span class="settings-field">
            <input
              type="text"
              placeholder="github.com"
              autocomplete="off"
              spellcheck={false}
              value={site()}
              onInput={event => setSite(event.currentTarget.value)}
              onKeyDown={onFieldKeyDown}
            />
          </span>
        </label>
        <label class="vault-form-field">
          <span class="vault-form-label type-caption">Label (optional)</span>
          <span class="settings-field">
            <input
              type="text"
              placeholder="Work account"
              autocomplete="off"
              value={label()}
              onInput={event => setLabel(event.currentTarget.value)}
              onKeyDown={onFieldKeyDown}
            />
          </span>
        </label>
        <label class="vault-form-field">
          <span class="vault-form-label type-caption">Username</span>
          <span class="settings-field">
            <input
              type="text"
              placeholder="name@example.com"
              autocomplete="off"
              spellcheck={false}
              value={username()}
              onInput={event => setUsername(event.currentTarget.value)}
              onKeyDown={onFieldKeyDown}
            />
          </span>
        </label>
        <label class="vault-form-field">
          <span class="vault-form-label type-caption">Password</span>
          <span class="settings-field vault-password-field">
            <input
              type={showPassword() ? 'text' : 'password'}
              placeholder={editingExisting() ? 'Leave empty to keep the current one' : 'Password'}
              autocomplete="new-password"
              spellcheck={false}
              value={password()}
              onInput={event => setPassword(event.currentTarget.value)}
              onKeyDown={onFieldKeyDown}
            />
            <Button
              variant="ghost"
              class="vault-show"
              disabled={revealing()}
              aria-pressed={showPassword()}
              onClick={() => void toggleShow()}
            >
              {showPassword() ? 'Hide' : 'Show'}
            </Button>
          </span>
        </label>
      </div>
      <Collapse open={!!error()}>
        <p class="vault-form-error type-caption" role="alert">{error()}</p>
      </Collapse>
      <div class="vault-form-actions">
        <Button variant="text" onClick={() => props.onCancel()}>
          Cancel
        </Button>
        <Button variant="secondary" type="submit" disabled={!props.canSave || saving()}>
          {saving() ? 'Saving…' : editingExisting() ? 'Save changes' : 'Save login'}
        </Button>
      </div>
    </form>
  );
}
