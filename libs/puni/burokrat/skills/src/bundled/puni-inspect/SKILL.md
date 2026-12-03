---
name: puni-inspect
description: Use when asked to inspect a goal before planning it in a PUNI-governed repository, to find out what must be decided first, or to decide which current plans belong together.
puni-doc-type: product
---

# PUNI inspect

Inspecting runs as the `inspect` workflow; activate the installed `puni-workflow` skill to drive it.

Start it with `goal`, in the user's words, with every artifact they name, each record by its path. Add
`settings=quick` for one round of at most three questions, or a committed settings file; `set` for a JSON object of settings, such as `{"reconcile":true}` to decide which plans belong
together; and `supersedes` to replace filed inspections.

Show an `interview` ticket in its order: direction and notices, then the `suggested` and `audited`
questions with options and recommendations, then the rest if asked. Before you call an answer
taken, keep it under a new id with `puni navigator inspection answer --state STATE --id ID --ticket N` and either:

- `--question Q --version V` with `--choice OPTION`, `--other TEXT` or `--defer`;
- `--finish proceed`, `reject` or `abandon` with `--reason TEXT`, when they are done.

It prints the `reply` with every answer kept. Submit that in a background command while the user goes
on answering. When the run is at `interview` again, submit the latest reply if an answer was kept
since; otherwise show the new ticket. Give `--finish` only once that command returned, with the newest
ticket's number. If an answer is refused as finished though the run still shows that ticket, submit the
last reply again.

When the run is `done`, report from `published` the record's path, outcome, conflicts and notes; from
`inspection` the direction, the assumptions and why it ended so; and what `alsoFound` holds. The record
is already pushed. Only then delete the run's files.
