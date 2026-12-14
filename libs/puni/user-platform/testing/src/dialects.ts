import { afterAll, afterEach, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { PuniTestDialectRefused } from './failures';
import { startUnnamedService } from './pinned-services';
import { refusePublicCalls, runWithoutPublicCalls } from './public-calls';

type PuniTestDialect = 'sqlite' | 'postgres';

/** Both where `PUNI_TEST_DIALECT` is not set, otherwise the one it names. */
function testDialects(): readonly PuniTestDialect[] {
  const named = process.env['PUNI_TEST_DIALECT'];
  if (named === undefined) return ['sqlite', 'postgres'];
  if (named === 'sqlite' || named === 'postgres') return [named];
  throw new PuniTestDialectRefused({ details: { given: named } });
}

async function startDatabase(dialect: PuniTestDialect): Promise<void> {
  if (dialect === 'postgres') await startUnnamedService('postgres');
}

/** As `gate:integration` gives each test, for a suite run alone with `bun test`. */
const testTimeoutMs = 60_000;
/** The first start of a service on a machine pulls its image. */
const startTimeoutMs = 600_000;

/**
 * Declares an integration or browser suite once for each dialect it runs on, with that database
 * started and under the guard of `refusePublicCalls`, which fails the test that calls outside this
 * machine. The tests of the main gate start no service and do not use it.
 */
export function describeOnEachDialect(
  title: string,
  declareSuite: (dialect: PuniTestDialect) => void,
): void {
  setDefaultTimeout(testTimeoutMs);
  for (const dialect of testDialects()) {
    describe(`${title}: ${dialect}`, () => {
      let guard: ReturnType<typeof refusePublicCalls> | undefined;
      beforeAll(async () => {
        guard = refusePublicCalls();
        await startDatabase(dialect);
      }, startTimeoutMs);
      afterEach(() => {
        guard?.assertNone();
      });
      afterAll(() => {
        guard?.restore();
      });
      declareSuite(dialect);
    });
  }
}

/** `describeOnEachDialect` within one test, for a file that loads what it tests inside its cases. */
export async function runOnEachDialect(
  work: (dialect: PuniTestDialect) => Promise<void>,
): Promise<void> {
  for (const dialect of testDialects()) {
    await runWithoutPublicCalls(async () => {
      await startDatabase(dialect);
      await work(dialect);
    });
  }
}
