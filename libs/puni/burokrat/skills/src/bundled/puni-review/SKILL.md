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
path as its subject is refused. When the user gives their own criteria, write a review request
file instead, as the `puni-findings` skill says.

Start the workflow with these inputs:

- `subject`: what is reviewed (paths, commits, a record or a goal), unless a request file names it.
- `template` as `id@version` or `id` for its latest, or `request`, the request file. Give one.
- `instruction`: what the reviewers are asked to do. Every template but `stress` needs it.
- `journal`: a path in a private temporary directory outside the checkout. Code reviews need it.
- `save=off` when the user wants nothing filed. Otherwise give `title`, `topics` and `summary`
  for the record. They must hold no credentials, private identifiers or raw logs.
- `resolve=mixed` or `resolve=owner` when the user wants each point resolved. A `resolve`
  ticket's reply is the user's own.

When the run is `done`, report the record path from the `file` output, or the `report` output
with `save=off`. List the points by impact, the highest first, each with its confidence. Report
the records check result too.
