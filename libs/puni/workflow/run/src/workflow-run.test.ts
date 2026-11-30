import { describe, expect, test } from 'bun:test';
import { parse } from '@optique/core';
import { closeAfterEach, memoryHost, runTestLeaf } from '@puni-monorepo/shared-testing';
import { SecretNotDeclared } from '@puni-monorepo/shared-service';
import {
  catalogWorkflow,
  type WbsCommand,
  type WbsServer,
  type WbsStep,
  type WorkflowDefinition,
  type WorkflowEngine,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import type {
  DescribeRequest,
  ListRequest,
  MatchRequest,
  NextRequest,
  RunRequest,
  StatusRequest,
  SubmitRequest,
  SyncRequest,
} from './contract';
import { workflowParser, workflowRunCommands } from './group';
import { workflowRunModule } from './module';

const track = closeAfterEach();

/** A greeting, then an agent's review of it. */
const greet: WorkflowDefinition<{ readonly greet: (name: string) => Promise<string> }> = {
  name: 'greet',
  description: 'Greet someone, then have an agent review the greeting.',
  inputs: { name: { description: 'Whom to greet.' } },
  tasks: {
    hello: { run: ({ puni, inputs }) => puni.greet(inputs['name'] ?? '') },
    review: {
      needs: ['hello'],
      step: { code: 'review', title: 'Review the greeting' },
      agent: {
        instructions: 'Say whether the greeting is kind.',
        input: ({ outputs }) => ({ greeting: outputs['hello'] }),
        reply: {
          schema: {
            type: 'object',
            properties: { kind: { type: 'boolean' } },
            required: ['kind'],
          },
        },
      },
    },
  },
};

/** A stand-in WBS: the steps it lists, every batch it was sent, and a refusal to answer with. */
function fakeWbs(steps: readonly WbsStep[] = [{ id: 'step-7', code: 'review' }]) {
  const batches: { server: WbsServer; workPackageId: string; commands: readonly WbsCommand[] }[] =
    [];
  let refusal: string | undefined;
  return {
    batches,
    refuse: (reason: string) => {
      refusal = reason;
    },
    plans: {
      readSteps: () => Promise.resolve(steps),
      applyCommands: (
        server: WbsServer,
        workPackageId: string,
        commands: readonly WbsCommand[],
      ) => {
        if (refusal !== undefined) return Promise.reject(new Error(refusal));
        batches.push({ server, workPackageId, commands });
        return Promise.resolve();
      },
    },
  };
}

function open(
  files: Record<string, string> = {},
  greeter = (name: string) => Promise.resolve(`hello ${name}`),
  copies = 1,
  wbs = fakeWbs(),
  token: string | null = 'secret-token',
) {
  const host = memoryHost({ '/work': { directory: true }, ...files });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule, workflowRunModule])
      .withInstalledModules([checkoutModule])
      .withServices(host.services)
      .withServices({
        workflowModules: () => ({ load: () => undefined }),
        runStores: () => ({ open: () => Promise.reject(new Error('no run stores in this test')) }),
        wbsPlans: () => wbs.plans,
        serviceSecrets: () => ({
          get: (name: string) =>
            token === null
              ? Promise.reject(new SecretNotDeclared({ details: { name } }))
              : Promise.resolve(token),
          release: () => Promise.resolve(),
        }),
      })
      .withServices({
        workflowRunLocator: ({ workflowEngine }: { workflowEngine: WorkflowEngine }) =>
          workflowEngine,
        workflowCatalog: ({ workflowEngine }: { workflowEngine: WorkflowEngine }) => ({
          list: () =>
            Promise.resolve(
              Array.from({ length: copies }, () =>
                catalogWorkflow(workflowEngine, greet, { greet: greeter }),
              ),
            ),
        }),
      })
      .buildContainer(),
  );
  const tables = () => ({
    commands: workflowRunCommands,
    services: container.resolve('workflowRunServices'),
  });
  const run = {
    list: (request: ListRequest) => runTestLeaf(tables(), 'workflow list', request, '/work'),
    run: (request: RunRequest) => runTestLeaf(tables(), 'workflow run', request, '/work'),
    next: (request: NextRequest) => runTestLeaf(tables(), 'workflow next', request, '/work'),
    submit: (request: SubmitRequest) => runTestLeaf(tables(), 'workflow submit', request, '/work'),
    status: (request: StatusRequest) => runTestLeaf(tables(), 'workflow status', request, '/work'),
    describe: (request: DescribeRequest) =>
      runTestLeaf(tables(), 'workflow describe', request, '/work'),
    sync: (request: SyncRequest) => runTestLeaf(tables(), 'workflow sync', request, '/work'),
    match: (request: MatchRequest) => runTestLeaf(tables(), 'workflow match', request, '/work'),
  };
  return { run, host };
}

