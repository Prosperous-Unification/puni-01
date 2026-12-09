#!/usr/bin/env bun
import { isatty } from 'node:tty';
import { unexpectedFailureExitCode } from '@puni-monorepo/shared-command';
import { reportUnexpectedFailure, writeReportFile } from './unexpected-failure';

let selected = 'unparsed';

/** Exit code 3, the report where `PUNI_FAILURE_REPORT` sends it; see `reportUnexpectedFailure`. */
function exitOnUnexpectedFailure(caught: unknown): void {
  process.exitCode = unexpectedFailureExitCode;
  reportUnexpectedFailure(caught, selected, {
    mode: process.env['PUNI_FAILURE_REPORT'],
    stderrIsTerminal: isatty(2),
    stderr: (text) => {
      process.stderr.write(text);
    },
    writeReport: writeReportFile,
  });
}

process.on('unhandledRejection', exitOnUnexpectedFailure);
process.on('uncaughtException', exitOnUnexpectedFailure);

try {
  const { runProcess } = await import('./main');
  await runProcess((selection) => {
    selected = selection;
  });
} catch (caught) {
  exitOnUnexpectedFailure(caught);
}
