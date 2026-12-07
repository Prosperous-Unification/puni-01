---
puni-doc-type: wiki-page
title: Points
read-when: building a workflow that finds, ranks or resolves points, such as a review or a stress test
---

# Points

A [`PuniWorkflowPoint`](../../libs/puni/shared/points/src/point.ts#PuniWorkflowPoint) is one thing
that needs a resolution. Deciding is not doing: a resolution says what was decided, a verification
whether the change is there.

Each step is a node a workflow adds to its own graph, so it can leave out the ones it does not
need: [`findingTasks`](../../libs/puni/workflow/builtins/src/point-tasks.ts#findingTasks),
[`resolveTask`](../../libs/puni/workflow/builtins/src/point-tasks.ts#resolveTask) and
[`verifyTask`](../../libs/puni/workflow/builtins/src/point-tasks.ts#verifyTask). Points are weighed in
[`weighing.ts`](../../libs/puni/shared/points/src/weighing.ts) and may rest on each other: see
[decision graphs](decision-graphs.md). [`reviewWorkflow`](../../libs/puni/workflow/builtins/src/review.ts#reviewWorkflow)
runs the steps once on a subject.

## A workflow of points

1. Spread [`pointChannels`](../../libs/puni/workflow/builtins/src/point-tasks.ts#pointChannels) into the workflow's state.
2. Give [`findingTasks`](../../libs/puni/workflow/builtins/src/point-tasks.ts#findingTasks) the subject, the criteria, the most runs and where to go when nothing is found.
3. Draw the edge out of `settle`: to `resolve`, to the step that makes changes, or to the end.
4. File the points where the workflow's record belongs.

A failed rule of the gate is not a point. It has one answer: fix it.
