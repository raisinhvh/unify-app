# bash-demo

Small demo workflow for the bash helpers (`unify-workflow.sh`, Git Bash on Windows).
It writes placeholder PNGs into the run folder and uses the `text`, `step`, `progress`
and `notice` helpers, plus raw `set` calls for preview, gallery, candidates, compare,
stats, table, properties, code, files and row.

Run it from the Workflows screen, or from an agent with
`run_workflow { path: "test/fixtures/workflows/bash-demo" }`.

Inputs: `title` (string, default "Bash demo") and `frames` (integer, 1-3, default 3).
The whole run takes well under two seconds. Outputs stay in `run_dir()`.
