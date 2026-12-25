/**
 * What a page has to say above its blocks, most important first: the file is broken, something could not be applied, a
 * workflow waits for the user's permission, data could not be read or is out of date, and issues of the definition
 * file that have no block or control on screen. Each notice reveals and collapses with its reason. Styles: page.css.
 *
 *   <IssueList issues={issues()} open={line => ...} space="class-with-the-padding" />   also used by blocks and controls
 */
import { For, Show, type JSX } from 'solid-js';
import { Button } from '../../../components';
import { AnimatedList, Collapse } from '../../../motion';
import type { InterfaceIssue, PageSource, SourceApproval } from '../../../protocol';
import type { PageModel } from './model';

export const staleInterfaceText = 'The file has errors; showing the last working version.';

function issueKey(issue: InterfaceIssue): string {
  const owner = issue.controlId ?? issue.blockId ?? issue.sourceId ?? issue.filterId ?? '';
  return `${issue.severity}:${issue.line}:${owner}:${issue.message}`;
}

/**
 * Issue rows that reveal and collapse as the file's problems come and go; the whole list (with the padding of its
 * `space` class) collapses when the last one leaves. Each row opens the file at its line.
 */
export function IssueList(props: { issues: InterfaceIssue[]; open: (line: number) => void; space: string }): JSX.Element {
  return (
    <Collapse open={props.issues.length > 0}>
      <div class={props.space}>
        <AnimatedList
          each={props.issues}
          key={issueKey}
          class="interface-issues"
          itemClass="interface-issue-item"
        >
          {issue => (
            <button
              type="button"
              class="interface-issue type-caption"
              classList={{
                error: issue().severity === 'error',
                warning: issue().severity === 'warning',
              }}
              title={`Open the file at line ${issue().line}`}
              onClick={() => props.open(issue().line)}
            >
              {`line ${issue().line}: ${issue().message}`}
            </button>
          )}
        </AnimatedList>
      </div>
    </Collapse>
  );
}

export function sourceName(source: PageSource): string {
  if (source.label) {
    return source.label;
  }
  return source.type === 'workflow' ? source.workflow : source.file;
}

/** One reason to show, whatever sources it comes from. */
interface SourceGroup {
  key: string;
  ids: string[];
  names: string[];
}

interface ApprovalGroup extends SourceGroup {
  approval: SourceApproval;
}

function addTo<Group extends SourceGroup>(groups: Group[], source: PageSource, group: Group): void {
  const existing = groups.find(candidate => candidate.key === group.key);
  if (existing) {
    existing.ids.push(source.id);
    existing.names.push(sourceName(source));
  } else {
    groups.push(group);
  }
}

function ApprovalNotice(props: { approval: SourceApproval; onAllow: () => void }): JSX.Element {
  return (
    <section class="page-notice page-approval" aria-label={`Allow ${props.approval.name}`}>
      <div class="page-approval-head">
        <p class="page-notice-text">
          <strong>{props.approval.name}</strong> wants to run on your computer to get this page's data.
        </p>
        <Button variant="primary" onClick={() => props.onAllow()}>Allow</Button>
      </div>
      <pre class="page-approval-command type-mono">{props.approval.command}</pre>
      <p class="page-approval-path type-caption" title={props.approval.path}>{`From ${props.approval.path}`}</p>
    </section>
  );
}

export function PageNotices(props: {
  model: PageModel;
  /** Issues without a block or a control on screen. */
  issues: InterfaceIssue[];
  open: (line: number) => void;
}): JSX.Element {
  const item = () => props.model.item();
  const applyError = () => (item().applyState?.state === 'error' ? item().applyState?.error : undefined);
  const lines = () => [item().problem, applyError()].filter((text): text is string => !!text);

  const approvals = () => {
    const groups: ApprovalGroup[] = [];
    for (const source of props.model.page().sources) {
      const state = props.model.source(source.id);
      if (state?.state === 'approval' && state.approval) {
        addTo(groups, source, {
          key: state.approval.hash,
          ids: [source.id],
          names: [sourceName(source)],
          approval: state.approval,
        });
      }
    }
    return groups;
  };

  const errors = () => {
    const groups: SourceGroup[] = [];
    for (const source of props.model.page().sources) {
      const state = props.model.source(source.id);
      if (state?.state === 'error') {
        addTo(groups, source, {
          key: state.error ?? 'It stopped without saying why.',
          ids: [source.id],
          names: [sourceName(source)],
        });
      }
    }
    return groups;
  };

  const workflows = () => props.model.page().sources.filter(source => source.type === 'workflow');
  const idle = (source: PageSource) => props.model.source(source.id)?.state === 'idle';
  const hasData = (source: PageSource) => props.model.source(source.id)?.data !== undefined;
  const never = () => {
    const all = workflows();
    return props.model.ready() && all.length > 0 && all.every(source => idle(source) && !hasData(source));
  };
  const outdated = () => workflows()
    .filter(source => idle(source) && hasData(source) && props.model.outOfDate(source.id))
    .map(source => source.id);

  return (
    <div class="page-notices">
      <Collapse open={item().stale === true}>
        <div class="page-notice-space">
          <p class="page-notice page-notice-text">{staleInterfaceText}</p>
        </div>
      </Collapse>
      <AnimatedList each={lines()} key={text => text} itemClass="page-notice-space">
        {text => <p class="page-notice page-notice-text error">{text()}</p>}
      </AnimatedList>
      <AnimatedList each={approvals()} key={group => group.key} itemClass="page-notice-space">
        {group => <ApprovalNotice approval={group().approval} onAllow={() => props.model.approve(group().ids[0])} />}
      </AnimatedList>
      <AnimatedList each={errors()} key={group => group.key} itemClass="page-notice-space">
        {group => (
          <div class="page-notice page-notice-row" role="alert">
            <div class="page-notice-text">
              <span>{`Could not update ${group().names.join(', ')}.`}</span>
              <For each={group().key.split('\n')}>{line => <span class="page-notice-detail">{line}</span>}</For>
            </div>
            <Button variant="secondary" onClick={() => props.model.refresh(group().ids)}>Try again</Button>
          </div>
        )}
      </AnimatedList>
      <Collapse open={never() || outdated().length > 0}>
        <div class="page-notice-space">
          <div class="page-notice page-notice-row">
            <Show
              when={outdated().length}
              fallback={
                <>
                  <span class="page-notice-text">This page has no data yet.</span>
                  <Button variant="secondary" onClick={() => props.model.refresh()}>Get data</Button>
                </>
              }
            >
              <span class="page-notice-text">The data is from before you changed the filters.</span>
              <Button variant="secondary" onClick={() => props.model.refresh(outdated())}>Update</Button>
            </Show>
          </div>
        </div>
      </Collapse>
      <IssueList issues={props.issues} open={props.open} space="page-notice-issues" />
    </div>
  );
}
