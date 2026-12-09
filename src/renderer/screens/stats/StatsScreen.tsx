/**
 * Stats: token usage from the engine's per-turn usage log (adapter.ts, @engine/unify/requests/stats).
 *
 *   header      title, "Since <first day>", the range picker (drives everything below the heatmap) and refresh
 *   KPI row     total and output tokens, turns, chats, most used model, active days + streak, busiest day
 *   Activity    53-week heatmap, a square per day coloured by tokens (Heatmap.tsx)
 *   Daily       stacked bars per day by model (DailyChart.tsx)
 *   Models, Token mix, By hour, By kind   (Breakdowns.tsx)
 *
 * Asks on mount, every 30 s while open, and on refresh. A reply equal to the last one is dropped, so a refresh
 * that finds nothing new changes nothing on screen (no replayed entrances).
 */
import { createMemo, createSignal, Match, onCleanup, onMount, Show, Switch, type JSX } from 'solid-js';
import type { UsageStats } from '@engine/unify/requests/stats';
import { actionLoader, Button, IconButton, Loader, Select, tooltip } from '../../components';
import { fetchUsageStats } from './adapter';
import { HourChart, KindList, ModelList, TokenMix } from './Breakdowns';
import { DailyChart } from './DailyChart';
import { currentStreak, denseDays, rangeLength, rangeOptions, summarize, type RangeId } from './derive';
import { compactNumber, exactNumber, longDate, parseDateKey, percent, shortDate, startOfToday } from './format';
import { Heatmap } from './Heatmap';
import { readPersisted, writePersisted } from '../../persist';
import './stats.css';

const refreshInterval = 30000;

/** "Dec 4" this year, "Dec 4, 2025" before; the year only when it adds something, so the tile value fits. */
function busiestLabel(date: Date, today: Date): string {
  return date.getFullYear() === today.getFullYear() ? shortDate(date) : longDate(date);
}

export function StatsScreen(): JSX.Element {
  const [stats, setStats] = createSignal<UsageStats>();
  const [error, setError] = createSignal<string>();
  const [loading, setLoading] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const [range, setRangeSignal] = createSignal<RangeId>(readPersisted<RangeId>('stats.range', '30'));
  let lastReply = '';
  let disposed = false;

  const setRange = (next: RangeId) => {
    setRangeSignal(next);
    writePersisted('stats.range', next);
  };

  const load = async () => {
    if (loading()) return;
    setLoading(true);
    try {
      const next = await fetchUsageStats();
      if (disposed) return;
      setError(undefined);
      setNow(Date.now());
      const serialized = JSON.stringify(next);
      if (serialized !== lastReply) {
        lastReply = serialized;
        setStats(next);
      }
    } catch (failure) {
      if (disposed) return;
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (!disposed) setLoading(false);
    }
  };

  onMount(() => {
    void load();
    const timer = window.setInterval(() => void load(), refreshInterval);
    onCleanup(() => {
      disposed = true;
      window.clearInterval(timer);
    });
  });

  /** Today's midnight; a new object only when the day changes, so the charts don't recompute every refresh. */
  const today = createMemo<Date>(previous => {
    const next = startOfToday(now());
    return previous && previous.getTime() === next.getTime() ? previous : next;
  });
  const hasUsage = () => (stats()?.days.length ?? 0) > 0;

  return (
    <div class="stats-screen">
      <div class="stats-column">
        <header class="stats-header">
          <div class="stats-heading">
            <h1 class="stats-title type-title">Stats</h1>
            <p class="stats-subtitle type-caption">
              <Show when={stats()?.firstAt} fallback="Token use across every chat and agent">
                Since {longDate(new Date(stats()!.firstAt!))}
              </Show>
            </p>
          </div>
          <Show when={hasUsage()}>
            <Select
              value={range()}
              options={rangeOptions}
              onChange={value => setRange(value as RangeId)}
              placement="bottom-end"
              class="stats-select"
              title="Range for the charts below the heatmap"
            />
          </Show>
          <IconButton
            icon="refresh"
            label="Refresh"
            class="stats-refresh"
            onClick={() => void load()}
          />
        </header>

        <Switch>
          <Match when={stats() && hasUsage()}>
            <StatsBody stats={stats()!} range={range()} today={today()} now={now()} />
          </Match>
          <Match when={stats()}>
            <div class="stats-state">
              <h2 class="stats-state-title type-heading">No usage recorded yet</h2>
              <p class="stats-state-copy type-body">Token use is logged for every agent turn.</p>
            </div>
          </Match>
          <Match when={error()}>
            <div class="stats-state">
              <h2 class="stats-state-title type-heading">Couldn't load usage</h2>
              <p class="stats-state-copy type-body">{error()}</p>
              <Button variant="secondary" icon="refresh" onClick={() => void load()}>
                Try again
              </Button>
            </div>
          </Match>
          <Match when={true}>
            <div class="stats-state stats-loading type-body">
              <Loader id={actionLoader.loading} size={14} />
              <span>Reading the usage log</span>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  );
}

