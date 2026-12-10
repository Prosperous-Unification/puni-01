import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';

const scratch = removeScratchDirectoriesAfterEach();
const confirm = new URL('../infra/ansible/controller/confirm.ts', import.meta.url).pathname;

function confirmation(paths: string[]) {
  const bin = scratch.createDirectory('puni-confirm-');
  writeFileSync(
    join(bin, 'ssh'),
    `#!${process.execPath}
console.log('pending test-change');
for (const path of ${JSON.stringify(paths)}) console.log('path ' + path);
console.log('ready');
for await (const line of console) {
  if (line === 'confirm test-change') console.log('confirmed test-change');
  else if (line === 'revert test-change') console.log('reverted test-change');
  break;
}
`,
    { mode: 0o755 },
  );
  return Bun.spawnSync([process.execPath, confirm, 'test-node', 'test-change'], {
    env: { PATH: `${bin}:/usr/bin:/bin` },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 3000,
  });
}

test('[p20] confirmation keeps a pending change after the requested logins pass', () => {
  const run = confirmation([]);
  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toBe('confirmed test-change: a fresh login as root worked\n');
});

test('[p20] confirmation asks the node to revert after a requested login cannot be made', () => {
  const run = confirmation(['login missing-user']);
  expect(run.exitCode).toBe(1);
  expect(run.stdout.toString()).toBe(
    'not confirmed: missing-user has no key on the node to log in by after the change, so the node reverted it\n',
  );
});
