import type { PuniProcessRunner } from './contract';
import { PuniDockerUnstarted } from './failures';
import type { PuniServiceTarget } from './target';

export type PuniDockerRunner = Pick<PuniProcessRunner, 'runAwaited'>;

export interface PuniDockerAnswer {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * The variables docker runs with for `target`: a remote's Docker host over SSH. Local adds none, so
 * a DOCKER_HOST of this machine's own (a rootless daemon) stays in force.
 */
export function dockerEnvironmentOf(target: PuniServiceTarget): Readonly<Record<string, string>> {
  return target.kind === 'remote' ? { DOCKER_HOST: `ssh://${target.sshAlias}` } : {};
}

/** The command line that runs docker with `args` against `target`, for a process started elsewhere. */
export function dockerArgvOf(target: PuniServiceTarget, args: readonly string[]): string[] {
  const settings = Object.entries(dockerEnvironmentOf(target)).map(
    ([name, value]) => `${name}=${value}`,
  );
  return settings.length === 0 ? ['docker', ...args] : ['env', ...settings, 'docker', ...args];
}

/** Runs docker with `args` against `target`, from `/` so no checkout's files reach it. */
export async function runDocker(
  processRunner: PuniDockerRunner,
  target: PuniServiceTarget,
  args: readonly string[],
): Promise<PuniDockerAnswer> {
  const outcome = await processRunner.runAwaited(['docker', ...args], {
    cwd: '/',
    env: dockerEnvironmentOf(target),
  });
  if (outcome.kind === 'unstarted') {
    throw new PuniDockerUnstarted({ details: { reason: outcome.reason } });
  }
  return {
    exitCode: outcome.exitCode,
    stdout: outcome.stdout.trim(),
    stderr: outcome.stderr.trim(),
  };
}
