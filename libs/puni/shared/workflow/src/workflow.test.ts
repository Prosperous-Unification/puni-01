import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import type { Env } from '@puni-monorepo/shared-service';
import { closeAfterEach, memoryHost, testEnv } from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { RunSubject, TaskContext, WorkflowDefinition } from './contract';
import { blockTask, WorkflowRefused, WorkflowStateFailed } from './failures';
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
      .withServices({
        fileSystem: host.services.fileSystem,
        clock: host.services.clock,
        runStores: () => ({ open: () => Promise.reject(new Error('no run stores in this test')) }),
      })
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
      runId: expect.any(String) as string,
      status: 'needs_agent',
      tasks: [
        {
          task: 'review',
          attempt: 1,
          performer: 'agent',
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

  test('refuses a reply that misses its schema, and one its judge refuses, each ending its attempt failed', async () => {
    const { engine, env, state } = open();
    const sdk = fakeSdk();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' });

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
      tasks: [{ task: 'review', attempt: 3 }],
      refused: { task: 'review', reason: 'the verdict banned is not allowed' },
    });
    expect(state()).toMatchObject({
      outputs: { init: 'init shop', check: 'check' },
      attempts: {
        review: [
          {
            number: 1,
            outcome: 'failed',
            reason: expect.stringContaining('meet its schema') as string,
          },
          { number: 2, outcome: 'failed', reason: 'the verdict banned is not allowed' },
          { number: 3 },
        ],
      },
    });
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
      runId: expect.any(String) as string,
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
    expect(done).toEqual({
      runId: expect.any(String) as string,
      status: 'done',
      outputs: { count: 'three' },
    });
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
      runId: expect.any(String) as string,
      status: 'failed',
      task: 'init',
      attempt: 1,
      reason: 'init shop failed',
    });
    expect(state()).toMatchObject({
      attempts: { init: [{ number: 1, outcome: 'failed', reason: 'init shop failed' }] },
    });
    await engine.next(shipping, sdk.puni, env, 'run.json');

    expect(sdk.calls).toEqual(['init shop@2', 'check@1']);
    expect(state()).toMatchObject({
      attempts: {
        init: [
          { number: 1, outcome: 'failed' },
          { number: 2, outcome: 'succeeded' },
        ],
      },
    });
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
      runId: expect.any(String) as string,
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
    expect(done).toEqual({
      runId: expect.any(String) as string,
      status: 'done',
      outputs: { toString: 'ran', constructor: 'ok' },
    });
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
      version: 2,
      workflow: 'shipping',
      env: { secrets: { github: { provider: 'env', path: 'GITHUB_TOKEN' } } },
    });
  });
});

