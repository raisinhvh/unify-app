/**
 * Usage tab (C10): the desktop's combined usage (store/usage.ts, plan-weighted) as one stacked bar, then a card
 * per account with its bar, percent and reset time. Bars glide on springs, percents roll like the desktop's.
 */
import { Index, Show, type JSX } from 'solid-js';
import { Button, Icon, ProviderGlyph } from '../../renderer/components';
import { createSpring } from '../../renderer/motion';
import { RollingNumber } from '../../renderer/motion/organic';
import { viewState } from '../../renderer/store';
import { clampPercent, resetColor, resetIn, usageSummary, type UsageEntry } from '../../renderer/store/usage';
import { accountName, usageUpdatedAgo } from '../../renderer/screens/providers/adapter';
import { isOnline, sendPost } from '../bridge/connection';

function latestUpdate(): number | undefined {
  const times = Object.values(viewState.usage)
    .map(usage => usage.fetchedAt)
    .filter((time): time is number => typeof time === 'number' && time > 0);
  return times.length ? Math.max(...times) : undefined;
}

function UsageCard(props: { entry: UsageEntry }): JSX.Element {
  const entry = () => props.entry;
  const width = createSpring(() => clampPercent(entry().used), 'panel', { precision: 10 });
  const reset = () => entry().binding.resetsAt;
  const name = () => accountName(entry().account);
  return (
    <div class="usage-card">
      <div class="usage-card-head">
        <ProviderGlyph provider={entry().account.provider} size={16} />
        <span class="usage-card-name">
          {name().provider}
          <span class="muted">{name().label}</span>
        </span>
        <span class="usage-card-used type-mono">
          <RollingNumber value={`${Math.round(entry().used)}%`} data-motion="usage-used" />
        </span>
      </div>
      <span class="usage-bar" aria-hidden="true">
        <span class="usage-fill" style={{ width: `${clampPercent(width())}%`, background: entry().color }} />
      </span>
      <div class="usage-card-foot">
        <span>
          {entry().binding.label}
          <Show when={entry().plan}>{plan => <span class="muted"> on {plan().name}</span>}</Show>
        </span>
        <span style={{ color: reset() ? resetColor(reset()!) : undefined }}>
          {reset() ? `Resets in ${resetIn(reset()) || 'now'}` : ''}
        </span>
      </div>
    </div>
  );
}

export function UsageScreen(): JSX.Element {
  const updated = () => {
    const at = latestUpdate();
    return at ? `Updated ${usageUpdatedAgo(at)}` : '';
  };
  return (
    <div class="screen usage-screen">
      <header class="screen-header">
        <h1 class="screen-title">Usage</h1>
        <Button variant="text" icon="refresh" disabled={!isOnline()} onClick={() => sendPost({ type: 'refreshUsage' })}>
          Refresh
        </Button>
      </header>
      <Show
        when={usageSummary().entries.length > 0}
        fallback={
          <div class="empty-state">
            <Icon name="usage" size={24} />
            <span>No usage yet. Accounts added in Unify on your PC show here.</span>
          </div>
        }
      >
        <section class="companion-usage-total">
          <div class="companion-usage-total-head">
            <span>Combined</span>
            <span class="companion-usage-total-value type-mono">
              <RollingNumber value={`${usageSummary().combined}%`} data-motion="usage-share" />
            </span>
          </div>
          <div class="usage-stack" role="img" aria-label={`Combined usage ${usageSummary().combined}%`}>
            <Index each={usageSummary().entries}>
              {entry => {
                const width = createSpring(() => entry().width, 'panel', { precision: 10 });
                return (
                  <span
                    class="usage-stack-segment"
                    style={{ width: `max(0px, calc(${clampPercent(width())}% - 2px))`, background: entry().color }}
                  />
                );
              }}
            </Index>
          </div>
          <span class="section-meta">{updated()}</span>
        </section>
        <section class="list-section">
          <Index each={usageSummary().entries}>{entry => <UsageCard entry={entry()} />}</Index>
        </section>
      </Show>
    </div>
  );
}
