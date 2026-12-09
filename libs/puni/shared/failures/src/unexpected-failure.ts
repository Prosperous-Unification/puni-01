import { corj } from './corj';
import { reportFailure } from './report-failure';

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

export type PuniWrittenReport = { readonly path: string } | { readonly lost: string };

/** What reporting an unexpected failure needs of the process, so a test can stand in for it. */
interface PuniUnexpectedFailureHost {
  /** The value of `PUNI_FAILURE_REPORT`; unset or empty is `auto`. */
  readonly mode: string | undefined;
  readonly stderrIsTerminal: boolean;
  /** The value of `PUNI_FAILURE_UNREDACTED`: `1` also writes the unredacted report, unset, empty or `0` does not. */
  readonly unredacted: string | undefined;
  stderr(text: string): void;
  writeReport(reference: string, text: string): PuniWrittenReport;
  /** Writes the unredacted report beside the redacted one, under the same private permissions. */
  writeUnredactedReport(reference: string, text: string): PuniWrittenReport;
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

/** An unknown value is warned of and read as off, so a secret is never written by a typo. */
function readUnredacted(host: PuniUnexpectedFailureHost): boolean {
  const { unredacted } = host;
  if (unredacted === undefined || unredacted === '' || unredacted === '0') return false;
  if (unredacted === '1') return true;
  host.stderr(
    `warning: PUNI_FAILURE_UNREDACTED is ${JSON.stringify(unredacted)}, neither 1 nor 0; not writing the unredacted report\n`,
  );
  return false;
}

/**
 * With `PUNI_FAILURE_UNREDACTED=1`, the failure's corj report without redaction, for debugging a
 * value redaction hides. It goes only to a private file, never to stderr, records or telemetry,
 * and one line before the last names it.
 */
function writeUnredacted(
  caught: unknown,
  command: string,
  reference: string,
  host: PuniUnexpectedFailureHost,
): void {
  const context = { command, reference };
  const report = corj.withOptions({ redact: null }).makeReport(caught, { context });
  const written = host.writeUnredactedReport(reference, `${JSON.stringify(report)}\n`);
  host.stderr(
    'path' in written
      ? `note: unredacted report ${written.path}\n`
      : `note: unredacted report lost: ${written.lost}\n`,
  );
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
  if (readUnredacted(host)) writeUnredacted(caught, command, reference, host);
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
