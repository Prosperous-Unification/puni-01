import { join, relative } from 'node:path';
import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type {
  PuniAmbientEnvironment,
  PuniClock,
  PuniFileSystem,
  PuniHostConfiguration,
  PuniProcessOutcome,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { readTelemetryFile, sha256 } from '@puni-monorepo/shared-workflow';
import { ansibleDirectoryOf } from './ansible-directory';
import {
  changeIdOf,
  controllerArguments,
  controllerContainerOf,
  describeTarget,
  sameTarget,
  keptOrWhy,
  testVmSshArguments,
} from './controller-run';
import { ensureImage, mustRun } from './container-images.resource';
import type {
  PuniAppliedMachine,
  PuniConvergeNode,
  PuniConvergeTarget,
  PuniSshTarget,
} from '@puni-monorepo/shared-converge';
import type {
  PuniConvergeControllerResource,
  PuniNodeInventoryResource,
  PuniTestVmsResource,
} from './contract';
import {
  PuniTelemetryCollectorMissing,
  PuniConvergeRefused,
  PuniNodeTypeMissing,
} from './failures';
import { puniCacheDirectory } from './nodes';
import { readVars, scanPlaybooks } from './play-guards';
import { inventoryText, readPlayReport } from './play-report';
import { hostnameOf, readSshTarget } from './ssh-target';

export interface PuniConvergeControllerRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly hostConfiguration: PuniHostConfiguration;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly clock: PuniClock;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly nodeInventory: PuniNodeInventoryResource;
  readonly testVms: PuniTestVmsResource;
}

