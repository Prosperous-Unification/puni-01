import { createTomlParser } from '@puni-monorepo/shared-adapters';
import { DiBag } from 'di-bag';
import {
  createMemoryFileSystem,
  fixedInstant,
  type PuniMemoryFileSystemOptions,
  type PuniMemoryTree,
} from './memory-file-system';
import { createMemoryGit, type PuniMemoryGitOptions } from './memory-git';
import { createCountingIds, createManualTimers } from './timers';
import type {
  PuniAttachedProcessOutcome,
  PuniClock,
  PuniFileSystem,
  PuniGit,
  PuniIds,
  PuniTimers,
  PuniProcessOutcome,
  PuniProcessRunner,
  PuniTomlParser,
} from '@puni-monorepo/shared-ports';

export interface PuniMemoryHostOptions extends PuniMemoryGitOptions, PuniMemoryFileSystemOptions {
  readonly processes?: Readonly<Record<string, PuniProcessOutcome>>;
  readonly attached?: Readonly<Record<string, number>>;
  readonly now?: Date;
}

export function createMemoryProcessRunner(
  processes: Readonly<Record<string, PuniProcessOutcome>> = {},
  attached: Readonly<Record<string, number>> = {},
): PuniProcessRunner & { readonly attachedRuns: (readonly string[])[] } {
  const unstarted = (argv: readonly string[]) =>
    ({ kind: 'unstarted', reason: `${argv.join(' ')} is not in the memory host` }) as const;
  const attachedRuns: (readonly string[])[] = [];
  return {
    attachedRuns,
    run: (argv) => processes[argv.join(' ')] ?? unstarted(argv),
    runAwaited: (argv) => Promise.resolve(processes[argv.join(' ')] ?? unstarted(argv)),
    runAttached(argv): PuniAttachedProcessOutcome {
      attachedRuns.push([...argv]);
      const exitCode = attached[argv.join(' ')];
      return exitCode === undefined ? unstarted(argv) : { kind: 'exited', exitCode };
    },
  };
}

export function createMemoryHost(tree: PuniMemoryTree, options: PuniMemoryHostOptions = {}) {
  const fileSystem = createMemoryFileSystem(tree, options);
  const git = createMemoryGit(fileSystem, options);
  const processRunner = createMemoryProcessRunner(options.processes, options.attached);
  const now = options.now ?? fixedInstant;
  const clock: PuniClock = { now: () => new Date(now) };
  const timers = createManualTimers();
  const ids = createCountingIds();
  const services = {
    fileSystem: (): PuniFileSystem => fileSystem,
    git: (): PuniGit => git,
    processRunner: (): PuniProcessRunner => processRunner,
    clock: (): PuniClock => clock,
    timers: (): PuniTimers => timers.timers,
    ids: (): PuniIds => ids,
    tomlParser: (): PuniTomlParser => createTomlParser(),
  };
  return {
    nodes: fileSystem.nodes,
    stage: (absolute: string) => {
      git.stage(absolute);
    },
    timers,
    attachedRuns: processRunner.attachedRuns,
    services,
    providers: {
      fileSystem: DiBag.providerWithLifetime({ provider: services.fileSystem, lifetime: shared }),
      git: DiBag.providerWithLifetime({ provider: services.git, lifetime: shared }),
      processRunner: DiBag.providerWithLifetime({
        provider: services.processRunner,
        lifetime: shared,
      }),
      clock: DiBag.providerWithLifetime({ provider: services.clock, lifetime: shared }),
      timers: DiBag.providerWithLifetime({ provider: services.timers, lifetime: shared }),
      ids: DiBag.providerWithLifetime({ provider: services.ids, lifetime: shared }),
    },
  };
}

const shared = 'singleton:one-per-container-tree';

export type PuniMemoryHost = ReturnType<typeof createMemoryHost>;
