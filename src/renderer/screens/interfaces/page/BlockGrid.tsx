/**
 * The blocks of an interface page, each in its frame. At 12 columns the user moves them by their title bar and
 * resizes them by their edges and the bottom right corner, or does both with arrow keys on the grip. A held block is
 * exactly under the pointer; every other block springs to its place. Styles: blockGrid.css.
 *
 *   <BlockGrid model={model} />   inside `.page-scroll`, whose width decides between 12, 6 and 1 columns
 *
 * Where blocks go is placement.ts, what a change does and saves is blockDrag.ts; this file measures and draws. Blocks
 * stay in file order in the document and are only positioned, because moving an iframe in the document reloads it.
 */
import { PAGE_GAP, PAGE_ROW } from '@engine/unify/interfacePage';
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  ErrorBoundary,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  type Accessor,
  type JSX,
} from 'solid-js';
import { post } from '../../../bridge';
import { Icon, tooltip } from '../../../components';
import { driveSpring, prefersReducedMotion, useSpring, type SpringTokenName } from '../../../motion';
import type { PageBlock } from '../../../protocol';
import {
  boxLimits,
  boxOf,
  createArrangement,
  heldBox,
  snapBox,
  startGesture,
  type Box,
  type Grab,
  type GridMetrics,
} from './blockDrag';
import { BlockContent } from './blocks';
import { BlockGate, BlockNotice } from './BlockNotice';
import type { PageModel } from './model';
import { IssueList } from './PageNotices';
import { columnsFor, fitsContent, pageRows, rowsForHeight, type Direction, type Placed } from './placement';
import './blockGrid.css';

/** Blocks take their places without motion for this long after the page's data arrived, ms. */
const openingTime = 400;
/** The same after the page's width changed, while texts find their new height. */
const reflowTime = 150;
/** Space kept between a block moved by keyboard and the edge of the page, px. */
const revealMargin = 12;

const boxSides = ['x', 'y', 'w', 'h'] as const;
const resizeGrabs: Grab[] = ['left', 'right', 'bottom', 'corner'];
const arrowKeys: Record<string, Direction | undefined> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

/** Four springs that write an element's position and size. */
function createBoxMotion(element: () => HTMLElement, first: Box, onRest?: () => void) {
  const springs = {
    x: useSpring(first.x, 'panel', 100),
    y: useSpring(first.y, 'panel', 100),
    w: useSpring(first.w, 'panel', 100),
    h: useSpring(first.h, 'panel', 100),
  };
  const move = () => {
    element().style.transform = `translate(${springs.x.value}px, ${springs.y.value}px)`;
  };
  const moving = () => boxSides.some(side => springs[side].moving);
  springs.x.onChange(move);
  springs.y.onChange(move);
  springs.w.onChange(value => {
    element().style.width = `${Math.max(0, value)}px`;
  });
  springs.h.onChange(value => {
    element().style.height = `${Math.max(0, value)}px`;
  });
  boxSides.forEach(side => springs[side].onRest(() => {
    if (!moving()) {
      onRest?.();
    }
  }));
  return {
    now: (): Box => ({
      x: springs.x.value,
      y: springs.y.value,
      w: springs.w.value,
      h: springs.h.value,
    }),
    moving,
    jump: (box: Partial<Box>) => boxSides.forEach(side => {
      const value = box[side];
      if (value !== undefined) {
        springs[side].jump(value);
      }
    }),
    glide: (box: Partial<Box>, token: SpringTokenName) => boxSides.forEach(side => {
      const value = box[side];
      if (value !== undefined) {
        driveSpring(springs[side], value, token);
      }
    }),
  };
}

function blockName(block: PageBlock): string {
  return block.title || `${block.type} block`;
}

function BlockBody(props: { model: PageModel; block: PageBlock }): JSX.Element {
  return (
    <ErrorBoundary
      fallback={(error, reset) => {
        console.error(error);
        createEffect(on([() => props.block, () => props.model.scope()], reset, { defer: true }));
        return (
          <BlockNotice
            text={`This block could not be drawn. ${error instanceof Error ? error.message : String(error)}`}
            tone="error"
            action={{ label: 'Try again', run: reset }}
          />
        );
      }}
    >
      <BlockGate model={props.model} block={props.block}>
        <BlockContent model={props.model} block={props.block} />
      </BlockGate>
    </ErrorBoundary>
  );
}

