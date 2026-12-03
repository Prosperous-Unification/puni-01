---
name: puni-inspect
description: Use when asked to inspect a goal before planning it in a PUNI-governed repository, to find out what must be decided first, or to decide which current plans belong together.
puni-doc-type: product
---

# PUNI inspect

Inspecting runs as the `inspect` workflow; activate the installed `puni-workflow` skill to drive it.
Run it from the system-state checkout.

Start it with `goal`, in the user's words, with every artifact they name. Add `settings=quick` for a
short inspection the user only confirms, or the path of a committed settings
file; `set` for a JSON object of settings, such as `{"reconcile":true}` to decide which plans belong
together; and `supersedes` to replace filed inspections.

Show an `interview` ticket in its order: direction and notices, then the `suggested` and `audited`
questions with options and recommendations, then the rest if asked. Before you call an answer taken, keep it under a new id with `puni navigator inspection answer --state STATE --id ID
--ticket N` and either:

- `--question Q --version V` with `--choice OPTION`, `--other TEXT` or `--defer`;
- `--finish proceed`, `reject` or `abandon` with `--reason TEXT`, when they are done.

It prints the `reply` that holds every answer kept. Submit that reply
in a background command while the user goes on answering. When the run is at `interview` again,
submit the latest reply if an answer was kept since; otherwise show the new ticket. If an answer is
refused as finished though the run still shows that ticket, a crash closed the file: submit the last reply
again.

When the run is `done`, report from `published` the record's path, outcome, conflicts and notes; from
`inspection` the direction, the assumptions and the outcome with its reason; and what `alsoFound` holds.
The record is already pushed. Only then delete the run's files.
