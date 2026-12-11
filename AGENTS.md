---
puni-doc-type: agents
---

# puni-01

The PUNI platform: the `puni` CLI and the rules it enforces on every
repository it governs.

## Working here

- The gate is `bun run gate`; `bun run fix` repairs what a tool can. Bun and Nx only.
- Unsure where something lives? `bun run puni burokrat wiki map` prints one
  line per partition; `wiki map PARTITION` lists its libraries, each as the
  task it serves and the file to read first: its `readWhen` and `readFirst`
  in `project.json`, kept true when the library changes. A cross-library
  judgment no check, type or JSDoc can hold is a wiki page with a `read-when`
  line; `puni burokrat check` says where it goes.
- `--help` on any `puni` command says what it does; JSDoc on a symbol says why.
- Every commit, commit message and pull request here is public: no
  credentials, hostnames, addresses, personal data or record content.
- Records live in <https://github.com/Prosperous-Unification/puni-01-records>,
  cloned beside this repository as `../puni-01-records`.

## Rules

Navigator decides, Dash does, Burokrat judges: you do the work, the task sets
its scope and the gate judges it. Only the owner, the person you work for,
changes these rules; a task overrides one only by naming it. Checks back each rule, and
`puni burokrat principles` lists them; a failing check names the rule it breaks. A breach no
check catches is proposed as a check that backs its rule, and a new rule is proposed to the owner
as a record.

1. **State, not history.** This repository says what the system is now, and
   why wherever the reason still binds. Its past and its future (plans,
   research, rejected options, evidence) are records. What stops being true
   is deleted, not marked old.
2. **One home for every fact.** Find where a fact lives and change it there.
   A new one goes in the first of these that can hold it: a check or test, a
   type or name, JSDoc on the symbol, a wiki page. Copies are generated,
   never typed.
3. **Fail loudly.** What code requires and does not find (a file, a value, a
   tool) is an error that names it. An absence the design expects is a named
   case with a test. You are blocked only when no permitted route is left;
   then report what you tried.
4. **TypeScript on Bun.** Write repository scripts and first-party application
   servers in TypeScript and run them on Bun. Bun scripts may invoke shell
   commands and delegate to infrastructure shell helpers. Use a Bun TypeScript
   entry point for every custom script.
