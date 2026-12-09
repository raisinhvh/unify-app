/**
 * The chat summary popover (More › Chat summary in ChatPane.tsx): what one chat has spent, from the engine's usage log
 * (chatSummaryAdapter.ts).
 *
 *   context   the headline: the latest main turn's prompt size against the model's context window, a thin meter
 *             and the percent; the peak below. Without a known window only the token count shows
 *   tokens    total, then input / cache read / cache write / output and the cache hit rate
 *   source    tokens and turns per kind (main agent, subagents, explorers, one-shots, keep-alive), only those present
 *   models    tokens and turns per model, only when the chat used more than one
 *   footer    turns, started, last activity
 *
 * It asks when it opens, every 10 s while open, and when the chat's run goes back to idle. A Loader shows only the
 * first time; later refreshes keep the old figures until the new ones arrive. No cards: hairlines between sections.
 * The meter's width springs from 0 on open and glides when the figure changes (snaps under reduced motion).
 */
import { createMemo, createSignal, Index, on, onCleanup, onMount, Show, createEffect, type JSX } from 'solid-js';
import type { ChatUsage, UsageTokens } from '@engine/unify/requests/stats';
import { Loader, tooltip } from '../../components';
import { createSpring } from '../../motion';
import { viewState } from '../../store';
import { compactNumber, exactNumber, percent, relativeTime } from '../stats/format';
import { fetchChatUsage } from './chatSummaryAdapter';
import './chat-summary.css';

const refreshInterval = 10_000;
/** Context share above which the meter turns to the warning colour. */
const warnShare = 0.8;

const kindLabels: Record<string, string> = {
  main: 'Main agent',
  subagent: 'Subagents',
  explorer: 'Explorers',
  oneshot: 'One-shots',
  keepalive: 'Keep-alive',
};

const tokenParts: { key: keyof UsageTokens; label: string }[] = [
  { key: 'input', label: 'Input' },
  { key: 'cacheRead', label: 'Cache read' },
  { key: 'cacheWrite', label: 'Cache write' },
  { key: 'output', label: 'Output' },
];

function SectionLabel(props: { children: JSX.Element }): JSX.Element {
  return <h4 class="chat-summary-label type-caption">{props.children}</h4>;
}

function ContextSection(props: { usage: ChatUsage; chatId: string }): JSX.Element {
  const session = () => viewState.sessions.find(item => item.id === props.chatId);
  const current = () => props.usage.lastContext || session()?.contextTokens || 0;
  const contextWindow = () => {
    const modelName = session()?.modelName;
    if (!modelName) return undefined;
    const model = viewState.models.find(item => item.id === modelName) ?? viewState.models.find(item => item.name === modelName);
    return model?.contextWindow || undefined;
  };
  const share = () => {
    const window = contextWindow();
    return window ? Math.min(1, current() / window) : 0;
  };

  // Grows in from 0 on the first frame, then glides to each new figure.
  const [revealed, setRevealed] = createSignal(false);
  onMount(() => {
    const frame = requestAnimationFrame(() => setRevealed(true));
    onCleanup(() => cancelAnimationFrame(frame));
  });
  const width = createSpring(() => (revealed() ? share() * 100 : 0), 'panel', { precision: 10 });

  return (
    <section class="chat-summary-section" aria-label="Context usage">
      <SectionLabel>Context</SectionLabel>
      <div class="chat-summary-context-head">
        <span class="chat-summary-figure" ref={element => tooltip(element, () => <span>{exactNumber(current())} tokens in context</span>, { rich: false })}>
          {compactNumber(current())}
          <Show when={contextWindow()}>
            <span class="chat-summary-figure-of"> / {compactNumber(contextWindow()!)}</span>
          </Show>
        </span>
        <Show when={contextWindow()}>
          <span class="chat-summary-percent type-body" classList={{ warn: share() >= warnShare }}>{percent(share())}</span>
        </Show>
      </div>
      <Show when={contextWindow()}>
        <div
          class="chat-summary-meter"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={contextWindow()}
          aria-valuenow={current()}
          aria-label="Context used"
        >
          <span
            class="chat-summary-meter-fill"
            classList={{ warn: share() >= warnShare }}
            style={{ width: `${Math.max(0, Math.min(100, width()))}%` }}
          />
        </div>
      </Show>
      <Show when={props.usage.peakContext > 0}>
        <span class="chat-summary-secondary type-caption" ref={element => tooltip(element, () => <span>{exactNumber(props.usage.peakContext)} tokens at most</span>, { rich: false })}>
          Peak {compactNumber(props.usage.peakContext)}
        </span>
      </Show>
    </section>
  );
}

function TokensSection(props: { usage: ChatUsage }): JSX.Element {
  const totals = () => props.usage.totals;
  const hitRate = createMemo(() => {
    const prompt = totals().input + totals().cacheRead + totals().cacheWrite;
    return prompt > 0 ? totals().cacheRead / prompt : 0;
  });
  return (
    <section class="chat-summary-section" aria-label="Tokens">
      <SectionLabel>Tokens</SectionLabel>
      <div class="chat-summary-total-row">
        <span class="chat-summary-figure" ref={element => tooltip(element, () => <span>{exactNumber(totals().total)} tokens</span>, { rich: false })}>
          {compactNumber(totals().total)}
        </span>
        <span class="chat-summary-hit type-caption">
          <span class="chat-summary-num chat-summary-strong">{percent(hitRate())}</span>
          <span>cache hit</span>
        </span>
      </div>
      <div class="chat-summary-rows">
        <Index each={tokenParts}>
          {part => (
            <div class="chat-summary-row type-body">
              <span class="chat-summary-row-name">{part().label}</span>
              <span
                class="chat-summary-num"
                ref={element => tooltip(element, () => <span>{exactNumber(totals()[part().key])} tokens</span>, { rich: false })}
              >
                {compactNumber(totals()[part().key])}
              </span>
              <span class="chat-summary-num chat-summary-muted">
                {percent(totals()[part().key] / Math.max(1, totals().total))}
              </span>
            </div>
          )}
        </Index>
      </div>
    </section>
  );
}

