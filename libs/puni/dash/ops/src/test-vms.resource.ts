import { dirname, join } from 'node:path';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { longTextCorj } from '@puni-monorepo/shared-failures';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { ensureImage, mustRun } from './container-images.resource';
import type { PuniTestVmSize, PuniTestVmsResource } from './contract';
import { PuniConvergeRefused, PuniTestVmFailed, PuniTestVmHostShort } from './failures';
import { defaultTestVmSize } from './infra-test-scenarios';
import { ensureKeyPair } from './test-vm-keys.resource';
import {
  nodeNamePattern,
  puniCacheDirectory,
  quoteForPosixShell,
  testInventoryFile,
  testInventoryText,
} from './nodes';

export interface PuniTestVmsRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
}

const vmUser = 'ops';

const vmNetwork = 'puni-test-vms';

const containerOf = (name: string) => `puni-vm-${name}`;

/**
 * A test VM's cloud-init: its user with sudo, and root, by the VMs' key, as on a real node, since
 * a converge keeps a change to SSH or the firewall only once a fresh login as root works.
 */
export function userDataText(name: string, publicKey: string): string {
  return [
    '#cloud-config',
    `hostname: ${name}`,
    'disable_root: false',
    'users:',
    `  - name: ${vmUser}`,
    '    shell: /bin/bash',
    '    sudo: ALL=(ALL) NOPASSWD:ALL',
    `    ssh_authorized_keys: ['${publicKey}']`,
    '  - name: root',
    `    ssh_authorized_keys: ['${publicKey}']`,
    // The image's daily apt upgrade would hold dpkg's lock and restart services mid-test.
    'bootcmd:',
    '  - [systemctl, mask, --now, apt-daily.timer, apt-daily-upgrade.timer]',
    '',
  ].join('\n');
}

export function sshConfigText(directory: string, ports: ReadonlyMap<string, string>): string {
  return [...ports]
    .map(
      ([name, port]) =>
        `Host ${name}\n  HostName 127.0.0.1\n  Port ${port}\n  User ${vmUser}\n  IdentityFile ${join(directory, 'id_ed25519')}\n  IdentitiesOnly yes\n  UserKnownHostsFile ${join(directory, 'known_hosts')}\n  StrictHostKeyChecking accept-new\n`,
    )
    .join('\n');
}

/** A real proxy server keeps its dashboard on loopback; a test device joins through it here. */
export const forwardedPorts: readonly {
  readonly protocol: 'tcp' | 'udp';
  readonly port: number;
}[] = [
  { protocol: 'tcp', port: 22 },
  { protocol: 'tcp', port: 80 },
  { protocol: 'tcp', port: 443 },
  { protocol: 'tcp', port: 4328 },
  { protocol: 'tcp', port: 4338 },
  { protocol: 'tcp', port: 8080 },
  { protocol: 'udp', port: 51820 },
];

const bootCommandOf = (size: PuniTestVmSize): readonly string[] => [
  'qemu-system-x86_64',
  '-enable-kvm',
  '-cpu',
  'host',
  '-m',
  String(size.memoryGiB * 1024),
  '-smp',
  String(size.processors),
  '-nographic',
  '-serial',
  'file:/vm/console.log',
  '-monitor',
  'none',
  '-drive',
  'file=/vm/disk.qcow2,if=virtio',
  '-drive',
  'file=/vm/seed.img,if=virtio,format=raw',
  '-netdev',
  `user,id=n0,${forwardedPorts.map(({ protocol, port }) => `hostfwd=${protocol}::${String(port)}-:${String(port)}`).join(',')}`,
  '-device',
  'virtio-net-pci,netdev=n0',
];

/** The memory this host has free for a new VM, in KiB, as /proc/meminfo's MemAvailable says. */
function availableMemoryKiB(meminfo: string): number | undefined {
  const found = /^MemAvailable:\s+(\d+) kB$/mu.exec(meminfo)?.[1];
  return found === undefined ? undefined : Number(found);
}

