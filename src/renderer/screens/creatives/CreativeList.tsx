/** Every creative as a picture card, newest first. The chosen card's fill glides from card to card. */
import { createSignal, For, Show, type JSX } from 'solid-js';
import { videoFrames } from '@engine/creatives/timeline';
import type { Creative } from '@engine/creatives/types';
import { Button, IconButton, Popover } from '../../components';
import { Arrive, flipList } from '../../motion';
import '../../components/menu.css';
import { createGlide } from './glide';
import { createImage, finalSource, liveSource } from './images';
import { Picture } from './Picture';
import {
  creativesStore,
  deleteCreative,
  isRunning,
  openCreativeChat,
  renameCreative,
  selectCreative,
  selectedCreative,
  statusLine,
} from './state';

export function CreativeList(): JSX.Element {
  const cards = new Map<string, HTMLElement>();
  const [menuFor, setMenuFor] = createSignal<string>();
  const ids = () => creativesStore.creatives.map(creative => creative.id);
  const running = () => creativesStore.creatives.filter(isRunning).length;
  const glide = createGlide(() => {
    ids();
    return cards.get(selectedCreative()?.id ?? '');
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.target as HTMLElement).classList.contains('creative-card-open')) return;
    const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
    if (!forward && event.key !== 'ArrowUp' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const order = ids();
    const index = order.indexOf(selectedCreative()?.id ?? '') + (forward ? 1 : -1);
    const next = order[Math.max(0, Math.min(order.length - 1, index))];
    selectCreative(next);
    cards.get(next)?.querySelector<HTMLElement>('.creative-card-open')?.focus();
  };

  return (
    <nav class="creative-list" aria-label="Your creatives">
      <div class="creative-list-heading">
        <h2 class="type-heading">Your creatives</h2>
        <Show when={running()}>
          <span class="creative-quiet type-label">{running()} running</span>
        </Show>
      </div>
      <div
        ref={element => flipList(element)}
        class="creative-cards"
        onKeyDown={onKeyDown}
      >
        <div ref={glide.ref} class="creative-card-selected" aria-hidden="true" />
        <For each={ids()}>
          {id => (
            <Arrive
              ref={element => cards.set(id, element)}
              class="creative-card"
              data-flip={id}
            >
              <Card
                id={id}
                menuOpen={menuFor() === id}
                onMenu={open => setMenuFor(open ? id : undefined)}
              />
            </Arrive>
          )}
        </For>
      </div>
    </nav>
  );
}

function Card(props: { id: string; menuOpen: boolean; onMenu: (open: boolean) => void }): JSX.Element {
  // The last known record, so a card that is being removed still has something to draw.
  let known: Creative | undefined;
  const creative = (): Creative => {
    known = creativesStore.creatives.find(item => item.id === props.id) ?? known;
    return known!;
  };
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement>();
  const [confirming, setConfirming] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const url = createImage(() => finalSource(creative()) ?? liveSource(creative()));
  /** How long a video is, once it has something in it. */
  const lasts = () => {
    const { kind, picture, format } = creative();
    if (kind !== 'video' || !picture) return undefined;
    const rate = format.fps ?? 30;
    const seconds = Math.round(videoFrames(picture, rate) / rate);
    return seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : undefined;
  };
  const selected = () => selectedCreative()?.id === props.id;

  const openMenu = () => {
    setConfirming(false);
    props.onMenu(true);
  };

  const rename = (input: HTMLInputElement) => {
    if (!renaming()) return;
    setRenaming(false);
    const name = input.value.trim();
    if (name && name !== creative().name) void renameCreative(props.id, name);
  };

  const remove = async () => {
    setDeleting(true);
    if (await deleteCreative(props.id)) props.onMenu(false);
    setDeleting(false);
  };

  return (
    <div
      on:contextmenu={event => {
        // A listener on the element itself, so the app's own menu for pictures (on the document) does not open too.
        event.preventDefault();
        event.stopPropagation();
        openMenu();
      }}
    >
      <button
        type="button"
        class="creative-card-open"
        aria-current={selected() ? 'true' : undefined}
        aria-label={`${creative().name}. ${statusLine(creative())}`}
        tabindex={selected() ? 0 : -1}
        onClick={() => selectCreative(props.id)}
      >
        <Picture url={url()} alt="" class="creative-card-picture" />
        <Show when={lasts()}>
          {length => <span class="creative-card-length type-label">{length()}</span>}
        </Show>
      </button>
      <div class="creative-card-text" onClick={() => selectCreative(props.id)}>
        <Show
          when={renaming()}
          fallback={<span class="creative-card-name creative-strong type-body" title={creative().name}>{creative().name}</span>}
        >
          <input
            ref={element => queueMicrotask(() => {
              element.focus();
              element.select();
            })}
            class="creative-rename type-body"
            value={creative().name}
            maxLength={80}
            aria-label="Name"
            onClick={event => event.stopPropagation()}
            onBlur={event => rename(event.currentTarget)}
            onKeyDown={event => {
              event.stopPropagation();
              if (event.key === 'Enter') rename(event.currentTarget);
              if (event.key === 'Escape') setRenaming(false);
            }}
          />
        </Show>
        <span
          class="creative-card-status type-label"
          classList={{ needs: creative().status === 'waiting' || creative().status === 'error' }}
          title={statusLine(creative())}
        >
          {statusLine(creative())}
        </span>
        <span
          ref={setMenuAnchor}
          class="creative-card-more"
          classList={{ open: props.menuOpen }}
          onClick={event => event.stopPropagation()}
        >
          <IconButton
            icon="more"
            label="More"
            size="small"
            aria-haspopup="menu"
            aria-expanded={props.menuOpen}
            onClick={() => (props.menuOpen ? props.onMenu(false) : openMenu())}
          />
        </span>
      </div>
      <Popover
        anchor={menuAnchor()}
        open={props.menuOpen}
        onClose={() => props.onMenu(false)}
        placement="bottom-start"
        motion="fade"
        ref={element => queueMicrotask(() => element.querySelector('button')?.focus({ preventScroll: true }))}
      >
        <Show
          when={!confirming()}
          fallback={(
            <div class="creative-confirm">
              <p class="type-body">Delete this creative? Its pictures are deleted too.</p>
              <div class="creative-confirm-actions">
                <Button onClick={() => props.onMenu(false)}>Keep it</Button>
                <Button
                  variant="secondary"
                  class="creative-danger"
                  disabled={deleting()}
                  onClick={() => void remove()}
                >
                  Delete
                </Button>
              </div>
            </div>
          )}
        >
          <div class="menu" role="menu" onKeyDown={moveInMenu}>
            <button
              type="button"
              class="menu-item creative-menu-item"
              role="menuitem"
              onClick={() => {
                props.onMenu(false);
                openCreativeChat(creative());
              }}
            >
              Open chat
            </button>
            <button
              type="button"
              class="menu-item creative-menu-item"
              role="menuitem"
              onClick={() => {
                props.onMenu(false);
                setRenaming(true);
              }}
            >
              Rename
            </button>
            <button
              type="button"
              class="menu-item creative-menu-item danger"
              role="menuitem"
              onClick={() => setConfirming(true)}
            >
              Delete
            </button>
          </div>
        </Show>
      </Popover>
    </div>
  );
}

function moveInMenu(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button')];
  const index = items.indexOf(document.activeElement as HTMLElement);
  items[(index + step + items.length) % items.length].focus();
}
