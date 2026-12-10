---
name: unify-workflows
description: "Write, run or change a Unify workflow (workflow.json plus a script, run with run_workflow): manifest format, inputs, live card, and helper libraries for JS/TS, Python, Luau, PowerShell, sh. Use whenever a job repeats or the user mentions workflows."
---

# Writing a Unify Workflow

Prefer reusing an existing workflow; run it with `run_workflow`. With `background: true`, collect the result with
`wait_for_workflows` (or it arrives as a message). The helper libraries are in this skill's `helpers/` directory.

A workflow is a script Unify runs while a live card in the chat shows what it is doing.
The script prints one JSON line per card element; everything else is the auto Log.

`helpers/` is the helper kit. `workflow.json` tells Unify which runtime and entry to use.

## Where workflows live

- Global: `<global memory vault>/workflows/` (`~/.unify/memory/workflows/`).
- Project: `<project>/.unify/memory/workflows/`.
- Topic folders may nest, one folder per workflow: `workflows/blender/render-turntable/`.
  A folder is a workflow when it contains `workflow.json`.
- Workflow folder: `workflow.json`, the entry script, `README.md` (shown in the Workflows screen),
  and any assets. Relative paths in the script resolve from the chat's project folder.

## workflow.json

```json
{
  "name": "render-turntable",
  "description": "Render a turntable video from the selected object.",
  "runtime": "python",
  "entry": "main.py",
  "inputs": {
    "frames": { "type": "integer", "description": "Frames to render.", "default": 120 },
    "output": { "type": "path", "description": "Where to write the video.", "default": "turntable.mp4" },
    "engine": { "type": "enum", "description": "Render engine.", "options": ["EEVEE", "CYCLES"], "default": "EEVEE" }
  },
  "steps": ["Set up the scene", "Render frames", "Encode the video"],
  "toolpack": "blender",
  "version": 1,
  "timeoutMinutes": 30
}
```

- `name` is kebab-case and equal to the folder name. `entry` is relative to the folder.
- Runtimes: `python`, `node`, `bash`, `powershell`, `luau`.
- Input types: `string`, `path`, `number`, `integer`, `boolean`, `enum`; `required` when no default.
- `steps` is the pending plan shown before the script reports its own.
- `timeoutMinutes` defaults to 60; Unify kills the whole process tree after it.

## How inputs arrive

Inputs are validated, defaults applied, and passed as a JSON object:

```text
UNIFY_WORKFLOW_INPUTS={"frames":120,"engine":"EEVEE"}
```

Other environment variables: `UNIFY_WORKFLOW_RUN_ID`, `UNIFY_WORKFLOW_RUN_DIR`,
`UNIFY_WORKFLOW_DIR`, `UNIFY_PROJECT_DIR` (may be empty), `UNIFY_WORKFLOW_HELPERS`, and
`CLAUDE_CONFIG_DIR` (the chat's Claude account folder; read Claude transcripts from `$CLAUDE_CONFIG_DIR/projects`,
not `~/.claude`).
The helpers folder is on `PYTHONPATH`, `NODE_PATH` and `LUA_PATH`, and
`PYTHONUNBUFFERED=1`, `PYTHONDONTWRITEBYTECODE=1` and `PYTHONIOENCODING=utf-8` are set.

## Picking elements

Helpers never throw for bad UI input and never exit your script. They clamp to engine limits
(24 elements, 20 steps, 4 gallery items, 40 code lines, 200 queue items, ...).

| Job | Element | Why |
| --- | --- | --- |
| Fixed plan with a few phases | `Steps` | one row per phase, optional sub-steps |
| One long loop | `Progress` | one bar, `rate` and `eta` as meta text |
| Batch of named items | `Items` | per-item state plus "38 / 120 done · 2 failed" |
| Metrics over time | `Chart` | keeps the last 200 points per series |
| Generate and pick | `Candidates` | mark `candidate`, `best`, `rejected` |
| Before / after | `Compare` | slider or side-by-side |
| Waiting or rate limits | `Notice` | `waiting` tone with an optional countdown `until` |
| Live frames or video | `Preview` | `live: true` adds the Live chip |
| Several images | `Gallery` | up to 4 |
| Key numbers | `Stats` | value, delta, optional sparkline |
| Tabular detail | `Table` | up to 4 columns and 50 rows |
| Small facts | `Properties` | up to 12 copyable rows |
| A snippet or diff | `Code` | up to 40 lines |
| Output files | `Files` | engine fills sizes |
| Two small elements side by side | `Row` | only preview, compare, chart, stats, notice, text, properties, files |

Everything else (log lines) goes to the auto Log. `hide_log()` hides it, `show_log()` restores it.

## Keep runs re-runnable

- Write outputs under `run_dir()` (or a path input) and skip work that already exists.
- Use stable ids for elements; `set` replaces an element with the same id in place.
- Name output files from inputs, not from the clock, unless a timestamp is the point.
- Delete or overwrite partial outputs only after the new output is ready.
- When the work can run on the GPU (rendering, encoding, ML inference, image processing), prefer the GPU
  over the CPU (e.g. Cycles `GPU`, NVENC, CUDA), and fall back to the CPU only when no GPU is available.
- Always finish with `result`, even on failure:

```python
wf.result(True, "Rendered 120 frames in 42 s", {"video": output_path, "frames": 120})
wf.result(False, "Rendering failed: " + message)
```

