---
puni-doc-type: wiki-page
title: Failures
read-when: deciding how code reports something going wrong, or which exit code a command returns
---

# Failures

Every failure is one of three.

- **A modelled failure** is a `defineException` kind in its library's `failures.ts`, tagged
  `puni/<alias>/<Kind>` after the library's `@puni-monorepo/<alias>`.
- **A repository defect** is a modelled failure of the repository's own inputs; see
  [defect.ts](../../libs/puni/shared/failures/src/defect.ts).
- **Anything else** propagates, uncaught, to `exitOnUnexpectedFailure` in
  [entrypoint.ts](../../apps/puni/cli/src/entrypoint.ts), the one catch-all.

[`PuniCommandExitCode`](../../libs/puni/shared/command/src/command.ts#PuniCommandExitCode) says what
each exit code means.
