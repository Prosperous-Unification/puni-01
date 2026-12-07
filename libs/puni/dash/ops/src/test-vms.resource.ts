import { dirname, join } from 'node:path';
import { isRecord } from '@puni-monorepo/shared-checkout';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { ensureImage, mustRun } from './container-images.resource';
import type { PuniTestVmsResource } from './contract';
import { PuniConvergeRefused } from './failures';
import { nodeNamePattern, puniCacheDirectory, testInventoryFile, testInventoryText } from './nodes';

/** What the test VMs need from their host. */
export interface PuniTestVmsRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
}

/** The user each VM is made with; the shared key logs in as it, and it may use `sudo`. */
const vmUser = 'ops';

/** The Docker network the VMs' containers share, so they reach each other at private addresses. */
const vmNetwork = 'puni-test-vms';

/** The name of the container that runs the VM `name`. */
const containerOf = (name: string) => `puni-vm-${name}`;

/**
 * The SSH configuration naming each VM of `ports` by its name: `127.0.0.1` at its port, as the
 * VMs' user, with the VMs' own key and known hosts, all in `directory`.
 */
export function sshConfigText(directory: string, ports: ReadonlyMap<string, string>): string {
  return [...ports]
    .map(
      ([name, port]) =>
        `Host ${name}\n  HostName 127.0.0.1\n  Port ${port}\n  User ${vmUser}\n  IdentityFile ${join(directory, 'id_ed25519')}\n  IdentitiesOnly yes\n  UserKnownHostsFile ${join(directory, 'known_hosts')}\n  StrictHostKeyChecking accept-new\n`,
    )
    .join('\n');
}

/**
 * The ports a test VM's container forwards into the VM, so other VMs on the test network reach
 * them at the container's address: SSH, web (80, 443), the proxy server's two collectors (4328,
 * 4338), Clawpatrol's WireGuard (51820/udp), and Clawpatrol's dashboard (8080), which a test
 * device joins through. A real proxy server keeps its dashboard on loopback.
 */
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

/**
 * The shell script the VM's container runs: make its disk on top of the base image once, make the
 * cloud-init seed, then run QEMU with KVM, forwarding the {@link forwardedPorts} to the
 * container's.
 */
export const bootScript = [
  'test -f /vm/disk.qcow2 || qemu-img create -q -f qcow2 -F qcow2 -b /base.img /vm/disk.qcow2 20G',
  'cloud-localds /vm/seed.img /vm/user-data /vm/meta-data',
  'exec qemu-system-x86_64 -enable-kvm -cpu host -m 3072 -smp 2 -nographic -serial file:/vm/console.log -monitor none' +
    ' -drive file=/vm/disk.qcow2,if=virtio -drive file=/vm/seed.img,if=virtio,format=raw' +
    ` -netdev user,id=n0,${forwardedPorts.map(({ protocol, port }) => `hostfwd=${protocol}::${String(port)}-:${String(port)}`).join(',')} -device virtio-net-pci,netdev=n0`,
].join(' && ');

/**
 * A script that tries SSH to the VM `$2` through the configuration `$1` every 3 seconds, for at
 * most 5 minutes, until it logs in and cloud-init has finished.
 */
const waitScript =
  'i=0; until ssh -F "$1" -o ConnectTimeout=5 -o BatchMode=yes "$2" "cloud-init status --wait >/dev/null; true" >/dev/null 2>&1; do i=$((i+1)); [ "$i" -ge 100 ] && exit 1; sleep 3; done';

/**
 * The {@link PuniTestVmsResource}: each VM runs in a container of the `puni-test-vm` image, built
 * from `tests/vm` of `infra/ansible`, on the Ubuntu cloud image `versions.json` locks there,
 * which is downloaded once and checked against its locked checksum. Every `up` and `down`
 * writes the SSH configuration and the test inventory again from the VMs that are up.
 */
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
  const tryRun = (argv: readonly string[]) => processRunner.run(argv, { cwd: '/' });

  /** The VMs `up` started: each directory with a node's name and a port file, with that port. */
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

  /** Writes the SSH configuration and the test inventory from the VMs that are up. */
  const writeNames = () => {
    if (!fileSystem.exists(directory())) return;
    const up = ports();
    fileSystem.write(join(directory(), 'ssh_config'), sshConfigText(directory(), up));
    fileSystem.write(join(directory(), testInventoryFile), testInventoryText([...up.keys()]));
  };

  /** The base disk image, downloaded once and checked against the checksum `versions.json` locks. */
  const baseImage = (ansible: string): string => {
    const versions: unknown = JSON.parse(fileSystem.readText(join(ansible, 'versions.json')));
    const image = isRecord(versions) ? versions['testImage'] : undefined;
    const url = isRecord(image) && typeof image['url'] === 'string' ? image['url'] : undefined;
    const checksum =
      isRecord(image) && typeof image['checksum'] === 'string' ? image['checksum'] : undefined;
    const expected = checksum?.startsWith('sha256:') === true ? checksum.slice(7) : undefined;
    if (url === undefined || expected === undefined) {
      throw new Error(
        `${join(ansible, 'versions.json')} locks no testImage url and sha256 checksum`,
      );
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
      throw new Error(`the test image from ${url} does not match ${checksum ?? ''}`);
    }
    run(['mv', '--', `${path}.part`, path]);
    return path;
  };

  /**
   * Forgets the host key SSH learned for `127.0.0.1:port`, so a new VM on that port is not
   * refused as a stranger posing as the old one.
   */
  const forgetHostKey = (port: string) => {
    tryRun(['ssh-keygen', '-f', join(directory(), 'known_hosts'), '-R', `[127.0.0.1]:${port}`]);
  };

  /**
   * Removes the VM `name`, which must be one `up` started: its container, the host key SSH
   * learned for it, then its directory.
   */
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

  return {
    directory,
    up(ansible, name, port) {
      const vm = join(vms(), name);
      fileSystem.makeDirectory(vm);
      const base = baseImage(ansible);
      const key = join(directory(), 'id_ed25519');
      if (!fileSystem.exists(key)) {
        run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'puni-test-vm', '-f', key]);
      }
      const publicKey = fileSystem.readText(`${key}.pub`).trim();
      fileSystem.write(
        join(vm, 'user-data'),
        `#cloud-config\nhostname: ${name}\nusers:\n  - name: ${vmUser}\n    shell: /bin/bash\n    sudo: ALL=(ALL) NOPASSWD:ALL\n    ssh_authorized_keys:\n      - ${publicKey}\n`,
      );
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
      run([
        ...['docker', 'run', '--detach', '--name', containerOf(name), '--hostname', name],
        ...['--network', vmNetwork, '--device', '/dev/kvm'],
        ...['--publish', `127.0.0.1:${String(port)}:22`],
        ...['--volume', `${vm}:/vm`, '--volume', `${base}:/base.img:ro`],
        ...[image, 'sh', '-c', bootScript],
      ]);
      writeNames();
      const waited = tryRun(['sh', '-c', waitScript, 'sh', join(directory(), 'ssh_config'), name]);
      if (waited.kind !== 'exited' || waited.exitCode !== 0) {
        throw new Error(
          `${name} did not answer SSH within five minutes; see ${join(vm, 'console.log')}`,
        );
      }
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