A failure result should be one line. Without `result`, exit code 0 means done and
anything else fails with the last stderr line.

## Coalescing and flushing

Repeated updates of the same id are coalesced to at most 10 per second (latest wins).
`result()` flushes first. The helpers also flush on exit in Python and Node, on shell exit
for bash, and with a timer in Node/Luau where the runtime allows one. In PowerShell call
`Complete-UnifyWorkflow` at the end when the script has no `result()`.

## Complete examples

Python:

```python
import os, sys, time
sys.path.insert(0, os.environ["UNIFY_WORKFLOW_HELPERS"])
import unify_workflow as wf

args = wf.inputs()
out = os.path.join(wf.run_dir(), "out.txt")
steps = wf.Steps("steps", ["Load", "Work"])
steps.start(0)
time.sleep(0.1)
steps.done(0, "0.1 s")
steps.start(1)
bar = wf.Progress("progress", "Working", 10)
for index in range(10):
    bar.update(index + 1, rate="10/s", eta=f"{10 - index}s")
    time.sleep(0.01)
steps.done(1)
with open(out, "w", encoding="utf-8") as handle:
    handle.write("done\\n")
wf.result(True, "Wrote " + out, {"output": out})
```

Node:

```js
const fs = require('node:fs');
const path = require('node:path');
const wf = require('unify-workflow');

const args = wf.inputs();
const out = path.join(wf.runDir(), 'out.txt');
const steps = new wf.Steps('steps', ['Load', 'Work']);
steps.start(0);
steps.done(0, '0.1 s');
steps.start(1);
const bar = new wf.Progress('progress', 'Working', 10);
for (let index = 1; index <= 10; index += 1) {
  bar.update(index, '10/s', `${10 - index}s`);
}
steps.done(1);
fs.writeFileSync(out, 'done\n');
wf.result(true, `Wrote ${out}`, { output: out });
```

Bash (integers for `progress`):

```bash
source "$UNIFY_WORKFLOW_HELPERS/unify-workflow.sh"
run=$(run_dir)
step steps "Load" active
sleep 0.1
step steps "Load" done "0.1 s"
step steps "Work" active
for index in 1 2 3 4 5; do
    progress bar "Working" "$index" 5
    sleep 0.01
done
step steps "Work" done
printf 'done\n' > "$run/out.txt"
result true "Wrote $run/out.txt" "{\"output\":\"$run/out.txt\"}"
```

PowerShell (`set`, `compare` are module-qualified because PowerShell owns those names):

```powershell
Import-Module (Join-Path $env:UNIFY_WORKFLOW_HELPERS 'UnifyWorkflow.psm1') -Force
$out = Join-Path (UnifyWorkflow\run_dir) 'out.txt'
$steps = UnifyWorkflow\Steps -Id 'steps' -Labels @('Load', 'Work')
$steps.start(0)
Start-Sleep -Milliseconds 100
$steps.done(0, '0.1 s')
$steps.start(1)
$bar = UnifyWorkflow\Progress -Id 'progress' -Label 'Working' -Max 10
for ($index = 1; $index -le 10; $index += 1) {
    $bar.update($index, '10/s', "$(10 - $index)s")
    Start-Sleep -Milliseconds 10
}
$steps.done(1)
'done' | Set-Content -Path $out -Encoding UTF8
UnifyWorkflow\result -Ok $true -Summary "Wrote $out" -Outputs @{ output = $out }
```

Luau:

```luau
local process = require("@lune/process")
local fs = require("@lune/fs")
local wf = require(process.env.UNIFY_WORKFLOW_HELPERS .. "/unify_workflow")

local args = wf.inputs()
local out = wf.run_dir() .. "/out.txt"
local steps = wf.Steps("steps", { "Load", "Work" })
steps.start(0)
task.wait(0.1)
steps.done(0, "0.1 s")
steps.start(1)
local bar = wf.Progress("progress", "Working", 10)
for index = 1, 10 do
    bar.update(index, "10/s", tostring(11 - index) .. "s")
end
steps.done(1)
fs.writeFile(out, "done\n")
wf.result(true, "Wrote " .. out, { output = out })
```

## One-call helpers

Signatures are the same in every language, snake_case for Python/Luau/shell and camelCase
for JS/PowerShell. Element arguments follow the card fields:

```text
text(id, text)
preview(id, src, caption?, meta?, live?, liveLabel?)
gallery(id, srcs, captions?)
candidates(id, entries, label?)
compare(id, before, after, mode?, beforeLabel?, afterLabel?, caption?)
stats(id, entries)
notice(id, tone, text, until?)
table(id, columns, rows)
properties(id, entries)
code(id, text, path?, language?, diff?, additions?, deletions?)
files(id, entries)
row(id, leftElement, rightElement)
```

`entries` accept either plain values or objects: gallery items are paths, candidates accept
`{ src, score, state }`, stats `{ label, value, delta, tone, trend }`, properties
`{ key, value, copy }`, files `{ path, size }`, and table cells are strings or
`{ text, state }`. For `progress`, pass an array of labels as the third argument for a
segmented bar, then call `stage(index)`.

## Checklist

- [ ] `workflow.json` name equals the folder, entry exists, inputs documented.
- [ ] Elements chosen for the job; ids stable.
- [ ] Outputs under `run_dir()` or a path input; existing work skipped.
- [ ] `result` called with a one-line summary on success and failure.
- [ ] Tested by running it from the Workflows screen twice.
