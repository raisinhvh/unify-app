/**
 * The timeline of a video, under the live view. Pictures lie on top with the highest track first, sounds below. Only what
 * is in view is in the page. Dragging is in timelineDrag.ts, one clip in TimelineClip.tsx, sizes in timelineView.ts.
 */
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  type JSX,
} from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { clipsOf, isSound } from '@engine/creatives/timeline';
import { Button } from '../../components';
import { driveSpring, useSpring } from '../../motion';
import { focus } from './director';
import { picture } from './display';
import { addImage, duplicateLayer, removeLayer, select, selection } from './editor';
import { clipsInMaking } from './making';
import { fps, frame, playing, scrubbing } from './player';
import { QuietMenu, type QuietMenuItem } from './QuietMenu';
import { creativesStore, installVideoTools } from './state';
import { clipById, closeGapAt, gapChanges, splitAt, toggleHidden } from './timelineActions';
import { TimelineBar } from './TimelineBar';
import { MakingClip, TimelineClip } from './TimelineClip';
import { drag, dragPlayhead, scrubGuide, touch, touched, type Board } from './timelineDrag';
import {
  chosenHeight,
  chosenZoom,
  clampZoom,
  fitZoom,
  layRows,
  roomAfter,
  rowOf,
  rulerHeight,
  rulerMarks,
  scrollLeft,
  setChosenHeight,
  setChosenZoom,
  setScrollLeft,
  setViewWidth,
  sideInset,
  trackAt,
  viewWidth,
  zoomOf,
  type Rows,
} from './timelineView';
import { isFading } from './tween';
import './timeline.css';

const barHeight = 44;
const scrollbarHeight = 12;
/** Above and below the tracks; a new track opens there. */
const tracksInset = 16;
/** Room for two tracks of pictures and one of sound, so the height rarely changes while a video grows. */
const leastTracks = 164;
/** Share of the space that the timeline may take by itself, and by hand. */
const shares = { itself: 0.44, hand: 0.68 };
/** The bar, the ruler and the two upper tracks. */
const leastHeight = barHeight + rulerHeight + 130;
/** Drawn in steps of this many px, so scrolling does not draw on every move. */
const spanStep = 512;
/** How near the edge the playhead gets before the view turns the page. */
const pageEdge = 32;

