import { afterEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import { parse } from '@optique/core';
import {
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createMemoryHost,
  createPerformingProviders,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { PuniSecretNotDeclared } from '@puni-monorepo/shared-service';
import {
  createAgentTask,
  catalogGraphWorkflow,
  type PuniGraphWorkflow,
  type PuniGraphWorkflowEngine,
  puniChannels,
  createTask,
  type PuniWbsCommand,
  type PuniWbsPlans,
  type PuniWbsServer,
  type PuniWbsStep,
  workflowModule,
  workflowAuthoring,
} from '@puni-monorepo/shared-workflow';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import { workflowParser, workflowGroupCommandBindings } from './group';
import { workflowRunModule } from './module';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const State = Annotation.Root({
  ...puniChannels,
  greeting: Annotation<string>({ reducer: (_, next) => next, default: () => '' }),
  kind: Annotation<boolean>({ reducer: (_, next) => next, default: () => false }),
});
type Shape = typeof State.State;
type Update = typeof State.Update;
interface Greeter {
  readonly greet: (name: string) => Promise<string>;
}

/** A greeting, then an agent's review of it, as a workflow on LangGraph. */
const greet: PuniGraphWorkflow<Greeter> = {
  name: 'greet',
  description: 'Greet someone, then have an agent review the greeting.',
  inputs: { name: { description: 'Whom to greet.' } },
  build: (sdk) =>
    new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('hello', {
          run: async (state) => ({ greeting: await sdk.greet(state.puniInputs['name'] ?? '') }),
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update>('review', {
          step: { code: 'review', title: 'Review the greeting' },
          instructions: 'Say whether the greeting is kind.',
          input: (state) => ({ greeting: state.greeting }),
          reply: {
            schema: type({ kind: 'boolean' }),
            judge: (reply) =>
              Promise.resolve({
                kind: 'accepted',
                update: {
                  kind:
                    typeof reply === 'object' &&
                    reply !== null &&
                    'kind' in reply &&
                    reply.kind === true,
                },
              }),
          },
          then: END,
        }),
      )
      .addEdge(START, 'hello')
      .addEdge('hello', 'review'),
};

/** A stand-in WBS: the steps it lists, every batch it was sent, and a refusal to answer with. */
function fakeWbs(steps: readonly PuniWbsStep[] = [{ id: 'step-7', code: 'review' }]) {
  const batches: {
    server: PuniWbsServer;
    workPackageId: string;
    commands: readonly PuniWbsCommand[];
  }[] = [];
  let refusal: string | undefined;
  return {
    batches,
    refuse: (reason: string) => {
      refusal = reason;
    },
    plans: {
      readSteps: () => Promise.resolve(steps),
      applyCommands: (
        server: PuniWbsServer,
        workPackageId: string,
        commands: readonly PuniWbsCommand[],
      ) => {
        if (refusal !== undefined) return Promise.reject(new Error(refusal));
        batches.push({ server, workPackageId, commands });
        return Promise.resolve();
      },
    } satisfies PuniWbsPlans,
  };
}

/**
 * The workflow commands over the LangGraph engine and a catalog listing `greet` `copies` times, in
 * a real temporary directory holding `files`.
 */
function open(
  files: Record<string, string> = {},
  greeter = (name: string) => Promise.resolve(`hello ${name}`),
  copies = 1,
  wbs: { plans: PuniWbsPlans } = fakeWbs(),
  token: string | null = 'secret-token',
  workflow: PuniGraphWorkflow<Greeter> = greet,
) {
  const root = mkdtempSync(join(tmpdir(), 'puni-workflow-run-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  const host = createMemoryHost({});
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule, workflowRunModule])
      .withInstalledModules([checkoutModule])
      .withServices({ ...host.services, fileSystem: createHostFileSystem })
      .withServices({
        runStores: () => createHostRunStores(),
        ...createPerformingProviders(),
        workflowModules: () => ({ load: () => undefined }),
        workflowDeclarations: () => ({ read: () => undefined }),
        wbsPlans: () => wbs.plans,
        serviceSecrets: () => ({
          get: (name: string) =>
            token === null
              ? Promise.reject(new PuniSecretNotDeclared({ details: { name } }))
              : Promise.resolve(token),
          release: () => Promise.resolve(),
        }),
      })
      .withServices({
        workflowCatalog: ({
          graphWorkflowEngine,
        }: {
          graphWorkflowEngine: PuniGraphWorkflowEngine;
        }) => ({
          list: () =>
            Promise.resolve(
              Array.from({ length: copies }, () =>
                catalogGraphWorkflow(graphWorkflowEngine, workflow, { greet: greeter }),
              ),
            ),
        }),
      })
      .buildContainer(),
  );
  const tables = () => ({
    commands: workflowGroupCommandBindings,
    services: container.resolve('workflowRunServices'),
  });
  const leaf = <Path extends keyof typeof workflowGroupCommandBindings>(
    path: Path,
    request: Parameters<(typeof workflowGroupCommandBindings)[Path]['input']>[0],
  ) => runTestCliCommand(tables(), path, request, root);
  /** The bytes of the file `name` under the root, to show a command left it as it was. */
  const bytes = (name: string) => readFileSync(join(root, name));
  return { leaf, bytes, root };
}

/** The pause the first ticket of a printed answer names. */
const pauseOf = (answered: { readonly stdout: string }): string =>
  (JSON.parse(answered.stdout) as { tasks: { pause: string }[] }).tasks[0]?.pause ?? '';

const subject = { project: 'shop', projectRevision: 4, workPackage: 'wp-1', workItem: 'wi-7' };
const startAda = {
  kind: 'workflow run',
  name: 'greet',
  state: 'run.sqlite',
  inputs: ['name=Ada'],
} as const;

describe('[p10] [smoke] workflowParser', () => {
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
        wbsMcpUrl: undefined,
        wbsPerson: undefined,
        wbsStep: undefined,
        wbsNext: undefined,
        wbsToolCalls: undefined,
        wbsContextTokens: undefined,
        profile: undefined,
        profileFor: [],
        sandbox: undefined,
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
        wbsMcpUrl: undefined,
        wbsPerson: undefined,
        wbsStep: undefined,
        wbsNext: undefined,
        wbsToolCalls: undefined,
        wbsContextTokens: undefined,
        profile: undefined,
        profileFor: [],
        sandbox: undefined,
      },
    ],
    [
      'run greet --state run.json --profile writer --profile-for deep=thinker --sandbox workspace',
      {
        kind: 'workflow run',
        name: 'greet',
        state: 'run.json',
        inputs: [],
        project: undefined,
        projectRevision: undefined,
        workPackage: undefined,
        workItem: undefined,
        wbsMcpUrl: undefined,
        wbsPerson: undefined,
        wbsStep: undefined,
        wbsNext: undefined,
        wbsToolCalls: undefined,
        wbsContextTokens: undefined,
        profile: 'writer',
        profileFor: ['deep=thinker'],
        sandbox: 'workspace',
      },
    ],
    [
      'next --state run.json',
      {
        kind: 'workflow next',
        state: 'run.json',
        profile: undefined,
        profileFor: [],
        noProfile: false,
      },
    ],
    [
      'next --state run.json --no-profile',
      {
        kind: 'workflow next',
        state: 'run.json',
        profile: undefined,
        profileFor: [],
        noProfile: true,
      },
    ],
    [
      'submit --state run.json --task review --pause p-1 --result reply.json',
      {
        kind: 'workflow submit',
        state: 'run.json',
        task: 'review',
        attempt: undefined,
        pause: 'p-1',
        replyFile: 'reply.json',
      },
    ],
    [
      'submit --state run.json --task review --attempt 2 --pause p-1 --result reply.json',
      {
        kind: 'workflow submit',
        state: 'run.json',
        task: 'review',
        attempt: 2,
        pause: 'p-1',
        replyFile: 'reply.json',
      },
    ],
    ['status --state run.json', { kind: 'workflow status', state: 'run.json' }],
    [
      'cancel --state run.json --reason gone',
      { kind: 'workflow cancel', state: 'run.json', reason: 'gone' },
    ],
    ['describe greet', { kind: 'workflow describe', name: 'greet' }],
    [
      'sync --state run.json --wbs-mcp-url https://wbs.example/mcp',
      {
        kind: 'workflow sync',
        state: 'run.json',
        mcpUrl: 'https://wbs.example/mcp',
        pullNumber: undefined,
        complete: undefined,
        head: undefined,
        events: undefined,
        blocked: undefined,
        renew: undefined,
      },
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
    'submit --state s --task t --attempt 0 --pause p --result r',
    'submit --state s --task t --result r',
    'status',
    'cancel --state run.json',
    'describe',
    'match greet',
    'sync --state run.json',
    'stray',
  ])('%s is refused', (line) => {
    expect(parse(workflowParser, line.split(' ')).success).toBe(false);
  });
});