describe('the workflow engine keeps what a WBS needs of a run', () => {
  const at = '2031-04-05T23:30:00.000Z';
  const person = { kind: 'person', id: 'test' } as const;

  test('a run has an id, its subject, and when and by whom it started, and tasks see the id', async () => {
    const { engine, env, state } = open();
    const seen: unknown[] = [];
    const subject = {
      projectId: 'shop',
      projectRevision: 4,
      workPackageId: 'wp-1',
      workItemId: 'wi-7',
    };
    const tracing: WorkflowDefinition<Sdk> = {
      name: 'tracing',
      description: 'Record the run context.',
      inputs: {},
      tasks: { trace: { run: ({ env: called }) => Promise.resolve(seen.push(called.run)) } },
    };

    const answer = await engine.start(tracing, fakeSdk().puni, {
      inputs: {},
      env,
      state: 'run.json',
      subject,
    });

    const runId = answer.runId;
    expect(runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(seen).toEqual([{ runId, workflow: 'tracing', task: 'trace', attempt: 1 }]);
    expect(state()).toMatchObject({ runId, subject, startedAt: at, startedBy: person });
    expect(state()).toMatchObject({
      attempts: {
        trace: [{ number: 1, startedAt: at, endedAt: at, outcome: 'succeeded', actor: person }],
      },
    });
  });

  test('a subject without its ids, or with a revision that is not a whole number, is refused', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk().puni;
    const start = (subject: RunSubject) =>
      engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json', subject });

    await rejects(
      start({ projectId: '', projectRevision: 1, workPackageId: 'wp', workItemId: 'w' }),
      (caught: unknown) =>
        caught instanceof WorkflowRefused &&
        /needs a project id, a work package id and a work item id/u.test(caught.message),
    );
    await rejects(
      start({ projectId: 'p', projectRevision: 1.5, workPackageId: 'wp', workItemId: 'w' }),
      (caught: unknown) =>
        caught instanceof WorkflowRefused &&
        /revision 1.5 is not a whole number/u.test(caught.message),
    );
  });

  test('a task that blocks ends its attempt blocked, and the next step tries it again', async () => {
    const { engine, env } = open();
    let fixed = false;
    const gated: WorkflowDefinition<Sdk> = {
      name: 'gated',
      description: 'A check a person must clear.',
      inputs: {},
      tasks: {
        check: {
          step: { code: 'check', title: 'Check' },
          run: () => (fixed ? Promise.resolve('clean') : blockTask('the check found 2 findings')),
        },
      },
    };
    const sdk = fakeSdk().puni;

    const blocked = await engine.start(gated, sdk, { inputs: {}, env, state: 'run.json' });
    const reading = engine.report(gated, env, 'run.json').tasks[0]?.reading;
    fixed = true;
    const done = await engine.next(gated, sdk, env, 'run.json');

    expect(blocked).toMatchObject({
      status: 'blocked',
      task: 'check',
      attempt: 1,
      reason: 'the check found 2 findings',
    });
    expect(reading).toBe('blocked');
    expect(done).toMatchObject({ status: 'done', outputs: { check: 'clean' } });
    expect(engine.report(gated, env, 'run.json').tasks).toEqual([
      {
        task: 'check',
        step: { code: 'check', title: 'Check' },
        reading: 'done',
        attempts: [
          {
            number: 1,
            startedAt: at,
            endedAt: at,
            outcome: 'blocked',
            actor: person,
            endedBy: person,
            reason: 'the check found 2 findings',
          },
          {
            number: 2,
            startedAt: at,
            endedAt: at,
            outcome: 'succeeded',
            actor: person,
            endedBy: person,
          },
        ],
      },
    ]);
  });

  test('a blocked task thrown by another copy of puni is known by its tag', async () => {
    const { engine, env } = open();
    const foreign = Object.assign(new Error('a person must sign'), {
      _tag: 'puni/shared-workflow/TaskBlocked',
    });
    const signing: WorkflowDefinition<Sdk> = {
      name: 'signing',
      description: 'Wait for a signature.',
      inputs: {},
      tasks: { sign: { run: () => Promise.reject(foreign) } },
    };

    const answer = await engine.start(signing, fakeSdk().puni, {
      inputs: {},
      env,
      state: 'run.json',
    });

    expect(answer).toMatchObject({ status: 'blocked', task: 'sign', reason: 'a person must sign' });
  });

  test('a run task whose step stopped while it ran ends that attempt failed and runs again', async () => {
    const { engine, env, host, state } = open();
    const sdk = fakeSdk();
    await engine.start(shipping, sdk.puni, { inputs: { name: 'shop' }, env, state: 'run.json' });
    const halted = state() as {
      attempts: Record<string, unknown[]>;
      outputs: Record<string, unknown>;
    };
    const outputs = Object.fromEntries(
      Object.entries(halted.outputs).filter(([task]) => task !== 'check'),
    );
    host.services.fileSystem().write(
      '/work/run.json',
      JSON.stringify({
        ...halted,
        outputs,
        attempts: { ...halted.attempts, check: [{ number: 1, startedAt: at, actor: person }] },
      }),
    );

    await engine.next(shipping, sdk.puni, env, 'run.json');

    expect(state()).toMatchObject({
      attempts: {
        check: [
          { number: 1, outcome: 'failed', reason: 'the step running it stopped before it ended' },
          { number: 2, outcome: 'succeeded' },
        ],
      },
    });
  });

  test('each round of a task handed out again is its own attempt, numbered as the judge sees it', async () => {
    const { engine, env, state } = open();
    const judged: unknown[] = [];
    const counting: WorkflowDefinition<Sdk> = {
      name: 'counting',
      description: 'Ask twice.',
      inputs: {},
      tasks: {
        count: {
          agent: {
            performer: 'person',
            instructions: 'Give a number.',
            input: () => null,
            reply: {
              schema: { type: 'number' },
              judge: (reply, { env: called }) => {
                judged.push(called.run?.attempt);
                return Promise.resolve(
                  reply === 2
                    ? { kind: 'accepted', value: reply }
                    : { kind: 'again', input: { seen: reply } },
                );
              },
            },
          },
        },
      },
    };
    const sdk = fakeSdk().puni;
    const first = await engine.start(counting, sdk, { inputs: {}, env, state: 'run.json' });
    const second = await engine.submit(counting, sdk, env, {
      state: 'run.json',
      task: 'count',
      attempt: 1,
      reply: 1,
    });
    await rejects(
      engine.submit(counting, sdk, env, { state: 'run.json', task: 'count', attempt: 1, reply: 2 }),
      (caught: unknown) =>
        caught instanceof WorkflowRefused &&
        /attempt 1 of the task count, but attempt 2 is open; it is stale/u.test(caught.message),
    );
    await engine.submit(counting, sdk, env, {
      state: 'run.json',
      task: 'count',
      attempt: 2,
      reply: 2,
    });

    expect(first).toMatchObject({ tasks: [{ task: 'count', attempt: 1, performer: 'person' }] });
    expect(second).toMatchObject({ tasks: [{ attempt: 2, input: { seen: 1 } }] });
    expect(judged).toEqual([1, 2]);
    expect(state()).toMatchObject({
      attempts: { count: [{ outcome: 'continued' }, { outcome: 'succeeded' }] },
    });
  });

  test('a judge that throws ends the attempt failed and answers so, rather than escaping', async () => {
    const { engine, env } = open();
    const throwing: WorkflowDefinition<Sdk> = {
      name: 'throwing',
      description: 'A judge that breaks.',
      inputs: {},
      tasks: {
        ask: {
          agent: {
            instructions: 'Reply.',
            input: () => null,
            reply: { schema: {}, judge: () => Promise.reject(new Error('the journal is gone')) },
          },
        },
      },
    };
    const sdk = fakeSdk().puni;
    await engine.start(throwing, sdk, { inputs: {}, env, state: 'run.json' });

    const answer = await engine.submit(throwing, sdk, env, {
      state: 'run.json',
      task: 'ask',
      reply: 'x',
    });

    expect(answer).toMatchObject({
      status: 'failed',
      task: 'ask',
      attempt: 1,
      reason: 'the journal is gone',
    });
    expect(engine.report(throwing, env, 'run.json').tasks[0]?.reading).toBe('failed');
  });

  test('an attempt ended by a reply records who submitted it beside who started it', async () => {
    const { engine, state } = open();
    const actor = (id: string) => testEnv('/work', { actor: { kind: 'person', id } });
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, {
      inputs: { name: 'x' },
      env: actor('alice'),
      state: 'run.json',
    });

    await engine.submit(shipping, sdk, actor('bob'), {
      state: 'run.json',
      task: 'review',
      reply: { verdict: 'banned' },
    });
    await engine.submit(shipping, sdk, actor('carol'), {
      state: 'run.json',
      task: 'review',
      reply: { verdict: 'ok' },
    });

    expect(state()).toMatchObject({
      attempts: {
        review: [
          { actor: { id: 'alice' }, endedBy: { id: 'bob' }, outcome: 'failed' },
          { actor: { id: 'bob' }, endedBy: { id: 'carol' }, outcome: 'succeeded' },
        ],
      },
    });
  });

  test('a blocked run task waits for next: a reply to another task does not try it again', async () => {
    const { engine, env, state } = open();
    const sdk = fakeSdk().puni;
    const parallel: WorkflowDefinition<Sdk> = {
      name: 'parallel',
      description: 'A gate beside a loop.',
      inputs: {},
      tasks: {
        gate: { run: () => blockTask('a person must sign') },
        ask: {
          agent: {
            instructions: 'Reply.',
            input: () => null,
            reply: {
              schema: {},
              judge: () => Promise.resolve({ kind: 'again', input: null }),
            },
          },
        },
      },
    };
    await engine.start(parallel, sdk, { inputs: {}, env, state: 'run.json' });

    const replied = await engine.submit(parallel, sdk, env, {
      state: 'run.json',
      task: 'ask',
      reply: 1,
    });

    expect(replied).toMatchObject({ status: 'needs_agent', tasks: [{ task: 'ask', attempt: 2 }] });
    expect(state()).toMatchObject({ attempts: { gate: [{ outcome: 'blocked' }] } });
    expect(await engine.next(parallel, sdk, env, 'run.json')).toMatchObject({
      status: 'blocked',
      task: 'gate',
      attempt: 2,
    });
  });

  test('a run whose task moved to another step is refused, so attempts never change step', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk().puni;
    const stepped = (code: string): WorkflowDefinition<Sdk> => ({
      name: 'stepped',
      description: 'One step.',
      inputs: {},
      tasks: { a: { step: { code, title: code }, run: () => blockTask('wait') } },
    });
    await engine.start(stepped('dev'), sdk, { inputs: {}, env, state: 'run.json' });

    await rejects(
      engine.next(stepped('qa'), sdk, env, 'run.json'),
      (caught: unknown) =>
        caught instanceof WorkflowRefused &&
        /the steps they do since the run/u.test(caught.message),
    );
    throws(() => engine.report(stepped('qa'), env, 'run.json'), /the steps they do/u);
  });

  test('a task named __proto__ keeps its attempts across steps', async () => {
    const { engine, env } = open();
    const sdk = fakeSdk();
    sdk.failOnce();
    const odd: WorkflowDefinition<Sdk> = {
      name: 'odd',
      description: 'A task named as a prototype.',
      inputs: {},
      tasks: Object.defineProperty({}, '__proto__', {
        value: { run: ({ puni, env: called }: TaskContext<Sdk>) => puni.say('x', called) },
        enumerable: true,
      }),
    };
    await engine.start(odd, sdk.puni, { inputs: {}, env, state: 'run.json' });
    await engine.next(odd, sdk.puni, env, 'run.json');

    const attempts = engine.report(odd, env, 'run.json').tasks[0]?.attempts ?? [];
    expect(attempts.map((attempt) => attempt.outcome)).toEqual(['failed', 'succeeded']);
  });

  test('the report reads each task of a run in the description order, changing nothing', async () => {
    const { engine, env, state } = open();
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'shop' }, env, state: 'run.json' });
    const before = state();

    const report = engine.report(shipping, env, 'run.json');

    expect(report).toMatchObject({
      workflow: 'shipping',
      startedAt: at,
      startedBy: person,
      tasks: [
        { task: 'init', reading: 'done' },
        { task: 'check', reading: 'done' },
        { task: 'review', reading: 'in_progress', attempts: [{ number: 1, startedAt: at }] },
        { task: 'report', reading: 'waiting', attempts: [] },
      ],
    });
    expect(report.definitionDigest).toMatch(/^[0-9a-f]{64}$/u);
    expect(state()).toEqual(before);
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
      refusal(
        /changed its tasks, their needs or the steps they do since the run \/work\/run\.json started/u,
      ),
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
      '/work/v1.json': '{"version": 1}\n',
      '/work/v3.json': '{"version": 3}\n',
      '/work/graphless.json': JSON.stringify({ version: 2, runId: 'r', workflow: 'shipping' }),
      '/work/unordered.json': JSON.stringify({
        version: 2,
        runId: 'r',
        workflow: 'shipping',
        graph: 'g',
        definitionDigest: 'd',
        startedAt: 't',
        startedBy: { kind: 'person', id: 'p' },
        inputs: {},
        env: testEnv('/work'),
        outputs: {},
        again: {},
        attempts: {
          init: [
            { number: 1, startedAt: 't', actor: { kind: 'person', id: 'p' } },
            { number: 2, startedAt: 't', actor: { kind: 'person', id: 'p' } },
          ],
        },
      }),
    });
    const sdk = fakeSdk().puni;
    await engine.start(shipping, sdk, { inputs: { name: 'x' }, env, state: 'run.json' });

    await rejects(
      engine.next({ ...shipping, name: 'other' }, sdk, env, 'run.json'),
      refusal(/is a run of shipping, not other/u),
    );
    for (const [file, problem] of [
      ['v1.json', /is a run of an earlier puni, version 1; finish it with that puni/u],
      ['v3.json', /is not a version 2 state/u],
      ['graphless.json', /has no graph digest/u],
      ['unordered.json', /numbered from 1, only the last open/u],
      ['gone.json', /cannot read the workflow state \/work\/gone\.json/u],
    ] as const) {
      await rejects(
        engine.next(shipping, sdk, env, file),
        (caught: unknown) => caught instanceof WorkflowStateFailed && problem.test(caught.message),
      );
    }
  });
});
