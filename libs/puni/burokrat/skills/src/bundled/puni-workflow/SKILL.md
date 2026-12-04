---
name: puni-workflow
description: Use when asked to run, continue or finish a PUNI workflow in a PUNI-governed repository, or when another PUNI skill says to drive one.
puni-doc-type: product
---

# PUNI workflow

A workflow holds the steps and their order; you drive it. Run from the governed system-state
checkout. `puni workflow list` names the workflows and `puni workflow list --json` their inputs.

## Run

Keep the run's state file, STATE, for the whole run. For `plan` it is
`dash/runs/<UTC date>-plan-<UUID>.sqlite` in the records repository: make
that directory first when it is missing, and have git ignore it. For any other workflow it is in a
private temporary directory outside the checkout. The run's files are STATE and every file beside it
whose name starts with STATE's, such as `STATE.progress.jsonl`. When a
skill has you delete the run's files, delete all of them. Start with `puni workflow run NAME --state STATE --input NAME=VALUE`, one `--input` per input
the workflow lists; add `--project ID --project-revision N --work-package ID --work-item ID` when
the user names the WBS work item the run is for. Add `--profile NAME` when the user asks puni
to perform the run's agent tasks itself with one of the host's profiles, and `--profile-for
HINT=NAME` for a task hint they map. Without a profile every agent task is handed to you. Every
step prints the run's answer as JSON, with its `runId`.

- **`done`.** Report the outputs the user asked for. The run is over.
- **`needs_agent`.** Each ticket in `tasks` names a `task`, its `attempt`, its `pause`, its `performer`, its
  `instructions`, its `input` and its `replySchema`, with `refusal` when its last reply was refused
  and `workspace` when the run works in a directory of its own: do the work there. When the performer is `person`, show the
  user the instructions and input, help them write the reply, and ask them to submit it
  themselves with `PUNI_ACTOR_KIND=person` set: puni refuses a person's reply from an agent, and
  from anyone but the person the task was handed to. Otherwise do what the
  instructions say with that input; they are the whole prompt for the step, and they say when to
  hand the work to a fresh agent. Save the reply as JSON meeting the schema and run
  `puni workflow submit --state STATE --task TASK --attempt ATTEMPT --pause PAUSE --result REPLY`. A `refused`
  entry in the answer names a reply that was not accepted and why: correct it and submit again
  for the new attempt its ticket names.
- **`failed`.** A task of the run failed; `reason` says why. Fix what it names when you can, then
  run `puni workflow next --state STATE` to try it again. Otherwise report the reason and the
  state path.
- **Refused, since its workflow changed.** Finish the run with the puni that started it, or ask the
  user; leave its files as they are.
- **`blocked`.** A task waits on someone outside the run; `reason` says on what, and
  `impediment` names it when puni could not perform the task: a missing login, profile, adapter,
  agent command, secret or permission, a usage limit, or a round unfinished on another host.
  Report it to the user, and once they say it is cleared, run `puni workflow next --state STATE`;
  add `--profile NAME` to perform with another profile, or `--no-profile` to have every agent task
  handed to you instead. Other tasks may still be in `needs_agent` beside it.

For a run with a work item, run `puni workflow sync --state STATE --wbs-mcp-url URL` after each
step, with the user's WBS API key in `PUNI_WBS_API_KEY`; it posts what the WBS does not have yet.
`puni workflow status --state STATE` reports each task and its attempts without changing the
run; `puni workflow cancel --state STATE --reason WHY` ends a run for good when the user asks,
and removes its worktree and the commits on it; `STATE.progress.jsonl` holds a line for each thing a performed task's agent did, which you
can follow while a step runs; `puni workflow next --state STATE` resumes it in a new session, running any task that is
ready. Exit 1 marks a refused reply or a failed or blocked task; exit 2 a refused command line or
step, printed as one `error:` line; report those as printed.
