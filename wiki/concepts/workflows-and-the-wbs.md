---
puni-doc-type: wiki-page
title: Workflows and the WBS
read-when: making a workflow do a work item type's steps, or reading a run into a work breakdown structure
---

# Workflows and the WBS

A workflow can be the step model of a work item type in the platform's work breakdown structure
(WBS). puni keeps its own run state; the platform reads it through the JSON that `puni workflow`
prints, and writes its own records from it. Neither side imports the other.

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
| [`TaskReading`](../../libs/puni/shared/workflow/src/contract.ts#TaskReading)                      | A node reading                                     |
| [`TaskPerformer`](../../libs/puni/shared/workflow/src/contract.ts#TaskPerformer) `person`         | A human activity class                             |

An attempt's outcome reads as an attempt outcome does: `succeeded` and `continued` (one round of
a task handed out again) are `succeeded`; `failed` is `failed`; `blocked` is `cancelled` with a
step blockage stating its reason, which the task's next successful attempt clears.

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
- `puni workflow run NAME --state FILE --project ID --project-revision N --work-item ID` starts
  a run for a work item.
- `puni workflow status --state FILE` prints a
  [`WorkflowRunReport`](../../libs/puni/shared/workflow/src/contract.ts#WorkflowRunReport): the
  run's id, subject and definition digest, and each task's reading and attempts. It changes
  nothing, so it may be polled.

A run task that waits on someone outside the run calls
[`blockTask`](../../libs/puni/shared/workflow/src/failures.ts#blockTask) instead of throwing.
