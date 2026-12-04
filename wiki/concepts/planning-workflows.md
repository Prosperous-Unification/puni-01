---
puni-doc-type: wiki-page
title: Planning workflows and their settings
read-when: planning through plan, inspect or intent, choosing quick-plan instead, writing a planning settings file, or changing one of these workflows
---

# Planning workflows and their settings

| Workflow     | Made from              | Files            | Its routes are decided by      |
| ------------ | ---------------------- | ---------------- | ------------------------------ |
| `plan`       | a goal                 | a plan of form 2 | its own graph                  |
| `inspect`    | a goal                 | an inspection    | `navigator inspection advance` |
| `intent`     | a concluded inspection | an intent        | `navigator intent advance`     |
| `quick-plan` | a goal                 | a plan in prose  | its own graph                  |

A [form 2 plan](../../libs/puni/shared/records/src/plan-form-2.ts#PlanForm2) holds its points, design
and tasks.

## `plan`, one run

[`plan`](../../libs/puni/workflow/builtins/src/plan.ts#plan) goes through these steps:

| Step      | Who           | What                                                           |
| --------- | ------------- | -------------------------------------------------------------- |
| `explore` | agent         | facts, and [points](points.md) with options                    |
| `score`   | another model | scores, then the rules settle what they may                    |
| `ask`     | owner         | the owner's points, ranked, until confident or out of rounds   |
| `draft`   | agent         | design and tasks; a new choice in them is a point              |
| `design`  | owner         | a risky plan's design, before its tasks and on each change     |
| `stress`  | fresh agent   | one review through the `stress` template                       |
| `verify`  | another agent | each chosen change is seen in the draft, else made again       |
| `review`  | owner         | accepts the digest of draft and points after the form-2 checks |

Then [`closing`](../../libs/puni/workflow/builtins/src/closing.ts#closing) files, checks and pushes the
record. Notes in `review` send the draft back.

[`sizes`](../../libs/puni/workflow/builtins/src/plan-size.ts#sizes) says what `small`, `normal` and
`risky` change. Puni proposes the size again whenever the points change.
[`riskOf`](../../libs/puni/workflow/builtins/src/plan-size.ts#riskOf) says which points make a plan
risky; neither the input `size` nor a waiver makes such a plan less.

A paused run keeps the definition that started it: a changed one refuses to resume it, and says so.

## `inspect` and `intent`

`context` pins the repositories, the commit and the settings. Each reply goes to the `advance`
command above; a refusal names what is wrong under fixed codes. `closing` ends the run, filing a
conflict when another record took what it needs.

Agent tasks carry the hint `propose` or `score`, which a host maps to
[profiles](../how-to/write-agent-profiles.md) of different models.

## Settings

Each is resolved by
[`PlanningSettings`](../../libs/puni/shared/planning/src/contract.ts#PlanningSettings): the defaults,
then the file the input `settings` names, then the JSON object of the input `set`. `settings` is
`default`, `quick` or `puni-planning/<workflow>/<name>.json`, read as committed at the run's commit.
What can be set is in
[`inspectSettings`](../../libs/puni/shared/planning/src/inspect-settings.ts#inspectSettings),
[`intentSettings`](../../libs/puni/shared/planning/src/intent-settings.ts#intentSettings) and
[`planSettings`](../../libs/puni/shared/planning/src/plan-settings.ts#planSettings).

`acceptance: waived` skips the owner, but never for a risky plan. It counts only from a committed
file, and `set` may then change nothing but take the waiver back. Settings name no agent or model.
