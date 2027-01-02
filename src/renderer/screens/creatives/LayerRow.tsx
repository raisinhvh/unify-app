/** One layer in the list: seen or not, what it is, its name, and for a clip when it starts. Its settings open under it. */
import { createEffect, createMemo, createSignal, on, Show, type JSX } from 'solid-js';
import { MAX_LAYER_NAME, type Layer } from '@engine/creatives/picture';
import { Collapse } from '../../motion';
import { findLayer } from './display';
import {
  addImage,
  bringToFront,
  duplicateLayer,
  edit,
  openEntry,
  removeLayer,
  renameLayer,
  renaming,
  select,
  selection,
  sendToBack,
  setRenaming,
  setValues,
} from './editor';
import { GlyphButton } from './glyphs';
import { Inspector } from './Inspector';
import { LayerThumb } from './LayerThumb';
import { QuietMenu, type QuietMenuItem } from './QuietMenu';
import { clock } from './timelineView';

export function LayerRow(props: {
  creative: string;
  id: string;
  /** A row is being dragged: all settings are closed, so the rows are equally high. */
  sorting: boolean;
  dragged: boolean;
  rowRef: (element: HTMLElement) => void;
  onGrab: (event: PointerEvent, row: HTMLElement) => void;
}): JSX.Element {
  let row!: HTMLDivElement;
  // A layer that was deleted is still drawn while its row closes.
  const layer = createMemo<Layer>(previous => findLayer(props.id) ?? previous, findLayer(props.id)!);
  const [menuAt, setMenuAt] = createSignal<HTMLElement>();
  const open = () => openEntry() === props.id && !props.sorting && !!findLayer(props.id);

  const replaceLabel = (): string | undefined => {
    const { type } = layer().content;
    if (type === 'image' && !layer().time) return 'Replace picture';
    return type === 'image' || type === 'video' || type === 'audio' ? 'Replace' : undefined;
  };

  const items = (): QuietMenuItem[] => [
    { label: 'Rename', run: () => setRenaming(props.id) },
    { label: 'Duplicate', run: () => duplicateLayer(props.id) },
    ...(replaceLabel() ? [{ label: replaceLabel()!, run: () => addImage(props.id) }] : []),
    // In a video the tracks of the timeline decide what is in front.
    ...(layer().time ? [] : [
      { label: 'Bring to front', run: () => bringToFront(props.id) },
      { label: 'Send to back', run: () => sendToBack(props.id) },
    ]),
    { label: 'Delete', danger: true, run: () => removeLayer(props.id) },
  ];

  // Chosen on the picture: its row comes into view once the settings have opened.
  createEffect(on(() => openEntry() === props.id, chosen => {
    if (!chosen) return;
    window.setTimeout(() => {
      if (row.isConnected && openEntry() === props.id) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 60);
  }));

  return (
    <div class="creative-layer" classList={{ dragged: props.dragged }}>
      <div
        ref={element => {
          row = element;
          props.rowRef(element);
        }}
        class="creative-layer-row"
        classList={{ hidden: layer().hidden }}
        role="option"
        tabindex={selection() === props.id ? 0 : -1}
        aria-selected={selection() === props.id}
        aria-label={layer().name}
        data-layer={props.id}
        onPointerDown={event => {
          if (event.button === 0 && !(event.target as Element).closest('button, input')) props.onGrab(event, row);
        }}
        onDblClick={event => {
          if (!(event.target as Element).closest('button, input')) setRenaming(props.id);
        }}
        on:contextmenu={event => {
          event.preventDefault();
          event.stopPropagation();
          select(props.id);
          setMenuAt(row);
        }}
      >
        <GlyphButton
          name={layer().hidden ? 'eyeOff' : 'eye'}
          label={layer().hidden ? 'Show' : 'Hide'}
          class="creative-layer-eye"
          onClick={() => edit(
            `${layer().hidden ? 'Showed' : 'Hid'} ${layer().name}`,
            setValues(props.id, { hidden: !layer().hidden }),
          )}
        />
        <LayerThumb creative={props.creative} layer={layer()} />
        <Show
          when={renaming() === props.id}
          fallback={<span class="creative-layer-name creative-ellipsis type-body" title={layer().name}>{layer().name}</span>}
        >
          <input
            ref={element => queueMicrotask(() => {
              element.focus();
              element.select();
            })}
            class="creative-rename type-body"
            value={layer().name}
            maxLength={MAX_LAYER_NAME}
            aria-label="Name"
            onBlur={event => {
              if (renaming() === props.id) renameLayer(props.id, event.currentTarget.value);
            }}
            onKeyDown={event => {
              event.stopPropagation();
              if (event.key === 'Enter') renameLayer(props.id, event.currentTarget.value);
              if (event.key === 'Escape') setRenaming(undefined);
            }}
          />
        </Show>
        <Show when={layer().time}>
          {time => <span class="creative-layer-start type-label" title="Starts at">{clock(time().start)}</span>}
        </Show>
      </div>
      <Collapse open={open()}>
        <Inspector entry={props.id} />
      </Collapse>
      <QuietMenu anchor={menuAt()} open={!!menuAt()} items={items()} onClose={() => setMenuAt(undefined)} />
    </div>
  );
}
