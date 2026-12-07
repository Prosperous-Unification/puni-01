---
puni-doc-type: wiki-page
title: Converging a node
read-when: previewing or applying a node's playbook, or proving a playbook on a throwaway VM
---

# Converging a node

To converge a node is to bring it to what its type's playbook in `infra/ansible/playbooks` says.
Run it from this repository. Ansible runs in a container of the controller image, built from
`infra/ansible/controller`.

## Before you start

- **A collector.** converge sends a span for each step, under its task attempt's span, and
  Ansible sends one for each task. With no collector named, converge refuses to run. Name one in `telemetry.json` in puni's
  configuration directory ([`hostConfigurationDirectory`](../../libs/puni/shared/adapters/src/host-configuration.repository.ts#hostConfigurationDirectory)):
  `{"endpoint": "http://127.0.0.1:4318"}`.
- **A node with a type.** The node's entry in its inventory needs `type`, which picks the playbook.
- **Committed playbooks.** converge runs only the committed `infra/ansible`, never the working
  tree, and refuses to start while it has changes.

## Preview

`puni dash ops converge NODE` previews the playbook (check mode, with a diff). It prints the
tasks that would change, a digest of those changes, and the file that holds Ansible's whole
output. It changes nothing on the node. `--vars FILE` gives the playbook extra variables from a
JSON file.

Before any run, even a preview, converge refuses a playbook line that acts off the node
([`scanPlaybooks`](../../libs/puni/dash/ops/src/play-guards.ts#scanPlaybooks)) and a vars file
that sets Ansible's own settings or holds a template
([`readVars`](../../libs/puni/dash/ops/src/play-guards.ts#readVars)).

## Apply, to a test VM only

`puni dash ops converge NODE --apply` starts the
[`convergeWorkflow`](../../libs/puni/workflow/builtins/src/converge.ts#convergeWorkflow) workflow:

1. **prepare**: pins the commit, checks the playbook's syntax and lints it;
2. **preview**: previews it and keeps the digest;
3. **approve**: a person replies with the digest; the command prints how;
4. **apply**: previews again, refuses if the commit or the digest changed, then applies;
5. **verify**: applies again to the same machine;
6. **check**: fails unless that second apply changed nothing.

In this build, changes are applied only to a test VM: a node marked `test: true` whose SSH alias
points straight at a loopback address, as
[`readSshTarget`](../../libs/puni/dash/ops/src/ssh-target.ts#readSshTarget) says. The apply
step refuses anything else, however the run started. The controller checks again just before
Ansible starts, then connects only to the address it checked. A real server is only previewed.

`--yes` approves the preview for you, but only on a test machine, and only when you are a
person. `puni workflow next --state FILE` continues a run; the command prints its state file.

## Throwaway VMs

- `puni dash ops vm up NAME PORT` starts an Ubuntu VM under QEMU with KVM, inside a container.
  NAME is a node name such as `t1bast1`, and its type comes from the name. The VM's SSH is on
  `127.0.0.1:PORT`.
- `puni dash ops vm down NAME` removes one VM; `puni dash ops vm down --all` removes them all.

The VMs share an SSH configuration and an inventory, in the directory `vm up` prints. Every
VM in that inventory is a test machine. `--test-vms` names the node from it:
`puni dash ops converge t1bast1 --test-vms --apply --yes`.
