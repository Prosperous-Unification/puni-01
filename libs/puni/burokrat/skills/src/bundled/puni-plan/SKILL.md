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

An idea set aside for later is a record in `nav/ideas/`. Write a body with the sections `## Idea`,
`## Why not now` and `## When it is a go`, then run `puni navigator idea add --title TITLE --topics
TOPICS --summary SUMMARY --body-file FILE --due DATE --condition TEXT`, one `--condition` each. The
due day is when the idea is relevant again, or is checked and maybe dropped; make each condition one
a reader can check.

Do not go looking for ideas. A plan run fetches the ideas due that day itself: one that bears on
its goal becomes a point, and the run's output names the others in `ideasDue`. Only then, or when the
user asks, run `puni navigator idea due`, which lists those in `nav/ideas/010-draft/` whose day has
come. Say which conditions of each hold and ask the user once: take it up
(`puni burokrat record status PATH 020-confirmed`, then a plan run with PATH as its `idea` input),
drop it (`puni burokrat record status PATH 040-completed`), or file it again with a later `--due`
and `--supersedes PATH`.
