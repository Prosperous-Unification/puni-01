---
puni-doc-type: wiki-page
title: Dependency injection
read-when: giving a library services, or deciding what it requires and exports
---

# Dependency injection

The container is di-bag. A library with services has:

- `module.ts`: one sealed module labelled with its project name.
- `module.check.ts`: installs it beside a typed fixture per requirement and ends in
  `verifyGraphAtCompileTime() satisfies void`.
- `contract.ts`: its `…Requirements` and `…Exports`; exported keys carry the library's prefix.

A requirement no module provides belongs in a shared library; host services come from
`libs/puni/shared/adapters`.

The env exists only in the call container
[`callService`](../../libs/puni/shared/service/src/service.ts#callService) opens;
[composition.ts](../../apps/puni/cli/src/composition.ts) is the one graph. How a test installs a
module is [writing a test](../how-to/write-a-test.md).
