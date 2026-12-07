---
puni-doc-type: wiki-page
title: Naming
read-when: naming or shaping a function, type, parameter or option, or reviewing names
---

# Naming

puni follows the [Swift API Design Guidelines](https://www.swift.org/documentation/api-design-guidelines/),
adapted to TypeScript and to this repository's precedent. The goal is clarity at the point of use:
a call says what it does and to what, without opening the declaration. Clarity beats brevity.

## Side effects

- A function that changes something is an imperative verb, such as `removeWorktree`.
- One that only returns a value is named by that value, as a noun phrase ([`linksOf`](../../libs/puni/burokrat/record/src/candidate-document.ts#linksOf),
  [`kindOf`](../../libs/puni/burokrat/record/src/candidate-document.ts#kindOf)) or a past participle ([`sortedRoutes`](../../libs/puni/shared/workflow/src/graph-routes.ts#sortedRoutes)). A pure function never takes an
  imperative verb that suggests it changes its argument, such as "add points" for what
  [`pointsWith`](../../libs/puni/shared/points/src/finding.ts#pointsWith) returns.
- Precedent: a factory is `create…`, a reader that may touch the file system is `read…`, a rule's
  verdict is `judge…`, a list is `list…`.

## Booleans

A boolean value, property or function reads as an assertion about its subject: `isEmpty`,
[`hasStatus`](../../libs/puni/shared/records/src/records-schema.ts#hasStatus), [`waitsForOwner`](../../libs/puni/workflow/builtins/src/point-tasks.ts#waitsForOwner), [`pathsOverlap`](../../libs/puni/shared/plan/src/leaf-schedule.ts#pathsOverlap).

## Arguments

An argument the call site cannot tell from its neighbours is named. A bare `true` or `false`
argument is refused by lint; pass a string-literal value (`'fresh'`) or an options field
(`{ force: true }`) instead. Arguments that cannot usefully be told apart, as in `max(a, b)`, stay
positional; so does an argument that completes the phrase of the name, as in
`removeWorktree(path)`. A third-party API keeps its own parameters: lint lets Optique's
`withDefault` and TypeScript's `createSourceFile` take a bare boolean.

## Words

- Include every word that avoids ambiguity; omit words that repeat the type.
- Name a variable or parameter by its role (`greeting`, `supplier`), not its type (`string`).
- No abbreviation that is not a term of the trade: `id`, `url`, `env`, `pid`, `ref`, `repo` and
  `args` are terms; "ctx", "idx" and "argList" are not.
- A name held outside the code keeps its spelling: a key in a record, a run or an inventory, or
  a field carrying a command-line option. Filed schema versions do not change.
- Keep a term's established meaning, and one word for one meaning across the code.
- Case: `PascalCase` for types, `camelCase` for the rest, and an acronym as a word
  ([`parseJson`](../../libs/puni/shared/checkout/src/json.ts#parseJson), [`githubUrlPattern`](../../libs/puni/shared/checkout/src/registry.ts#githubUrlPattern)), as TypeScript's own precedent has it rather than Swift's.

## Where Swift and puni differ

Swift asks for a doc comment on every declaration. puni keeps one only where a name and type
cannot speak ([Comments](comments.md)), and caps JSDoc's share of the code. Swift's test still
holds: an API that cannot be named or summarized simply is badly designed, whether or not the
summary is written down. Swift's argument labels, `make…` factories and initializers have no
TypeScript form; options objects, `create…` and factory functions stand in for them.

## Who judges

Lint judges bare boolean arguments and the `Puni` prefix of exported types. The `naming`
criterion of the `code-quality` review template, from version 2, judges the rest, in a review
and in a plan's final review.
