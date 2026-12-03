import { beforeAll, describe, expect, test } from 'bun:test';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
} from '@puni-monorepo/shared-testing';
import { type InspectHost, plain, planA, publishedOf, ticketOf } from './inspect.test-host';
import {
  buildIntentTemplate,
  draft,
  inputs,
  inspected,
  openIntent,
  reviewing,
  superseded,
  unattended,
  undecided,
  ungrouped,
} from './intent.test-host';

const templates = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildIntentTemplate(templates);
});

const open = (answers = {}) => openIntent(scratch, template, answers);
const day = () => new Date().toISOString().slice(0, 10);
const titled = (title: string) => draft({ record: { ...draft().record, title } });
const profiled = ['--profile', 'asking'];

/** Has the draft `given` of a run that stands at `draft` accepted. */
async function accept(host: InspectHost, given = draft()) {
  const shown = await host.submit('draft', given);
  return host.submit('review', reviewing(shown, 'accept'));
}

describe('intent, handed out', () => {
  test('goes from an inspection to a filed intent, revised once and resumed after every node', async () => {
    const host = openIntent(scratch, template, {}, true);
    const reach = async (answered: ReturnType<typeof host.next>) => {
      const given = await answered;
      expect(ticketOf(await host.next())).toEqual(ticketOf(given));
      return given;
    };
    const asked = ticketOf(await reach(host.start(inputs)));
    expect(asked).toMatchObject({
      task: 'draft',
      performer: 'agent',
      input: {
        goal: 'Serve tea.',
        direction: 'Serve green.',
        basis: [{ question: 'Q1', by: 'owner', answer: 'Serve green.' }],
        inspection: { path: inspected },
        replaces: { group: 'G1', plans: [{ path: planA }] },
      },
    });
    const shown = await reach(host.submit('draft', titled('Serve tea')));
    const { performer, input } = ticketOf(shown);
    expect(performer).toBe('person');
    expect(input['draft']).toStartWith('# Serve tea\n');
    expect(input['replaces']).toMatchObject({ group: 'G1', plans: [{ path: planA }] });
    expect(input['draft']).toContain(`- ${planA} of the group G1\n`);
    expect(input['draft']).toContain('- D1 (cannot be undone): Use a kettle.');
    const back = reviewing(shown, 'revise', 'Say that it is green.');
    expect(ticketOf(await reach(host.submit('review', back)))).toMatchObject({
      task: 'draft',
      input: { draft: { record: { title: 'Serve tea' } }, notes: 'Say that it is green.' },
    });
    const again = await reach(host.submit('draft', draft()));
    const old = await host.submit('review', back);
    expect(old).toMatchObject({ refused: { task: 'review' } });
    expect(JSON.stringify(old)).toContain('another-digest');
    const done = await host.submit('review', reviewing(again, 'accept'));

    expect(done).toMatchObject({
      status: 'done',
      outputs: {
        published: {
          path: `nav/intents/${day()}-serve-green-tea.md`,
          outcome: 'filed',
          conflicts: [],
          predecessors: [],
          checkout: 'forwarded',
          notes: [],
        },
        alsoFound: [],
      },
    });
    expect((await host.next()).status).toBe('done');
    const published = publishedOf(done);
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(published.commit);
    expect(host.held(published.path)).toContain(
      '# Serve green tea\n\nThe intent ended `accepted`.',
    );
    const held = host.recorded(published.path);
    expect(held).toMatchObject({
      outcome: 'accepted',
      revision: 3,
      derivedFrom: { path: inspected },
      replaces: [{ path: planA }],
      acceptance: { kind: 'owner' },
      intent: JSON.parse(JSON.stringify(draft())) as object,
      reviews: [{ verdict: 'revise' }, { verdict: 'accept' }],
    });
    const head = plain(host.state, 'rev-parse', 'HEAD');
    expect(host.held(published.path)).toContain(`\ncommit: ${head}\n`);
    const rounds = held['rounds'] as Record<string, unknown>[];
    expect(rounds.map(({ node }) => node)).toEqual(['draft', 'review', 'draft', 'review']);
    for (const [index, stamp] of rounds.entries()) {
      expect(stamp).toMatchObject({ head, made: { kind: 'handedOut' }, host: 'local' });
      const before = rounds[index - 1]?.['endedAt'] ?? stamp['startedAt'];
      expect(stamp['startedAt']).toBe(before);
    }
  });

  test('refuses a reply with the codes of its problems, which its stamp keeps; one abandoned claims nothing', async () => {
    const host = open();
    await host.start(inputs);
    const refuse = async (reply: object, reason: string) => {
      const answered = await host.submit('draft', reply);
      expect(answered).toMatchObject({ refused: { task: 'draft' } });
      expect(JSON.stringify(answered)).toContain(reason);
    };
    const said = (problem: string) => draft({ problem });
    const secret = ['ghp', '0'.repeat(36)].join('_');
    await refuse(said(`See ${host.state}/README.md`), 'on this host');
    await refuse(said(`See ${host.records}/README.md`), 'on this host');
    await refuse(said(`Use ${secret}`), 'looks like a GitHub token');
    await refuse(said(['Ask 10', '1.2.3'].join('.')), 'an IPv4 address');
    const untraced = draft().requirements.map((one) => ({ ...one, traces: [], scenarios: [] }));
    await refuse(draft({ requirements: untraced }), 'untraced-question: ');
    await refuse({ nothing: true }, 'does not meet its schema');
    const shown = await host.submit('draft', draft());
    const leaking = reviewing(shown, 'abandon', `See ${host.state}`);
    expect(await host.submit('review', leaking)).toMatchObject({ refused: { task: 'review' } });
    const { path } = publishedOf(
      await host.submit('review', reviewing(shown, 'abandon', 'Too late.')),
    );
    const held = host.recorded(path);
    expect(held).toMatchObject({ outcome: 'abandoned', reason: 'Too late.' });
    const made = { kind: 'handedOut' };
    const judged = (code: string) => ({ code: 'judge', judged: code, made });
    expect((held['rounds'] as { refusals: unknown }[])[0]?.refusals).toEqual([
      ...['host-path', 'host-path', 'credential', 'address'].map(judged),
      judged('must-without-scenario untraced-question'),
      { code: 'schema', made },
    ]);
    host.useState('again.sqlite');
    await host.start(inputs);
    const again = await host.submit('draft', titled('Serve black tea'));
    const rejected = publishedOf(await host.submit('review', reviewing(again, 'reject')));
    expect(host.recorded(rejected.path)).toMatchObject({ outcome: 'rejected' });
    expect(host.recorded(rejected.path)).not.toHaveProperty('acceptance');
  });

  test('what was drafted before the run had a directory of its own is not accepted, and is withheld when abandoned', async () => {
    const host = open();
    await host.start(inputs);
    const named = `It is in ${host.worktree}/README.md.`;
    const shown = await host.submit('draft', draft({ problem: named }));
    await host.next(...profiled);
    const refused = JSON.stringify(await host.submit('review', reviewing(shown, 'accept')));
    expect(refused).toContain('what the run would file cannot be kept: it names');
    const given = reviewing(shown, 'abandon', 'Too late.');
    const done = await host.submit('review', given);
    const { path } = publishedOf(done);
    expect(JSON.stringify(done.outputs)).not.toContain(host.worktree);
    expect(host.held(path)).toContain('## Problem\n\n- withheld\n');
    expect(host.held(path)).not.toContain(host.worktree);
  });

  test('a record already published is not published twice', async () => {
    const host = open();
    await host.start({ inspection: ungrouped });
    const shown = await host.submit('draft', draft());
    await host.submitAndDie('review', reviewing(shown, 'accept'));
    const tip = plain(host.remote, 'rev-parse', 'trunk');
    const { path } = publishedOf(await host.next());
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(tip);
    expect(host.recorded(path)).toMatchObject({ outcome: 'accepted', replaces: [] });
  });

  test('goes on from file, check and publish, where each was stopped', async () => {
    const host = open();
    await host.start({ ...inputs, set: JSON.stringify({ publish: { retries: 0 } }) });
    const gone = join(host.parent, 'gone.git');
    renameSync(host.remote, gone);
    expect(await accept(host)).toMatchObject({ status: 'failed', task: 'file' });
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

describe('intent, performed', () => {
  test('hands only the review out, and stamps who made each reply', async () => {
    const host = open({ draft: [draft({ requirements: [] }), draft()] });
    const shown = await host.start(inputs, ...profiled);
    expect(ticketOf(shown)).toMatchObject({ task: 'review', performer: 'person' });
    const done = await host.submit('review', reviewing(shown, 'accept'));
    const rounds = host.recorded(publishedOf(done).path)['rounds'] as Record<string, unknown>[];
    expect(host.seen.map(({ task, workspace }) => [task, workspace.directory])).toEqual([
      ['draft', host.worktree],
      ['draft', host.worktree],
    ]);
    expect(rounds).toMatchObject([
      {
        made: { kind: 'performed', tries: [{ model: 'm-ask' }] },
        refusals: [{ code: 'judge', judged: 'untraced-question' }],
      },
      { made: { kind: 'handedOut' } },
    ]);
  });

  test('needs nobody when a committed file waives acceptance, and says what nobody looked at', async () => {
    const host = open({ draft: [draft()] });
    const done = await host.start({ ...inputs, settings: unattended }, ...profiled);
    expect(host.recorded(publishedOf(done).path)).toMatchObject({
      outcome: 'accepted',
      reviews: [],
      acceptance: {
        kind: 'waived',
        settings: { path: unattended, commit: plain(host.state, 'rev-parse', 'HEAD') },
        irreversible: ['D1'],
      },
    });
  });
});

describe('context', () => {
  test('refuses what it cannot build on, by name, before any agent works', async () => {
    const host = open({ draft: [draft()] });
    const refuse = async (given: Record<string, string>, reason: string) => {
      const answered = await host.start(given, ...profiled);
      expect(answered).toMatchObject({ status: 'failed', task: 'context' });
      expect('reason' in answered ? answered.reason : '').toContain(reason);
      host.useState(`${String(Math.random())}.sqlite`);
    };
    await refuse({ inspection: planA }, `${planA} is a record of the kind plan, not inspection`);
    await refuse({ inspection: superseded }, `${superseded} is superseded`);
    await refuse({ inspection: undecided }, `${undecided} does not conclude by its evidence`);
    await refuse({ inspection: inspected }, 'the input group must name one of G1, G2');
    await refuse({ ...inputs, supersedes: planA }, `${planA}, which is no current intent`);
    const waiver = JSON.stringify({ acceptance: 'waived' });
    await refuse({ ...inputs, set: waiver }, 'cannot waive acceptance');
    const leaking = host.held(ungrouped).replace('"Serve green."', `"See ${host.state}."`);
    host.pushOther({ [ungrouped]: `${leaking}\n` });
    await refuse({ inspection: ungrouped }, 'the inputs cannot be kept');
    expect(host.seen).toEqual([]);
    expect(plain(host.records, 'worktree', 'list').split('\n')).toHaveLength(1);
  });
});

test('a second intent on a group is a conflict when it was started meanwhile, else refused unless it supersedes the first', async () => {
  const host = open();
  host.useState('meanwhile.sqlite');
  await host.start(inputs);
  host.useState('first.sqlite');
  await host.start(inputs);
  const { path } = publishedOf(await accept(host));
  const conflict = `${planA} is claimed by ${path}`;
  host.useState('meanwhile.sqlite');
  const done = await accept(host, titled('Serve black tea'));
  expect(done).toMatchObject({
    outputs: { published: { outcome: 'conflict', conflicts: [conflict], predecessors: [] } },
  });
  const held = host.recorded(publishedOf(done).path);
  expect(held).toMatchObject({ outcome: 'conflict', reason: conflict });
  expect(held).not.toHaveProperty('acceptance');

  host.useState('second.sqlite');
  const refused = await host.start(inputs);
  expect(refused).toMatchObject({ status: 'failed', task: 'context' });
  expect(JSON.stringify(refused)).toContain(conflict);
  host.useState('superseding.sqlite');
  await host.start({ ...inputs, supersedes: path });
  expect(await accept(host, titled('Serve white tea'))).toMatchObject({
    outputs: { published: { outcome: 'filed', predecessors: [path] } },
  });
  expect(host.held(path)).toContain('\nsuperseded-by: ');
});

test('a run resumed where another records repository is refuses a reply', async () => {
  const host = open();
  await host.start(inputs);
  plain(
    host.records,
    'remote',
    'set-url',
    'origin',
    plain(host.state, 'remote', 'get-url', 'origin'),
  );
  expect(JSON.stringify(await host.submit('draft', draft()))).toContain(
    'the destination of the system-records repository',
  );
});
