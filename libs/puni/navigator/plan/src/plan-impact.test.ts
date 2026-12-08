import { expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  fixtureRemotes,
  createMemoryHost,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniPlanImpactRequest } from './contract';
import { document, leaf, point, reaccepted } from './form-2.test-host';
import { planCommandBindings } from './group';
import { navigatorPlanModule } from './module';
import { asInTheCheckout, at } from './plan.test-host';
import { planRecord } from './wbs-plan.test-host';

const track = closeAfterEach();
const kind = 'navigator plan impact';
const path = 'nav/plans/2031-04-01-a.md';

/**
 * {@link document} with a second point that assumes option `a` of the first, a requirement resting
 * on that second point, and a second leaf that traces only the requirement.
 */
const related = reaccepted({
  ...document,
  points: [
    point,
    {
      ...point,
      id: 'f-2',
      relations: [{ kind: 'assumes', to: 'f-1', option: 'a', why: 'Brewed.' }],
    },
  ],
  plan: {
    ...document.plan,
    design: {
      ...document.plan.design,
      requirements: [
        { id: 'R1', text: 'Hot.', scenarios: ['Poured, it steams.'], points: ['f-2'] },
      ],
    },
    workItems: [
      {
        ...leaf,
        traces: [
          { kind: 'component', id: 'C1' },
          { kind: 'point', id: 'f-1' },
        ],
      },
      { ...leaf, number: '2', name: 'Pour', traces: [{ kind: 'requirement', id: 'R1' }] },
    ],
  },
});

/** What the command line prints of `request` over a records remote holding {@link related}. */
function run(request: Omit<PuniPlanImpactRequest, 'kind' | 'path'>) {
  const host = createMemoryHost(
    {
      '/w/demo/puni.json': formatRegistry('system-state', fixtureRemotes, 6),
      '/w/demo-records/AGENTS.md': '# records\n',
      [`/w/demo-records/${path}`]: planRecord(related),
    },
    { now: new Date(at) },
  );
  const services = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, navigatorPlanModule])
      .withServices({ ...host.services, remoteRecords: asInTheCheckout })
      .buildContainer(),
  ).resolve('navigatorPlanServices');
  return runTestCliCommand(
    { commands: planCommandBindings, services },
    kind,
    { kind, path, ...request },
    '/w/demo',
  );
}

test('[p20] shows what changing a decision reaches, through the points and the design to the leaves', async () => {
  const { code, stdout } = await run({ point: 'f-1', option: 'b', json: false });
  expect(code).toBe(0);
  expect(stdout).toBe(
    [
      'What f-1 taking b reaches:',
      '  points reopened: f-2 (assumes f-1)',
      '  points to review: none',
      '  design resting on them: R1',
      '  leaves: 1, 2',
      '  days of work: 0.4',
      '',
    ].join('\n'),
  );
});

test('[p30] answers as JSON', async () => {
  const { code, stdout } = await run({ point: 'f-1', json: true });
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toMatchObject({ point: 'f-1', leaves: ['1', '2'], design: ['R1'] });
});

test('[p20] refuses an option the point does not offer', async () => {
  const { code, stderr } = await run({ point: 'f-1', option: 'z', json: false });
  expect(code).not.toBe(0);
  expect(stderr).toContain('the point f-1 offers no option z');
});
