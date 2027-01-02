/**
 * What an "@" can name: first the things in the scene, then files of the project (creativeAssets, asked a moment after
 * the last key). Looks and behaves like the "@" menu of a chat (chats/MentionMenu.tsx), but it only fades in.
 */
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show, type JSX } from 'solid-js';
import type {
  CreativeAsset,
  CreativeAssetKind,
  CreativeFormat,
  SceneSubject,
} from '@engine/creatives/types';
import { Popover } from '../../components';
import { creativeRequest } from './adapter';
import { Crop } from './Crop';
import { createGlide } from './glide';
import { KindGlyph } from './KindGlyph';
import '../chats/mention-menu.css';

const searchDelay = 120;
const subjectLimit = 6;
const assetLimit = 12;

const kindNames: Record<CreativeAssetKind, string> = {
  model: 'Model',
  image: 'Image',
  audio: 'Sound',
  video: 'Video',
  animation: 'Animation',
};

type Item =
  | { key: string; target: string; subject: SceneSubject }
  | { key: string; target: string; asset: CreativeAsset };

export interface MentionListApi {
  /** Handles a key from the text box; true when the menu used it. */
  handleKey: (event: KeyboardEvent) => boolean;
  activeId: () => string | undefined;
}

export interface MentionListProps {
  anchor: HTMLElement | undefined;
  open: boolean;
  query: string;
  subjects: readonly SceneSubject[];
  frameUrl?: string;
  format?: CreativeFormat;
  project?: string;
  placement: 'top-start' | 'bottom-start';
  onPick: (target: string) => void;
  onDismiss: () => void;
  ref?: (api: MentionListApi) => void;
}

/** Names that start with the query come before names that only contain it. */
function matchingSubjects(subjects: readonly SceneSubject[], query: string): SceneSubject[] {
  const wanted = query.toLowerCase();
  const rank = (subject: SceneSubject) => subject.name.toLowerCase().indexOf(wanted);
  return subjects
    .filter(subject => rank(subject) >= 0)
    .sort((first, second) => Math.min(1, rank(first)) - Math.min(1, rank(second)))
    .slice(0, subjectLimit);
}

const folderOf = (path: string): string => path.split('/').slice(0, -1).join('/');

export function MentionList(props: MentionListProps): JSX.Element {
  const id = createUniqueId();
  const rows = new Map<string, HTMLElement>();
  const [assets, setAssets] = createSignal<CreativeAsset[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [highlight, setHighlight] = createSignal(0);
  let timer: number | undefined;
  let turn = 0;

  const query = createMemo(() => (props.open ? props.query : undefined));
  createEffect(on([query, () => props.project], ([current]) => {
    window.clearTimeout(timer);
    turn += 1;
    if (current === undefined) return;
    setHighlight(0);
    setSearching(true);
    const asked = turn;
    timer = window.setTimeout(() => {
      creativeRequest('creativeAssets', {
        query: current,
        ...(props.project ? { project: props.project } : {}),
      }).then(found => {
        if (asked !== turn) return;
        setAssets(found.slice(0, assetLimit));
        setSearching(false);
      }, () => {
        // No files to offer; the scene's own names still work.
        if (asked !== turn) return;
        setAssets([]);
        setSearching(false);
      });
    }, searchDelay);
  }));
  onCleanup(() => {
    turn += 1;
    window.clearTimeout(timer);
  });

  const subjectItems = createMemo<Item[]>(() => matchingSubjects(props.subjects, props.query).map(subject => ({
    key: `subject:${subject.name}`,
    target: subject.name,
    subject,
  })));
  const assetItems = createMemo<Item[]>(() => assets().map(asset => ({
    key: `asset:${asset.path}`,
    target: asset.path,
    asset,
  })));
  const items = () => [...subjectItems(), ...assetItems()];
  const highlighted = () => items()[Math.min(highlight(), items().length - 1)];
  const optionId = (key: string) => `${id}-${key}`;
  const glide = createGlide(() => {
    const item = props.open ? highlighted() : undefined;
    return item && rows.get(item.key);
  });

  const move = (step: number) => {
    const count = items().length;
    setHighlight(index => (Math.min(index, count - 1) + step + count) % count);
    rows.get(highlighted().key)?.scrollIntoView({ block: 'nearest' });
  };

  props.ref?.({
    handleKey: event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        props.onDismiss();
        return true;
      }
      const item = highlighted();
      if (!item) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        move(event.key === 'ArrowDown' ? 1 : -1);
        return true;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        event.preventDefault();
        props.onPick(item.target);
        return true;
      }
      return false;
    },
    activeId: () => {
      const item = highlighted();
      return item && optionId(item.key);
    },
  });

  const row = (item: Item): JSX.Element => (
    <div
      ref={element => rows.set(item.key, element)}
      id={optionId(item.key)}
      role="option"
      aria-selected={highlighted()?.key === item.key}
      class="mention-item creative-mention-item"
      title={item.target}
      onPointerMove={() => {
        const index = items().findIndex(other => other.key === item.key);
        if (index >= 0 && index !== highlight()) setHighlight(index);
      }}
      onClick={() => props.onPick(item.target)}
    >
      {'subject' in item
        ? (
          <>
            <Show when={props.format}>
              {format => (
                <Crop
                  url={props.frameUrl}
                  area={item.subject.box}
                  format={format()}
                  size={28}
                />
              )}
            </Show>
            <span class="creative-mention-name">{item.subject.name}</span>
          </>
        )
        : (
          <>
            <KindGlyph kind={item.asset.kind} />
            <span class="creative-mention-name">{item.asset.name}</span>
            <span class="mention-directory">{folderOf(item.asset.path)}</span>
            <span class="creative-mention-kind">{kindNames[item.asset.kind]}</span>
          </>
        )}
    </div>
  );

  return (
    <Popover
      anchor={props.anchor}
      open={props.open}
      onClose={props.onDismiss}
      placement={props.placement}
      offset={10}
      motion="fade"
      class="mention-menu creative-mention-menu"
      // Rows never take the keyboard: the caret stays in the text box.
      ref={element => element.addEventListener('mousedown', event => event.preventDefault())}
    >
      <div class="mention-list" role="listbox" aria-label="Things to mention">
        <div ref={glide.ref} class="mention-highlight creative-glide" aria-hidden="true" />
        <Show when={subjectItems().length}>
          <div class="mention-heading type-caption">In this scene</div>
          <For each={subjectItems()}>{row}</For>
        </Show>
        <Show when={assetItems().length}>
          <div class="mention-heading type-caption">Project files</div>
          <For each={assetItems()}>{row}</For>
        </Show>
        <Show when={!items().length}>
          <div class="mention-empty type-caption">{searching() ? 'Searching' : 'Nothing with that name'}</div>
        </Show>
      </div>
    </Popover>
  );
}
