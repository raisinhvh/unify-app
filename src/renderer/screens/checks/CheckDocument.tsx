/**
 * One check's page, laid out like a workflow page (kd-* classes from knowledge.css).
 *
 *   top bar    scope / name, Run now (Stop while running), Edit, Delete (confirmed)
 *   page       what it does, state, what needs the user (allow, resume, broken file), command, when it runs,
 *              skips by agents, recent runs
 *   Details    where, folder, limits, author, history counts; moves under the page when narrow
 */
import { createSignal, For, Show, type JSX } from 'solid-js';
import { CHECK_LIMITS, type CheckDefinition, type CheckSummary } from '@engine/checks/types';
import { Button, Icon, IconButton } from '../../components';
import { Collapse } from '../../motion';
import { setEngineError } from '../../store';
import { ConfirmBar } from '../toolpacks/ConfirmBar';
import { approveCheck, cancelCheck, removeCheck, resumeCheck, runCheck, setCheckEnabled, showCheckFile, unskipCheck } from './adapter';
import { Entrance } from './Entrance';
import { ago, checkName, seconds, times, whenText } from './format';
import { RunHistory } from './RunHistory';
import { StateBadge } from './StateBadge';
import { openForm, scopeLabels, selectCheck } from './state';
import { StateIcon, type StateIconKind } from './StateIcon';

function DetailRow(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <div class="kd-detail">
      <span class="kd-detail-label">{props.label}</span>
      <div class="kd-detail-value">{props.children}</div>
    </div>
  );
}

function Notice(props: { open: boolean; kind: StateIconKind; title: string; tone?: 'warn' | 'error'; children: JSX.Element }): JSX.Element {
  return (
    <Collapse open={props.open}>
      <div class="ck-notice" classList={{ 'ck-notice-warn': props.tone === 'warn', 'ck-notice-error': props.tone === 'error' }}>
        <div class="ck-notice-head">
          <StateIcon kind={props.kind} />
          <h2>{props.title}</h2>
        </div>
        {props.children}
      </div>
    </Collapse>
  );
}

/** What the user has to do, if anything. */
function Notices(props: { item: CheckSummary }): JSX.Element {
  return (
    <>
      <Notice open={props.item.state === 'needsApproval'} kind="needsApproval" tone="warn" title="This check came from outside Unify">
        <p>
          Something other than Unify added or changed it, for example a downloaded project. It will run this command on
          your computer, so only allow it if you trust it.
        </p>
        <pre class="ck-command">{props.item.definition?.command}</pre>
        <Button variant="primary" onClick={() => approveCheck(props.item.id)}>Allow this check</Button>
      </Notice>
      <Notice open={props.item.state === 'paused'} kind="paused" tone="warn" title="Paused after repeated failures">
        <p>
          It failed {CHECK_LIMITS.pauseAfter} times in a row and the agent could not fix it, so Unify stopped running it.
          Resume when you want it to try again, or press Run now.
        </p>
        <Button variant="primary" onClick={() => resumeCheck(props.item.id)}>Resume</Button>
      </Notice>
      <Notice open={props.item.state === 'invalid'} kind="invalid" tone="error" title="Unify cannot read this file">
        <p>It will not run until the file is fixed. You can ask an agent to repair it.</p>
        <pre class="ck-command">{props.item.error}</pre>
        <Button variant="secondary" onClick={() => showCheckFile(props.item)}>Show the file</Button>
      </Notice>
      <Notice open={props.item.state === 'off'} kind="off" title="This check is off">
        <p>Agents are not held to it until you turn it back on.</p>
        <Button variant="secondary" onClick={() => setCheckEnabled(props.item.id, true)}>Turn on</Button>
      </Notice>
    </>
  );
}

function limitsText(definition: CheckDefinition): string {
  const fixes = definition.maxFixes ?? CHECK_LIMITS.maxFixes;
  return fixes ? `Sends the agent back at most ${times(fixes)}` : 'Never sends the agent back';
}

