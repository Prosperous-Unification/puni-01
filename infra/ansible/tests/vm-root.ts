import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Prepare only a VM recorded on this machine, with the address and port pinned independently of ssh_config. */
export function testVmRoot(vm: string, args: readonly string[]) {
  if (!/^t\d+(?:bast|plat)\d+$/u.test(vm)) throw new Error('name a disposable bast or plat VM');
  const cache = Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache');
  const directory = join(cache, 'puni/test-vms');
  const port = readFileSync(join(directory, 'vms', vm, 'port'), 'utf8').trim();
  if (!/^\d{1,5}$/u.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error(`invalid SSH port for ${vm}`);
  }
  const remote = args.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(' ');
  return Bun.spawnSync(
    [
      'ssh',
      '-n',
      '-F',
      join(directory, 'ssh_config'),
      '-o',
      'BatchMode=yes',
      '-o',
      'HostName=127.0.0.1',
      '-o',
      `Port=${port}`,
      '-o',
      'ProxyJump=none',
      '-o',
      'ProxyCommand=none',
      '-o',
      'ControlMaster=no',
      '-o',
      'ControlPath=none',
      '-l',
      'root',
      vm,
      remote,
    ],
    { stderr: 'inherit' },
  );
}
