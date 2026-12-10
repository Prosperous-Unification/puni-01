---
puni-doc-type: wiki-page
title: Testing Ansible changes and verifying a node
read-when: changing infra/ansible, testing or verifying Ansible changes on test VMs, or verifying that a node is configured right
---

# Testing Ansible changes and verifying a node

A node is configured just right when its play previews with no change, every case of its type
passes and nothing on it is outside its type's allow-lists. The cases and lists of a type are
[`infra/ansible/tests/common/cases.yml`](../../infra/ansible/tests/common/cases.yml) and its type's
own beside it, such as [`infra/ansible/tests/bast/cases.yml`](../../infra/ansible/tests/bast/cases.yml), whose
headers say their format.

1. Change the playbooks or roles, and add or change the cases that prove the new behaviour. A case
   has a `break` that makes it fail on a test VM, or a `no_break` saying why it has none.
2. Commit: the test runs only committed playbooks.
3. While you work, `bun run puni dash ops vm test TYPE --quick` breaks only the cases of the roles
   changed since the type's last passing full test (the `roles` of its case files say which) and
   runs no scenario. It compares against the type's full stamp and writes its own
   `TYPE.quick.json`, which never lets a real node through.
4. Run `bun run puni dash ops vm test TYPE...` for each type the change touches. It applies the type
   on a fresh test VM through guard (the VM masks the image's daily apt timers at boot, so no upgrade
   starts mid-test), applies again, verifies, breaks each case and repairs it, runs
   the scenarios, and writes a stamp for the type at the tree of `infra/ansible`. A break is judged
   by a verify of the probes alone, without the preview, and repaired by an apply of only the roles
   the case file's `roles` names for its cases (guard and base run in any apply); after the last
   break, one full apply must change nothing and one full verify find the VM just right. Breaks
   run in batches, one verify and one repair for each, unless their case says `break_alone` (the
   common case file's header says when); which run together is
   [`breakBatches`](../../libs/puni/dash/ops/src/infra-test-breaks.ts#breakBatches)'s to say. The
   pull request carries the summary it prints for each type. `bun run puni dash ops node list` names
   the nodes, and with `--inventory test-vms` the test VMs that are up.
5. A real node's live apply (`puni dash ops node converge NODE --apply`) refuses without a passing
   full stamp for its type at the tree it applies.
6. After a real apply, and to check a real node at any time, run
   `bun run puni dash ops node verify NODE`; it only reads.

A type's test VM applies the `test-vars.json` beside its case file, such as
[`infra/ansible/tests/bast/test-vars.json`](../../infra/ansible/tests/bast/test-vars.json), filled for each VM
with the values [`PuniTestVmsResource`](../../libs/puni/dash/ops/src/contract.ts#PuniTestVmsResource)
makes.