export function createTestVms({
  processRunner,
  fileSystem,
  ambientEnvironment,
}: PuniTestVmsRequirements): PuniTestVmsResource {
  const directory = () =>
    join(
      puniCacheDirectory(ambientEnvironment.variables(), fileSystem.homeDirectory()),
      'test-vms',
    );
  const vms = () => join(directory(), 'vms');
  const run = (argv: readonly string[]) => mustRun(processRunner, argv);
  /** SSH as root to a VM by the VMs' own configuration, which names each at 127.0.0.1 alone. */
  // Root's SSH reaches the VM on this host's loopback at the port its directory records, whatever
  // the shared ssh_config, which side-by-side runs rewrite, says of its name.
  const rootSsh = (name: string) => [
    ...['ssh', '-F', join(directory(), 'ssh_config'), '-o', 'BatchMode=yes'],
    ...['-o', 'HostName=127.0.0.1', '-o', `Port=${portOf(name)}`],
    ...['-o', 'ProxyJump=none', '-o', 'ProxyCommand=none'],
    ...['-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-l', 'root', name, '--'],
  ];
  const portOf = (name: string): string => {
    const port = ports().get(name);
    if (port === undefined) {
      throw new PuniConvergeRefused({
        details: { reason: `${name} is not a test VM that puni dash ops vm up started` },
      });
    }
    return port;
  };
  const tryRun = (argv: readonly string[]) => processRunner.run(argv, { cwd: '/' });
  const asRoot = async (name: string, argv: () => readonly string[]) => {
    if (!ports().has(name)) {
      throw new PuniConvergeRefused({
        details: { reason: `${name} is not a test VM that puni dash ops vm up started` },
      });
    }
    const done = await processRunner.runAwaited(argv(), { cwd: '/' });
    if (done.kind === 'unstarted') return { exitCode: null, lastError: done.reason };
    return {
      exitCode: done.exitCode,
      // Scrubbed whole before its last line is taken: a value's label may be on the line before.
      lastError: longTextCorj.scrubText(done.stderr).trim().split('\n').at(-1) ?? '',
    };
  };

  const ports = (): Map<string, string> => {
    if (!fileSystem.exists(vms())) return new Map();
    return new Map(
      fileSystem
        .list(vms())
        .filter((entry) => entry.kind === 'directory' && nodeNamePattern.test(entry.name))
        .map((entry) => entry.name)
        .toSorted()
        .flatMap((name) => {
          const file = join(vms(), name, 'port');
          return fileSystem.exists(file) ? [[name, fileSystem.readText(file).trim()] as const] : [];
        }),
    );
  };

  const writeNames = () => {
    if (!fileSystem.exists(directory())) return;
    const up = ports();
    fileSystem.write(join(directory(), 'ssh_config'), sshConfigText(directory(), up));
    fileSystem.write(join(directory(), testInventoryFile), testInventoryText([...up.keys()]));
  };

  const baseImage = (ansible: string): string => {
    const versions: unknown = JSON.parse(fileSystem.readText(join(ansible, 'versions.json')));
    const image = isRecord(versions) ? versions['testImage'] : undefined;
    const url = isRecord(image) && typeof image['url'] === 'string' ? image['url'] : undefined;
    const checksum =
      isRecord(image) && typeof image['checksum'] === 'string' ? image['checksum'] : undefined;
    const expected = checksum?.startsWith('sha256:') === true ? checksum.slice(7) : undefined;
    if (url === undefined || expected === undefined) {
      throw new PuniTestVmFailed({
        details: {
          reason: `${join(ansible, 'versions.json')} locks no testImage url and sha256 checksum`,
        },
      });
    }
    const path = join(directory(), 'base.img');
    const digestOf = (file: string) => run(['sha256sum', '--', file]).split(' ')[0];
    if (fileSystem.exists(path) && digestOf(path) === expected) return path;
    run([
      'curl',
      '--fail',
      '--location',
      '--silent',
      '--show-error',
      '--output',
      `${path}.part`,
      url,
    ]);
    if (digestOf(`${path}.part`) !== expected) {
      throw new PuniTestVmFailed({
        details: { reason: `the test image from ${url} does not match ${checksum ?? ''}` },
      });
    }
    run(['mv', '--', `${path}.part`, path]);
    return path;
  };

  /** So a new VM on that port is not refused as a stranger posing as the old one. */
  const forgetHostKey = (port: string) => {
    tryRun(['ssh-keygen', '-f', join(directory(), 'known_hosts'), '-R', `[127.0.0.1]:${port}`]);
  };

  const down = (name: string): void => {
    if (!nodeNamePattern.test(name) || !ports().has(name)) {
      const known = [...ports().keys()];
      throw new PuniConvergeRefused({
        details: {
          reason: `${name} is not a test VM that puni dash ops vm up started; the VMs are ${known.length === 0 ? 'none' : known.join(', ')}`,
        },
      });
    }
    const path = join(vms(), name);
    if (dirname(path) !== vms()) {
      throw new PuniConvergeRefused({ details: { reason: `${path} is not inside ${vms()}` } });
    }
    tryRun(['docker', 'rm', '--force', containerOf(name)]);
    const port = ports().get(name);
    if (port !== undefined) forgetHostKey(port);
    tryRun(['rm', '-rf', '--', path]);
    writeNames();
  };

  /** Refuses a VM of `size` before it starts, by name, where this host has less memory free. */
  const refuseShortHost = (name: string, size: PuniTestVmSize) => {
    const meminfo = '/proc/meminfo';
    const available = fileSystem.exists(meminfo)
      ? availableMemoryKiB(fileSystem.readText(meminfo))
      : undefined;
    if (available === undefined) {
      throw new PuniTestVmFailed({
        details: {
          reason: `${meminfo} says no MemAvailable, so whether this host has the ${String(size.memoryGiB)} GiB ${name} needs is unknown`,
        },
      });
    }
    const needed = size.memoryGiB * 1024 * 1024;
    if (available < needed) {
      throw new PuniTestVmHostShort({
        details: { name, neededGiB: size.memoryGiB, freeGiB: available / (1024 * 1024) },
      });
    }
  };

  return {
    directory,
    up(ansible, name, port, size = defaultTestVmSize) {
      refuseShortHost(name, size);
      const vm = join(vms(), name);
      fileSystem.makeDirectory(vm);
      const base = baseImage(ansible);
      const key = join(directory(), 'id_ed25519');
      ensureKeyPair({ fileSystem, run, tryRun }, key, 'puni-test-vm');
      const publicKey = fileSystem.readText(`${key}.pub`).trim();
      fileSystem.write(join(vm, 'user-data'), userDataText(name, publicKey));
      fileSystem.write(join(vm, 'meta-data'), `instance-id: ${name}\nlocal-hostname: ${name}\n`);
      // A VM with no disk yet is a new machine, whose host key SSH must learn afresh.
      if (!fileSystem.exists(join(vm, 'disk.qcow2'))) forgetHostKey(String(port));
      fileSystem.write(join(vm, 'port'), `${String(port)}\n`);
      const image = ensureImage(
        { processRunner, fileSystem },
        'puni-test-vm',
        join(ansible, 'tests', 'vm'),
      );
      tryRun(['docker', 'network', 'create', vmNetwork]);
      tryRun(['docker', 'rm', '--force', containerOf(name)]);
      const mounts = ['--volume', `${vm}:/vm`, '--volume', `${base}:/base.img:ro`];
      const initialize = ['docker', 'run', '--rm', ...mounts, image];
      if (!fileSystem.exists(join(vm, 'disk.qcow2'))) {
        run([
          ...initialize,
          'qemu-img',
          'create',
          '-q',
          '-f',
          'qcow2',
          '-F',
          'qcow2',
          '-b',
          '/base.img',
          '/vm/disk.qcow2',
          `${String(size.diskGiB)}G`,
        ]);
      }
      run([...initialize, 'cloud-localds', '/vm/seed.img', '/vm/user-data', '/vm/meta-data']);
      run([
        ...['docker', 'run', '--detach', '--name', containerOf(name), '--hostname', name],
        ...['--network', vmNetwork, '--device', '/dev/kvm'],
        ...['--publish', `127.0.0.1:${String(port)}:22`],
        ...mounts,
        image,
        ...bootCommandOf(size),
      ]);
      writeNames();
      let reached = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waited = tryRun([
          'ssh',
          '-F',
          join(directory(), 'ssh_config'),
          '-o',
          'ConnectTimeout=5',
          '-o',
          'BatchMode=yes',
          name,
          'cloud-init',
          'status',
          '--wait',
        ]);
        // A cloud-init exit code still proves SSH answered. OpenSSH uses 255 for connection failure.
        if (waited.kind === 'exited' && waited.exitCode !== 255) {
          reached = true;
          break;
        }
        if (attempt < 99) run(['sleep', '3']);
      }
      if (!reached) {
        throw new PuniTestVmFailed({
          details: {
            reason: `${name} did not answer SSH within five minutes; see ${join(vm, 'console.log')}`,
          },
        });
      }
      // A forward a converge confirms goes to the VM's own SSH, at loopback inside it.
      const hostKey = run([...rootSsh(name), 'cat', '/etc/ssh/ssh_host_ed25519_key.pub'])
        .trim()
        .split(/\s+/u)
        .slice(0, 2)
        .join(' ');
      fileSystem.write(join(vm, 'jump_known_hosts'), `127.0.0.1 ${hostKey}\n`);
    },
    names: () => [...ports().keys()],
    runAsRoot: (name, script) =>
      asRoot(name, () => [...rootSsh(name), 'bash', '-c', quoteForPosixShell(script)]),
    fixtures(name) {
      const fixtures = join(vms(), name, 'fixtures');
      fileSystem.makeDirectory(fixtures);
      run(['chmod', '0700', fixtures]);
      const jump = join(directory(), 'jump_ed25519');
      ensureKeyPair({ fileSystem, run, tryRun }, jump, 'puni-test-jump');
      const connection = run([...rootSsh(name), 'echo "$SSH_CONNECTION"'])
        .trim()
        .split(' ');
      const [source, , address] = connection;
      if (source === undefined || address === undefined) {
        throw new PuniTestVmFailed({
          details: { reason: `${name} did not say the addresses of its SSH connection` },
        });
      }
      const pem = (file: string) => fileSystem.readText(join(fixtures, file));
      const openssl = (argv: readonly string[]) => run(['openssl', ...argv]);
      const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
      openssl([
        ...['req', '-x509', ...key, '-keyout', join(fixtures, 'ca.key')],
        ...['-out', join(fixtures, 'ca.pem'), '-days', '30', '-subj', '/CN=puni test CA'],
        ...['-addext', 'basicConstraints=critical,CA:TRUE'],
        ...['-addext', 'keyUsage=critical,keyCertSign,cRLSign'],
      ]);
      for (const use of ['server', 'client'] as const) {
        const extensions = join(fixtures, `${use}.ext`);
        fileSystem.write(
          extensions,
          `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=${use}Auth\nsubjectAltName=DNS:${name},IP:${address},IP:127.0.0.1\n`,
        );
        openssl([
          ...['req', ...key, '-keyout', join(fixtures, `${use}.key`)],
          ...['-out', join(fixtures, `${use}.csr`), '-subj', `/CN=${name}-${use}`],
        ]);
        openssl([
          ...['x509', '-req', '-in', join(fixtures, `${use}.csr`), '-CA', join(fixtures, 'ca.pem')],
          ...['-CAkey', join(fixtures, 'ca.key'), '-CAcreateserial', '-days', '30'],
          ...['-out', join(fixtures, `${use}.pem`), '-extfile', extensions],
        ]);
      }
      const wireguard = () => run(['openssl', 'rand', '-base64', '32']).trim();
      return {
        vm_key: fileSystem.readText(join(directory(), 'id_ed25519.pub')).trim(),
        jump_key: fileSystem.readText(`${jump}.pub`).trim(),
        ssh_source: source,
        vm_address: address,
        wg_private_key: wireguard(),
        wg_public_key: wireguard(),
        tls_ca: pem('ca.pem'),
        tls_server_cert: pem('server.pem'),
        tls_server_key: pem('server.key'),
        tls_client_cert: pem('client.pem'),
        tls_client_key: pem('client.key'),
      };
    },
    down,
    downAll() {
      const names = [...ports().keys()];
      for (const name of names) down(name);
      for (const file of [
        'id_ed25519',
        'id_ed25519.pub',
        'known_hosts',
        'ssh_config',
        testInventoryFile,
      ]) {
        tryRun(['rm', '-f', '--', join(directory(), file)]);
      }
      return names;
    },
  };
}
