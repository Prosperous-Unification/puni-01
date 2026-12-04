---
puni-doc-type: wiki-page
title: Workflows and the WBS
read-when: making a workflow do a work item type's steps, or reading a run into a work breakdown structure
---

# Workflows and the WBS

A workflow can be the step model of a work item type in the platform's work breakdown structure
(WBS). puni keeps its own run state, prints it as JSON in the platform's terms, and posts it to
the run's work item through a WBS server's MCP endpoint, the platform's only door for machines,
with `puni workflow sync`.

## What maps to what

| Workflow                                                                                          | WBS                                                |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| A task with a [`TaskStep`](../../libs/puni/shared/workflow/src/contract.ts#TaskStep)              | A catalogue step, by its step code                 |
| A task without one                                                                                | Nothing: the workflow's own plumbing               |
| The `after` of a [`DescribedStep`](../../libs/puni/shared/workflow/src/contract.ts#DescribedStep) | The step graph's workflow edges                    |
| [`RunSubject`](../../libs/puni/shared/workflow/src/contract.ts#RunSubject)                        | The project revision and leaf work item a run does |
| `runId`                                                                                           | A workflow run's identity                          |
| The subject's work item and a step's code                                                         | A step node                                        |
| [`TaskAttempt`](../../libs/puni/shared/workflow/src/contract.ts#TaskAttempt)                      | An attempt at that step node                       |
| [`TaskPerformer`](../../libs/puni/shared/workflow/src/contract.ts#TaskPerformer) `person`         | A human activity class                             |

An attempt outcome of `succeeded` or `continued` (one round of a task handed out again) is the
platform's `succeeded`, and `failed` its `failed`. A `blocked` attempt is a step blockage, which
the platform keeps apart from attempt outcomes.

A [`TaskReading`](../../libs/puni/shared/workflow/src/contract.ts#TaskReading) names a node
reading in other words: `done` and `blocked` are the same; `in_progress` is in progress;
`ready` is the platform's waiting; `waiting` is its unknown, or blocked by proxy when a task it
needs is blocked; `failed` has no node reading of its own.

## The commands

- `puni workflow describe NAME` prints a
  [`WorkflowDescription`](../../libs/puni/shared/workflow/src/contract.ts#WorkflowDescription):
  tasks in order, steps with the steps they come after, the SHA-256 of each task's instructions,
  and a digest of all of it, read without running a task.
- `puni workflow match NAME --step-manifest FILE [--work-item-type ID]` prints a
  [`StepMatch`](../../libs/puni/shared/workflow/src/step-manifest.ts#StepMatch) of the
  workflow's steps against the step manifest the platform exports: the codes a leaf resolves
  that no task does, those a task does that it does not, and whether the steps chain in step
  order, the only step graph the platform holds. It exits 1 unless they match.
- `puni workflow run NAME --state FILE --project ID --project-revision N --work-package ID
--work-item ID` starts a run for a work item.
- `puni workflow sync --state FILE --wbs-mcp-url URL` posts to the work package what the run's
  step tasks did since the last sync, as
  [`planWbsSync`](../../libs/puni/shared/workflow/src/wbs-sync.ts#planWbsSync) says. It signs in
  with the API key of an agent person, read from `PUNI_WBS_API_KEY`; the platform numbers and
  admits each attempt.
- `puni workflow status --state FILE` prints a
  [`WorkflowRunReport`](../../libs/puni/shared/workflow/src/contract.ts#WorkflowRunReport): the
  run's id, subject and definition digest, and each task's reading and attempts. It changes
  nothing, so it may be polled.
- `puni workflow cancel --state FILE --reason TEXT` ends a run for good. Its open attempts end
  cancelled, its running agents are stopped, and a worktree it worked in is removed with its
  branch and the commits on it. Every later step, reply and sync is refused; `status` still
  answers.

A run task that waits on someone outside the run calls
[`blockTask`](../../libs/puni/shared/workflow/src/failures.ts#blockTask) instead of throwing.
