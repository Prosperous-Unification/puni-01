---
name: puni-plan
description: Use when asked to plan work in a PUNI-governed repository, resume or drop planning already begun, export a filed plan, set an idea aside for later, or say which ideas kept for later are a go.
puni-doc-type: product
---

# PUNI plan

A plan is one run of the `plan` workflow; activate the installed `puni-workflow` skill to drive it.

Before you start, list the runs in `dash/runs/` with `puni workflow status --state STATE` and offer
to resume or drop each. Delete a run's files only once it is reported, or when the user agrees to
drop it.

To export a plan, save what `puni navigator plan export --format wbs-plan PATH` prints.

## Ideas kept for later

An idea set aside for later is a record in the records repository's `nav/ideas/`. Write a body with
the sections `## Idea`, `## Why not now` and `## When it is a go`, then run
`puni navigator idea add --title TITLE --topics TOPICS --summary SUMMARY --body-file FILE`; it
refuses a body that leaves a section empty or out of order. Make each condition one a reader can
check, such as a count, a date or an event.

Before planning, and when asked which ideas are a go, read `## When it is a go` in each idea in
`nav/ideas/010-draft/` and say which conditions hold. Once the user takes one up, run
`puni burokrat record status PATH 020-confirmed` and plan it, naming the idea's path in the plan;
move the idea to `040-completed` once that plan is filed. An idea the user drops goes from
`010-draft` to `040-completed` with no plan naming it.
