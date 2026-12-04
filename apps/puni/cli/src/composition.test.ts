import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { closeAfterEach, memoryHost } from '@puni-monorepo/shared-testing';
import { type Env, EnvOutsideCall } from '@puni-monorepo/shared-service';
import { createPuniContainer } from './composition';
import { type PuniHost, puniCommands, runPuni } from './main';

const exportedKeys = [
  'agentAdapters',
  'ambientEnvironment',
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
  'dashOpsServices',
  'dashResourcesServices',
  'dashRunServices',
  'fileSystem',
  'git',
  'graphWorkflowEngine',
  'hostConfiguration',
  'latestRules',
  'navigatorInspectionRunServices',
  'navigatorInspectionServices',
  'navigatorIntentRunServices',
  'navigatorIntentServices',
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
  'sourceReaders',
  'timers',
  'typescriptSourceReaders',
  'wbsPlans',
  'workflowCatalog',
  'workflowModules',
  'workflowRepositoryWorkflows',
  'workflowRunLocator',
  'workflowRunServices',
  'workingTreeDigest',
] as const;

const track = closeAfterEach();

async function runIn(host: PuniHost, cwd: string, args: readonly string[]) {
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

describe('the services of the leaves', () => {
  test('every leaf has one, named by its command path, and so does what only workflows call', async () => {
    const container = track(createPuniContainer());
    const call = container.createChildContainer(['serviceEnv'], {
      serviceEnv: (): Env => ({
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
      expect(Object.keys(services).sort()).toEqual(
        [...Object.keys(puniCommands), ...uncommanded].sort(),
      );
      for (const [path, name] of named) expect(name).toBe(path);
    } finally {
      await call.close();
    }
  });
});

describe('the puni container', () => {
  test('resolves every exported key in a call, which are exactly these', async () => {
    const container = track(createPuniContainer());
    const listed = container
      .graphSnapshot()
      .bindings.flatMap((binding) => binding.serviceKeys)
      .filter((key) => typeof key === 'string')
      .sort();
    expect(listed).toEqual([...exportedKeys]);
    const call = container.createChildContainer(['serviceEnv'], {
      serviceEnv: (): Env => ({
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
    const puniHost: PuniHost = {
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
    const puniHost: PuniHost = {
      openCall: (env) => container.createChildContainer(['serviceEnv'], { serviceEnv: () => env }),
      clock: container.resolve('clock'),
      puniVersion: '0.0.0',
    };
    await rejects(runIn(puniHost, '/work', ['burokrat', 'check']), (caught) => caught === failure);
  });
});
