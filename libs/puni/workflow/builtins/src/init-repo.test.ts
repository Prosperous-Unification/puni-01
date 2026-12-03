import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeAfterEach,
  hostFileSystem,
  hostRunStores,
  manualTimers,
  noCheckouts,
  performingProviders,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { workflowModule } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { initRepo, type InitRepoSdk } from './init-repo';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A stand-in SDK recording each call's path and workspace, its check finding `findings`. */
function fakeSdk(findings: readonly unknown[] = []) {
  const calls: string[] = [];
  const puni: InitRepoSdk = {
    burokrat: {
      repo: {
        init: ({ input, env }) => {
          calls.push(`repo init ${input.name}/${input.owner ?? '-'} at ${env.workspace.root}`);
          return Promise.resolve({
            output: {
              state: { root: env.workspace.root, url: `https://github.com/o/${input.name}` },
              records: {
                root: `${env.workspace.root}-records`,
                url: `https://github.com/o/${input.name}-records`,
              },
            },
          });
        },
      },
      skills: {
        install: ({ env }) => {
          calls.push(`skills install at ${env.workspace.root}`);
          return Promise.resolve({ output: { created: ['.claude/skills/puni-plan/SKILL.md'] } });
        },
      },
      check: ({ env }) => {
        calls.push(`check at ${env.workspace.root}`);
        return Promise.resolve({ output: { summary: 'system-state, 33 rules', findings } });
      },
    },
  };
  return { puni, calls };
}

/** The LangGraph engine, and the empty `shop` directory a run starts in, its store beside it. */
function openEngine() {
  const root = mkdtempSync(join(tmpdir(), 'puni-init-repo-'));
  roots.push(root);
  const shop = join(root, 'shop');
  mkdirSync(shop);
  const engine = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({
        fileSystem: hostFileSystem,
        clock: () => ({ now: () => new Date(Date.UTC(2031, 0, 1)) }),
        runStores: hostRunStores,
        timers: () => manualTimers().timers,
        ...performingProviders(),
        checkoutRegistry: noCheckouts,
      })
      .buildContainer(),
  ).resolve('graphWorkflowEngine');
  return { engine, shop };
}

describe('init-repo', () => {
  test('inits, installs the skills, then checks, all in the workspace, to done', async () => {
    const { puni, calls } = fakeSdk();

    const { engine, shop } = openEngine();

    const answer = await engine.start(initRepo, puni, {
      inputs: { name: 'shop' },
      env: testEnv(shop),
      state: '../init.sqlite',
    });

    expect(calls).toEqual([
      `repo init shop/- at ${shop}`,
      `skills install at ${shop}`,
      `check at ${shop}`,
    ]);
    expect(answer).toEqual({
      runId: expect.any(String) as string,
      status: 'done',
      outputs: {
        repositories: {
          state: 'https://github.com/o/shop',
          records: 'https://github.com/o/shop-records',
        },
        installedSkills: ['.claude/skills/puni-plan/SKILL.md'],
        checkSummary: 'system-state, 33 rules',
      },
    });
  });

  test('a check with findings blocks the run for a person to fix, naming its summary', async () => {
    const { puni } = fakeSdk([{ rule: 'x' }, { rule: 'y' }]);

    const { engine, shop } = openEngine();

    const answer = await engine.start(initRepo, puni, {
      inputs: { name: 'shop', owner: 'acme' },
      env: testEnv(shop),
      state: '../init.sqlite',
    });

    expect(answer).toEqual({
      runId: expect.any(String) as string,
      status: 'blocked',
      task: 'check',
      attempt: 1,
      reason: 'the check found findings: system-state, 33 rules, 2 findings',
    });
  });
});