describe('workflowParser', () => {
  test.each([
    ['', { kind: 'help', path: [] }],
    ['list', { kind: 'workflow list', json: false }],
    ['list --json', { kind: 'workflow list', json: true }],
    [
      'run greet --state run.json --input name=Ada --input note=x=y',
      {
        kind: 'workflow run',
        name: 'greet',
        state: 'run.json',
        inputs: ['name=Ada', 'note=x=y'],
        project: undefined,
        projectRevision: undefined,
        workPackage: undefined,
        workItem: undefined,
      },
    ],
    [
      'run greet --state run.json --project shop --project-revision 4 --work-package wp-1 --work-item wi-7',
      {
        kind: 'workflow run',
        name: 'greet',
        state: 'run.json',
        inputs: [],
        project: 'shop',
        projectRevision: 4,
        workPackage: 'wp-1',
        workItem: 'wi-7',
      },
    ],
    ['next --state run.json', { kind: 'workflow next', state: 'run.json' }],
    [
      'submit --state run.json --task review --result reply.json',
      {
        kind: 'workflow submit',
        state: 'run.json',
        task: 'review',
        attempt: undefined,
        replyFile: 'reply.json',
      },
    ],
    [
      'submit --state run.json --task review --attempt 2 --result reply.json',
      {
        kind: 'workflow submit',
        state: 'run.json',
        task: 'review',
        attempt: 2,
        replyFile: 'reply.json',
      },
    ],
    ['status --state run.json', { kind: 'workflow status', state: 'run.json' }],
    ['describe greet', { kind: 'workflow describe', name: 'greet' }],
    [
      'sync --state run.json --wbs-mcp-url https://wbs.example/mcp',
      { kind: 'workflow sync', state: 'run.json', mcpUrl: 'https://wbs.example/mcp' },
    ],
    [
      'match greet --step-manifest steps.json --work-item-type feature',
      {
        kind: 'workflow match',
        name: 'greet',
        stepManifest: 'steps.json',
        workItemType: 'feature',
      },
    ],
  ] as const)('%j parses', (line, value) => {
    expect(parse(workflowParser, line === '' ? [] : line.split(' '))).toEqual({
      success: true,
      value,
    });
  });

  test.each([
    'run',
    'run greet',
    'run greet --state s --project-revision -1',
    'next',
    'submit --state s --task t',
    'submit --state s --task t --attempt 0 --result r',
    'status',
    'describe',
    'match greet',
    'sync --state run.json',
    'stray',
  ])('%s is refused', (line) => {
    expect(parse(workflowParser, line.split(' ')).success).toBe(false);
  });
});

