---
puni-doc-type: wiki-page
title: File kinds
read-when: deciding which kind a new file is, or what a file of a kind may import
---

# File kinds

Every source file but a test has one kind: its suffix, or a wiring name at a library's source
root. The kind says what the file is for; [eslint.config.js](../../eslint.config.js) holds what
each kind may import (`forbiddenKinds`, `forbiddenByWiring`) and refuses the rest under `lint`.

- **command** (`.command.ts`): one command's Optique parser and its binding: `input` from the parsed
  request to its service's input, `print` from the service's output to text and an exit code; or
  the output its group's commands share; or, in `libs/puni/shared/records`, what every command that
  files a record is built from.
- **feature** (`.feature.ts`): one capability a user asks for, returning a modelled outcome.
- **rule** (`.rule.ts`): one judgement, from a reading to findings.
- **resource** (`.resource.ts`): the invariants of one aggregate.
- **repository** (`.repository.ts`): runtime access implementing a port, in
  `libs/puni/shared/adapters`, or loading a plugin library's tool, in that library.
- **port** (`.port.ts`): an interface a repository implements, in `libs/puni/shared/ports`.
- **wiring**: `contract.ts`, `failures.ts`, `group.ts`, `index.ts`, `module.ts`,
  `module.check.ts`. `module.ts` imports only files of a kind and the wiring, so nothing it
  registers escapes the kind rules.
- **domain**: any other name; pure code importing no kind and no runtime.

The kinds form three layers, as a server's do. The **CLI** layer is the commands: they normalize
flags into an input and format what comes back as text and an exit code, and
[`runCliCommand`](../../libs/puni/shared/command/src/run-cli-command.ts#runCliCommand) runs every command between the
two, so refusals and defects print one way. The **service** layer is the features: each group's
services take one bag, `{ input, env }`, and answer `{ output }`, success data rather than text, as
[`PuniService`](../../libs/puni/shared/service/src/service.ts#PuniService) says; calling one adds `meta`. The **repository** layer is the ports and the repositories behind them: every source
outside the process, chosen by the host.

The direction is command → feature → rule → resource → port. A command sees its feature only as a
`contract.ts` type; `module.ts` joins them. Only repositories and the app reach the runtime,
ambient time and the console included: library code that needs the time declares `clock: Clock`
in its requirements, as `records.resource.ts` does, and prints only through a command's [`PuniCommandIo`](../../libs/puni/shared/command/src/command.ts#PuniCommandIo).

Which libraries there are and what they may import of each other is
[libraries](libraries.md); how `module.ts` joins the kinds is
[dependency injection](dependency-injection.md).
