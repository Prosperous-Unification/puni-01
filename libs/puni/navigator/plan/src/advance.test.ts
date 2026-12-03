import { describe, expect, test } from 'bun:test';
import { planTargets } from '@puni-monorepo/shared-plan';
import { recordsModule } from '@puni-monorepo/shared-records';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { closeAfterEach, memoryHost, runTestLeaf } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { advance } from './advance';
import { planCommands } from './group';
import { navigatorPlanModule } from './module';
import {
  actor,
  at,
  asInTheCheckout,
  candidate,
  draft,
  drafted,
  hash,
  leaf,
  planRef,
  Run,
  score,
  settings,
  stampOf,
  stressed,
  waive,
} from './plan.test-host';

test('a review an agent made is a fault, whatever it says', () => {
  const run = drafted();
  const made = { kind: 'performed', tries: [] };
  const answer = advance({
    plan: run.plan,
    reply: { digest: run.digest, verdict: 'accept' },
    stamp: { ...stampOf('review'), made },
    at,
  });
  expect(answer).toEqual({
    kind: 'fault',
    reason: 'an agent made the reply of review, which is for a person to make',
  });
});

describe('the draft, its stress test off', () => {
  test('goes to the owner with its digest, and the stamp is kept', () => {
    const run = drafted();
    const [first] = draft().workItems;
    expect(run.document).toMatchObject({
      outcome: 'abandoned',
      reason: 'The run ended before its draft was accepted, rejected or abandoned.',
      stress: 'off',
      plan: { workItems: [{ ...first, type: null, priority: null }] },
      run: { endedAt: at },
      rounds: [{ ...stampOf('draft'), id: 'S1' }],
    });
    expect(run.next?.input).toMatchObject({ stress: 'off', needsYou: [], resolved: [] });
    expect(run.digest).toBeString();
  });

  test('keeps a type and a priority it gives', () => {
    const run = new Run();
    run.send({ draft: draft({ workItems: [leaf('010', { type: 'spike', priority: 3 })] }) });
    expect(run.document.plan?.workItems[0]).toMatchObject({ type: 'spike', priority: 3 });
  });

  test('a refused one changes nothing', () => {
    const run = new Run();
    const before = JSON.stringify(run.plan);
    run.refuse({ draft: draft({ workItems: [] }) });
    expect(JSON.stringify(run.plan)).toBe(before);
  });

  test('claims of changes nobody asked for are refused', () => {
    const reply = { draft: draft(), applied: [{ point: 'f-1', at: 'here' }] };
    expect(new Run().refuse(reply)).toEqual(['claims']);
  });
});

describe('the review', () => {
  test('accept puts exactly the reviewed draft in force', () => {
    const run = drafted();
    const { digest } = run;
    expect(run.review('accept')).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      stress: 'off',
      acceptance: { kind: 'owner', digest, by: actor },
      reviews: [{ digest, verdict: 'accept', by: actor, at }],
      rounds: [{ node: 'draft' }, { node: 'review' }],
    });
    expect(run.document).not.toHaveProperty('reason');
    expect(run.next?.input).toEqual({ outcome: 'accepted', record: draft().record });
  });

  test('revise sends the draft back with the notes, and the old digest counts no more', () => {
    const run = drafted();
    const { digest } = run;
    expect(run.review('revise', { notes: 'Less.' })).toBe('draft');
    expect(run.next?.input).toMatchObject({
      notes: 'Less.',
      draft: { goal: 'Do it.' },
      changes: [],
      leaf: { maxDays: 2 },
      intent: { ref: run.document.derivedFrom, document: { goal: 'Do it.' } },
    });
    expect(run.send({ draft: draft({ goal: 'Do less.' }) })).toBe('review');
    expect(run.refuse({ digest, verdict: 'accept' })).toEqual(['another-digest']);
    expect(run.review('accept')).toBe('file');
    expect(run.document.plan?.goal).toBe('Do less.');
  });

  test.each([
    ['reject', 'rejected'],
    ['abandon', 'abandoned'],
  ])('%s ends it as %s, the draft kept', (verdict, outcome) => {
    const run = drafted();
    expect(run.review(verdict, { notes: 'No.' })).toBe('file');
    expect(run.document).toMatchObject({ outcome, plan: { goal: 'Do it.' }, stress: 'off' });
    expect(run.document).not.toHaveProperty('acceptance');
    expect('reason' in run.document ? run.document.reason : 'none').toBe(
      outcome === 'abandoned' ? 'No.' : 'none',
    );
  });

  const decisions = [{ point: 'f-1', outcome: 'dismissed', reason: 'No.' }];
  test.each<[readonly string[], object]>([
    [['schema'], { verdict: 'fine' }],
    [['schema'], { more: 1 }],
    [['another-digest'], { digest: hash }],
    [['notes-missing'], { verdict: 'revise' }],
    [['notes-missing'], { verdict: 'revise', decisions: [] }],
    [['notes-missing'], { verdict: 'abandon' }],
    [['accept-alone'], { notes: 'Fine.' }],
    [['accept-alone'], { decisions }],
    [['decisions-unused'], { verdict: 'reject', decisions }],
    [['decisions'], { verdict: 'revise', decisions }],
  ])('is refused as %j when %j', (codes, over) => {
    const run = drafted();
    expect(run.refuse({ digest: run.digest, verdict: 'accept', ...over })).toEqual([...codes]);
  });
});

