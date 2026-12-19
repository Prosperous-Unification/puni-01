import { corj, longTextCorj } from '@puni-monorepo/shared-failures';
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
  PuniIds,
  PuniProcessOutcome,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { readTelemetryFile, sha256 } from '@puni-monorepo/shared-workflow';
import { ansibleDirectoryOf } from './ansible-directory';
import { controllerArguments, controllerContainerOf } from './controller-run';
import { createConvergePlay, createTestVmApply } from './converge-play.resource';
import { createNodeVerify } from './verify-play.resource';
import { ensureImage, mustRun } from './container-images.resource';
import type { PuniConvergeNode, PuniConvergeTarget } from '@puni-monorepo/shared-converge';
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
import { infraTestStampPath, stampRefusal } from './infra-tests';
import { ciHostRefusalAt, refuserOf } from './node-inventory.resource';
import { nodeInventoryPath, puniCacheDirectory, testInventoryFile } from './nodes';
import { clusterPlacementOf, placementFilePath, readPlacementFile } from './placement';
import { readVars, scanPlaybooks } from './play-guards';
import { inventoryText } from './play-report';
import { createMachinePins } from './machine-pins.resource';
import { hostnameOf, readSshTarget } from './ssh-target';

/** Host inputs include ids so concurrent runs get distinct private journals. */
export interface PuniConvergeControllerRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly hostConfiguration: PuniHostConfiguration;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly clock: PuniClock;
  readonly ids: PuniIds;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly nodeInventory: PuniNodeInventoryResource;
  readonly testVms: PuniTestVmsResource;
}

