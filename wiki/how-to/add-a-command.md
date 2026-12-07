---
puni-doc-type: wiki-page
title: Adding a command
read-when: adding a command to a group that already has a library
---

# Adding a command

A command line is `puni <role> <group> [<sub-group>] <command>`; each group is one library, and
[file kinds](../concepts/kinds.md) says what each kind of file may do. The worked examples are
`libs/puni/dash/ops` (a sub-group of two commands) and `libs/puni/burokrat/check` (a group that is
itself the command). The group's own files are the model; read them before writing yours. A group
with no library yet starts at [adding a group](add-a-group.md).

## In the group's library

The first command of a group with none also adds what step 3 of
[adding a group](add-a-group.md#steps) lists for a group with commands, and step 5 there.

1. `contract.ts`: the request type `{ readonly kind: '<group> <sub-group> <command>'; … }`, its kind
   the command's path, and the command's entry in the group's command signatures ([`PuniOpsCommandSignatures`](../../libs/puni/dash/ops/src/contract.ts#PuniOpsCommandSignatures) in
   `libs/puni/dash/ops`): its request, its
   service's input and its output, which is success data only.
2. `<command>.command.ts`: export `<command>Parser`, an Optique parser yielding the request, and the
   command's [`PuniCommandBinding`](../../libs/puni/shared/command/src/command.ts#PuniCommandBinding): `input` turns the
   request into the service's input, `print` writes the output and answers the exit code. JSDoc
   says every outcome.
3. The work goes in a `.feature.ts`, failures in `failures.ts`; the command's service joins the
   group's services factory, named by its path. A refusal is
   [`refuseCall`](../../libs/puni/shared/service/src/failures.ts#refuseCall) (exit 2), a defect
   [`defectCall`](../../libs/puni/shared/service/src/failures.ts#defectCall) (exit 1). A command that
   files a record builds on `@puni-monorepo/shared-records`, as `plan add` does.
4. `group.ts`: add `command('<command>', <command>Parser, { brief })` to the sub-group's `or(…)`, adding
   the `or` if it held one command, as `libs/puni/navigator/plan` does, and its binding to the
   group's command bindings. The brief, one sentence in Optique's `message` template, is the command's
   line in help. If the new command makes the group's brief, `readWhen` or `readFirst` untrue,
   rewrite them as [documentation](../concepts/documentation.md#how-an-agent-finds-it) says.
5. `module.check.ts`: supply any new requirement.

## In the app

6. `apps/puni/cli/src/sdk.ts`: the command in [`createPuniSdk`](../../apps/puni/cli/src/sdk.ts#createPuniSdk),
   `bind('<path>')` at its path. Dispatch and the services table come from the group's tables.

## Tests

Each seam as [writing a test](write-a-test.md) says:

7. The library test, beside the group's existing one, covering every outcome of the command through
   [`runTestCliCommand`](../../libs/puni/shared/testing/src/run-cli-command.ts#runTestCliCommand).
8. `apps/puni/cli/src/group-parsers.test.ts`: the command's lines parse; bad ones are refused.
9. `root-parser.test.ts`, which pins `--help` and
   [`listCommands`](../../libs/puni/shared/command/src/command-catalog.ts#listCommands).
10. A run of the command over real repositories, in process: its group's `*-commands.test.ts` in
    `apps/puni/cli/src`, through [`openInProcessPuni`](../../apps/puni/cli/src/in-process.test-host.ts#openInProcessPuni). Spawn the entrypoint only for what a
    process alone shows, as `ops-entrypoint.test.ts` does for a child attached to the terminal.

Then `bun run fix`, which formats, and `bun run gate`, which must exit 0.