describe('the waiver, with the stress test off', () => {
  test('puts the draft in force at once', () => {
    const run = new Run(waive(settings));
    expect(run.send({ draft: draft() })).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      reviews: [],
      stress: 'off',
      acceptance: { kind: 'waived', settings: { digest: hash }, irreversible: [] },
    });
  });

  test('still checks the draft', () => {
    const reply = { draft: draft({ workItems: [] }) };
    expect(new Run(waive(settings)).refuse(reply)).toEqual(['uncovered-requirement']);
  });

  test('counts for nothing with something set over it, the stress test among others', () => {
    const run = new Run({ ...waive(settings), overrides: { stress: { enabled: false } } });
    expect(run.take({ draft: draft() })).toMatchObject({
      kind: 'fault',
      reason: expect.stringContaining('only a committed settings file') as never,
    });
  });
});

describe('two plans without data, merged into one', () => {
  const merged = () => new Run(settings, [{ ref: planRef('a') }, { ref: planRef('b') }]);
  const became = (name: string) => ({
    from: { ref: planRef(name) },
    outcome: 'became' as const,
    items: ['010'],
    reason: 'So.',
  });

  test('each needs a disposition, and the record says their items were not checked', () => {
    const run = merged();
    const codes = run.refuse({ draft: draft({ dispositions: [became('a')] }) });
    expect(codes).toEqual(['missing-disposition']);
    expect(run.send({ draft: draft({ dispositions: [became('a'), became('b')] }) })).toBe('review');
    run.review('accept');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      replaces: [planRef('a'), planRef('b')],
      unchecked: [planRef('a'), planRef('b')],
    });
  });

  test('a disposition of one of their items is optional', () => {
    const ofOne = {
      from: { ref: planRef('a'), workItem: '7' },
      outcome: 'dropped' as const,
      items: [],
      reason: 'So.',
    };
    const reply = { draft: draft({ dispositions: [became('a'), became('b'), ofOne] }) };
    expect(merged().send(reply)).toBe('review');
  });
});