/** Keeps the play output in a private cache file and requires Git to ignore the default apply journal. */
export function createConvergeController({
  processRunner,
  fileSystem,
  hostConfiguration,
  ambientEnvironment,
  clock,
  ids,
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

  const trees = ['infra/ansible', 'infra/cluster'];

  const withTree = async <Value>(
    cwd: string,
    commit: string,
    work: (directory: string, ansible: string) => Promise<Value>,
  ): Promise<Value> => {
    const repository = repositoryOf(cwd);
    // A commit from before infra/cluster has none to archive beside its playbooks.
    const held = run(['git', '-C', repository, 'ls-tree', '--name-only', commit, '--', ...trees]);
    const archived = trees.filter((path) => held.split('\n').includes(path));
    if (!archived.includes('infra/ansible'))
      refuse(`${commit.slice(0, 12)} holds no infra/ansible`);
    const directory = run(['mktemp', '-d', '-t', 'puni-converge-XXXXXX']).trim();
    try {
      const tar = join(directory, 'tree.tar');
      run([
        ...['git', '-C', repository, 'archive', '--format=tar', '--output', tar],
        commit,
        ...archived,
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
      // A real node's play outputs more than corj scrubs in one piece.
      longTextCorj.scrubText(
        done.kind === 'unstarted' ? done.reason : `${done.stdout}\n${done.stderr}`,
      ),
    );
    return path;
  };

  const runContainer = async (
    node: string,
    argv: readonly string[],
    cwd: string,
    signal: AbortSignal | undefined,
    lastCheck: () => void = () => undefined,
  ) => {
    const name = controllerContainerOf(node);
    const running = run(['docker', 'ps', '--quiet', '--filter', `name=^${name}$`]);
    if (running.trim() !== '') {
      refuse(`the container ${name} is already running a converge of ${node}; wait for it to end`);
    }
    lastCheck();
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

  const { machineOf } = createMachinePins({ processRunner, fileSystem, testVms, sshSettings });

  // puniManagedFrom is read only from what the records' branch holds, committed, pushed and not behind.
  const releaseCommitted = (target: PuniConvergeTarget) => {
    const { root } = checkoutRegistry.resolve(
      checkoutRegistry.locate(target.cwd),
      'system-records',
    );
    const where = `${nodeInventoryPath} in ${root}`;
    const fetched = processRunner.run(['git', '-C', root, 'fetch', '--quiet'], { cwd: '/' });
    if (fetched.kind !== 'exited' || fetched.exitCode !== 0) {
      refuse(
        `git fetch in ${root} failed, so whether puniManagedFrom was withdrawn upstream is unknown: ${fetched.kind === 'exited' ? corj.scrubText(fetched.stderr.trim()) : fetched.reason}`,
      );
    }
    if (run(['git', '-C', root, 'status', '--porcelain', '--', nodeInventoryPath]).trim() !== '') {
      refuse(
        `${where} has changes that are not committed; puniManagedFrom counts once committed and pushed`,
      );
    }
    const ahead = processRunner.run(
      ['git', '-C', root, 'rev-list', '--count', '@{upstream}..HEAD', '--', nodeInventoryPath],
      { cwd: '/' },
    );
    if (ahead.kind !== 'exited' || ahead.exitCode !== 0) {
      refuse(
        `${root} has no upstream branch, so whether ${nodeInventoryPath} is pushed is unknown`,
      );
    }
    if (ahead.kind === 'exited' && ahead.stdout.trim() !== '0') {
      refuse(
        `${where} has commits that are not pushed; puniManagedFrom counts once committed and pushed`,
      );
    }
    const behind = run([
      ...['git', '-C', root, 'rev-list', '--count', 'HEAD..@{upstream}'],
      ...['--', nodeInventoryPath],
    ]);
    if (behind.trim() !== '0') {
      refuse(
        `${where} is behind its upstream branch, which may withdraw a puniManagedFrom; pull first`,
      );
    }
  };

  const recordsOf = (cwd: string) => {
    const records = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-records');
    return { root: records.root, files: checkoutFiles.open(records.root, records.type) };
  };

  const node = (target: PuniConvergeTarget): PuniConvergeNode => {
    let found;
    if (target.inventory === 'test-vms') {
      found = nodeInventory.findTestVm(testVms.directory(), target.node);
    } else {
      found = nodeInventory.find(recordsOf(target.cwd).files, target.node);
    }
    if (found.type === undefined) throw new PuniNodeTypeMissing({ details: { name: found.name } });
    const settings = sshSettings(found.ssh, target.inventory);
    const isTestMachine = found.test === true;
    const read = isTestMachine ? readSshTarget(found.ssh, settings) : undefined;
    return {
      name: found.name,
      type: found.type,
      isTestMachine,
      puniManaged:
        found.puniManagedFrom !== undefined &&
        Date.parse(found.puniManagedFrom) <= clock.now().getTime(),
      ssh: found.ssh,
      address: hostnameOf(settings) ?? '',
      ...(read !== undefined && 'refused' in read ? { addressRefusal: read.refused } : {}),
    };
  };

  const placementOf = (target: PuniConvergeTarget, commit: string) => {
    const git = (...args: string[]) => run(['git', '-C', repositoryOf(target.cwd), ...args]);
    // A commit from before the placement labels has no file: its roles read none.
    if (git('ls-tree', '--name-only', commit, '--', placementFilePath).trim() === '') return;
    const vms = testVms.directory();
    const records = target.inventory === 'records' ? recordsOf(target.cwd) : undefined;
    const path = records ? nodeInventoryPath : join(vms, testInventoryFile);
    const file = records ? join(records.root, path) : path;
    const nodes = records ? nodeInventory.list(records.files) : nodeInventory.listTestVms(vms);
    const placement = readPlacementFile(git('show', `${commit}:${placementFilePath}`), (problem) =>
      refuse(`${placementFilePath} at ${commit.slice(0, 12)} ${problem}`),
    );
    const placed = clusterPlacementOf(nodes, placement, refuserOf(file, path));
    const refusal = ciHostRefusalAt(nodes, git, commit);
    return refusal === undefined ? placed : refuserOf(file, path)(refusal);
  };

  const varsOf = (target: PuniConvergeTarget) => {
    if (target.vars === undefined) return { sha256: '', vars: undefined };
    const text = fileSystem.readText(target.vars);
    const read = readVars(target.vars, text);
    if ('refused' in read) return refuse(read.refused);
    return { sha256: sha256(text), vars: read.vars };
  };

  const treeOf = (cwd: string, commit: string) =>
    run([
      'git',
      '-C',
      checkoutRegistry.locate(cwd).root,
      'rev-parse',
      '--verify',
      `${commit}:infra/ansible`,
    ]).trim();

  const stampGate = (cwd: string, commit: string, read: PuniConvergeNode) => {
    if (read.isTestMachine) return undefined;
    const path = infraTestStampPath(cache(), read.type);
    const quick = infraTestStampPath(cache(), read.type, 'quick');
    const textOf = (file: string) =>
      fileSystem.exists(file) ? fileSystem.readText(file) : undefined;
    return stampRefusal({
      node: read,
      tree: treeOf(cwd, commit),
      path,
      stampText: textOf(path),
      quickText: textOf(quick),
    });
  };

  const playTools = {
    ...{ processRunner, fileSystem, ambientEnvironment, home, refuse, node, machineOf },
    ...{ releaseCommitted, varsOf, withTree, runContainer, writeLog, stamp, stampGate },
    placementOf,
    testVmsDirectory: () => testVms.directory(),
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
          inventoryText({
            name: read.name,
            type: read.type,
            host: read.ssh,
            test: read.isTestMachine,
          }),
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
    play: createConvergePlay(playTools),
    testApply: createTestVmApply(playTools),
    verify: createNodeVerify(playTools),
    treeOf,
    withTestedTree: (cwd, commit, work) => withTree(cwd, commit, (_, ansible) => work(ansible)),
    changedSince(cwd, base, commit) {
      const root = checkoutRegistry.locate(cwd).root;
      const prefix = 'infra/ansible/';
      const known = processRunner.run(['git', '-C', root, 'cat-file', '-e', `${base}^{commit}`], {
        cwd: '/',
      });
      if (known.kind !== 'exited' || known.exitCode !== 0) {
        refuse(
          `a quick test compares against the commit of the last passing full test, ${base.slice(0, 12)}, and ${root} does not hold it; run puni dash ops vm test without --quick`,
        );
      }
      // Without renames, a file moved out of a role names that role too.
      const argv = [
        'diff',
        '--no-renames',
        '--name-only',
        '-z',
        base,
        commit,
        '--',
        'infra/ansible',
      ];
      return run(['git', '-C', root, ...argv])
        .split('\0')
        .filter((path) => path.startsWith(prefix))
        .map((path) => path.slice(prefix.length));
    },
    stampGate,
    newRunState(cwd) {
      const records = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-records');
      const directory = join(
        records.root,
        'dash',
        'runs',
        `${clock.now().toISOString().slice(0, 10)}-converge-${ids.unique()}`,
      );
      const ignored = processRunner.run(['git', 'check-ignore', '-q', '--', directory], {
        cwd: records.root,
      });
      if (ignored.kind === 'unstarted')
        refuse(`git check-ignore could not start: ${ignored.reason}`);
      if (ignored.kind === 'exited' && ignored.exitCode === 1) {
        refuse(
          'dash/runs is not ignored by the records checkout; ignore it before starting an apply',
        );
      }
      if (ignored.kind === 'exited' && ignored.exitCode !== 0)
        refuse(
          `git check-ignore failed for dash/runs: ${ignored.stderr.trim() || String(ignored.exitCode)}`,
        );
      fileSystem.makeDirectory(directory, 0o700);
      return join(directory, 'state.sqlite');
    },
  };
}
