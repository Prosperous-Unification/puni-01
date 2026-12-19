import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { closeAfterEach, createMemoryHost } from '@puni-monorepo/shared-testing';
import { type PuniServiceCallEnv, PuniEnvOutsideCall } from '@puni-monorepo/shared-service';
import type { PuniGraphWorkflowEngine } from '@puni-monorepo/shared-workflow';
import type { PuniTestRuns } from '@puni-monorepo/shared-ports';
import { createPuniContainer, type PuniContainer, puniHostOf } from './composition';
import { type PuniCliServiceHost, puniCommandBindings, runPuni } from './main';

const exportedKeys = [
  'agentAdapters',
  'ambientEnvironment',
  'attachedSessions',
  'authCredentialFiles',
  'authDeviceClient',
  'authKeyFiles',
  'authPrompt',
  'bunShims',
  'burokratAdrServices',
  'burokratAssessServices',
  'burokratCandidateServices',
  'burokratCheckServices',
  'burokratRecordServices',
  'burokratRepoServices',
  'burokratReviewServices',
  'burokratSkillsServices',
  'burokratWikiServices',
  'checkoutFiles',
  'checkoutProjectScope',
  'checkoutRegistry',
  'clock',
  'commandCatalog',
  'dashAuthServices',
  'dashCiServices',
  'dashOpsConvergeHost',
  'dashOpsServices',
  'dashResourcesServices',
  'dashRunServices',
  'dashUiServices',
  'fileSystem',
  'git',
  'graphWorkflowEngine',
  'heavyAdmission',
  'hostConfiguration',
  'hostState',
  'ids',
  'latestRules',
  'migrateSettings',
  'navigatorIdeaServices',
  'navigatorPlanRunServices',
  'navigatorPlanServices',
  'navigatorPlanningServices',
  'navigatorResearchServices',
  'nxProjectSource',
  'performanceLog',
  'planningSettings',
  'processRunner',
  'processStopper',
  'programSource',
  'projectSources',
  'puniServices',
  'recordFiling',
  'recordsCatalog',
  'recordsCheck',
  'remoteRecords',
  'reviewTemplates',
  'roundSlots',
  'runSandboxes',
  'runStores',
  'secretProviders',
  'serviceEnv',
  'serviceSecrets',
  'settingsAtRef',
  'sourceReaders',
  'testRuns',
  'testServiceHost',
  'testServicesNamespace',
  'timers',
  'tomlParser',
  'traceSender',
  'typescriptSourceReaders',
  'wbsPlans',
  'workflowCatalog',
  'workflowDeclarations',
  'workflowModules',
  'workflowRepositoryWorkflows',
  'workflowRunLocator',
  'workflowRunServices',
  'workingTreeDigest',
] as const;

const track = closeAfterEach();

async function runIn(host: PuniCliServiceHost, cwd: string, args: readonly string[]) {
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
    host,
  );
  return { code, stdout, stderr };
}

describe('[p10] the services of the commands', () => {
  test('every command has one, named by its path, and so does what only workflows call', async () => {
    const container = track(createPuniContainer());
    const call = container.createChildContainer(['serviceEnv'], {
      serviceEnv: (): PuniServiceCallEnv => ({
        host: { id: 'local', platform: 'linux', labels: {} },
        workspace: { root: '/work' },
        actor: { kind: 'person', id: 'local' },
        secrets: {},
      }),
    });
    try {
      const services = call.resolve('puniServices');
      const named = Object.entries(services).map(([path, { name }]) => [path, name]);
      const uncommanded = [
        ...['current', 'file', 'check', 'publish'].map((name) => `burokrat record ${name}`),
        ...['plan judge', 'planning look', 'planning pin plan'].map((name) => `navigator ${name}`),
      ];
      expect(Object.keys(services).sort()).toEqual(
        [...Object.keys(puniCommandBindings), ...uncommanded].sort(),
      );
      for (const [path, name] of named) expect(name).toBe(path);
    } finally {
      await call.close();
    }
  });
});