test('every route a reply takes is one a workflow declares, and every one declared is taken', () => {
  const taken = new Set<string>();
  const follow = (run: Run, replies: readonly unknown[]) => {
    for (const reply of replies) {
      const from = run.plan.work.next;
      const given = typeof reply === 'function' ? (reply as (run: Run) => unknown)(run) : reply;
      taken.add(`${from} ${run.send(given)}`);
    }
  };
  const first = { draft: draft() };
  const none = { run: 1, candidates: [] };
  const found = { run: 1, candidates: [candidate('One')] };
  const merged = { duplicates: [] };
  const high = { scores: [score('f-1', 8, [3, 1])] };
  const safe = { scores: [score('f-1', 5, [9, 1])] };
  const applied = { draft: draft({ goal: 'New.' }), applied: [{ point: 'f-1', at: 'here' }] };
  const check = (holds: boolean) => (run: Run) => run.check(holds);
  const twice = { ...stressed, values: { ...stressed.values } };
  twice.values.stress = { ...stressed.values.stress, runs: 2 };
  for (const resolved of [settings, waive(settings)]) follow(new Run(resolved), [first]);
  for (const resolved of [stressed, waive(stressed)]) follow(new Run(resolved), [first, none]);
  follow(new Run(twice), [first, none, { ...found, run: 2 }, merged]);
  follow(new Run(twice), [first, found, merged, { ...none, run: 2 }, high]);
  follow(new Run(stressed), [first, found, merged, safe, applied, check(false), applied]);
  follow(new Run(stressed), [first, found, merged, safe, applied, check(true)]);
  follow(new Run(waive(stressed)), [first, found, merged, safe, applied, check(true)]);
  const cannot = { draft: draft(), cannot: [{ point: 'f-1', why: 'It clashes.' }] };
  follow(new Run(stressed), [first, found, merged, safe, cannot]);
  follow(new Run(waive(stressed)), [first, found, merged, { scores: [score('f-1', 5, [1, 1])] }]);
  const decide = (outcome: string) => [{ point: 'f-1', outcome, text: 'Do.', reason: 'So.' }];
  const run = new Run(stressed);
  const reviewing = (over: object) => () => ({ digest: run.digest, verdict: 'revise', ...over });
  follow(run, [
    ...[first, found, merged, high],
    reviewing({ decisions: decide('dismissed') }),
    reviewing({ notes: 'More.' }),
    first,
    reviewing({ verdict: 'accept' }),
  ]);
  const declared = Object.entries(planTargets).flatMap(([from, targets]) =>
    targets.map((to) => `${from} ${to}`),
  );
  expect([...taken].sort()).toEqual(declared.sort());
});

describe('what no reply can mend is a fault', () => {
  const accepted = drafted();
  accepted.review('accept');

  test.each([
    ['a plan that cannot be read', { plan: {} }, 'the plan cannot be read'],
    ['a bad stamp', { stamp: {} }, 'the stamp cannot be used'],
    ['a stamp of another node', { stamp: stampOf('review') }, 'the reply is of review'],
    ['a time that is none', { at: 'now' }, 'the time cannot be used'],
    ['a plan that is done', { plan: accepted.plan }, 'takes no more replies'],
  ])('%s', (_, over, reason) => {
    expect(new Run().take({ draft: draft() }, over)).toMatchObject({
      kind: 'fault',
      reason: expect.stringContaining(reason) as never,
    });
  });
});

describe('navigator plan advance', () => {
  const track = closeAfterEach();
  const send = (input: string) => {
    const container = track(
      DiBag.createBuilder()
        .withInstalledModules([checkoutModule, recordsModule, navigatorPlanModule])
        .withServices({ ...memoryHost({}).services, remoteRecords: asInTheCheckout })
        .buildContainer(),
    );
    const services = container.resolve('navigatorPlanServices');
    const kind = 'navigator plan advance';
    return runTestLeaf({ commands: planCommands, services }, kind, { kind, input }, '/w/demo');
  };
  const given = { plan: new Run().plan, reply: { draft: draft() }, stamp: stampOf('draft'), at };

  test('prints the next plan and where it leads', async () => {
    const run = await send(JSON.stringify(given));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      kind: 'advanced',
      plan: { work: { next: 'review' } },
      next: { node: 'review' },
    });
  });

  test('prints the problems of a reply and exits 1', async () => {
    const reply = { draft: draft({ workItems: [] }) };
    const run = await send(JSON.stringify({ ...given, reply }));
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      kind: 'refused',
      problems: [{ code: 'uncovered-requirement' }],
    });
  });

  test.each([
    ['{', '--input'],
    ['1', '--input is not a JSON object'],
    ['{}', 'the plan cannot be read'],
  ])('refuses what no reply can mend, as %j', async (input, reason) => {
    const run = await send(input);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(reason);
  });
});
