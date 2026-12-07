import { afterAll, beforeAll } from 'bun:test';
import { createPuniContainer, puniHostOf } from './composition';
import { runPuni } from './main';

/** How one command line ended: its exit code and everything it printed on each stream. */
export interface PuniTestInProcessCliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The real composition, open, and a way to run command lines against it in this process. */
export interface PuniTestInProcessCli {
  /**
   * Runs `args` from `cwd` as the entrypoint would, without spawning it: the real container, its
   * output collected. A child a command attaches to this terminal writes to the test's own
   * streams, so its output is not collected; a spawned run proves that.
   */
  run(args: readonly string[], cwd: string): Promise<PuniTestInProcessCliRun>;
  /** Closes the container. */
  close(): Promise<void>;
}

/** Opens the real composition for in-process runs; close it once the suite is done. */
export function openInProcessPuni(): PuniTestInProcessCli {
  const container = createPuniContainer();
  return {
    async run(args, cwd) {
      let stdout = '';
      let stderr = '';
      const code = await runPuni(
        args,
        {
          cwd,
          stdout: (text) => {
            stdout += text;
          },
          stderr: (text) => {
            stderr += text;
          },
        },
        puniHostOf(container),
      );
      return { code, stdout, stderr };
    },
    close: () => container.close(),
  };
}

/**
 * Makes the caller of each command line in this test file a person, as `PUNI_ACTOR_KIND=person`
 * says, so it may answer a person's task; puni counts a caller as an agent where nothing says.
 * The variable is put back as it was once the file is done.
 */
export function callerIsAPerson(): void {
  const saved = process.env['PUNI_ACTOR_KIND'];
  beforeAll(() => {
    process.env['PUNI_ACTOR_KIND'] = 'person';
  });
  afterAll(() => {
    if (saved === undefined) Reflect.deleteProperty(process.env, 'PUNI_ACTOR_KIND');
    else process.env['PUNI_ACTOR_KIND'] = saved;
  });
}
