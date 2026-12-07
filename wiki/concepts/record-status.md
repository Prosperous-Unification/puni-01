---
puni-doc-type: wiki-page
title: The status of a record
read-when: filing or moving a record, reading where one lies, or changing what its front matter says
---

# The status of a record

A record lies in the directory of its status and keeps its name when it moves.
[`PuniRecordPlace`](../../libs/puni/shared/checkout/src/record-directories.ts#PuniRecordPlace) says what that
name is. Records name each other by it, so a move breaks no link and no digest.

- [`recordStatuses`](../../libs/puni/shared/checkout/src/record-directories.ts#recordStatuses) lists the
  statuses, the same for every kind, and what they mean. Their numbers show the order they are usually
  taken in; a record may skip one or go back.
- [`firstStatuses`](../../libs/puni/shared/checkout/src/record-directories.ts#firstStatuses) gives the
  status a record is filed in.
  [`statusOfOutcome`](../../libs/puni/shared/checkout/src/record-directories.ts#statusOfOutcome) gives that of
  a record a run files.
- `puni burokrat record status PATH STATUS` moves a record. It commits nothing.
- [`authorOf`](../../libs/puni/shared/records/src/record-author.ts#authorOf) says who filed or moved
  it, from the call's env.
- Front matter is written as YAML; a value YAML would read otherwise is in quotes.
