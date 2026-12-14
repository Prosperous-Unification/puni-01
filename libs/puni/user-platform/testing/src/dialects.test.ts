import { describe, expect, test } from 'bun:test';

/** Both forms of a suite on each dialect, which say where they ran. */
const suite = `
import { expect, test } from 'bun:test';
import { describeOnEachDialect, runOnEachDialect } from 'library';
describeOnEachDialect('a suite', (dialect) => {
  test('says its dialect', () => console.log('suite ' + dialect));
});
test('a case says its dialects', () =>
  runOnEachDialect(async (dialect) => console.log('case ' + dialect)));
`;

/** Named so that the suite starts none; it connects to it no sooner than it opens a store. */
const namedPostgres = { PUNI_TEST_POSTGRES_URL: 'postgres://postgres@127.0.0.1:1/postgres' };

async function runSuite(dialect: string | undefined) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { runSuiteAlone } = await import('./suite-runs.test-host');
  const run = await runSuiteAlone(suite, { ...namedPostgres, PUNI_TEST_DIALECT: dialect });
  const ran = run.stdout.split('\n').filter((line) => /^(?:suite|case) /u.test(line));
  return { ...run, ran };
}

describe('[p10] the dialects of an integration or browser suite', () => {
  test('are both where PUNI_TEST_DIALECT is not set', async () => {
    const { ran, exitCode } = await runSuite(undefined);
    expect(ran).toEqual(['suite sqlite', 'suite postgres', 'case sqlite', 'case postgres']);
    expect(exitCode).toBe(0);
  });

  test.each(['sqlite', 'postgres'])('are only the one it names: %s', async (dialect) => {
    const { ran, exitCode } = await runSuite(dialect);
    expect(ran).toEqual([`suite ${dialect}`, `case ${dialect}`]);
    expect(exitCode).toBe(0);
  });

  test.each(['mysql', 'SQLite', ''])(
    'are none, naming the two there are, where it names another: "%s"',
    async (dialect) => {
      const { ran, exitCode, report } = await runSuite(dialect);
      expect(ran).toEqual([]);
      expect(exitCode).not.toBe(0);
      expect(report).toContain(`PUNI_TEST_DIALECT is "${dialect}": name sqlite or postgres`);
    },
  );
});
