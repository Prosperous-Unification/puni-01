---
name: puni-workflow
description: Use when asked to run, continue or finish a PUNI workflow in a PUNI-governed repository, or when another PUNI skill says to drive one.
puni-doc-type: product
---

# PUNI workflow

A workflow holds the steps and their order; you drive it. `puni workflow list --json` names the
workflows and their inputs.

## Run

Keep the run's state file, STATE, for the whole run. For `plan` it is
`dash/runs/<UTC date>-plan-<UUID>.sqlite` in the records repository: make that directory when it
is missing, and have git ignore it. For any other workflow it is in a private temporary directory
outside the checkout. The run's files are STATE and every file beside it whose name starts with
STATE's; when a skill has you delete them, delete all of them.

Start with `puni workflow run NAME --state STATE`, then follow each answer:

- **`done`.** Report the outputs the user asked for.
- **`needs_agent`.** Work in the ticket's `workspace` when it names one. When the performer is
  `person`, show the user the ticket and let them reply themselves; never reply for them.
  Otherwise the ticket's instructions are the whole prompt for the step, including when to hand
  the work to a fresh agent. Submit with `puni workflow submit`.
- **`failed`.** Fix what `reason` names when you can and run `puni workflow next`; otherwise
  report the reason and the state path.
- **`blocked`.** Report the reason to the user; once they say it is cleared, run
  `puni workflow next`.

For a run with a work item, run `puni workflow sync` after each step. Run
`puni workflow cancel` only when the user asks.
