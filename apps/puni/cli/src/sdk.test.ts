import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Env } from '@puni-monorepo/shared-service';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import cliPackage from '../package.json' with { type: 'json' };
import { puniCommands } from './main';
import { openPuniSdk } from './composition';
import type { PuniSdk } from './sdk';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let sdk: { readonly puni: PuniSdk; close(): Promise<void> };

beforeAll(() => {
  sdk = openPuniSdk();
});

afterAll(async () => {
  await sdk.close();
});

function envAt(root: string): Env {
  return {
    host: { id: 'test', platform: process.platform, labels: {} },
    workspace: { root },
    actor: { kind: 'agent', id: 'sdk-test' },
    secrets: {},
  };
}

/** The path of every function in `tree`, its keys joined by spaces. */
function listPaths(tree: object, prefix: readonly string[] = []): string[] {
  return Object.entries(tree).flatMap(([key, value]: [string, unknown]) =>
    typeof value === 'function'
      ? [[...prefix, key].join(' ')]
      : typeof value === 'object' && value !== null
        ? listPaths(value, [...prefix, key])
        : [],
  );
}

describe('the puni SDK', () => {
  test('has one function for every leaf command, at its command path, and those only workflows call', () => {
    const uncommanded = [
      ...['current', 'input', 'claims', 'file', 'check', 'publish'].map(
        (name) => `burokrat record ${name}`,
      ),
      ...[
        'inspection answers',
        'inspection close',
        'inspection pin',
        'inspection start',
        'intent start',
        'plan judge',
        'plan start',
        'planning look',
      ].map((name) => `navigator ${name}`),
      ...['inspect', 'intent', 'plan'].map((name) => `navigator planning pin ${name}`),
    ];
    expect(listPaths(sdk.puni).sort()).toEqual(
      [...Object.keys(puniCommands), ...uncommanded].sort(),
    );
  });

  test('burokrat.repo.init creates the pair in the env workspace and answers it with meta', async () => {
    const parent = scratchDirectories.createDirectory('puni-sdk-');
    const state = join(parent, 'shop');
    mkdirSync(state);
    const env = {
      ...envAt(state),
      run: {
        runId: 'run-1',
        workflow: 'init-repo',
        startedAt: '2031-01-01T00:00:00.000Z',
        task: 'init',
        attempt: 1,
      },
    };

    const { output, meta } = await sdk.puni.burokrat.repo.init({
      input: { name: 'shop', owner: 'acme' },
      env,
    });

    expect(output).toMatchObject({
      state: { root: state, url: 'https://github.com/acme/shop' },
      records: { root: join(parent, 'shop-records'), url: 'https://github.com/acme/shop-records' },
    });
    expect(['puni.json', 'AGENTS.md'].every((name) => existsSync(join(state, name)))).toBe(true);
    expect(meta).toMatchObject({
      service: 'burokrat repo init',
      puniVersion: cliPackage.version,
      host: 'test',
      run: env.run,
    });
    expect(Date.parse(meta.finishedAt)).toBeGreaterThanOrEqual(Date.parse(meta.startedAt));
  });

  test("a service's failure is thrown as its named exception, naming where it looked", async () => {
    const outside = scratchDirectories.createDirectory('puni-sdk-outside-');

    await rejects(
      sdk.puni.burokrat.review.next({ input: { state: 'missing.json' }, env: envAt(outside) }),
      (caught: unknown) =>
        caught instanceof Error &&
        caught.name === 'puni/shared-checkout/RegistryMissing' &&
        caught.message.startsWith('no puni.json in ') &&
        caught.message.includes(basename(outside)),
    );
  });
});
