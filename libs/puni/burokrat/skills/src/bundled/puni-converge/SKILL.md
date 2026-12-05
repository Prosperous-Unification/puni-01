---
name: puni-converge
description: Use when asked to preview or apply a node's Ansible playbook with puni, or to prove a playbook on a throwaway test VM.
puni-doc-type: product
---

# PUNI converge

Converging a node runs as the `converge` workflow; activate the installed `puni-workflow` skill
to drive it. Run it from the puni repository, which holds `infra/ansible`; commit any change to
it first. The host needs a `telemetry.json` naming a collector, or converge refuses to start.

To only see what would change, run `puni dash ops converge NODE`. It changes nothing.

Start the workflow with these inputs:

- `node`: the node, by its name in its inventory. It needs a `type`.
- `inventory`: `records` (the default) or `test-vms`, for a VM that `puni dash ops vm up` started.
- `vars`: a JSON file of extra Ansible variables, if the playbook needs one. It may not set
  `ansible_` keys or hold templates.

`puni dash ops converge NODE --apply` starts the same workflow.

The task `approve` is a person's. Show the user the tasks that would change and the digest, and
let them reply. Never reply for them.

When the run fails at `apply` because the node is not a test VM, report that and stop: in this
build, changes are applied only to test VMs on this machine, and a real server is only previewed.
When it fails because the preview or the commit changed, start a new run. When it fails at
`check`, report the tasks the second apply changed; continuing the run does not clear it.

When the run is `done`, report that the second apply changed nothing.
