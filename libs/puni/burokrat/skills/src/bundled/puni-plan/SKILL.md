---
name: puni-plan
description: Use when asked to plan work in a PUNI-governed repository, resume or drop planning already begun, or export a filed plan.
puni-doc-type: product
---

# PUNI plan

A plan is one run of the `plan` workflow; activate the installed `puni-workflow` skill to drive it.

Before you start, list the runs in `dash/runs/` with `puni workflow status --state STATE` and offer
to resume or drop each. Delete a run's files only once it is reported, or when the user agrees to
drop it.

To export a plan, save what `puni navigator plan export --format wbs-plan PATH` prints.
