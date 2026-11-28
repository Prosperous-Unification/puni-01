import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { closeAfterEach, memoryHost } from '@puni-monorepo/shared-testing';
import { type Env, EnvOutsideCall } from '@puni-monorepo/shared-service';
import { createPuniContainer } from './composition';
import { type OpenCall, runPuni } from './main';

const exportedKeys = [
  'burokratAdrAddCommand',
  'burokratAssessOutcomesCommand',
  'burokratAssessTemplatesCommand',
  'burokratCheckCommand',
  'burokratRepoInitCommand',
  'burokratRepoUpgradeCommand',
  'burokratReviewFileCommand',
  'burokratReviewNextCommand',
  'burokratReviewStartCommand',
  'burokratReviewSubmitCommand',
  'burokratSkillsInstallCommand',
  'burokratWikiMapCommand',
  'checkoutFiles',
  'checkoutProjectScope',
  'checkoutRegistry',
  'clock',
  'commandCatalog',
  'dashOpsK3sCommand',
  'dashOpsSshCommand',
  'dashResourcesCreateCommand',
  'dashResourcesExecCommand',
  'dashResourcesListCommand',
  'dashResourcesRemoveCommand',
  'dashRunLogCommand',
  'fileSystem',
  'git',
  'latestRules',
  'navigatorPlanAddCommand',
  'navigatorResearchAddCommand',
  'nxProjectSource',
  'processRunner',
  'programSource',
  'projectSources',
  'recordFiling',
  'recordsCatalog',
  'reviewTemplates',
  'secretProviders',
  'serviceEnv',
  'serviceSecrets',
  'sourceReaders',
  'typescriptSourceReaders',
  'workingTreeDigest',
] as const;

const track = closeAfterEach();

async function runIn(openCall: OpenCall, cwd: string, args: readonly string[]) {
  let stdout = '';
  let stderr = '';
  const code = await runPuni(
    args,
    {
      cwd,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    openCall,
  );
  return { code, stdout, stderr };
}

describe('the puni container', () => {
  test('resolves every exported key, which are exactly these', () => {
    const container = track(createPuniContainer());
    const listed = container
      .graphSnapshot()
      .bindings.flatMap((binding) => binding.serviceKeys)
      .filter((key) => typeof key === 'string')
      .sort();
    expect(listed).toEqual([...exportedKeys]);
    for (const key of exportedKeys) {
      if (key !== 'serviceEnv' && key !== 'serviceSecrets') {
        expect(container.resolve(key)).toBeDefined();
      }
    }
  });

  test('holds an env and its secrets only in a call container, which shares the host services', async () => {
    const container = track(createPuniContainer());
    const env: Env = {
      host: { id: 'laptop', platform: 'linux', labels: {} },
      workspace: { root: '/work' },
      actor: { kind: 'person', id: 'owner' },
      secrets: {},
    };
    throws(() => container.resolve('serviceEnv'), EnvOutsideCall);
    const call = container.createChildContainer(['serviceEnv'], { serviceEnv: () => env });
    try {
      expect(call.resolve('serviceEnv')).toBe(env);
      expect(call.resolve('fileSystem')).toBe(container.resolve('fileSystem'));
      expect(call.resolve('secretProviders').map((provider) => provider.name)).toEqual(['env']);
      expect(call.resolve('serviceSecrets')).toBeDefined();
    } finally {
      await call.close();
    }
  });

  test('runs a command over a memory host put in place of the machine', async () => {
    const host = memoryHost({ '/work/notes.md': 'no registry here' });
    const container = track(
      track(createPuniContainer()).createIndependentContainer(
        ['fileSystem', 'git', 'processRunner', 'clock'],
        host.providers,
      ),
    );
    const openCall: OpenCall = (env) =>
      container.createChildContainer(['serviceEnv'], { serviceEnv: () => env });
    expect(await runIn(openCall, '/work', ['burokrat', 'check'])).toEqual({
      code: 1,
      stdout:
        'repository.root .: no puni.json in /work or any directory above it; run puni from the system-state repository, which holds puni.json; fix: run puni from the system-state repository or a directory in it\nfail: no repository, 1 finding.\n',
      stderr: '',
    });
  });

  test('an unexpected failure inside a command propagates unchanged', async () => {
    const failure = new Error('disk on fire');
    const host = memoryHost({ '/work/puni.json': '{}' });
    const container = track(
      track(createPuniContainer()).createIndependentContainer(['fileSystem'], {
        fileSystem: DiBag.providerWithLifetime({
          provider: () => ({
            ...host.services.fileSystem(),
            stat: () => {
              throw failure;
            },
          }),
          lifetime: 'singleton:one-per-container-tree',
        }),
      }),
    );
    const openCall: OpenCall = (env) =>
      container.createChildContainer(['serviceEnv'], { serviceEnv: () => env });
    await rejects(runIn(openCall, '/work', ['burokrat', 'check']), (caught) => caught === failure);
  });
});
