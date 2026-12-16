import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import * as builtins from '@puni-monorepo/workflow-builtins';
import { type PuniTestInProcessCli, openInProcessPuni } from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** The name of every workflow the builtins library exports. */
const shipped = Object.entries(builtins)
  .filter(([key]) => key.endsWith('Workflow'))
  .map(([, workflow]) => (workflow as { name: string }).name)
  .toSorted();

let puni: PuniTestInProcessCli;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

describe('[p10] puni workflow in process, over the real composition', () => {
  test('lists every workflow the builtins library exports, and refuses one it does not', async () => {
    const cwd = scratchDirectories.createDirectory('puni-workflow-');

    const listed = await puni.run(['workflow', 'list', '--json'], cwd);
    const refused = await puni.run(['w', 'run', 'nope', '--state', 'run.json'], cwd);

    expect([listed.code, listed.stderr]).toEqual([0, '']);
    const names = (JSON.parse(listed.stdout) as { name: string }[]).map(({ name }) => name);
    expect(shipped).toContain('plan');
    expect(names.toSorted()).toEqual(shipped);
    expect(refused).toMatchObject({ code: 2, stdout: '' });
    expect(refused.stderr).toStartWith('error: there is no workflow nope; the workflows: ');
  });

  test('a repository declares its own workflows in puni-workflows, listed and run beside those puni ships', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeRepositoryFile(
      root,
      'puni-workflows/hello.ts',
      [
        "import { Annotation, END, START, StateGraph, puniChannels, createTask } from '@puni-01/puni/workflow';",
        "const State = Annotation.Root({ ...puniChannels, greeting: Annotation<string>({ reducer: (_, next) => next, default: () => '' }) });",
        'export default {',
        "  name: 'hello',",
        "  description: 'Say hello.',",
        "  inputs: { who: { description: 'Whom.' } },",
        '  build: () =>',
        '    new StateGraph(State)',
        "      .addNode(...createTask('greet', { run: (state) => Promise.resolve({ greeting: `hello ${state.puniInputs.who}` }) }))",
        "      .addEdge(START, 'greet')",
        "      .addEdge('greet', END),",
        '};',
        '',
      ].join('\n'),
    );

    const checked = await puni.run(['burokrat', 'check'], root);
    const listed = await puni.run(['workflow', 'list'], root);
    const run = await puni.run(
      ['workflow', 'run', 'hello', '--state', '../hello.sqlite', '--input', 'who=Ada'],
      root,
    );

    const status = await puni.run(['workflow', 'status', '--state', '../hello.sqlite'], root);
    const described = await puni.run(['workflow', 'describe', 'hello'], root);

    expect(`${checked.stdout}${checked.stderr}`).not.toContain('workflows.valid');
    expect(listed.stdout).toContain('hello: Say hello.\n');
    expect(listed.stdout).toContain('review: ');
    expect([run.code, JSON.parse(run.stdout)]).toEqual([
      0,
      { runId: expect.any(String) as unknown, status: 'done', outputs: { greeting: 'hello Ada' } },
    ]);
    expect([status.code, JSON.parse(status.stdout)]).toMatchObject([
      0,
      {
        runId: (JSON.parse(run.stdout) as { runId: string }).runId,
        tasks: [{ task: 'greet', status: 'done', attempts: [{ outcome: 'succeeded' }] }],
      },
    ]);
    expect([described.code, JSON.parse(described.stdout)]).toMatchObject([
      0,
      { name: 'hello', tasks: [{ id: 'greet', kind: 'run' }], steps: [] },
    ]);
  });

  test('check and list read a repository workflow without running it; a run runs it', async () => {
    const root = makeStateRepository(scratchDirectories);
    const mark = join(root, '..', 'ran.txt');
    writeRepositoryFile(
      root,
      'puni-workflows/marks.ts',
      [
        "import { writeFileSync } from 'node:fs';",
        "import { Annotation, END, START, StateGraph, puniChannels, createTask } from '@puni-01/puni/workflow';",
        `writeFileSync(${JSON.stringify(mark)}, 'ran');`,
        'const State = Annotation.Root({ ...puniChannels });',
        'const workflow = {',
        "  name: 'marks',",
        "  description: 'Leave a mark.',",
        '  inputs: {},',
        '  build() {',
        "    return new StateGraph(State).addNode(...createTask('mark', { run: () => Promise.resolve({}) })).addEdge(START, 'mark').addEdge('mark', END);",
        '  },',
        '};',
        'export default workflow;',
        '',
      ].join('\n'),
    );

    const checked = await puni.run(['burokrat', 'check'], root);
    const listed = await puni.run(['workflow', 'list'], root);
    const markedBeforeRun = existsSync(mark);
    const run = await puni.run(['workflow', 'run', 'marks', '--state', '../marks.sqlite'], root);

    expect(`${checked.stdout}${checked.stderr}`).not.toContain('workflows.valid');
    expect(listed.stdout).toContain('marks: Leave a mark.\n');
    expect(markedBeforeRun).toBe(false);
    expect(run.code).toBe(0);
    expect(existsSync(mark)).toBe(true);
  });

  test('a repository workflow whose graph puni cannot read is listed, and refused by name when run', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeRepositoryFile(
      root,
      'puni-workflows/raw.ts',
      [
        "import { Annotation, START, StateGraph, puniChannels } from '@puni-01/puni/workflow';",
        'const State = Annotation.Root({ ...puniChannels });',
        "export default { name: 'raw', description: 'Raw.', inputs: {}, build: () => new StateGraph(State).addNode('raw', () => ({})).addEdge(START, 'raw') };",
        '',
      ].join('\n'),
    );

    expect((await puni.run(['workflow', 'list'], root)).stdout).toContain('raw: Raw.\n');
    expect(
      await puni.run(['workflow', 'run', 'raw', '--state', '../raw.sqlite'], root),
    ).toMatchObject({
      code: 2,
      stdout: '',
      stderr:
        'error: puni-workflows/raw.ts workflow raw: the node raw was not made by createTask, createAgentTask or createSubgraphTask\n',
    });
  });
});

