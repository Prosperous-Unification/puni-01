import { describe, expect, test } from 'bun:test';
import { closeAfterEach, memoryHost, testEnv } from '@puni-monorepo/shared-testing';
import { workflowModule } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { initRepo, type InitRepoSdk } from './init-repo';

const track = closeAfterEach();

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

function openEngine() {
  const host = memoryHost({ '/w': { directory: true }, '/w/shop': { directory: true } });
  return track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({ fileSystem: host.services.fileSystem })
      .buildContainer(),
  ).resolve('workflowEngine');
}

describe('init-repo', () => {
  test('inits, installs the skills, then checks, all in the workspace, to done', async () => {
    const { puni, calls } = fakeSdk();

    const answer = await openEngine().start(initRepo, puni, {
      inputs: { name: 'shop' },
      env: testEnv('/w/shop'),
      state: '../init.json',
    });

    expect(calls).toEqual([
      'repo init shop/- at /w/shop',
      'skills install at /w/shop',
      'check at /w/shop',
    ]);
    expect(answer).toEqual({
      status: 'done',
      outputs: {
        init: { state: 'https://github.com/o/shop', records: 'https://github.com/o/shop-records' },
        skills: { installed: ['.claude/skills/puni-plan/SKILL.md'] },
        check: { summary: 'system-state, 33 rules' },
      },
    });
  });

  test('a check with findings fails the run, naming its summary', async () => {
    const { puni } = fakeSdk([{ rule: 'x' }, { rule: 'y' }]);

    const answer = await openEngine().start(initRepo, puni, {
      inputs: { name: 'shop', owner: 'acme' },
      env: testEnv('/w/shop'),
      state: '../init.json',
    });

    expect(answer).toEqual({
      status: 'failed',
      task: 'check',
      attempt: 1,
      reason: 'the check failed: system-state, 33 rules, 2 findings',
    });
  });
});
