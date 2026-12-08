import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  fixtureRemotes,
  createMemoryHost,
  runTestCliCommand,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniPlanExportRequest } from './contract';
import { planCommandBindings } from './group';
import { navigatorPlanModule } from './module';
import { document as form2 } from './form-2.test-host';
import { asInTheCheckout, at, draft, filed, leaf } from './plan.test-host';
import type { PuniWbsPlan } from './wbs-plan';
import {
  accepted,
  cyclicItems,
  planRecord,
  singlePlan,
  treePlan,
  unchecked,
} from './wbs-plan.test-host';

const track = closeAfterEach();
const kind = 'navigator plan export';
const path = 'nav/plans/2031-04-01-a.md';
const research = 'nav/research/2031-04-01-a.md';
const asked: PuniPlanExportRequest = {
  kind,
  format: 'wbs-plan',
  budgetFactor: 1,
  timezone: 'UTC',
  path,
};

/** The services of the plan group over a pair whose records repository holds `text` at two paths. */
function open(text: string) {
  const host = createMemoryHost(
    {
      '/w/demo/puni.json': formatRegistry('system-state', fixtureRemotes, 6),
      '/w/demo-records/AGENTS.md': '# records\n',
      [`/w/demo-records/${path}`]: text,
      [`/w/demo-records/${research}`]: text,
    },
    { now: new Date(at) },
  );
  return track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, navigatorPlanModule])
      .withServices({ ...host.services, remoteRecords: asInTheCheckout })
      .buildContainer(),
  ).resolve('navigatorPlanServices');
}

/** What the command line prints of the record holding `text`. */
const run = (text: string, over: Partial<PuniPlanExportRequest> = {}) =>
  runTestCliCommand(
    { commands: planCommandBindings, services: open(text) },
    kind,
    { ...asked, ...over },
    '/w/demo',
  );

/** The file made of the record of `plan`, which must be one. */
async function exported(plan: typeof treePlan, over: Partial<PuniPlanExportRequest> = {}) {
  const { code, stdout } = await run(planRecord(accepted(plan)), over);
  expect(code).toBe(0);
  return JSON.parse(stdout) as PuniWbsPlan;
}

describe('[p20] the committed files, each of which the platform was seen to import, are still made', () => {
  test.each([
    ['tree.factor-1', treePlan, {}],
    ['tree.factor-2', treePlan, { budgetFactor: 2 }],
    ['single', singlePlan, { timezone: 'Europe/Paris' }],
  ])('%s', async (name, plan, over) => {
    const committed = readFileSync(new URL(`exports/${name}.json`, import.meta.url), 'utf8');
    expect(await exported(plan, over)).toEqual(JSON.parse(committed) as never);
  });
});

describe('[p20] a file holds', () => {
  const rowsOf = async () =>
    new Map((await exported(treePlan)).workItems.map((row) => [row.frozenNumber, row]));

  test('its version, when it was made, how it is estimated and the project it goes to', async () => {
    const file = await exported(treePlan, { budgetFactor: 2.5, timezone: 'Europe/Paris' });
    expect(file.document).toEqual({ format: 'wbs-plan', version: 11, exportedAt: at });
    expect(file.settings).toMatchObject({
      name: 'A tree',
      budgetFactor: 2.5,
      timezone: 'Europe/Paris',
      estimateMethod: 'pert',
      estimateRounding: 'exact',
      depReach: 'whole-item',
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    });
  });

  test('each step by its code, in order', async () => {
    expect((await exported(treePlan)).steps).toMatchObject([
      { id: 'step-build', code: 'build', name: 'Build', position: 10, allowancePercent: 0 },
      { id: 'step-review', code: 'review', name: 'Review', position: 20, allowancePercent: 0 },
    ]);
  });

  test('each item by its number, which is frozen, under its parent and after its siblings', async () => {
    const { workItems } = await exported(treePlan);
    expect(workItems.map((row) => [row.id, row.parentId, row.position, row.frozenNumber])).toEqual([
      ['item-010', null, 10, '010'],
      ['item-010.9', 'item-010', 10, '010.9'],
      ['item-010.10', 'item-010', 20, '010.10'],
      ['item-030', null, 20, '030'],
      ['item-030.1', 'item-030', 10, '030.1'],
      ['item-030.1.1', 'item-030.1', 10, '030.1.1'],
      ['item-100', null, 30, '100'],
    ]);
  });

  test('the estimates and tokens by step, none on a parent', async () => {
    const rows = await rowsOf();
    expect(rows.get('010.9')).toMatchObject({
      estimates: {
        'step-build': { optimistic: 0.5, realistic: 1, pessimistic: 1.5 },
        'step-review': { optimistic: 0, realistic: 0.25, pessimistic: 0.5 },
      },
      measures: { token_estimate: { 'step-build': 120_000 } },
    });
    expect(rows.get('010.10')?.measures).toEqual({ token_estimate: { 'step-build': 0 } });
    expect(rows.get('100')?.measures).toEqual({});
    expect([rows.get('010')?.estimates, rows.get('010')?.measures]).toEqual([{}, {}]);
  });

  test('the dependencies, priority and notes', async () => {
    const rows = await rowsOf();
    expect(rows.get('100')).toMatchObject({
      dependsOn: ['item-030', 'item-010.10'],
      notes: 'One\ntwo.',
      priority: null,
      typeIds: [],
    });
    expect(rows.get('010.9')?.priority).toBe(3);
  });

  test('each type once, its spaces trimmed', async () => {
    const { directory, workItems } = await exported(treePlan);
    expect(directory.types).toEqual([
      { id: 'type-epic', name: 'epic' },
      { id: 'type-story', name: 'story' },
    ]);
    expect(
      workItems.filter(({ typeIds }) => typeIds.includes('type-story')).map(({ id }) => id),
    ).toEqual(['item-010.9', 'item-030.1']);
  });
});

