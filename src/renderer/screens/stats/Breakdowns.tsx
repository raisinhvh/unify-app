/**
 * The Stats screen's smaller panels:
 *
 *   ModelList   every model ranked by tokens (all time): share bar, share, tokens, output, turns, last used
 *   TokenMix    one segmented bar of the range's tokens (uncached input / cache write / cache read / output)
 *               plus the cache hit rate
 *   HourChart   tokens per local hour of day (all time), 24 small columns
 *   KindList    tokens per turn kind (all time) with share bars
 *
 * Bar lengths spring from 0 on first mount (`useReveal`) and glide to new values when the data or range changes.
 * Rows use <Index>, so a refresh with the same models keeps the same DOM and springs.
 */
import { createMemo, createSignal, Index, onCleanup, onMount, Show, type Accessor, type JSX } from 'solid-js';
import type { UsageStats, UsageTokens } from '@engine/unify/requests/stats';
import { tooltip } from '../../components';
import { createSpring } from '../../motion';
import { kindLabels, seriesClassFor } from './derive';
import { compactNumber, exactNumber, hourLabel, percent, relativeTime } from './format';

/** False on the first frame, true after: springs driven by `revealed() ? value : 0` grow in from 0 once. */
function useReveal(): Accessor<boolean> {
  const [revealed, setRevealed] = createSignal(false);
  onMount(() => {
    const raf = requestAnimationFrame(() => setRevealed(true));
    onCleanup(() => cancelAnimationFrame(raf));
  });
  return revealed;
}

