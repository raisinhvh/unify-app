/** Picks the component for one card element. Unknown types render nothing (newer engines, older renderer). */
import { Match, Switch, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { WorkflowCandidates } from './Candidates';
import { WorkflowChart } from './Chart';
import { WorkflowCode } from './Code';
import { WorkflowCompare } from './Compare';
import { WorkflowFiles } from './Files';
import { WorkflowGallery } from './Gallery';
import { WorkflowItems } from './Items';
import { WorkflowNotice } from './Notice';
import { WorkflowPreview } from './Preview';
import { WorkflowProgress } from './Progress';
import { WorkflowProperties } from './Properties';
import { WorkflowRow } from './Row';
import { WorkflowStats } from './Stats';
import { WorkflowSteps } from './Steps';
import { WorkflowTable } from './Table';
import { WorkflowText } from './Text';

type Of<T extends WorkflowElement['type']> = Extract<WorkflowElement, { type: T }>;

export function WorkflowElementView(props: { element: WorkflowElement; elapsed?: string }): JSX.Element {
  const is = <T extends WorkflowElement['type']>(type: T) => (props.element?.type === type ? (props.element as Of<T>) : undefined);
  return (
    <Switch>
      <Match when={is('steps')}>{element => <WorkflowSteps element={element()} />}</Match>
      <Match when={is('progress')}>{element => <WorkflowProgress element={element()} elapsed={props.elapsed} />}</Match>
      <Match when={is('text')}>{element => <WorkflowText element={element()} />}</Match>
      <Match when={is('preview')}>{element => <WorkflowPreview element={element()} />}</Match>
      <Match when={is('gallery')}>{element => <WorkflowGallery element={element()} />}</Match>
      <Match when={is('candidates')}>{element => <WorkflowCandidates element={element()} />}</Match>
      <Match when={is('compare')}>{element => <WorkflowCompare element={element()} />}</Match>
      <Match when={is('stats')}>{element => <WorkflowStats element={element()} />}</Match>
      <Match when={is('items')}>{element => <WorkflowItems element={element()} />}</Match>
      <Match when={is('chart')}>{element => <WorkflowChart element={element()} />}</Match>
      <Match when={is('notice')}>{element => <WorkflowNotice element={element()} />}</Match>
      <Match when={is('table')}>{element => <WorkflowTable element={element()} />}</Match>
      <Match when={is('properties')}>{element => <WorkflowProperties element={element()} />}</Match>
      <Match when={is('code')}>{element => <WorkflowCode element={element()} />}</Match>
      <Match when={is('files')}>{element => <WorkflowFiles element={element()} />}</Match>
      <Match when={is('row')}>{element => <WorkflowRow element={element()} elapsed={props.elapsed} />}</Match>
    </Switch>
  );
}
