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

## Filing from a source repository

The source checkout's `puni.json` selects the `system-records` repository.
Independent source checkouts can select the same records repository. The filing
commands read a body from `--body-file`, or an SDK caller can supply the body it
obtained from another data source. The record still names the source checkout's
commit. A workflow publishing to the records repository keeps its pinned
destination and checks commit ancestry before updating the remote branch.

## Owner points

A current research draft carries one `json puni-points` block. Use an empty
`points` list only when the draft has no question or decision for the owner.
The block can also accompany any other record kind. A plan of form 2 already
carries its points inside the plan data. A form-2 plan can hold scored,
unresolved decisions with a `draft` outcome, without claiming an ended run
or acceptance. A completed plan filed before form 2 can still be read
without that data.

To take questions from a research record through the owner queue, run the
`review` workflow with `template=stress`, `resolve=owner`, and a subject
of the form `records: <path in the records repository>`. The workflow
finds and merges points, scores them in a fresh session, and hands the
remaining points to the owner. When a resolution changes the report, the
workflow verifies the report before filing it. The filed points keep the
scores, answers, and any verification evidence. A question can carry all
its weight on `other` when there are no known answers yet.