describe('puni workflow', () => {
  test('list names each workflow with its description, or as JSON with its inputs', async () => {
    const { run } = open();

    expect(await run.list({ kind: 'workflow list', json: false })).toEqual({
      code: 0,
      stdout: 'greet: Greet someone, then have an agent review the greeting.\n',
      stderr: '',
    });
    const listed = await run.list({ kind: 'workflow list', json: true });
    expect(JSON.parse(listed.stdout)).toEqual([
      {
        name: 'greet',
        description: 'Greet someone, then have an agent review the greeting.',
        inputs: { name: { description: 'Whom to greet.' } },
      },
    ]);
  });

  test('run, next and submit carry a run from start to done, printing each answer as JSON', async () => {
    const { run } = open({
      '/work/wrong.json': '{"nice": true}\n',
      '/work/reply.json': '{"kind": true}\n',
    });

    const started = await run.run({
      kind: 'workflow run',
      name: 'greet',
      state: 'run.json',
      inputs: ['name=Ada'],
    });
    expect([started.code, started.stderr]).toEqual([0, '']);
    expect(JSON.parse(started.stdout)).toMatchObject({
      status: 'needs_agent',
      tasks: [{ task: 'review', input: { greeting: 'hello Ada' } }],
    });
    const again = await run.next({ kind: 'workflow next', state: 'run.json' });
    expect(JSON.parse(again.stdout)).toEqual(JSON.parse(started.stdout));
    const refused = await run.submit({
      kind: 'workflow submit',
      state: 'run.json',
      task: 'review',
      replyFile: 'wrong.json',
    });
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      status: 'needs_agent',
      refused: {
        task: 'review',
        reason: "the reply does not meet its schema: data must have required property 'kind'",
      },
    });
    const done = await run.submit({
      kind: 'workflow submit',
      state: 'run.json',
      task: 'review',
      replyFile: 'reply.json',
    });
    expect(JSON.parse(done.stdout)).toEqual({
      runId: expect.any(String) as string,
      status: 'done',
      outputs: { hello: 'hello Ada', review: { kind: true } },
    });
  });

  test('a run for a work item reports its subject, its steps and every attempt, changing nothing', async () => {
    const { run, host } = open();
    await run.run({
      kind: 'workflow run',
      name: 'greet',
      state: 'run.json',
      inputs: ['name=Ada'],
      project: 'shop',
      projectRevision: 4,
      workPackage: 'wp-1',
      workItem: 'wi-7',
    });
    const before = host.nodes.get('/work/run.json');

    const status = await run.status({ kind: 'workflow status', state: 'run.json' });

    expect([status.code, status.stderr]).toEqual([0, '']);
    expect(JSON.parse(status.stdout)).toMatchObject({
      workflow: 'greet',
      subject: { projectId: 'shop', projectRevision: 4, workPackageId: 'wp-1', workItemId: 'wi-7' },
      tasks: [
        { task: 'hello', reading: 'done', attempts: [{ number: 1, outcome: 'succeeded' }] },
        {
          task: 'review',
          step: { code: 'review', title: 'Review the greeting' },
          reading: 'in_progress',
          attempts: [{ number: 1 }],
        },
      ],
    });
    expect(host.nodes.get('/work/run.json')).toBe(before);
  });

  test('a subject given in part is refused with one error line and exit 2', async () => {
    const { run } = open();

    expect(
      await run.run({
        kind: 'workflow run',
        name: 'greet',
        state: 'run.json',
        inputs: ['name=Ada'],
        project: 'shop',
      }),
    ).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: --project, --project-revision, --work-package and --work-item are given together or not at all\n',
    });
  });

  test('sync posts the run to its WBS work item once: attempt start and end, then done', async () => {
    const wbs = fakeWbs();
    const { run } = open({ '/work/reply.json': '{"kind": true}\n' }, undefined, 1, wbs);
    const subject = { project: 'shop', projectRevision: 4, workPackage: 'wp-1', workItem: 'wi-7' };
    await run.run({
      kind: 'workflow run',
      name: 'greet',
      state: 'run.json',
      inputs: ['name=Ada'],
      ...subject,
    });
    await run.submit({
      kind: 'workflow submit',
      state: 'run.json',
      task: 'review',
      replyFile: 'reply.json',
    });
    const sync = {
      kind: 'workflow sync',
      state: 'run.json',
      mcpUrl: 'https://wbs.example/mcp',
    } as const;

    const first = await run.sync(sync);
    const again = await run.sync(sync);

    expect([first.code, first.stderr]).toEqual([0, '']);
    const node = { workItemId: 'wi-7', stepId: 'step-7' };
    expect(wbs.batches).toEqual([
      {
        server: { mcpUrl: 'https://wbs.example/mcp', apiKey: 'secret-token' },
        workPackageId: 'wp-1',
        commands: [
          {
            kind: 'startAttempt',
            ...node,
            at: expect.any(Number) as number,
            reference: expect.stringMatching(/^puni run .+ task review attempt 1$/u) as string,
          },
          { kind: 'endAttempt', ...node, outcome: 'succeeded', at: expect.any(Number) as number },
          { kind: 'setProgress', ...node, state: 'done' },
        ],
      },
    ]);
    expect(JSON.parse(again.stdout)).toMatchObject({ workPackageId: 'wp-1', commands: [] });
  });

  test.each([
    [
      'a run without a subject',
      { subject: false },
      2,
      'error: the run /work/run.json has no subject, so no WBS work item to sync to\n',
    ],
    [
      'no WBS API key',
      { token: null },
      2,
      'error: the call declares no WBS API key as the secret wbs; on the command line, set PUNI_WBS_API_KEY\n',
    ],
    [
      'a step the work package lacks',
      { steps: [{ id: 'step-1', code: 'dev' }] },
      2,
      'error: the work package wp-1 has no step review\n',
    ],
    [
      'a WBS that refuses the batch',
      { refusal: '409 attempt_running' },
      1,
      'error: the WBS refused the sync: 409 attempt_running\n',
    ],
  ] as const)(
    'sync with %s prints one error line, posts and records nothing',
    async (_name, options, code, stderr) => {
      const wbs = fakeWbs('steps' in options ? options.steps : undefined);
      if ('refusal' in options) wbs.refuse(options.refusal);
      const { run, host } = open(
        {},
        undefined,
        1,
        wbs,
        'token' in options ? options.token : 'secret-token',
      );
      const subject =
        'subject' in options
          ? {}
          : { project: 'shop', projectRevision: 4, workPackage: 'wp-1', workItem: 'wi-7' };
      await run.run({
        kind: 'workflow run',
        name: 'greet',
        state: 'run.json',
        inputs: ['name=Ada'],
        ...subject,
      });
      const before = host.nodes.get('/work/run.json');

      const synced = await run.sync({
        kind: 'workflow sync',
        state: 'run.json',
        mcpUrl: 'https://wbs.example/mcp',
      });

      expect(synced).toEqual({ code, stdout: '', stderr });
      expect([wbs.batches, host.nodes.get('/work/run.json')]).toEqual([[], before]);
    },
  );

  test('match prints how the steps match a step manifest, exit 1 when they do not', async () => {
    const steps = (codes: string[]) =>
      JSON.stringify({
        version: 1,
        project: { id: 'shop', revision: 4 },
        default: codes,
        types: [],
      });
    const { run } = open({
      '/work/review.json': steps(['review']),
      '/work/qa.json': steps(['review', 'qa']),
      '/work/bad.json': '{"version": 2}',
    });
    const match = (stepManifest: string) =>
      run.match({ kind: 'workflow match', name: 'greet', stepManifest });

    const matching = await match('review.json');
    const missing = await match('qa.json');
    const malformed = await match('bad.json');

    expect([matching.code, JSON.parse(matching.stdout)]).toMatchObject([
      0,
      { matches: true, resolvedCodes: ['review'] },
    ]);
    expect([missing.code, JSON.parse(missing.stdout)]).toMatchObject([
      1,
      { matches: false, missingCodes: ['qa'] },
    ]);
    expect(malformed).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: the step manifest /work/bad.json is not a version 1 step manifest\n',
    });
  });

  test('describe prints a workflow as data, its steps in order', async () => {
    const { run } = open();

    const described = await run.describe({ kind: 'workflow describe', name: 'greet' });

    expect([described.code, described.stderr]).toEqual([0, '']);
    expect(JSON.parse(described.stdout)).toMatchObject({
      name: 'greet',
      tasks: [
        { id: 'hello', kind: 'run', needs: [] },
        { id: 'review', kind: 'agent', performer: 'agent', needs: ['hello'] },
      ],
      steps: [{ code: 'review', title: 'Review the greeting', task: 'review', after: [] }],
      digest: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
    });
  });

  test.each([
    [
      { name: 'nope', inputs: ['name=Ada'] },
      'error: there is no workflow nope; the workflows: greet\n',
    ],
    [{ name: 'greet', inputs: ['name'] }, 'error: --input name is not NAME=VALUE\n'],
    [{ name: 'greet', inputs: ['name=a', 'name=b'] }, 'error: --input name is given twice\n'],
    [{ name: 'greet', inputs: [] }, 'error: the workflow greet needs the input name\n'],
  ])('run %j is refused with one error line and exit 2', async (changes, stderr) => {
    const { run } = open();

    expect(await run.run({ kind: 'workflow run', state: 'run.json', ...changes })).toEqual({
      code: 2,
      stdout: '',
      stderr,
    });
  });

  test('a state or reply file that cannot be read is one error line and exit 1', async () => {
    const { run } = open({ '/work/bad.json': 'not json' });
    await run.run({
      kind: 'workflow run',
      name: 'greet',
      state: 'run.json',
      inputs: ['name=Ada'],
    });

    const missing = await run.next({ kind: 'workflow next', state: 'gone.json' });
    const unreadable = await run.submit({
      kind: 'workflow submit',
      state: 'run.json',
      task: 'review',
      replyFile: 'bad.json',
    });

    expect(missing.code).toBe(1);
    expect(missing.stderr).toStartWith('error: cannot read the workflow state /work/gone.json: ');
    expect(unreadable.code).toBe(1);
    expect(unreadable.stderr).toStartWith('error: the reply /work/bad.json ');
  });

  test('a task that fails prints the failed answer and exits 1', async () => {
    const { run } = open({}, () => Promise.reject(new Error('no greeting today')));

    const failed = await run.run({
      kind: 'workflow run',
      name: 'greet',
      state: 'run.json',
      inputs: ['name=Ada'],
    });

    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout)).toEqual({
      runId: expect.any(String) as string,
      status: 'failed',
      task: 'hello',
      attempt: 1,
      reason: 'no greeting today',
    });
  });

  test('a workflow the host lists twice is refused by name', async () => {
    const { run } = open({}, undefined, 2);

    expect(
      await run.run({
        kind: 'workflow run',
        name: 'greet',
        state: 'run.json',
        inputs: ['name=Ada'],
      }),
    ).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: the host lists the workflow greet 2 times; each name is one workflow\n',
    });
  });
});
