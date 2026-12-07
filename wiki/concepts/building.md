---
puni-doc-type: wiki-page
title: Building a plan
read-when: building an accepted plan, changing how a leaf is taken or delivered, or reading a build report
---

# Building a plan

[`buildWorkflow`](../../libs/puni/workflow/builtins/src/build.ts#buildWorkflow) turns an accepted
form-2 plan into delivered work; the skill `puni-build` says how to run it, and
[`createBuildHost`](../../libs/puni/workflow/builtins/src/build-host.ts#createBuildHost) binds it to
the records repository, git and agent profiles. Each step's symbol:

- **claim**: [`claimOf`](../../libs/puni/shared/plan/src/build-report.ts#claimOf) and
  [`buildDigest`](../../libs/puni/shared/plan/src/build-report.ts#buildDigest).
- **leaves**: [`buildLeaves`](../../libs/puni/shared/plan/src/build-leaves.ts#buildLeaves) schedules them,
  [`takeLeaf`](../../libs/puni/shared/plan/src/leaf-take.ts#takeLeaf) takes or refuses each, rounds come
  from [`createRoundsTask`](../../libs/puni/shared/workflow/src/graph-rounds.ts#createRoundsTask), and
  [`createGitLeafBuilds`](../../libs/puni/shared/adapters/src/git-leaf-builds.repository.ts#createGitLeafBuilds)
  merges or pushes them.
- **review**: a separate `review` run, judged by
  [`judgeFinalReview`](../../libs/puni/shared/plan/src/final-review.ts#judgeFinalReview).
- **gate**, then **report**: a
  [`buildReportSchema`](../../libs/puni/shared/records/src/build-report.ts#buildReportSchema), judged by
  [`judgeBuildReport`](../../libs/puni/shared/plan/src/build-report.ts#judgeBuildReport).

The records checks [`judgeFiledPlans`](../../libs/puni/burokrat/check/src/rules/plans.rule.ts#judgeFiledPlans)
and [`requireBuildReports`](../../libs/puni/burokrat/check/src/rules/builds.rule.ts#requireBuildReports)
hold filed plans and completed builds.
