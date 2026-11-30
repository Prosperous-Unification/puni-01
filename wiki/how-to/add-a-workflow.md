---
puni-doc-type: wiki-page
title: Adding a workflow
read-when: adding a workflow puni ships, or a task of one
---

# Adding a workflow

A workflow is a [`WorkflowDefinition`](../../libs/puni/shared/workflow/src/contract.ts#WorkflowDefinition):
inputs by name, and tasks by id with the `needs` they wait for. A run task calls the `puni.*` SDK;
an agent task hands an agent its instructions, input and reply schema, and may judge the reply,
asking again for a loop of agent steps. The engine runs it, as its
[JSDoc](../../libs/puni/shared/workflow/src/workflow-engine.feature.ts#createWorkflowEngine) says.

1. `libs/puni/workflow/builtins/src/<name>.ts`: the definition, typed over an interface naming
   only the part of the SDK it calls, as
   [`InitRepoSdk`](../../libs/puni/workflow/builtins/src/init-repo.ts#InitRepoSdk) does. A task's
   output is JSON; a task that throws fails its run, which `next` retries, and one that waits
   on a person calls [`blockTask`](../../libs/puni/shared/workflow/src/failures.ts#blockTask). A task that is a WBS step names it in `step`, as
   [workflows and the WBS](../concepts/workflows-and-the-wbs.md) says; an agent task a person
   does says `performer: 'person'`.
2. `index.ts` of that library: export it.
3. `apps/puni/cli/src/composition.ts`: bind it in `catalogOf` with
   [`catalogWorkflow`](../../libs/puni/shared/workflow/src/catalog.ts#catalogWorkflow); the compiler
   checks the SDK has the shape the workflow names.
4. A test that runs it through `puni workflow` in process, as `workflow-commands.test.ts` does for
   `init-repo`.

## A repository's own workflow

A governed repository declares its own workflows in `puni-workflows/<name>.ts`, each exporting a
workflow by default; `puni workflow list` shows them beside those puni ships, its tasks calling
the same SDK, and `burokrat check` refuses a file that is not a valid workflow
(`workflows.valid`, from rules epoch 5). They are trusted as the repository's own code.
