import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { startInspection } from '@puni-monorepo/shared-inspection';
import { inspectSettings } from '@puni-monorepo/shared-planning';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { CallRefused } from '@puni-monorepo/shared-service';
import { closeAfterEach, testEnv } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { at, hash, settings } from './intent.test-host';
import { navigatorIntentModule } from './module';

const track = closeAfterEach();
const ref = { path: 'nav/inspections/2031-04-01-a.md', digest: hash };
const plan = { path: 'nav/plans/2031-04-01-a.md', digest: hash };
const { document } = startInspection({
  revision: 1,
  run: { id: 'run-1', startedAt: at },
  goal: 'Do it.',
  commit: 'abc1234',
  tree: hash,
  settings: { ...settings, values: inspectSettings.defaults },
  supersedes: [],
  reconciles: [],
});

/** Starts an intent of the inspection that holds `held`. */
async function start(held: unknown, group?: string, given = settings) {
  const container = track(
    DiBag.createBuilder().withInstalledModules([navigatorIntentModule]).buildContainer(),
  );
  const service = container.resolve('navigatorIntentRunServices')['navigator intent start'];
  const inspection = { ref, document: held };
  const run = { id: 'run-2', startedAt: at };
  const input = { revision: 3, run, inspection, group, settings: given };
  return (await service.run({ input, env: testEnv('/work') })).output;
}

/** Has that start refused, for a reason that says `said`. */
const refuses = (said: string, ...given: Parameters<typeof start>) =>
  rejects(
    start(...given),
    (caught) => caught instanceof CallRefused && caught.message.includes(said),
  );

describe('starting an intent', () => {
  test('has it drafted from its inspection, on the plans of its group', async () => {
    const grouped = { ...document, groups: [{ id: 'G1', sources: [plan] }] };
    const { intent, next } = await start(grouped, 'G1');
    expect(intent).toMatchObject({
      document: { revision: 3, derivedFrom: ref, replaces: [plan], goal: 'Do it.', rounds: [] },
      work: { next: 'draft', group: 'G1' },
    });
    const replaces = { group: 'G1', plans: [plan] };
    expect(next).toEqual({
      node: 'draft',
      input: { goal: 'Do it.', direction: '', basis: [], inspection: ref, replaces, traceAt: 7 },
    });
  });

  test('is refused by the name of the inspection', async () => {
    await refuses(`${ref.path} holds no inspection`, { goal: 'Do it.' });
    await refuses(`${ref.path} has no group G1`, document, 'G1');
  });

  test('is refused where an answer is missing, or the settings are not its own', async () => {
    const question: InspectionDocument['questions'][number] = {
      id: 'Q1',
      text: 'Which?',
      facts: [],
      assumes: [],
      options: [],
      version: 1,
      status: 'answered',
      answer: 'one',
      origin: 'round',
      history: [],
    };
    await refuses('it has no answer', { ...document, questions: [question] });
    const other = { ...settings, values: { ...settings.values, acceptance: 'waived' as const } };
    await refuses('no intent can be started', document, undefined, other);
  });
});