describe('[p10] the puni container', () => {
  test('resolves every exported key in a call, which are exactly these', async () => {
    const container = track(createPuniContainer());
    const listed = container
      .graphSnapshot()
      .bindings.flatMap((binding) => binding.serviceKeys)
      .filter((key) => typeof key === 'string')
      .sort();
    expect(listed).toEqual([...exportedKeys]);
    const call = container.createChildContainer(['serviceEnv'], {
      serviceEnv: (): PuniServiceCallEnv => ({
        host: { id: 'local', platform: 'linux', labels: {} },
        workspace: { root: '/work' },
        actor: { kind: 'person', id: 'local' },
        secrets: {},
      }),
    });
    try {
      for (const key of exportedKeys) expect(call.resolve(key)).toBeDefined();
    } finally {
      await call.close();
    }
  });

  test('holds an env and its secrets only in a call container, which shares the host services', async () => {
    const container = track(createPuniContainer());
    const env: PuniServiceCallEnv = {
      host: { id: 'laptop', platform: 'linux', labels: {} },
      workspace: { root: '/work' },
      actor: { kind: 'person', id: 'owner' },
      secrets: {},
    };
    throws(() => container.resolve('serviceEnv'), PuniEnvOutsideCall);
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
    const host = createMemoryHost({ '/work/notes.md': 'no registry here' });
    const container = track(
      track(createPuniContainer()).createIndependentContainer(
        ['fileSystem', 'git', 'processRunner', 'clock'],
        host.providers,
      ),
    );
    const puniHost: PuniCliServiceHost = {
      openCall: (env) => container.createChildContainer(['serviceEnv'], { serviceEnv: () => env }),
      clock: container.resolve('clock'),
      puniVersion: '0.0.0',
    };
    expect(await runIn(puniHost, '/work', ['burokrat', 'check'])).toEqual({
      code: 1,
      stdout:
        'repository.root .: no puni.json in /work or any directory above it; run puni from the system-state repository, which holds puni.json; fix: run puni from the system-state repository or a directory in it\nfail: no repository, 1 finding.\n',
      stderr: '',
    });
  });

  test('an unexpected failure inside a command propagates unchanged', async () => {
    const failure = new Error('disk on fire');
    const host = createMemoryHost({ '/work/puni.json': '{}' });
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
    const puniHost: PuniCliServiceHost = {
      openCall: (env) => container.createChildContainer(['serviceEnv'], { serviceEnv: () => env }),
      clock: container.resolve('clock'),
      puniVersion: '0.0.0',
    };
    await rejects(runIn(puniHost, '/work', ['burokrat', 'check']), (caught) => caught === failure);
  });

  test("the review workflow is given the host's test runs", async () => {
    const testRuns = {} as PuniTestRuns;
    const given: unknown[] = [];
    const recording = {
      start: (workflow: { readonly name: string }, sdk: unknown) => {
        if (workflow.name === 'review') given.push(sdk);
        return Promise.reject(new Error('this engine only records what it is given'));
      },
    } as unknown as PuniGraphWorkflowEngine;
    const container = track(
      track(createPuniContainer()).createIndependentContainer(
        ['testRuns', 'graphWorkflowEngine', 'workflowRepositoryWorkflows'],
        {
          testRuns: DiBag.providerWithLifetime({
            provider: () => testRuns,
            lifetime: 'singleton:one-per-container-tree',
          }),
          graphWorkflowEngine: () => recording,
          workflowRepositoryWorkflows: () => ({ load: () => [] }),
        },
      ),
    );
    const env: PuniServiceCallEnv = {
      host: { id: 'local', platform: 'linux', labels: {} },
      workspace: { root: '/work' },
      actor: { kind: 'person', id: 'local' },
      secrets: {},
    };
    // Replacing services changes the container's type, not what puniHostOf resolves from it.
    const call = puniHostOf(container as unknown as PuniContainer).openCall(env);
    try {
      const review = (await call.resolve('workflowCatalog').list(env)).find(
        ({ name }) => name === 'review',
      );
      await rejects(
        review?.start({ inputs: {}, env, state: '/work/run.json' }) ?? Promise.resolve(),
        {
          message: 'this engine only records what it is given',
        },
      );
      const [sdk, ...more] = given as readonly { readonly testRuns: unknown }[];
      expect(more).toEqual([]);
      expect(sdk?.testRuns).toBe(testRuns);
    } finally {
      await call.close();
    }
  });
});
