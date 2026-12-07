---
puni-doc-type: wiki-page
title: Planning workflows and their settings
read-when: planning through the plan workflow, writing a planning settings file, or changing that workflow
---

# Planning workflows and their settings

`plan` is the one planning workflow puni ships. From a goal, it files a plan of form 2. A
[form 2 plan](../../libs/puni/shared/records/src/plan-form-2.ts#PuniPlanForm2) holds its points, design
and tasks.

## `plan`, one run

The `plan` workflow ([`planWorkflow`](../../libs/puni/workflow/builtins/src/plan.ts#planWorkflow)) goes through these steps:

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

Then [`closingTasks`](../../libs/puni/workflow/builtins/src/closing.ts#closingTasks) files, checks and pushes the
record. Notes in `review` send the draft back.

From rules epoch 10 the records check
[`judgeFiledPlans`](../../libs/puni/burokrat/check/src/rules/plans.rule.ts#judgeFiledPlans) runs the
form-2 checks on every filed plan of form 2 that holds a plan, whatever its outcome and status, and
reports each problem. A filed plan that fails them is superseded by one that passes, or removed;
moving it to another status changes nothing.

[`planSizes`](../../libs/puni/workflow/builtins/src/plan-size.ts#planSizes) says what `small`, `normal` and
`risky` change. Puni proposes the size again whenever the points change.
[`riskReasonOf`](../../libs/puni/shared/plan/src/plan-risk.ts#riskReasonOf) says which points make a plan
risky; neither the input `size` nor a waiver makes such a plan less.

A paused run keeps the definition that started it: a changed one refuses to resume it, and says so.

Agent tasks carry the hint `propose` or `score`, which a host maps to
[profiles](../how-to/write-agent-profiles.md) of different models.

## Settings

Each is resolved by
[`PuniPlanningSettingsResolver`](../../libs/puni/shared/planning/src/contract.ts#PuniPlanningSettingsResolver): the defaults,
then the file the input `settings-preset` names, then the JSON object of the input
`settings-override`. `settings-preset` is
`default`, `quick` or a file of the records repository,
[`settingsDirectory`](../../libs/puni/shared/planning/src/settings-definition.ts#settingsDirectory)
`<name>.json`, read as the records remote's default branch holds it when the run starts: push it
there first. What can be set is in
[`planSettings`](../../libs/puni/shared/planning/src/plan-settings.ts#planSettings).

`acceptance: waived` skips the owner, but never for a risky plan. It counts only from a committed
file, and `settings-override` may then change nothing but take the waiver back. Settings name no agent or model.

`autonomy` lets a run go on with nobody there: see [unattended plan runs](unattended-plan-runs.md).