/** Ansible's whole output goes to a private file in puni's cache, never to a reason or a span. */
export function createConvergeController({
  processRunner,
  fileSystem,
  hostConfiguration,
  ambientEnvironment,
  clock,
  checkoutRegistry,
  checkoutFiles,
  nodeInventory,
  testVms,
}: PuniConvergeControllerRequirements): PuniConvergeControllerResource {
  const home = () => fileSystem.homeDirectory();
  const run = (argv: readonly string[], cwd = '/') => mustRun(processRunner, argv, cwd);
  const refuse = (reason: string): never => {
    throw new PuniConvergeRefused({ details: { reason } });
  };
  const cache = () => puniCacheDirectory(ambientEnvironment.variables(), home());
  const stamp = () => clock.now().toISOString().replaceAll(/[:.]/gu, '');

  const repositoryOf = (cwd: string) => {
    const ansible = ansibleDirectoryOf(checkoutRegistry, checkoutFiles, cwd);
    return join(ansible, '..', '..');
  };

  const sshSettings = (alias: string, inventory: PuniConvergeTarget['inventory']) => {
    const config = inventory === 'test-vms' ? ['-F', join(testVms.directory(), 'ssh_config')] : [];
    return run(['ssh', '-G', ...config, alias]);
  };

  const filesUnder = (directory: string, base: string): string[] =>
    fileSystem.list(directory).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.kind === 'directory') return filesUnder(path, base);
      return entry.kind === 'file' ? [relative(base, path)] : [];
    });

  const withTree = async <Value>(
    cwd: string,
    commit: string,
    work: (directory: string, ansible: string) => Promise<Value>,
  ): Promise<Value> => {
    const repository = repositoryOf(cwd);
    const directory = run(['mktemp', '-d', '-t', 'puni-converge-XXXXXX']).trim();
    try {
      const tar = join(directory, 'tree.tar');
      run([
        'git',
        '-C',
        repository,
        'archive',
        '--format=tar',
        '--output',
        tar,
        commit,
        'infra/ansible',
      ]);
      run(['tar', '-xf', tar, '-C', directory]);
      const ansible = join(directory, 'infra', 'ansible');
      const playbooks = filesUnder(ansible, directory)
        .filter((path) => /\.(?:ya?ml|j2)$/u.test(path))
        .map((path) => ({ path, text: fileSystem.readText(join(directory, path)) }));
      const broken = scanPlaybooks(playbooks);
      if (broken !== undefined)
        refuse(`the playbooks of ${commit.slice(0, 12)} may not run: ${broken}`);
      fileSystem.makeDirectory(join(directory, 'puni'));
      return await work(directory, ansible);
    } finally {
      processRunner.run(['rm', '-rf', '--', directory], { cwd: '/' });
    }
  };

  const writeLog = (node: string, what: string, done: PuniProcessOutcome): string => {
    const directory = join(cache(), 'converge-runs', 'logs');
    fileSystem.makeDirectory(directory);
    run(['chmod', '0700', directory]);
    const path = join(directory, `${node}-${stamp()}-${what}.log`);
    fileSystem.write(
      path,
      done.kind === 'unstarted' ? done.reason : `${done.stdout}\n${done.stderr}`,
    );
    return path;
  };

  const runContainer = async (
    node: string,
    argv: readonly string[],
    cwd: string,
    signal: AbortSignal | undefined,
  ) => {
    const name = controllerContainerOf(node);
    const running = run(['docker', 'ps', '--quiet', '--filter', `name=^${name}$`]);
    if (running.trim() !== '') {
      refuse(`the container ${name} is already running a converge of ${node}; wait for it to end`);
    }
    const stop = () => {
      processRunner.run(['docker', 'stop', name], { cwd: '/' });
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      return await processRunner.runAwaited(argv, { cwd, signal });
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  };

  const appliedTargetOf = (node: PuniConvergeNode, inventory: PuniConvergeTarget['inventory']) => {
    if (!node.isTestMachine) {
      refuse(
        `${node.name} is not a test machine (its inventory does not say test: true); changes are applied only to test machines, and a real server is only previewed`,
      );
    }
    const read = readSshTarget(node.ssh, sshSettings(node.ssh, inventory));
    if ('refused' in read) return refuse(read.refused);
    const target: PuniSshTarget = read.target;
    const host = target.port === 22 ? target.address : `[${target.address}]:${String(target.port)}`;
    const known = processRunner.run(
      ['ssh-keygen', '-F', host, '-f', join(testVms.directory(), 'known_hosts')],
      { cwd: '/' },
    );
    const keys =
      known.kind === 'exited'
        ? known.stdout
            .split('\n')
            .filter((line) => line.trim() !== '' && !line.startsWith('#'))
            .map((line) => line.split(' ').slice(1, 3).join(' '))
            .toSorted()
        : [];
    if (keys.length === 0) {
      refuse(
        `the test VMs' known hosts hold no host key for ${host}; puni dash ops vm up learns it`,
      );
    }
    return { ...target, hostKey: sha256(keys.join('\n')) };
  };

  const node = (target: PuniConvergeTarget): PuniConvergeNode => {
    let found;
    if (target.inventory === 'test-vms') {
      found = nodeInventory.findTestVm(testVms.directory(), target.node);
    } else {
      const records = checkoutRegistry.resolve(
        checkoutRegistry.locate(target.cwd),
        'system-records',
      );
      found = nodeInventory.find(checkoutFiles.open(records.root, records.type), target.node);
    }
    if (found.type === undefined) throw new PuniNodeTypeMissing({ details: { name: found.name } });
    const settings = sshSettings(found.ssh, target.inventory);
    const read = readSshTarget(found.ssh, settings);
    return {
      name: found.name,
      type: found.type,
      isTestMachine: found.test === true,
      ssh: found.ssh,
      address: hostnameOf(settings) ?? '',
      ...('refused' in read ? { addressRefusal: read.refused } : {}),
    };
  };

  const varsOf = (target: PuniConvergeTarget) => {
    if (target.vars === undefined) return { sha256: '', vars: undefined };
    const text = fileSystem.readText(target.vars);
    const read = readVars(target.vars, text);
    if ('refused' in read) return refuse(read.refused);
    return { sha256: sha256(text), vars: read.vars };
  };

  return {
    async collector() {
      const read = readTelemetryFile(await hostConfiguration.read('telemetry'));
      if (read.problem !== undefined) {
        throw new PuniTelemetryCollectorMissing({
          details: { problem: `the host's telemetry.json cannot be used: ${read.problem}` },
        });
      }
      if (read.value.kind === 'off') {
        throw new PuniTelemetryCollectorMissing({
          details: {
            problem:
              'converge sends its spans to a collector, and this host names none: add telemetry.json to its puni configuration, holding {"endpoint": "http://127.0.0.1:4318"}',
          },
        });
      }
      return read.value.endpoint;
    },
    pin(cwd) {
      const repository = repositoryOf(cwd);
      if (
        run(['git', '-C', repository, 'status', '--porcelain', '--', 'infra/ansible']).trim() !== ''
      ) {
        refuse(
          `infra/ansible in ${repository} has changes that are not committed; converge runs only committed playbooks, so commit them first`,
        );
      }
      return run(['git', '-C', repository, 'rev-parse', 'HEAD']).trim();
    },
    node,
    check(target, commit, signal) {
      return withTree(target.cwd, commit, async (directory, ansible) => {
        const read = node(target);
        fileSystem.write(
          join(directory, 'puni', 'inventory.yml'),
          inventoryText({ name: read.name, type: read.type, host: read.ssh }),
        );
        const image = ensureImage(
          { processRunner, fileSystem },
          'puni-ansible-controller',
          join(ansible, 'controller'),
        );
        const playbook = `playbooks/${read.type}.yml`;
        for (const [what, command] of [
          [
            'syntax check',
            ['ansible-playbook', '--inventory', '/puni/inventory.yml', '--syntax-check', playbook],
          ],
          ['lint', ['ansible-lint', '--offline', playbook]],
        ] as const) {
          const argv = controllerArguments({
            ...{ image, node: read.name, ansible, files: join(directory, 'puni') },
            ...{ mounts: [], env: {}, command },
          });
          const done = await runContainer(read.name, argv, directory, signal);
          if (done.kind !== 'exited' || done.exitCode !== 0) {
            const log = writeLog(read.name, what.replace(' ', '-'), done);
            refuse(`the playbook's ${what} failed; its whole output is in ${log}`);
          }
        }
      });
    },
    async play(target, request) {
      const vars = varsOf(target);
      return withTree(target.cwd, request.commit, async (directory, ansible) => {
        const read = node(target);
        const vms = testVms.directory();
        let applied: PuniAppliedMachine | undefined;
        const reach = (checked: PuniSshTarget) => ({
          connection: { ansible_host: checked.address, ansible_user: checked.user },
          mounts: [[vms, vms] as const],
          sshArgs: { ANSIBLE_SSH_ARGS: testVmSshArguments(vms, checked.port) },
        });
        let way: {
          readonly connection: Readonly<Record<string, string>>;
          readonly mounts: readonly (readonly [string, string])[];
          readonly sshArgs: Readonly<Record<string, string>>;
        };
        if (request.mode === 'apply') {
          applied = appliedTargetOf(read, target.inventory);
          const { expected } = request;
          if (expected !== undefined && !sameTarget(expected, applied)) {
            refuse(
              `${read.name} is not the machine the apply changed: that was ${describeTarget(expected)}, and its alias now leads to ${describeTarget(applied)}`,
            );
          }
          way = reach(applied);
        } else if (target.inventory === 'test-vms') {
          // A preview of a test VM reaches it as its apply will, so the digest a person approves
          // is what the apply does.
          const checked = readSshTarget(read.ssh, sshSettings(read.ssh, target.inventory));
          if ('refused' in checked) return refuse(checked.refused);
          way = reach(checked.target);
        } else {
          way = {
            connection: { ansible_host: read.ssh },
            mounts: [[join(home(), '.ssh'), '/home/controller/.ssh']],
            sshArgs: {},
          };
        }
        const { connection, mounts, sshArgs } = way;
        const files = join(directory, 'puni');
        fileSystem.write(
          join(files, 'inventory.yml'),
          inventoryText({
            name: read.name,
            type: read.type,
            host: String(connection['ansible_host']),
          }),
        );
        // A preview changes nothing, so only an apply has a change to confirm.
        const changeId =
          applied && changeIdOf(read.name, `${stamp()}-${request.commit.slice(0, 8)}`);
        fileSystem.write(
          join(files, 'connection.json'),
          JSON.stringify({ ...connection, ...(changeId && { guard_change_id: changeId }) }),
        );
        if (vars.vars !== undefined)
          fileSystem.write(join(files, 'vars.json'), JSON.stringify(vars.vars));
        const image = ensureImage(
          { processRunner, fileSystem },
          'puni-ansible-controller',
          join(ansible, 'controller'),
        );
        const { telemetry } = request;
        const argv = controllerArguments({
          ...{ image, node: read.name, ansible, files, mounts },
          env: {
            ...sshArgs,
            ANSIBLE_STDOUT_CALLBACK: 'ansible.posix.json',
            PUNI_ANSIBLE_TRACING: 'true',
            OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
            OTEL_SERVICE_NAME: 'puni-converge',
            ...(telemetry.traceparent === undefined ? {} : { TRACEPARENT: telemetry.traceparent }),
          },
          command: [
            ...['ansible-playbook', '--inventory', '/puni/inventory.yml'],
            ...(request.mode === 'preview' ? ['--check', '--diff'] : []),
            `playbooks/${read.type}.yml`,
            ...(vars.vars === undefined ? [] : ['--extra-vars', '@/puni/vars.json']),
            ...['--extra-vars', '@/puni/connection.json'],
          ],
        });
        const done = await runContainer(read.name, argv, directory, request.signal);
        const log = writeLog(read.name, request.mode, done);
        if (done.kind === 'unstarted') return refuse(`docker could not start; see ${log}`);
        const report = readPlayReport(read.name, done, {
          commit: request.commit,
          varsSha256: vars.sha256,
        });
        const jumpKey = join(vms, 'jump_ed25519');
        const unkept =
          report.failed !== undefined || applied === undefined || changeId === undefined
            ? undefined
            : await keptOrWhy({
                ...{ container: { image, node: read.name, ansible, files, mounts }, changeId },
                ...{ target: applied, play: sshArgs },
                jumpKey: fileSystem.exists(jumpKey) ? jumpKey : '',
                run: (confirm) => runContainer(read.name, confirm, directory, request.signal),
                log: (done) => writeLog(read.name, 'confirm', done),
              });
        return {
          ...report,
          ...(report.failed === undefined
            ? {}
            : { failed: `${report.failed}; Ansible's whole output is in ${log}` }),
          ...(unkept === undefined ? {} : { failed: unkept }),
          log,
          ...(applied === undefined ? {} : { applied }),
        };
      });
    },
    newRunState(name) {
      const directory = join(cache(), 'converge-runs');
      fileSystem.makeDirectory(directory);
      return join(directory, `${name}-${stamp()}.sqlite`);
    },
  };
}
