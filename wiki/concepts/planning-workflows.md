---
puni-doc-type: wiki-page
title: Planning workflows and their settings
read-when: planning through inspect, intent and plan, choosing quick-plan instead, writing a planning settings file, or changing one of these workflows
---

# Planning workflows and their settings

| Workflow     | Made from              | Files                | Its routes are decided by      |
| ------------ | ---------------------- | -------------------- | ------------------------------ |
| `inspect`    | a goal                 | an inspection        | `navigator inspection advance` |
| `intent`     | a concluded inspection | an intent            | `navigator intent advance`     |
| `plan`       | an accepted intent     | a plan of work items | `navigator plan advance`       |
| `quick-plan` | a goal                 | a plan in prose      | its own graph                  |

The first three are apart because an inspection that ends in "do not" is a whole outcome, an owner may
take days to accept, and an intent whose plan was rejected, abandoned or in conflict can be planned again. `quick-plan` is for a small
change, or a repository that does not inspect first: it has inputs in place of settings, writes
its record in the records checkout, and leaves the commit and the push to the session.

A [form 2 plan](../../libs/puni/shared/records/src/plan-form-2.ts#PlanForm2) holds its points, design
and tasks. No workflow files one.

## The shape of the first three

- `context` pins the repositories, the commit and the settings, and refuses a record that cannot be built
  on. A plan replaces exactly the plans its intent claims.
- The middle hands replies to the `advance` command above, which reads nothing. A refusal names what is
  wrong under fixed codes, which the round's stamp keeps.
- [`closing`](../../libs/puni/workflow/builtins/src/closing.ts#closing) files, checks and pushes the record.
  Every run that ends files one, dead ends included. When another record took what it needs meanwhile, it
  is filed as a conflict that supersedes nothing.
- `intent` and `plan` share [`draftingTask`](../../libs/puni/workflow/builtins/src/drafting.ts#draftingTask).
  The first draft of a plan is stress-tested, and its [points](points.md) are kept in the plan's data and
  its body.

Only a person performs a review or an interview. Agent tasks carry the hint `propose` or `score`, which a
host maps to [profiles](../how-to/write-agent-profiles.md): different ones, so that no model scores its own
work, and for `propose` one that can read the repository.

## Settings

Each is resolved by
[`PlanningSettings`](../../libs/puni/shared/planning/src/contract.ts#PlanningSettings): the defaults, then the file
the input `settings` names, then the JSON object of the input `set`. Objects merge, other values replace, an
unknown key is refused. `settings` is `default`, `quick` or `puni-planning/<workflow>/<name>.json`, which
is read as it is committed at the run's commit.

What can be set, with its defaults and its `quick`, is in one place per workflow:
[`inspectSettings`](../../libs/puni/shared/planning/src/inspect-settings.ts#inspectSettings),
[`intentSettings`](../../libs/puni/shared/planning/src/intent-settings.ts#intentSettings) and
[`planSettings`](../../libs/puni/shared/planning/src/plan-settings.ts#planSettings).

`acceptance: waived` skips the owner. It counts only from a committed file, and `set` may then change
nothing, but for taking the waiver back. A plan whose stress test leaves a point only an owner can settle is then abandoned, naming
it. Settings name no agent, model, time limit or permission: those are the host's.
