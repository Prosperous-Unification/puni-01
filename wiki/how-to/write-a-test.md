---
puni-doc-type: wiki-page
title: Writing a test
read-when: choosing the test that proves a change, its priority or the smoke tests, or how a test reaches the host
---

# Writing a test

Prove a behaviour at the narrowest seam that shows it. A shared or group library's own tests are
the model, and the helpers are the exports of `@puni-monorepo/shared-testing`.

Every test carries a priority. `puni burokrat priorities` prints how a test is tagged, that a lower number is a higher priority, what each
level covers, how to run one level, and how the smoke tests are chosen; all of it is
[`testPriorities`](../../libs/puni/burokrat/check/src/test-priorities.ts#testPriorities) and the
constants beside it. The `puni/test-priority` lint rule of [eslint.config.js](../../eslint.config.js)
refuses a test under no level or under two.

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
- **A property test**, with `fast-check`, when a rule must hold over every input and examples
  would miss a case, as `libs/puni/shared/plan/src/leaf-schedule.test.ts`.
- **A port contract**: the `*-contract.test.ts` suites of `libs/puni/shared/testing/src` run every
  implementation of a port that has one.
