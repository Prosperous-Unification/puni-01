import { beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import {
  buildInspectTemplate,
  openInspect,
  plain,
  planA,
  planB,
  publishedOf,
  ticketOf,
} from './inspect.test-host';
import {
  answering,
  ask,
  assess,
  conclude,
  finishing,
  inputs,
  oneRound,
  question,
} from './inspect-replies.test-host';

const templates = removeScratchDirectoriesAfterAll();
const scratch = removeScratchDirectoriesAfterEach();
let template = '';

beforeAll(() => {
  template = buildInspectTemplate(templates);
});

const open = (answers = {}) => openInspect(scratch, template, answers);
const performed = {
  ask: [ask()],
  assess: [assess(1)],
  conclude: [conclude],
  reassess: [],
};
const profiled = ['--profile', 'asking'];

describe('inspect, performed', () => {
  test('hands only the interview out, and stamps who made each reply, in a worktree of its own', async () => {
    const host = open(performed);
    const shown = await host.start(inputs(), ...profiled);
    expect(ticketOf(shown)).toMatchObject({ task: 'interview', performer: 'person' });
    const done = await host.submit('interview', finishing(1));
    const filed = host.recorded(publishedOf(done).path);
    expect(filed['notices']).toEqual([]);
    expect(host.seen.map(({ task, workspace }) => [task, workspace.directory])).toEqual(
      ['ask', 'assess', 'conclude'].map((task) => [task, host.worktree]),
    );
    const made = (model: string) => ({
      kind: 'performed',
      tries: [
        {
          strategy: 'cli',
          agent: 'fake',
          model,
          tokens: { input: 'missing', output: 'missing' },
        },
      ],
    });
    expect((filed['stamps'] as Record<string, unknown>[]).map((stamp) => stamp['made'])).toEqual([
      made('m-ask'),
      made('m-score'),
      { kind: 'handedOut' },
      made('m-ask'),
    ]);
  });

  test('goes on in a worktree of its own when it is given a profile later', async () => {
    const host = open(performed);
    await host.start(inputs());
    expect(ticketOf(await host.next(...profiled))).toMatchObject({
      task: 'ask',
      workspace: host.worktree,
    });
    expect(ticketOf(await host.submit('ask', ask())).task).toBe('interview');
    const done = await host.submit('interview', finishing(1));
    expect(host.recorded(publishedOf(done).path)['notices']).toEqual([]);
    expect(host.seen[0]?.workspace.directory).toBe(host.worktree);
  });

  test('a fresh agent performs each round, and a refused one is asked again', async () => {
    const set = { ...oneRound, minRounds: 2 };
    const host = open({
      ...performed,
      ask: [ask({ facts: [] }), ask(), ask({ facts: [], questions: [question(2)] })],
      assess: [assess(1), assess(2)],
    });
    await host.start(inputs(set), ...profiled);
    const asked = host.seen.filter(({ task }) => task === 'ask');
    expect(asked.map(({ ask: how, conversation }) => [how.kind, conversation.kind])).toEqual([
      ['task', 'opening'],
      ['refusal', 'continuing'],
      ['task', 'opening'],
    ]);
  });

  test('needs nobody when a committed file waives acceptance and asks nobody', async () => {
    const settings = 'puni-planning/inspect/unattended.json';
    const host = open({ ...performed, ask: [{ ...ask(), questions: [question(1)] }] });
    const done = await host.start({ goal: 'Serve tea.', settings }, ...profiled);
    const filed = host.recorded(publishedOf(done).path);
    expect(filed).toMatchObject({ outcome: 'concluded', tickets: [], decision: { by: 'agent' } });
  });

  test('an agent that is stuck ends an unattended run inconclusive, with no conclusion', async () => {
    const stuck = ask({ facts: [], questions: [], stuck: 'There is no kettle.' });
    const host = open({ ...performed, ask: [stuck] });
    const settings = 'puni-planning/inspect/unattended.json';
    const done = await host.start({ goal: 'Serve tea.', settings }, ...profiled);
    expect(host.recorded(publishedOf(done).path)).toMatchObject({ outcome: 'inconclusive' });
    expect(host.seen.map(({ task }) => task)).toEqual(['ask']);
  });
});

describe('context', () => {
  const failure = async (host: ReturnType<typeof open>, given: Record<string, string>) => {
    const answered = await host.start(given, ...profiled);
    expect(answered).toMatchObject({ status: 'failed', task: 'context' });
    expect(host.seen).toEqual([]);
    return 'reason' in answered ? answered.reason : '';
  };

  test('refuses a pair that pins an epoch below 6, before any agent works', async () => {
    const early = openInspect(scratch, buildInspectTemplate(scratch, 5), performed);
    expect(await failure(early, inputs())).toBe(
      'puni.json pins rules epoch 5, and inspect files records of epoch 6; pin that epoch first',
    );
  });

  test.each([
    ['an unknown setting', inputs({ tea: 1 }), 'tea must be removed'],
    ['a waiver through set', inputs({ acceptance: 'waived' }), 'cannot waive acceptance'],
    ['a blank goal', { goal: '' }, 'it cannot be inspected'],
    ['a goal with an address', { goal: ['Ask 10', '1.2.3'].join('.') }, 'an IPv4 address'],
    ['an inspection there is none of', { ...inputs(), supersedes: planA }, 'no current inspection'],
    ['a path named twice', { ...inputs(), supersedes: 'a, a' }, 'repeats a path'],
  ])('refuses %s', async (_name, given, reason) => {
    expect(await failure(open(performed), given)).toContain(reason);
  });

  test('refuses a goal naming a path of this host', async () => {
    const host = open(performed);
    expect(await failure(host, { goal: `See ${host.records}.` })).toContain('on this host');
  });

  test('loads the current plans of the remote, not of a checkout that is behind', async () => {
    const host = open();
    const old = readFileSync(join(host.records, planB), 'utf8');
    const newer = 'nav/plans/2031-04-02-c.md';
    host.pushOther({
      [planB]: old.replace('\n---\n\n', `\nsuperseded-by: ${newer}\n---\n\n`),
      [newer]: old
        .replace('date: 2031-04-01', 'date: 2031-04-02')
        .replace('\n---\n\n', `\nsupersedes: ${planB}\n---\n\n`),
    });
    const { input } = ticketOf(await host.start(inputs({ ...oneRound, reconcile: true })));
    const plans = input['plans'] as { path: string; digest: string }[];
    expect(plans.map(({ path }) => path)).toEqual([planA, newer]);
    expect(plain(host.records, 'worktree', 'list').split('\n')).toHaveLength(1);
    const refused = await host.submit('ask', ask());
    expect(refused).toMatchObject({ refused: { task: 'ask' } });
    const apart = plans.map((ref, index) => ({ id: `G${String(index + 1)}`, sources: [ref] }));
    const together = [{ id: 'G1', sources: plans }];
    const grouping = question(1, {
      options: question(1).options.map((option, index) => ({
        ...option,
        groups: index === 0 ? apart : together,
      })),
    });
    expect(ticketOf(await host.submit('ask', ask({ questions: [grouping] }))).task).toBe('assess');
  });

  test('supersedes a filed inspection; one superseded meanwhile makes it a conflict', async () => {
    const host = open();
    const settled = async (run: typeof host, given: Record<string, string>) => {
      await run.start({ ...inputs(), ...given });
      await run.submit('ask', ask());
      await run.submit('assess', assess(1));
      await run.submit('interview', finishing(1));
    };
    await settled(host, {});
    const { path: supersedes } = publishedOf(await host.submit('conclude', conclude));
    const again = openInspect(scratch, host.parent);
    const rival = openInspect(scratch, host.parent);
    for (const run of [again, rival]) {
      plain(run.records, 'remote', 'set-url', 'origin', host.remote);
      run.useState('other.sqlite');
    }
    const finish = async (run: typeof again, title: string) => {
      await settled(run, { supersedes });
      return () => run.submit('conclude', { ...conclude, record: { ...conclude.record, title } });
    };
    const first = await finish(again, 'Which tea again');
    const second = await finish(rival, 'Which tea instead');
    expect(publishedOf(await first())).toMatchObject({
      outcome: 'filed',
      predecessors: [supersedes],
    });
    expect(publishedOf(await second())).toMatchObject({
      outcome: 'conflict',
      conflicts: [`${supersedes} is superseded`],
      predecessors: [],
    });
  });
});

describe('a run resumed elsewhere', () => {
  test('refuses another records repository or another state repository', async () => {
    const host = open();
    await host.start(inputs());
    const elsewhere = scratch.createDirectory('puni-elsewhere-');
    cpSync(host.parent, elsewhere, { recursive: true, verbatimSymlinks: true });
    const other = await host.submit('ask', ask(), join(elsewhere, 'demo'));
    expect(other).toMatchObject({ status: 'failed', task: 'ask' });
    expect(JSON.stringify(other)).toContain('the root of the system-state repository here is');
    expect(ticketOf(await host.next()).task).toBe('assess');
    const registry = readFileSync(join(host.state, 'puni.json'), 'utf8');
    const moved = registry.replace('acme/demo-records', 'other/demo-records');
    writeRepositoryFile(host.state, 'puni.json', moved);
    const renamed = await host.submit('assess', assess(1));
    expect(JSON.stringify(renamed)).toContain('the url of the system-records repository here is');
    writeRepositoryFile(host.state, 'puni.json', registry);
    expect(ticketOf(await host.next()).task).toBe('interview');
  });

  test('refuses a remote whose default branch is another by then', async () => {
    const host = open();
    await host.start(inputs());
    await host.submit('ask', ask());
    await host.submit('assess', assess(1));
    const state = join(host.parent, 'state.git');
    plain(state, 'branch', 'main', 'trunk');
    plain(state, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    const refused = await host.submit('interview', finishing(1, 'abandon'));
    expect(refused).toMatchObject({ status: 'failed', task: 'file' });
    expect(JSON.stringify(refused)).toContain('the branch of the system-state repository here');
  });
});

describe('the answers file', () => {
  test('is what the owner submits, and takes nothing a record may not hold', async () => {
    const host = open();
    await host.start(inputs());
    await host.submit('ask', ask());
    await host.submit('assess', assess(1));
    const answer = (...more: string[]) =>
      host.run([
        ...['navigator', 'inspection', 'answer', '--state', host.stateFile(), '--ticket', '1'],
        ...more,
      ]);
    const on = ['--question', 'Q1', '--version', '2'];
    const bad = await answer('--id', 'x', ...on, '--other', `See ${host.state}/README.md`);
    expect([bad.code, bad.stdout]).toEqual([2, '']);
    expect(bad.stderr).toContain('error: the answer is not kept: it names');
    await answer('--id', 'one', ...on, '--choice', 'Q1.a');
    const kept = await answer('--id', 'end', '--finish', 'proceed', '--reason', 'Enough.');
    const { reply } = JSON.parse(kept.stdout) as { reply: unknown };
    expect(reply).toEqual({
      ...answering(),
      finish: { ticket: 1, verdict: 'proceed', reason: 'Enough.' },
    });
    expect(ticketOf(await host.submit('interview', reply)).task).toBe('reassess');
  });
});
