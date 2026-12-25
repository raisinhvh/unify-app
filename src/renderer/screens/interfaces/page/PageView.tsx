/**
 * One interface, open: the header, its filters, its notices and its blocks. An interface without a page shows its
 * controls as one list under the same header. Header and filters stay put; the rest scrolls. Styles: page.css.
 *
 * Mount it once per interface (InterfacesPane.tsx keys it): the page model belongs to it and runs the page's automatic
 * refreshes until it unmounts.
 */
import { createMemo, createSignal, Show, type JSX } from 'solid-js';
import { post } from '../../../bridge';
import { Button } from '../../../components';
import { Collapse } from '../../../motion';
import type { ProjectInterface } from '../../../protocol';
import { interfaceAction, relativeToProject } from '../state';
import { BlockGrid } from './BlockGrid';
import { InterfaceControlList, shownControls } from './blocks/ControlsBlock';
import { createPageModel, type PageModel } from './model';
import { PageFilters } from './PageFilters';
import { PageHeader, type PagePlace } from './PageHeader';
import { PageNotices } from './PageNotices';
import './page.css';

/** Definition file → value file, each ellipsized at its start. */
function FilesCaption(props: { model: PageModel }): JSX.Element {
  const item = () => props.model.item();
  const short = (file: string) => relativeToProject(props.model.project(), file);
  const title = () => {
    const value = item().apply.file;
    return value ? `${item().definitionFile}\n→ ${value}` : item().definitionFile;
  };
  return (
    <div class="interface-files type-caption" title={title()}>
      <span class="interface-path">
        <bdi class="interface-path-text">{short(item().definitionFile)}</bdi>
      </span>
      <Show when={item().apply.file}>
        {file => (
          <>
            <span class="interface-files-arrow" aria-hidden="true">→</span>
            <span class="interface-path">
              <bdi class="interface-path-text">{short(file())}</bdi>
            </span>
          </>
        )}
      </Show>
    </div>
  );
}

/** An interface that only has controls. */
function ControlsPage(props: { model: PageModel; onReset: () => void; open: (line: number) => void }): JSX.Element {
  const item = () => props.model.item();
  const issuesFor = (controlId: string) => (item().issues ?? []).filter(issue => issue.controlId === controlId);
  const applyCaption = () => {
    const apply = item().applyState;
    const tool = item().apply.tool;
    if (!apply || !tool) {
      return undefined;
    }
    if (apply.state === 'applying') {
      return `Applying via ${tool}…`;
    }
    return apply.state === 'idle' && apply.appliedAt ? `Live via ${tool}` : undefined;
  };
  return (
    <div class="page-controls">
      <Show when={item().controls.length}>
        <InterfaceControlList
          editor={props.model.controls}
          controls={item().controls}
          issuesFor={issuesFor}
          open={props.open}
        />
        <div class="page-controls-actions">
          <Button
            variant="secondary"
            disabled={!props.model.editable() || props.model.controls.changedCount() === 0}
            onClick={() => props.onReset()}
          >
            Reset
          </Button>
          <Show when={applyCaption()}>
            {caption => <span class="tuning-apply type-caption">{caption()}</span>}
          </Show>
        </div>
      </Show>
      <FilesCaption model={props.model} />
    </div>
  );
}

export function PageView(props: {
  project: string;
  item: ProjectInterface;
  /** Every interface of the project. */
  all: ProjectInterface[];
  elsewhere: PagePlace[];
  onBack: () => void;
  onOpen: (interfaceId: string) => void;
}): JSX.Element {
  const model = createPageModel(() => props.project, () => props.item);
  const [confirming, setConfirming] = createSignal(false);
  const item = () => props.item;
  const hasPage = createMemo(() => props.item.page !== undefined);
  const openLine = (line: number) => post({ type: 'openFile', path: item().definitionFile, line });

  /** Issues that no block and no control on screen can show. */
  const otherIssues = createMemo(() => {
    const page = model.page();
    const blocks = new Set(page.blocks.map(block => block.id));
    const visible = hasPage()
      ? page.blocks.flatMap(block => (block.type === 'controls' ? shownControls(block, page, item().controls) : []))
      : item().controls;
    const controls = new Set(visible.map(control => control.id));
    return (item().issues ?? []).filter(issue => {
      const atControl = issue.controlId !== undefined && controls.has(issue.controlId);
      const atBlock = issue.blockId !== undefined && blocks.has(issue.blockId);
      return !atControl && !atBlock;
    });
  });

  const reset = () => {
    model.controls.flush();
    model.controls.clearLocal();
    interfaceAction(props.project, item().interfaceId, 'reset');
  };
  const remove = () => {
    model.controls.flush();
    setConfirming(false);
    interfaceAction(props.project, item().interfaceId, 'delete');
  };

  return (
    <div class="page-view" data-interface={item().interfaceId}>
      <PageHeader
        model={model}
        all={props.all}
        elsewhere={props.elsewhere}
        onBack={props.onBack}
        onOpen={props.onOpen}
        onReset={reset}
        onDelete={() => setConfirming(true)}
      />
      <Collapse open={confirming()} class="page-fixed">
        <div class="interface-confirm-space">
          <div class="interface-confirm">
            <span class="interface-confirm-text type-body">Delete this interface? Its value file stays in the project.</span>
            <div class="interface-confirm-actions">
              <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
              <Button variant="secondary" class="interface-delete" onClick={remove}>Delete</Button>
            </div>
          </div>
        </div>
      </Collapse>
      <PageFilters model={model} />
      <div class="page-scroll">
        <Show when={item().description}>
          <p class="page-description type-body">{item().description}</p>
        </Show>
        <PageNotices model={model} issues={otherIssues()} open={openLine} />
        <Show
          when={hasPage()}
          fallback={<ControlsPage model={model} onReset={reset} open={openLine} />}
        >
          <BlockGrid model={model} />
        </Show>
      </div>
    </div>
  );
}
