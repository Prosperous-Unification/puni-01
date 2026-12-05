---
puni-doc-type: wiki-page
title: Converging a node
read-when: previewing or applying a node's playbook, or proving a playbook on a throwaway VM
---

# Converging a node

To converge a node is to bring it to what its type's playbook in `infra/ansible/playbooks` says.
Run it from this repository, which holds `infra/ansible`. Ansible runs in a container of the
controller image, built from `infra/ansible/controller` the first time.

## Before you start

- **A collector.** converge sends a span for each step, and Ansible sends one for each task.
  With no collector named, converge refuses to run. Name one in `telemetry.json` in puni's
  configuration directory ([`hostConfigurationDirectory`](../../libs/puni/shared/adapters/src/host-configuration.repository.ts#hostConfigurationDirectory)):
  `{"endpoint": "http://127.0.0.1:4318"}`.
- **A node with a type.** The node's entry in its inventory needs `type`, which picks the playbook.

## Preview

`puni dash ops converge NODE` previews the playbook (check mode, with a diff). It prints the
tasks that would change and a digest of those changes. It changes nothing on the node.
`--vars FILE` gives the playbook extra variables.

## Apply, to a test machine only

`puni dash ops converge NODE --apply` starts the
[`converge`](../../libs/puni/workflow/builtins/src/converge.ts#converge) workflow:

1. **prepare**: checks the playbook's syntax and lints it;
2. **preview**: previews it and keeps the digest;
3. **approve**: a person replies with the digest; the command prints how;
4. **apply**: previews again, refuses if the digest changed, then applies;
5. **verify**: applies again, which must change nothing.

The apply step refuses any node that is not a throwaway test machine, as
[`applyRefusal`](../../libs/puni/workflow/builtins/src/converge.ts#applyRefusal) says. It does
this however the run was started, and when a run is continued. A real server is only previewed.

`--yes` approves the preview for you, but only on a test machine. `puni workflow next --state FILE`
continues a run; the command prints its state file.

## Throwaway VMs

- `puni dash ops vm up NAME PORT` starts an Ubuntu VM under QEMU with KVM, inside a container.
  NAME is a node name such as `t1bast1`, and its type comes from the name. The VM's SSH is on
  `127.0.0.1:PORT`.
- `puni dash ops vm down NAME` removes one VM; `puni dash ops vm down --all` removes them all.

The VMs share an SSH configuration and an inventory, in the directory `vm up` prints. Every
VM in that inventory is a test machine. `--test-vms` names the node from it:
`puni dash ops converge t1bast1 --test-vms --apply --yes`.
