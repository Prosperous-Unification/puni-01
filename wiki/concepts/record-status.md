---
puni-doc-type: wiki-page
title: The status of a record
read-when: filing or moving a record, reading where one lies, or changing what its front matter says
---

# The status of a record

A record lies in the directory of its status;
[`PuniRecordPlace`](../../libs/puni/shared/checkout/src/record-directories.ts#PuniRecordPlace) and
[`recordStatuses`](../../libs/puni/shared/checkout/src/record-directories.ts#recordStatuses) say what
its name and statuses are. Their numbers show the usual order;
[`statusMoves`](../../libs/puni/shared/records/src/records-schema.ts#statusMoves) lists the moves a
record may make, and why each is allowed: some skip a status, and a confirmed record may go back to
a draft and a completed one back to in progress. `puni burokrat record status PATH STATUS` moves a
record and commits nothing, and refuses any other move; the records check names a record whose
`prev-status` and `status` are no such move.
