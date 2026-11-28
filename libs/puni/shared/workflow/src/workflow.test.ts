import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { Env } from '@puni-monorepo/shared-service';
import { closeAfterEach, memoryHost, testEnv } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { WorkflowDefinition } from './contract';
import { WorkflowRefused, WorkflowStateFailed } from './failures';
import { workflowModule } from './module';

const track = closeAfterEach();

/** A stand-in SDK: each call is recorded, and `failOnce` makes the next call throw once. */
function fakeSdk() {
  const calls: string[] = [];
  let failNext = false;
  return {
    calls,
    failOnce: () => {
      failNext = true;
    },
    puni: {
      say: (what: string, env: Env) => {
        if (failNext) {
          failNext = false;
          return Promise.reject(new Error(`${what} failed`));
        }
        calls.push(`${what}@${String(env.run?.attempt)}`);
        return Promise.resolve(what);
      },
      allowed: (verdict: string) => Promise.resolve(verdict !== 'banned'),
    },
  };
}

type Sdk = ReturnType<typeof fakeSdk>['puni'];

/** init, then a review an agent does and a check, then a report needing both. */
const shipping: WorkflowDefinition<Sdk> = {
  name: 'shipping',
  description: 'Init, review and check, then report.',
  inputs: { name: { description: 'The name.' }, note: { description: 'A note.', optional: true } },
  tasks: {
    init: { run: ({ puni, inputs, env }) => puni.say(`init ${inputs['name'] ?? ''}`, env) },
    review: {
      needs: ['init'],
      agent: {
        instructions: 'Review what init made.',
        input: ({ outputs }) => ({ made: outputs['init'] }),
        reply: {
          schema: {
            type: 'object',
            properties: { verdict: { type: 'string' } },
            required: ['verdict'],
          },
          judge: async (reply, { puni }) => {
            const verdict =
              typeof reply === 'object' && reply !== null && 'verdict' in reply
                ? String(reply.verdict)
                : '';
            return (await puni.allowed(verdict))
              ? { kind: 'accepted', value: reply }
              : { kind: 'refused', reason: `the verdict ${verdict} is not allowed` };
          },
        },
      },
    },
    check: { needs: ['init'], run: ({ puni, env }) => puni.say('check', env) },
    report: {
      needs: ['review', 'check'],
      run: ({ puni, outputs, env }) => puni.say(`report ${JSON.stringify(outputs['review'])}`, env),
    },
  },
};

function open(tree: Record<string, string> = {}) {
  const host = memoryHost({ '/work': { directory: true }, ...tree });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({ fileSystem: host.services.fileSystem })
      .buildContainer(),
  );
  const state = (): unknown => {
    const text = host.nodes.get('/work/run.json');
    return typeof text === 'string' ? (JSON.parse(text) as unknown) : undefined;
  };
  return { engine: container.resolve('workflowEngine'), host, env: testEnv('/work'), state };
}

