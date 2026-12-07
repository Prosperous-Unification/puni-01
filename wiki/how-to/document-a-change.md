---
puni-doc-type: wiki-page
title: Documenting a change
read-when: finishing a change that adds, renames or removes something an agent would need to know
---

# Documenting a change

Documentation changes in the same commit as the code; rules 1 and 2 of
[`AGENTS.md`](../../AGENTS.md) say what the repository keeps and where each fact goes, and
[comments](../concepts/comments.md) says what a comment may hold.

1. **Find what the change made untrue.** `git grep -n <old name>` for every name, path, command
   and behaviour it renamed, moved or removed. The gate catches stale backticked symbols, paths
   and commands, but not prose. Rewrite each untrue line or delete it.
2. **Keep each library's `readWhen` and `readFirst` true** when its job changes, as
   [documentation](../concepts/documentation.md#read-when-lines) says.
3. **Change pages by their `read-when`.** A fact that fits an existing page's `read-when` goes
   there. A page with nothing left that only it holds is deleted.
4. **`bun run puni burokrat wiki map`** shows what an agent will see.
