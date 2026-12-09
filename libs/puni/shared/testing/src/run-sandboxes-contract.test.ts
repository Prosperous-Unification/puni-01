import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRunSandboxes } from '@puni-monorepo/shared-adapters';
import type { PuniRunSandboxes } from '@puni-monorepo/shared-ports';
import { createWorkspaceSandboxes } from './performing-host';
import { removeScratchDirectoriesAfterEach } from './scratch-directories';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** A workspace that is no repository, a directory in it, and the host's state beside them. */
let workspace = '';
let stateHome: string | undefined;
beforeEach(() => {
  const parent = scratchDirectories.createDirectory('puni-run-sandboxes-');
  workspace = join(parent, 'workspace');
  mkdirSync(join(workspace, 'inner'), { recursive: true });
  stateHome = process.env['PUNI_STATE_HOME'];
  process.env['PUNI_STATE_HOME'] = join(parent, 'state');
});
afterEach(() => {
  if (stateHome === undefined) delete process.env['PUNI_STATE_HOME'];
  else process.env['PUNI_STATE_HOME'] = stateHome;
});

/**
 * Over workspaces only: the fake gives a worktree asked for as the workspace itself, so a test's
 * rounds run where it set them up, where the host makes a worktree of a repository.
 */
describe.each([
  ['the host adapter', createRunSandboxes],
  ['the memory fake', createWorkspaceSandboxes],
] as const)('[p10] the run sandboxes contract: %s', (_name, open) => {
  let sandboxes: PuniRunSandboxes;
  beforeEach(() => {
    sandboxes = open();
  });

  test('a workspace sandbox is the directory asked from, with no environment of its own', async () => {
    expect(await sandboxes.open({ runId: 'run', root: workspace, kind: 'workspace' })).toEqual({
      kind: 'workspace',
      directory: workspace,
      environment: {},
    });
    await sandboxes.close({ runId: 'run', root: workspace });
  });

  test('a workspace sandbox opened again stays in the directory first opened, asked from elsewhere', async () => {
    const opened = { directory: workspace };
    const inner = join(workspace, 'inner');

    expect(await sandboxes.open({ runId: 'run', root: inner, kind: 'workspace', opened })).toEqual({
      kind: 'workspace',
      directory: workspace,
      askedFrom: inner,
      environment: {},
    });
    expect(
      await sandboxes.open({ runId: 'run', root: workspace, kind: 'workspace', opened }),
    ).toEqual({ kind: 'workspace', directory: workspace, environment: {} });
  });

  test('a directory that is no repository has no HEAD, no remote and so no push', async () => {
    const tips = await sandboxes.remoteTips(workspace);

    expect(await sandboxes.headOf(workspace)).toBeUndefined();
    expect(tips).toEqual({});
    expect(await sandboxes.pushesSince(workspace, tips)).toEqual([]);
    expect(await sandboxes.pullRequestsFor(workspace, [], '2031-01-01T00:00:00Z')).toEqual([]);
  });
});
