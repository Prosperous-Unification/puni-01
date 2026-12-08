import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { type } from 'arktype';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import {
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createMemoryHost,
  createPerformingProviders,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import {
  createAgentTask,
  catalogGraphWorkflow,
  type PuniGraphWorkflow,
  type PuniGraphWorkflowEngine,
  puniChannels,
  createTask,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { workflowGroupCommandBindings } from './group';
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

/** A greeting a run task makes, then a person's review of it, as a workflow on LangGraph. */
const greet: PuniGraphWorkflow<null> = {
  name: 'greet',
  description: 'Greet someone, then have a person review the greeting.',
  inputs: { name: { description: 'Whom to greet.' } },
  build: () =>
    new StateGraph(State)
      .addNode(
        ...createTask<Shape, Update>('hello', {
          step: { code: 'dev', title: 'Dev' },
          run: (state) => Promise.resolve({ greeting: `hello ${state.puniInputs['name'] ?? ''}` }),
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update>('review', {
          performer: 'person',
          step: { code: 'qa', title: 'QA' },
          instructions: 'Say whether the greeting is kind.',
          input: (state) => ({ greeting: state.greeting }),
          reply: {
            schema: type({ kind: 'boolean' }),
            judge: (reply) =>
              Promise.resolve(
                typeof reply === 'object' &&
                  reply !== null &&
                  'kind' in reply &&
                  reply.kind === true
                  ? { kind: 'accepted', update: { kind: true } }
                  : { kind: 'refused', reason: 'only a kind greeting passes' },
              ),
          },
          then: END,
        }),
      )
      .addEdge(START, 'hello')
      .addEdge('hello', 'review'),
};

/** The workflow commands over the LangGraph engine and a catalog holding `greet`, in a real directory. */
/** The pause the first ticket of a printed answer names. */
const pauseOf = (answered: { readonly stdout: string }): string =>
  (JSON.parse(answered.stdout) as { tasks: { pause: string }[] }).tasks[0]?.pause ?? '';

function open() {
  const root = mkdtempSync(join(tmpdir(), 'puni-graph-run-'));
  roots.push(root);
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
        wbsPlans: () => ({
          readSteps: () =>
            Promise.resolve([
              { id: 's-dev', code: 'dev' },
              { id: 's-qa', code: 'qa' },
            ]),
          applyCommands: () => Promise.resolve(),
        }),
        serviceSecrets: () => ({
          get: () => Promise.resolve('key'),
          release: () => Promise.resolve(),
        }),
      })
      .withServices({
        workflowCatalog: ({
          graphWorkflowEngine,
        }: {
          graphWorkflowEngine: PuniGraphWorkflowEngine;
        }) => ({
          list: () => Promise.resolve([catalogGraphWorkflow(graphWorkflowEngine, greet, null)]),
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
  const reply = (name: string, value: unknown) => {
    createHostFileSystem().write(join(root, name), JSON.stringify(value));
  };
  return { leaf, reply, root };
}

describe('puni workflow over the LangGraph engine', () => {
  test('[p20] a run keeps the profiles it was given; next drops them, and a hint needs a profile', async () => {
    const { leaf, root } = open();
    const recorded = async () => {
      const store = await createHostRunStores().open({
        kind: 'sqlite',
        path: join(root, 'run.sqlite'),
      });
      const [runId = ''] = await store.records.list();
      const stored = await store.records.read(runId);
      await store.close();
      return stored?.record;
    };

    const started = await leaf('workflow run', {
      kind: 'workflow run',
      name: 'greet',
      state: 'run.sqlite',
      inputs: ['name=Ada'],
      profile: 'writer',
      profileFor: ['deep=thinker'],
    });
    const chosen = await recorded();
    const dropped = await leaf('workflow next', {
      kind: 'workflow next',
      state: 'run.sqlite',
      noProfile: true,
    });
    const refused = await leaf('workflow next', {
      kind: 'workflow next',
      state: 'run.sqlite',
      profileFor: ['deep=thinker'],
    });

    expect(started.code).toBe(0);
    expect(chosen).toMatchObject({
      profileChoice: { profile: 'writer', byHint: { deep: 'thinker' } },
    });
    expect(dropped.code).toBe(0);
    expect(await recorded()).toMatchObject({
      profileChanges: [
        { choice: { profile: 'writer', byHint: { deep: 'thinker' } } },
        { choice: null },
      ],
    });
    expect(await recorded()).not.toHaveProperty('profileChoice');
    expect([refused.code, refused.stderr]).toEqual([
      2,
      'error: --profile-for is given with --profile only\n',
    ]);
  });

  test('[p20] a reply names the pause its ticket gave, and one naming another pause is refused', async () => {
    const { leaf, reply } = open();
    reply('kind.json', { kind: true });
    const started = await leaf('workflow run', {
      kind: 'workflow run',
      name: 'greet',
      state: 'run.sqlite',
      inputs: ['name=Ada'],
    });
    const stale = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: 'a pause long gone',
      replyFile: 'kind.json',
    });
    const done = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      pause: pauseOf(started),
      replyFile: 'kind.json',
    });

    expect([stale.code, stale.stderr]).toMatchObject([2, expect.stringContaining('it is stale')]);
    expect([done.code, JSON.parse(done.stdout)]).toMatchObject([0, { status: 'done' }]);
  });

  test('[p20] a cancelled run reports why it ended, and refuses its next step', async () => {
    const { leaf } = open();
    await leaf('workflow run', {
      kind: 'workflow run',
      name: 'greet',
      state: 'run.sqlite',
      inputs: ['name=Ada'],
    });

    const cancelled = await leaf('workflow cancel', {
      kind: 'workflow cancel',
      state: 'run.sqlite',
      reason: 'not needed any more',
    });
    const next = await leaf('workflow next', { kind: 'workflow next', state: 'run.sqlite' });

    expect([cancelled.code, JSON.parse(cancelled.stdout)]).toMatchObject([
      0,
      { ended: { reason: 'not needed any more' } },
    ]);
    expect([next.code, next.stderr]).toMatchObject([2, expect.stringContaining('was cancelled')]);
  });

  test('[p10] runs, refuses, accepts, reports, describes and syncs a workflow on LangGraph', async () => {
    const { leaf, reply } = open();
    reply('unkind.json', { kind: false });
    reply('kind.json', { kind: true });
    const subject = { project: 'p', projectRevision: 1, workPackage: 'wp', workItem: 'wi' };

    const started = await leaf('workflow run', {
      kind: 'workflow run',
      name: 'greet',
      state: 'run.sqlite',
      inputs: ['name=Ada'],
      ...subject,
    });
    const refused = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      attempt: 1,
      pause: pauseOf(started),
      replyFile: 'unkind.json',
    });
    const done = await leaf('workflow submit', {
      kind: 'workflow submit',
      state: 'run.sqlite',
      task: 'review',
      attempt: 2,
      pause: pauseOf(refused),
      replyFile: 'kind.json',
    });
    const status = await leaf('workflow status', { kind: 'workflow status', state: 'run.sqlite' });
    const described = await leaf('workflow describe', { kind: 'workflow describe', name: 'greet' });
    const synced = await leaf('workflow sync', {
      kind: 'workflow sync',
      state: 'run.sqlite',
      mcpUrl: 'https://wbs.example/mcp',
    });

    expect([started.code, JSON.parse(started.stdout)]).toMatchObject([
      0,
      {
        status: 'needs_agent',
        tasks: [
          { task: 'review', attempt: 1, performer: 'person', input: { greeting: 'hello Ada' } },
        ],
      },
    ]);
    expect([refused.code, JSON.parse(refused.stdout)]).toMatchObject([
      1,
      { status: 'needs_agent', refused: { task: 'review', reason: 'only a kind greeting passes' } },
    ]);
    expect([done.code, JSON.parse(done.stdout)]).toMatchObject([
      0,
      { status: 'done', outputs: { greeting: 'hello Ada', kind: true } },
    ]);
    expect(JSON.parse(status.stdout)).toMatchObject({
      workflow: 'greet',
      subject: { projectId: 'p', workPackageId: 'wp', workItemId: 'wi' },
      tasks: [
        { task: 'hello', status: 'done' },
        {
          task: 'review',
          status: 'done',
          attempts: [{ outcome: 'failed' }, { outcome: 'succeeded' }],
        },
      ],
    });
    expect(JSON.parse(described.stdout)).toMatchObject({
      name: 'greet',
      steps: [
        { code: 'dev', after: [] },
        { code: 'qa', after: ['dev'] },
      ],
    });
    expect(JSON.parse(synced.stdout)).toMatchObject({ workPackageId: 'wp', workItemId: 'wi' });
    const commands = (
      JSON.parse(synced.stdout) as { commands: { kind: string; outcome?: string }[] }
    ).commands;
    expect(
      commands.map(({ kind, outcome }) => (outcome === undefined ? kind : `${kind}:${outcome}`)),
    ).toEqual([
      'startAttempt',
      'endAttempt:succeeded',
      'setProgress',
      'startAttempt',
      'endAttempt:failed',
      'startAttempt',
      'endAttempt:succeeded',
      'setProgress',
    ]);
  });
});
