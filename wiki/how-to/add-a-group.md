---
puni-doc-type: wiki-page
title: Adding a group
read-when: adding a command group that has no library yet
---

# Adding a group

Each command group is one library at `libs/puni/<role>/<group>`, shaped as
[libraries](../concepts/libraries.md) says. `libs/puni/dash/ops` is the model for one with commands;
a planned group with none, such as `libs/puni/dash/mcp`, for one without.

## Steps

1. `libs/puni/<role>/<group>/project.json` and `tsconfig.json`, shaped like those of
   `libs/puni/dash/ops`: name `puni-<role>-<group>`, tags `scope:<role>` and `type:group`, the
   targets `test`, `lint`, `typecheck` and `puni-bur-check` as empty objects, and `metadata`
   with `readWhen` and `readFirst` as
   [documentation](../concepts/documentation.md#how-an-agent-finds-it) says. While the group
   has no commands, `readWhen` says what it is for ("adding a command that …") and `readFirst` is
   its `group.ts`.
2. `tsconfig.base.json`: the alias `@puni-monorepo/<role>-<group>` for its `index.ts` in `paths`.
3. Its source: `group.ts` exporting `<group>Parser` (a group that is itself the command exports its
   command's parser instead) and `index.ts`, exporting only the `…Exports` type and its command signatures (as [`PuniOpsCommandSignatures`](../../libs/puni/dash/ops/src/contract.ts#PuniOpsCommandSignatures)),
   the parser, the commands table and the module. A group with no commands yet has only these two, its parser `constant` of the help
   request, and a `group.test.ts` that the bare group parses to it. With commands it adds
   `contract.ts`, `failures.ts` when needed, the commands and features of
   [adding a command](add-a-command.md), and `module.ts` with `module.check.ts`.
4. `root-parser.ts`: `command('<group>', <group>Parser, { brief })` in the role's parser, inside an
   `or(…)` once the role has two groups.
5. `composition.ts`, once it has a module: the module in the last `withInstalledModules`, and its
   services table in `puniServices`.
6. `main.ts`, once it has commands: its command signatures in [`PuniAllCommandSignatures`](../../apps/puni/cli/src/main.ts#PuniAllCommandSignatures)
   and its commands table in [`puniCommandBindings`](../../apps/puni/cli/src/main.ts#puniCommandBindings). A
   bare group needs nothing more: [`runPuni`](../../apps/puni/cli/src/main.ts#runPuni) prints the
   help of every help request.
7. The [tests](add-a-command.md#tests) of each command, and the bare group in `main.test.ts`'s
   `a bare %s prints its help`.
8. `bun run fix`, then `bun run gate`.
