import { describe, expect, test } from 'bun:test';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { intentTargets, judgeIntentAcceptance, reviewedIntent } from '@puni-monorepo/shared-intent';
import { closeAfterEach, runTestLeaf } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { intentCommands } from './group';
import {
  actor,
  at,
  decision,
  draft,
  drafted,
  hash,
  requirement,
  Run,
  stampOf,
  waived,
} from './intent.test-host';
import { navigatorIntentModule } from './module';

const unfinished = 'The run ended before its draft was accepted, rejected or abandoned.';

/** What every run of this file replaces. */
const replaces = { group: 'G1', plans: new Run().document.replaces };

describe('the draft', () => {
  test('goes to the owner with its digest, and the stamp is kept', () => {
    const run = drafted();
    const digest = digestOfDraft(reviewedIntent(run.document, draft()));
    const inspection = run.document.derivedFrom;
    expect(run.next).toEqual({
      node: 'review',
      input: { draft: draft(), inspection, replaces, digest, reviews: [] },
    });
    expect(run.document).toMatchObject({
      outcome: 'abandoned',
      reason: unfinished,
      intent: draft(),
      run: { endedAt: at },
      rounds: [{ ...stampOf('draft'), id: 'S1' }],
    });
  });

  test('a refused one changes nothing', () => {
    const run = new Run();
    const before = JSON.stringify(run.intent);
    run.refuse(draft({ requirements: [] }));
    expect(JSON.stringify(run.intent)).toBe(before);
  });
});

describe('the review', () => {
  test('accept puts exactly the reviewed draft in force', () => {
    const run = drafted();
    const { digest } = run;
    expect(run.send({ digest, verdict: 'accept' })).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      intent: draft(),
      acceptance: { kind: 'owner', digest, by: actor },
      reviews: [{ digest, verdict: 'accept', by: actor, at }],
      rounds: [
        { id: 'S1', node: 'draft' },
        { id: 'S2', node: 'review' },
      ],
    });
    expect(run.document).not.toHaveProperty('reason');
    expect(run.next?.input).toEqual({ outcome: 'accepted', record: draft().record });
    expect(judgeIntentAcceptance(run.document)).toBeUndefined();
  });

  const other = { path: 'nav/other.md', digest: hash };
  const changes: [string, object][] = [
    ['inspection', { derivedFrom: other }],
    ['group', { group: 'G2' }],
    ['plans to replace', { replaces: [other] }],
  ];

  test.each(changes)('of another %s is refused', (_, change) => {
    const run = drafted();
    const reply = { digest: run.digest, verdict: 'accept' };
    const intent = { ...run.intent, document: { ...run.document, ...change } };
    expect(run.take(reply, { intent })).toMatchObject({
      kind: 'refused',
      problems: [{ code: 'another-digest' }],
    });
  });

  test.each(changes)('of a filed intent does not stand for another %s', (_, change) => {
    const run = drafted();
    run.send({ digest: run.digest, verdict: 'accept' });
    expect(judgeIntentAcceptance({ ...run.document, ...change })).toContain('its owner accepted');
  });

  test.each<[string, object]>([
    ['no stamp', { rounds: [] }],
    ['a stamp of a reply an agent made', { made: { kind: 'performed', tries: [] } }],
    ['a stamp of another node', { node: 'draft' }],
    ['a stamp of somebody else', { actor: { kind: 'person', id: 'else' } }],
  ])('of a filed intent does not stand on %s', (_, change) => {
    const run = drafted();
    run.send({ digest: run.digest, verdict: 'accept' });
    const rounds = run.document.rounds.map((stamp) => ({ ...stamp, ...change }));
    expect(judgeIntentAcceptance({ ...run.document, rounds, ...change })).toBe(
      'its last stamp is of no review handed out to its owner',
    );
  });

  test('revise sends the draft back with the notes, as often as it takes', () => {
    const run = drafted();
    const { digest: first } = run;
    expect(run.send({ digest: first, verdict: 'revise', notes: 'Less.' })).toBe('draft');
    expect(run.next?.input).toEqual({
      goal: 'Do it.',
      direction: '',
      basis: run.document.basis,
      inspection: run.document.derivedFrom,
      replaces,
      traceAt: 7,
      draft: draft(),
      notes: 'Less.',
    });
    expect(run.document.outcome).toBe('abandoned');
    expect(run.send(draft({ problem: 'Smaller.' }))).toBe('review');
    expect(run.digest).not.toBe(first);
    expect(run.refuse({ digest: first, verdict: 'accept' })).toEqual(['another-digest']);
    expect(run.send({ digest: run.digest, verdict: 'accept' })).toBe('file');
    expect(run.document.intent?.problem).toBe('Smaller.');
    expect(run.document.reviews.map(({ verdict }) => verdict)).toEqual(['revise', 'accept']);
  });

  test('reject ends it, the draft kept', () => {
    const run = drafted();
    expect(run.send({ digest: run.digest, verdict: 'reject', notes: 'No.' })).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'rejected',
      intent: draft(),
      reviews: [{ verdict: 'reject', notes: 'No.' }],
    });
    expect(run.document).not.toHaveProperty('acceptance');
    expect(run.document).not.toHaveProperty('reason');
  });

  test('abandon ends it with the notes as the reason', () => {
    const run = drafted();
    expect(run.send({ digest: run.digest, verdict: 'abandon', notes: 'Too late.' })).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'abandoned',
      reason: 'Too late.',
      intent: draft(),
    });
  });

  test.each([
    ['schema', { verdict: 'fine' }],
    ['another-digest', { digest: hash }],
    ['notes-missing', { verdict: 'revise' }],
    ['notes-missing', { verdict: 'abandon' }],
  ])('is refused as %s', (code, over) => {
    const run = drafted();
    expect(run.refuse({ digest: run.digest, verdict: 'accept', ...over })).toEqual([code]);
  });
});

