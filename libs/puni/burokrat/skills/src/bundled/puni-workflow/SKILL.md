---
name: puni-workflow
description: Use when asked to run, continue or finish a PUNI workflow in a PUNI-governed repository, or when another PUNI skill says to drive one.
puni-doc-type: product
---

# PUNI workflow

A workflow holds the steps and their order; you drive it. Run from the governed system-state
checkout. `puni workflow list` names the workflows and `puni workflow list --json` their inputs.

## Run

Keep the run's state file outside the checkout, in a private temporary directory, for the whole
run. Start with `puni workflow run NAME --state STATE --input NAME=VALUE`, one `--input` per input
the workflow lists. Every step prints the run's answer as JSON.

- **`done`.** Report the outputs the user asked for. The run is over.
- **`needs_agent`.** Each ticket in `tasks` names a `task`, its `instructions`, its `input` and its
  `replySchema`. Do what the instructions say with that input; they are the whole prompt for the
  step, and they say when to hand the work to a fresh agent. Save the reply as JSON meeting the
  schema and run `puni workflow submit --state STATE --task TASK --result REPLY`. A `refused`
  entry in the answer names a reply that was not accepted and why: correct it and submit again.
- **`failed`.** A task of the run failed; `reason` says why. Fix what it names when you can, then
  run `puni workflow next --state STATE` to try it again. Otherwise report the reason and the
  state path.

`puni workflow next --state STATE` answers where a run stands without changing it unless a task
is ready to run, so use it to resume a run in a new session. Exit 1 marks a refused reply or a
failed task; exit 2 a refused command line or step, printed as one `error:` line; report those
as printed.