test('[p20] a plan of form 2 its owner accepted is exported too', async () => {
  const { code, stdout, stderr } = await run(planRecord(form2));
  expect([code, stderr]).toEqual([0, 'step codes: build\n']);
  expect((JSON.parse(stdout) as PuniWbsPlan).document).toMatchObject({ format: 'wbs-plan' });
});

test('[p30] the step codes are listed beside the file', async () => {
  const { stderr } = await run(planRecord(accepted(treePlan)));
  expect(stderr).toBe('step codes: build, review\n');
});

test('[p30] a call that gives no factor and no zone means 1 and UTC', async () => {
  const services = open(planRecord(accepted(singlePlan)));
  const input = { path, format: 'wbs-plan' } as const;
  const { output } = await services[kind].run({ input, env: testEnv('/w/demo') });
  expect(output.settings).toMatchObject({ budgetFactor: 1, timezone: 'UTC' });
});

test.each([0.001, 1000])('[p30] a factor of %d is taken', async (budgetFactor) => {
  expect((await exported(singlePlan, { budgetFactor })).settings.budgetFactor).toBe(budgetFactor);
});

describe('[p20] refused, exit 2:', () => {
  const good = planRecord(accepted(singlePlan));
  const rejected = filed(draft(), { verdict: 'reject' });

  test.each<[string, string, Partial<PuniPlanExportRequest>, string]>([
    ['a time zone that is none', good, { timezone: 'Mars/Base' }, 'Mars/Base is not an IANA'],
    ['an offset as a time zone', good, { timezone: '+02:00' }, '+02:00 is not an IANA'],
    ['a factor of 0', good, { budgetFactor: 0 }, 'the budget factor 0 is not'],
    ['a factor below 0', good, { budgetFactor: -1 }, 'the budget factor -1 is not'],
    ['a factor that is too big', good, { budgetFactor: 1001 }, 'the budget factor 1001 is not'],
    ['a factor that is no number', good, { budgetFactor: NaN }, 'the budget factor NaN is not'],
    ['a path with no plan', good, { path: 'nav/plans/b.md' }, 'nav/plans/b.md is not a plan'],
    ['a record of another kind', good, { path: research }, `${research} is not a plan`],
    ['a plan with no data', planRecord(), {}, `${path} holds no data`],
    ['a plan not accepted', planRecord(rejected), {}, `${path} is rejected; only`],
  ])('%s', async (_, text, over, reason) => {
    const { code, stdout, stderr } = await run(text, over);
    expect([code, stdout]).toEqual([2, '']);
    expect(stderr).toStartWith(`error: ${reason}`);
  });
});

describe('[p20] a record that is not what a run files is a defect, exit 1:', () => {
  const days = (step: string, each: number) => [
    { step, optimistic: each, realistic: each, pessimistic: each },
  ];

  test.each([
    ['no front matter', '# A plan\n', 'has front matter that cannot be read'],
    ['a block that is no plan', planRecord({}), 'has a puni-data block whose schema is not'],
  ])('%s', async (_, text, reason) => {
    const { code, stdout, stderr } = await run(text);
    expect([code, stdout]).toEqual([1, '']);
    expect(stderr).toStartWith(`error: ${path} ${reason}`);
    expect(stderr).toEndWith('; fix: correct the record, in the records repository\n');
  });

  test.each([
    [
      'a cycle that shows only between the leaves of parents',
      planRecord(unchecked(singlePlan, cyclicItems)),
      'cannot be exported: these leaves wait for one another',
    ],
    [
      'a missing parent',
      planRecord(unchecked(singlePlan, [leaf('010.1')])),
      'cannot be exported: 010.1 has no parent in the plan',
    ],
    [
      'an estimate of no step',
      planRecord(unchecked(singlePlan, [leaf('010', { estimates: days('ship', 1) })])),
      'cannot be exported: 010 has no estimate of build; 010 estimates ship',
    ],
    [
      'an estimate the platform does not take',
      planRecord(unchecked(singlePlan, [leaf('010', { estimates: days('build', 44_739_243) })])),
      'cannot be exported: 010 estimates build at more than the 44739242 days',
    ],
  ])('%s', async (_, text, reason) => {
    const { code, stdout, stderr } = await run(text);
    expect([code, stdout]).toEqual([1, '']);
    expect(stderr).toStartWith(`error: ${path} ${reason}`);
  });

  test('but a leaf bigger than a run would take now is none', async () => {
    const big = unchecked(singlePlan, [leaf('010', { estimates: days('build', 50) })]);
    expect((await run(planRecord(big))).code).toBe(0);
  });
});
