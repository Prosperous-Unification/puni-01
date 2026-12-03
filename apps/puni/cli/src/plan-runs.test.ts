import { beforeAll, describe, expect, test } from 'bun:test';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import { legacy, plain, planA, publishedOf, ticketOf } from './inspect.test-host';
import {
  alone,
  applied,
  buildPlanTemplate,
  candidate,
  check,
  draft,
  intended,
  leaf,
  off,
  oneRun,
  openPlan,
  planHeld,
  recordOf,
  rejected,
  reviewing,
  score,
  superseded,
  unattended,
  untested,
  whole,
} from './plan.test-host';

const templates = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildPlanTemplate(templates);
});

const open = (answers = {}) => openPlan(scratch, template, answers);
const profiled = ['--profile', 'asking'];

describe('plan, performed', () => {
  const stress = {
    find: [{ run: 1, candidates: [candidate('No cup', false)] }],
    merge: [{ duplicates: [] }],
    score: [{ scores: [score('f-1', 5)] }],
    verify: [check(true)],
  };
  const drafts = [
    { draft: draft({ workItems: [] }) },
    { draft: draft() },
    { draft: draft({ goal: 'In a cup.' }), ...applied() },
  ];

  test('hands only the review out, and stamps who made each reply', async () => {
    const answers = { ...stress, find: [{ run: 1, candidates: [candidate('No cup')] }] };
    const host = open({ ...answers, draft: drafts });
    const set = oneRun;
    const shown = await host.start({ intent: alone, set }, ...profiled);
    expect(ticketOf(shown)).toMatchObject({
      ...{ task: 'review', performer: 'person' },
      input: { needsYou: [], resolved: [{ id: 'f-1' }] },
    });
    const done = await host.submit('review', reviewing(shown, 'accept'));
    const rounds = host.recorded(publishedOf(done).path)['rounds'] as {
      node: string;
      made: { kind: string; tries?: { model: string }[] };
      refusals: unknown;
    }[];
    expect(rounds.map(({ node, made }) => [node, made.tries?.at(-1)?.model ?? made.kind])).toEqual([
      ['draft', 'm-ask'],
      ['find', 'm-ask'],
      ['merge', 'm-ask'],
      ['score', 'm-score'],
      ['draft', 'm-ask'],
      ['verify', 'm-score'],
      ['review', 'handedOut'],
    ]);
    expect(rounds[0]?.refusals).toMatchObject([{ code: 'judge' }]);
    expect(host.seen.every(({ workspace }) => workspace.directory === host.worktree)).toBe(true);
  });

  test('needs nobody when a committed file waives acceptance, and says what nobody looked at', async () => {
    const host = open({ ...stress, draft: drafts });
    const done = await host.start({ intent: alone, settings: unattended }, ...profiled);
    const { path } = publishedOf(done);
    expect(host.recorded(path)).toMatchObject({
      ...{ outcome: 'accepted', reviews: [] },
      acceptance: {
        kind: 'waived',
        settings: { path: unattended, commit: plain(host.state, 'rev-parse', 'HEAD') },
        irreversible: ['f-1'],
      },
    });
    expect(host.held(path)).toContain(`Its review was waived by ${unattended} at `);
    const other = open({ draft: [{ draft: draft() }] });
    const second = await other.start({ intent: alone, settings: untested }, ...profiled);
    expect(other.recorded(publishedOf(second).path)).toMatchObject({
      ...{ outcome: 'accepted', stress: 'off' },
    });
    expect(other.seen.map(({ task }) => task)).toEqual(['draft']);
  });

  test('is abandoned, naming the point, when acceptance is waived and only an owner could settle it', async () => {
    const answers = { ...stress, draft: [{ draft: whole() }] };
    const host = open({ ...answers, score: [{ scores: [score('f-1', 5, [1, 1])] }] });
    const done = await host.start({ intent: intended, settings: unattended }, ...profiled);
    const { path } = publishedOf(done);
    const reason = 'Acceptance is waived, and these points need an owner: f-1.';
    expect(host.recorded(path)).toMatchObject({ outcome: 'abandoned', reason });
    expect(host.held(path)).toContain('- Resolution: open');
    expect(host.held(planA)).toBe(legacy(planA).trim());
  });
});

