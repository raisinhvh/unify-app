import * as fs from 'node:fs';
import * as io from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { WorkflowReply, WorkflowRequest } from './types';

type StoreRequest = Extract<WorkflowRequest, { type: 'workflowList' | 'readWorkflowFile' | 'saveWorkflowFile' | 'createWorkflow' | 'removeWorkflow' | 'workflowRuns' }>;
import { createWorkflow, listRunRecords, listWorkflows, resolveWorkflow, workflowRoots } from './store';

const changed = new Set(['saveWorkflowFile', 'createWorkflow', 'removeWorkflow']);

/** Handle Workflows screen store requests; host-owned run actions pass through. */
export function handleWorkflowRequest(
  message: StoreRequest,
  reply: (response: WorkflowReply) => void,
  projectRoot?: string,
): boolean {
  if (!['workflowList', 'readWorkflowFile', 'saveWorkflowFile', 'createWorkflow', 'removeWorkflow', 'workflowRuns'].includes(message.type)) return false;
  const state = (): WorkflowReply => ({ type: 'workflowState', project: projectRoot, roots: workflowRoots(projectRoot), items: listWorkflows(projectRoot) });
  void (async () => {
  try {
    if (message.type === 'workflowList') {
      reply(state());
    } else if (message.type === 'createWorkflow') {
      const item = createWorkflow(message.scope, message.topic, message.name, message.runtime, projectRoot);
      reply({ type: 'workflowSaved', requestId: message.requestId, item });
    } else {
      const item = resolveWorkflow(message.id, projectRoot);
      if (!item) throw new Error('Workflow not found. Refresh the workflow list.');
      if (message.type === 'workflowRuns') {
        reply({ type: 'workflowRunList', requestId: message.requestId, id: item.id, runs: await listRunRecords(item.id, message.limit) });
      } else if (message.type === 'removeWorkflow') {
        await io.rm(item.path, { recursive: true });
        reply({ type: 'workflowRemoved', requestId: message.requestId, id: item.id });
      } else {
        const file = message.file;
        if (!file || isAbsolute(file) || file.split(/[\\/]/).includes('..') || /^[a-zA-Z]:/.test(file)) throw new Error('File must be relative to the workflow folder.');
        const target = resolve(item.path, file);
        const rel = relative(item.path, target);
        if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('File must stay inside the workflow folder.');
        // Symlinks in parent paths must not be used to leave the workflow folder.
        let parent = dirname(target);
        while (parent !== item.path && parent !== dirname(parent)) {
          if (fs.existsSync(parent) && await io.realpath(parent) !== resolve(parent)) throw new Error('Symlinked workflow paths are not editable.');
          parent = dirname(parent);
        }
        if (fs.existsSync(target) && await io.realpath(target) !== target) throw new Error('Symlinked workflow files are not editable.');
        if (message.type === 'readWorkflowFile') {
          reply({ type: 'workflowFileContent', requestId: message.requestId, id: item.id, file, content: await io.readFile(target, 'utf8') });
        } else {
          await io.mkdir(dirname(target), { recursive: true });
          await io.writeFile(target, message.content, 'utf8');
          const updated = resolveWorkflow(item.id, projectRoot);
          if (!updated) throw new Error('Workflow was saved but could not be found.');
          reply({ type: 'workflowSaved', requestId: message.requestId, item: updated });
        }
      }
    }
    if (changed.has(message.type)) reply(state());
  } catch (error) {
    reply({ type: 'workflowError', requestId: 'requestId' in message ? message.requestId : '', message: error instanceof Error ? error.message : String(error) });
  }
  })();
  return true;
}
