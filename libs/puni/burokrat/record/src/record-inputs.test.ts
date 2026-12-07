import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { referToRecord } from '@puni-monorepo/shared-records';
import { PuniServiceCallDefective, PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import { removeScratchDirectoriesAfterAll } from '@puni-monorepo/shared-testing';
import {
  buildCandidateTemplate,
  type PuniTestCandidateHost,
  inspected,
  inspection,
  intended,
  intent,
  openCandidates,
  plan,
  planA,
  planB,
  planC,
  recordText,
} from './candidate.test-host';

const scratch = removeScratchDirectoriesAfterAll();
const path = (name: string) => `nav/inspections/2031-04-02-${name}.md`;
const rival = 'nav/intents/2031-04-04-rival.md';
const broken = 'nav/intents/2031-04-04-broken.md';

let host: PuniTestCandidateHost;

beforeAll(() => {
  host = openCandidates(scratch, buildCandidateTemplate(scratch));
  const record = (name: string, changes: Parameters<typeof inspection>[1], extra?: string) => ({
    [path(name)]: recordText(path(name), inspection(name, changes), extra),
  });
  host.pushOther({
    ...record('old', {}, `superseded-by: ${path('new')}\n`),
    ...record('new', {}, `supersedes: ${path('old')}\n`),
    ...record('undecided', { decision: { by: 'agent', verdict: 'proceed', reason: 'So.' } }),
    ...record('unsure', { outcome: 'inconclusive' }),
    ...record('rejected', { outcome: 'rejected', reason: 'No.' }),
    [path('empty')]: recordText(path('empty')),
    [path('wrong')]: recordText(path('wrong'), { schema: 'puni.inspection/1' }),
  });
});

afterAll(async () => {
  await host.close();
});

/** Has `work` refused, for a reason that says `said`. */
const refuses = (work: () => Promise<unknown>, said: string) =>
  rejects(
    work,
    (caught) => caught instanceof PuniServiceCallRefused && caught.message.includes(said),
  );

describe('the input of a run', () => {
  test('is a current record another can be made from, with what it holds', async () => {
    expect(await host.input('inspection', inspected)).toEqual({
      ref: host.refTo(inspected),
      document: JSON.parse(JSON.stringify(inspection('old-inspection'))) as unknown,
      claims: [],
    });
    const { ref, document } = await host.input('intent', intended);
    expect(ref).toEqual(host.refTo(intended));
    expect(document).toMatchObject({ outcome: 'accepted' });
    expect(host.worktrees()).toEqual([]);
  });

  test.each([
    ['one there is none of', path('gone'), `has no record ${path('gone')}`],
    ['one of another kind', planA, `${planA} is a record of the kind plan, not inspection`],
    ['one without data', path('empty'), `${path('empty')} has 0 puni-data blocks`],
    ['one whose data is invalid', path('wrong'), path('wrong')],
    ['one that is superseded', path('old'), `${path('old')} is superseded`],
    ['one that is inconclusive', path('unsure'), `${path('unsure')} is no concluded inspection`],
    ['one that never came into force', path('rejected'), `${path('rejected')} is not in force`],
    [
      'one that says concluded without the evidence',
      path('undecided'),
      `${path('undecided')} does not conclude by its evidence: no question was asked`,
    ],
  ])('is not %s', async (_what, given, said) => {
    await refuses(() => host.input('inspection', given), said);
    expect(host.worktrees()).toEqual([]);
  });
});

describe('the claims of a run', () => {
  const refs = (...paths: readonly string[]) => paths.map((at) => host.refTo(at));

  test('are refused where another current intent has one, but not one that is to be superseded', async () => {
    expect(await host.claims(refs(planC))).toEqual([]);
    expect(await host.claims(refs(planB, planC))).toEqual([`${planB} is claimed by ${intended}`]);
    expect(await host.claims(refs(planB), refs(intended))).toEqual([]);
  });

  test('are refused where a plan is not what it was', async () => {
    const changed = [{ path: planC, digest: 'b'.repeat(64) }];
    expect(await host.claims(changed)).toEqual([`${planC} has changed`]);
  });

  test('see an intent pushed since, and fail where one cannot be read', async () => {
    host.pushOther({
      [rival]: recordText(rival, intent('rival', host.refTo(inspected), refs(planC))),
      [broken]: recordText(broken, { schema: 'puni.intent/1' }),
    });
    expect(await host.claims(refs(planC))).toEqual([`${planC} is claimed by ${rival}`]);
    await rejects(
      host.claims([host.refTo(planA)], refs(intended)),
      (caught) => caught instanceof PuniServiceCallDefective && caught.message.includes(broken),
    );
  });
});

test('an intent comes with the plans it claims, each with the data it holds, while they are current', async () => {
  const structured = 'nav/plans/2031-04-04-structured.md';
  const claiming = 'nav/intents/2031-04-04-claiming.md';
  const held = plan('structured', host.refTo(intended), []);
  const text = recordText(structured, held);
  const ref = referToRecord(structured, text);
  const claims = [ref, host.refTo(planA)];
  host.pushOther({
    [structured]: text,
    [claiming]: recordText(claiming, intent('claiming', host.refTo(inspected), claims)),
  });
  expect((await host.input('intent', claiming)).claims).toEqual([
    { ref, document: JSON.parse(JSON.stringify(held)) as unknown },
    { ref: host.refTo(planA) },
  ]);
  const next = 'nav/plans/2031-04-05-next.md';
  host.pushOther({
    [structured]: recordText(structured, held, `superseded-by: ${next}\n`),
    [next]: recordText(next, plan('next', host.refTo(intended), []), `supersedes: ${structured}\n`),
  });
  await refuses(() => host.input('intent', claiming), `${structured} is superseded`);
});
