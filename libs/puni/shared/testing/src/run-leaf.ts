import { type Commands, runLeafDirectly } from '@puni-monorepo/shared-command';
import type { Env, LeafTypes, Services } from '@puni-monorepo/shared-service';
import { testEnv } from './call-env';

/** How one leaf ran in a test: its exit code and everything it printed on each stream. */
export interface LeafRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs the leaf at `path` of a group as the command line would: its command and its service,
 * the service called with the env of a test call rooted at `cwd`, or `env` when given, its
 * output collected.
 */
export async function runTestLeaf<
  Leaves extends { readonly [Path in keyof Leaves]: LeafTypes },
  Path extends keyof Leaves,
>(
  tables: { readonly commands: Commands<Leaves>; readonly services: Services<Leaves> },
  path: Path,
  request: Leaves[Path]['request'],
  cwd: string,
  env: Env = testEnv(cwd),
): Promise<LeafRun> {
  let stdout = '';
  let stderr = '';
  const code = await runLeafDirectly(tables.commands[path], tables.services[path], env, request, {
    cwd,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}
