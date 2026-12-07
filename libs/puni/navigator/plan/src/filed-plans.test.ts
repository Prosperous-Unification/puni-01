import { afterEach, expect, test } from 'bun:test';
import { equal, throws } from 'node:assert/strict';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  calibratePoints,
  planConfidence,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import {
  acceptedForm2Digest,
  judgeForm2,
  judgeForm2Acceptance,
  reviewDigest,
} from '@puni-monorepo/shared-plan';
import type { PuniPlanDocument } from '@puni-monorepo/shared-records';
import { recordsModule } from '@puni-monorepo/shared-records';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import { fixtureRemotes, memoryHost } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { createFiledPlans } from './filed-plans.resource';
import { draft, filed, settings, stressed, waive } from './plan.test-host';
import {
  document as form2,
  reaccepted,
  point as settled,
  read as readForm2,
} from './form-2.test-host';
import { accepted, planRecord } from './wbs-plan.test-host';

type Accepted = Extract<PuniPlanDocument, { outcome: 'accepted' }>;

const path = 'nav/plans/2031-04-01-a.md';
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const container of open.splice(0)) await container.close();
});

/** Reads the plan record of `document`, which the remote has and the checkout does not. */
function read(document: unknown, link = '', others: Readonly<Record<string, string>> = {}) {
  const host = memoryHost({
    '/w/demo/puni.json': formatRegistry('system-state', fixtureRemotes, 6),
    '/w/demo-records/AGENTS.md': '# records\n',
    [`/w/remote/${path}`]: planRecord(document).replace('\n---\n', `\n${link}---\n`),
    ...Object.fromEntries(
      Object.entries(others).map(([name, text]) => [`/w/remote/${name}`, text]),
    ),
  });
  const container = DiBag.createBuilder()
    .withInstalledModules([checkoutModule, recordsModule])
    .withServices(host.services)
    .buildContainer();
  open.push(container);
  return createFiledPlans({
    checkoutRegistry: container.resolve('checkoutRegistry'),
    remoteRecords: {
      read: (root, work) => {
        equal(root, '/w/demo-records');
        return work(container.resolve('checkoutFiles').open('/w/remote', 'system-records'));
      },
    },
    recordsCatalog: container.resolve('recordsCatalog'),
    clock: container.resolve('clock'),
  }).read('/w/demo', path);
}

/** A plan whose stress test found nothing, which its owner accepted. */
function tested(): PuniPlanDocument {
  return filed(draft(), { resolved: stressed, stress: 'none found' });
}

/** A plan a committed settings file put in force. */
function unattended(): PuniPlanDocument {
  return filed(draft(), { resolved: waive(settings) });
}

test('a plan accepted as it is, by its owner or a waiver, is read', () => {
  for (const document of [accepted(draft()), tested(), unattended()]) {
    expect(read(document).plan.goal).toBe('Do it.');
  }
});

const point = {
  id: 'f-1',
  kind: 'question',
  title: 'Why?',
  criteria: [],
  evidence: [],
  options: [],
} as const;

/** What `document` would hold, had its owner accepted it with an open point. */
function withOpenPoint({ plan, acceptance, reviews }: Accepted) {
  const digest = reviewDigest(plan, [point]);
  return {
    stress: { points: [point] },
    acceptance: { ...acceptance, digest },
    reviews: reviews.map((review) => ({ ...review, digest })),
  };
}

const newer = 'nav/plans/2031-04-02-b.md';

test.each([
  ['it', `superseded-by: ${newer}\n`, ''],
  ['the newer one', '', `supersedes: nav/plans/x.md, ${path}\n`],
  ['both', `superseded-by: ${newer}\n`, `supersedes: ${path}\n`],
])('a superseded plan is refused, naming the newer one, when %s says so', (_what, own, theirs) => {
  const text = planRecord().replace('\n---\n', `\n${theirs}---\n`);
  throws(
    () => read(accepted(draft()), own, { [newer]: text }),
    (caught) =>
      caught instanceof PuniServiceCallRefused &&
      caught.message.startsWith(`${path} is superseded by ${newer}`),
  );
});

test.each<[string, (document: Accepted) => object, () => PuniPlanDocument]>([
  [
    'another draft than was accepted',
    ({ plan }) => ({ plan: { ...plan, goal: 'Other.' } }),
    () => accepted(draft()),
  ],
  ['points nobody saw', () => ({ stress: { points: [point] } }), tested],
  ['no review that accepts it', () => ({ reviews: [] }), () => accepted(draft())],
  ['no stamp of that review', () => ({ rounds: [] }), () => accepted(draft())],
  ['a point still open', withOpenPoint, tested],
  ['a waiver of other settings', () => ({ settings: { ...settings, commit: null } }), unattended],
])('a plan with %s is not exported', (_what, change, made) => {
  const document = made() as Accepted;
  throws(
    () => read({ ...document, ...change(document) }),
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message.startsWith(`${path} was not accepted as it is: `),
  );
});

test('a plan of form 2 its owner accepted as it is is read', () => {
  expect(read(form2).plan.goal).toBe('Tea.');
});

test('a plan of form 2 that is not accepted is refused', () => {
  throws(
    () => read({ ...form2, outcome: 'rejected', acceptance: undefined }),
    (caught) =>
      caught instanceof PuniServiceCallRefused &&
      caught.message === `${path} is rejected; only an accepted plan is exported`,
  );
});

test('a plan of form 2 its owner accepted that fails its checks is not exported', () => {
  const points = [{ ...settled, confidence: 0.9 }];
  const scored = points as readonly PuniWorkflowPoint[];
  const failing = reaccepted({
    ...form2,
    points,
    confidence: planConfidence(scored),
    calibration: calibratePoints(scored),
  });
  const held = readForm2(failing);
  expect(judgeForm2Acceptance(held)).toBeUndefined();
  const reason =
    'the forecast of the point f-1 adds to more than 1, or its recommendation or confidence is not what its chances make';
  expect(judgeForm2(held, Infinity)).toEqual([{ code: 'point-forecast', reason }]);
  throws(
    () => read(failing),
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message === `${path} cannot be exported: ${reason}`,
  );
});

test('a plan of form 2 that holds other work than its owner accepted is not exported', () => {
  const resized = { ...form2, size: 'small' } as const;
  const held = readForm2(resized);
  expect(judgeForm2(held, Infinity)).toEqual([]);
  const holds = acceptedForm2Digest(held);
  const problem = `its owner accepted ${form2.acceptance.digest}, and it holds ${holds}`;
  throws(
    () => read(resized),
    (caught) =>
      caught instanceof PuniServiceCallDefective &&
      caught.message === `${path} was not accepted as it is: ${problem}`,
  );
});
