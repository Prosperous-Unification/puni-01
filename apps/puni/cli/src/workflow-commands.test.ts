import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: InProcessPuni;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

describe('puni workflow in process, over the real composition', () => {
  test('lists the workflows this puni ships, and refuses one it does not', async () => {
    const cwd = scratchDirectories.createDirectory('puni-workflow-');

    const listed = await puni.run(['workflow', 'list', '--json'], cwd);
    const refused = await puni.run(['w', 'run', 'nope', '--state', 'run.json'], cwd);

    expect([listed.code, listed.stderr]).toEqual([0, '']);
    expect(Array.isArray(JSON.parse(listed.stdout))).toBe(true);
    expect(refused).toMatchObject({ code: 2, stdout: '' });
    expect(refused.stderr).toStartWith('error: there is no workflow nope; the workflows: ');
  });

  test('init-repo runs to done: the pair created, the skills installed, the check passing', async () => {
    const parent = scratchDirectories.createDirectory('puni-init-repo-');
    const state = join(parent, 'shop');
    mkdirSync(state);
    runGit(parent, ['init', '-q', '-b', 'main', state]);

    const run = await puni.run(
      [
        'workflow',
        'run',
        'init-repo',
        '--state',
        '../init.sqlite',
        '--input',
        'name=shop',
        '--input',
        'owner=acme',
      ],
      state,
    );

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(JSON.parse(run.stdout)).toEqual({
      runId: expect.any(String) as unknown,
      status: 'done',
      outputs: {
        repositories: {
          state: 'https://github.com/acme/shop',
          records: 'https://github.com/acme/shop-records',
        },
        installedSkills: ['.agents', '.claude'].flatMap((directory) =>
          ['puni-findings', 'puni-assessment', 'puni-init-repo', 'puni-plan', 'puni-workflow'].map(
            (skill) => `${directory}/skills/${skill}/SKILL.md`,
          ),
        ),
        checkSummary: expect.stringMatching(/^system-state, \d+ rules$/u) as unknown,
      },
    });
    expect(existsSync(join(parent, 'shop-records', 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(parent, 'init.sqlite'))).toBe(true);
    for (const directory of ['.agents', '.claude']) {
      expect(existsSync(join(state, directory, 'skills/puni-findings/SKILL.md'))).toBe(true);
    }
    expect(readFileSync(join(state, 'AGENTS.md'), 'utf8')).toContain('a skill in `.agents/skills`');
  });

  test('init-repo answers failed, naming the summary, when the check finds something', async () => {
    const parent = scratchDirectories.createDirectory('puni-init-repo-');
    const state = join(parent, 'shop');
    mkdirSync(state);

    const run = await puni.run(
      [
        'workflow',
        'run',
        'init-repo',
        '--state',
        '../init.sqlite',
        '--input',
        'name=shop',
        '--input',
        'owner=acme',
      ],
      state,
    );

    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ status: 'blocked', task: 'check', attempt: 1 });
    expect((JSON.parse(run.stdout) as { reason: string }).reason).toStartWith(
      'the check found findings: ',
    );
  });

  test('plan asks the owner, takes feedback, redrafts a plan it could not file, and files the accepted one', async () => {
    const parent = scratchDirectories.createDirectory('puni-plan-');
    const state = join(parent, 'shop');
    mkdirSync(state);
    runGit(parent, ['init', '-q', '-b', 'main', state]);
    const init = ['--state', '../init.sqlite', '--input', 'name=shop', '--input', 'owner=acme'];
    await puni.run(['workflow', 'run', 'init-repo', ...init], state);
    runGit(parent, ['init', '-q', '-b', 'main', join(parent, 'shop-records')]);
    for (const repository of [state, join(parent, 'shop-records')]) {
      runGit(repository, ['add', '-A']);
      runGit(repository, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'Start']);
    }
    const at = ['--state', '../plan.sqlite'];
    const answerOf = (run: { stdout: string }) =>
      JSON.parse(run.stdout) as {
        status: string;
        refused?: { reason: string };
        tasks?: { task: string; performer: string; input: object }[];
        outputs?: object;
      };
    const submit = async (task: string, reply: unknown) => {
      writeFileSync(join(parent, 'reply.json'), JSON.stringify(reply));
      const given = ['--task', task, '--result', '../reply.json'];
      return answerOf(await puni.run(['workflow', 'submit', ...at, ...given], state));
    };
    const draft = {
      title: 'Sell tea',
      topics: 'shop',
      summary: 'The shop sells tea.',
      body: '# Sell tea\n\n## Goal\n\nTea is sold.\n\n## Work\n\n- Sell it.\n',
    };

    const started = answerOf(
      await puni.run(['workflow', 'run', 'plan', ...at, '--input', 'goal=Sell tea'], state),
    );
    const neither = await submit('draft', {});
    const shapeless = await submit('draft', { draft: { ...draft, body: 'Tea.' } });
    const asked = await submit('draft', {
      questions: [{ question: 'Which tea?', recommendation: 'Green', alternative: 'Black' }],
    });
    const short = await submit('answer', { answers: [] });
    const answered = await submit('answer', { answers: ['Green'] });
    const drafted = await submit('draft', { draft: { ...draft, topics: 'a,b,c,d,e,f' } });
    const silent = await submit('accept', { accepted: false });
    const sentBack = await submit('accept', { accepted: false, feedback: 'Say why.' });
    await submit('draft', { draft: { ...draft, topics: 'a,b,c,d,e,f' } });
    const unfiled = await submit('accept', { accepted: true });
    await submit('draft', { draft });
    const done = await submit('accept', { accepted: true });
    const { path } = (done.outputs as { filed: { path: string } }).filed;

    expect(started.tasks).toMatchObject([{ task: 'draft', input: { goal: 'Sell tea' } }]);
    expect(neither.refused?.reason).toBe('the reply must hold either questions or a draft');
    expect(shapeless.refused?.reason).toBe('the body does not start with the line "# Sell tea"');
    expect(asked.tasks).toMatchObject([{ task: 'answer', performer: 'person' }]);
    expect(short.refused?.reason).toBe('there are 1 questions and 0 answers');
    expect(answered.tasks).toMatchObject([
      { task: 'draft', input: { answers: [{ question: 'Which tea?', answer: 'Green' }] } },
    ]);
    expect(drafted.tasks).toMatchObject([{ task: 'accept', performer: 'person' }]);
    expect(silent.refused?.reason).toBe('a draft sent back needs feedback');
    expect(sentBack.tasks).toMatchObject([{ task: 'draft', input: { feedback: 'Say why.' } }]);
    expect(unfiled.tasks).toMatchObject([
      {
        task: 'draft',
        input: { feedback: expect.stringContaining('could not be filed') as unknown },
      },
    ]);
    expect(done).toMatchObject({
      status: 'done',
      outputs: {
        filed: { path: expect.stringMatching(/^nav\/plans\/.*-sell-tea\.md$/u) as unknown },
        checkSummary: expect.stringMatching(/^system-records, /u) as unknown,
      },
    });
    expect(readFileSync(join(parent, 'shop-records', path), 'utf8')).toEndWith(draft.body);
  });

  test('plan-stress-test answers an agent report and files nothing', async () => {
    const root = makeStateRepository(scratchDirectories);
    const at = ['--state', '../stress.sqlite'];
    await puni.run(
      ['workflow', 'run', 'plan-stress-test', ...at, '--input', 'subject=Sell tea'],
      root,
    );
    writeFileSync(join(root, '../report.json'), JSON.stringify({ report: 'No tea is grown.' }));
    const given = ['--task', 'inspect', '--result', '../report.json'];

    const done = await puni.run(['workflow', 'submit', ...at, ...given], root);

    expect(JSON.parse(done.stdout)).toMatchObject({
      status: 'done',
      outputs: { report: 'No tea is grown.' },
    });
  });

  test('a repository declares its own workflows in puni-workflows, listed and run beside those puni ships', async () => {
    const root = makeStateRepository(scratchDirectories);
    writeRepositoryFile(
      root,
      'puni-workflows/hello.ts',
      [
        "import { Annotation, END, START, StateGraph, puniChannels, runTask } from '@puni-01/puni/workflow';",
        "const State = Annotation.Root({ ...puniChannels, greeting: Annotation<string>({ reducer: (_, next) => next, default: () => '' }) });",
        'export default {',
        "  name: 'hello',",
        "  description: 'Say hello.',",
        "  inputs: { who: { description: 'Whom.' } },",
        '  build: () =>',
        '    new StateGraph(State)',
        "      .addNode(...runTask('greet', { run: (state) => Promise.resolve({ greeting: `hello ${state.puniInputs.who}` }) }))",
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
    expect(listed.stdout).toContain('init-repo: ');
    expect([run.code, JSON.parse(run.stdout)]).toEqual([
      0,
      { runId: expect.any(String) as unknown, status: 'done', outputs: { greeting: 'hello Ada' } },
    ]);
    expect([status.code, JSON.parse(status.stdout)]).toMatchObject([
      0,
      {
        runId: (JSON.parse(run.stdout) as { runId: string }).runId,
        tasks: [{ task: 'greet', reading: 'done', attempts: [{ outcome: 'succeeded' }] }],
      },
    ]);
    expect([described.code, JSON.parse(described.stdout)]).toMatchObject([
      0,
      { name: 'hello', tasks: [{ id: 'greet', kind: 'run' }], steps: [] },
    ]);
  });

  test('a workflow file of the repository that is not a valid workflow is refused by name', async () => {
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

    expect(await puni.run(['workflow', 'list'], root)).toMatchObject({
      code: 2,
      stdout: '',
      stderr:
        'error: puni-workflows/raw.ts workflow raw: the node raw was not made by runTask, agentTask or subgraphTask\n',
    });
  });
});
