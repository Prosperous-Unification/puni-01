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
  agentSocketInContainer,
  controllerArguments,
  controllerContainerOf,
  describeTarget,
  realNodeSshArguments,
  sameTarget,
  testVmSshArguments,
} from './controller-run';
import { ensureImage, mustRun } from './container-images.resource';
import {
  type PuniAppliedMachine,
  type PuniConvergeNode,
  type PuniConvergeTarget,
  ownerOnlyNodeType,
  refusalToApply,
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
import { createMachinePins } from './machine-pins.resource';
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

  const { testTargetOf, machineOf } = createMachinePins({ processRunner, testVms, sshSettings });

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
    const isTestMachine = found.test === true;
    const read = isTestMachine ? readSshTarget(found.ssh, settings) : undefined;
    return {
      name: found.name,
      type: found.type,
      isTestMachine,
      released: found.released === true,
      ssh: found.ssh,
      address: hostnameOf(settings) ?? '',
      ...(read !== undefined && 'refused' in read ? { addressRefusal: read.refused } : {}),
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
    async play(target, request, actor) {
      const guarded = () => {
        const read = node(target);
        if (request.mode === 'apply') {
          const refusal = refusalToApply(read, { actor, given: false });
          if (refusal !== undefined) refuse(refusal);
        }
        return read;
      };
      guarded();
      const vars = varsOf(target);
      return withTree(target.cwd, request.commit, async (directory, ansible) => {
        const read = guarded();
        const vms = testVms.directory();
        const pinned = machineOf(read, target.inventory);
        let applied: PuniAppliedMachine | undefined;
        if (request.mode === 'apply') {
          if ('refused' in pinned) return refuse(pinned.refused);
          applied = pinned.machine;
          const { expected } = request;
          if (expected !== undefined && !sameTarget(expected, applied)) {
            refuse(
              `${read.name} is not the machine this run reached before: that was ${describeTarget(expected)}, and its alias now leads to ${describeTarget(applied)}`,
            );
          }
        }
        let way: {
          readonly connection: Readonly<Record<string, string>>;
          readonly mounts: readonly (readonly [string, string])[];
          readonly env: Readonly<Record<string, string>>;
        };
        if (read.isTestMachine) {
          // A preview of a test VM reaches it as its apply will, so the digest a person approves
          // is what the apply does.
          const checked = testTargetOf(read, target.inventory);
          if ('refused' in checked) return refuse(checked.refused);
          way = {
            connection: { ansible_host: checked.target.address, ansible_user: checked.target.user },
            mounts: [[vms, vms]],
            env: { ANSIBLE_SSH_ARGS: testVmSshArguments(vms, checked.target.port) },
          };
        } else {
          // A real node is reached by its alias, through the user's SSH configuration and jump
          // host. Only the owner's own run of an agentproxy node gets the SSH agent socket, and
          // keeps no connection open after it.
          const ownerOnly = read.type === ownerOnlyNodeType;
          const socket =
            ownerOnly && actor === 'person'
              ? (ambientEnvironment.variables()['SSH_AUTH_SOCK'] ?? '')
              : '';
          if (ownerOnly && request.mode === 'apply' && socket === '') {
            refuse(
              `${read.name} is applied with the owner's own SSH key, through the SSH agent socket, and SSH_AUTH_SOCK is not set; start ssh-agent and add the key`,
            );
          }
          way = {
            connection: { ansible_host: read.ssh },
            mounts: [
              [join(home(), '.ssh'), '/home/controller/.ssh'],
              ...(socket === '' ? [] : [[socket, agentSocketInContainer] as const]),
            ],
            env: {
              ...(request.mode === 'apply' || ownerOnly
                ? { ANSIBLE_SSH_ARGS: realNodeSshArguments(!ownerOnly) }
                : {}),
              ...(socket === '' ? {} : { SSH_AUTH_SOCK: agentSocketInContainer }),
            },
          };
        }
        const { connection, mounts } = way;
        const files = join(directory, 'puni');
        fileSystem.write(
          join(files, 'inventory.yml'),
          inventoryText({
            name: read.name,
            type: read.type,
            host: String(connection['ansible_host']),
          }),
        );
        fileSystem.write(join(files, 'connection.json'), JSON.stringify(connection));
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
            ...way.env,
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
        return {
          ...report,
          ...(report.failed === undefined
            ? {}
            : { failed: `${report.failed}; Ansible's whole output is in ${log}` }),
          log,
          ...(applied === undefined ? {} : { applied }),
          ...('refused' in pinned ? { unpinned: pinned.refused } : { machine: pinned.machine }),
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
