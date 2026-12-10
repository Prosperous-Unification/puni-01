---
puni-doc-type: wiki-page
title: Naming
read-when: naming or shaping a function, type, parameter or option, or reviewing names
---

# Naming

The `naming` criterion of the `code-quality@2` review template, in
[review-templates.resource.ts](../../libs/puni/shared/records/src/review-templates.resource.ts), is
the guideline. Lint refuses a bare boolean argument, an exported type without the `Puni` prefix,
and an acronym in capitals in a declared variable, function, class or type name. What neither
holds is this repository's precedent:

- A factory is `create…`, a reader that may touch the file system is `read…`, a rule's verdict is
  `judge…`, a list is `list…`.
- Terms of the trade: `id`, `url`, `env`, `pid`, `ref`, `repo` and `args`; "ctx", "idx" and
  "argList" are not.
- Arguments that cannot usefully be told apart, as in `max(a, b)`, stay positional; so does one
  that completes the phrase of the name, as in `removeWorktree(path)`.
- A name held outside the code keeps its spelling: a key in a record, a run or an inventory, a
  field carrying a command-line option, or a key another API fixes (`toJSON`, `baseURL`). Filed
  schema versions do not change.
- Swift's argument labels, `make…` factories and initializers have no TypeScript form; options
  objects, `create…` and factory functions stand in for them.
