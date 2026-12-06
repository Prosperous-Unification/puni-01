---
puni-doc-type: wiki-page
title: Planning workflows and their settings
read-when: planning through the plan workflow, writing a planning settings file, or changing that workflow
---

# Planning workflows and their settings

`plan` is the one planning workflow puni ships. From a goal, it files a plan of form 2. A
[form 2 plan](../../libs/puni/shared/records/src/plan-form-2.ts#PlanForm2) holds its points, design
and tasks.

## `plan`, one run

[`plan`](../../libs/puni/workflow/builtins/src/plan.ts#plan) goes through these steps:

| Step       | Who           | What                                                         |
| ---------- | ------------- | ------------------------------------------------------------ |
| `explore`  | agent         | facts, and [points](points.md) with options                  |
| `score`    | another model | scores, then the rules settle what they may                  |
| `ask`      | owner         | the owner's points, ranked, until confident or out of rounds |
| `delegate` | no one        | instead of `ask` where the owner delegated; see below        |
| `draft`    | agent         | design and tasks; a new choice in them is a point            |
| `design`   | owner         | a risky plan's design, before its tasks and on each change   |
| `stress`   | fresh agent   | one review through the `stress` template                     |
| `verify`   | another agent | each chosen change is seen in the draft, else made again     |
| `review`   | owner         | accepts the digest of draft, points, replaced plans and size |

Then [`closing`](../../libs/puni/workflow/builtins/src/closing.ts#closing) files, checks and pushes the
record. Notes in `review` send the draft back.

From rules epoch 10 the records check
[`judgeFiledPlans`](../../libs/puni/burokrat/check/src/rules/plans.rule.ts#judgeFiledPlans) runs the
form-2 checks on every filed plan of form 2 that holds a plan, whatever its outcome and status, and
reports each problem. A filed plan that fails them is superseded by one that passes, or removed;
moving it to another status changes nothing.

[`sizes`](../../libs/puni/workflow/builtins/src/plan-size.ts#sizes) says what `small`, `normal` and
`risky` change. Puni proposes the size again whenever the points change.
[`riskOf`](../../libs/puni/shared/plan/src/plan-risk.ts#riskOf) says which points make a plan
risky; neither the input `size` nor a waiver makes such a plan less.

A paused run keeps the definition that started it: a changed one refuses to resume it, and says so.

Agent tasks carry the hint `propose` or `score`, which a host maps to
[profiles](../how-to/write-agent-profiles.md) of different models.

## Settings

Each is resolved by
[`PlanningSettings`](../../libs/puni/shared/planning/src/contract.ts#PlanningSettings): the defaults,
then the file the input `settings` names, then the JSON object of the input `set`. `settings` is
`default`, `quick` or `puni-planning/<workflow>/<name>.json`, read as committed at the run's commit.
What can be set is in
[`planSettings`](../../libs/puni/shared/planning/src/plan-settings.ts#planSettings).
`puni-planning/plan/lean.json` keeps a run short: changes are made once before the owner is
asked, and a point below impact 5, or below confidence 0.5 and under `ownerAt`, is only noted.

`acceptance: waived` skips the owner, but never for a risky plan. It counts only from a committed
file, and `set` may then change nothing but take the waiver back. Settings name no agent or model.

`autonomy` lets a run go on with nobody there: see [unattended plan runs](unattended-plan-runs.md).
