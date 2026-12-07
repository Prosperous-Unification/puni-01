---
puni-doc-type: wiki-page
title: Converging a node
read-when: previewing or applying a node's playbook, or proving a playbook on a throwaway VM
---

# Converging a node

To converge a node is to bring it to what its type's playbook in `infra/ansible/playbooks` says.
Run it from this repository; `--help` on each command gives its options, and
`puni workflow describe converge` the steps of an apply.

`puni dash ops converge NODE` previews the playbook and changes nothing on the node. With
`--apply` it starts the [`convergeWorkflow`](../../libs/puni/workflow/builtins/src/converge.ts#convergeWorkflow),
which applies only to a test VM, as
[`readSshTarget`](../../libs/puni/dash/ops/src/ssh-target.ts#readSshTarget) says; a real server is
only previewed. Each refusal names what it needs: a collector in `telemetry.json` in
[`hostConfigurationDirectory`](../../libs/puni/shared/adapters/src/host-configuration.repository.ts#hostConfigurationDirectory),
a `type` on the node, a committed `infra/ansible`.

To prove a playbook on a throwaway VM:

```sh
puni dash ops vm up t1bast1 2222
puni dash ops converge t1bast1 --test-vms --apply --yes
puni dash ops vm down --all
```
