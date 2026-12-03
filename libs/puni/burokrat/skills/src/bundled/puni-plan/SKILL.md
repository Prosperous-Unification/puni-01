---
name: puni-plan
description: Use when asked to plan work in a PUNI-governed repository, resume or drop planning already begun, stress-test a goal or draft plan before work starts, replace a filed plan, or export one.
puni-doc-type: product
---

# PUNI plan

Planning chains three workflows, each from the record before it. To drive them,
activate the installed `puni-workflow` skill.

1. `inspect` settles the questions, as `puni-inspect` says.
2. `intent` says what is to change, as `puni-intent` says.
3. `plan` takes `intent`, its path, and `set={"stress":{"enabled":false}}` when the user wants no
   stress test.

Ask before each next step. `quick-plan` with `goal` (also `stress=off`, `resolve=owner`,
`supersedes`) suits a small change, or work nobody will inspect.
`plan-stress-test` with `subject` tests a goal or draft and files nothing, unless `save=on` with `title`,
`topics` and `summary`; `resolve=mixed` or `resolve=owner` settles its points.

**Runs.** Before you start, list the runs in `dash/runs/` with `puni workflow status --state STATE` and
offer to resume (`puni workflow next`) or abandon each. Where its ticket takes no `abandon`,
bring it to its owner's first; an agent's `ask` may be answered `stuck`. Where no owner's ticket is
ahead (a waived intent or plan, a saved stress test), do not advance but discard it. Delete a run's
files only once it is done and reported, or, to discard it, when the user agrees.

**Tickets.** Show a `review` or `accept` ticket whole: the draft and its open questions, the points in
`needsYou` with options and recommendations, then those resolved. The user alone answers
every person's ticket.

**Done.** `plan` pushed its record: report `published` and `alsoFound`. `quick-plan` and a saved
stress test name theirs in `filed`: commit and push it as that repository says; else report `report`.
To export a plan, save what `puni navigator plan export --format wbs-plan PATH` prints.
