import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { type PuniServiceCallEnv, parseEnv } from './env';
import { PuniEnvOutsideCall } from './failures';
import {
  callService,
  envOutsideCall,
  type PuniService,
  type PuniServiceHost,
  serviceOf,
} from './service';
import { PuniCallCloseFailed } from './failures';

/** A container as untyped code sees it. */
interface LooseContainer {
  createChildContainer(keys: string[], providers: object): { resolve(key: string): unknown };
}

const instants = ['2026-11-28T10:00:00.000Z', '2026-11-28T10:00:01.000Z'];

function envAt(root: string, run?: PuniServiceCallEnv['run']): PuniServiceCallEnv {
  return {
    host: { id: 'laptop', platform: 'linux', labels: {} },
    workspace: { root },
    actor: { kind: 'person', id: 'owner' },
    secrets: { github: { provider: 'env', path: 'GITHUB_TOKEN' } },
    run,
  };
}

/** A graph whose `workspaceRoot` service reads the call's env and records when it is disposed. */
function buildHost(behaviour: (root: string) => Promise<{ output: { root: string } }>) {
  const disposed: string[] = [];
  let tick = 0;
  const graph = DiBag.createBuilder()
    .withServices({
      clock: DiBag.providerWithLifetime({
        provider: () => ({ now: () => new Date(instants[tick++ % instants.length] ?? '') }),
        lifetime: 'singleton:one-per-container-tree',
      }),
      serviceEnv: DiBag.providerWithLifetime({
        provider: envOutsideCall,
        lifetime: 'scoped:one-per-container',
      }),
    })
    .withServices({
      workspaceRoot: DiBag.providerWithLifetime({
        provider: DiBag.providerWithDisposal({
          provider: ({ serviceEnv }: { serviceEnv: PuniServiceCallEnv }) => ({
            root: serviceEnv.workspace.root,
          }),
          disposeService: ({ root }) => {
            disposed.push(root);
          },
        }),
        lifetime: 'scoped:one-per-container',
      }),
    })
    .withServices({
      echo: ({
        workspaceRoot,
      }: {
        workspaceRoot: { root: string };
      }): PuniService<null, { root: string }> => ({
        name: 'test echo',
        run: () => behaviour(workspaceRoot.root),
      }),
    })
    .buildContainer();
  const host: PuniServiceHost<{ echo: PuniService<null, { root: string }> }> = {
    openCall: (env) => graph.createChildContainer(['serviceEnv'], { serviceEnv: () => env }),
    clock: graph.resolve('clock'),
    puniVersion: '0.1.0',
  };
  return { host, graph, disposed };
}

describe('[p10] [smoke] callService', () => {
  test('answers with the output and the meta of the call', async () => {
    const { host } = buildHost((root) => Promise.resolve({ output: { root } }));
    const run = {
      runId: 'run-1',
      workflow: 'init-repo',
      startedAt: '2031-01-01T00:00:00.000Z',
      state: '/work/run.sqlite',
      task: 'init',
      attempt: 1,
    };

    const answer = await callService(host, (call) => call.resolve('echo'), {
      input: null,
      env: envAt('/work/a', run),
    });

    expect(answer).toEqual({
      output: { root: '/work/a' },
      meta: {
        service: 'test echo',
        puniVersion: '0.1.0',
        startedAt: '2026-11-28T10:00:00.000Z',
        finishedAt: '2026-11-28T10:00:01.000Z',
        host: 'laptop',
        run,
      },
    });
  });

  test('leaves run out of the meta of a call that runs for no workflow', async () => {
    const { host } = buildHost((root) => Promise.resolve({ output: { root } }));

    const { meta } = await callService(host, (call) => call.resolve('echo'), {
      input: null,
      env: envAt('/work/a'),
    });

    expect('run' in meta).toBe(false);
  });

  test('gives each call its own env and disposes what the call acquired when it ends', async () => {
    const { host, disposed } = buildHost((root) => Promise.resolve({ output: { root } }));

    const first = await callService(host, (call) => call.resolve('echo'), {
      input: null,
      env: envAt('/work/a'),
    });
    expect(disposed).toEqual(['/work/a']);
    const second = await callService(host, (call) => call.resolve('echo'), {
      input: null,
      env: envAt('/work/b'),
    });

    expect([first.output.root, second.output.root]).toEqual(['/work/a', '/work/b']);
    expect(disposed).toEqual(['/work/a', '/work/b']);
  });

  test('closes the call and rethrows when the service fails', async () => {
    const failure = new Error('refused');
    const { host, disposed } = buildHost(() => Promise.reject(failure));

    await rejects(
      callService(host, (call) => call.resolve('echo'), { input: null, env: envAt('/work/a') }),
      (caught) => caught === failure,
    );

    expect(disposed).toEqual(['/work/a']);
  });

  test('throws both failures when the service fails and the call then does not close', async () => {
    const failure = new Error('refused');
    const closeFailure = new Error('stuck');
    const service: PuniService<null, null> = {
      name: 'test fail',
      run: () => Promise.reject(failure),
    };
    const host: PuniServiceHost<{ fail: PuniService<null, null> }> = {
      openCall: () => ({ resolve: () => service, close: () => Promise.reject(closeFailure) }),
      clock: { now: () => new Date(instants[0] ?? '') },
      puniVersion: '0.1.0',
    };

    await rejects(
      callService(host, (call) => call.resolve('fail'), { input: null, env: envAt('/work/a') }),
      (caught) =>
        caught instanceof PuniCallCloseFailed &&
        caught.cause instanceof AggregateError &&
        caught.cause.errors[0] === failure &&
        caught.cause.errors[1] === closeFailure,
    );
  });

  test('refuses the env outside a call', () => {
    const { graph } = buildHost((root) => Promise.resolve({ output: { root } }));

    throws(() => graph.resolve('serviceEnv'), PuniEnvOutsideCall);
  });
});

