---
puni-doc-type: wiki-page
title: The status of a record
read-when: filing or moving a record, reading where one lies, or changing what its front matter says
---

# The status of a record

A record lies in the directory of its status;
[`PuniRecordPlace`](../../libs/puni/shared/checkout/src/record-directories.ts#PuniRecordPlace) and
[`recordStatuses`](../../libs/puni/shared/checkout/src/record-directories.ts#recordStatuses) say what
its name and statuses are. Their numbers show the usual order; a record may skip one or go back.
`puni burokrat record status PATH STATUS` moves a record and commits nothing.
