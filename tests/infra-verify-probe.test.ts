import { expect, test } from 'bun:test';

const probe = new URL('../infra/ansible/roles/guard/files/verify-probe.ts', import.meta.url)
  .pathname;

test('[p20] Bun marks the start of a command probe and preserves its output and exit status', () => {
  const child = Bun.spawnSync([
    process.execPath,
    probe,
    'command',
    process.execPath,
    '-e',
    "console.log('probe output'); process.exitCode = 7;",
  ]);
  expect(child.stdout.toString()).toBe('Verify: started\nprobe output\n');
  expect(child.exitCode).toBe(7);
});

test('[p20] an invalid address does not report a refused connection', () => {
  const child = Bun.spawnSync([process.execPath, probe, 'port', 'not-an-address', '22']);
  expect(child.stdout.toString()).toBe('Verify: started\n');
  expect(child.exitCode).toBe(3);
});
