import { afterAll, beforeAll } from 'bun:test';
import { createPuniContainer, puniHostOf } from './composition';
import { runPuni } from './main';

export interface PuniTestInProcessCliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface PuniTestInProcessCli {
  run(args: readonly string[], cwd: string): Promise<PuniTestInProcessCliRun>;
  close(): Promise<void>;
}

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