describe('the waiver', () => {
  test('puts the draft in force at once, listing every decision that cannot be undone', () => {
    const run = new Run(waived);
    const decisions = [
      decision({ id: 'D1', reversible: false }),
      decision({ id: 'D2' }),
      decision({ id: 'D3', reversible: false }),
    ];
    expect(run.send(draft({ design: { ...draft().design, decisions } }))).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      reviews: [],
      acceptance: {
        kind: 'waived',
        settings: { path: waived.source, commit: waived.commit, digest: hash },
        irreversible: ['D1', 'D3'],
      },
    });
  });

  test('still checks the draft', () => {
    const reply = draft({ requirements: [requirement({ scenarios: [] })] });
    expect(new Run(waived).refuse(reply)).toEqual(['must-without-scenario']);
  });

  test.each([
    ['in no commit', { commit: null }],
    ['with something set', { overrides: { traceAt: 10 } }],
  ])('%s counts for nothing', (_, over) => {
    expect(new Run({ ...waived, ...over }).take(draft())).toMatchObject({
      kind: 'fault',
      reason: expect.stringContaining('only a committed settings file') as never,
    });
  });
});

test('every route a reply takes is one a workflow declares, and every one declared is taken', () => {
  const taken = new Set([
    `draft ${new Run().send(draft())}`,
    `draft ${new Run(waived).send(draft())}`,
  ]);
  for (const verdict of ['accept', 'revise', 'reject', 'abandon']) {
    const run = drafted();
    taken.add(`review ${run.send({ digest: run.digest, verdict, notes: 'So.' })}`);
  }
  const declared = Object.entries(intentTargets).flatMap(([from, targets]) =>
    targets.map((to) => `${from} ${to}`),
  );
  expect([...taken].sort()).toEqual(declared.sort());
});

describe('what no reply can mend is a fault', () => {
  const accepted = drafted();
  accepted.send({ digest: accepted.digest, verdict: 'accept' });

  test.each([
    ['an intent that cannot be read', { intent: {} }, 'the intent cannot be read'],
    ['a bad stamp', { stamp: {} }, 'the stamp cannot be used'],
    ['a stamp of another node', { stamp: stampOf('review') }, 'the reply is of review'],
    ['a time that is none', { at: 'now' }, 'the time cannot be used'],
    ['an intent that is done', { intent: accepted.intent }, 'takes no more replies'],
    [
      'a done intent sent back',
      { intent: { ...accepted.intent, work: { next: 'draft' } } },
      'it is accepted, so it takes no reply of draft',
    ],
  ])('%s', (_, over, reason) => {
    expect(new Run().take(draft(), over)).toMatchObject({
      kind: 'fault',
      reason: expect.stringContaining(reason) as never,
    });
  });
});

test('a review an agent made is a fault; a draft it made is not', () => {
  const made = { kind: 'performed', tries: [] };
  const run = drafted();
  const reply = { digest: run.digest, verdict: 'accept' };
  expect(run.take(reply, { stamp: { ...stampOf('review'), made } })).toEqual({
    kind: 'fault',
    reason: 'an agent made the reply of review, which is for a person to make',
  });
  const first = new Run().take(draft(), { stamp: { ...stampOf('draft'), made } });
  expect(first.kind).toBe('advanced');
});

describe('navigator intent advance', () => {
  const track = closeAfterEach();
  const send = (input: string) => {
    const container = track(
      DiBag.createBuilder().withInstalledModules([navigatorIntentModule]).buildContainer(),
    );
    const services = container.resolve('navigatorIntentServices');
    const kind = 'navigator intent advance';
    return runTestLeaf({ commands: intentCommands, services }, kind, { kind, input }, '/w/demo');
  };
  const given = { intent: new Run().intent, reply: draft(), stamp: stampOf('draft'), at };

  test('prints the next intent and where it leads', async () => {
    const run = await send(JSON.stringify(given));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      kind: 'advanced',
      intent: { work: { next: 'review' } },
      next: { node: 'review' },
    });
  });

  test('prints the problems of a reply and exits 1', async () => {
    const run = await send(JSON.stringify({ ...given, reply: draft({ requirements: [] }) }));
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({
      kind: 'refused',
      problems: [{ code: 'untraced-question' }],
    });
  });

  test.each([
    ['{', '--input'],
    ['1', '--input is not a JSON object'],
    ['{}', 'the intent cannot be read'],
  ])('refuses what no reply can mend, as %j', async (input, reason) => {
    const run = await send(input);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(reason);
  });
});
