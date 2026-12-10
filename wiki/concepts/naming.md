---
puni-doc-type: wiki-page
title: Naming
read-when: naming or shaping a function, type, parameter or option, or reviewing names
---

# Naming

The `naming` criterion of the `code-quality@2` review template is the guideline; lint refuses a bare
boolean argument, an acronym written in capitals, and an exported type without the `Puni` prefix.
What neither holds is this repository's precedent:

- A factory is `create…`, a reader that may touch the file system is `read…`, a rule's verdict is
  `judge…`, a list is `list…`.
- A name held outside the code keeps its spelling: a key in a record, a run or an inventory, or a
  field carrying a command-line option. Filed schema versions do not change.
- Swift's argument labels, `make…` factories and initializers have no TypeScript form; options
  objects, `create…` and factory functions stand in for them.