describe('the workflow engine', () => {
  test('runs ready tasks in the order needs gives, then pauses at an agent task', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();

    const answer = await engine.start(shipping, sdk.puni, {
      inputs: { name: 'shop' },
      env,
      state: 'run.json',
    });

    expect(sdk.calls).toEqual(['init shop@1', 'check@1']);
    expect(answer).toEqual({
      status: 'needs_agent',
      tasks: [
        {
          task: 'review',
          instructions: 'Review what init made.',
          input: { made: 'init shop' },
          replySchema: {
            type: 'object',
            properties: { verdict: { type: 'string' } },
            required: ['verdict'],
          },
        },
      ],
    });
  });

  test('resumes from its state file without running accepted tasks again', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' });

    const again = await engine.next(shipping, sdk.puni, env, 'run.json');

    expect(again.status).toBe('needs_agent');
    expect(sdk.calls).toEqual(['init shop@1', 'check@1']);
  });

  test('refuses a reply that misses its schema, and one its judge refuses, changing nothing', async () => {
    const { engine, env, state } = open();
    const sdk = fakeSdk();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' });
    const before = state();

    const shapeless = await engine.submit(shipping, sdk.puni, env, {
      state: 'run.json',
      task: 'review',
      reply: { verdict: 7 },
    });
    const banned = await engine.submit(shipping, sdk.puni, env, {
      state: 'run.json',
      task: 'review',
      reply: { verdict: 'banned' },
    });

    expect(shapeless).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'review' }] });
    expect(shapeless.status === 'needs_agent' ? shapeless.refused?.reason : '').toContain(
      'the reply does not meet its schema: data/verdict must be string',
    );
    expect(banned).toMatchObject({
      refused: { task: 'review', reason: 'the verdict banned is not allowed' },
    });
    expect(state()).toEqual(before);
  });

  test('an accepted reply lets the tasks after it run to done', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' });

    const answer = await engine.submit(shipping, sdk.puni, env, {
      state: 'run.json',
      task: 'review',
      reply: { verdict: 'ok' },
    });

    expect(answer).toEqual({
      status: 'done',
      outputs: {
        init: 'init shop',
        check: 'check',
        review: { verdict: 'ok' },
        report: 'report {"verdict":"ok"}',
      },
    });
  });

  test('a judge answering again hands the task out once more with its new input', async () => {
    const { engine, env } = open();
    const counting: WorkflowDefinition<Sdk> = {
      name: 'counting',
      description: 'Ask until the reply is three.',
      inputs: {},
      tasks: {
        count: {
          agent: {
            instructions: 'Give the next number.',
            input: () => ({ seen: null }),
            reply: {
              schema: { type: 'number' },
              judge: (reply) =>
                Promise.resolve(
                  reply === 3
                    ? { kind: 'accepted', value: 'three' }
                    : { kind: 'again', input: { seen: reply } },
                ),
            },
          },
        },
      },
    };
    const sdk = fakeSdk().puni;
    await engine.start(counting, sdk, { inputs: {}, env, state: 'run.json' });

    const second = await engine.submit(counting, sdk, env, {
      state: 'run.json',
      task: 'count',
      reply: 1,
    });
    const done = await engine.submit(counting, sdk, env, {
      state: 'run.json',
      task: 'count',
      reply: 3,
    });

    expect(second).toMatchObject({ status: 'needs_agent', tasks: [{ input: { seen: 1 } }] });
    expect(done).toEqual({ status: 'done', outputs: { count: 'three' } });
  });

  test('a failing task ends the step as failed, recorded, and runs again on the next step', async () => {
    const { engine, env, state } = open();
    const sdk = fakeSdk();
    sdk.failOnce();

    const failed = await engine.start(shipping, sdk.puni, {
      inputs: { name: 'shop' },
      env,
      state: 'run.json',
    });
    expect(failed).toEqual({
      status: 'failed',
      task: 'init',
      attempt: 1,
      reason: 'init shop failed',
    });
    expect(state()).toMatchObject({
      failures: { init: { attempt: 1, reason: 'init shop failed' } },
    });
    await engine.next(shipping, sdk.puni, env, 'run.json');

    expect(sdk.calls).toEqual(['init shop@2', 'check@1']);
    expect(state()).toMatchObject({ failures: {} });
  });

  test('outputs are what the state keeps of them, in the step that made them too', async () => {
    const { engine, env } = open();
    const shaped: WorkflowDefinition<Sdk> = {
      name: 'shaped',
      description: 'Output something JSON changes.',
      inputs: {},
      tasks: {
        make: { run: () => Promise.resolve({ when: new Date(0), gone: undefined }) },
        read: { needs: ['make'], run: ({ outputs }) => Promise.resolve(outputs['make']) },
      },
    };

    const answer = await engine.start(shaped, fakeSdk().puni, {
      inputs: {},
      env,
      state: 'run.json',
    });

    expect(answer).toEqual({
      status: 'done',
      outputs: {
        make: { when: '1970-01-01T00:00:00.000Z' },
        read: { when: '1970-01-01T00:00:00.000Z' },
      },
    });
  });

  test('tasks and inputs may be named as object members are, such as constructor', async () => {
    const { engine, env } = open();
    const members: WorkflowDefinition<Sdk> = {
      name: 'members',
      description: 'Tasks named like object members.',
      inputs: { constructor: { description: 'An input named constructor.' } },
      tasks: {
        toString: { run: () => Promise.resolve('ran') },
        constructor: {
          needs: ['toString'],
          agent: { instructions: 'Reply anything.', input: () => null, reply: { schema: {} } },
        },
      },
    };
    const sdk = fakeSdk().puni;

    await rejects(
      engine.start(members, sdk, { inputs: {}, env, state: 'a.json' }),
      (caught: unknown) =>
        caught instanceof WorkflowRefused && /needs the input constructor/u.test(caught.message),
    );
    const next = await engine.start(members, sdk, {
      inputs: { constructor: 'x' },
      env,
      state: 'run.json',
    });
    const done = await engine.submit(members, sdk, env, {
      state: 'run.json',
      task: 'constructor',
      reply: 'ok',
    });

    expect(next).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'constructor' }] });
    expect(done).toEqual({ status: 'done', outputs: { toString: 'ran', constructor: 'ok' } });
  });

  test('the state file holds the env the run started in, secrets as their references', async () => {
    const { engine, state } = open();
    const env = testEnv('/work', {
      secrets: { github: { provider: 'env', path: 'GITHUB_TOKEN' } },
    });
    await engine.start(shipping, fakeSdk().puni, {
      inputs: { name: 'shop' },
      env,
      state: 'run.json',
    });

    expect(state()).toMatchObject({
      version: 1,
      workflow: 'shipping',
      env: { secrets: { github: { provider: 'env', path: 'GITHUB_TOKEN' } } },
    });
  });
});

