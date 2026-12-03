---
name: puni-plan
description: Use when asked to plan work in a PUNI-governed repository, to stress-test or grill a goal or draft plan before work starts, or to replace a filed plan whose goal, scope or evidence changed.
puni-doc-type: product
---

# PUNI plan

Planning runs as a workflow; activate the installed `puni-workflow` skill to drive it. Run from the
governed system-state checkout. Preserve the intent and scope of what the user asks for, and name
in the input every artifact they name.

- **To plan work**, start `plan` with `goal`. To replace a filed plan, add `supersedes`, its path
  relative to the records repository.
  The draft is stress-tested unless the user asks not to: then add `stress=off`. Add `resolve=owner`
  when the user wants to decide every point.
- **To stress-test a goal or draft**, start `plan-stress-test` with `subject`: the goal or draft, or its
  path. Add `resolve=mixed` or `resolve=owner` when the user wants each point resolved. Nothing is
  filed unless the user asks: then add `save=on`, `title`, `topics` and `summary`.

Put each `answer` ticket's questions to the user with their recommendations, one at a time when
an answer changes the questions after it. Show the whole draft of an `accept` ticket, its
assumptions and open questions first, then the points in `needsYou` with their options and
recommendations, then those already resolved. Both replies are the user's own.

When a `plan` run is `done`, report the record path from the `filed` output, the records check
result, the assumptions and the open questions, and commit and push the record as the records
repository's own instructions say. When a `plan-stress-test` run is `done`, report its `report` output, and
commit and push the record when `filed` names one. A `resolve` ticket's reply is the user's own.
