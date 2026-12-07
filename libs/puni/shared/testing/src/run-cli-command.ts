import { type PuniCommandBindingTable, runCliCommandDirectly } from '@puni-monorepo/shared-command';
import type {
  PuniServiceCallEnv,
  PuniCommandSignature,
  PuniServiceTable,
} from '@puni-monorepo/shared-service';
import { testEnv } from './call-env';

/** How one command ran in a test: its exit code and everything it printed on each stream. */
export interface PuniTestCliCommandRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs the command at `path` of a group as the command line would: its command and its service,
 * the service called with the env of a test call rooted at `cwd`, or `env` when given, failures
 * explained by `tables.explain` as the app's `explainDefect` does, its output collected.
 */
export async function runTestCliCommand<
  Signatures extends { readonly [Path in keyof Signatures]: PuniCommandSignature },
  Path extends keyof Signatures,
>(
  tables: {
    readonly commands: PuniCommandBindingTable<Signatures>;
    readonly services: PuniServiceTable<Signatures>;
    readonly explain?: (cause: unknown) => string | undefined;
  },
  path: Path,
  request: Signatures[Path]['request'],
  cwd: string,
  env: PuniServiceCallEnv = testEnv(cwd),
): Promise<PuniTestCliCommandRun> {
  let stdout = '';
  let stderr = '';
  const code = await runCliCommandDirectly(
    tables.commands[path],
    tables.services[path],
    env,
    request,
    {
      cwd,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    tables.explain,
  );
  return { code, stdout, stderr };
}
