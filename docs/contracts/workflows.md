# Workflows (shared contract)

Workflows are reusable scripts that agents write and run on their own. Each run shows a live card in the chat,
assembled only from a fixed kit of elements. Types: `src/engine/workflows/types.ts` (source of truth). Designs: Figma
page "Unify", frames 28 (Workflows tab), 28b (file open), 29 (element kit), 30 (cards in chat).

## Folders
- Global: `<vault>/workflows/` where `<vault>` is the global memory vault (`globalMemoryFolder(unifyHome())`, `~/.unify/memory`).
- Project: `<project>/.unify/memory/workflows/`.
- Inside a root, any depth of topic folders, then one folder per workflow: `workflows/blender/render-turntable/`.
  A folder is a workflow when it holds `workflow.json`; topic folders never do.
- A workflow folder: `workflow.json` (`WorkflowManifest`), the entry script, `README.md`, and any other files it needs.
- The Knowledge screen does not list anything under `workflows/`; the Workflows screen owns it.
- Agents browse these folders as ordinary files (there is no list tool) and edit them freely (memory write rules).
  Users edit them in the Workflows screen.

## Runs
- Run folder: `~/.unify/workflow-runs/<runId>/` (outputs, `log.txt`). History: `~/.unify/workflow-runs/history.jsonl`,
  one `WorkflowRunRecord` per line, appended on start and on finish (readers keep the last record per runId).
- cwd: the chat's project folder (the run folder when the chat has none).
- Environment: `UNIFY_WORKFLOW_RUN_ID`, `UNIFY_WORKFLOW_INPUTS` (JSON object, defaults applied, validated),
  `UNIFY_WORKFLOW_RUN_DIR`, `UNIFY_WORKFLOW_DIR` (the workflow folder), `UNIFY_PROJECT_DIR` (may be empty),
  `UNIFY_WORKFLOW_HELPERS` (helpers folder), and the helpers folder prepended to `PYTHONPATH`, `NODE_PATH` and
  `LUA_PATH`. Unbuffered output: `PYTHONUNBUFFERED=1`; `PYTHONDONTWRITEBYTECODE=1` (a `__pycache__` in the folder would change its hash) and
  `PYTHONIOENCODING=utf-8`.
- Commands by runtime (entry = absolute entry path):
  - python: `python -u <entry>` (Windows falls back to `py -3 -u`)
  - node: Unify's own Node (`process.execPath` with `ELECTRON_RUN_AS_NODE=1`, or `unify.runtime.nodePath`)
  - bash: `bash <entry>` (Git Bash on Windows)
  - powershell: `powershell -NoProfile -ExecutionPolicy Bypass -File <entry>` (`pwsh` when present)
  - luau: `lune run <entry>`
- Timeout: `timeoutMinutes` (default 60), then the process tree is killed and the run fails.
- Cancel kills the whole process tree (`taskkill /T /F` on Windows).
- After a restart, a saved card still `running` with no process becomes `cancelled`, summary "Unify closed during the run".

## Line protocol (script -> engine)
- stdout lines starting with `::unify::` carry one JSON `WorkflowScriptMessage`. Bad JSON or unknown ops go to
  the log as errors and never fail the run.
- Every other stdout line, and every stderr line (marked `error`), goes to the auto Log and `log.txt`.
- `set` replaces the element with that id (order = first set). Element paths (`src`, `before`, `after`, gallery and
  candidate `src`) are resolved against cwd and stored through the media store (`this.media.putFile`) into
  `SidebarMedia`; a missing file drops that item. Live previews are stored at most twice a second per element.
- The engine clamps everything to `WORKFLOW_LIMITS` before posting.
- `result` sets the run's summary and the agent's tool result. Without it: exit 0 is done, anything else failed with
  the last stderr line as the summary.

## Engine -> UI
- `{ type: 'workflowEvent', sessionId, run }`: the full `WorkflowRun` snapshot. The provider and the renderer store
  add `{ id: 'workflow:<runId>', kind: 'workflow', run }` to the chat's timeline or replace `run` on it. It persists
  with the timeline like every other item.
- At most 8 snapshots a second per run; state changes are posted at once.

## Agent tools (bridge tools: main agents and edit subagents)
- `run_workflow { path, inputs?, background? }`: runs it and returns `summary`, `outputs`, the run folder and the
  last 20 log lines when it fails. `background: true` returns the run id at once; the result reaches the agent
  as an inbox message (same path as background subagent results).
- `wait_for_workflows { ids?, any?, timeout_seconds? }`: waits for background runs (default: every unfinished
  background run the caller started) and returns their results. A finished run returns at once. While an agent
  waits on a run, its result is returned there instead of as an inbox message. Cancelling the turn ends the wait,
  not the runs.
- `cancel_workflow { runId }`.
- Scripts get `CLAUDE_CONFIG_DIR` set to the chat's Claude account folder (or the default Claude account), so
  Claude tooling and transcript reports inside a workflow see the same data as the chat.
