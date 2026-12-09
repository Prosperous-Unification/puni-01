import { describe, expect, test } from 'bun:test';
import { reportFailure } from './report-failure';
import { failureTextFields, scrubbedFields } from './scrubbed-fields';

/** A credential-shaped sample, built when the test runs so that no file holds one. */
const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

describe('[p10] [smoke] scrubbedFields', () => {
  test.each(failureTextFields)('scrubs %s at any depth, and leaves other fields', (key) => {
    const written = scrubbedFields({
      attempts: [{ [key]: `refused ${githubToken}`, reply: githubToken }],
      outcome: { [key]: { said: [`git said ${githubToken}`] } },
    });

    expect(written).toEqual({
      attempts: [{ [key]: 'refused [redacted]', reply: githubToken }],
      outcome: { [key]: { said: ['git said [redacted]'] } },
    });
  });

  test('a report is left as the one maker made it', () => {
    const reporting = reportFailure(new Error('refused'));
    if (!reporting.reported) throw new Error(reporting.reason);
    const report = reporting.reports.diagnostic;

    const written = scrubbedFields({ reason: githubToken, report });

    expect(written).toEqual({ reason: '[redacted]', report });
    expect((written as { report: unknown }).report).toBe(report);
  });

  test('a value that is no plain object or array is returned as it is', () => {
    const at = new Date(0);
    expect(scrubbedFields({ reason: at })).toEqual({ reason: at });
    expect(scrubbedFields(githubToken)).toBe(githubToken);
  });
});