function StatsBody(props: { stats: UsageStats; range: RangeId; today: Date; now: number }): JSX.Element {
  const length = createMemo(() => rangeLength(props.stats, props.range, props.today));
  const summary = createMemo(() => summarize(denseDays(props.stats, length(), props.today)));
  const rangeLabel = () => rangeOptions.find(option => option.value === props.range)?.label ?? '';
  const rangeCaption = () => (props.range === 'all' ? 'All time' : `Last ${rangeLabel()}`);
  const streak = createMemo(() => currentStreak(props.stats, props.today));
  const topModel = () => summary().models[0];

  return (
    <>
      <div class="stats-kpis">
        <Kpi
          label="Total tokens"
          value={compactNumber(summary().total)}
          detail={rangeCaption()}
          exact={`${exactNumber(summary().total)} tokens`}
        />
        <Kpi
          label="Output tokens"
          value={compactNumber(summary().output)}
          detail={rangeCaption()}
          exact={`${exactNumber(summary().output)} output tokens`}
        />
        <Kpi
          label="Turns"
          value={compactNumber(summary().turns)}
          detail={rangeCaption()}
          exact={`${exactNumber(summary().turns)} turns`}
        />
        <Kpi
          label="Chats"
          value={compactNumber(props.stats.totals.chats)}
          detail="All time"
          exact={`${exactNumber(props.stats.totals.chats)} chats`}
        />
        <Kpi
          label="Most used model"
          value={topModel()?.model ?? 'None'}
          detail={topModel() ? `${percent(topModel()!.total / Math.max(1, summary().total))} of tokens` : rangeCaption()}
          exact={topModel() ? `${exactNumber(topModel()!.total)} tokens` : undefined}
        />
        <Kpi
          label="Active days"
          value={String(summary().activeDays)}
          detail={streak() > 0 ? `${streak()} day streak` : 'No current streak'}
          exact={`${summary().activeDays} of ${length()} days had usage`}
        />
        <Kpi
          label="Busiest day"
          value={summary().busiest ? busiestLabel(parseDateKey(summary().busiest!.date), props.today) : 'None'}
          detail={summary().busiest ? `${compactNumber(summary().busiest!.total)} tokens` : rangeCaption()}
          exact={summary().busiest ? `${longDate(parseDateKey(summary().busiest!.date))}: ${exactNumber(summary().busiest!.total)} tokens, ${exactNumber(summary().busiest!.turns)} turns` : undefined}
        />
      </div>

      <Heatmap stats={props.stats} today={props.today} />

      <DailyChart stats={props.stats} today={props.today} range={props.range} />

      <ModelList stats={props.stats} now={props.now} />

      <div class="stats-pair">
        <TokenMix tokens={summary()} rangeLabel={rangeCaption()} />
        <div class="stats-stack">
          <HourChart hours={props.stats.hours} />
          <KindList stats={props.stats} />
        </div>
      </div>
    </>
  );
}

function Kpi(props: { label: string; value: string; detail: string; exact?: string }): JSX.Element {
  return (
    <div
      class="stats-kpi"
      ref={element => tooltip(element, () => <span>{props.exact ?? props.value}</span>, { rich: false })}
    >
      <span class="stats-kpi-label type-caption">{props.label}</span>
      <span class="stats-kpi-value stats-truncate">{props.value}</span>
      <span class="stats-kpi-detail type-caption stats-truncate">{props.detail}</span>
    </div>
  );
}
