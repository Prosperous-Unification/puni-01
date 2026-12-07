---
puni-doc-type: wiki-page
title: Adding a group
read-when: adding a command group that has no library yet
---

# Adding a group

Each command group is one library at `libs/puni/<role>/<group>`, shaped as
[libraries](../concepts/libraries.md) says. Copy `libs/puni/dash/ops` for a group with commands and
`libs/puni/dash/mcp` for one without; the burokrat rules, `layout.test.ts`, `root-parser.test.ts`
and the compiler judge the copy.

## Steps

1. `project.json` and `tsconfig.json` like ops': name `puni-<role>-<group>`, tags `scope:<role>` and
   `type:group`. A group with no commands has `readWhen` "adding a command that …" and `readFirst`
   its `group.ts`.
2. `tsconfig.base.json`: the alias `@puni-monorepo/<role>-<group>` for its `index.ts`.
3. `group.ts` and `index.ts`, as mcp has them; a group with no commands also has its
   `group.test.ts`. With commands, follow [adding a command](add-a-command.md).
4. `root-parser.ts`: the group in the role's parser.
5. Once it has a module, `composition.ts`; once it has commands, `main.ts`.
6. A bare group goes in `main.test.ts`'s `a bare %s prints its help`.