interface BlockFrameProps {
  model: PageModel;
  block: PageBlock;
  place: Placed;
  metrics: GridMetrics;
  /** Where the pointer holds this block, px. */
  held: Box | undefined;
  /** The held block's height follows its place (its width is being changed), not the pointer. */
  heightFollows: boolean;
  /** Being changed, by pointer or keyboard. */
  changing: boolean;
  /** As tall as its content. */
  fits: boolean;
  /** The user can move and resize it. */
  loose: boolean;
  still: () => boolean;
  onRows: (rows: number) => void;
  onGrab: (event: PointerEvent, grab: Grab, now: () => Box) => void;
  onKey: (event: KeyboardEvent) => void;
  onLeave: () => void;
}

function BlockFrame(props: BlockFrameProps): JSX.Element {
  let frame!: HTMLElement;
  let surface!: HTMLDivElement;
  let top!: HTMLDivElement;
  let content!: HTMLDivElement;
  const [raised, setRaised] = createSignal(false);
  const target = createMemo(() => boxOf(props.place, props.metrics));
  const settle = () => {
    if (!props.changing) {
      setRaised(false);
    }
  };
  const first = target();
  const motion = createBoxMotion(() => frame, first, settle);

  createEffect<{ metrics: GridMetrics; held: boolean } | undefined>(before => {
    const box = target();
    const { held, metrics } = props;
    if (props.changing) {
      setRaised(true);
    }
    if (held) {
      motion.jump(props.heightFollows ? { x: held.x, y: held.y, w: held.w } : held);
      if (props.heightFollows) {
        motion.glide({ h: box.h }, 'panel');
      }
    } else if (!before || before.metrics !== metrics || (props.still() && !before.held)) {
      motion.jump(box);
    } else {
      motion.glide(box, before.held ? 'sheet' : 'panel');
    }
    if (!motion.moving()) {
      settle();
    }
    return { metrics, held: held !== undefined };
  });

  /** Text, controls and numbers can be as tall as their content. Numbers with a chosen height fill it instead. */
  const natural = () => fitsContent(props.block.type) && (props.block.type !== 'stats' || props.fits);
  const measure = () => {
    if (!natural()) {
      return;
    }
    const style = getComputedStyle(surface);
    const around = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
      .reduce((total, size) => total + parseFloat(size), 0);
    props.onRows(rowsForHeight(top.offsetHeight + content.offsetHeight + around, props.metrics.row, props.metrics.gap));
  };
  onMount(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(top);
    observer.observe(content);
    onCleanup(() => observer.disconnect());
    createEffect(on([natural, () => props.metrics.row], measure));
  });

  const grab = (event: PointerEvent, kind: Grab) => {
    const control = (event.target as HTMLElement).closest('button, a, input');
    const onGrip = control?.classList.contains('page-block-grip');
    if (props.loose && event.button === 0 && event.isPrimary && (!control || onGrip)) {
      props.onGrab(event, kind, motion.now);
    }
  };
  const issues = () => (props.model.item().issues ?? []).filter(issue => issue.blockId === props.block.id);
  const grip = () => (
    <Show when={props.loose}>
      <button
        ref={element => tooltip(element, 'Drag to move. Arrow keys move, Shift with arrows resizes.')}
        type="button"
        class="page-block-grip"
        aria-label={`Move or resize ${blockName(props.block)}`}
        onKeyDown={event => props.onKey(event)}
        onBlur={() => props.onLeave()}
      >
        <Icon name="grip" size={14} />
      </button>
    </Show>
  );

  return (
    <section
      ref={frame}
      class="page-block"
      classList={{
        raised: raised(),
        held: props.held !== undefined,
        loose: props.loose,
      }}
      data-block={props.block.id}
      aria-label={blockName(props.block)}
      style={{
        transform: `translate(${first.x}px, ${first.y}px)`,
        width: `${first.w}px`,
        height: `${first.h}px`,
      }}
    >
      <div ref={surface} class="page-block-surface">
        <div ref={top} class="page-block-top">
          <Show
            when={props.block.title}
            fallback={
              <Show when={props.loose}>
                <div class="page-block-strip" onPointerDown={event => grab(event, 'move')}>{grip()}</div>
              </Show>
            }
          >
            <div class="page-block-head" onPointerDown={event => grab(event, 'move')}>
              <h3 class="page-block-title type-heading" title={props.block.title}>{props.block.title}</h3>
              {grip()}
            </div>
          </Show>
          <IssueList
            issues={issues()}
            open={line => post({ type: 'openFile', path: props.model.item().definitionFile, line })}
            space="page-block-issues"
          />
        </div>
        <div class="page-block-body" classList={{ scrolls: natural() && !props.fits }}>
          <div ref={content} class="page-block-content" classList={{ natural: natural() }}>
            <BlockBody model={props.model} block={props.block} />
          </div>
        </div>
      </div>
      <Show when={props.loose}>
        <For each={resizeGrabs}>
          {kind => (
            <div
              class={`page-block-resize ${kind}`}
              aria-hidden="true"
              onPointerDown={event => grab(event, kind)}
            />
          )}
        </For>
      </Show>
    </section>
  );
}