export function Timeline(props: { creative: Creative }): JSX.Element {
  let root!: HTMLElement;
  let scroller!: HTMLDivElement;
  let tracks!: HTMLDivElement;
  const [space, setSpace] = createSignal(0);
  const [resizing, setResizing] = createSignal(false);

  const making = createMemo(() => {
    const there = new Set(picture()?.layers.map(layer => layer.id));
    return clipsInMaking(props.creative.id).filter(clip => !there.has(clip.id));
  });
  const clips = createMemo(() => {
    const current = picture();
    // What fades out of the picture after a change is not a clip of its own.
    return current ? clipsOf(current).filter(clip => !isFading(clip)) : [];
  });
  const empty = () => !clips().length && !making().length;
  const dragging = () => !!drag();

  /** Seconds until the last clip ends, hidden and unfinished ones too. */
  const seconds = createMemo(() => [...clips(), ...making()]
    .reduce((end, clip) => Math.max(end, clip.time.start + clip.time.length), 0));
  // While something is in the hand, nothing else may move.
  const rows = createMemo<Rows>(
    previous => (previous && drag()?.grip === 'move' ? previous : layRows(picture(), making())),
    undefined as unknown as Rows,
  );

  /* Zoom ----------------------------------------------------------------------------------------------------- */

  const [zoom, setZoom] = createSignal(untrack(() => zoomOf(seconds())));
  const zoomSpring = useSpring(untrack(zoom), 'panel', 0.01);
  /** The time that stays under the same place while the zoom changes. */
  let anchor: { at: number; x: number } | undefined;
  onCleanup(zoomSpring.onChange(next => {
    setZoom(next);
    if (anchor) scroller.scrollLeft = sideInset + anchor.at * next - anchor.x;
  }));
  createEffect(on([viewWidth, chosenZoom, seconds, dragging], ([width, chosen, total, held], before) => {
    if (!width || held) return;
    const wanted = chosen ?? fitZoom(total);
    // Only a change of the length or a button glides; a new width or the wheel is followed at once.
    if (!before || before[0] !== width || wheeling) zoomSpring.jump(wanted);
    else driveSpring(zoomSpring, wanted);
    if (zoomSpring.value !== zoom()) setZoom(zoomSpring.value);
  }));

  let wheeling = false;
  const zoomAround = (by: number, x: number, atOnce: boolean) => {
    anchor = { at: Math.max(0, (scroller.scrollLeft + x - sideInset) / zoom()), x };
    wheeling = atOnce;
    setChosenZoom(clampZoom((atOnce ? zoom() : chosenZoom() ?? zoom()) * by, seconds()));
    wheeling = false;
  };
  const zoomByButton = (by: number) => {
    const head = sideInset + frame() / fps() * zoom() - scroller.scrollLeft;
    zoomAround(by, head >= 0 && head <= viewWidth() ? head : viewWidth() / 2, false);
  };
  const fitAll = () => {
    anchor = { at: 0, x: sideInset };
    setChosenZoom(undefined);
  };

  const contentWidth = () => {
    const end = sideInset * 2 + seconds() * zoom();
    if (chosenZoom() === undefined && !dragging()) return viewWidth();
    return Math.max(viewWidth(), end + viewWidth() * roomAfter);
  };
  const span = createMemo(() => {
    const first = Math.floor(scrollLeft() / spanStep) - 1;
    const from = first * spanStep - sideInset;
    return { from, to: from + (Math.ceil(viewWidth() / spanStep) + 3) * spanStep };
  }, undefined, { equals: (one, other) => one.from === other.from && one.to === other.to });

  /* Scrolling ------------------------------------------------------------------------------------------------ */

  const scrollSpring = useSpring(0, 'panel', 0.5);
  onCleanup(scrollSpring.onChange(next => {
    scroller.scrollLeft = next;
  }));
  const glideScroll = (to: number) => {
    scrollSpring.jump(scroller.scrollLeft);
    driveSpring(scrollSpring, Math.max(0, Math.min(scroller.scrollWidth - scroller.clientWidth, to)));
  };

  // The view turns pages with the playhead.
  createEffect(on(frame, at => {
    if (scrubbing() || dragging() || !viewWidth()) return;
    const x = sideInset + at / fps() * zoom();
    const shownFrom = untrack(scrollLeft);
    if (x >= shownFrom && x <= shownFrom + viewWidth() - pageEdge) return;
    if (playing() && scrollSpring.target > shownFrom + 1 && scrollSpring.target <= x) return;
    glideScroll(x - viewWidth() * 0.12);
  }, { defer: true }));

  const reveal = (id: string) => {
    const clip = clipById(id) ?? making().find(item => item.id === id);
    if (!clip || !viewWidth()) return;
    const from = sideInset + clip.time.start * zoom();
    const to = from + clip.time.length * zoom();
    const shownFrom = scroller.scrollLeft;
    const inView = Math.min(to, shownFrom + viewWidth()) - Math.max(from, shownFrom);
    if (inView < Math.min(to - from, 60)) glideScroll(from - viewWidth() * 0.2);
    const sound = 'content' in clip ? isSound(clip.content) : !!clip.sound;
    const row = rowOf(rows(), sound, clip.time.track);
    if (!row) return;
    const room = scroller.clientHeight - rulerHeight - tracksInset;
    if (row.top < scroller.scrollTop) scroller.scrollTo({ top: row.top, behavior: 'smooth' });
    else if (row.top + row.height > scroller.scrollTop + room) {
      scroller.scrollTo({ top: row.top + row.height - room, behavior: 'smooth' });
    }
  };
  // To what the agent works on, what it makes, and what was chosen elsewhere; never while the user has it in hand.
  createEffect(on(
    [() => focus()?.layer, () => making()[0]?.id, selection],
    ([theirs, made, mine], before) => {
      if (untrack(touched) || untrack(playing) || untrack(dragging)) return;
      const next = mine !== before?.[2] ? mine : theirs !== before?.[0] ? theirs : made !== before?.[1] ? made : undefined;
      if (next) untrack(() => reveal(next));
    },
    { defer: true },
  ));

  onMount(() => {
    const observer = new ResizeObserver(() => {
      setViewWidth(scroller.clientWidth);
      setSpace(root.parentElement?.clientHeight ?? 0);
    });
    observer.observe(scroller);
    if (root.parentElement) observer.observe(root.parentElement);
    const onWheel = (event: WheelEvent) => {
      touch();
      scrollSpring.stop();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        zoomAround(Math.exp(-event.deltaY * 0.0022), event.clientX - scroller.getBoundingClientRect().left, true);
        return;
      }
      // A plain wheel goes through the tracks when they do not fit, and else along the time.
      const through = scroller.scrollHeight > scroller.clientHeight + 1;
      if (event.deltaX || (!event.shiftKey && through)) return;
      event.preventDefault();
      scroller.scrollLeft += event.deltaY;
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    onCleanup(() => {
      observer.disconnect();
      scroller.removeEventListener('wheel', onWheel);
    });
  });
  createEffect(on(() => props.creative.id, () => {
    anchor = undefined;
    setChosenZoom(undefined);
  }, { defer: true }));

  /* Height --------------------------------------------------------------------------------------------------- */

  const height = () => {
    const most = (share: number) => Math.max(leastHeight, space() * share);
    const chosen = chosenHeight();
    if (chosen !== undefined) return Math.round(Math.max(leastHeight, Math.min(most(shares.hand), chosen)));
    const needed = barHeight + rulerHeight + scrollbarHeight + tracksInset * 2 + Math.max(leastTracks, rows().height);
    return Math.round(Math.min(most(shares.itself), needed));
  };
  const resize = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const edge = event.currentTarget;
    const start = { y: event.clientY, height: height() };
    edge.setPointerCapture(event.pointerId);
    setResizing(true);
    const onMove = (move: PointerEvent) => {
      const wanted = start.height + start.y - move.clientY;
      setChosenHeight(Math.round(Math.max(leastHeight, Math.min(space() * shares.hand, wanted))));
    };
    const onEnd = () => {
      setResizing(false);
      edge.removeEventListener('pointermove', onMove);
      edge.removeEventListener('lostpointercapture', onEnd);
    };
    edge.addEventListener('pointermove', onMove);
    edge.addEventListener('lostpointercapture', onEnd);
  };

  /* Clips ---------------------------------------------------------------------------------------------------- */

  const board: Board = {
    scroller: () => scroller,
    tracks: () => tracks,
    zoom,
    rows,
  };
  const inSpan = (time: { start: number; length: number }) =>
    (time.start + time.length) * zoom() >= span().from && time.start * zoom() <= span().to;
  const shownIds = createMemo(() => clips()
    .filter(clip => inSpan(clip.time) || clip.id === drag()?.clip)
    .map(clip => clip.id));
  const placeOf = (id: string) => {
    const clip = clips().find(item => item.id === id);
    return clip && rowOf(rows(), isSound(clip.content), clip.time.track);
  };
  const ghost = () => {
    const current = drag();
    const landing = current?.landing;
    if (!current || !landing) return undefined;
    const row = rowOf(rows(), current.sound, landing.track);
    const slim = { top: current.sound ? rows().height + 4 : -tracksInset + 4, height: 9 };
    return {
      '--at': landing.start,
      '--long': landing.length,
      '--top': `${row?.top ?? slim.top}px`,
      height: `${row?.height ?? slim.height}px`,
    };
  };
  const guide = () => drag()?.guide ?? scrubGuide();
  const headLeft = () => `${sideInset + frame() / fps() * zoom()}px`;

  /* Menus ---------------------------------------------------------------------------------------------------- */

  /** Stays after closing, so the menu fades where it was. */
  const [menu, setMenuContent] = createSignal<{ x: number; y: number; items: QuietMenuItem[] }>({ x: 0, y: 0, items: [] });
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement>();
  const setMenu = (content: ReturnType<typeof menu>) => {
    setMenuContent(content);
    setMenuOpen(true);
  };
  const timeAt = (event: MouseEvent) =>
    Math.max(0, Math.round((event.clientX - tracks.getBoundingClientRect().left) / zoom() * fps()));

  const clipMenu = (event: MouseEvent, id: string) => {
    event.preventDefault();
    event.stopPropagation();
    select(id);
    const at = timeAt(event);
    const clip = clipById(id);
    if (!clip) return;
    const isFile = clip.content.type === 'image' || clip.content.type === 'video' || clip.content.type === 'audio';
    const again = (run: (now: NonNullable<ReturnType<typeof clipById>>) => void) => () => {
      const now = clipById(id);
      if (now) run(now);
    };
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: 'Split here', run: again(now => splitAt(now, at)) },
        { label: 'Duplicate', run: () => duplicateLayer(id) },
        ...(isFile ? [{ label: 'Replace', run: () => addImage(id) }] : []),
        { label: clip.hidden ? 'Show' : 'Hide', run: again(toggleHidden) },
        { label: 'Delete', danger: true, run: () => removeLayer(id) },
      ],
    });
  };
  const gapMenu = (event: MouseEvent) => {
    event.preventDefault();
    const y = event.clientY - tracks.getBoundingClientRect().top;
    const sound = rows().list.some(row => row.sound && y >= row.top);
    const track = trackAt(rows(), sound, y);
    const at = timeAt(event);
    if (!gapChanges(sound, track, at).length) return;
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [{ label: 'Close gap', run: () => closeGapAt(sound, track, at) }],
    });
  };

  /* -------------------------------------------------------------------------------------------------------- */

  const [installing, setInstalling] = createSignal(false);
  const install = async () => {
    setInstalling(true);
    await installVideoTools();
    setInstalling(false);
  };

  return (
    <section
      ref={root}
      class="creative-timeline"
      classList={{ resizing: resizing() }}
      aria-label="Timeline"
      style={{ height: `${height()}px` }}
      onPointerDown={() => {
        touch();
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body) active.blur();
      }}
      // Buttons here never keep the keyboard, so Space always plays.
      onMouseDown={event => event.preventDefault()}
    >
      <div
        class="timeline-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Height of the timeline"
        title="Drag to change the height"
        onPointerDown={resize}
        onDblClick={() => setChosenHeight(undefined)}
      />
      <TimelineBar creative={props.creative} onZoom={zoomByButton} onFit={fitAll} />
      <Show when={!creativesStore.video.ready}>
        <div class="timeline-missing type-body">
          <span>Recordings and export need the video tools, which are not installed.</span>
          <Show when={creativesStore.video.canInstall}>
            <Button variant="secondary" disabled={installing()} onClick={() => void install()}>
              {installing() ? 'Installing' : 'Install'}
            </Button>
          </Show>
        </div>
      </Show>
      <div class="timeline-view">
        <div ref={scroller} class="timeline-scroller" onScroll={() => setScrollLeft(scroller.scrollLeft)}>
          <div class="timeline-content" style={{ width: `${contentWidth()}px`, '--zoom': zoom() }}>
            <div class="timeline-ruler" onPointerDown={event => dragPlayhead(board, event)}>
              <Index each={rulerMarks(span().from / zoom(), Math.min(span().to, contentWidth()) / zoom(), zoom())}>
                {mark => (
                  <span
                    class="timeline-mark"
                    classList={{ whole: mark().label !== undefined }}
                    style={{ left: `${sideInset + mark().at * zoom()}px` }}
                  >
                    <Show when={mark().label}>
                      <span class="timeline-mark-label type-label">{mark().label}</span>
                    </Show>
                  </span>
                )}
              </Index>
            </div>
            <div
              class="timeline-lanes"
              style={{ 'padding-block': `${tracksInset}px`, 'padding-left': `${sideInset}px` }}
              onPointerDown={event => {
                if (event.button !== 0) return;
                select(undefined);
                dragPlayhead(board, event);
              }}
              on:contextmenu={gapMenu}
            >
              <div ref={tracks} class="timeline-tracks" style={{ height: `${rows().height}px` }}>
                <For each={rows().list}>
                  {row => <div class="timeline-lane" style={{ top: `${row.top}px`, height: `${row.height}px` }} />}
                </For>
                <Show when={ghost()}>
                  <div class="timeline-ghost" style={ghost()} />
                </Show>
                <For each={shownIds()}>
                  {id => (
                    <TimelineClip
                      creative={props.creative.id}
                      id={id}
                      top={placeOf(id)?.top ?? 0}
                      height={placeOf(id)?.height ?? 0}
                      zoom={zoom()}
                      from={span().from}
                      to={span().to}
                      board={board}
                      onMenu={clipMenu}
                    />
                  )}
                </For>
                <For each={making()}>
                  {clip => {
                    const row = () => rowOf(rows(), !!clip.sound, clip.time.track);
                    return <MakingClip clip={clip} top={row()?.top ?? 0} height={row()?.height ?? 0} zoom={zoom()} />;
                  }}
                </For>
              </div>
            </div>
            <Show when={guide() !== undefined}>
              <div class="timeline-guide" style={{ left: `${sideInset + guide()! * zoom()}px` }} />
            </Show>
            <div class="timeline-head" style={{ transform: `translateX(${headLeft()})` }}>
              <span class="timeline-head-grip" onPointerDown={event => dragPlayhead(board, event)}>
                <svg width="11" height="14" viewBox="0 0 11 14" aria-hidden="true">
                  <path d="M0 1.5A1.5 1.5 0 0 1 1.5 0H9.5A1.5 1.5 0 0 1 11 1.5V8L5.5 14L0 8Z" />
                </svg>
              </span>
            </div>
          </div>
        </div>
        <Show when={empty()}>
          <p class="timeline-empty type-body">Clips appear here as the video is made</p>
        </Show>
      </div>
      <span ref={setMenuAnchor} class="timeline-menu-anchor" style={{ left: `${menu().x}px`, top: `${menu().y}px` }} />
      <QuietMenu anchor={menuAnchor()} open={menuOpen()} items={menu().items} onClose={() => setMenuOpen(false)} />
    </section>
  );
}
