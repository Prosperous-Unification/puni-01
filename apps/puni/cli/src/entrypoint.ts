#!/usr/bin/env bun
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { isatty } from 'node:tty';
import { unexpectedFailureExitCode } from '@puni-monorepo/shared-command';
import {
  describeCause,
  type PuniWrittenReport,
  reportUnexpectedFailure,
} from '@puni-monorepo/shared-failures';

let selected = 'unparsed';

/** Writes the report to a file only this user can open, under the temporary directory. */
function writeReportFile(reference: string, text: string): PuniWrittenReport {
  const { uid } = userInfo();
  const directory = join(tmpdir(), `puni-failures-${String(uid)}`);
  const path = join(directory, `${reference}.json`);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const described = lstatSync(directory);
    if (!described.isDirectory() || described.uid !== uid || (described.mode & 0o077) !== 0) {
      return { lost: `${directory} is not a directory only this user can open` };
    }
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
  } catch (cause) {
    return { lost: describeCause(cause) };
  }
  return { path };
}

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
