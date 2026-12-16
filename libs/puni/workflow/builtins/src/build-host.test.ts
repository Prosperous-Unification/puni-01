import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { gateCommand } from './build-host';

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

// Hosted qualification range fixture.
