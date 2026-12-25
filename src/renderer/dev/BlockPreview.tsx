/**
 * DEV ONLY. The blocks of one sample interface page (mockInterfaces.ts) in a plain grid without the app around them,
 * for working on blocks and taking screenshots:
 *
 *   /?blocks=live-game                 every block of that page
 *   /?blocks=unit-balance&only=sheet   just these block ids, comma separated
 *   /?blocks=live-game&width=360       page width in px
 */
import { For, Show, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { DEFAULT_SIZES, PAGE_COLUMNS, PAGE_GAP, PAGE_ROW } from '@engine/unify/interfacePage';
import { blockSources } from '@engine/unify/pageScope';
import { TooltipHost } from '../components';
import type { PageBlock, ProjectInterface } from '../protocol';
import { BlockContent } from '../screens/interfaces/page/blocks';
import { createPageModel } from '../screens/interfaces/page/model';
import { interfacesFor, watchInterfaces } from '../screens/interfaces/state';
import { connectStore } from '../store';
import { installTheme } from '../theme';

const project = 'C:/preview';

function Page(props: { item: ProjectInterface; only: string[] }): JSX.Element {
  const model = createPageModel(() => project, () => props.item);
  // For shot.mjs --eval: pageModel.setFilter('range', '7d'), pageModel.edit('cards', 'Tanker', 'Attack', 200)...
  (window as unknown as Record<string, unknown>).pageModel = model;
  const blocks = () => model.page().blocks.filter(block => !props.only.length || props.only.includes(block.id));
  const hasData = (block: PageBlock) => block.type === 'custom' || blockSources(block, model.page()).every(id => {
    const state = model.source(id);
    return state?.data !== undefined || state?.rows !== undefined;
  });
  const boxStyle = (block: PageBlock): JSX.CSSProperties => {
    const sizes = DEFAULT_SIZES[block.type];
    const rows = block.layout?.h ?? sizes.h;
    return {
      'grid-column': `span ${block.layout?.w ?? sizes.w}`,
      height: rows ? `${rows * PAGE_ROW + (rows - 1) * PAGE_GAP}px` : undefined,
      display: 'flex',
      'flex-direction': 'column',
      'box-sizing': 'border-box',
      padding: '12px',
      border: 'var(--line-box)',
      'border-radius': '8px',
      background: 'var(--surface)',
      'min-width': 0,
    };
  };
  return (
    <div
      style={{
        display: 'grid',
        'grid-template-columns': `repeat(${PAGE_COLUMNS}, minmax(0, 1fr))`,
        gap: `${PAGE_GAP}px`,
      }}
    >
      <For each={blocks()}>
        {block => (
          <section style={boxStyle(block)} data-block={block.id}>
            <Show when={block.title}>
              <div style={{ 'padding-bottom': '8px' }}>{block.title}</div>
            </Show>
            <div style={{ flex: '1 1 auto', 'min-height': 0, 'min-width': 0 }}>
              <Show when={hasData(block)} fallback={<span>No data yet</span>}>
                <BlockContent model={model} block={block} />
              </Show>
            </div>
          </section>
        )}
      </For>
    </div>
  );
}

export function startBlockPreview(root: HTMLElement, params: URLSearchParams): void {
  installTheme();
  const only = (params.get('only') ?? '').split(',').filter(Boolean);
  const item = () => interfacesFor(project)?.find(candidate => candidate.interfaceId === params.get('blocks'));
  render(() => (
    <div style={{ height: '100vh', overflow: 'auto', background: 'var(--bg)', padding: '16px', 'box-sizing': 'border-box' }}>
      <div style={{ width: params.has('width') ? `${params.get('width')}px` : '100%' }}>
        <Show when={item()} fallback={<p>No such sample page.</p>}>
          {current => <Page item={current()} only={only} />}
        </Show>
      </div>
      <TooltipHost />
    </div>
  ), root);
  connectStore();
  watchInterfaces(project);
}
