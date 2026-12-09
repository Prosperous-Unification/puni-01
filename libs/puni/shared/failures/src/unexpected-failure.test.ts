import { describe, expect, test } from 'bun:test';
import { failureReportModes, reportUnexpectedFailure } from './unexpected-failure';

/** A credential-shaped sample, built when the tests run so that no file holds one. */
const token = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

const fileOf = (reference: string): string => `/reports/${reference}.json`;

/** Reports a failure carrying the token, with stderr and the report file recorded. */
function report(mode: string | undefined, stderrIsTerminal: boolean, fileLost?: string) {
  const stderr: string[] = [];
  const files: Record<string, string> = {};
  reportUnexpectedFailure(new Error(`refused ${token}`), 'burokrat check', {
    mode,
    stderrIsTerminal,
    stderr: (text) => stderr.push(text),
    writeReport: (reference, text) => {
      if (fileLost !== undefined) return { lost: fileLost };
      files[fileOf(reference)] = text;
      return { path: fileOf(reference) };
    },
  });
  const last = stderr.at(-1) ?? '';
  const [, reference = '', where = ''] =
    /^error: unexpected failure, reference (\S+), report (.+)\n$/u.exec(last) ?? [];
  const printed = stderr.filter((text) => text.startsWith('{'));
  return { stderr, reference, where, printed, files };
}

/** The one report printed or written, whose occurrence id is the reference, redacted. */
function expectReport(text: string | undefined, reference: string): void {
  expect(text).toBeDefined();
  expect(JSON.parse(text ?? '')).toMatchObject({
    occurrence_id: reference,
    context: { command: 'burokrat check' },
  });
  expect(text).toContain('refused [redacted]');
  expect(text).not.toContain(token);
}

const cases = [
  ['unset, without a terminal', undefined, false, true, true],
  ['auto, without a terminal', 'auto', false, true, true],
  ['auto, at a terminal', 'auto', true, false, true],
  ['unset, at a terminal', '', true, false, true],
  ['stderr, at a terminal', 'stderr', true, true, false],
  ['file, without a terminal', 'file', false, false, true],
  ['both, at a terminal', 'both', true, true, true],
] as const;

describe('[p10] PUNI_FAILURE_REPORT', () => {
  test('every value is covered below', () => {
    const covered = new Set<string | undefined>(cases.map(([, mode]) => mode));
    expect(failureReportModes.filter((mode) => !covered.has(mode))).toEqual([]);
  });

  test.each(cases)('%s', (_name, mode, terminal, onStderr, inFile) => {
    const run = report(mode, terminal);
    expect(run.stderr.length).toBe(onStderr ? 2 : 1);
    expect(run.where).toBe(inFile ? fileOf(run.reference) : 'above');
    if (onStderr) expectReport(run.printed[0], run.reference);
    if (inFile) expectReport(run.files[fileOf(run.reference)], run.reference);
    if (onStderr && inFile) expect(run.files[fileOf(run.reference)]).toBe(run.printed[0]);
  });

  test('an unknown value is warned of, naming the values, and reported as auto', () => {
    const run = report('loud', false);
    expect(run.stderr[0]).toBe(
      'warning: PUNI_FAILURE_REPORT is "loud", none of auto, stderr, file, both; reporting as auto\n',
    );
    expect(run.stderr).toHaveLength(3);
    expectReport(run.printed[0], run.reference);
    expect(run.where).toBe(fileOf(run.reference));
  });

  test('a file that cannot be written puts the report on stderr even at a terminal', () => {
    const run = report('file', true, 'the disk is full');
    expect(run.where).toBe('lost: the disk is full');
    expectReport(run.printed[0], run.reference);
  });
});