/** Where the held block will land. */
function Placeholder(props: { box: Box }): JSX.Element {
  let element!: HTMLDivElement;
  const first = props.box;
  const motion = createBoxMotion(() => element, first);
  onMount(() => motion.jump(first));
  createEffect(on(() => props.box, box => motion.glide(box, 'control'), { defer: true }));
  return <div ref={element} class="page-placeholder" aria-hidden="true" />;
}

export function BlockGrid(props: { model: PageModel }): JSX.Element {
  let grid!: HTMLDivElement;
  let probe!: HTMLDivElement;
  let scroller!: HTMLElement;
  let cancelGesture: (() => void) | undefined;
  let stillUntil = Infinity;
  const [metrics, setMetrics] = createSignal<GridMetrics>();
  const [contentRows, setContentRows] = createSignal<Readonly<Record<string, number>>>({});
  const [held, setHeld] = createSignal<Box>();
  const [spoken, setSpoken] = createSignal('');
  const columns = createMemo(() => metrics()?.columns ?? 12);
  const ids = createMemo(() => props.model.page().blocks.map(block => block.id), [], {
    equals: (before, after) => before.join('\n') === after.join('\n'),
  });
  const arrangement = createArrangement({
    model: props.model,
    columns,
    contentRows,
  });
  const loose = () => columns() === 12 && props.model.editable();
  const still = () => performance.now() < stillUntil;

  createEffect(() => {
    if (props.model.ready()) {
      stillUntil = performance.now() + openingTime;
    }
  });
  createEffect(on([ids, columns, props.model.editable], () => {
    cancelGesture?.();
    arrangement.revert();
  }, { defer: true }));
  onCleanup(() => cancelGesture?.());

  const measure = () => {
    const next: GridMetrics = {
      width: grid.clientWidth,
      columns: columnsFor(scroller.clientWidth),
      row: probe.getBoundingClientRect().height || PAGE_ROW,
      gap: 0,
    };
    next.gap = next.row * PAGE_GAP / PAGE_ROW;
    const now = metrics();
    const same = now && now.width === next.width && now.row === next.row && now.columns === next.columns;
    if (next.width > 0 && !same) {
      stillUntil = Math.max(stillUntil, performance.now() + reflowTime);
      setMetrics(next);
    }
  };
  onMount(() => {
    scroller = grid.closest<HTMLElement>('.page-scroll') ?? grid.parentElement!;
    measure();
    const observer = new ResizeObserver(measure);
    [grid, probe, scroller].forEach(element => observer.observe(element));
    onCleanup(() => observer.disconnect());
  });

  /* ---------- Height of the page ---------- */

  const heightOf = (places: Placed[], current: GridMetrics) => boxOf({ id: '', x: 0, y: 0, w: 1, h: pageRows(places) }, current).h;
  const height = useSpring(0, 'panel', 100);
  height.onChange(value => {
    grid.style.height = `${Math.max(0, value)}px`;
  });
  createEffect(() => {
    const current = metrics();
    if (!current) {
      return;
    }
    const next = heightOf(arrangement.places(), current);
    // Growing at once gives the page room to scroll; it never shrinks under a held block.
    if (next >= height.target || still()) {
      height.jump(Math.max(next, held() ? height.target : 0));
    } else if (!held()) {
      driveSpring(height, next, 'sheet');
    }
  });

  /* ---------- Pointer ---------- */

  const grab = (event: PointerEvent, block: PageBlock, kind: Grab, now: () => Box) => {
    const current = metrics();
    if (!current) {
      return;
    }
    let from: Box;
    let origin: Placed;
    cancelGesture?.();
    cancelGesture = startGesture(event, {
      scroller,
      onStart: () => {
        from = now();
        arrangement.hold(block.id, kind);
        origin = arrangement.change()!.moved;
        setHeld(from);
      },
      onMove: (dx, dy) => {
        const change = arrangement.change();
        if (!change) {
          return false;
        }
        // Just under the last of the others is as far down as it can land.
        const others = arrangement.places().filter(place => place.id !== block.id);
        const limits = boxLimits(origin, block.type, heightOf(others, current) + current.gap, current);
        const box = heldBox(kind, from, dx, dy, limits);
        const next = snapBox(kind, box, origin, block.type, current);
        const { moved } = change;
        batch(() => {
          setHeld(box);
          if (next.x !== moved.x || next.y !== moved.y || next.w !== moved.w || next.h !== moved.h) {
            arrangement.place(next);
          }
        });
        return kind !== 'move' || box.y < limits.bottom;
      },
      onEnd: finished => {
        cancelGesture = undefined;
        batch(() => {
          setHeld(undefined);
          if (finished) {
            arrangement.commit();
          } else {
            arrangement.revert();
          }
        });
      },
    });
  };

  /* ---------- Keyboard ---------- */

  const reveal = (place: Placed) => {
    const box = boxOf(place, metrics()!);
    const above = grid.getBoundingClientRect().top - scroller.getBoundingClientRect().top + box.y - revealMargin;
    const below = above + box.h + 2 * revealMargin - scroller.clientHeight;
    const distance = above < 0 ? above : Math.min(Math.max(0, below), above);
    if (distance) {
      scroller.scrollBy({ top: distance, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  };
  const key = (event: KeyboardEvent, id: string) => {
    const direction = arrowKeys[event.key];
    if (event.key === 'Escape' && arrangement.change()) {
      event.preventDefault();
      event.stopPropagation();
      arrangement.revert();
      setSpoken('Put back.');
    }
    if (!direction || held() || event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }
    event.preventDefault();
    arrangement.step(id, direction, event.shiftKey);
    const place = arrangement.places().find(candidate => candidate.id === id);
    if (place) {
      reveal(place);
      setSpoken(`Column ${place.x + 1}, row ${place.y + 1}, ${place.w} columns wide, ${place.h} rows high.`);
    }
  };

  const frameOf = (id: string, current: Accessor<GridMetrics>) => {
    const block = createMemo<PageBlock>(before => props.model.page().blocks.find(candidate => candidate.id === id) ?? before!);
    const place = createMemo<Placed>(before => arrangement.places().find(candidate => candidate.id === id) ?? before!);
    const change = () => (arrangement.change()?.id === id ? arrangement.change() : undefined);
    return (
      <BlockFrame
        model={props.model}
        block={block()}
        place={place()}
        metrics={current()}
        held={change() ? held() : undefined}
        heightFollows={change()?.by === 'left' || change()?.by === 'right'}
        changing={change() !== undefined}
        fits={arrangement.fits(id)}
        loose={loose()}
        still={still}
        onRows={rows => setContentRows(all => (all[id] === rows ? all : { ...all, [id]: rows }))}
        onGrab={(event, kind, now) => grab(event, block(), kind, now)}
        onKey={event => key(event, id)}
        onLeave={() => arrangement.change()?.by === 'keys' && arrangement.commit()}
      />
    );
  };
  const landing = () => {
    const current = metrics();
    const place = arrangement.places().find(candidate => candidate.id === arrangement.change()?.id);
    return held() && current && place ? boxOf(place, current) : undefined;
  };

  return (
    <div ref={grid} class="page-grid" classList={{ arranging: held() !== undefined }}>
      <div ref={probe} class="page-row-probe" aria-hidden="true" />
      <Show when={metrics()}>
        {current => (
          <>
            <Show when={landing()}>{box => <Placeholder box={box()} />}</Show>
            <For each={ids()}>{id => frameOf(id, current)}</For>
          </>
        )}
      </Show>
      <div class="page-spoken" role="status">{spoken()}</div>
    </div>
  );
}
