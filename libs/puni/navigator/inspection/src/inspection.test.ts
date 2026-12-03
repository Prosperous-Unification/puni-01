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

/** The mark of a run that shows its second ticket, as the first line of its file. */
const pinned = `${JSON.stringify({ kind: 'pinned', roots: [root], ticket: 2 })}\n`;

/** A run at its interview, over what `tree` holds. */
function open(tree: MemoryTree = { [root]: { directory: true } }, text = pinned) {
  return openTree({ [file]: text, ...tree });
}

function openTree(tree: MemoryTree) {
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
  const lines = () => host.services.fileSystem().readText(file).split('\n').length - 2;
  const runServices = container.resolve('navigatorInspectionRunServices');
  const env = testEnv(root);
  const state = 'run.json';
  const proceed = { ticket: 1, verdict: 'proceed', reason: 'Enough.' } as const;
  const nothing = { answers: [], defer: [] };
  const close = (over: object = {}, roots = [root], ticket = 1) => {
    const reply = { ...nothing, finish: { ...proceed, ticket }, ...over };
    const input = { state, roots, ticket, reply };
    return runServices['navigator inspection close'].run({ input, env });
  };
  const answers = (...roots: readonly string[]) =>
    runServices['navigator inspection answers'].run({ input: { state, roots }, env });
  const pin = (...roots: readonly string[]) =>
    runServices['navigator inspection pin'].run({ input: { state, roots }, env });
  const show = (ticket: number) =>
    runServices['navigator inspection pin'].run({ input: { state, roots: [root], ticket }, env });
  const exists = (path: string) => host.services.fileSystem().exists(path);
  return {
    ...{ services, answer, answers, finish, advance, lines, close, pin, show, proceed, exists },
    fileSystem: host.services.fileSystem(),
  };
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

  test('the same again changes nothing, even after a finish, and another under its id is refused', async () => {
    const { answer, finish, lines, close } = open();
    const first = await answer('one');
    await finish('done');
    await close();
    const again = await answer('one');
    expect(first.stdout).toContain('"added": true');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('"added": false');
    const other = await answer('one', { choice: 'Q1.b' });
    expect([other.code, other.stdout]).toEqual([2, '']);
    expect(other.stderr).toContain('the id one was used for something else');
    expect((await finish('one')).code).toBe(2);
    expect(lines()).toBe(3);
  });

  test('no entry closes the file: a finish is only what its sender says', async () => {
    const { answer, finish, lines } = open();
    await finish('next', { ticket: 2 });
    await finish('done');
    expect((await answer('late')).code).toBe(0);
    expect((await finish('twice', { finish: 'abandon' })).stdout).toContain('"abandon"');
    expect(lines()).toBe(4);
  });

  test('a finish the run took closes it, until a later ticket', async () => {
    const { close, answer, finish, lines } = open();
    await finish('done');
    await close();
    const refused = await answer('late');
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain('the interview was finished at ticket 1');
    expect((await finish('twice')).code).toBe(2);
    expect(lines()).toBe(2);
    const next = await answer('next', { ticket: 2 });
    expect(next.code).toBe(0);
    expect(next.stdout).not.toContain('"finish"');
    expect(lines()).toBe(3);
  });

  test('no id the owner gives can stand for the mark that closes it', async () => {
    const { answer, close, lines, proceed } = open();
    for (const id of ['taken-1', 'finish-1']) await answer(id);
    const { output } = await close();
    expect(output).toMatchObject({ finished: 1, finish: proceed });
    expect((await answer('late')).stderr).toContain('the interview was finished at ticket 1');
    expect((await close()).output).toEqual(output);
    expect(lines()).toBe(3);
  });

  test('the mark that closes it keeps the finish the file holds of that ticket', async () => {
    const { finish, close } = open();
    await finish('end', { finish: 'abandon' });
    expect((await close()).output.finish?.verdict).toBe('abandon');
  });

  const batch = {
    answers: [{ id: 'one', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.a' }],
    defer: [{ id: 'two', ticket: 1, question: 'Q2', version: 2 }],
    order: ['two', 'one'],
  };

  test('the mark that closes it keeps all of the reply the file does not hold, once', async () => {
    const { answer, answers, close, lines, proceed } = open();
    await answer('three', { question: 'Q3' });
    const three = { id: 'three', ticket: 1, question: 'Q3', version: 2, choice: 'Q1.a' };
    const { output } = await close({ ...batch, answers: [three, ...batch.answers] });
    const order = ['two', 'one', 'three'];
    const kept = { ...batch, answers: [...batch.answers, three], order };
    expect(output).toEqual({ reply: kept, finished: 1, finish: proceed });
    expect((await answers(root)).output).toEqual(output);
    expect((await close({ ...batch, answers: [three, ...batch.answers] })).output).toEqual(output);
    expect(lines()).toBe(2);
    expect((await answer('late', { ticket: 2 })).stdout).toContain('"two"');
  });

  test('what the mark holds and may no longer be is withheld, its finish too', async () => {
    const { answers, close } = open();
    const said = { ...batch.answers[0], choice: undefined, other: 'See /w/later/a.md.' };
    const finish = { ticket: 1, verdict: 'proceed', reason: 'As /w/later says.' };
    await close({ ...batch, answers: [JSON.parse(JSON.stringify(said))], finish });
    const gone = { line: 2, ticket: 1, code: 'host-path' };
    expect((await answers(root, '/w/later')).output).toEqual({
      reply: { answers: [], defer: batch.defer, withheld: [gone, gone] },
      finished: 1,
      finish: undefined,
    } as never);
    const { output } = await close({}, [root, '/w/later']);
    expect(output.finish?.reason).toBe('Enough.');
  });

  test('what comes with a finish once the file is closed is kept too', async () => {
    const { answers, close } = open();
    await close();
    await close(batch);
    expect((await answers(root)).output.reply).toEqual(batch);
  });

  test('keeps nothing of a ticket the run has not shown, until it shows it', async () => {
    const { answer, finish, show, lines } = open();
    for (const run of [await answer('x', { ticket: 3 }), await finish('y', { ticket: 3 })]) {
      expect([run.code, run.stdout]).toEqual([2, '']);
      expect(run.stderr).toContain('the run has not shown ticket 3, so nothing was kept');
    }
    expect((await show(2)).output).toEqual({ added: false });
    expect((await show(3)).output).toEqual({ added: true });
    expect((await answer('x', { ticket: 3 })).code).toBe(0);
    expect(lines()).toBe(2);
  });

  test('a file deleted while an answer waited for it is not made again', async () => {
    const { answer, fileSystem, exists } = open();
    const withLock = fileSystem.withLock.bind(fileSystem);
    fileSystem.withLock = (path, work) => {
      fileSystem.remove(file);
      return withLock(path, work);
    };
    const run = await answer('one');
    expect([run.code, run.stdout]).toEqual([2, '']);
    expect(run.stderr).toContain('run.json is no run');
    expect(exists(file)).toBe(false);
  });

  test('takes nothing that names a path the run pinned, from wherever it is said', async () => {
    const { answer, pin, lines } = open();
    expect((await pin('/w/pinned', root)).output).toEqual({ added: true });
    expect((await pin(root)).output).toEqual({ added: false });
    const run = await answer('x', { choice: undefined, other: 'See /w/pinned/a.md.' });
    expect([run.code, run.stderr.includes('it names /w/pinned')]).toEqual([2, true]);
    expect(lines()).toBe(1);
  });

  test('one that is there and may not be is withheld from the reply, with its line and not its words', async () => {
    const said = [
      ...[
        { id: 'a', ticket: 1, kind: 'answer', question: 'Q1', version: 2, choice: 'In /w/demo.' },
      ],
      ...[{ id: 'b', ticket: 1, kind: 'defer', question: '/w/demo', version: 2 }],
      ...[{ id: 'c', ticket: 1, kind: 'finish', verdict: 'reject', reason: 'As /w/demo says.' }],
    ];
    const text = said.map((entry) => `${JSON.stringify(entry)}\n`).join('');
    const { answer, close, proceed } = open({}, `${pinned}${text}`);
    const withheld = [2, 3, 4].map((line) => ({ line, ticket: 1, code: 'host-path' }));
    const run = await answer('a', { choice: 'In /w/demo.' });
    expect(JSON.parse(run.stdout)).toEqual({
      added: false,
      reply: { answers: [], defer: [], withheld },
    });
    const reply = { answers: [], defer: [], withheld };
    expect((await close()).output).toEqual({ reply, finished: 1, finish: proceed } as never);
  });

  test('the reply holds the last finish, and every deferral in its place among the answers', async () => {
    const { answer, finish } = open();
    const defer = { choice: undefined, defer: true };
    await answer('a', defer);
    await answer('b', { ...defer, question: 'Q2' });
    await answer('c', { choice: undefined, other: 'Mine.' });
    await finish('d');
    const last = await finish('e', { ticket: 2, finish: 'reject' });
    expect((JSON.parse(last.stdout) as { reply: unknown }).reply).toEqual({
      answers: [{ id: 'c', ticket: 1, question: 'Q1', version: 2, other: 'Mine.' }],
      defer: [
        { id: 'a', ticket: 1, question: 'Q1', version: 2 },
        { id: 'b', ticket: 1, question: 'Q2', version: 2 },
      ],
      order: ['a', 'b', 'c'],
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
    const { answer, lines } = open({}, `${pinned}${whole}\n{"id":"b"`);
    const run = await answer('b');
    expect(run.stdout).toContain('"added": true');
    expect(lines()).toBe(2);
    expect((await answer('b')).stdout).toContain('"added": false');
  });

  test.each([
    ['not JSON\n', 'line 1'],
    ['{"id":"a"}\n', 'line 1 is no entry'],
  ])('a file holding %j is a defect naming it and the line', async (text, reason) => {
    const run = await open({}, text).answer('one');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`the answers file ${file} cannot be used: ${reason}`);
  });

  test('a state file that names no run at its interview is refused, and nothing is made', async () => {
    const { answer, exists } = open();
    for (const state of ['other.json', 'nowhere/run.json']) {
      const run = await answer('one', { state });
      expect([run.code, run.stdout]).toEqual([2, '']);
      expect(run.stderr).toContain(`${state} is no run`);
      expect(exists(`${root}/${state}.answers.jsonl`)).toBe(false);
      expect(exists(`${root}/${state}.answers.jsonl.lock`)).toBe(false);
    }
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
