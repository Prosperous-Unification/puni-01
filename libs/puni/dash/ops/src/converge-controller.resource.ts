import { join, relative } from 'node:path';
import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type {
  AmbientEnvironment,
  Clock,
  FileSystem,
  HostConfiguration,
  ProcessOutcome,
  ProcessRunner,
} from '@puni-monorepo/shared-ports';
import { readTelemetryFile, sha256 } from '@puni-monorepo/shared-workflow';
import { ansibleDirectoryOf } from './ansible-directory';
import { ensureImage, mustRun } from './container-images.resource';
import type {
  AppliedTarget,
  ConvergeControllerResource,
  ConvergeNode,
  ConvergeTarget,
  NodeInventoryResource,
  TestVmsResource,
} from './contract';
import { CollectorMissing, ConvergeRefused, NodeTypeMissing } from './failures';
import { puniCacheDirectory } from './nodes';
import { readVars, scanPlaybooks } from './play-guards';
import { inventoryText, readPlayReport } from './play-report';
import { hostnameOf, readSshTarget, type SshTarget } from './ssh-target';

/**
 * What the controller needs: the host's ports, and the resources it reads a node's inventory and
 * the test VMs' files through, so it can check a node again just before it changes it.
 */
export interface ConvergeControllerRequirements {
  readonly processRunner: ProcessRunner;
  readonly fileSystem: FileSystem;
  readonly hostConfiguration: HostConfiguration;
  readonly ambientEnvironment: AmbientEnvironment;
  readonly clock: Clock;
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly nodeInventory: NodeInventoryResource;
  readonly testVms: TestVmsResource;
}

/** The name of the container a node's playbook runs in; one runs at a time per node. */
export function controllerContainerOf(node: string): string {
  return `puni-converge-${node}`;
}

/**
 * The SSH arguments of an apply to `target`: no SSH configuration, no jump host and no proxy
 * command, so SSH connects to the address and port Ansible is given and nowhere else; and only
 * the test VMs' own key and known hosts, in `directory`, with the host key required to match.
 */
export function applySshArguments(directory: string): string {
  return [
    '-F /dev/null -o ProxyJump=none -o ProxyCommand=none -o StrictHostKeyChecking=yes',
    `-o UserKnownHostsFile=${join(directory, 'known_hosts')}`,
    `-o IdentitiesOnly=yes -i ${join(directory, 'id_ed25519')}`,
  ].join(' ');
}

/**
 * The `docker run` argument vector that runs `command` in the controller image `image` for the
 * node `node`. The container is named for the node and uses the host's network. It sees the
 * pinned playbooks `ansible` at `/work` and the run's own files `files` at `/puni`, read-only; each
 * directory of `mounts`, read-only at its own path; and `env` beside `ANSIBLE_CONFIG`.
 */
export function controllerArguments(run: {
  readonly image: string;
  readonly node: string;
  readonly ansible: string;
  readonly files: string;
  readonly mounts: readonly (readonly [string, string])[];
  readonly env: Readonly<Record<string, string>>;
  readonly command: readonly string[];
}): string[] {
  const volume = ([from, to]: readonly [string, string]) => ['--volume', `${from}:${to}:ro`];
  return [
    ...['docker', 'run', '--rm', '--name', controllerContainerOf(run.node)],
    ...['--network', 'host', '--workdir', '/work'],
    ...volume([run.ansible, '/work']),
    ...volume([run.files, '/puni']),
    ...run.mounts.flatMap(volume),
    ...Object.entries({ ANSIBLE_CONFIG: '/work/ansible.cfg', ...run.env }).flatMap(
      ([key, value]) => ['--env', `${key}=${value}`],
    ),
    run.image,
    ...run.command,
  ];
}

/** Whether `one` and `other` are the same machine: address, port, user and host keys. */
const sameTarget = (one: AppliedTarget, other: AppliedTarget) =>
  one.address === other.address &&
  one.port === other.port &&
  one.user === other.user &&
  one.hostKey === other.hostKey;

/** `target` as one line, its host key shortened: `ops@127.0.0.1:2204 (key 1a2b3c4d)`. */
const describeTarget = (target: AppliedTarget) =>
  `${target.user}@${target.address}:${String(target.port)} (key ${target.hostKey.slice(0, 8)})`;

