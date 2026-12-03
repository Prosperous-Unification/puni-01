import { beforeAll, describe, expect, test } from 'bun:test';
import { appendFileSync, cpSync, mkdirSync, readFileSync, renameSync, rmdirSync } from 'node:fs';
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
  reassess,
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

  test('refuses a records remote that is pushed to another place than it is fetched from', async () => {
    const host = open(performed);
    const other = join(host.parent, 'state.git');
    plain(host.records, 'remote', 'set-url', '--push', 'origin', other);
    expect(await failure(host, inputs())).toContain('one and the same place');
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
      const from = `url.${run.remote}`;
      plain(run.records, 'config', '--rename-section', from, `url.${host.remote}`);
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
  test('refuses a remote that goes to another place', async () => {
    const host = open();
    await host.start(inputs());
    plain(host.records, 'remote', 'set-url', 'origin', join(host.parent, 'state.git'));
    const refused = await host.submit('ask', ask());
    expect(JSON.stringify(refused)).toContain('the destination of the system-records repository');
  });

  test('goes on in its first checkout, and is refused from one with other records', async () => {
    const host = openInspect(scratch, template, performed, { sandboxes: true });
    const before = process.env['PUNI_STATE_HOME'];
    process.env['PUNI_STATE_HOME'] = join(host.parent, 'state-home');
    try {
      const linked = join(host.parent, 'linked');
      const apart = join(host.parent, 'apart', 'demo');
      plain(host.state, 'worktree', 'add', '-q', '--detach', linked);
      plain(host.state, 'worktree', 'add', '-q', '--detach', apart);
      cpSync(host.records, join(host.parent, 'apart', 'demo-records'), { recursive: true });
      expect(ticketOf(await host.start(inputs(), ...profiled)).task).toBe('interview');
      const refused = await host.run(['workflow', 'next', '--state', host.stateFile()], apart);
      expect([refused.code, refused.stdout]).toEqual([2, '']);
      expect(refused.stderr).toContain('continue the run from');
      const done = await host.submit('interview', finishing(1), linked);
      expect(host.recorded(publishedOf(done).path)['notices']).toEqual([]);
      expect(new Set(host.seen.map(({ workspace }) => workspace.directory)).size).toBe(1);
    } finally {
      if (before === undefined) delete process.env['PUNI_STATE_HOME'];
      else process.env['PUNI_STATE_HOME'] = before;
    }
  });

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

  /** A run at its first ticket, and its owner's answers. */
  async function interviewed() {
    const host = open();
    await host.start(inputs());
    await host.submit('ask', ask());
    await host.submit('assess', assess(1));
    const said = (id: string, ...more: string[]) =>
      host.run([
        ...['navigator', 'inspection', 'answer', '--state', host.stateFile()],
        ...['--id', id, '--question', 'Q1', '--version', '2', ...more],
        ...(more.includes('--ticket') ? [] : ['--ticket', '1']),
      ]);
    const lines = () =>
      readFileSync(`${host.stateFile()}.answers.jsonl`, 'utf8').trim().split('\n');
    return { host, said, lines };
  }
  const closed = 'the interview was finished at ticket 1';

  test('an answer given after the reply was made, and before the file closed, is taken with it', async () => {
    const { host, said, lines } = await interviewed();
    await said('late', '--choice', 'Q1.b');
    expect(ticketOf(await host.submit('interview', finishing(1))).task).toBe('reassess');
    expect((await said('later', '--choice', 'Q1.a')).stderr).toContain(closed);
    await host.submit('reassess', reassess('late'));
    const filed = host.recorded(publishedOf(await host.submit('conclude', conclude)).path);
    expect(filed['answers']).toMatchObject([{ id: 'late', choice: 'Q1.b', applied: true }]);
    expect(lines()).toHaveLength(3);
  });

  test('a later answer or deferral of a question counts in place of the one in the reply', async () => {
    const { host, said } = await interviewed();
    const early = { id: 'one', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.a' };
    const defer = [{ id: 'd', ticket: 1, question: 'Q1', version: 2 }];
    await said('late', '--choice', 'Q1.b');
    const reply = { ...finishing(1), answers: [early], defer };
    expect(ticketOf(await host.submit('interview', reply))).toMatchObject({
      task: 'reassess',
      input: { answers: [{ id: 'one' }, { id: 'late' }], questions: [{ status: 'answered' }] },
    });
  });

  test('a later finish of the ticket counts in place of the one in the reply', async () => {
    const { host, lines } = await interviewed();
    await host.run([
      ...['navigator', 'inspection', 'answer', '--state', host.stateFile(), '--ticket', '1'],
      ...['--id', 'end', '--finish', 'abandon', '--reason', 'No.'],
    ]);
    const done = await host.submit('interview', finishing(1));
    const { path } = publishedOf(done);
    expect(host.recorded(path)).toMatchObject({ outcome: 'abandoned', reason: 'No.' });
    expect(lines()).toHaveLength(3);
  });

  test('a crash before the finish is kept leaves it to be taken; the file is then closed, once', async () => {
    const { host, said, lines } = await interviewed();
    const answers = `${host.stateFile()}.answers.jsonl`;
    renameSync(answers, `${answers}.away`);
    mkdirSync(answers);
    expect(await host.submit('interview', finishing(1))).toMatchObject({
      status: 'failed',
      task: 'interview',
    });
    rmdirSync(answers);
    renameSync(`${answers}.away`, answers);
    expect((await said('late', '--choice', 'Q1.a')).code).toBe(0);
    expect(ticketOf(await host.next()).task).toBe('reassess');
    expect((await said('later', '--choice', 'Q1.a')).stderr).toContain(closed);
    expect(lines()).toHaveLength(3);
  });

  test('a crash once the finish is kept finds the file closed', async () => {
    const { host, said, lines } = await interviewed();
    await host.submitAndDie('interview', finishing(1));
    expect((await said('late', '--choice', 'Q1.a')).stderr).toContain(closed);
    expect(ticketOf(await host.next()).task).toBe('conclude');
    expect(lines()).toHaveLength(2);
  });

  test('a crash between the closing and the finish being kept closes it once, and loses nothing', async () => {
    const { host, said, lines } = await interviewed();
    await said('one', '--choice', 'Q1.a');
    await host.submitAndDie('interview', finishing(1), 'checkpoint');
    expect((await said('late', '--choice', 'Q1.b')).stderr).toContain(closed);
    expect(ticketOf(await host.next()).task).toBe('interview');
    const nothing = { answers: [], defer: [] };
    expect(ticketOf(await host.submit('interview', nothing)).task).toBe('reassess');
    expect(ticketOf(await host.submit('reassess', reassess('one'))).task).toBe('conclude');
    expect(lines()).toHaveLength(3);
  });

  test('a crash then loses nothing of a reply that was made without the file', async () => {
    const { host } = await interviewed();
    const given = { ...answering(), finish: finishing(1).finish };
    await host.submitAndDie('interview', given, 'checkpoint');
    const nothing = { answers: [], defer: [] };
    expect(ticketOf(await host.submit('interview', nothing)).task).toBe('reassess');
    expect(ticketOf(await host.submit('reassess', reassess('one'))).task).toBe('conclude');
  });

  test('a finish that was taken is not sent again with what is said of a later ticket', async () => {
    const { host, said } = await interviewed();
    await said('one', '--choice', 'Q1.a');
    await host.run([
      ...['navigator', 'inspection', 'answer', '--state', host.stateFile(), '--ticket', '1'],
      ...['--id', 'end', '--finish', 'proceed', '--reason', 'Enough.'],
    ]);
    expect(ticketOf(await host.submit('interview', finishing(1))).task).toBe('reassess');
    const changes = { changes: [{ answer: 'one', changesPlan: true, why: 'So.' }] };
    const again = ticketOf(await host.submit('reassess', { ...reassess('one'), ...changes }));
    expect(again).toMatchObject({ task: 'interview', input: { ticket: 2 } });
    const kept = await said('two', '--ticket', '2', '--choice', 'Q1.b');
    const { reply } = JSON.parse(kept.stdout) as { reply: object };
    expect(reply).not.toHaveProperty('finish');
    expect(ticketOf(await host.submit('interview', reply)).task).toBe('reassess');
  });

  test('a profile added while the owner is asked keeps none of their replies out', async () => {
    const { host, said } = await interviewed();
    const other = `See ${host.worktree}/README.md.`;
    const { stdout } = await said('one', '--other', other);
    const { reply } = JSON.parse(stdout) as { reply: unknown };
    await host.next(...profiled);
    const refused = JSON.stringify(await host.submit('interview', reply));
    expect(refused).toContain('submit the reply that prints');
    const again = await said('one', '--other', other);
    expect(again.stdout).not.toContain(host.worktree);
    const printed = JSON.parse(again.stdout) as { added: boolean; reply: unknown };
    expect(printed.added).toBe(false);
    const next = ticketOf(await host.submit('interview', printed.reply));
    expect(next).toMatchObject({ task: 'interview', input: { ticket: 2 } });
    const done = await host.submit('interview', finishing(2, 'abandon'));
    expect(JSON.stringify(done)).not.toContain(host.worktree);
  });

  test('what was kept before the run had a directory of its own never keeps it from ending', async () => {
    const host = open(performed);
    await host.start(inputs());
    const [source] = ask().facts[0]?.sources ?? [];
    const statement = `It is in ${host.worktree}/README.md.`;
    const facts = [{ id: 'F1', statement, sources: source === undefined ? [] : [source] }];
    await host.submit('ask', ask({ facts }));
    await host.next(...profiled);
    await host.submit('assess', assess(1));
    const done = await host.submit('interview', finishing(1, 'abandon'));
    const text = host.held(publishedOf(done).path);
    expect(text).toContain('- F1: withheld (file README.md)');
    expect(text).not.toContain(host.worktree);
    expect('outputs' in done && JSON.stringify(done.outputs)).not.toContain(host.worktree);
  });

  test('an answer under any id, as one the run could have used, leaves the file to be closed', async () => {
    const { host, said } = await interviewed();
    await said('taken-1', '--choice', 'Q1.a');
    expect(ticketOf(await host.submit('interview', finishing(1))).task).toBe('reassess');
    expect((await said('late', '--choice', 'Q1.b')).stderr).toContain(closed);
  });

  test('none from another checkout names the pair; one there all the same is told of, and the run ends', async () => {
    const { host, said } = await interviewed();
    const elsewhere = scratch.createDirectory('puni-elsewhere-');
    const refused = await host.run(
      [
        ...['navigator', 'inspection', 'answer', '--state', host.stateFile(), '--id', 'away'],
        ...['--ticket', '1', '--question', 'Q1', '--version', '2'],
        ...['--other', `See ${host.records}/nav.`],
      ],
      elsewhere,
    );
    expect(refused.stderr).toContain(`it names ${host.records}`);
    const entry = { id: 'x', ticket: 1, kind: 'answer', question: 'Q1', version: 2 };
    const leaking = { ...entry, other: `See ${host.records}/nav.` };
    appendFileSync(`${host.stateFile()}.answers.jsonl`, `${JSON.stringify(leaking)}\n`);
    const again = ticketOf(await host.submit('interview', finishing(1)));
    expect(again).toMatchObject({ task: 'interview', input: { ticket: 2 } });
    const [notice] = again.input['notices'] as { text: string }[];
    expect(notice?.text).toContain('line 2 of the answers file was not applied');
    const { stdout } = await said('y', '--ticket', '2', '--defer');
    expect(stdout + JSON.stringify(again)).not.toContain(host.records);
    const done = await host.submit('interview', finishing(2, 'abandon'));
    expect(host.held(publishedOf(done).path)).not.toContain(host.records);
  });

  test('is not closed by a finish that does not count', async () => {
    const { host, said } = await interviewed();
    const ahead = { ...finishing(2) };
    expect(ticketOf(await host.submit('interview', ahead)).task).toBe('interview');
    expect((await said('late', '--choice', 'Q1.a')).code).toBe(0);
  });
});
