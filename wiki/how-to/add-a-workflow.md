---
puni-doc-type: wiki-page
title: Adding a workflow
read-when: adding a workflow puni ships, or a task of one
---

# Adding a workflow

A workflow is a [`PuniGraphWorkflow`](../../libs/puni/shared/workflow/src/graph-description.ts#PuniGraphWorkflow):
a name, a description, inputs by name, and a `build` that makes a LangGraph `StateGraph` over the
`puni.*` SDK. Its state spreads [`puniChannels`](../../libs/puni/shared/workflow/src/graph-tasks.ts#puniChannels),
which hold the run's inputs as `puniInputs`, and adds a channel for each output. LangGraph refuses
a channel named like a node. Every node is made by a factory of
[`graph-tasks.ts`](../../libs/puni/shared/workflow/src/graph-tasks.ts):

- [`runTask`](../../libs/puni/shared/workflow/src/graph-tasks.ts#runTask) calls the SDK with the step's `env`.
- [`agentTask`](../../libs/puni/shared/workflow/src/graph-tasks.ts#agentTask) gives an agent or a person its instructions, input and reply schema, and judges
  the reply. A judge accepts the reply with a state update, refuses it with a reason, or asks
  again. The task routes itself with `then`, and takes no edge out. Pass the schema's type as the
  third type argument and the judge's reply has it. A run with a profile performs the
  task through the host's agent, and a run without one hands it out. The workflow never names an
  agent, a model or a credential; a task only pins `handOut` (never performed, as a sign-off) or
  `perform` (blocked in a run without a profile), and may give a `profileHint` the host maps.
- [`subgraphTask`](../../libs/puni/shared/workflow/src/graph-tasks.ts#subgraphTask) runs a graph of its own inside one node.

Edges and conditional edges are LangGraph's. A conditional edge declares the nodes it may go to.
The [engine](../../libs/puni/shared/workflow/src/graph-engine.feature.ts#createGraphWorkflowEngine)
runs it and records each task's attempts, and [`readGraphWorkflow`](../../libs/puni/shared/workflow/src/graph-description.ts#readGraphWorkflow) refuses a graph puni cannot read.

1. `libs/puni/workflow/builtins/src/<name>.ts`: the workflow, typed over an interface naming
   only the part of the SDK it calls, as
   [`PuniReviewSdk`](../../libs/puni/workflow/builtins/src/review.ts#PuniReviewSdk) does.
   - A task that throws fails its attempt, and `next` runs it again.
   - A task that waits on a person calls
     [`blockTask`](../../libs/puni/shared/workflow/src/failures.ts#blockTask).
   - A task that is a WBS step names it in `step`, as
     [workflows and the WBS](../concepts/workflows-and-the-wbs.md) says.
   - An agent task a person does says `performer: 'person'`.
2. `index.ts` of that library: export it.
3. `apps/puni/cli/src/composition.ts`: bind it in `catalogOf` with
   [`catalogGraphWorkflow`](../../libs/puni/shared/workflow/src/catalog.ts#catalogGraphWorkflow).
   The compiler checks the SDK has the shape the workflow names.
4. A test that runs it through `puni workflow` in process, as `review-commands.test.ts` does for
   `review`.

## A repository's own workflow

A governed repository declares its own workflows in `puni-workflows/<name>.ts`, each exporting
one by default as an object literal whose name, description and inputs are literals, which puni
reads without running the file. It runs the file only to start, continue or describe a run.

- **Authoring.** A module imports what it builds with from `@puni-01/puni/workflow`, as
  [`package-workflow.ts`](../../apps/puni/cli/src/package-workflow.ts) lists it. puni serves
  that module from its own copy, so the graph is one puni's LangGraph runs, even where the
  repository installs no package.
- **Listing.** `puni workflow list` shows them beside the workflows puni ships.
- **Checking.** `burokrat check` refuses a file that declares no workflow puni can read
  by the rule `workflows.valid`, [`requireValidWorkflows`](../../libs/puni/burokrat/check/src/rules/workflows.rule.ts#requireValidWorkflows).
  A graph puni cannot read is refused when its run starts.
