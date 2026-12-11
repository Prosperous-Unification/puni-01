---
puni-doc-type: wiki-page
title: Glossary
read-when: naming a concept the code, records and pages share, or meeting a term you do not know
---

# Glossary

Look up a term before naming a concept shared across code, records and pages.
`puni burokrat wiki glossary <term>` finds an entry by its term or alias regardless of case.
Run it without an argument to list the terms.

An entry is a `##` heading holding the term, whose anchor is the link to it, then its definition,
linking the code that holds the concept where there is one. A `- Aliases:` line lists other names
a lookup finds it by. A `- Rejected:` line lists wording that only ever means this term.
`puni burokrat check` flags it when written on one line of wiki prose outside code and double quotes.
Review judges words with several meanings, such as task, in context.

A change that renames a term or changes its meaning changes its entry, and every page, name and
link that uses it, in the same commit.

## Leaf

A plan work item that the build delivers as a unit, numbered as `010` or `020.3`. Its fields are those of
[`PuniPlannedLeaf`](../../libs/puni/shared/plan/src/leaf-schedule.ts#PuniPlannedLeaf).

- Aliases: plan leaf

## Point

A question a plan or a review settles: its options, the forecast of each, and how it was
resolved, as [`PuniWorkflowPoint`](../../libs/puni/shared/points/src/point.ts#PuniWorkflowPoint)
holds it.

- Aliases: decision point

## Record

A Markdown file of the records repository, which holds the system's past and future while this
repository holds what it is now. Each is of one kind, filed in the directory
[`recordDirectories`](../../libs/puni/shared/checkout/src/record-directories.ts#recordDirectories)
gives that kind.

## Run

One execution of a workflow, kept in a store of its own. Its state and task attempts are recorded in
[`PuniGraphRunRecord`](../../libs/puni/shared/workflow/src/contract.ts#PuniGraphRunRecord).

- Aliases: workflow run
