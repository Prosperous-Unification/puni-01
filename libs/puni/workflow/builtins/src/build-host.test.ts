import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import type { PuniPlannedLeaf } from '@puni-monorepo/shared-plan';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach, testEnv } from '@puni-monorepo/shared-testing';
import { createBuildHost, type PuniBuildHostRequirements, gateCommand } from './build-host';

const scratch = removeScratchDirectoriesAfterEach();

test.each(['install', 'run'] as const)(
  '[p20] the worktree gate reports failure when Bun is killed during %s',
  (phase) => {
    const directory = scratch.createDirectory('puni-worktree-gate-');
    writeFileSync(
      join(directory, 'bun'),
      `#!${process.execPath}
if (Bun.argv[2] === ${JSON.stringify(phase)}) process.kill(process.pid, 'SIGTERM');
`,
      { mode: 0o755 },
    );
    const child = Bun.spawnSync([process.execPath, ...gateCommand().slice(1)], {
      cwd: directory,
      env: { PATH: directory },
    });
    expect(child.exitCode).toBe(1);
  },
);

test('[p20] the build host passes historical PR proof through after resolving a new default branch', async () => {
  const proof = {
    pull: 'https://github.com/example/project/pull/447',
    head: 'puni/leaves/digest/020',
    receipt: {
      branch: 'original',
      commit: 'pushed',
      destination: 'git@github.com:example/project.git',
    },
  };
  const root = scratch.createDirectory('puni-pr-proof-');
  const env = testEnv(root, {
    run: { runId: 'run', workflow: 'build', startedAt: '2031-01-01T00:00:00Z' },
  });
  const calls: unknown[] = [];
  const host = createBuildHost({
    git: {
      baseBranch: () => Promise.resolve('new-default'),
      verifiedPullRequestMerge: (at: string, request: typeof proof) => {
        calls.push([at, request]);
        return Promise.resolve('merge');
      },
    },
    leafBuilds: (options: PuniLeafBuildOptions) => {
      expect(options.branch).toBe('new-default');
      return { deliveries: { find: () => options.verifiedPullRequestMerge(root, proof) } };
    },
  } as unknown as PuniBuildHostRequirements);
  const config = {
    configurable: { puniExecution: { holder: 'worker', dispatch: () => Promise.resolve() } },
    executionInfo: { checkpointId: 'checkpoint' },
  };
  await AsyncLocalStorageProviderSingleton.runWithConfig(config, async () => {
    const ports = await host.leaves(
      { plan: { mayMerge: true } } as Parameters<typeof host.leaves>[0],
      'digest',
      'journal',
      env,
      {} as Parameters<typeof host.leaves>[4],
    );
    expect(
      await ports.deliveries.find({ number: '020' } as PuniPlannedLeaf, {
        exhaustedReason: 'failure',
      }),
    ).toBe('merge');
  });
  expect(calls).toEqual([[root, proof]]);
});
