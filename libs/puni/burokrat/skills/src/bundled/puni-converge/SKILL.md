---
name: puni-converge
description: Use when asked to preview or apply a node's Ansible playbook with puni, or to prove a playbook on a throwaway test VM.
puni-doc-type: product
---

# PUNI converge

Converging a node runs as the `converge` workflow; activate the installed `puni-workflow` skill
to drive it. To only see what would change, run `puni dash ops converge NODE`.

A real node is applied only once `puni dash ops test TYPE` has passed for its type at the commit
you apply; after the apply, run `puni dash ops verify NODE`. The installed `puni-infra-test` skill
says more.
