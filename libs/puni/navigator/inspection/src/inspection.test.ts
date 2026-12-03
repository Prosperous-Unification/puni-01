import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { CallRefused } from '@puni-monorepo/shared-service';
import {
  fixtureRemotes,
  closeAfterEach,
  memoryHost,
  type MemoryTree,
  runTestLeaf,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { AnswerRequest } from './contract';
import { inspectionCommands } from './group';
import { askFirst, at, question, Run, stampOf } from './inspection.test-host';
import { navigatorInspectionModule } from './module';

const track = closeAfterEach();
const root = '/w/demo';
const file = `${root}/run.json.answers.jsonl`;

function open(tree: MemoryTree = { [root]: { directory: true } }) {
  const host = memoryHost(tree);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, navigatorInspectionModule])
      .withServices(host.services)
      .buildContainer(),
  );
  const services = container.resolve('navigatorInspectionServices');
  const tables = { commands: inspectionCommands, services };
  const answer = (id: string, over: Partial<AnswerRequest> = {}) => {
    const kind = 'navigator inspection answer';
    const request: AnswerRequest = {
      kind,
      state: 'run.json',
      id,
      ticket: 1,
      question: 'Q1',
      version: 2,
      choice: 'Q1.a',
      defer: false,
      ...over,
    };
    return runTestLeaf(tables, kind, request, root);
  };
  const finish = (id: string, over: Partial<AnswerRequest> = {}) =>
    answer(id, {
      question: undefined,
      version: undefined,
      choice: undefined,
      finish: 'proceed',
      reason: 'Enough.',
      ...over,
    });
  const advance = (input: string) => {
    const kind = 'navigator inspection advance';
    return runTestLeaf(tables, kind, { kind, input }, root);
  };
  const lines = () => host.services.fileSystem().readText(file).split('\n').length - 1;
  return { services, answer, finish, advance, lines };
}