- A run started by a chat is cancelled when that chat's turn is cancelled, unless it was a background run.

## Permission
A run is as powerful as a shell command, and agents can write workflows freely, so a run never bypasses the
agent's shell permission:
1. Read-only subagents cannot run workflows (error result).
2. Workflow hash = sha256 over every file in the folder except the top-level `README.md` and `.git` (sorted relative
   path + content). Dependency folders (`node_modules`, `__pycache__`) are included because their code runs
   implicitly; symlinks hash their target. A folder over 5000 files / 200 MB gets a one-off hash that is never
   trusted, so it always asks. Any edit changes it. If the files change while the approval prompt is open, the
   run is refused.
3. A trusted hash (`~/.unify/workflow-trust.json`, `{ "trusted": [{ "hash", "path", "trustedAt" }] }`) runs at once.
4. Otherwise it goes through `decideApproval(chat, actor, 'Run workflow <name>: <command line>', { tool: 'Bash',
   input: { command: <command line> } })`, so agents allowed to run commands run it without asking (Full, Most,
   Auto unless risky). When it asks, the card is titled "Run workflow <name>" and its "Always allow" trusts the
   hash instead of storing a command-prefix rule.
5. Card actions by the user (Re-run, Cancel) are the user's own action and need no approval, except that Re-run
   asks like rule 4 when the files no longer match the hash of the run being repeated (an agent edited them).

## Store API (`src/engine/workflows/store.ts`, no vscode import)
```ts
workflowRoots(projectRoot?: string): { scope: WorkflowScope; path: string }[]
listWorkflows(projectRoot?: string): WorkflowSummary[]
resolveWorkflow(pathOrId: string, projectRoot?: string): WorkflowSummary | undefined   // folder path (abs or relative) or id
validateInputs(manifest: WorkflowManifest, inputs: Record<string, unknown>): { values: Record<string, unknown> } | { error: string }
workflowHash(folder: string): string
isTrusted(hash: string): boolean
trustWorkflow(hash: string, folder: string): void
newRunDir(runId: string): string
appendRunRecord(record: WorkflowRunRecord): void
listRunRecords(workflowId?: string, limit?: number): WorkflowRunRecord[]   // newest first
createWorkflow(scope, topic, name, runtime, projectRoot?): WorkflowSummary  // writes workflow.json, entry stub, README.md
```

## Script helpers (`media/skills/unify-workflows/helpers/`, found through `UNIFY_WORKFLOW_HELPERS`)
One file per runtime: `unify_workflow.py`, `unify-workflow.js` (+ `.d.ts`), `unify-workflow.sh`,
`UnifyWorkflow.psm1`, `unify_workflow.luau`; `../SKILL.md` is the authoring guide agents read before writing a
workflow. Each helper sends whole elements and coalesces repeated sets of one id to at most 10 a second, flushing on
exit. Same API in every language (snake_case for Python/Luau/shell, camelCase for JS/PowerShell):
- `inputs()`, `run_dir()`, `set(id, element)`, `remove(id)`, `hide_log()`, `result(ok, summary, outputs?)`
- Stateful builders that resend their element on every change:
  - `Steps(id, labels)` with `start(i)`, `done(i, detail?)`, `fail(i, detail?)`, `skip(i)`, `sub(i, labels)` returning a child Steps
  - `Progress(id, label, max?)` with `update(value, rate?, eta?)`, `stage(index)` for segmented bars
  - `Items(id, names?)` with `add(name)`, `start(name)`, `progress(name, 0..1)`, `done(name, value?)`, `fail(name, value?)`
  - `Chart(id, label, series_names, unit?, target?)` with `add(series, y)`
  - One-call helpers `(id, ...)` for the rest: `text`, `preview`, `gallery`, `candidates`, `compare`, `stats`, `notice`,
    `table`, `properties`, `code`, `files`, `row`.
Shell helpers implement `set`, `remove`, `result`, `inputs` (JSON on stdout), `text`, `notice`, `progress` and `step`.

## Card (renderer)
Follows frame 29 exactly: header (workflow icon, name, status glyph and word, elapsed, chevron, overflow), elements in
order, the auto Log, then actions derived from state: running `Cancel`, `Open folder`; done and cancelled `Re-run`,
`Open folder`; failed `Re-run` (primary), `Open log`, `Open folder`. Every run is its own card; it folds only when the
user clicks the chevron. Padding 12, gap 10, body max height 420 then the body scrolls. Motion uses the renderer's
spring tokens (`motion/`).

## Workflows screen
Frames 28 and 28b: a tree of Global and This project roots with topic folders and workflows; a workflow page renders
the manifest (name, description, runtime, entry, toolpack, version, inputs table, steps, README); files open in the
editor view and save through `saveWorkflowFile`. Run hands the workflow to an agent (`askAgentToRunWorkflow`): the
prompt "Run the workflow at <path>." goes to the active chat or a new one; the agent works out the inputs.
