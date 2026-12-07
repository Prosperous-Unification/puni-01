---
puni-doc-type: wiki-page
title: Adding a workflow
read-when: adding a workflow puni ships, or a task of one
---

# Adding a workflow

A workflow is a [`PuniGraphWorkflow`](../../libs/puni/shared/workflow/src/graph-description.ts#PuniGraphWorkflow)
whose nodes come from the factories of
[`graph-tasks.ts`](../../libs/puni/shared/workflow/src/graph-tasks.ts), such as
[`createAgentTask`](../../libs/puni/shared/workflow/src/graph-tasks.ts#createAgentTask);
[`readGraphWorkflow`](../../libs/puni/shared/workflow/src/graph-description.ts#readGraphWorkflow)
refuses a graph puni cannot read. Copy
[`PuniReviewSdk`](../../libs/puni/workflow/builtins/src/review.ts#PuniReviewSdk) and its workflow.

1. `libs/puni/workflow/builtins/src/<name>.ts`: the workflow, typed over an interface naming only
   the part of the SDK it calls.
   - A task that waits on a person calls
     [`blockTask`](../../libs/puni/shared/workflow/src/failures.ts#blockTask).
   - A task that is a WBS step names it in `step`, as
     [workflows and the WBS](../concepts/workflows-and-the-wbs.md) says.
   - An agent task a person does says `performer: 'person'`.
2. `index.ts` of that library: export it.
3. `apps/puni/cli/src/composition.ts`: bind it in `catalogOf` with
   [`catalogGraphWorkflow`](../../libs/puni/shared/workflow/src/catalog.ts#catalogGraphWorkflow),
   and add its name to the list `workflow-commands.test.ts` pins.
4. A test that runs it through `puni workflow` in process, as `review-commands.test.ts` does for
   `review`.

## A repository's own workflow

A governed repository declares its own in `puni-workflows/<name>.ts`, importing from
`@puni-01/puni/workflow` as [`package-workflow.ts`](../../apps/puni/cli/src/package-workflow.ts)
lists it. `burokrat check` judges the file by the rule `workflows.valid`,
[`requireValidWorkflows`](../../libs/puni/burokrat/check/src/rules/workflows.rule.ts#requireValidWorkflows).