describe('puni workflow', () => {
  test('[p20] list names each workflow with its description, or as JSON with its inputs', async () => {
    const { leaf } = open();

    expect(await leaf('workflow list', { kind: 'workflow list', json: false })).toEqual({
      code: 0,
      stdout: 'greet: Greet someone, then have an agent review the greeting.\n',
      stderr: '',
    });
    const listed = await leaf('workflow list', { kind: 'workflow list', json: true });
    expect(JSON.parse(listed.stdout)).toEqual([
      {
        name: 'greet',
        description: 'Greet someone, then have an agent review the greeting.',
        inputs: { name: { description: 'Whom to greet.' } },
      },
    ]);
  });

  test('[p20] next refuses a paused run whose workflow this host no longer ships, naming it', async () => {
    const before = open();
    expect((await before.leaf('workflow run', startAda)).code).toBe(0);
    const after = open({}, undefined, 0);
    for (const name of readdirSync(before.root).filter((each) => each.startsWith('run.sqlite'))) {
      copyFileSync(join(before.root, name), join(after.root, name));
    }

    expect(
      await after.leaf('workflow next', { kind: 'workflow next', state: 'run.sqlite' }),
    ).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: there is no workflow greet; the workflows: none\n',
    });
  });

  test('[p10] [smoke] run, next and submit carry a run from start to done, printing each answer as JSON', async () => {
    const { leaf } = open({ 'wrong.json': '{"nice": true}\n', 'reply.json': '{"kind": true}\n' });

    const started = await leaf('workflow run', startAda);
    expect([started.code, started.stderr]).toEqual([0, '']);
    expect(JSON.parse(started.stdout)).toMatchObject({
      status: 'needs_agent',
      tasks: [{ task: 'review', attempt: 1, input: { greeting: 'hello Ada' } }],
    });
    const again = await leaf('workflow next', { kind: 'workflow next', state: 'run.sqlite' });
    expect(JSON.parse(again.stdout)).toEqual(JSON.parse(started.stdout));
    const refused = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: pauseOf(started),
      replyFile: 'wrong.json',
    });
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      status: 'needs_agent',
      refused: {
        task: 'review',
        reason: 'the reply does not meet its schema: kind must be boolean (was missing)',
      },
    });
    const done = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: pauseOf(refused),
      replyFile: 'reply.json',
    });
    expect(JSON.parse(done.stdout)).toEqual({
      runId: expect.any(String) as unknown,
      status: 'done',
      outputs: { greeting: 'hello Ada', kind: true },
    });
  });

  test('[p10] [smoke] runs the exact Step returned by WBS and submits evidence after the graph completes', async () => {
    const calls: string[] = [];
    const wbs = fakeWbs();
    const digest = /^[a-f0-9]{64}$/u;
    const guarded: PuniWbsPlans = {
      ...wbs.plans,
      startStep(_server, target) {
        calls.push('claim');
        expect(target).toMatchObject({
          definitionDigest: expect.stringMatching(digest) as string,
          workflow: 'greet',
          workPackageId: 'wp-1',
          personId: 'agent',
          budget: { toolCalls: 18 },
        });
        expect(target.node).toBeUndefined();
        return Promise.resolve({
          runId: 'pinned-run',
          workItemId: 'claimed-item',
          stepId: 'review-step',
        });
      },
      completeStep(_server, evidence) {
        calls.push('complete');
        expect(evidence).toMatchObject({
          runId: 'pinned-run',
          pullNumber: 42,
          head: 'a'.repeat(40),
        });
        return Promise.resolve();
      },
    };
    const { leaf } = open(
      { 'reply.json': '{"kind":true}' },
      (name) => {
        calls.push('execute');
        return Promise.resolve(`hello ${name}`);
      },
      1,
      { plans: guarded },
    );
    const config = {
      ...startAda,
      project: 'shop',
      projectRevision: 4,
      workPackage: 'wp-1',
      wbsNext: true,
      wbsPerson: 'agent',
      wbsMcpUrl: 'https://wbs.example/mcp',
      wbsToolCalls: 18,
    } as const;
    expect((await leaf('workflow run', { ...config, inputs: [] })).code).toBe(2);
    expect(calls).toEqual([]);
    const started = await leaf('workflow run', config);
    expect(JSON.parse(started.stdout)).toMatchObject({
      runId: 'pinned-run',
      status: 'needs_agent',
    });
    expect(calls).toEqual(['claim', 'execute']);
    const sync = {
      kind: 'workflow sync',
      state: 'run.sqlite',
      mcpUrl: config.wbsMcpUrl,
      pullNumber: 42,
      head: 'a'.repeat(40),
    } as const;
    expect((await leaf('workflow sync', sync)).code).toBe(2);
    const finished = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: pauseOf(started),
      replyFile: 'reply.json',
    });
    expect(JSON.parse(finished.stdout)).toMatchObject({ status: 'done', runId: 'pinned-run' });
    expect(JSON.parse((await leaf('workflow sync', sync)).stdout)).toMatchObject({
      runId: 'pinned-run',
      workPackageId: 'wp-1',
      workItemId: 'claimed-item',
      completion: { pullNumber: 42 },
    });
    expect(calls).toEqual(['claim', 'execute', 'complete']);
    expect(wbs.batches).toEqual([]);
  });

  test('[p10] [smoke] resumes an interrupted PR and submits the same retained evidence to WBS', async () => {
    const head = 'a'.repeat(40);
    const evidence = { pullNumber: 42, head };
    const opens: unknown[] = [];
    let retained: typeof evidence | undefined;
    const delivery = Annotation.Root({
      ...puniChannels,
      wbsCompletion: Annotation<typeof evidence>({
        reducer: (_, next) => next,
      }),
    });
    const implement: PuniGraphWorkflow<Greeter> = {
      name: 'implement',
      description: 'Deliver a change as a pull request.',
      inputs: {},
      build: () =>
        new StateGraph(delivery)
          .addNode(
            ...createTask('deliver', {
              run: async (_state, _env, _signal, effects) => ({
                wbsCompletion: await effects.perform(
                  workflowAuthoring.pullRequestEffect(
                    { repository: 'example/work', baseBranch: 'main', headBranch: 'run-42', head },
                    {
                      requests: () => Promise.resolve(retained === undefined ? [] : [retained]),
                      open: async (target) => {
                        await Promise.resolve();
                        opens.push(target);
                        retained = evidence;
                        throw new Error('forge response lost after creating pull request');
                      },
                    },
                  ),
                ),
              }),
            }),
          )
          .addEdge(START, 'deliver')
          .addEdge('deliver', END),
    };
    const completed: unknown[] = [];
    const { leaf } = open(
      {},
      undefined,
      1,
      {
        plans: {
          ...fakeWbs().plans,
          startStep: () =>
            Promise.resolve({ runId: 'implement-42', workItemId: 'leaf', stepId: 'dev' }),
          completeStep: (_server, value) => {
            completed.push(value);
            return Promise.resolve();
          },
        },
      },
      undefined,
      implement,
    );
    const request = {
      ...startAda,
      name: implement.name,
      inputs: [],
      project: 'shop',
      projectRevision: 4,
      workPackage: 'wp-1',
      wbsNext: true,
      wbsPerson: 'agent',
      wbsMcpUrl: 'https://wbs.example/mcp',
    } as const;
    await leaf('workflow run', request);
    expect(opens).toHaveLength(1);
    const resumed = await leaf('workflow next', { kind: 'workflow next', state: request.state });
    expect(JSON.parse(resumed.stdout)).toMatchObject({ runId: 'implement-42', status: 'done' });
    expect(opens).toHaveLength(1);
    const synced = await leaf('workflow sync', {
      kind: 'workflow sync',
      state: request.state,
      mcpUrl: request.wbsMcpUrl,
      complete: true,
    });
    expect(JSON.parse(synced.stdout)).toMatchObject({
      runId: 'implement-42',
      completion: evidence,
    });
    expect(completed).toEqual([expect.objectContaining({ runId: 'implement-42', ...evidence })]);
  });

  test('[p20] a run for a work item reports its subject, its steps and every attempt, changing nothing', async () => {
    const { leaf, bytes } = open();
    await leaf('workflow run', { ...startAda, ...subject });
    const before = bytes('run.sqlite');

    const status = await leaf('workflow status', { kind: 'workflow status', state: 'run.sqlite' });

    expect([status.code, status.stderr]).toEqual([0, '']);
    expect(JSON.parse(status.stdout)).toMatchObject({
      workflow: 'greet',
      subject: { projectId: 'shop', projectRevision: 4, workPackageId: 'wp-1', workItemId: 'wi-7' },
      tasks: [
        { task: 'hello', status: 'done', attempts: [{ number: 1, outcome: 'succeeded' }] },
        {
          task: 'review',
          step: { code: 'review', title: 'Review the greeting' },
          status: 'in_progress',
          attempts: [{ number: 1 }],
        },
      ],
    });
    expect(bytes('run.sqlite')).toEqual(before);
  });

  test('[p30] a subject given in part is refused with one error line and exit 2', async () => {
    const { leaf, root } = open();

    expect(await leaf('workflow run', { ...startAda, project: 'shop' })).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: --project, --project-revision, --work-package and --work-item are given together or not at all\n',
    });
    expect(existsSync(join(root, 'run.sqlite'))).toBe(false);
  });

  test('[p20] sync posts the run to its WBS work item once: attempt start and end, then done', async () => {
    const wbs = fakeWbs();
    const { leaf } = open({ 'reply.json': '{"kind": true}\n' }, undefined, 1, wbs);
    const started = await leaf('workflow run', { ...startAda, ...subject });
    await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: pauseOf(started),
      replyFile: 'reply.json',
    });
    const sync = {
      kind: 'workflow sync',
      state: 'run.sqlite',
      mcpUrl: 'https://wbs.example/mcp',
    } as const;

    const first = await leaf('workflow sync', sync);
    const again = await leaf('workflow sync', sync);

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
      'the run {root}/run.sqlite has no subject, so no WBS work item to sync to',
    ],
    [
      'no WBS API key',
      { token: null },
      2,
      'the call declares no WBS API key as the secret wbs; on the command line, set PUNI_WBS_API_KEY',
    ],
    [
      'a step the work package lacks',
      { steps: [{ id: 'step-1', code: 'dev' }] },
      2,
      'the work package wp-1 has no step review',
    ],
    [
      'a WBS that refuses the batch',
      { refusal: '409 attempt_running' },
      1,
      'the WBS refused the sync: 409 attempt_running',
    ],
  ] as const)(
    '[p20] sync with %s prints one error line, posts and records nothing',
    async (_name, options, code, message) => {
      const wbs = fakeWbs('steps' in options ? options.steps : undefined);
      if ('refusal' in options) wbs.refuse(options.refusal);
      const { leaf, bytes, root } = open(
        {},
        undefined,
        1,
        wbs,
        'token' in options ? options.token : 'secret-token',
      );
      await leaf('workflow run', { ...startAda, ...('subject' in options ? {} : subject) });
      const before = bytes('run.sqlite');

      const synced = await leaf('workflow sync', {
        kind: 'workflow sync',
        state: 'run.sqlite',
        mcpUrl: 'https://wbs.example/mcp',
      });

      expect(synced).toEqual({
        code,
        stdout: '',
        stderr: `error: ${message.replace('{root}', root)}\n`,
      });
      expect([wbs.batches, bytes('run.sqlite')]).toEqual([[], before]);
    },
  );

  test('[p20] match prints how the steps match a step manifest, exit 1 when they do not', async () => {
    const steps = (codes: string[]) =>
      JSON.stringify({
        version: 1,
        project: { id: 'shop', revision: 4 },
        default: codes,
        types: [],
      });
    const { leaf, root } = open({
      'review.json': steps(['review']),
      'qa.json': steps(['review', 'qa']),
      'bad.json': '{"version": 2}',
    });
    const match = (stepManifest: string) =>
      leaf('workflow match', { kind: 'workflow match', name: 'greet', stepManifest });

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
      stderr: `error: the step manifest ${root}/bad.json is not a version 1 step manifest\n`,
    });
  });

  test('[p20] describe prints a workflow as data, its steps in order', async () => {
    const { leaf } = open();

    const described = await leaf('workflow describe', { kind: 'workflow describe', name: 'greet' });

    expect([described.code, described.stderr]).toEqual([0, '']);
    expect(JSON.parse(described.stdout)).toMatchObject({
      name: 'greet',
      tasks: [
        { id: 'hello', kind: 'run', needs: [] },
        { id: 'review', kind: 'agent', performer: 'agent', needs: ['hello'] },
      ],
      steps: [{ code: 'review', title: 'Review the greeting', task: 'review', after: [] }],
      digest: expect.stringMatching(/^[0-9a-f]{64}$/u) as unknown,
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
  ])('[p20] run %j is refused with one error line and exit 2', async (changes, stderr) => {
    const { leaf } = open();

    expect(
      await leaf('workflow run', { kind: 'workflow run', state: 'run.sqlite', ...changes }),
    ).toEqual({ code: 2, stdout: '', stderr });
  });

  test('[p20] a missing run, a state file of the earlier engine and an unreadable reply are each one error line', async () => {
    const { leaf, root } = open({ 'old.json': '{"workflow": "greet"}\n', 'bad.json': 'not json' });
    const started = await leaf('workflow run', startAda);

    const missing = await leaf('workflow next', { kind: 'workflow next', state: 'gone.sqlite' });
    const earlier = await leaf('workflow next', { kind: 'workflow next', state: 'old.json' });
    const unreadable = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: pauseOf(started),
      replyFile: 'bad.json',
    });

    expect(missing).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: there is no run at ${root}/gone.sqlite; start one with workflow run\n`,
    });
    expect(earlier).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${root}/old.json is not a run store: it holds a run of puni's earlier workflow engine, which this puni does not continue; start a new run with workflow run\n`,
    });
    expect(unreadable.code).toBe(1);
    expect(unreadable.stderr).toStartWith(`error: the reply ${root}/bad.json `);
  });

  test('[p10] [smoke] a task that fails prints the failed answer and exits 1', async () => {
    const { leaf } = open({}, () => Promise.reject(new Error('no greeting today')));

    const failed = await leaf('workflow run', startAda);

    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout)).toEqual({
      runId: expect.any(String) as unknown,
      status: 'failed',
      task: 'hello',
      attempt: 1,
      reason: 'no greeting today',
    });
  });

  test('[p30] a workflow the host lists twice is refused by name', async () => {
    const { leaf } = open({}, undefined, 2);

    expect(await leaf('workflow run', startAda)).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: the host lists the workflow greet 2 times; each name is one workflow\n',
    });
  });
});