describe('[p20] the env lifetime', () => {
  test('a singleton that depends on the env is refused when it resolves', () => {
    const builder = DiBag.createBuilder()
      .withServices({
        serviceEnv: DiBag.providerWithLifetime({
          provider: envOutsideCall,
          lifetime: 'scoped:one-per-container',
        }),
      })
      .withServices({
        leaky: DiBag.providerWithLifetime({
          provider: ({ serviceEnv }: { serviceEnv: PuniServiceCallEnv }) =>
            serviceEnv.workspace.root,
          lifetime: 'singleton:one-per-container-tree',
        }),
      });
    // @ts-expect-error The compiler refuses a singleton that captures the scoped env.
    builder.buildContainer();
    // The cast is the untyped code the runtime check is for.
    const graph = (builder as unknown as { buildContainer(): LooseContainer }).buildContainer();
    const call = graph.createChildContainer(['serviceEnv'], { serviceEnv: () => envAt('/work/a') });

    throws(() => call.resolve('leaky'), /DI_BAG_LIFETIME_DEPENDENCY/u);
  });
});

describe('[p20] serviceOf', () => {
  test('serviceOf runs its work from the workspace root of the call', async () => {
    const service = serviceOf('test root', (root: string, input: { readonly name: string }) => ({
      at: `${root}/${input.name}`,
    }));

    const answer = await service.run({ input: { name: 'shop' }, env: envAt('/work') });

    expect([service.name, answer]).toEqual(['test root', { output: { at: '/work/shop' } }]);
  });
});

describe('[p20] parseEnv', () => {
  test('reads back every field of a full env, and refuses one with a part of the wrong kind', () => {
    const full: PuniServiceCallEnv = {
      host: { id: 'runner-3', platform: 'linux', labels: { pool: 'ci' } },
      workspace: { root: '/work' },
      actor: { kind: 'worker', id: 'w-1' },
      secrets: {
        github: { provider: 'env', path: 'GITHUB_TOKEN' },
        database: { provider: 'openbao', path: 'kv/db', field: 'password', version: 3 },
      },
      run: {
        runId: 'run-1',
        workflow: 'init-repo',
        startedAt: '2031-01-01T00:00:00.000Z',
        definitionDigest: 'a'.repeat(64),
        startCommit: 'b'.repeat(40),
        subject: {
          projectId: 'p-1',
          projectRevision: 3,
          workPackageId: 'wp-1',
          workItemId: 'wi-1',
        },
        state: '/work/run.sqlite',
        task: 'init',
        attempt: 2,
        executionKey: 'task-key-1',
      },
    };

    expect(parseEnv(JSON.parse(JSON.stringify(full)))).toEqual(full);
    expect(parseEnv({ ...full, actor: { kind: 'robot', id: 'x' } })).toBeUndefined();
    expect(parseEnv({ ...full, secrets: { github: { provider: 'env' } } })).toBeUndefined();
  });

  test('reads a run without its task, and refuses one without its start or with a part of the wrong kind', () => {
    const run = { runId: 'run-1', workflow: 'init-repo', startedAt: '2031-01-01T00:00:00.000Z' };
    const env = (parts: object) => ({ ...envAt('/work'), run: { ...run, ...parts } });

    expect(parseEnv(env({}))?.run).toEqual(run);
    for (const wrong of [
      { startedAt: undefined },
      { startedAt: 1 },
      { state: 1 },
      { task: 1 },
      { attempt: '2' },
      { executionKey: 1 },
      { definitionDigest: 1 },
      { startCommit: 1 },
      { subject: 'wi-1' },
      {
        subject: { projectId: 'p-1', projectRevision: '3', workPackageId: 'wp', workItemId: 'wi' },
      },
    ])
      expect(parseEnv(env(wrong))).toBeUndefined();
  });
});
