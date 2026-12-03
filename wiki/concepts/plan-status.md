---
puni-doc-type: wiki-page
title: The status of a plan
read-when: filing or moving a plan, reading where a plan lies, or changing what a plan's front matter says
---

# The status of a plan

A plan lies in the directory of its status and keeps its name when it moves.
[`RecordPlace`](../../libs/puni/shared/checkout/src/record-directories.ts#RecordPlace) says what that
name is. Records name a plan by it, so a move breaks no link and no digest.

- What a run files in force is `confirmed`; what ends any other way stays a `draft`.
- `puni navigator plan status PATH STATUS` moves a plan. It commits nothing.
- [`authorOf`](../../libs/puni/shared/records/src/record-author.ts#authorOf) says who filed or moved
  it, from the call's env.
- Front matter is written as YAML; a value YAML would read otherwise is in quotes.