function SectionHeader(props: { title: string; caption?: string; children?: JSX.Element }): JSX.Element {
  return (
    <header class="stats-section-header">
      <h2 class="stats-section-title type-heading">{props.title}</h2>
      <Show when={props.caption}>
        <span class="stats-section-caption type-caption">{props.caption}</span>
      </Show>
      <Show when={props.children}>
        <span class="stats-section-spacer" />
        {props.children}
      </Show>
    </header>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Models

export function ModelList(props: { stats: UsageStats; now: number }): JSX.Element {
  const revealed = useReveal();
  const grandTotal = () => Math.max(1, props.stats.totals.total);

  return (
    <section class="stats-section" aria-label="Models">
      <SectionHeader title="Models" caption="All time" />
      <div class="stats-models" role="table">
        <div class="stats-models-row stats-models-head type-caption" role="row">
          <span role="columnheader">Model</span>
          <span role="columnheader" class="stats-models-bar-head">Share of tokens</span>
          <span role="columnheader" class="stats-num">Tokens</span>
          <span role="columnheader" class="stats-num">Output</span>
          <span role="columnheader" class="stats-num">Turns</span>
          <span role="columnheader" class="stats-num">Last used</span>
        </div>
        <Index each={props.stats.models}>
          {(model, index) => {
            const share = () => model().total / grandTotal();
            const width = createSpring(() => (revealed() ? share() * 100 : 0), 'panel', { precision: 10 });
            return (
              <div class="stats-models-row type-body" classList={{ first: index === 0 }} role="row">
                <span class="stats-models-name" role="cell">
                  <span class={`stats-swatch ${seriesClassFor(props.stats, model().model)}`} />
                  <span class="stats-truncate">{model().model}</span>
                  <Show when={index === 0}>
                    <span class="stats-models-badge type-caption">Most used</span>
                  </Show>
                </span>
                <span class="stats-models-bar" role="cell">
                  <span class="stats-track">
                    <span
                      class={`stats-fill ${seriesClassFor(props.stats, model().model)}`}
                      style={{ width: `${Math.max(0, width())}%` }}
                    />
                  </span>
                  <span class="stats-models-share">{percent(share())}</span>
                </span>
                <span class="stats-num" role="cell" ref={element => tooltip(element, () => <span>{exactNumber(model().total)} tokens</span>, { rich: false })}>
                  {compactNumber(model().total)}
                </span>
                <span class="stats-num" role="cell" ref={element => tooltip(element, () => <span>{exactNumber(model().output)} output tokens</span>, { rich: false })}>
                  {compactNumber(model().output)}
                </span>
                <span class="stats-num" role="cell">{compactNumber(model().turns)}</span>
                <span class="stats-num stats-muted" role="cell">{relativeTime(model().lastUsedAt, props.now)}</span>
              </div>
            );
          }}
        </Index>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Token mix

const mixParts: { key: keyof UsageTokens; label: string; colorClass: string }[] = [
  { key: 'input', label: 'Uncached input', colorClass: 'stats-mix-input' },
  { key: 'cacheWrite', label: 'Cache write', colorClass: 'stats-mix-write' },
  { key: 'cacheRead', label: 'Cache read', colorClass: 'stats-mix-read' },
  { key: 'output', label: 'Output', colorClass: 'stats-mix-output' },
];

export function TokenMix(props: { tokens: UsageTokens; rangeLabel: string }): JSX.Element {
  const revealed = useReveal();
  const total = () => Math.max(1, props.tokens.total);
  const hitRate = createMemo(() => {
    const prompt = props.tokens.input + props.tokens.cacheRead + props.tokens.cacheWrite;
    return prompt > 0 ? props.tokens.cacheRead / prompt : 0;
  });

  return (
    <section class="stats-section" aria-label="Token mix">
      <SectionHeader title="Token mix" caption={props.rangeLabel} />
      <div class="stats-mix-figure">
        <span class="stats-figure-value">{percent(hitRate())}</span>
        <span class="stats-figure-label type-caption">Cache hit rate</span>
      </div>
      <div
        class="stats-mix-bar"
        role="img"
        aria-label={mixParts.map(part => `${part.label} ${percent(props.tokens[part.key] / total())}`).join(', ')}
      >
        <Index each={mixParts}>
          {part => {
            const share = () => props.tokens[part().key] / total();
            const width = createSpring(() => (revealed() ? share() * 100 : 0), 'panel', { precision: 10 });
            return (
              <Show when={props.tokens[part().key] > 0}>
                <span
                  class={`stats-mix-segment ${part().colorClass}`}
                  style={{ 'flex-basis': `${Math.max(0, width())}%` }}
                  ref={element => tooltip(element, `${part().label}: ${compactNumber(props.tokens[part().key])} (${percent(share())})`)}
                />
              </Show>
            );
          }}
        </Index>
      </div>
      <div class="stats-mix-legend">
        <Index each={mixParts}>
          {part => (
            <div class="stats-mix-legend-row type-body">
              <span class={`stats-swatch ${part().colorClass}`} />
              <span class="stats-mix-legend-name">{part().label}</span>
              <span class="stats-num" ref={element => tooltip(element, () => <span>{exactNumber(props.tokens[part().key])} tokens</span>, { rich: false })}>
                {compactNumber(props.tokens[part().key])}
              </span>
              <span class="stats-num stats-muted stats-mix-share">{percent(props.tokens[part().key] / total())}</span>
            </div>
          )}
        </Index>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Activity by hour

export function HourChart(props: { hours: number[] }): JSX.Element {
  const revealed = useReveal();
  const peak = createMemo(() => Math.max(1, ...props.hours));
  const busiestHour = createMemo(() => props.hours.indexOf(Math.max(...props.hours)));

  return (
    <section class="stats-section" aria-label="Activity by hour">
      <SectionHeader title="By hour" caption="All time, local time" />
      <div class="stats-hours" role="img" aria-label={`Busiest hour ${hourLabel(busiestHour())}`}>
        <Index each={props.hours}>
          {(value, hour) => {
            const height = createSpring(() => (revealed() ? (value() / peak()) * 100 : 0), 'panel', { precision: 10 });
            return (
              <span
                class="stats-hour"
                ref={element => tooltip(element, () => <span>{hourLabel(hour)}: {compactNumber(value())} tokens</span>, { rich: false, delay: 120 })}
              >
                <span
                  class="stats-hour-fill"
                  classList={{ peak: hour === busiestHour() }}
                  style={{ height: `${Math.max(0, height())}%` }}
                />
              </span>
            );
          }}
        </Index>
      </div>
      <div class="stats-hours-axis type-caption" aria-hidden="true">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>23</span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// By kind

export function KindList(props: { stats: UsageStats }): JSX.Element {
  const revealed = useReveal();
  const grandTotal = () => Math.max(1, props.stats.totals.total);

  return (
    <section class="stats-section" aria-label="By kind">
      <SectionHeader title="By kind" caption="All time" />
      <div class="stats-kinds">
        <Index each={props.stats.kinds}>
          {kind => {
            const share = () => kind().total / grandTotal();
            const width = createSpring(() => (revealed() ? share() * 100 : 0), 'panel', { precision: 10 });
            return (
              <div class="stats-kind-row type-body">
                <span class="stats-kind-name">{kindLabels[kind().kind] ?? kind().kind}</span>
                <span class="stats-track">
                  <span class="stats-fill stats-series-1" style={{ width: `${Math.max(0, width())}%` }} />
                </span>
                <span class="stats-num" ref={element => tooltip(element, () => <span>{exactNumber(kind().total)} tokens, {exactNumber(kind().turns)} turns</span>, { rich: false })}>
                  {compactNumber(kind().total)}
                </span>
                <span class="stats-num stats-muted">{percent(share())}</span>
              </div>
            );
          }}
        </Index>
      </div>
    </section>
  );
}
