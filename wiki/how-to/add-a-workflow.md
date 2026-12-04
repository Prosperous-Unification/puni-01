---
puni-doc-type: wiki-page
title: Adding a workflow
read-when: adding a workflow puni ships, or a task of one
---

# Adding a workflow

A workflow is a [`GraphWorkflow`](../../libs/puni/shared/workflow/src/graph-description.ts#GraphWorkflow):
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
   [`ReviewSdk`](../../libs/puni/workflow/builtins/src/review.ts#ReviewSdk) does.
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

A governed repository declares its own workflows in `puni-workflows/<name>.ts`, each exporting a
workflow by default as an object literal, directly or through a `const`, whose name, description
and inputs are literals. puni reads that much from the source without running it, and runs the
module only when a run of the workflow starts or goes on, or it is described.

- **Authoring.** A module imports what it builds with from `@puni-01/puni/workflow`, as
  [`package-workflow.ts`](../../apps/puni/cli/src/package-workflow.ts) lists it: the factories,
  puni's channels, the blocking call, the graph and routing values of LangGraph, and the types of
  a workflow and of the SDK. puni serves that
  module from its own copy, so the graph is one puni's LangGraph runs, even where the repository
  installs no package.
- **Listing.** `puni workflow list` shows them beside the workflows puni ships, and their tasks
  call the same SDK. Listing one runs none of its code.
- **Checking.** `burokrat check` refuses a file whose source declares no workflow puni can read
  (`workflows.valid`, from rules epoch 5), and runs none of its code. A graph puni cannot read is
  refused when a run of the workflow starts.
