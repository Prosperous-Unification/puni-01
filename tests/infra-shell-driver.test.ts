import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';

const scratch = removeScratchDirectoriesAfterEach();
const driver = new URL('../infra/ansible/shell-driver.ts', import.meta.url).pathname;

test('[p20] an installed Bun entry point forwards arguments, input, output and status to its helper', () => {
  const directory = scratch.createDirectory('puni-shell-driver-');
  const install = join(directory, 'lib');
  mkdirSync(install);
  writeFileSync(
    join(install, 'example.ts'),
    `import { runInfraShell } from ${JSON.stringify(driver)};\nprocess.exitCode = await runInfraShell(import.meta.path);\n`,
  );
  writeFileSync(
    join(install, 'example.bash'),
    'read -r input\nprintf "%s\\n" "$1" "$input"\nprintf "from helper\\n" >&2\nexit 7\n',
  );
  const command = join(directory, 'example');
  writeFileSync(
    command,
    `#!${process.execPath}\nawait import(${JSON.stringify(join(install, 'example.ts'))});\n`,
    { mode: 0o755 },
  );

  const child = Bun.spawnSync([command, 'one argument'], {
    stdin: Buffer.from('hello\n'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(child.stdout.toString()).toBe('one argument\nhello\n');
  expect(child.stderr.toString()).toBe('from helper\n');
  expect(child.exitCode).toBe(7);
});
