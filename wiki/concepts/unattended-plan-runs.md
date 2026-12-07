---
puni-doc-type: wiki-page
title: Unattended plan runs
read-when: leaving a plan run to go on with nobody there, or changing how it decides for its owner
---

# Unattended plan runs

`autonomy: { "mode": "delegate" }` lets a run go from its goal to `review` with nobody there.
[`delegatedPoints`](../../libs/puni/shared/points/src/resolving.ts#delegatedPoints) decides each point
that would have been asked: a recommendation that can be undone is taken, anything else is
deferred, and each is resolved `by: delegate`. A risky plan's design is approved with the plan at
`review`, where the owner sees what was decided for them first, as `decidedForYou`. Accepting
ratifies those decisions, and a decision of the owner's replaces one. A point decided for the owner
counts as undecided in the plan's confidence.

Delegating counts only as a waiver does: from a settings file of the records repository, read as
its default branch holds it, with nothing set on top. [`handedAway`](../../libs/puni/shared/planning/src/settings-definition.ts#handedAway)
names what such settings hand away. They cannot also waive acceptance, so the owner still accepts
every plan filed. `autonomy.budget.hours` bounds the run: once a reply is stamped that long after the run started, a run with drafted tasks makes no more changes and no stress test, and goes to `review`, whose input says `budgetSpent`. See [`isBudgetSpent`](../../libs/puni/workflow/builtins/src/plan-run.ts#isBudgetSpent).
