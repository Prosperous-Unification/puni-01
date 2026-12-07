---
name: puni-review
description: Use when asked to review paths, commits, a record or a goal in a PUNI-governed repository against a template or criteria, or to stress-test a goal or plan with the stress template.
puni-doc-type: product
---

# PUNI review

A review runs as the `review` workflow; activate the installed `puni-workflow` skill to drive it.

Run `puni burokrat assess templates` and pick the template the user named, or the one that fits.
For the user's own criteria, write a request file instead, outside the checkout: JSON with
`subject`, `instruction` and `criteria`, an array of `{id, goal, guidance?}`; add `maxRuns` for a
run cap the user gives, and `workingTree: true` only when they ask to review the working tree.

Keep `journal` outside the checkout. Put no credentials, private identifiers or raw logs in
`title`, `topics` or `summary`. Give `min-impact` and `min-confidence` only with `resolve`.

When the run is `done`, report the record path from the `filed` output, or the `report` output
with `save=off`.
