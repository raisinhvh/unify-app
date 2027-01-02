/** The sheets behind the "more" button and a long press in the list: save or share, rename, delete. */
import { createEffect, createMemo, createSignal, on, onCleanup, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Button, Icon, Loader } from '../../../../renderer/components';
import { finalSource, loadImage } from '../../../../renderer/screens/creatives/images';
import {
  creativesStore,
  deleteCreative,
  renameCreative,
  report,
} from '../../../../renderer/screens/creatives/state';
import { isOnline } from '../../../bridge/connection';
import { Sheet } from '../../../ui/Sheet';
import { canShareFiles, savePicture } from './save';

type Step = 'menu' | 'rename' | 'delete';

export function CreativeActions(props: {
  /** The sheet is open while there is one. */
  creativeId: string | undefined;
  onClose: () => void;
}): JSX.Element {
  const [step, setStep] = createSignal<Step>('menu');
  const [name, setName] = createSignal('');
  const [picture, setPicture] = createSignal<string>();
  const [pictureFailed, setPictureFailed] = createSignal(false);
  /** Kept after closing, so the name stays while the sheet slides down. */
  const creative = createMemo<Creative | undefined>(previous => (
    creativesStore.creatives.find(item => item.id === props.creativeId) ?? previous
  ));
  const open = (target: Step) => !!props.creativeId && step() === target;

  createEffect(on(() => props.creativeId, id => {
    if (id) setStep('menu');
  }));
  // Loaded ahead: the phone's share menu only opens right after a tap.
  createEffect(on(() => {
    const current = creative();
    return props.creativeId && current ? `${current.id}/${current.final?.at ?? ''}` : undefined;
  }, key => {
    setPicture(undefined);
    setPictureFailed(false);
    const current = creative();
    const source = key && current && finalSource(current);
    if (!source) return;
    let active = true;
    loadImage(source).then(
      url => active && setPicture(url),
      () => active && setPictureFailed(true),
    );
    onCleanup(() => {
      active = false;
    });
  }));

  const saveHint = () => {
    const current = creative();
    if (current?.kind === 'video') return 'Save the finished video on your PC';
    if (!current?.final) return 'Ready when the picture is finished';
    if (pictureFailed()) return 'The picture could not be loaded. Try again later.';
    return undefined;
  };

  const save = () => {
    const url = picture();
    const current = creative();
    if (!url || !current) return;
    savePicture(url, current.name).catch(report);
    props.onClose();
  };
  const startRename = () => {
    setName(creative()?.name ?? '');
    setStep('rename');
  };
  const commitRename = () => {
    const value = name().trim();
    const current = creative();
    if (current && value && value !== current.name) void renameCreative(current.id, value);
    props.onClose();
  };
  const confirmDelete = () => {
    const current = creative();
    if (current) void deleteCreative(current.id);
    props.onClose();
  };

  return (
    <>
      <Sheet open={open('menu')} onClose={props.onClose} bare>
        <div class="action-sheet-head">
          <div class="action-sheet-title">{creative()?.name}</div>
          <div class="action-sheet-meta phone-creative-facts">
            <span>{creative()?.format.label}</span>
            <span class="creative-ellipsis">{creative()?.processName || 'No style'}</span>
          </div>
        </div>
        <div class="group-card">
          <button type="button" class="group-row" disabled={!!saveHint() || !picture()} onClick={save}>
            <Icon name="download" size={16} />
            <span class="row-text">
              <span>{canShareFiles() ? 'Save or share' : 'Save picture'}</span>
              <Show when={saveHint()}>
                {hint => <span class="phone-creative-row-hint">{hint()}</span>}
              </Show>
            </span>
            <Show when={!saveHint() && !picture()}>
              <Loader id="relay" size={12} />
            </Show>
          </button>
          <button type="button" class="group-row" disabled={!isOnline()} onClick={startRename}>
            <Icon name="edit" size={16} />
            <span>Rename</span>
          </button>
          <button type="button" class="group-row danger" disabled={!isOnline()} onClick={() => setStep('delete')}>
            <Icon name="trash" size={16} />
            <span>Delete</span>
          </button>
        </div>
        <button type="button" class="group-card cancel-card" onClick={() => props.onClose()}>
          Cancel
        </button>
      </Sheet>

      <Sheet open={open('rename')} onClose={props.onClose} title="Rename">
        <form
          class="sheet-form"
          onSubmit={event => {
            event.preventDefault();
            commitRename();
          }}
        >
          <input
            class="text-field"
            value={name()}
            enterkeyhint="done"
            aria-label="Name"
            ref={element => requestAnimationFrame(() => element.select())}
            onInput={event => setName(event.currentTarget.value)}
          />
          <Button variant="primary" class="wide-button" type="submit" disabled={!name().trim() || !isOnline()}>
            Save
          </Button>
        </form>
      </Sheet>

      <Sheet open={open('delete')} onClose={props.onClose} bare>
        <div class="confirm-body">
          <div class="confirm-title">Delete “{creative()?.name}”?</div>
          <div class="confirm-text">
            {`The ${creative()?.kind === 'video' ? 'video' : 'picture'} and its chat are removed from Unify on your PC. This cannot be undone.`}
          </div>
        </div>
        <button
          type="button"
          class="group-card cancel-card danger"
          disabled={!isOnline()}
          onClick={confirmDelete}
        >
          Delete
        </button>
        <button type="button" class="group-card cancel-card" onClick={() => props.onClose()}>
          Cancel
        </button>
      </Sheet>
    </>
  );
}
