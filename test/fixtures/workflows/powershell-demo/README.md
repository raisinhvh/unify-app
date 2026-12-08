# powershell-demo

Small demo workflow for the Windows PowerShell helpers (`UnifyWorkflow.psm1`). It
writes placeholder PNGs into the run folder and sends every card element: text, steps
with sub-steps, progress, a segmented bar, items, chart, preview, gallery, candidates,
compare, stats, notice, table, properties, code, files and a row.

Helpers are module-qualified (`UnifyWorkflow\Steps`, `UnifyWorkflow\set`) because
PowerShell already owns names such as `set` and `compare`.

Run it from the Workflows screen, or from an agent with
`run_workflow { path: "test/fixtures/workflows/powershell-demo" }`.

Inputs: `title` (string, default "PowerShell demo") and `frames` (integer, 1-3,
default 3). The whole run takes well under two seconds. Outputs stay in `run_dir()`.
