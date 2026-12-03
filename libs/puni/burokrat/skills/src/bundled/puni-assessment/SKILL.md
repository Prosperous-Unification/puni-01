---
name: puni-assessment
description: Use when asked to assess a PUNI-governed repository against a named rubric or template, or to choose a suitable rubric for a repository assessment.
puni-doc-type: product
---

# PUNI template assessment

An assessment runs as the `assessment` workflow; activate the installed `puni-workflow` skill to
drive it. Run from the governed system-state checkout.

Run `puni burokrat assess templates --json` and select the template and version the user
requested. If they describe the assessment without naming its rubric, choose the catalog entry
that matches their scope; ask only when the choice would materially change what is assessed.
Keep the template's criteria intact: PUNI resolves the selected version into the criteria each
reviewer receives.

Start the workflow with these inputs: `template` as `id@version` (or `id` for its latest),
`subject` and `instruction` from the user, `journal` (a path in a private temporary directory
outside the checkout), and `title`, `topics` and `summary` for the findings record. Add `resolve=mixed` or
`resolve=owner` when the user wants each finding resolved; a `resolve` ticket's reply is the user's
own.

When the run is `done`, report the template and version, the reviewed snapshot, the saved record,
the records check result and the findings in the order the record lists them.
