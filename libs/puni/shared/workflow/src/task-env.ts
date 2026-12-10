import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { envOf } from './graph-tasks';

export function taskEnvOf(config: LangGraphRunnableConfig, id: string): PuniServiceCallEnv {
  const env = envOf(config);
  if (env.run === undefined) return env;
  const info: unknown = 'executionInfo' in config ? config.executionInfo : undefined;
  const key: unknown =
    typeof info === 'object' && info !== null ? Reflect.get(info, 'taskId') : undefined;
  return {
    ...env,
    run: { ...env.run, task: id, ...(typeof key === 'string' ? { executionKey: key } : {}) },
  };
}