/**
 * The {@link ConvergeControllerResource}. The playbooks are taken from the pinned commit with
 * `git archive` into a new private directory (`mktemp -d`), removed after the run. Ansible's JSON
 * callback gives the report; its OpenTelemetry callback, switched on by `PUNI_ANSIBLE_TRACING=true`,
 * sends each task's span as `puni-converge`. Ansible's whole output goes to a file in a private
 * directory of puni's cache, never to a reason or a span. The container runs without blocking this
 * process, and is stopped by name when the run's signal is aborted. Spans are sent with `curl`.
 */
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
}: ConvergeControllerRequirements): ConvergeControllerResource {
  const home = () => fileSystem.homeDirectory();
  const run = (argv: readonly string[], cwd = '/') => mustRun(processRunner, argv, cwd);
  const refuse = (reason: string): never => {
    throw new ConvergeRefused({ details: { reason } });
  };
  const cache = () => puniCacheDirectory(ambientEnvironment.variables(), home());
  const stamp = () => clock.now().toISOString().replaceAll(/[:.]/gu, '');

  /** The root of the puni repository the call works in, which holds `infra/ansible`. */
  const repositoryOf = (cwd: string) => {
    const ansible = ansibleDirectoryOf(checkoutRegistry, checkoutFiles, cwd);
    return join(ansible, '..', '..');
  };

  /** What `ssh -G` says of `alias`, through the test VMs' SSH configuration for a test VM. */
  const sshSettings = (alias: string, inventory: ConvergeTarget['inventory']) => {
    const config = inventory === 'test-vms' ? ['-F', join(testVms.directory(), 'ssh_config')] : [];
    return run(['ssh', '-G', ...config, alias]);
  };

  /** Every file under `directory`, as paths relative to `base`. */
  const filesUnder = (directory: string, base: string): string[] =>
    fileSystem.list(directory).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.kind === 'directory') return filesUnder(path, base);
      return entry.kind === 'file' ? [relative(base, path)] : [];
    });

  /**
   * Runs `work` with the playbooks of `commit` taken into a new private directory, after
   * refusing any that could run something outside the node; removes the directory after.
   */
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

  /** Writes `done`'s whole output to a new file in a private directory of puni's cache. */
  const writeLog = (node: string, what: string, done: ProcessOutcome): string => {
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

  /** Runs `argv` in the node's container without blocking; stops it by name when `signal` aborts. */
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

  /**
   * The machine an apply to `node` connects to: where its alias points, refused unless directly
   * at a loopback address, with the SHA-256 of the host keys the test VMs' known hosts hold for it.
   */
  const appliedTargetOf = (node: ConvergeNode, inventory: ConvergeTarget['inventory']) => {
    if (!node.test) {
      refuse(
        `${node.name} is not a test machine (its inventory does not say test: true); changes are applied only to test machines, and a real server is only previewed`,
      );
    }
    const read = readSshTarget(node.ssh, sshSettings(node.ssh, inventory));
    if ('refused' in read) return refuse(read.refused);
    const target: SshTarget = read.target;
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

  const node = (target: ConvergeTarget): ConvergeNode => {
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
    if (found.type === undefined) throw new NodeTypeMissing({ details: { name: found.name } });
    const settings = sshSettings(found.ssh, target.inventory);
    const read = readSshTarget(found.ssh, settings);
    return {
      name: found.name,
      type: found.type,
      test: found.test === true,
      ssh: found.ssh,
      address: hostnameOf(settings) ?? '',
      ...('refused' in read ? { addressRefusal: read.refused } : {}),
    };
  };

  /** The vars file of `target`, read and checked, with the SHA-256 of its text. */
  const varsOf = (target: ConvergeTarget) => {
    if (target.vars === undefined) return { sha256: '', vars: undefined };
    const text = fileSystem.readText(target.vars);
    const read = readVars(target.vars, text);
    if ('refused' in read) return refuse(read.refused);
    return { sha256: sha256(text), vars: read.vars };
  };

  return {
    async collector() {
      const read = readTelemetryFile(await hostConfiguration.read('telemetry'));
      if ('problem' in read) {
        throw new CollectorMissing({
          details: { problem: `the host's telemetry.json cannot be used: ${read.problem}` },
        });
      }
      if (read.value.kind === 'off') {
        throw new CollectorMissing({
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
        let connection: Readonly<Record<string, string | number>>;
        let mounts: (readonly [string, string])[];
        let sshArgs: Readonly<Record<string, string>>;
        let applied: AppliedTarget | undefined;
        if (request.mode === 'apply') {
          applied = appliedTargetOf(read, target.inventory);
          const { expected } = request;
          if (expected !== undefined && !sameTarget(expected, applied)) {
            refuse(
              `${read.name} is not the machine the apply changed: that was ${describeTarget(expected)}, and its alias now leads to ${describeTarget(applied)}`,
            );
          }
          connection = {
            ansible_host: applied.address,
            ansible_port: applied.port,
            ansible_user: applied.user,
          };
          mounts = [[vms, vms]];
          sshArgs = { ANSIBLE_SSH_ARGS: applySshArguments(vms) };
        } else if (target.inventory === 'test-vms') {
          connection = { ansible_host: read.ssh };
          mounts = [[vms, vms]];
          sshArgs = { ANSIBLE_SSH_ARGS: `-F ${join(vms, 'ssh_config')}` };
        } else {
          connection = { ansible_host: read.ssh };
          mounts = [[join(home(), '.ssh'), '/home/controller/.ssh']];
          sshArgs = {};
        }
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
        return {
          ...report,
          ...(report.failed === undefined
            ? {}
            : { failed: `${report.failed}; Ansible's whole output is in ${log}` }),
          log,
          ...(applied === undefined ? {} : { applied }),
        };
      });
    },
    send(endpoint, body) {
      run([
        ...['curl', '--silent', '--show-error', '--fail', '--max-time', '10'],
        ...['--header', 'content-type: application/json'],
        ...['--data-raw', JSON.stringify(body), `${endpoint}/v1/traces`],
      ]);
    },
    newRunState(name) {
      const directory = join(cache(), 'converge-runs');
      fileSystem.makeDirectory(directory);
      return join(directory, `${name}-${stamp()}.sqlite`);
    },
  };
}
