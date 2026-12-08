---
puni-doc-type: wiki-page
title: Writing a test
read-when: deciding which test proves a change, or how a test reaches a module and the host
---

# Writing a test

Prove a behaviour at the narrowest seam that shows it. A shared or group library's own tests are
the model, and the helpers are the exports of `@puni-monorepo/shared-testing`.

Every test carries a priority, `[p10]`, `[p20]` or `[p30]` at the start of its title or of one
enclosing describe's. The `puni/test-priority` lint rule of
[eslint.config.js](../../eslint.config.js) says what each level means and refuses a test without
one. `bun run gate:smoke` runs the p10 tests of a few files, on every push to a branch.

- **A library test**, beside the code, over a memory host, as
  `libs/puni/dash/ops/src/ops.test.ts`. Cover every outcome of the command.
- **A parser test**, in `apps/puni/cli/src/group-parsers.test.ts`: the lines a command accepts and
  those it refuses.
- **An in-process run**, as `apps/puni/cli/src/resources-commands.test.ts`, through
  [`openInProcessPuni`](../../apps/puni/cli/src/in-process.test-host.ts#openInProcessPuni) over real
  repositories. It costs no process start, so a command gets one.
- **A spawned run**, as `apps/puni/cli/src/ops-entrypoint.test.ts`, only for what a process alone
  shows: the entrypoint's streams and exit codes, a child attached to the terminal, the
  environment. Spawn with `CLAUDECODE` and `AGENT` set to `0`, because Bun changes its output
  under agents.
- **A real repository pair**, when a memory host cannot model the git behaviour:
  [`writeProject`](../../libs/puni/shared/testing/src/repository-files.ts#writeProject) in a
  directory from
  [`removeScratchDirectoriesAfterEach`](../../libs/puni/shared/testing/src/scratch-directories.ts#removeScratchDirectoriesAfterEach).
- **A port contract**: the `*-contract.test.ts` suites of `libs/puni/shared/testing/src` run every
  implementation of a port that has one.
