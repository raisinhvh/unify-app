/** A check's recent runs: a strip of marks (oldest to newest) and a list whose rows open to files and output. */
import { createEffect, createSignal, For, Show, type JSX } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { CheckRunRecord, CheckSummary } from '@engine/checks/types';
import { Button, Icon } from '../../components';
import { Collapse } from '../../motion';
import { checkRuns, checksRevision } from './adapter';
import { ago, outcomeLabels } from './format';
import { StateIcon } from './StateIcon';

const shortList = 8;

const stoppedText: Record<NonNullable<CheckRunRecord['stopped']>, string> = {
  maxFixes: 'Unify stopped here: the agent had used up its tries.',
  sameFailure: 'Unify stopped here: the fix did not change the result.',
  knownFailure: 'Same failure as before, so the agent was not asked again.',
};

function duration(run: CheckRunRecord): string {
  const total = Math.max(0, Math.round((run.endedAt - run.startedAt) / 1000));
  if (total < 1) return 'under a second';
  if (total < 60) return `${total} s`;
  return `${Math.floor(total / 60)} min ${total % 60} s`;
}

function RunRow(props: { run: CheckRunRecord; open: boolean; onToggle: () => void }): JSX.Element {
  const who = () => props.run.chatName ?? 'Run by you';
  return (
    <li class="ck-run">
      <button type="button" class="ck-run-head" aria-expanded={props.open} onClick={() => props.onToggle()}>
        <StateIcon kind={props.run.outcome} size={12} />
        <span class="ck-run-outcome">{outcomeLabels[props.run.outcome]}</span>
        <span class="ck-run-chat" title={who()}>{who()}</span>
        <span class="ck-run-time">{ago(props.run.startedAt)}</span>
        <Icon name={props.open ? 'chevron' : 'chevronRight'} size={12} />
      </button>
      <Collapse open={props.open}>
        <div class="ck-run-body">
          <Show when={props.run.reason}>
            <p class="ck-run-note">The agent said: “{props.run.reason}”</p>
          </Show>
          <Show when={props.run.stopped}>
            <p class="ck-run-note">{stoppedText[props.run.stopped!]}</p>
          </Show>
          <Show when={props.run.outcome !== 'skipped'}>
            <p class="ck-run-meta">
              Took {duration(props.run)}
              <Show when={props.run.attempt > 0}>, after fix try {props.run.attempt}</Show>
              <Show when={props.run.exitCode}>, exit code {props.run.exitCode}</Show>
            </p>
          </Show>
          <Show when={props.run.files.length}>
            <ul class="ck-files">
              <For each={props.run.files}>{file => <li>{file}</li>}</For>
            </ul>
          </Show>
          <Show when={props.run.output}>
            <pre class="ck-output">{props.run.output}</pre>
          </Show>
        </div>
      </Collapse>
    </li>
  );
}

export function RunHistory(props: { item: CheckSummary }): JSX.Element {
  // A store keyed by run id, so a refetch keeps the open row and the scroll position.
  const [runs, setRuns] = createStore<{ list: CheckRunRecord[]; loaded: boolean }>({ list: [], loaded: false });
  const [openRun, setOpenRun] = createSignal<string>();
  const [showAll, setShowAll] = createSignal(false);
  let latest = 0;

  createEffect(() => {
    checksRevision();
    const current = ++latest;
    checkRuns(props.item.id)
      .then(list => {
        if (current !== latest) return;
        setRuns('list', reconcile([...list].sort((first, second) => second.startedAt - first.startedAt), { key: 'id' }));
        setRuns('loaded', true);
      })
      .catch(() => {
        if (current === latest) setRuns('loaded', true);
      });
  });

  const visible = () => (showAll() ? runs.list : runs.list.slice(0, shortList));
  const strip = () => runs.list.slice(0, 30).reverse();
  const openFromStrip = (id: string) => {
    if (runs.list.findIndex(run => run.id === id) >= shortList) setShowAll(true);
    setOpenRun(id);
  };

  return (
    <section class="wd-section">
      <h2 class="wd-section-title">Recent runs</h2>
      <Show
        when={runs.list.length}
        fallback={<p class="kd-muted ck-quiet">{runs.loaded ? props.item.state === 'needsApproval' ? 'It has not run yet.' : 'It has not run yet. Press Run now to try it.' : 'Loading…'}</p>}
      >
        <div class="ck-strip" role="group" aria-label="Latest runs, oldest first">
          <For each={strip()}>
            {run => (
              <button
                type="button"
                class={`ck-bar ck-bar-${run.outcome}`}
                classList={{ open: openRun() === run.id }}
                title={`${outcomeLabels[run.outcome]}, ${ago(run.startedAt)}`}
                aria-label={`${outcomeLabels[run.outcome]}, ${ago(run.startedAt)}`}
                onClick={() => openFromStrip(run.id)}
              />
            )}
          </For>
        </div>
        <ul class="ck-runs">
          <For each={visible()}>
            {run => <RunRow run={run} open={openRun() === run.id} onToggle={() => setOpenRun(openRun() === run.id ? undefined : run.id)} />}
          </For>
        </ul>
        <Show when={runs.list.length > shortList}>
          <Button variant="text" class="ck-more" onClick={() => setShowAll(!showAll())}>
            {showAll() ? 'Show fewer' : `Show all ${runs.list.length}`}
          </Button>
        </Show>
      </Show>
    </section>
  );
}
