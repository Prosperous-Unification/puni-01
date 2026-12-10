import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';

const scratch = removeScratchDirectoriesAfterEach();
const baseline = new URL('../infra/ansible/tests/baseline.ts', import.meta.url).pathname;

function runBaseline(used: boolean) {
  const bin = scratch.createDirectory('puni-baseline-');
  writeFileSync(
    join(bin, 'ssh'),
    `#!${process.execPath}
const output = {
  'test ! -e /etc/puni/node.json': '',
  'apt-mark showmanual': 'zeta\\nalpha\\nzeta',
  'systemctl list-unit-files --state=enabled --no-legend --plain': 'timer@instance.service enabled',
  'systemctl list-units --type=service --state=running --no-legend --plain': 'sshd.service active',
  'cat /etc/shells': '/bin/bash\\n/bin/sh',
  [['getent', 'passwd'].join(' ')]: 'root:x:0:0::/:/bin/bash\\nops:x:1000:1000::/:/bin/bash\\nservice:x:998:998::/:/usr/sbin/nologin',
  'nft list tables': 'table inet base',
  'ss --no-header --tcp --udp --listening --numeric --processes': 'tcp LISTEN 0 1 127.0.0.1:22 0.0.0.0:* users:(("sshd",pid=2,fd=3),("systemd",pid=1,fd=4))'
};
const command = Bun.argv.slice(Bun.argv.indexOf('sudo') + 1).join(' ');
if (command === 'test ! -e /etc/puni/node.json' && ${String(used)}) process.exitCode = 1;
else if (command in output) console.log(output[command]);
else process.exitCode = 2;
`,
    { mode: 0o755 },
  );
  return Bun.spawnSync([process.execPath, baseline, 'testvm'], {
    env: { ...process.env, PATH: bin },
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

test('[p20] a fresh VM supplies the baseline inventory without its bootstrap user', () => {
  const run = runBaseline(false);
  expect(run.stderr.toString()).toBe('');
  expect(run.exitCode).toBe(0);
  expect(JSON.parse(run.stdout.toString())).toMatchObject({
    packages: ['alpha', 'zeta'],
    services: ['sshd.service', 'timer@.service'],
    users: ['root'],
    nftTables: ['inet base'],
    listening: [{ protocol: 'tcp', port: 22, process: 'sshd', address: '127.0.0.1' }],
  });
});

test('[p20] a configured VM cannot supply the baseline inventory', () => {
  const run = runBaseline(true);
  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain('testvm has been played on');
  expect(run.stdout.toString()).toBe('');
});
