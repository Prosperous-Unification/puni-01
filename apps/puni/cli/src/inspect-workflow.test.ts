import { beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchDirectoriesAfterEach,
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

const open = () => openInspect(scratch, template);
const day = () => new Date().toISOString().slice(0, 10);

/** A run in `host` standing at its first ticket. */
async function interviewed(host = open()) {
  await host.start(inputs());
  await host.submit('ask', ask());
  ticketOf(await host.submit('assess', assess(1)));
  return host;
}

/** A run in `host` standing at `conclude`. */
async function concluding(host = open()) {
  await interviewed(host);
  ticketOf(await host.submit('interview', answering({ finish: finishing(1).finish })));
  expect(ticketOf(await host.submit('reassess', reassess('one'))).task).toBe('conclude');
  return host;
}

describe('inspect, handed out', () => {
  test('goes from a goal to a published record, resumed after every node', async () => {
    const host = openInspect(scratch, template, {}, { check: true });
    /** Submits `reply`, and answers the ticket the run stands at, as a new process finds it. */
    const reach = async (answered: ReturnType<typeof host.next>) => {
      const ticket = ticketOf(await answered);
      expect(ticketOf(await host.next())).toEqual(ticket);
      return ticket;
    };
    const asked = await reach(host.start(inputs()));
    expect(asked).toMatchObject({
      task: 'ask',
      performer: 'agent',
      input: { goal: 'Serve tea.', commit: plain(host.state, 'rev-parse', 'HEAD') },
    });
    expect(Object.keys(asked.input)).not.toContain('threshold');
    const scored = await reach(host.submit('ask', ask()));
    expect(scored).toMatchObject({ task: 'assess', input: { questions: [{ id: 'Q1' }] } });
    const shown = await reach(host.submit('assess', assess(1)));
    expect(shown).toMatchObject({
      task: 'interview',
      performer: 'person',
      input: { ticket: 1, questions: [{ id: 'Q1', version: 2, recommended: 'Q1.a' }] },
    });
    const given = answering({ finish: finishing(1).finish });
    expect((await reach(host.submit('interview', given))).task).toBe('reassess');
    expect((await reach(host.submit('reassess', reassess('one')))).task).toBe('conclude');
    const done = await host.submit('conclude', conclude);

    expect(done).toMatchObject({
      status: 'done',
      outputs: {
        published: {
          path: `nav/inspections/${day()}-which-tea.md`,
          outcome: 'filed',
          conflicts: [],
          branch: 'trunk',
          checkout: 'forwarded',
          notes: [],
        },
        alsoFound: [],
      },
    });
    expect((await host.next()).status).toBe('done');
    const published = publishedOf(done);
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(published.commit);
    const text = host.held(published.path);
    expect(text).toContain('# Which tea\n');
    expect(text).toContain('- Q1 (answered): Which tea, 1? answered: Q1.a, Serve a.');
    const held = host.recorded(published.path);
    expect(held).toMatchObject({ outcome: 'concluded', direction: 'Serve a.', revision: 3 });
    expect(held['answers']).toHaveLength(1);
    expect(held['notices']).toEqual([]);
    const stamps = held['stamps'] as Record<string, unknown>[];
    const head = plain(host.state, 'rev-parse', 'HEAD');
    for (const [index, stamp] of stamps.entries()) {
      expect(stamp).toMatchObject({ head, made: { kind: 'handedOut' }, host: 'local' });
      const before = stamps[index - 1]?.['endedAt'] ?? stamp['startedAt'];
      expect(stamp['startedAt']).toBe(before);
    }
  });

  test('answers what the real records check finds beside the record', async () => {
    const host = openInspect(scratch, template, {}, { check: true });
    host.pushOther({ 'stray.txt': 'x' });
    await interviewed(host);
    const done = await host.submit('interview', finishing(1, 'abandon'));
    expect(done).toMatchObject({ outputs: { alsoFound: [{ path: 'stray.txt' }] } });
  });

  test('a cited file must be in the commit inspected, not only in the working tree', async () => {
    const host = open();
    await host.start(inputs());
    const citing = (at: string) =>
      ask({ facts: [{ id: 'F1', statement: 'So.', sources: [{ kind: 'file', at }] }] });
    writeFileSync(join(host.state, 'new.ts'), 'x');
    plain(host.state, 'add', 'new.ts');
    plain(host.state, 'commit', '-qm', 'later');
    expect(JSON.stringify(await host.submit('ask', citing('new.ts')))).toContain('no such file');
    plain(host.state, 'rm', '-q', 'README.md');
    expect(ticketOf(await host.submit('ask', citing('README.md'))).task).toBe('assess');
  });

  test('refuses a reply with a code, which its stamp keeps', async () => {
    const host = open();
    await host.start({ ...inputs(), goal: `Serve tea, as ${planA} says.` });
    const refuse = async (reply: object, reason: string) => {
      const answered = await host.submit('ask', reply);
      expect(answered).toMatchObject({ refused: { task: 'ask' } });
      expect(JSON.stringify(answered)).toContain(reason);
      return answered;
    };
    const citing = (kind: 'file' | 'record', at: string) =>
      ask({ facts: [{ id: 'F1', statement: 'It is so.', sources: [{ kind, at }] }] });
    const said = (statement: string) =>
      ask({ facts: [{ id: 'F1', statement, sources: [{ kind: 'url', at: 'x' }] }] });
    const secret = ['ghp', '0'.repeat(36)].join('_');
    await refuse(citing('file', 'gone.ts'), 'there is no such file: gone.ts');
    await refuse(citing('file', 'apps'), 'there is no such file: apps');
    await refuse(citing('file', '../demo-records'), 'there is no such file');
    await refuse(citing('record', 'nav/plans/gone.md'), 'there is no such file');
    await refuse(citing('record', planB), `not for this inspection to cite: ${planB}`);
    await refuse(said(`see ${host.state}/README.md`), 'on this host');
    const refused = await refuse(said(`use ${secret}`), 'looks like a GitHub token');
    expect(JSON.stringify(refused)).not.toContain(secret);
    await refuse(said(['ask 10', '1.2.3'].join('.')), 'an IPv4 address');
    await refuse(ask({ questions: [] }), 'at least 1 questions');
    await refuse({ nothing: true }, 'does not meet its schema');
    const answered = await host.submit('ask', citing('record', planA));
    expect(ticketOf(answered).task).toBe('assess');

    await host.submit('assess', assess(1));
    const done = await host.submit('interview', finishing(1, 'abandon'));
    const published = publishedOf(done);
    const [stamp] = host.recorded(published.path)['stamps'] as { refusals: unknown[] }[];
    const made = { kind: 'handedOut' };
    const judged = (code: string) => ({ code: 'judge', judged: code, made });
    expect(stamp?.refusals).toEqual([
      ...['source', 'source', 'source', 'source', 'source', 'host-path'].map(judged),
      ...['credential', 'address', 'inspection'].map(judged),
      { code: 'schema', made },
    ]);
  });

  test('goes back to ask from a round, an answer and a reassessment', async () => {
    const host = open();
    const set = { ...oneRound, minRounds: 2, interview: { audit: 0, reopenAt: 0.1 } };
    await host.start(inputs(set));
    await host.submit('ask', ask());
    expect(ticketOf(await host.submit('assess', assess(1))).task).toBe('ask');
    const more = ask({ facts: [], questions: [question(2, { assumes: ['Q1.a'] })] });
    await host.submit('ask', more);
    expect(ticketOf(await host.submit('assess', assess(2))).task).toBe('interview');
    const against = { id: 'one', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.b' };
    await host.submit('interview', answering({ answers: [against] }));
    expect(ticketOf(await host.submit('reassess', reassess('one'))).task).toBe('assess');
    expect(ticketOf(await host.submit('assess', assess(2))).task).toBe('ask');
    expect(
      ticketOf(await host.submit('ask', ask({ facts: [], questions: [], saturated: true }))).task,
    ).toBe('interview');
    const deferred = answering({
      answers: [],
      defer: [{ id: 'd', ticket: 2, question: 'Q2', version: 4 }],
    });
    const again = ticketOf(await host.submit('interview', deferred));
    expect(again).toMatchObject({ task: 'interview', input: { ticket: 3 } });
  });

  test('a moved checkout is a notice of the record', async () => {
    const host = open();
    await host.start(inputs());
    writeFileSync(join(host.state, 'README.md'), 'Changed.\n');
    await host.submit('ask', ask());
    await host.submit('assess', assess(1));
    const done = await host.submit('interview', finishing(1, 'reject'));
    expect(ticketOf(done).task).toBe('conclude');
    const direction = 'Serve none.\n```\nThen wait.\n# Really';
    const filed = await host.submit('conclude', { ...conclude, direction });
    const published = publishedOf(filed);
    expect(host.recorded(published.path)).toMatchObject({
      outcome: 'rejected',
      notices: [{ kind: 'moved' }],
    });
    expect(host.held(published.path)).toContain('- moved: the checkout is at');
    expect(host.held(published.path)).toContain('- Serve none. ``` Then wait. # Really\n');
  });
});

describe('a submit killed after its checkpoint', () => {
  test('is not taken twice: the run stands at the next node', async () => {
    const host = open();
    await host.start(inputs());
    await host.submitAndDie('ask', ask());
    const again = await host.run([
      ...['workflow', 'submit', '--state', host.stateFile(), '--task', 'ask'],
      ...['--result', join(host.parent, 'reply.json')],
    ]);
    expect([again.code, again.stderr]).toEqual([
      2,
      'error: the task ask of this run is not waiting for a reply\n',
    ]);
    expect(ticketOf(await host.next()).task).toBe('assess');
  });

  test('an answer sent again, by itself or with another, is kept once', async () => {
    const host = await interviewed();
    const kept = { id: 'one', ticket: 1, question: 'Q1', version: 2, other: 'Serve c.' };
    const deferral = answering({
      answers: [],
      defer: [{ id: 'd', ticket: 1, question: 'Q1', version: 2 }],
    });
    await host.submitAndDie('interview', deferral);
    expect(ticketOf(await host.next())).toMatchObject({ task: 'interview', input: { ticket: 2 } });
    await host.submitAndDie('interview', answering({ answers: [kept] }));
    expect(ticketOf(await host.next()).task).toBe('reassess');
    expect(ticketOf(await host.submit('reassess', reassess('one'))).task).toBe('interview');
    const twice = await host.submit('interview', answering({ answers: [kept] }));
    expect(ticketOf(twice)).toMatchObject({ task: 'interview', input: { ticket: 4 } });
    await host.submit('interview', finishing(4));
    const done = await host.submit('conclude', conclude);
    const published = publishedOf(done);
    expect(host.recorded(published.path)['answers']).toHaveLength(1);
  });

  test('a record already published is not published twice', async () => {
    const host = await concluding();
    await host.submitAndDie('conclude', conclude);
    const tip = plain(host.remote, 'rev-parse', 'trunk');
    expect((await host.next()).status).toBe('done');
    expect(plain(host.remote, 'rev-parse', 'trunk')).toBe(tip);
    expect(plain(host.remote, 'ls-tree', '--name-only', 'trunk', 'nav/inspections/')).toBe(
      `nav/inspections/${day()}-which-tea.md`,
    );
  });
});

describe('closing', () => {
  test('is blocked by the check, and files again once that is mended on the remote', async () => {
    const host = await concluding();
    host.onCheck((root) => {
      const mended = existsSync(join(root, 'dash/mended.txt'));
      const wrong = { rule: 'records.layout', path: '.', message: 'is wrong', remedy: 'x' };
      host.findings.splice(0, 1, ...(mended ? [] : [wrong]));
    });
    const blocked = await host.submit('conclude', conclude);
    expect(blocked).toMatchObject({ status: 'blocked', task: 'check' });
    expect(JSON.stringify(blocked)).toContain('. is wrong');
    host.pushOther({ 'dash/mended.txt': 'mended' });
    expect(await host.next()).toMatchObject({ status: 'done', outputs: { alsoFound: [] } });
    expect(plain(host.remote, 'log', '--format=%s', '-2', 'trunk')).toContain('other');
  });

  test('files again when the remote moved, at most publish.retries times, then is blocked', async () => {
    const host = open();
    const set = { ...oneRound, publish: { retries: 1 } };
    await host.start(inputs(set));
    await host.submit('ask', ask());
    await host.submit('assess', assess(1));
    let checks = 0;
    const move = () => {
      checks += 1;
      host.pushOther({ [`dash/${String(checks)}.txt`]: 'x' });
    };
    host.onCheck(move);
    const blocked = await host.submit('interview', finishing(1, 'abandon'));
    expect(blocked).toMatchObject({ status: 'blocked', task: 'publish' });
    expect(JSON.stringify(blocked)).toContain('after 1 retries');
    expect(checks).toBe(2);
    host.onCheck(() => {
      if (checks < 3) move();
    });
    expect(await host.next()).toMatchObject({
      status: 'done',
      outputs: { published: { outcome: 'filed' } },
    });
    expect(checks).toBe(3);
  });

  test('a run whose remote failed goes on from where it stood', async () => {
    const host = await concluding();
    const gone = join(host.parent, 'gone.git');
    renameSync(host.remote, gone);
    expect(await host.submit('conclude', conclude)).toMatchObject({
      status: 'failed',
      task: 'file',
    });
    renameSync(gone, host.remote);
    host.onCheck(() => {
      throw new Error('the check broke');
    });
    expect(await host.next()).toMatchObject({ status: 'failed', task: 'check' });
    host.onCheck(() => {
      renameSync(host.remote, gone);
    });
    expect(await host.next()).toMatchObject({ status: 'failed', task: 'publish' });
    renameSync(gone, host.remote);
    expect(await host.next()).toMatchObject({ status: 'done' });
  });
});
