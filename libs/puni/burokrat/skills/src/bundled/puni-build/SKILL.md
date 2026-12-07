---
name: puni-build
description: Use when asked to build, resume or finish an accepted plan in a PUNI-governed repository, or to show the build report of a completed one.
puni-doc-type: product
---

# PUNI build

A build runs as the `build` workflow; activate the installed `puni-workflow` skill to drive it.
Run it from the governed system-state checkout with `--profile`: agents do the leaves and score
them. Map the hint `score` to another model than the one that writes the leaves. The records checkout needs an upstream; the build pushes its records there.

Start the workflow with these inputs:

- `plan`: the plan record, by its path or name. It must be accepted and confirmed, in progress, or
  completed. A completed plan only answers its build report.
- `journal`: a directory outside the checkout. The build keeps each leaf's state there. Use the
  same one to resume.
- `atOnce`: how many leaves run at once, if not 4.

When a step is `blocked`, report its reason to the user and stop:

- A leaf waits for the owner when it failed three times, scored low twice, or made a decision
  against the design. A decision against the design needs a new plan.
- A pull request waits for the owner when the plan may not merge. Run `next` once it is merged.
- A `record` or `operation` leaf waits for its result. Do it or have the user do it, write the
  result in the file the reason names, and run `next`.
- No final review is filed: run the `review` command it gives, then `next`.
- The final review or the whole gate did not pass.

When the run is `done`, report the build report's path from the `filed` output, the plan's new
status, and the records check result.
