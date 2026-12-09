---
puni-doc-type: wiki-page
title: Failure reports
read-when: reporting a caught value, reading an exit-3 failure, or choosing where its report goes
---

# Failure reports

The details of a failure are a corj report, wherever they are written: made by
[`corj`](../../libs/puni/shared/failures/src/corj.ts#corj), the one configured maker, or by
[`reportFailure`](../../libs/puni/shared/failures/src/report-failure.ts#reportFailure), which
takes its limits and redaction from it. A line that only says why, such as an `error:` line, is
[`describeCause`](../../libs/puni/shared/failures/src/cause.ts#describeCause), redacted by the same
maker.

A refusal (exit 2) and a defect with its fix (exit 1) are one `error:` line; a failure a script
branches on exits with its own code instead, as
[`puniExitCodes`](../../libs/puni/shared/command/src/exit-codes.ts#puniExitCodes) and
`puni --help` list. Anything else that
ends the process, thrown, rejected unhandled or uncaught, exits 3: its report goes where
`PUNI_FAILURE_REPORT` says, as
[`failureReportModes`](../../libs/puni/shared/failures/src/unexpected-failure.ts#failureReportModes) lists:

| Value            | stderr                  | a file only this user can open |
| ---------------- | ----------------------- | ------------------------------ |
| `auto` (default) | unless it is a terminal | yes                            |
| `stderr`         | yes                     | no                             |
| `file`           | no                      | yes                            |
| `both`           | yes                     | yes                            |

`PUNI_FAILURE_UNREDACTED=1` also writes the report unredacted, for debugging, to `<reference>.raw.json`
in the same private directory and nowhere else.

An unknown value is warned of and read as `auto`; a file that cannot be written puts the report
on stderr. In every case the last stderr line is
`error: unexpected failure, reference <id>, report <where>`, stdout gets nothing, and the report
is one JSON line whose `occurrence_id` is the reference.

## Sinks scrub

Failure text is scrubbed where it is written, not only where it entered: every sink that persists
or sends it (the run stores, the journals, a workflow's progress, the WBS tool calls, the trace
sender) puts it through
[`scrubbedFields`](../../libs/puni/shared/failures/src/scrubbed-fields.ts#scrubbedFields), which
scrubs each field named in
[`failureTextFields`](../../libs/puni/shared/failures/src/scrubbed-fields.ts#failureTextFields)
and leaves a `report` as the maker made it. A converge log, plain text, is scrubbed whole. The
`puni/scrubbed-writes` lint rule refuses a write of any library or app file that skips this; its
JSDoc in `eslint.config.js` says what it judges. `tests/repository-failure-text.test.ts` places every repository as scrubbing or not, by name-free judgement. The gate's `postgres` part runs the run stores
contract against a PostgreSQL service.

## Run records and checkpoints

A workflow task's failure never reaches LangGraph as it was thrown:
[`reportingFailures`](../../libs/puni/shared/workflow/src/task-failure.ts#reportingFailures)
wraps every task, makes its report, and rethrows a
[`PuniTaskFailed`](../../libs/puni/shared/workflow/src/failures.ts#PuniTaskFailed) whose message is
the redacted reason and `(report <id>)`. So the checkpoint's `__error__` write, in SQLite or
PostgreSQL, holds only that line. The failed attempt in the run record keeps the reason and,
beside it as `report`, the full report whose `occurrence_id` is that id.

## Spans

A span that ends in error because of a caught failure (a failed attempt's, its step's, a stopped
step's or a converge step's) carries one `exception` event:
[`PuniSpanException`](../../libs/puni/shared/failures/src/span-exception.ts#PuniSpanException)
sets `exception.type`, the redacted `exception.message`, and `exception.corj`, the JSON of the
same redacted report. A span in error with no caught failure, such as a cancelled run's or an
attempt blocked by an impediment, has none.
