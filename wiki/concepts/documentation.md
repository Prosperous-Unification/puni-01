---
puni-doc-type: wiki-page
title: Documentation
read-when: writing documentation, or deciding where a fact, a reason or a procedure belongs
---

# Documentation

This documentation is for agents working in this repository; product documentation serves
another audience.

## What is worth writing

Context costs an agent on every read, and a stale line misleads more than a missing one. Write
only what an agent cannot infer from the code and would get wrong without: a convention, a
boundary, a reason that still binds, an order of steps. Never write an overview of what the code
shows, a copy of a fact that has a home, or history.

## Where it goes

AGENTS.md rule 2 orders the homes of a fact. A fact that changes with exactly one library is
JSDoc on its symbols, holding only what [comments](comments.md) may; only what spans libraries
is a wiki page. A page links to the symbol, test or config entry that holds a fact rather than
restating it. [`docTypes`](../../libs/puni/shared/checkout/src/doc-types.ts#docTypes) says where
each type of file may live.

## Read-when lines

A `read-when` line names the task that should open the file, not what it holds: it is the only
text an agent weighs before choosing. The map,
[render-map.ts](../../libs/puni/shared/checkout/src/render-map.ts), is built from these lines.

No check judges whether a line is true: a change that falsifies one rewrites or deletes it in
that commit, as [documenting a change](../how-to/document-a-change.md) says.