test('[p20] public cancellation is durable while another holder owns execution', async () => {
  const root = makeStateRepository(scratchDirectories);
  const waiting = join(root, '..', 'waiting');
  const stopped = join(root, '..', 'stopped');
  const dispatched = join(root, '..', 'dispatched');
  writeRepositoryFile(
    root,
    'puni-workflows/queued.ts',
    [
      "import { writeFileSync } from 'node:fs';",
      "import { Annotation, END, START, StateGraph, puniChannels, createTask } from '@puni-01/puni/workflow';",
      'const State = Annotation.Root({ ...puniChannels });',
      "export default { name: 'queued', description: 'Wait for admission.', inputs: {}, build: () =>",
      "  new StateGraph(State).addNode(...createTask('wait', { run: async (_, env, signal) => {",
      `    writeFileSync(${JSON.stringify(waiting)}, 'waiting');`,
      '    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));',
      `    writeFileSync(${JSON.stringify(stopped)}, 'stopped');`,
      '    signal.throwIfAborted(); return {};',
      "  } })).addNode(...createTask('dispatch', { run: async () => {",
      `    writeFileSync(${JSON.stringify(dispatched)}, 'dispatched'); return {};`,
      "  } })).addEdge(START, 'wait').addEdge('wait', 'dispatch').addEdge('dispatch', END) };",
    ].join('\n'),
  );
  const state = ['--state', '../queued.sqlite'];
  const owner = process.env['PUNI_ACTOR'];
  const cancel = () => puni.run(['workflow', 'cancel', ...state, '--reason', 'stop waiting'], root);
  const run = puni.run(['workflow', 'run', 'queued', ...state], root);
  try {
    const deadline = Date.now() + 10000;
    while (!existsSync(waiting) && Date.now() < deadline) await Bun.sleep(10);
    expect(existsSync(waiting)).toBe(true);
    process.env['PUNI_ACTOR'] = 'other-caller';
    const refused = await cancel();
    expect(refused).toMatchObject({ code: 2 });
    expect(refused.stderr).toContain('who started');
  } finally {
    if (owner === undefined) delete process.env['PUNI_ACTOR'];
    else process.env['PUNI_ACTOR'] = owner;
  }
  const accepted = await cancel();
  expect([accepted.code, accepted.stderr]).toEqual([0, '']);
  const report = JSON.parse(accepted.stdout) as {
    stopRequested?: { reason: string };
    ended?: { reason: string };
  };
  expect(report.stopRequested ?? report.ended).toMatchObject({ reason: 'stop waiting' });
  expect((await run).stderr).toContain('stop waiting');
  expect(existsSync(stopped)).toBe(true);
  expect((await cancel()).code).toBe(0);
  const next = await puni.run(['workflow', 'next', ...state], root);
  expect(next.stderr).toContain('was cancelled');
  expect(existsSync(dispatched)).toBe(false);
}, 20000);
