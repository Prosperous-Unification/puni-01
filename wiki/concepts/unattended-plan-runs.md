---
puni-doc-type: wiki-page
title: Unattended plan runs
read-when: leaving a plan run to go on with nobody there, or changing how it decides for its owner
---

# Unattended plan runs

The `autonomy` setting of
[`planSettings`](../../libs/puni/shared/planning/src/plan-settings.ts#planSettings) lets a run go
from its goal to `review` with nobody there.
[`delegatedPoints`](../../libs/puni/shared/points/src/resolving.ts#delegatedPoints) decides for the owner,
[`handedAway`](../../libs/puni/shared/planning/src/settings-definition.ts#handedAway) names what such
settings hand away, and [`isBudgetSpent`](../../libs/puni/workflow/builtins/src/plan-run.ts#isBudgetSpent)
ends the run's changes.
