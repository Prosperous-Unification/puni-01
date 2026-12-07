---
puni-doc-type: wiki-page
title: Points
read-when: building a workflow that finds, ranks or resolves points, such as a review or a stress test
---

# Points

A [`PuniWorkflowPoint`](../../libs/puni/shared/points/src/point.ts#PuniWorkflowPoint) is one thing that needs a resolution: a
bug, an improvement, a decision or a question. Points come in a list about one subject: code, a
document or a goal. A review's findings and the stress test of a plan are both lists of points.

Deciding is not doing. A resolution says what was decided. A verification says whether the change is
there.

## The steps

Each step is a node a workflow adds to its own graph, so it can leave out the ones it does not need.

- **find, merge, score, settle**:
  [`findingTasks`](../../libs/puni/workflow/builtins/src/point-tasks.ts#findingTasks). Fresh agents find points
  without seeing each other's, and another agent scores them. The rules in
  [`settledPoints`](../../libs/puni/shared/points/src/resolving.ts#settledPoints) settle the small and safe ones.
- **resolve**: [`resolveTask`](../../libs/puni/workflow/builtins/src/point-tasks.ts#resolveTask). The owner decides
  the rest. A workflow with a review of its own, as `plan` has, asks there instead.
- **verify**: [`verifyTask`](../../libs/puni/workflow/builtins/src/point-tasks.ts#verifyTask). After the workflow
  has made the decided changes, a fresh agent looks for each.

What a step makes of a reply is in [`PuniWorkflowPointProgress`](../../libs/puni/shared/points/src/steps.ts#PuniWorkflowPointProgress)
and the functions beside it, which the workflows share.

## Confidence

Plans, questions and points are weighed by the same formulas, in
[`weighing.ts`](../../libs/puni/shared/points/src/weighing.ts). Who may score what another wrote is
[`scorerProblem`](../../libs/puni/shared/points/src/scorer.ts#scorerProblem).

A point's confidence is the chance that its owner picks the option it recommends. Findings keep
it: a finding in a review record has a `confidence`, and the stress test's report shows it next to
the recommended option.

A point may rest on others: see [decision graphs](decision-graphs.md).

## Review

The `review` workflow ([`reviewWorkflow`](../../libs/puni/workflow/builtins/src/review.ts#reviewWorkflow)) runs the steps
once on a subject. It judges the subject by a template or by the criteria in a request file. It
files a review record, or nothing with `save=off`. The template `stress` holds the criteria of a
plan's stress test. It is for a goal or a plan, never code, and its run files a research record.
A team replaces it with a version 2 of its own, which
[`createReviewTemplates`](../../libs/puni/shared/records/src/review-templates.resource.ts#createReviewTemplates)
then loads instead.

## A workflow of points

1. Spread [`pointChannels`](../../libs/puni/workflow/builtins/src/point-tasks.ts#pointChannels) into the workflow's state.
2. Give [`findingTasks`](../../libs/puni/workflow/builtins/src/point-tasks.ts#findingTasks) the subject, the criteria, the most runs and where to go when nothing is found.
3. Draw the edge out of `settle`: to `resolve`, to the step that makes changes, or to the end.
4. File the points where the workflow's record belongs.

A failed rule of the gate is not a point. It has one answer: fix it.
