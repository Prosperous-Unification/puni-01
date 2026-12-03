import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { judgePlanDocument, type RecordRef } from '@puni-monorepo/shared-records';
import { CallRefused } from '@puni-monorepo/shared-service';
import { testEnv } from '@puni-monorepo/shared-testing';
import { createPlanRunServices } from './plan-services.feature';
import { at, drafted, hash, intentOf, planRef, settings } from './plan.test-host';

const service = createPlanRunServices()['navigator plan start'];
const ref = { path: 'nav/intents/2031-04-02-a.md', digest: hash };
const [legacy, held] = [planRef('legacy'), planRef('held')];
const { document: plan } = drafted();

/** A plan that is replaced, as its record holds it. */
interface Given {
  readonly ref: RecordRef;
  readonly document?: unknown;
}

/** Starts a plan of an intent that replaces both plans, over `predecessors`. */
async function start(
  predecessors: readonly Given[],
  document: unknown = intentOf([legacy, held]),
  given = settings,
) {
  const run = { id: 'run-2', startedAt: at };
  const input = { revision: 3, run, intent: { ref, document }, predecessors, settings: given };
  return (await service.run({ input, env: testEnv('/work') })).output;
}

/** Has that start refused, for a reason that says `said`. */
const refuses = (said: string, ...given: Parameters<typeof start>) =>
  rejects(
    start(...given),
    (caught) => caught instanceof CallRefused && caught.message.includes(said),
  );

const both = [{ ref: legacy }, { ref: held, document: plan }];

describe('starting a plan', () => {
  test('has it drafted from its intent, over the plans it replaces', async () => {
    const started = await start(both);
    const predecessors = [{ ref: held, numbers: ['010'] }];
    expect(judgePlanDocument(started.plan.document)).toHaveProperty('document');
    expect(started.plan).toMatchObject({
      document: {
        revision: 3,
        derivedFrom: ref,
        replaces: [legacy, held],
        unchecked: [legacy],
        stress: 'off',
      },
      predecessors,
      work: { next: 'draft' },
    });
    expect(started.next).toEqual({
      node: 'draft',
      input: {
        intent: { ref, document: intentOf([legacy, held]) },
        predecessors: { items: predecessors, unchecked: [legacy] },
        leaf: settings.values.leaf,
      },
    });
  });

  test('is refused by the name of the record that does not allow it', async () => {
    await refuses(`${ref.path} holds no intent`, both, { goal: 'Do it.' });
    const broken = [{ ref: legacy }, { ref: held, document: { goal: 'Do it.' } }];
    await refuses(`${held.path} holds no plan`, broken);
  });

  test('is refused over other plans than its intent replaces, or with settings that are not its own', async () => {
    await refuses('are not those its intent replaces', [{ ref: legacy }]);
    const values = { ...settings.values, acceptance: 'waived' as const };
    await refuses('no plan can be started', both, undefined, { ...settings, values });
  });
});
