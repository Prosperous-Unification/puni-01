import { describe, expect, test } from 'bun:test';
import { parse } from '@optique/core';
import { closeAfterEach, memoryHost, runTestLeaf } from '@puni-monorepo/shared-testing';
import {
  catalogWorkflow,
  type WorkflowDefinition,
  type WorkflowEngine,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { checkoutModule } from '@puni-monorepo/shared-checkout';
import { DiBag } from 'di-bag';
import type { ListRequest, NextRequest, RunRequest, SubmitRequest } from './contract';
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

function open(
  files: Record<string, string> = {},
  greeter = (name: string) => Promise.resolve(`hello ${name}`),
  copies = 1,
) {
  const host = memoryHost({ '/work': { directory: true }, ...files });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule, workflowRunModule])
      .withInstalledModules([checkoutModule])
      .withServices(host.services)
      .withServices({ workflowModules: () => ({ load: () => undefined }) })
      .withServices({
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
      { kind: 'workflow run', name: 'greet', state: 'run.json', inputs: ['name=Ada', 'note=x=y'] },
    ],
    ['next --state run.json', { kind: 'workflow next', state: 'run.json' }],
    [
      'submit --state run.json --task review --result reply.json',
      { kind: 'workflow submit', state: 'run.json', task: 'review', replyFile: 'reply.json' },
    ],
  ] as const)('%j parses', (line, value) => {
    expect(parse(workflowParser, line === '' ? [] : line.split(' '))).toEqual({
      success: true,
      value,
    });
  });

  test.each(['run', 'run greet', 'next', 'submit --state s --task t', 'stray'])(
    '%s is refused',
    (line) => {
      expect(parse(workflowParser, line.split(' ')).success).toBe(false);
    },
  );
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
      status: 'done',
      outputs: { hello: 'hello Ada', review: { kind: true } },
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
