import { dirname, join } from 'node:path';
import type {
  AmbientEnvironment,
  Clock,
  FileSystem,
  HostConfiguration,
  ProcessRunner,
} from '@puni-monorepo/shared-ports';
import { readTelemetryFile } from '@puni-monorepo/shared-workflow';
import { ensureImage, mustRun } from './container-images.resource';
import type { ControllerPlay, ConvergeControllerResource, SshAccess } from './contract';
import { CollectorMissing } from './failures';
import { puniCacheDirectory } from './nodes';
import { hostnameOf, inventoryText, readPlayReport } from './play-report';

/** What the controller needs from its host. */
export interface ConvergeControllerRequirements {
  readonly processRunner: ProcessRunner;
  readonly fileSystem: FileSystem;
  readonly hostConfiguration: HostConfiguration;
  readonly ambientEnvironment: AmbientEnvironment;
  readonly clock: Clock;
}

/** The name of the container a node's playbook runs in; one runs at a time per node. */
export function controllerContainerOf(node: string): string {
  return `puni-converge-${node}`;
}

/**
 * The `docker run` argument vector that runs `command` in the controller image `image` for
 * `play`, its inventory in `inventory`. The container is named for the node, uses the host's
 * network, and sees `infra/ansible` and the inventory read-only at `/work` and `/inventory`. It
 * reaches the node through the test VMs' SSH configuration, its directory mounted read-only at
 * the same path; or, with none, through the operator's `~/.ssh` (under `home`), read-only.
 * A vars file is mounted read-only at its own path and given with `--extra-vars`. `env` is added
 * to the container's environment, beside `ANSIBLE_CONFIG`.
 */
export function controllerArguments(
  image: string,
  play: ControllerPlay,
  inventory: string,
  home: string,
  env: Readonly<Record<string, string>>,
  command: readonly string[],
): string[] {
  const volume = (from: string, to: string) => ['--volume', `${from}:${to}:ro`];
  const access =
    play.access.config === undefined
      ? volume(join(home, '.ssh'), '/home/controller/.ssh')
      : [
          ...volume(dirname(play.access.config), dirname(play.access.config)),
          '--env',
          `ANSIBLE_SSH_ARGS=-F ${play.access.config}`,
        ];
  const variables = Object.entries({ ANSIBLE_CONFIG: '/work/ansible.cfg', ...env }).flatMap(
    ([key, value]) => ['--env', `${key}=${value}`],
  );
  const vars = play.vars === undefined ? [] : volume(play.vars, play.vars);
  return [
    ...['docker', 'run', '--rm', '--name', controllerContainerOf(play.node.name)],
    ...['--network', 'host', '--workdir', '/work'],
    ...volume(play.ansible, '/work'),
    ...volume(inventory, '/inventory'),
    ...access,
    ...vars,
    ...variables,
    image,
    ...command,
    ...(play.vars === undefined ? [] : ['--extra-vars', `@${play.vars}`]),
  ];
}

/**
 * The {@link ConvergeControllerResource}. The image is built from `infra/ansible/controller` when
 * no image has its hash's tag. Each run writes the node's inventory into a new private directory
 * (`mktemp -d`), removed after. A preview is `--check --diff`; Ansible's JSON callback gives the
 * report, and its OpenTelemetry callback, switched on by `PUNI_ANSIBLE_TRACING=true`, sends each
 * task's span as `puni-converge`. Spans are sent with `curl`.
 */
export function createConvergeController({
  processRunner,
  fileSystem,
  hostConfiguration,
  ambientEnvironment,
  clock,
}: ConvergeControllerRequirements): ConvergeControllerResource {
  const home = () => fileSystem.homeDirectory();
  const image = (ansible: string) =>
    ensureImage(
      { processRunner, fileSystem },
      'puni-ansible-controller',
      join(ansible, 'controller'),
    );

  /** Runs `work` with a new private directory holding the node's inventory, removed after. */
  const withInventory = <Value>(play: ControllerPlay, work: (directory: string) => Value) => {
    const directory = mustRun(processRunner, ['mktemp', '-d', '-t', 'puni-converge-XXXXXX']).trim();
    try {
      fileSystem.write(join(directory, 'inventory'), inventoryText(play.node));
      return work(directory);
    } finally {
      processRunner.run(['rm', '-rf', '--', directory], { cwd: '/' });
    }
  };

  /** Refuses when a container for the node already runs: one run at a time per node. */
  const refuseIfRunning = (node: string) => {
    const name = controllerContainerOf(node);
    const running = mustRun(processRunner, [
      'docker',
      'ps',
      '--quiet',
      '--filter',
      `name=^${name}$`,
    ]);
    if (running.trim() !== '') {
      throw new Error(
        `the container ${name} is already running a converge of ${node}; wait for it to end`,
      );
    }
  };

  const playbook = (play: ControllerPlay) => `playbooks/${play.node.type}.yml`;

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
    address(alias, access: SshAccess) {
      const config = access.config === undefined ? [] : ['-F', access.config];
      return hostnameOf(alias, mustRun(processRunner, ['ssh', '-G', ...config, alias]));
    },
    check(play) {
      const tag = image(play.ansible);
      refuseIfRunning(play.node.name);
      withInventory(play, (inventory) => {
        const run = (command: readonly string[]) =>
          mustRun(
            processRunner,
            controllerArguments(tag, { ...play, vars: undefined }, inventory, home(), {}, command),
          );
        run([
          'ansible-playbook',
          '--inventory',
          '/inventory/inventory',
          '--syntax-check',
          playbook(play),
        ]);
        run(['ansible-lint', '--offline', playbook(play)]);
      });
    },
    play(play, mode, telemetry) {
      const tag = image(play.ansible);
      refuseIfRunning(play.node.name);
      const env = {
        ANSIBLE_STDOUT_CALLBACK: 'ansible.posix.json',
        PUNI_ANSIBLE_TRACING: 'true',
        OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
        OTEL_SERVICE_NAME: 'puni-converge',
        ...(telemetry.traceparent === undefined ? {} : { TRACEPARENT: telemetry.traceparent }),
      };
      const command = [
        'ansible-playbook',
        '--inventory',
        '/inventory/inventory',
        ...(mode === 'preview' ? ['--check', '--diff'] : []),
        playbook(play),
      ];
      return withInventory(play, (inventory) => {
        const done = processRunner.run(
          controllerArguments(tag, play, inventory, home(), env, command),
          { cwd: play.ansible },
        );
        if (done.kind === 'unstarted') throw new Error(`docker could not start: ${done.reason}`);
        return readPlayReport(play.node.name, done);
      });
    },
    send(endpoint, body) {
      mustRun(processRunner, [
        ...['curl', '--silent', '--show-error', '--fail', '--max-time', '10'],
        ...['--header', 'content-type: application/json'],
        ...['--data-raw', JSON.stringify(body), `${endpoint}/v1/traces`],
      ]);
    },
    newRunState(node) {
      const directory = join(
        puniCacheDirectory(ambientEnvironment.variables(), home()),
        'converge-runs',
      );
      fileSystem.makeDirectory(directory);
      const stamp = clock.now().toISOString().replaceAll(/[:.]/gu, '');
      return join(directory, `${node}-${stamp}.sqlite`);
    },
  };
}
