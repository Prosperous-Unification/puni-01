#!/usr/bin/env bun
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { unexpectedFailureExitCode } from '@puni-monorepo/shared-command';
import { describeCause, reportFailure } from '@puni-monorepo/shared-failures';

let selected = 'unparsed';

function writeReport(reference: string, text: string): { path: string } | { lost: string } {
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

/** Bun's `ResolveMessage` hides `message` and `stack` behind getters a report never runs. */
function readReportable(caught: unknown): unknown {
  if (!(caught instanceof Error)) return caught;
  const plain = (key: 'message' | 'stack'): boolean => {
    const field = Object.getOwnPropertyDescriptor(caught, key);
    return field !== undefined && 'value' in field;
  };
  if (plain('message') && plain('stack')) return caught;
  try {
    const snapshot = new Error(caught.message, { cause: caught });
    snapshot.name = caught.name;
    snapshot.stack = caught.stack ?? `${caught.name}: ${caught.message}`;
    return snapshot;
  } catch {
    // A getter that throws leaves the error as it is: the report still names its constructor.
    return caught;
  }
}

function exitOnUnexpectedFailure(caught: unknown): void {
  process.exitCode = unexpectedFailureExitCode;
  const reporting = reportFailure(readReportable(caught), { command: selected });
  const line = (reference: string, where: string): void => {
    process.stderr.write(`error: unexpected failure, reference ${reference}, report ${where}\n`);
  };
  if (!reporting.reported) {
    line(reporting.occurrenceId, `lost: ${reporting.reason}`);
    return;
  }
  const { occurrence_id: reference, diagnostic } = reporting.reports;
  const text = `${JSON.stringify(diagnostic)}\n`;
  if (process.env['PUNI_FAILURE_REPORT'] === 'stderr') {
    process.stderr.write(text);
    line(reference, 'above');
    return;
  }
  const written = writeReport(reference, text);
  line(reference, 'path' in written ? written.path : `lost: ${written.lost}`);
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
