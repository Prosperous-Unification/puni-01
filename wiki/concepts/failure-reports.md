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

An unknown value is warned of and read as `auto`; a file that cannot be written puts the report
on stderr. In every case the last stderr line is
`error: unexpected failure, reference <id>, report <where>`, stdout gets nothing, and the report
is one JSON line whose `occurrence_id` is the reference.
