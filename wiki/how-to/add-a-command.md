---
puni-doc-type: wiki-page
title: Adding a command
read-when: adding a command to a group that already has a library
---

# Adding a command

Copy a command of the same shape and read the group's own files first: `libs/puni/dash/ops` has
commands and sub-groups ([`opsCertsCaParser`](../../libs/puni/dash/ops/src/certs.command.ts#opsCertsCaParser)), `libs/puni/burokrat/check` is a
group that is itself the command. The compiler, `layout.test.ts`, `root-parser.test.ts`,
`composition.test.ts` and `sdk.test.ts` fail until every table names the new command.

1. `contract.ts`: the request, whose `kind` is the full path (`'dash ops certs ca'`), and the entry
   in the group's signatures, as [`PuniOpsCommandSignatures`](../../libs/puni/dash/ops/src/contract.ts#PuniOpsCommandSignatures).
   The output is success data only; failures are thrown.
2. `<file>.command.ts`: the parser and its
   [`PuniCommandBinding`](../../libs/puni/shared/command/src/command.ts#PuniCommandBinding).
3. The work in a `.feature.ts`, failures in `failures.ts`: a refusal is
   [`refuseCall`](../../libs/puni/shared/service/src/failures.ts#refuseCall), a defect
   [`defectCall`](../../libs/puni/shared/service/src/failures.ts#defectCall). A command that files a
   record builds on `@puni-monorepo/shared-records`, as `plan add` does.
4. `group.ts`: the command and its binding. Its brief is one sentence. If the command makes the
   group's brief, `readWhen` or `readFirst` untrue, rewrite them as
   [documentation](../concepts/documentation.md#read-when-lines) says.
5. `module.check.ts`, then [`createPuniSdk`](../../apps/puni/cli/src/sdk.ts#createPuniSdk).

## Tests

As [writing a test](write-a-test.md) says:

6. A library test beside the group's, covering every outcome of the command through
   [`runTestCliCommand`](../../libs/puni/shared/testing/src/run-cli-command.ts#runTestCliCommand).
7. Its accepted and refused lines in `apps/puni/cli/src/group-parsers.test.ts`.
8. An in-process run in its group's `*-commands.test.ts`, through
   [`openInProcessPuni`](../../apps/puni/cli/src/in-process.test-host.ts#openInProcessPuni).
