import { homedir } from 'node:os';
import { join } from 'node:path';
import versions from '../versions.json';

interface Listener {
  readonly protocol: string;
  readonly port: number;
  readonly process: string;
  readonly address?: string;
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function sortedNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort();
}

function readListeners(text: string): Listener[] {
  const seen = new Map<string, Listener>();
  for (const line of lines(text)) {
    const [protocol, , , , local] = line.split(/\s+/u);
    if (protocol === undefined || local === undefined)
      throw new Error('ss returned a short listener row');
    const colon = local.lastIndexOf(':');
    const port = Number(local.slice(colon + 1));
    if (colon < 0 || !Number.isInteger(port))
      throw new Error('ss returned a listener without a numeric port');
    const address = local
      .slice(0, colon)
      .replace(/%.*$/u, '')
      .replace(/^\[|\]$/gu, '');
    const holders = [...line.matchAll(/\("([^"]+)",pid=(\d+)/gu)];
    const active = holders.filter(([, name, pid]) => name !== 'systemd' || pid !== '1');
    const processes = (active.length > 0 ? active : holders).map(([, name]) => name ?? '');
    if (processes.length === 0) processes.push('');
    for (const process of processes) {
      const persistent =
        address.startsWith('127.') || ['::1', '0.0.0.0', '::', '*'].includes(address);
      const record = { protocol, port, process, ...(persistent ? { address } : {}) };
      seen.set(JSON.stringify(record), record);
    }
  }
  return [...seen.values()].sort(
    (left, right) =>
      left.protocol.localeCompare(right.protocol, 'en') ||
      left.port - right.port ||
      compareText(left.address ?? '', right.address ?? ''),
  );
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Print the inventory allowed on a fresh test VM with `bun infra/ansible/tests/baseline.ts VM`. */
function printBaseline(): void {
  const vm = Bun.argv[2] ?? '';
  if (!/^[a-zA-Z0-9][\w.-]*$/u.test(vm)) {
    throw new Error('usage: bun infra/ansible/tests/baseline.ts VM');
  }
  const cache = Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache');
  const config = join(cache, 'puni/test-vms/ssh_config');
  const invoke = (command: string[]) =>
    Bun.spawnSync(['ssh', '-n', '-F', config, '-o', 'BatchMode=yes', vm, 'sudo', ...command], {
      stderr: 'inherit',
    });
  function read(...command: string[]): string {
    const child = invoke(command);
    if (child.exitCode !== 0) {
      throw new Error(`${command.join(' ')} on ${vm} exited ${String(child.exitCode)}`);
    }
    return child.stdout.toString();
  }

  const fresh = invoke(['test', '!', '-e', '/etc/puni/node.json']).exitCode;
  if (fresh === 1) throw new Error(`${vm} has been played on; the baseline comes from a fresh VM`);
  if (fresh !== 0)
    throw new Error(`could not check whether ${vm} is fresh: SSH exited ${String(fresh)}`);

  const packages = lines(read('apt-mark', 'showmanual'));
  const enabled = lines(
    read('systemctl', 'list-unit-files', '--state=enabled', '--no-legend', '--plain'),
  );
  const running = lines(
    read('systemctl', 'list-units', '--type=service', '--state=running', '--no-legend', '--plain'),
  );
  const services = [...enabled, ...running].map((line) =>
    line.replace(/\s.*$/u, '').replace(/^([^@]+)@.*(\.[a-z]+)$/u, '$1@$2'),
  );
  const shells = new Set(lines(read('cat', '/etc/shells')).filter((line) => !line.startsWith('#')));
  const users = lines(read('getent', 'passwd')).flatMap((line) => {
    const [name, , uid, , , , shell] = line.split(':');
    const userId = Number(uid);
    if (!name || shell === undefined || !Number.isInteger(userId))
      throw new Error('getent returned an invalid passwd row');
    return name !== 'ops' &&
      (shells.has(shell || '/bin/sh') || (userId >= 1000 && userId !== 65534))
      ? [name]
      : [];
  });
  const nftTables = lines(read('nft', 'list', 'tables')).map((line) =>
    line.replace(/^table /u, ''),
  );
  const listening = readListeners(
    read('ss', '--no-header', '--tcp', '--udp', '--listening', '--numeric', '--processes'),
  );
  console.log(
    JSON.stringify(
      {
        image: versions.testImage.version,
        packages: sortedNames(packages),
        services: sortedNames(services),
        users: sortedNames(users),
        nftTables: sortedNames(nftTables),
        listening,
      },
      null,
      2,
    ),
  );
}

try {
  printBaseline();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