describe('the workflow engine refuses', () => {
  const refusal = (pattern: RegExp) => (caught: unknown) =>
    caught instanceof WorkflowRefused && pattern.test(caught.message);

  test('a task needing one the workflow does not have, naming both', async () => {
    const { engine, env } = open();
    const dangling: WorkflowDefinition<Sdk> = {
      ...shipping,
      tasks: { only: { needs: ['ghost'], run: () => Promise.resolve(null) } },
    };

    await rejects(
      engine.start(dangling, fakeSdk().puni, { inputs: { name: 'x' }, env, state: 'run.json' }),
      refusal(/task only needs ghost, which it has no task for/u),
    );
  });

  test('tasks that need each other in a cycle, naming them', async () => {
    const { engine, env } = open();
    const cyclic: WorkflowDefinition<Sdk> = {
      ...shipping,
      tasks: {
        a: { needs: ['b'], run: () => Promise.resolve(null) },
        b: { needs: ['a'], run: () => Promise.resolve(null) },
      },
    };

    await rejects(
      engine.start(cyclic, fakeSdk().puni, { inputs: { name: 'x' }, env, state: 'run.json' }),
      refusal(/need each other in a cycle: a, b;/u),
    );
  });

  test('a missing input and an unknown one', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk().puni;

    await rejects(
      engine.start(shipping, sdk, { inputs: {}, env, state: 'a.json' }),
      refusal(/needs the input name/u),
    );
    await rejects(
      engine.start(shipping, sdk, { inputs: { name: 'x', colour: 'red' }, env, state: 'b.json' }),
      refusal(/has no input colour; its inputs: name, note/u),
    );
  });

  test('a second run on an existing state file, and a step while another holds the lock', async () => {
    const { engine, env, host } = open();
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' });
    host.services.fileSystem().writeNew('/work/run.json.lock', '');

    await rejects(
      engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' }),
      refusal(/exists; give a new path/u),
    );
    await rejects(
      engine.next(shipping, sdk, env, 'run.json'),
      refusal(/holds its lock \/work\/run\.json\.lock/u),
    );
  });

  test('a reply for a task that is not an agent task, or not yet ready', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    sdk.failOnce();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'x' }, env, state: 'run.json' });

    await rejects(
      engine.submit(shipping, sdk.puni, env, { state: 'run.json', task: 'check', reply: {} }),
      refusal(/has no agent task check/u),
    );
    await rejects(
      engine.submit(shipping, sdk.puni, env, {
        state: 'run.json',
        task: 'review',
        reply: { verdict: 'ok' },
      }),
      refusal(/review is not waiting for a reply/u),
    );
  });

  test('a run of a workflow whose graph changed since it started', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' });
    const changed: WorkflowDefinition<Sdk> = {
      ...shipping,
      tasks: { ...shipping.tasks, check: { needs: ['review'], run: () => Promise.resolve(null) } },
    };

    await rejects(
      engine.next(changed, sdk, env, 'run.json'),
      refusal(/changed its tasks or their needs since the run \/work\/run\.json started/u),
    );
  });

  test('an env whose workspace root is not absolute', async () => {
    const { engine } = open();

    await rejects(
      engine.start(shipping, fakeSdk().puni, {
        inputs: { name: 'x' },
        env: testEnv('work'),
        state: 'run.json',
      }),
      refusal(/workspace root work is not an absolute path/u),
    );
  });

  test('a state file of another workflow, and files that are not states, naming what is wrong', async () => {
    const { engine, env } = open({
      '/work/v2.json': '{"version": 2}\n',
      '/work/graphless.json': JSON.stringify({ version: 1, workflow: 'shipping' }),
    });
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' });

    await rejects(
      engine.next({ ...shipping, name: 'other' }, sdk, env, 'run.json'),
      refusal(/is a run of shipping, not other/u),
    );
    for (const [file, problem] of [
      ['v2.json', /is not a version 1 state/u],
      ['graphless.json', /has no graph digest/u],
      ['gone.json', /cannot read the workflow state \/work\/gone\.json/u],
    ] as const) {
      await rejects(
        engine.next(shipping, sdk, env, file),
        (caught: unknown) => caught instanceof WorkflowStateFailed && problem.test(caught.message),
      );
    }
  });
});