export function CheckPage(props: { item: CheckSummary }): JSX.Element {
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const definition = () => props.item.definition;
  const running = () => props.item.state === 'running';
  const blocked = () => props.item.state === 'needsApproval' || props.item.state === 'invalid';

  const remove = () => {
    setConfirmDelete(false);
    const name = checkName(props.item);
    removeCheck(props.item.id)
      .then(() => selectCheck(undefined))
      .catch(error => setEngineError(`Could not delete ${name}: ${error instanceof Error ? error.message : String(error)}`));
  };

  return (
    <Entrance class="kd-document wd-document ck-document">
      <header class="kd-topbar wd-topbar">
        <nav class="kd-crumbs type-label" aria-label="Location">
          <span class="kd-crumb ck-crumb-scope">{scopeLabels[props.item.scope]}</span>
          <span class="kd-crumb-sep ck-crumb-scope">/</span>
          <span class="kd-crumb current" title={checkName(props.item)}>{checkName(props.item)}</span>
        </nav>
        <Show when={!blocked()}>
          <Button
            variant={running() ? 'secondary' : 'primary'}
            icon={running() ? 'stop' : undefined}
            class="ck-run-button"
            onClick={() => (running() ? cancelCheck(props.item.id) : runCheck(props.item.id))}
          >
            {running() ? 'Stop' : 'Run now'}
          </Button>
        </Show>
        <Show when={definition()}>
          <IconButton icon="edit" label="Edit check" onClick={() => openForm(props.item.id)} />
        </Show>
        <IconButton icon="trash" label="Delete check" active={confirmDelete()} onClick={() => setConfirmDelete(!confirmDelete())} />
      </header>
      <ConfirmBar
        open={confirmDelete()}
        message={<>Delete <strong>{checkName(props.item)}</strong>? It will stop checking agents' work.</>}
        action="Delete"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={remove}
      />
      <div class="kd-scroll ck-scroll">
        <article class="kd-article wd-article ck-article">
          <h1 class="kd-title">{checkName(props.item)}</h1>
          <Show when={definition()?.description}>
            <p class="kd-description">{definition()!.description}</p>
          </Show>
          <div class="ck-status">
            <StateBadge item={props.item} />
            <Show when={running()}>
              <span class="ck-live" aria-hidden="true" />
            </Show>
          </div>
          <Notices item={props.item} />

          <Show when={definition()}>
            <section class="wd-section">
              <h2 class="wd-section-title">What it runs</h2>
              <pre class="ck-command">{definition()!.command}</pre>
            </section>
            <section class="wd-section">
              <h2 class="wd-section-title">When it runs</h2>
              <p class="ck-quiet">{whenText(definition()!.when)}, as an agent finishes its turn.</p>
              <ul class="ck-patterns">
                <For each={definition()!.when}>{pattern => <li>{pattern}</li>}</For>
              </ul>
              <Show when={definition()!.ignore?.length}>
                <p class="ck-quiet ck-ignore-label">Never for</p>
                <ul class="ck-patterns">
                  <For each={definition()!.ignore}>{pattern => <li>{pattern}</li>}</For>
                </ul>
              </Show>
            </section>
          </Show>

          <Show when={props.item.skippedChats.length}>
            <section class="wd-section">
              <h2 class="wd-section-title">Skipped by agents</h2>
              <ul class="ck-skips">
                <For each={props.item.skippedChats}>
                  {skip => (
                    <li>
                      <div class="ck-skip-text">
                        <span class="ck-skip-chat" title={skip.chatName}>{skip.chatName}</span>
                        <span class="ck-skip-reason">“{skip.reason}”</span>
                      </div>
                      <Button variant="secondary" onClick={() => unskipCheck(props.item.id, skip.chatId)}>Undo</Button>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </Show>

          <Show when={definition()}>
            <RunHistory item={props.item} />
          </Show>
        </article>

        <aside class="kd-details wd-details ck-details" aria-label="Details">
          <h2 class="kd-details-title">Details</h2>
          <DetailRow label="Where">{scopeLabels[props.item.scope]}</DetailRow>
          <Show when={definition()}>
            <DetailRow label="Folder">{definition()!.cwd || 'Project folder'}</DetailRow>
            <DetailRow label="Limits">{limitsText(definition()!)}</DetailRow>
            <DetailRow label="Time limit">{seconds(definition()!.timeoutSeconds ?? CHECK_LIMITS.timeoutSeconds)}</DetailRow>
          </Show>
          <DetailRow label="Written by">{props.item.createdBy ?? 'Unknown'}</DetailRow>
          <Show when={props.item.updatedAt}>
            <DetailRow label="Changed">{ago(props.item.updatedAt)}</DetailRow>
          </Show>
          <Show when={definition()}>
            <DetailRow label="History">
              <span>{props.item.counts.passed} passed</span>
              <span>{props.item.counts.fixed} fixed by an agent</span>
              <span>{props.item.counts.failed} failed</span>
              <span>{props.item.counts.skipped} skipped</span>
            </DetailRow>
          </Show>
          <button type="button" class="wd-file-link ck-file-link" title={props.item.path} onClick={() => showCheckFile(props.item)}>
            <Icon name="file" size={14} />
            <span>Show file</span>
          </button>
        </aside>
      </div>
    </Entrance>
  );
}
