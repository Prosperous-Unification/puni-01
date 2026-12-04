---
name: puni-review
description: Use when asked to review paths, commits, a record or a goal in a PUNI-governed repository against a template or criteria, or to stress-test a goal or plan with the stress template.
puni-doc-type: product
---

# PUNI review

A review runs as the `review` workflow; activate the installed `puni-workflow` skill to drive it.
Run from the governed system-state checkout.

Choose what it is reviewed against. Run `puni burokrat assess templates` and pick a template the
user named, or the one that fits. For a goal or a plan, pick `stress`. It is not for code: a code
path as its subject is refused.

When the user gives their own criteria, write a request file instead: JSON outside the checkout
with `subject`, `instruction` and `criteria`, an array of `{id, goal, guidance?}`. Add `maxRuns`
for a run cap the user gives, and `workingTree: true` only when they ask to review the working
tree.

Start the workflow with these inputs:

- `template` as `id@version` or `id` for its latest, or `request`. Give one.
- `subject`: what is reviewed (paths, commits, a record or a goal), unless the request names it.
- `instruction`: what the reviewers do. Every template but `stress` needs it.
- `journal`: a path outside the checkout. Code reviews need it.
- `save=off` when nothing is to be filed. Otherwise `title`, `topics` and `summary` for the
  record, with no credentials, private identifiers or raw logs.
- `resolve=mixed` or `resolve=owner` to resolve each point. A `resolve` ticket's reply is the
  user's own.
- Short review: `runs=N`; with `resolve`, `min-impact` and `min-confidence`.

When the run is `done`, report the record path from the `file` output, or the `report` output
with `save=off`, the points by impact, highest first, with their confidence, and the records check
result.