describe('context', () => {
  test('refuses what it cannot build on, by name, before any agent works', async () => {
    const host = open({ draft: [{ draft: whole() }] });
    const refuse = async (given: Record<string, string>, reason: string) => {
      const answered = await host.start(given, ...profiled);
      expect(answered).toMatchObject({ status: 'failed', task: 'context' });
      expect('reason' in answered ? answered.reason : '').toContain(reason);
      host.useState(`${String(Math.random())}.sqlite`);
    };
    await refuse({ intent: planA }, `${planA} is a record of the kind plan, not intent`);
    await refuse({ intent: superseded }, `${superseded} is superseded`);
    await refuse({ intent: rejected }, `${rejected} is not in force`);
    const waiver = JSON.stringify({ acceptance: 'waived' });
    await refuse({ intent: alone, set: waiver }, 'cannot waive acceptance');
    await refuse(
      { intent: alone, settings: unattended, set: off },
      'cannot change stress when acceptance is waived',
    );
    const leaking = host.held(alone).replace('"Serve green."', `"See ${host.state}."`);
    host.pushOther({ [alone]: `${leaking}\n` });
    await refuse({ intent: alone }, 'the inputs cannot be kept');
    expect(host.seen).toEqual([]);
    expect(plain(host.records, 'worktree', 'list').split('\n')).toHaveLength(1);
  });
});

test('a plan whose predecessor or intent went meanwhile is a conflict that supersedes nothing, and a later start is refused', async () => {
  const host = open();
  const file = async (title: string) => {
    const record = { ...draft().record, title };
    const shown = await host.submit('draft', { draft: whole({ record }) });
    return host.submit('review', reviewing(shown, 'accept'));
  };
  host.useState('meanwhile.sqlite');
  await host.start({ intent: intended, set: off });
  host.useState('first.sqlite');
  await host.start({ intent: intended, set: off });
  const { path } = publishedOf(await file('Serve it first'));
  host.useState('meanwhile.sqlite');
  const done = await file('Serve it second');
  const conflicts = [
    `${planA} is superseded`,
    `${planHeld} is superseded`,
    `${intended} is already planned by ${path}`,
  ];
  expect(done).toMatchObject({
    outputs: { published: { outcome: 'conflict', conflicts, predecessors: [] } },
  });
  const second = publishedOf(done).path;
  expect(host.recorded(second)).toMatchObject({
    ...{ outcome: 'conflict', reason: conflicts.join('; '), stress: 'off' },
  });
  expect(host.recorded(second)).not.toHaveProperty('acceptance');
  expect(host.held(second)).toContain(
    `# Serve it second\n\nThe plan ended \`conflict\`: ${conflicts.join('; ')}. It supersedes nothing.\n\n## Goal\n`,
  );
  expect(host.held(second)).not.toContain('accepted it');
  expect(host.held(planA)).toContain(`\nsuperseded-by: ${path}\n`);

  host.useState('third.sqlite');
  const refused = await host.start({ intent: intended, set: off });
  expect(refused).toMatchObject({ status: 'failed', task: 'context' });
  expect(JSON.stringify(refused)).toContain(`${planA} is superseded`);

  host.useState('replaced.sqlite');
  await host.start({ intent: alone, set: off });
  const next = 'nav/intents/2031-04-04-next.md';
  host.pushOther({
    [alone]: host.held(alone).replace('\n---\n\n#', `\nsuperseded-by: ${next}\n---\n\n#`) + '\n',
    [next]: recordOf(
      next,
      {
        ...host.recorded(alone),
        run: {
          id: 'run-next',
          startedAt: '2031-04-04T00:00:00.000Z',
          endedAt: '2031-04-04T00:00:00.000Z',
        },
      },
      `supersedes: ${alone}\n`,
    ),
  });
  const shown = await host.submit('draft', { draft: draft({ workItems: [leaf('010')] }) });
  expect(await host.submit('review', reviewing(shown, 'accept'))).toMatchObject({
    outputs: { published: { outcome: 'conflict', conflicts: [`${alone} is superseded`] } },
  });
});

test('a run resumed where another records repository is refuses a reply', async () => {
  const host = open();
  await host.start({ intent: alone });
  const other = plain(host.state, 'remote', 'get-url', 'origin');
  plain(host.records, 'remote', 'set-url', 'origin', other);
  expect(JSON.stringify(await host.submit('draft', { draft: draft() }))).toContain(
    'the destination of the system-records repository',
  );
});
