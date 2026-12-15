import { parse } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { acceptedForm2Digest } from '@puni-monorepo/shared-plan';
import {
  type PuniPlanForm2,
  type PuniRecordDataSchemas,
  readRecordData,
  recordDataSchemas,
  recordsModule,
} from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  createMemoryHost,
  fixtureRemotes,
  type PuniMemoryTree,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { type } from 'arktype';
import { DiBag } from 'di-bag';
import { plan, recordText } from './candidate.test-host';
import { recordCommandBindings, recordParser } from './group';
import { burokratRecordModule } from './module';
import { createRecordServices } from './record-services.feature';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const command = 'burokrat record migrate';

const seven = 'nav/plans/2031-04-02-seven.md';
const six = 'nav/plans/2031-04-03-six.md';
const other = 'nav/plans/2031-04-04-other.md';

type Accepted = Extract<PuniPlanForm2, { readonly outcome: 'accepted' }>;

/** A `puni.plan/6` plan with one scored point and an estimate's confidence, its owner's yes named. */
function scoredSix(): Accepted {
  const base = plan('run-six', []);
  const point: Accepted['points'][number] = {
    ...{ id: 'f-1', kind: 'decision', title: 'Which pot?', criteria: [], evidence: [] },
    options: ['a', 'b'].map((id) => ({
      ...{ id, text: `Pot ${id}.`, consequences: 'Tea.', effect: 'change', reversible: true },
    })),
    impact: 7,
    forecast: [
      { option: 'a', chance: 0.6 },
      { option: 'b', chance: 0.35 },
    ],
    recommended: 'a',
    confidence: 0.6,
    history: [{ impact: 5, forecast: [{ option: 'a', chance: 0.5 }] }],
    status: 'decided',
  };
  const estimate = { step: 'build', optimistic: 1, realistic: 2, pessimistic: 3, confidence: 0.8 };
  const work: Accepted['plan'] = {
    ...base.plan,
    workItems: [
      {
        ...{ number: '010', name: 'Brew', type: null, notes: '', evidence: [], delivery: 'pr' },
        ...{ dependsOn: [], priority: null, traces: [], estimates: [estimate], touches: ['a'] },
      },
    ],
  };
  const digest = acceptedForm2Digest({ ...base, plan: work, points: [point] });
  return {
    ...base,
    points: [point],
    confidence: 0.9,
    plan: work,
    reviews: [
      ...base.reviews.map((review) => ({
        ...review,
        digest: 'b'.repeat(64),
        verdict: 'revise' as const,
      })),
      ...base.reviews.map((review) => ({ ...review, digest })),
    ],
    acceptance: { kind: 'owner', digest, by: { kind: 'person', id: 'owner' } },
  };
}

/** Over `schemas`, the shipped ones unless a test asks for others. */
function open(tree: PuniMemoryTree, schemas: PuniRecordDataSchemas = recordDataSchemas) {
  const host = createMemoryHost({
    [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
    [`${records}/AGENTS.md`]: '# records\n',
    ...tree,
  });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, burokratRecordModule])
      .withServices(host.services)
      .withServices({ recordsCheck: () => ({ judge: () => [] }) })
      .withServices({ servicesOverSchemas: createRecordServices(schemas) })
      .buildContainer(),
  );
  const services = container.resolve('servicesOverSchemas');
  const migrate = (from: string) =>
    runTestCliCommand(
      { commands: recordCommandBindings, services },
      command,
      { kind: command, recordKind: 'plan', from, to: 'puni.plan/8' },
      state,
    );
  const read = (path: string) => host.nodes.get(`${records}/${path}`);
  return { migrate, read };
}

const nothingWritten =
  '; nothing was written; fix: correct each record named, in the records repository, then rerun\n';

const held = (text: unknown): Record<string, unknown> => {
  if (typeof text !== 'string') throw new Error('the record is not a file');
  const body = text.slice(text.indexOf('\n---\n') + 5);
  const reading = readRecordData('plan', body, recordDataSchemas);
  if (reading.kind !== 'document')
    throw new Error(`the record does not read: ${JSON.stringify(reading)}`);
  return reading.document as Record<string, unknown>;
};

