import { beforeAll, describe, expect, test } from 'bun:test';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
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
  decide,
  draft,
  intended,
  leaf,
  off,
  oneRun,
  openPlan,
  planHeld,
  reviewing,
  score,
  whole,
} from './plan.test-host';

const templates = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildPlanTemplate(templates);
});

const open = (answers = {}) => openPlan(scratch, template, answers);
const day = () => new Date().toISOString().slice(0, 10);

describe('plan, handed out', () => {
  test('goes from an intent to a filed plan that supersedes its group, revised once and resumed after every node', async () => {
    const host = openPlan(scratch, template, {}, true);
    const reach = async (answered: ReturnType<typeof host.next>, task: string) => {
      const given = ticketOf(await answered);
      expect(given.task).toBe(task);
      expect(ticketOf(await host.next())).toEqual(given);
      return given.input;
    };
    const asked = await reach(host.start({ intent: intended }), 'draft');
    expect(asked).toMatchObject({
      intent: { ref: { path: intended }, document: { goal: 'Serve tea.' } },
      predecessors: {
        items: [{ ref: { path: planHeld }, numbers: ['010', '020'] }],
        unchecked: [{ path: planA }],
      },
      leaf: { maxDays: 2 },
    });
    expect(asked).not.toHaveProperty('draft');
    expect(await reach(host.submit('draft', whole()), 'draft')).toEqual(asked);
    const found = await reach(host.submit('draft', { draft: whole() }), 'find');
    expect(found).toMatchObject({ run: 1, subject: { goal: 'Serve tea.' } });
    const two = { run: 1, candidates: [candidate('No cup'), candidate('No saucer')] };
    await reach(host.submit('find', two), 'merge');
    await reach(host.submit('merge', { duplicates: [] }), 'find');
    await reach(host.submit('find', { run: 2, candidates: [] }), 'score');
    const scores = [score('f-1', 5), score('f-2', 2)];
    expect(await reach(host.submit('score', { scores }), 'draft')).toMatchObject({
      draft: { goal: 'Tea is served.' },
      changes: [{ id: 'f-1', resolution: { by: 'rule', option: 'a' } }],
    });
    const changed = whole({ goal: 'Tea is served in a cup.' });
    await reach(host.submit('draft', { draft: changed, ...applied() }), 'verify');
    const shown = await reach(host.submit('verify', check(await host.next(), true)), 'review');
    expect(shown).toMatchObject({
      stress: 'on',
      needsYou: [],
      resolved: [{ id: 'f-1' }, { id: 'f-2' }],
      unchecked: [{ path: planA }],
    });
    expect(shown['draft']).toContain('# Serve the tea\n\nGreen tea is served.');
    expect(shown['draft']).toContain(
      '- 010 (pr): Tea 010 is served (R1) Days: build 0.5/1/1.5. Evidence: a cup of it.',
    );
    expect(shown['draft']).toContain(`- 020 of ${planHeld}: dropped. One is enough.`);
    const back = reviewing(await host.next(), 'revise', { notes: 'Say that it is hot.' });
    expect(await reach(host.submit('review', back), 'draft')).toMatchObject({
      draft: { goal: 'Tea is served in a cup.' },
      notes: 'Say that it is hot.',
      changes: [],
    });
    const name = 'Tea is served';
    const firstLeaf = ['010', '1', '1', '1'].join('.');
    const lastLeaf = ['010', '1', '1', '2'].join('.');
    const parent = { name, traces: [], evidence: [], estimates: [] };
    const deep = {
      workItems: [
        ...['010', '010.1', '010.1.1'].map((number) => leaf(number, parent)),
        leaf(firstLeaf, { name }),
        leaf(lastLeaf, { name, dependsOn: [firstLeaf] }),
      ],
      dispositions: whole().dispositions.map((entry) =>
        entry.outcome === 'became' ? { ...entry, items: [lastLeaf] } : entry,
      ),
      openQuestions: [{ question: 'Which cup?', decider: 'owner', blocks: [firstLeaf] }],
    };
    const hot = whole({ goal: 'Hot tea is served in a cup.', ...deep });
    const named = whole({ ...deep, goal: `Tea as ${firstLeaf} says.` });
    const address = JSON.stringify(await host.submit('draft', { draft: named }));
    expect(address).toContain('an IPv4 address');
    await reach(host.submit('draft', { draft: hot }), 'verify');
    await reach(host.submit('verify', check(await host.next(), true)), 'review');
    const old = await host.submit('review', { ...back, verdict: 'accept', notes: undefined });
    expect(JSON.stringify(old)).toContain('another-digest');
    const done = await host.submit('review', reviewing(await host.next(), 'accept'));

    const path = `nav/plans/${day()}-serve-the-tea.md`;
    expect(done).toMatchObject({
      status: 'done',
      outputs: {
        published: {
          ...{ path, outcome: 'filed', conflicts: [], predecessors: [planA, planHeld] },
          ...{ checkout: 'forwarded', notes: [] },
        },
        alsoFound: [],
      },
    });
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(publishedOf(done).commit);
    for (const one of [planA, planHeld]) {
      expect(host.held(one)).toContain(`\nsuperseded-by: ${path}\n`);
    }
    const text = host.held(path);
    expect(text).toContain(`\nsupersedes: ${planA}, ${planHeld}\n`);
    expect(text).toContain(
      '# Serve the tea\n\nThe plan ended `accepted`.\n\nIts owner accepted it.',
    );
    expect(text).toContain(`- ${lastLeaf} (pr): Tea is served (R1) Needs: ${firstLeaf}.`);
    expect(text).toContain('## Stress test\n\n### f-1 No cup\n');
    expect(text).toContain('- Resolution: chosen: Say it. (rule: ');
    expect(text).toContain('- Verified: yes; its goal\n\n### f-2 No saucer\n');
    expect(text).toContain('- Resolution: noted (rule: ');
    const stored = host.recorded(path);
    expect(stored).toMatchObject({
      ...{ outcome: 'accepted', revision: 2, acceptance: { kind: 'owner' } },
      derivedFrom: { path: intended },
      replaces: [{ path: planA }, { path: planHeld }],
      unchecked: [{ path: planA }],
      plan: { goal: 'Hot tea is served in a cup.' },
      stress: { points: [{ id: 'f-1', verification: { holds: true } }, { id: 'f-2' }] },
      reviews: [{ verdict: 'revise' }, { verdict: 'accept' }],
    });
    const head = plain(host.state, 'rev-parse', 'HEAD');
    const rounds = stored['rounds'] as Record<string, unknown>[];
    expect(rounds.map(({ node }) => node)).toEqual([
      ...['draft', 'find', 'merge', 'find', 'score', 'draft', 'verify'],
      ...['review', 'draft', 'verify', 'review'],
    ]);
    for (const [index, stamp] of rounds.entries()) {
      expect(stamp).toMatchObject({ head, made: { kind: 'handedOut' }, host: 'local' });
      expect(stamp['startedAt']).toBe(rounds[index - 1]?.['endedAt'] ?? stamp['startedAt']);
    }
    const exported = await host.run(['navigator', 'plan', 'export', '--format', 'wbs-plan', path]);
    expect(JSON.parse(exported.stdout)).toMatchObject({
      workItems: { length: 5, 3: { frozenNumber: firstLeaf } },
    });
  });

  test('refuses a reply with the codes of its problems, which its stamp keeps; off, one abandoned supersedes nothing', async () => {
    const host = open();
    await host.start({ intent: intended, set: off });
    const refuse = async (over: Parameters<typeof whole>[0], reason: string) => {
      const answered = await host.submit('draft', { draft: whole(over) });
      expect(answered).toMatchObject({ refused: { task: 'draft' } });
      expect(JSON.stringify(answered)).toContain(reason);
    };
    await refuse({ goal: `See ${host.state}/README.md` }, 'on this host');
    await refuse({ goal: ['Ask 10', '1.2.3'].join('.') }, 'an IPv4 address');
    await refuse({ dispositions: [] }, 'missing-disposition: ');
    const shown = await host.submit('draft', { draft: whole() });
    expect(ticketOf(shown)).toMatchObject({
      ...{ task: 'review', performer: 'person' },
      input: { stress: 'off', needsYou: [] },
    });
    const leaking = reviewing(shown, 'abandon', { notes: `See ${host.state}` });
    expect(await host.submit('review', leaking)).toMatchObject({ refused: { task: 'review' } });
    const given = reviewing(shown, 'abandon', { notes: 'Too late.' });
    const { path } = publishedOf(await host.submit('review', given));
    const stored = host.recorded(path);
    expect(stored).toMatchObject({ outcome: 'abandoned', reason: 'Too late.', stress: 'off' });
    expect(host.held(path)).toContain('## Stress test\n\nOff.\n');
    const made = { kind: 'handedOut' };
    expect((stored['rounds'] as { refusals: unknown }[])[0]?.refusals).toEqual(
      ['host-path', 'address', 'missing-disposition'].map((code) => ({
        ...{ code: 'judge', judged: code, made },
      })),
    );
    for (const text of [host.held(path), host.held(planA), host.held(planHeld)]) {
      expect(text).not.toMatch(/^superseded?(?:-by|s): /mu);
    }
  });

  test('one rejected is filed and supersedes nothing, and a record already published is not published twice', async () => {
    const host = open();
    await host.start({ intent: intended, set: off });
    const shown = await host.submit('draft', { draft: whole() });
    await host.submitAndDie('review', reviewing(shown, 'reject'));
    const tip = plain(host.remote, 'rev-parse', 'trunk');
    const { path } = publishedOf(await host.next());
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(tip);
    expect(host.recorded(path)).toMatchObject({ outcome: 'rejected' });
    expect(host.recorded(path)).not.toHaveProperty('acceptance');
    expect(host.held(planA)).toBe(legacy(planA).trim());
  });

  test('keeps a point for its owner, who settles it, overrules one the rules settled, and sees that gone', async () => {
    const host = open();
    await host.start({ intent: alone, set: oneRun });
    await host.submit('draft', { draft: draft() });
    const two = [candidate('No cup'), candidate('No saucer')];
    await host.submit('find', { run: 1, candidates: two });
    await host.submit('merge', { duplicates: [] });
    await host.submit('score', { scores: [score('f-1', 5), score('f-2', 8)] });
    const cup = { draft: draft({ goal: 'Tea is served in a cup.' }), ...applied() };
    await host.submit('draft', cup);
    const asked = await host.submit('verify', check(await host.next(), true));
    expect(ticketOf(asked).input).toMatchObject({
      needsYou: [{ id: 'f-2' }],
      resolved: [{ id: 'f-1', resolution: { by: 'rule' } }],
    });
    const early = await host.submit('review', reviewing(asked, 'accept'));
    expect(early).toMatchObject({ refused: { task: 'review' } });
    expect(JSON.stringify(early)).toContain('open-points');
    const decisions = [
      ...decide('f-1', 'dismissed').decisions,
      ...decide('f-2', 'deferred').decisions,
    ];
    const undo = await host.submit('review', reviewing(asked, 'revise', { decisions }));
    expect(ticketOf(undo)).toMatchObject({
      task: 'draft',
      input: { changes: [{ id: 'f-1', resolution: { undo: true } }] },
    });
    expect(ticketOf(await host.submit('draft', { draft: draft(), ...applied() })).task).toBe(
      'verify',
    );
    const gone = await host.submit('verify', check(await host.next(), true));
    const done = await host.submit('review', reviewing(gone, 'accept'));
    const { path } = publishedOf(done);
    expect(host.recorded(path)).toMatchObject({
      plan: { goal: 'Tea is served.' },
      stress: {
        points: [
          { resolution: { outcome: 'dismissed', by: 'owner' }, verification: { holds: true } },
          { resolution: { outcome: 'deferred', by: 'owner' } },
        ],
      },
    });
    expect(host.held(path)).toContain('- Resolution: dismissed (owner: The owner says so.)');
  });

  test('goes on from file, check and publish, where each was stopped', async () => {
    const host = open();
    const set = JSON.stringify({ stress: { enabled: false }, publish: { retries: 0 } });
    await host.start({ intent: intended, set });
    const gone = join(host.parent, 'gone.git');
    const shown = await host.submit('draft', { draft: whole() });
    renameSync(host.remote, gone);
    const stopped = await host.submit('review', reviewing(shown, 'accept'));
    expect(stopped).toMatchObject({ status: 'failed', task: 'file' });
    renameSync(gone, host.remote);
    host.onCheck(() => {
      throw new Error('the check broke');
    });
    expect(await host.next()).toMatchObject({ status: 'failed', task: 'check' });
    host.onCheck(() => {
      host.pushOther({ 'dash/moved.txt': 'x' });
    });
    const blocked = await host.next();
    expect(blocked).toMatchObject({ status: 'blocked', task: 'publish' });
    expect(JSON.stringify(blocked)).toContain('after 0 retries');
    host.onCheck(() => undefined);
    expect(await host.next()).toMatchObject({ outputs: { published: { outcome: 'filed' } } });
  });
});
