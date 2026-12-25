/**
 * The bar under the balance sheet while edits wait: how many there are, taking them back, and writing them into the
 * file. It is part of the layout, so the sheet gets shorter instead of being covered. After writing it says so for a
 * moment and goes away.
 */
import { createEffect, createMemo, createSignal, Match, on, onCleanup, Show, Switch, type JSX } from 'solid-js';
import { Button, Icon } from '../../../../components';
import { Collapse } from '../../../../motion';
import type { Grid } from './createGrid';
import { count, type GridEdits } from './edits';

/** More edits than this ask before they are discarded. */
const askAbove = 5;
const savedTime = 3500;

export function ApplyBar(props: { grid: Grid; edits: GridEdits }): JSX.Element {
  const { grid, edits } = props;
  const { model, sourceId } = grid;
  const [asking, setAsking] = createSignal(false);
  let discardButton: HTMLButtonElement | undefined;

  const status = createMemo(() => model().applyStatus(sourceId()));
  const total = createMemo(() => model().pendingCount(sourceId()));
  const outdated = () => grid.pending().outdated;
  /** Cells the last apply could not write because they are gone or are calculated now. */
  const lost = createMemo(() => (status().conflicts ?? []).filter(conflict => conflict.reason !== 'changed').length);
  const written = () => (status().finishedAt !== undefined && !status().busy ? status().applied ?? 0 : 0);
  const open = createMemo(() => total() > 0 || status().busy || written() > 0 || lost() > 0 || status().error !== undefined);

  // The success message leaves by itself; a problem stays until the user has seen it.
  createEffect(on(() => [total(), status().finishedAt, status().busy] as const, ([left, finishedAt, busy]) => {
    if (left > 0 || busy || finishedAt === undefined || lost() || status().error) {
      return;
    }
    const timer = window.setTimeout(() => model().clearApplyResult(sourceId()), savedTime);
    onCleanup(() => window.clearTimeout(timer));
  }));
  createEffect(on(total, left => {
    if (left <= askAbove) {
      setAsking(false);
    }
  }));
  // The bar makes the sheet shorter: keep the cell the user is on in view.
  let heightBefore = 0;
  createEffect(on(grid.layout.viewHeight, height => {
    const at = grid.position();
    if (at && height < heightBefore && grid.root()?.contains(document.activeElement)) {
      grid.layout.keepRow(at.row, heightBefore);
    }
    heightBefore = height;
  }));

  /** Kept while the bar closes, so its text does not turn into "0 changes" on the way out. */
  const summary = createMemo<string>(before => {
    const { cells, rows } = grid.pending();
    if (status().busy) {
      return `Writing ${count(total(), 'change')}`;
    }
    if (total() > 0) {
      return cells ? `${count(total(), 'change')} in ${count(rows, 'row')}` : count(total(), 'change');
    }
    return written() ? `${count(written(), 'change')} written` : before;
  }, '');

  const discardAll = () => {
    const amount = total();
    setAsking(false);
    model().discard(sourceId());
    const at = edits.activeRef();
    const text = `Discarded ${count(amount, 'change')}. Ctrl+Z brings ${amount === 1 ? 'it' : 'them'} back.`;
    if (at) {
      grid.say(at, text);
      grid.focusCell();
    } else {
      grid.setAnnouncement(text);
    }
  };
  const discard = () => {
    if (total() > askAbove) {
      setAsking(true);
    } else {
      discardAll();
    }
  };
  const applyAll = () => {
    edits.apply();
    // The button is disabled while writing and then gone, which would leave the keys without a place.
    if (!grid.editor()) {
      grid.focusCell();
    }
  };
  const applyLabel = () => {
    if (status().busy) {
      return 'Applying';
    }
    return status().error ? 'Try again' : 'Apply';
  };
  const showOutdated = () => {
    const cells = outdated();
    const active = edits.activeRef();
    const current = cells.findIndex(ref => ref.row === active?.row && ref.column === active.column);
    const next = cells[(current + 1) % cells.length];
    if (!grid.locate(next)) {
      grid.setFilter('');
    }
    const at = grid.locate(next);
    if (at) {
      grid.select(at);
    }
  };

  return (
    <Collapse open={open()}>
      <div class="sheet-apply">
        <Show
          when={!asking()}
          fallback={(
            <>
              <p class="sheet-apply-text">Discard {count(total(), 'change')}? Ctrl+Z brings them back.</p>
              <div class="sheet-apply-actions">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setAsking(false);
                    discardButton?.focus();
                  }}
                >
                  Keep them
                </Button>
                <Button variant="secondary" ref={(element: HTMLButtonElement) => queueMicrotask(() => element.focus())} onClick={discardAll}>
                  Discard
                </Button>
              </div>
            </>
          )}
        >
          <div class="sheet-apply-text">
            <span class="sheet-apply-summary">
              <Show when={!total() && written() > 0}>
                <Icon name="check" size={14} class="sheet-apply-done" />
              </Show>
              {summary()}
            </span>
            <Switch>
              <Match when={status().busy}>{null}</Match>
              <Match when={status().error}>
                <span class="sheet-apply-problem" role="alert">{status().error}</span>
              </Match>
              <Match when={outdated().length > 0}>
                <span class="sheet-apply-outdated">
                  {count(outdated().length, 'cell')} changed in the file meanwhile
                  <Button variant="text" class="sheet-apply-show" onClick={showOutdated}>
                    Show
                  </Button>
                </span>
              </Match>
              <Match when={lost() > 0}>
                <span class="sheet-apply-problem" role="alert">
                  {count(lost(), 'change')} could not be written: the value is gone from the file or is calculated now
                </span>
              </Match>
            </Switch>
          </div>
          <div class="sheet-apply-actions">
            <Show
              when={total() > 0 || status().busy}
              fallback={(
                <Show when={lost() > 0 || status().error}>
                  <Button variant="ghost" onClick={() => model().clearApplyResult(sourceId())}>
                    Close
                  </Button>
                </Show>
              )}
            >
              <Button variant="ghost" ref={(element: HTMLButtonElement) => { discardButton = element; }} disabled={status().busy} onClick={discard}>
                Discard
              </Button>
              <Button variant="ghost" disabled={status().busy || !model().canUndo(sourceId())} onClick={edits.undo}>
                Undo
              </Button>
              <Button variant="primary" disabled={status().busy || !edits.canApply()} aria-busy={status().busy} onClick={applyAll}>
                {applyLabel()}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </Collapse>
  );
}
