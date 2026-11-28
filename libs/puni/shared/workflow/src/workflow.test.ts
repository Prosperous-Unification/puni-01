import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { Env } from '@puni-monorepo/shared-service';
import { closeAfterEach, memoryHost, testEnv } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { WorkflowDefinition } from './contract';
import { WorkflowRefused, WorkflowStateFailed } from './failures';
import { workflowModule } from './module';

const track = closeAfterEach();

/** A stand-in SDK: each call is recorded, and `fail` makes the next call throw once. */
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
          schema: { type: 'object', required: ['verdict'] },
          judge: (value) =>
            typeof value === 'object' && value !== null && 'verdict' in value
              ? { accepted: true, value }
              : { accepted: false, reason: 'the reply has no verdict' },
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

function open() {
  const host = memoryHost({ '/work': { directory: true } });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({ fileSystem: host.services.fileSystem })
      .buildContainer(),
  );
  return { engine: container.resolve('workflowEngine'), host, env: testEnv('/work') };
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
          replySchema: { type: 'object', required: ['verdict'] },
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

  test('keeps a task open when its reply is refused, naming why', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' });

    const answer = await engine.submit(shipping, sdk.puni, env, {
      state: 'run.json',
      task: 'review',
      reply: { looks: 'fine' },
    });

    expect(answer).toMatchObject({
      status: 'needs_agent',
      tasks: [{ task: 'review' }],
      refused: { task: 'review', reason: 'the reply has no verdict' },
    });
    expect(sdk.calls).toEqual(['init shop@1', 'check@1']);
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

  test('a failing task propagates and runs again, its attempt counted, on the next step', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    sdk.failOnce();

    await rejects(
      engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' }),
      (caught: unknown) => caught instanceof Error && caught.message === 'init shop failed',
    );
    await engine.next(shipping, sdk.puni, env, 'run.json');

    expect(sdk.calls).toEqual(['init shop@2', 'check@1']);
  });

  test('the state file holds the secret references of the env, never a value', async () => {
    const { engine, host } = open();
    const env = testEnv('/work', {
      secrets: { github: { provider: 'env', path: 'GITHUB_TOKEN' } },
    });
    await engine.start(shipping, fakeSdk().puni, {
      inputs: { name: 'shop' },
      env,
      state: 'run.json',
    });

    const text = host.nodes.get('/work/run.json');
    expect(typeof text === 'string' && JSON.parse(text)).toMatchObject({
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

  test('tasks that need each other in a cycle', async () => {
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
      refusal(/need each other in a cycle/u),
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

  test('a second run on an existing state file', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' });

    await rejects(
      engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' }),
      refusal(/exists; give a new path/u),
    );
  });

  test('a reply for a task that is not an agent task, or not yet ready', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    sdk.failOnce();
    await rejects(
      engine.start(shipping, sdk.puni, { inputs: { name: 'x' }, env, state: 'run.json' }),
      (caught: unknown) => caught instanceof Error,
    );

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

  test('a state file of another workflow, and one that is not a state', async () => {
    const { engine, env, host } = open();
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' });
    host.services.fileSystem().write('/work/junk.json', '{"version": 2}\n');

    await rejects(
      engine.next({ ...shipping, name: 'other' }, sdk, env, 'run.json'),
      refusal(/is a run of shipping, not other/u),
    );
    await rejects(
      engine.next(shipping, sdk, env, 'junk.json'),
      (caught: unknown) =>
        caught instanceof WorkflowStateFailed && /is not a version 1 state/u.test(caught.message),
    );
  });
});
