---
name: puni-init-repo
description: Use when asked to create a new PUNI-governed repository, or to set up PUNI for a new system.
puni-doc-type: product
---

# PUNI repository setup

Setup runs as the `init-repo` workflow; activate the installed `puni-workflow` skill to drive it.
Run from the empty directory the new system-state repository goes in, with `git init` done there,
and keep the state file outside it.

Start the workflow with `name`, the system's name, and `owner`, the GitHub owner, when the user
gives one. The records repository is made beside it as `NAME-records`.

When the run is `done`, report both repositories, the installed skills and the check result. Commit
or push only when the user asks.
