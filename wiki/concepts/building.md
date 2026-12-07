---
puni-doc-type: wiki-page
title: Building a plan
read-when: building an accepted plan, changing how a leaf is taken or delivered, or reading a build report
---

# Building a plan

The `build` workflow ([`buildWorkflow`](../../libs/puni/workflow/builtins/src/build.ts#buildWorkflow)) turns an accepted plan
of form 2 into delivered work. Its steps are `claim`, `leaves`, `review`, `gate` and `report`.
`puni workflow run build --profile NAME` runs it; the skill `puni-build` says how.
[`createBuildHost`](../../libs/puni/workflow/builtins/src/build-host.ts#createBuildHost) binds it to the records
repository, git and the run's agent profiles.

## Claim

[`claimOf`](../../libs/puni/shared/plan/src/build-report.ts#claimOf) reads the plan's status. A
confirmed plan starts and moves to `030-in-progress`. A plan in progress resumes. A completed plan
answers its build report. The build claims the plan by
[`buildDigest`](../../libs/puni/shared/plan/src/build-report.ts#buildDigest). If the plan changes
after that, every later step refuses it. From rules epoch 10 the records check
[`judgeFiledPlans`](../../libs/puni/burokrat/check/src/rules/plans.rule.ts#judgeFiledPlans) holds
every filed plan of form 2 to the form-2 checks, so a records repository that passes holds no
current plan to build that fails them.

## Leaves

[`buildLeaves`](../../libs/puni/shared/plan/src/build-leaves.ts#buildLeaves) runs the leaves by
their dependencies, `atOnce` at a time (4 by default). Each leaf is done by a fresh agent in a
worktree of its own, and a hook there refuses a push.
[`takeLeaf`](../../libs/puni/shared/plan/src/leaf-take.ts#takeLeaf) says when puni takes the result
and when it refuses it. A refused leaf is tried twice more by a fresh agent, then waits for the
owner. A `record` or `operation` leaf is handed out and needs its result cited.

The leaf's agent and the agent that scores it are rounds of the run's profiles, through
[`roundsTask`](../../libs/puni/shared/workflow/src/graph-rounds.ts#roundsTask). The hint `score`
chooses the scorer's profile. A leaf's agent reports each decision the plan did not
make. A decision against the design stops every leaf that touches what it bears on, and the owner
needs a new plan.

Taken leaves are merged one at a time. When the base moved since the leaf began, the merged change
is checked again first. When the plan may not merge, the leaf's branch is pushed and its pull
request waits for the owner; the leaf is delivered once the base holds it. What was taken of a leaf
is kept before it is merged, so a merge found again after a crash still has its evidence.
[`createGitLeafBuilds`](../../libs/puni/shared/adapters/src/git-leaf-builds.repository.ts#createGitLeafBuilds)
does this over git.

## End

A `review` run of its own does the plan's final review, so it runs anywhere and alone; the build
blocks, naming its command, until the review of the base's revision is filed and passes
[`judgeFinalReview`](../../libs/puni/shared/plan/src/final-review.ts#judgeFinalReview). Then the
whole gate runs on the final revision. Last, the build report, the final review and the plan's move
to `040-completed` go in
one commit. Each records commit is pushed to the records checkout's upstream; a failed push stops
the run.

The build report is an `assessment` whose data is a
[`buildReportSchema`](../../libs/puni/shared/records/src/build-report.ts#buildReportSchema).
[`judgeBuildReport`](../../libs/puni/shared/plan/src/build-report.ts#judgeBuildReport) says what it
must cite. From rules epoch 9 the records check
[`requireBuildReports`](../../libs/puni/burokrat/check/src/rules/builds.rule.ts#requireBuildReports)
finds a completed plan that has no such report, whoever moved it there.
