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
3. Run `bun run puni dash ops test TYPE...` for each type the change touches. It applies the type
   on a fresh test VM through guard, applies again, verifies, breaks each case and repairs it, runs
   the scenarios, and writes a stamp for the type at the tree of `infra/ansible`. The pull request carries
   the summary it prints for each type.
4. A real node's live apply (`puni dash ops converge NODE --apply`) refuses without a passing
   stamp for its type at the tree it applies.
5. After a real apply, and to check a real node at any time, run
   `bun run puni dash ops verify NODE`; it only reads.

A type's test VM applies the `test-vars.json` beside its case file, such as
[`infra/ansible/tests/bast/test-vars.json`](../../infra/ansible/tests/bast/test-vars.json), filled for each VM
with the values [`PuniTestVmsResource`](../../libs/puni/dash/ops/src/contract.ts#PuniTestVmsResource)
makes.
