---
puni-doc-type: wiki-page
title: Comments
read-when: writing or reviewing a doc comment, or the JSDoc share test fails
---

# Comments

A doc comment holds only what the name, the type and the tests cannot say:

- why the code is so, where the reason still binds;
- a unit or a format that no name or branded type carries;
- an invariant the type does not enforce;
- what happens on failure or absence;
- a link the reader needs.

Anything else is moved or deleted. A unit or a format goes into a name, such as a `…Millionths` suffix, or a
branded type; a rule goes into a test or a check. A comment that says what its name already
says is deleted. No rule asks for a comment on every export: `jsdoc/require-jsdoc` applies only
to declarations in a library's `index.ts`, and `jsdoc/informative-docs` refuses a comment that
repeats its name.

[jsdoc-share.test.ts](../../tests/jsdoc-share.test.ts) caps JSDoc at a share of production
lines. When it fails, cut comments by the list above; raising the limit weakens the gate, which
only the owner decides. The `comments` criterion of the `code-quality` review template judges
the same list.
