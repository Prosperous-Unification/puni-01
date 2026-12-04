import { afterEach, expect, test } from 'bun:test';
import { equal, throws } from 'node:assert/strict';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { reviewDigest } from '@puni-monorepo/shared-plan';
import type { PlanDocument } from '@puni-monorepo/shared-records';
import { recordsModule } from '@puni-monorepo/shared-records';
import { CallDefective, CallRefused } from '@puni-monorepo/shared-service';
import { fixtureRemotes, memoryHost } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { createFiledPlans } from './filed-plans.resource';
import { draft, Run, settings, stressed, waive } from './plan.test-host';
import { document as form2 } from './form-2.test-host';
import { accepted, planRecord } from './wbs-plan.test-host';

type Accepted = Extract<PlanDocument, { outcome: 'accepted' }>;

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
function tested(): PlanDocument {
  const run = new Run(stressed);
  run.send({ draft: draft() });
  run.send({ run: 1, candidates: [] });
  run.review('accept');
  return run.document;
}

/** A plan a committed settings file put in force. */
function unattended(): PlanDocument {
  const run = new Run(waive(settings));
  run.send({ draft: draft() });
  return run.document;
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
      caught instanceof CallRefused &&
      caught.message.startsWith(`${path} is superseded by ${newer}`),
  );
});

test.each<[string, (document: Accepted) => object, () => PlanDocument]>([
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
      caught instanceof CallDefective &&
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
      caught instanceof CallRefused &&
      caught.message === `${path} is rejected; only an accepted plan is exported`,
  );
});

test.each<[string, object, string]>([
  ['fails its checks', { points: [{ ...form2.points[0], confidence: 0.9 }] }, 'cannot be exported'],
  ['holds other work than its owner accepted', { size: 'small' }, 'was not accepted as it is'],
])('a plan of form 2 that %s is not exported', (_what, change, problem) => {
  throws(
    () => read({ ...form2, ...change }),
    (caught) =>
      caught instanceof CallDefective && caught.message.startsWith(`${path} ${problem}: `),
  );
});