describe('[p10] burokrat record migrate', () => {
  test('migrate rewrites puni.plan/7 plans by name and puni.plan/6 plans with percentage scores and recomputed acceptance digests, and writes nothing when one fails the target schema', async () => {
    const sevenPlan = { ...plan('run-seven', []), schema: 'puni.plan/7', confidence: 100 };
    const sixPlan = scoredSix();
    const tree = {
      [`${records}/${seven}`]: recordText(seven, sevenPlan),
      [`${records}/${six}`]: recordText(six, sixPlan),
      [`${records}/${other}`]: recordText(other, plan('run-other', [])),
    };
    const { migrate, read } = open(tree);

    expect(await migrate('puni.plan/7')).toEqual({ code: 0, stdout: `${seven}\n`, stderr: '' });
    const migratedSeven = read(seven);
    expect(migratedSeven).toBe(
      recordText(seven, sevenPlan).replace(
        JSON.stringify(sevenPlan),
        JSON.stringify({ ...sevenPlan, schema: 'puni.plan/8' }, null, 2),
      ),
    );
    expect(held(migratedSeven)).toMatchObject({ acceptance: sevenPlan.acceptance });
    expect(await migrate('puni.plan/7')).toEqual({ code: 0, stdout: 'no records\n', stderr: '' });

    expect(await migrate('puni.plan/6')).toEqual({
      code: 0,
      stdout: `${six}\n${other}\n`,
      stderr: '',
    });
    const migratedSix = held(read(six)) as Accepted;
    const [point] = migratedSix.points;
    expect(point).toMatchObject({
      impact: 70,
      forecast: [
        { option: 'a', chance: 60 },
        { option: 'b', chance: 35 },
      ],
      confidence: 60,
      history: [{ impact: 50, forecast: [{ option: 'a', chance: 50 }] }],
    });
    expect(migratedSix.confidence).toBe(90);
    expect(migratedSix.plan.workItems[0]?.estimates[0]?.confidence).toBe(80);
    const digest = acceptedForm2Digest(migratedSix);
    expect(sixPlan.acceptance).not.toMatchObject({ digest });
    expect(migratedSix.acceptance).toEqual({
      kind: 'owner',
      digest,
      by: { kind: 'person', id: 'owner' },
    });
    expect(migratedSix.reviews.map((review) => review.digest)).toEqual(['b'.repeat(64), digest]);

    const demanding = type({ schema: "'puni.plan/8'", agreed: 'object' });
    const { plan: planSchemas } = recordDataSchemas;
    if (planSchemas === undefined) throw new Error('no plan schemas are shipped');
    const { migrate: refused, read: kept } = open(tree, {
      ...recordDataSchemas,
      plan: { ...planSchemas, versions: { ...planSchemas.versions, 8: demanding } },
    });
    const failed = await refused('puni.plan/6');
    expect([failed.code, failed.stdout]).toEqual([1, '']);
    expect(failed.stderr).toBe(
      `error: ${six} as puni.plan/8 has an invalid puni-data block: agreed must be an object (was missing); ${other} as puni.plan/8 has an invalid puni-data block: agreed must be an object (was missing)${nothingWritten}`,
    );
    expect([kept(six), kept(other)]).toEqual([
      tree[`${records}/${six}`],
      tree[`${records}/${other}`],
    ]);
  });
});

describe('[p20] burokrat record migrate refuses', () => {
  test('a puni.plan/6 plan whose acceptance names another digest than its points is named, and none is written', async () => {
    const mismatched = plan('run-x', [], 'c'.repeat(64));
    const tree = {
      [`${records}/${six}`]: recordText(six, scoredSix()),
      [`${records}/${other}`]: recordText(other, mismatched),
    };
    const { migrate, read } = open(tree);
    const { code, stdout, stderr } = await migrate('puni.plan/6');
    const holds = acceptedForm2Digest(mismatched);
    expect({ code, stdout, stderr }).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: ${other} its owner accepted ${'c'.repeat(64)}, and it holds ${holds}${nothingWritten}`,
    });
    expect(read(six)).toBe(tree[`${records}/${six}`]);
  });

  test('a migration it does not know is refused, and it is a command of the group', async () => {
    const { migrate } = open({});
    expect(await migrate('puni.plan/5')).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: no migration rewrites plan records from puni.plan/5 to puni.plan/8; there are: puni.plan/6 to puni.plan/8, puni.plan/7 to puni.plan/8\n',
    });
    const line = ['migrate', '--kind', 'plan', '--from', 'puni.plan/7', '--to', 'puni.plan/8'];
    expect(parse(recordParser, line)).toMatchObject({
      success: true,
      value: {
        kind: 'burokrat record migrate',
        recordKind: 'plan',
        from: 'puni.plan/7',
        to: 'puni.plan/8',
      },
    });
  });
});
