/**
 * Checks route: the automatic checks Unify runs when an agent finishes a turn. Built like Workflows: a list panel
 * and a page for the open check, or the form, or a short explanation.
 */
import { Match, Show, Switch, type JSX } from 'solid-js';
import { Button } from '../../components';
import { checkItems, checksLoaded } from './adapter';
import { CheckPage } from './CheckDocument';
import { CheckForm } from './CheckForm';
import { ChecksPanel } from './ChecksPanel';
import { Entrance } from './Entrance';
import { editing, openForm, selectedCheck, selectedId } from './state';
import { StateIcon } from './StateIcon';
import '../knowledge/knowledge.css';
import '../workflows/workflows.css';
import './checks.css';

function Empty(): JSX.Element {
  return (
    <Show when={checksLoaded()}>
      <Entrance class="kd-empty ck-empty">
        <StateIcon kind="passed" size={16} />
        <Show
          when={!checkItems().length}
          fallback={
            <>
              <h1 class="type-title">Nothing open</h1>
              <p class="kd-description">Pick a check on the left to see what it runs and how it has been doing.</p>
            </>
          }
        >
          <h1 class="type-title">No checks yet</h1>
          <p class="kd-description">
            A check is a command Unify runs by itself when an agent finishes changing your files. If it fails, the agent
            is sent back to fix the problem before telling you it is done.
          </p>
          <Button variant="primary" icon="plus" class="ck-empty-button" onClick={() => openForm()}>New check</Button>
          <p class="ck-tip">Agents can write checks too. Ask an agent: “add a check that runs selene on Luau files”.</p>
        </Show>
      </Entrance>
    </Show>
  );
}

function ChecksContent(): JSX.Element {
  return (
    <main class="knowledge-main checks-main">
      <Switch fallback={<Empty />}>
        <Match when={editing()} keyed>
          {form => <CheckForm item={checkItems().find(item => item.id === form.id)} />}
        </Match>
        <Match when={selectedCheck()}>
          {item => (
            // Keyed by id: another check starts fresh, updates to the same one flow in.
            <Show when={selectedId()} keyed>
              {(_id: string) => <CheckPage item={item()} />}
            </Show>
          )}
        </Match>
      </Switch>
    </main>
  );
}

export function ChecksScreen(): JSX.Element {
  return (
    <div class="knowledge-screen checks-screen">
      <div class="knowledge-screen-panel">
        <ChecksPanel />
      </div>
      <ChecksContent />
    </div>
  );
}
