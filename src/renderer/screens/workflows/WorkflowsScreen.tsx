/**
 * Workflows route (Figma 28 · Workflows 353:7852, 28b · File open 353:8930): reusable scripts agents write and
 * run, as a tree of Global and This project workflows with a page per workflow.
 *
 * Exports the two halves separately, like Knowledge: `WorkflowsPanel` for the side-panel slot and
 * `WorkflowsContent` for the content card. `WorkflowsScreen` is the composite used when the screen owns both.
 */
import type { JSX } from 'solid-js';
import { WorkflowDocument } from './WorkflowDocument';
import { WorkflowsPanel } from './WorkflowsPanel';
import '../knowledge/knowledge.css';
import './workflows.css';

export { WorkflowsPanel } from './WorkflowsPanel';

/** The right-hand side: the open workflow or file. Fills its parent. */
export function WorkflowsContent(): JSX.Element {
  return (
    <main class="knowledge-main workflows-main">
      <WorkflowDocument />
    </main>
  );
}

export function WorkflowsScreen(): JSX.Element {
  return (
    <div class="knowledge-screen workflows-screen">
      <div class="knowledge-screen-panel">
        <WorkflowsPanel />
      </div>
      <WorkflowsContent />
    </div>
  );
}