describe('navigator inspection answer', () => {
  test('keeps an answer beside the state file and prints the reply to submit', async () => {
    const { answer, lines } = open();
    const run = await answer('one', { note: 'Now.' });
    const kept = { id: 'one', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.a', note: 'Now.' };
    expect({ ...run, stdout: JSON.parse(run.stdout) as unknown }).toEqual({
      code: 0,
      stdout: { added: true, reply: { answers: [kept], defer: [] } },
      stderr: '',
    });
    expect(lines()).toBe(1);
  });

  test('the same id again changes nothing, whatever it says, even after a finish', async () => {
    const { answer, finish, lines } = open();
    const first = await answer('one');
    await finish('done');
    const again = await answer('one', { choice: 'Q1.b' });
    expect(first.stdout).toContain('"added": true');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('"added": false');
    expect(again.stdout).not.toContain('Q1.b');
    expect(lines()).toBe(2);
  });

  test('no entry closes the file: a finish is only what its sender says', async () => {
    const { answer, finish, lines } = open();
    await finish('far', { ticket: 99 });
    await finish('done');
    expect((await answer('late')).code).toBe(0);
    expect((await finish('twice', { finish: 'abandon' })).stdout).toContain('"abandon"');
    expect(lines()).toBe(4);
  });

  test('a finish the run took closes it, until a later ticket', async () => {
    const { services, answer, finish, lines } = open();
    await finish('done');
    const entry = { id: 'taken-1', ticket: 1, kind: 'taken' } as const;
    await services['navigator inspection answer'].run({
      input: { state: 'run.json', entry },
      env: testEnv(root),
    });
    const refused = await answer('late');
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('the interview was finished at ticket 1');
    expect((await finish('twice')).code).toBe(2);
    expect(lines()).toBe(2);
    const next = await answer('next', { ticket: 2 });
    expect(next.code).toBe(0);
    expect(next.stdout).toContain('"finish"');
    expect(lines()).toBe(3);
  });

  test('the reply holds the last finish, and only deferrals not answered since', async () => {
    const { answer, finish } = open();
    const defer = { choice: undefined, defer: true };
    await answer('a', defer);
    await answer('b', { ...defer, question: 'Q2' });
    await answer('c', { choice: undefined, other: 'Mine.' });
    await finish('d');
    const last = await finish('e', { ticket: 2, finish: 'reject' });
    expect((JSON.parse(last.stdout) as { reply: unknown }).reply).toEqual({
      answers: [{ id: 'c', ticket: 1, question: 'Q1', version: 2, other: 'Mine.' }],
      defer: [{ ticket: 1, question: 'Q2', version: 2 }],
      finish: { ticket: 2, verdict: 'reject', reason: 'Enough.' },
    });
  });

  test('in a governed pair, none is kept that names either repository', async () => {
    const registry = formatRegistry('system-state', fixtureRemotes, 6);
    const { answer } = open({
      [`${root}/puni.json`]: registry,
      [`${root}/sub`]: { directory: true },
      '/w/demo-records': { directory: true },
    });
    for (const path of [root, '/w/demo-records']) {
      const run = await answer('x', { choice: undefined, other: `See ${path}/a.md.` });
      expect([run.code, run.stderr.includes(`it names ${path}`)]).toEqual([2, true]);
    }
    expect((await answer('x')).stdout).toContain('"added": true');
  });

  test('a last line cut short was never taken: it is dropped', async () => {
    const whole = JSON.stringify({ id: 'a', ticket: 1, kind: 'defer', question: 'Q1', version: 2 });
    const { answer, lines } = open({ [file]: `${whole}\n{"id":"b"` });
    const run = await answer('b');
    expect(run.stdout).toContain('"added": true');
    expect(lines()).toBe(2);
    expect((await answer('b')).stdout).toContain('"added": false');
  });

  test.each([
    ['not JSON\n', 'line 1'],
    ['{"id":"a"}\n', 'line 1 is no entry'],
  ])('a file holding %j is a defect naming it and the line', async (text, reason) => {
    const run = await open({ [file]: text }).answer('one');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`the answers file ${file} cannot be used: ${reason}`);
  });

  test('a directory that is not there is a defect', async () => {
    const run = await open().answer('one', { state: 'nowhere/run.json' });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('cannot be used');
  });

  test.each<[string, Partial<AnswerRequest>, string]>([
    ['no question', { question: undefined }, 'give --question and --version, or --finish'],
    ['no answer', { choice: undefined }, 'exactly one of --choice, --other and --defer'],
    ['two answers', { other: 'Mine.' }, 'exactly one of --choice, --other and --defer'],
    ['a reason alone', { reason: 'So.' }, '--reason is given with --finish'],
    ['a note on a deferral', { choice: undefined, defer: true, note: 'x' }, '--note'],
    ['a finish with an answer', { finish: 'reject', reason: 'So.' }, 'without an answer'],
    ['an empty id', { id: '' }, 'the answer is invalid'],
  ])('%s is refused', async (_, over, reason) => {
    const run = await open().answer('one', over);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(reason);
  });

  test('a finish without a reason is refused', async () => {
    const run = await open().finish('done', { reason: undefined });
    expect(run.stderr).toContain('--finish needs --reason');
  });

  test('the service refuses an answer of two kinds', async () => {
    const entry = { id: 'a', ticket: 1, kind: 'answer', question: 'Q1', version: 2 } as const;
    await rejects(
      open().services['navigator inspection answer'].run({
        input: { state: 'run.json', entry },
        env: testEnv(root),
      }),
      CallRefused,
    );
  });
});

describe('navigator inspection advance', () => {
  const { inspection } = new Run();
  const given = { inspection, reply: askFirst([question(1)]), stamp: stampOf('ask'), at };

  test('prints the next inspection and where it leads', async () => {
    const run = await open().advance(JSON.stringify(given));
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      kind: 'advanced',
      inspection: { work: { next: 'assess' } },
      next: { node: 'assess' },
    });
  });

  test('prints the problems of a reply and exits 1', async () => {
    const run = await open().advance(JSON.stringify({ ...given, reply: askFirst([]) }));
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toEqual({
      kind: 'refused',
      problems: ['a round that is not saturated asks at least 1 questions'],
    });
  });

  test.each([
    ['{', '--input'],
    ['1', '--input is not a JSON object'],
    [JSON.stringify({ ...given, stamp: {} }), 'the stamp cannot be used'],
    [JSON.stringify({}), 'the inspection cannot be read'],
  ])('refuses what no reply can mend, as %j', async (input, reason) => {
    const run = await open().advance(input);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(reason);
  });
});
