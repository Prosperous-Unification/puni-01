import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describeCause, reportFailure } from '@puni-monorepo/shared-failures';

/**
 * Where `PUNI_FAILURE_REPORT` sends the full redacted report of an unexpected failure:
 *
 * - `auto`, the default: a file, and stderr too unless stderr is a terminal, so an agent, CI or a
 *   pipe reads the report inline while a person reads one line naming the file.
 * - `stderr`: stderr only, no file.
 * - `file`: the file only.
 * - `both`: stderr and the file, terminal or not.
 */
export const failureReportModes = ['auto', 'stderr', 'file', 'both'] as const;

type PuniFailureReportMode = (typeof failureReportModes)[number];

type PuniWrittenReport = { readonly path: string } | { readonly lost: string };

/** What reporting an unexpected failure needs of the process, so a test can stand in for it. */
export interface PuniUnexpectedFailureHost {
  /** The value of `PUNI_FAILURE_REPORT`; unset or empty is `auto`. */
  readonly mode: string | undefined;
  readonly stderrIsTerminal: boolean;
  stderr(text: string): void;
  writeReport(reference: string, text: string): PuniWrittenReport;
}

function isMode(value: string): value is PuniFailureReportMode {
  return (failureReportModes as readonly string[]).includes(value);
}

/** An unknown value is warned of, and read as `auto`, so a crash report is never lost to it. */
function readMode(host: PuniUnexpectedFailureHost): PuniFailureReportMode {
  const { mode } = host;
  if (mode === undefined || mode === '') return 'auto';
  if (isMode(mode)) return mode;
  host.stderr(
    `warning: PUNI_FAILURE_REPORT is ${JSON.stringify(mode)}, none of ${failureReportModes.join(', ')}; reporting as auto\n`,
  );
  return 'auto';
}

/**
 * Reports an unexpected failure: the full redacted corj report on stderr or in a private file, as
 * {@link failureReportModes} says, then, last on stderr, one line naming its reference and where
 * the report is. A file that cannot be written puts the report on stderr, so it is never lost.
 * Nothing goes to stdout; the caller sets exit code 3.
 */
export function reportUnexpectedFailure(
  caught: unknown,
  command: string,
  host: PuniUnexpectedFailureHost,
): void {
  const mode = readMode(host);
  const reporting = reportFailure(caught, { command });
  const line = (reference: string, where: string): void => {
    host.stderr(`error: unexpected failure, reference ${reference}, report ${where}\n`);
  };
  if (!reporting.reported) {
    line(reporting.occurrenceId, `lost: ${reporting.reason}`);
    return;
  }
  const { occurrence_id: reference, diagnostic } = reporting.reports;
  const text = `${JSON.stringify(diagnostic)}\n`;
  const printed =
    mode === 'stderr' || mode === 'both' || (mode === 'auto' && !host.stderrIsTerminal);
  if (printed) host.stderr(text);
  if (mode === 'stderr') {
    line(reference, 'above');
    return;
  }
  const written = host.writeReport(reference, text);
  if ('path' in written) {
    line(reference, written.path);
    return;
  }
  if (!printed) host.stderr(text);
  line(reference, `lost: ${written.lost}`);
}

/** Writes the report to a file only this user can open, under the temporary directory. */
export function writeReportFile(reference: string, text: string): PuniWrittenReport {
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
