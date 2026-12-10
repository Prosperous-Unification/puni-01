---
puni-doc-type: wiki-page
title: The gate
read-when: the gate fails, a finding names a rule you do not know, or you change what the gate runs
---

# The gate

The `gate` and `gate:affected` scripts of [package.json](../package.json) say what the gate runs;
[rule-set.rule.ts](../libs/puni/burokrat/check/src/rule-set.rule.ts) says which rules
`puni burokrat check` applies, and [check-targets.test.ts](../tests/check-targets.test.ts) holds
the scripts, Nx targets and [ci.yml](../.github/workflows/ci.yml) jobs to each other.

## When it fails

- **`bun:check`**: this Bun is older than `.bun-version`, the Bun CI runs; install that one or a
  newer one. A newer Bun passes and says so: `bun run bun:pin` adopts it, writing its version into
  `.bun-version` and `bun-types`. It pins only a release, not a canary. The nodes run the same
  Bun: a test fails until `bun` in `infra/ansible/versions.json` names it, with the checksum of
  `bun-linux-x64.zip` from the release's `SHASUMS256.txt`.
- **`bun fmt --check`**: run `bun run fix`.
- **`gate:dead-code`**: [knip](../knip.jsonc) found a file no entry reaches or an export no
  other file imports. Delete the code, or drop the `export` of what only its own file uses; a
  file run by path, not imported, is an entry in knip.jsonc. Tests are entries, so code only
  tests reach counts as live: the gate does not find it.
- **`puni burokrat check`**: do what the finding's remedy says. Its rule's id, message and remedy
  are in `libs/puni/burokrat/check/src/rules/`; limits are constants in
  `libs/puni/burokrat/check/src/budgets.ts`, but for the map's
  [`indexWordBudget`](../libs/puni/shared/checkout/src/render-map.ts#indexWordBudget).
- **`puni burokrat check --commits <base>..<head>`**: a commit adds a credential or an address,
  even if a later commit removed it. A pushed commit is public, so rotate a credential first,
  then rewrite an unmerged branch, or, with `--merged` (main and tags), open a pull request
  removing it. Locally it needs `NX_BASE`: `NX_BASE=origin/main bun run gate:affected`.
- **lint, test, typecheck or build**: Nx names the failed task. Re-run it alone to see its output:
  `bunx nx run <project>:<target> --output-style=static`.
- **gate infra-lint**, a CI part only: `yamllint` and `ansible-lint` over `infra/ansible`, as
  configured by its `.yamllint` and `.ansible-lint`, the linters every converge runs too. Re-run
  it with `bun run infra:lint` after
  `pip install --require-hashes -r infra/ansible/controller/requirements.txt` in a virtual
  environment and `ansible-galaxy collection install -r infra/ansible/controller/collections.yml`.
- **Exit code 3** is an unexpected failure: the `error:` line names its reference and where its
  report is; [failure reports](concepts/failure-reports.md) says where `PUNI_FAILURE_REPORT`
  sends it.

The pre-commit hook runs only `puni burokrat check --staged`; CI judges everything else.

Fix the work, not the check. Raising a budget, skipping a test or disabling a rule weakens the
gate, which only the owner decides.
