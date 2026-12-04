---
name: puni-plan
description: Use when asked to plan work in a PUNI-governed repository, resume or drop planning already begun, or export a filed plan.
puni-doc-type: product
---

# PUNI plan

A plan is one run of the `plan` workflow, from a goal to a filed plan.
To drive it, activate the installed `puni-workflow` skill.

Start it with `goal`: what the plan is for, with the files and records it names. Add `size=small`,
`size=normal` or `size=risky` only when the user sets one; puni proposes a size, and a plan it finds
risky stays risky. `settings` names a committed settings file; `set` lays JSON over it.

The run explores the goal, asks the user, drafts the plan and checks it. The user alone answers
these tickets:

- `ask`: the points in `needsYou`, first to last, with their options and recommendations, and the
  plan's `size` and `confidence`.
- `design`: a risky plan's design and why it is risky. The user approves its digest or sends feedback.
- `review`: the whole draft, its size, the points that need the user, then those resolved. The user
  accepts the digest shown, revises with notes or decisions, or abandons it with notes.

**Runs.** Before you start, list the runs in `dash/runs/` with `puni workflow status --state STATE`
and offer to resume or drop each. A run an earlier puni started is refused by this one, which says
so. Finish it with that puni, or drop it. Delete a run's files only once it is reported, or when the
user agrees to drop it.

`quick-plan` with `goal` suits a small change in prose. `plan-stress-test` with `subject` tests a
goal or draft.

**Done.** The run pushed its record: report `published` and `alsoFound`. To export a plan, save what
`puni navigator plan export --format wbs-plan PATH` prints.
