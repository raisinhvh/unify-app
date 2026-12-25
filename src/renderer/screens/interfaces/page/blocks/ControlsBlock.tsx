/**
 * Controls of an interface: the same rows and editing as tuning panels (chats/TuningControlInput.tsx), with each
 * control's own issues right under its input. Every controls block of a page shares `model.controls`.
 *
 *   <ControlsBlock model={model} block={block} />                                    a block of a page
 *   <InterfaceControlList editor={editor} controls={...} issuesFor={...} open={...} />  an interface with only controls
 *   shownControls(block, page, controls)                                             which controls a block shows
 */
import type { InterfacePage } from '@engine/unify/interfacePage';
import { createMemo, For, Show, type JSX } from 'solid-js';
import { post } from '../../../../bridge';
import type { ControlsBlock as ControlsBlockData, InterfaceIssue, TuningControl } from '../../../../protocol';
import { TuningControlInput, type ControlEditor } from '../../../chats/TuningControlInput';
import { BlockNotice } from '../BlockNotice';
import { IssueList } from '../PageNotices';
import type { BlockProps } from './types';
import './controlsBlock.css';

/** The controls a block names, in its order; without names, every control that no other block names. */
export function shownControls(block: ControlsBlockData, page: InterfacePage, controls: TuningControl[]): TuningControl[] {
  if (block.controls) {
    return block.controls
      .map(id => controls.find(control => control.id === id))
      .filter((control): control is TuningControl => control !== undefined);
  }
  const named = new Set(page.blocks.flatMap(other => (other.type === 'controls' ? other.controls ?? [] : [])));
  return controls.filter(control => !named.has(control.id));
}

function sameDefinition(first: TuningControl, second: TuningControl): boolean {
  return JSON.stringify({ ...first, value: null }) === JSON.stringify({ ...second, value: null });
}

export function InterfaceControlList(props: {
  editor: ControlEditor;
  controls: TuningControl[];
  issuesFor: (controlId: string) => InterfaceIssue[];
  open: (line: number) => void;
}): JSX.Element {
  /**
   * Every answer of the engine brings new control objects. A row keeps its first object while only the value changes,
   * so its input (and the focus in it) stays; the value itself always comes from the newest object.
   */
  const rows = createMemo<TuningControl[]>(before => props.controls.map(control => {
    const known = before.find(row => row.id === control.id);
    return known && sameDefinition(known, control) ? known : control;
  }), []);
  const valueOf = (row: TuningControl) => (
    props.editor.valueOf(props.controls.find(control => control.id === row.id) ?? row)
  );
  const editor: ControlEditor = { ...props.editor, valueOf };
  const groupNames = createMemo(() => [...new Set(rows().map(row => row.group))]);
  return (
    <div class="interface-controls">
      <For each={groupNames()}>
        {name => (
          <section class="tuning-group">
            <Show when={name}>
              <div class="tuning-group-name type-caption">{name}</div>
            </Show>
            <For each={rows().filter(row => row.group === name)}>
              {control => (
                <div class="interface-control">
                  <div
                    class="tuning-control"
                    classList={{ changed: valueOf(control) !== control.initial }}
                  >
                    <div class="tuning-label">
                      <span class="tuning-label-text">{control.label}</span>
                      <Show when={control.description}>
                        <span class="tuning-control-description">{control.description}</span>
                      </Show>
                    </div>
                    <div class="tuning-input">
                      <TuningControlInput control={control} editor={editor} />
                    </div>
                  </div>
                  <IssueList
                    issues={props.issuesFor(control.id)}
                    open={props.open}
                    space="interface-control-issues"
                  />
                </div>
              )}
            </For>
          </section>
        )}
      </For>
    </div>
  );
}

export function ControlsBlock(props: BlockProps<ControlsBlockData>): JSX.Element {
  const item = () => props.model.item();
  const controls = createMemo(() => shownControls(props.block, props.model.page(), item().controls));
  const issuesFor = (controlId: string) => (item().issues ?? []).filter(issue => issue.controlId === controlId);
  const open = (line: number) => post({ type: 'openFile', path: item().definitionFile, line });
  return (
    <div class="controls-block">
      <Show when={controls().length} fallback={<BlockNotice text="No controls." />}>
        <InterfaceControlList
          editor={props.model.controls}
          controls={controls()}
          issuesFor={issuesFor}
          open={open}
        />
      </Show>
    </div>
  );
}
