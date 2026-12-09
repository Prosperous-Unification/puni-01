---
name: puni-infra-test
description: Use when changing infra/ansible (a playbook, role, case file or test script), before applying a real node with puni, or when asked whether a node is configured right.
puni-doc-type: product
---

# PUNI infra test

- **After changing `infra/ansible`**, commit, then run `puni dash ops test TYPE...` for each node
  type the change touches (`bast`, `plat`, `agent`, `agentproxy`; a change to a role every type
  runs touches them all). Paste each type's summary into the pull request. Every new behaviour
  gets a case in `infra/ansible/tests/TYPE/cases.yml`, with a `break` that makes it fail on a test
  VM, or a `no_break` saying why it has none.
- **Before applying a real node**, its type needs a passing test at the commit you apply:
  `puni dash ops converge NODE --apply` refuses without one and names the command to run.
- **After applying a real node**, run `puni dash ops verify NODE`: it must say the node is
  configured just right.
- **To check a real node at any time**, run `puni dash ops verify NODE`; it only reads.
