---
name: puni-plan
description: Use when asked to plan work in a PUNI-governed repository, resume or drop planning already begun, stress-test a goal or draft plan before work starts, replace a filed plan, or export one.
puni-doc-type: product
---

# PUNI plan

Planning chains three workflows, each from the record before it. To drive them,
activate the installed `puni-workflow` skill.

1. `inspect` settles the questions, as the `puni-inspect` skill says.
2. `intent` says what is to change, as the `puni-intent` skill says.
3. `plan` takes `intent`, its path, and `set={"stress":{"enabled":false}}` when the user wants no
   stress test.

Ask before each next step. `quick-plan` with `goal` (also `stress=off`, `resolve=owner`,
`supersedes`) is enough for a small change, or work nobody will inspect.
`plan-stress-test` with `subject` tests a goal or draft and files nothing, unless `save=on` with `title`,
`topics` and `summary`; `resolve=mixed` or `resolve=owner` settles its points.

**Runs.** Before you start, list the runs in `dash/runs/` with `puni workflow status --state STATE` and
offer to resume each with `puni workflow next`, or to abandon it. Where its ticket takes no `abandon`,
bring it to its owner's ticket first; an agent's `ask` may be answered `stuck`. Delete the run's files
only once it is done, any record filed and reported, or when the user says the answers may go.

**Tickets.** Show a `review` or `accept` ticket whole: the draft and its open questions, the points in
`needsYou` with options and recommendations, then those resolved. Every person's ticket is answered by
the user alone.

**Done.** `plan` pushed its record: report what `published` and `alsoFound` say. `quick-plan` and a saved
stress test name theirs in `filed`: commit and push it as that repository says; otherwise report `report`. To export a plan, run
`puni navigator plan export --format wbs-plan PATH` and save what it prints.