/** One table row: name, tokens (exact in the tooltip), turns. */
function BreakdownRow(props: { name: string; tokens: number; turns: number }): JSX.Element {
  return (
    <div class="chat-summary-row type-body">
      <span class="chat-summary-row-name" title={props.name}>{props.name}</span>
      <span class="chat-summary-num" ref={element => tooltip(element, () => <span>{exactNumber(props.tokens)} tokens</span>, { rich: false })}>
        {compactNumber(props.tokens)}
      </span>
      <span class="chat-summary-num chat-summary-muted">
        {compactNumber(props.turns)} {props.turns === 1 ? 'turn' : 'turns'}
      </span>
    </div>
  );
}

function SourceSection(props: { usage: ChatUsage }): JSX.Element {
  return (
    <section class="chat-summary-section" aria-label="By source">
      <SectionLabel>By source</SectionLabel>
      <div class="chat-summary-rows">
        <Index each={props.usage.kinds.filter(kind => kind.total > 0)}>
          {kind => <BreakdownRow name={kindLabels[kind().kind] ?? kind().kind} tokens={kind().total} turns={kind().turns} />}
        </Index>
      </div>
    </section>
  );
}

function ModelSection(props: { usage: ChatUsage }): JSX.Element {
  return (
    <section class="chat-summary-section" aria-label="By model">
      <SectionLabel>By model</SectionLabel>
      <div class="chat-summary-rows">
        <Index each={props.usage.models}>
          {model => <BreakdownRow name={model().model} tokens={model().total} turns={model().turns} />}
        </Index>
      </div>
    </section>
  );
}

function FooterMeta(props: { usage: ChatUsage; now: number }): JSX.Element {
  const items = () => {
    const list: { label: string; value: string; exact?: string }[] = [
      { label: 'Turns', value: compactNumber(props.usage.totals.turns), exact: exactNumber(props.usage.totals.turns) },
    ];
    if (props.usage.firstAt) list.push({ label: 'Started', value: relativeTime(props.usage.firstAt, props.now), exact: new Date(props.usage.firstAt).toLocaleString() });
    if (props.usage.lastAt) list.push({ label: 'Last activity', value: relativeTime(props.usage.lastAt, props.now), exact: new Date(props.usage.lastAt).toLocaleString() });
    return list;
  };
  return (
    <footer class="chat-summary-section chat-summary-footer">
      <Index each={items()}>
        {item => (
          <div class="chat-summary-cell">
            <span class="chat-summary-cell-label type-caption">{item().label}</span>
            <span
              class="chat-summary-cell-value chat-summary-num type-body"
              ref={element => tooltip(element, () => <span>{item().exact}</span>, { rich: false })}
            >
              {item().value}
            </span>
          </div>
        )}
      </Index>
    </footer>
  );
}

/** The popover's content. Mount it only while the popover is open: it polls for as long as it is mounted. */
export function ChatSummary(props: { chatId: string }): JSX.Element {
  const [usage, setUsage] = createSignal<ChatUsage>();
  const [error, setError] = createSignal('');
  const [now, setNow] = createSignal(Date.now());
  let requestNumber = 0;
  let disposed = false;

  const refresh = async () => {
    const number = ++requestNumber;
    const chatId = props.chatId;
    try {
      const next = await fetchChatUsage(chatId);
      if (disposed || number !== requestNumber) return;
      setUsage(next);
      setError('');
    } catch (reason) {
      if (disposed || number !== requestNumber) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    }
    setNow(Date.now());
  };

  onMount(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), refreshInterval);
    onCleanup(() => {
      disposed = true;
      window.clearInterval(timer);
    });
  });

  // A finished run has just logged its turn: ask again so the figures include it.
  createEffect(on(
    () => viewState.runStates[props.chatId]?.state || 'idle',
    (state, previous) => {
      if (previous && previous !== 'idle' && state === 'idle') void refresh();
    },
  ));

  const hasUsage = () => (usage()?.totals.turns ?? 0) > 0;
  const showModels = () => (usage()?.models.length ?? 0) > 1;

  return (
    <div class="chat-summary">
      <h3 class="chat-summary-title type-label">Chat summary</h3>
      <Show
        when={usage()}
        fallback={
          <Show when={!error()} fallback={<p class="chat-summary-quiet type-caption">{error()}</p>}>
            <div class="chat-summary-loading">
              <Loader id="sift" size={14} />
            </div>
          </Show>
        }
      >
        {current => (
          <Show when={hasUsage()} fallback={<p class="chat-summary-quiet type-body">No usage yet</p>}>
            <ContextSection usage={current()} chatId={props.chatId} />
            <TokensSection usage={current()} />
            <Show when={current().kinds.some(kind => kind.total > 0)}>
              <SourceSection usage={current()} />
            </Show>
            <Show when={showModels()}>
              <ModelSection usage={current()} />
            </Show>
            <FooterMeta usage={current()} now={now()} />
            <Show when={error()}>
              <p class="chat-summary-quiet type-caption">{error()}</p>
            </Show>
          </Show>
        )}
      </Show>
    </div>
  );
}
