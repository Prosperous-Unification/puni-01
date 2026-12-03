---
name: puni-findings
description: Use when asked to review part of a PUNI-governed repository, discover evidence-backed improvements against explicit criteria, or run an independent findings review for another PUNI skill.
puni-doc-type: product
---

# PUNI findings review

A findings review runs as the `findings` workflow; activate the installed `puni-workflow` skill to
drive it. Run from the governed system-state checkout.

Write the review request as JSON in a private temporary directory outside the checkout:
`subject` and `instruction` as strings; `criteria` as an array of `{id, goal, guidance?}`, or
`template` as `{id, version?}` when a calling skill selected one. Preserve the intent and scope of
the user's subject, instruction and criteria; when they describe expectations in prose, translate
them into criteria with short stable IDs and specific goals. Add `maxRuns` when the user gives a
run cap, and `workingTree: true` only when they ask to review working-tree contents.

Resolve the reviewer model and effort once before starting: apply the user's overrides, then fill
either remaining field from the active session's effective settings, and include them in the
request as `model` and `effort`. If a setting cannot be read, ask for only the missing value.

Start the workflow with these inputs: `request` (the request file), `journal` (a path beside it
for the review's journal), and `title`, `topics` and `summary` for the findings record, which
identify the review accurately and hold no credentials, private identifiers or raw logs. Add
`resolve=mixed` or `resolve=owner` when the user wants each finding resolved; a `resolve` ticket's
reply is the user's own.

When the run is `done`, report the record path from the `file` output, the findings in the
impact order it lists, starting with the highest, the reviewed commit or working-tree snapshot,
and the records check result. Follow the records repository's instructions for
anything further.
