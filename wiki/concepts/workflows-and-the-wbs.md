---
puni-doc-type: wiki-page
title: Workflows and the WBS
read-when: making a workflow do a work item type's steps, or reading a run into a work breakdown structure
---

# Workflows and the WBS

A workflow can be the step model of a work item type in the platform's work breakdown structure
(WBS). puni keeps its own run state and posts it to the run's work item through a WBS server's MCP
endpoint, the platform's only door for machines, with `puni workflow sync`.

A task does a catalogue step when it has a
[`PuniTaskWbsStep`](../../libs/puni/shared/workflow/src/contract.ts#PuniTaskWbsStep); a run's work
item is its [`PuniRunSubject`](../../libs/puni/shared/workflow/src/contract.ts#PuniRunSubject).
[`planWbsSync`](../../libs/puni/shared/workflow/src/wbs-sync.ts#planWbsSync) says what is posted;
`puni workflow --help` lists the `describe`, `match`, `run`, `sync` and `status` commands.

A run task that waits on someone outside the run calls
[`blockTask`](../../libs/puni/shared/workflow/src/failures.ts#blockTask) instead of throwing.
