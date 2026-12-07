---
puni-doc-type: wiki-page
title: Dependency injection
read-when: giving a library services, or deciding what it requires and exports
---

# Dependency injection

The container is di-bag. A library with services has `module.ts`, one sealed module labelled with
its project name, and `module.check.ts`, which installs it beside a typed fixture per requirement
and ends in `verifyGraphAtCompileTime() satisfies void`;
[layout.test.ts](../../tests/layout.test.ts) refuses a library with services and without both.

- `contract.ts` declares the module's `…Requirements`, what it needs from the graph, and its
  `…Exports`, what it offers. Exported keys carry the library's prefix, so two libraries never
  export the same key.
- A requirement no module provides belongs in a shared library; host services come from
  `libs/puni/shared/adapters`.
- `module.ts` registers each service in a `withServices` after those it uses, and lists the keys
  it exports.

## Lifetimes

A provider is scoped, one per container, unless it says otherwise. The host services are
`singleton:one-per-container-tree`, one instance shared by every container below the root. The
env is `scoped:one-per-container` and exists only in the child container that
[`callService`](../../libs/puni/shared/service/src/service.ts#callService) opens for one call,
which it replaces with that call's env and closes when the call ends, disposing what the call
acquired. The CLI runs every command in a call of its own the same way: [`runPuni`](../../apps/puni/cli/src/main.ts#runPuni)
prints through the command's binding, the static
[`puniCommandBindings`](../../apps/puni/cli/src/main.ts#puniCommandBindings)`[path]`, and resolves the
command's service from a call container whose env is rooted at the working directory.
Anywhere else the env throws
[`PuniEnvOutsideCall`](../../libs/puni/shared/service/src/failures.ts#PuniEnvOutsideCall). A singleton never depends on the env
or on anything bound to it: `di-bag` refuses that graph when it is compiled, and refuses the
singleton when untyped code resolves it. A test that puts memory
host services in place of the machine's uses `memoryHost(…).providers`, which are singletons too.

## The graph

[composition.ts](../../apps/puni/cli/src/composition.ts) is the one graph: host services, shared
modules, then group modules, resolved lazily. `composition.check.ts` verifies it at compile time;
`composition.test.ts` resolves every exported key. How a test installs a module is
[writing a test](../how-to/write-a-test.md).
