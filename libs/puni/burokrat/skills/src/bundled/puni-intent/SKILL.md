---
name: puni-intent
description: Use when asked to turn a concluded inspection into a change intent in a PUNI-governed repository, so that its owner can accept what is to change and how before it is planned.
puni-doc-type: product
---

# PUNI intent

The `intent` workflow drafts an intent, has it reviewed and files it;
activate the installed `puni-workflow` skill to drive it. Run it from the system-state checkout.

Start it with `inspection`, the records-repository path of a concluded, current inspection. When that
inspection groups plans, add `group`, the id of the one this intent replaces; ask the user which if
they did not say. Add `settings` for a committed settings file, `set` for a JSON object of settings
such as `{"traceAt":5}`, and `supersedes` to replace filed intents.

A start that is refused names the record and why: one that is not concluded, is superseded, or whose
plans another current intent claims. Report it; only the user decides what to do instead.

Show a `review` ticket whole: the `draft` first, then the `reviews` before it. Point out the decisions
that cannot be undone and the assumptions. The reply is the user's own: `accept`, `revise`, `reject` or
`abandon`, with `notes` in their words, and the `digest` of the ticket they saw. Never accept for them.

When the run is `done`, report from `published` the record's path, outcome, conflicts and notes, and
what `alsoFound` holds. The record is already pushed. A `conflict` supersedes nothing: say what it
names, and that a new run is needed. Only then delete the run's files.
