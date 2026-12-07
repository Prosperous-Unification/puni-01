---
puni-doc-type: wiki-page
title: File kinds
read-when: deciding which kind a new file is, or what a file of a kind may import
---

# File kinds

Every source file but a test has one kind: its suffix, or a wiring name at a library's source
root. What each kind may import is `forbiddenKinds` and `forbiddenByWiring` in
[eslint.config.js](../../eslint.config.js). What each is for:

- **command**: parses a request and prints an outcome, through
  [`runCliCommand`](../../libs/puni/shared/command/src/run-cli-command.ts#runCliCommand).
- **feature**: one capability a user asks for, returning a modelled outcome; a
  [`PuniService`](../../libs/puni/shared/service/src/service.ts#PuniService).
- **rule**: one judgement, from a reading to findings.
- **resource**: the invariants of one aggregate.
- **repository** and **port**: runtime access, and the interface it implements.
- **domain**: any other name; pure code.

The kinds form three layers, as a server's do: the CLI (commands), the service (features) and the
repository (ports and repositories, every source outside the process, chosen by the host).

Which libraries there are is [libraries](libraries.md); how `module.ts` joins the kinds is
[dependency injection](dependency-injection.md).
