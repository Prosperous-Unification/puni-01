import { isRecord } from '@puni-monorepo/shared-checkout';
import type { Env } from '@puni-monorepo/shared-service';
import type { ProfilesFile } from './agent-profiles';
import { type RoundContext, roundsKey } from './agent-rounds';
import type {
  AgentTicket,
  BlockedTask,
  GraphEngineRequirements,
  GraphRunRecord,
  RunStore,
  StepOptions,
  TaskAttempt,
  WorkflowAnswer,
} from './contract';
import type { CompiledWorkflowGraph } from './graph-description';
import { isBlockage, recordTaskEvents } from './graph-attempts';
import { isTicket } from './graph-run-record';
import { envKey } from './graph-tasks';
import { impedimentReason } from './impediments';

/** The channels puni adds to every workflow's state, left out of a finished run's outputs. */
const puniChannelNames = new Set(['puniInputs', 'puniTurns']);

/** The attempts of `attempts` at `task`, oldest first. */
export function attemptsAt(
  attempts: Readonly<Record<string, readonly TaskAttempt[]>>,
  task: string,
): readonly TaskAttempt[] {
  return Object.hasOwn(attempts, task) ? (attempts[task] ?? []) : [];
}

/** The configuration of a step of run `runId` in `env`, and the rounds of its agent tasks. */
export function configOf(runId: string, env: Env, rounds?: RoundContext) {
  return {
    configurable: {
      thread_id: runId,
      [envKey]: env,
      ...(rounds === undefined ? {} : { [roundsKey]: rounds }),
    },
  };
}

/** What one step runs with: the graph, the run's store and record, and where the step stands. */
export interface StepRun {
  readonly graph: CompiledWorkflowGraph;
  readonly store: RunStore;
  readonly env: Env;
  readonly record: GraphRunRecord;
  readonly revision: number;
  readonly input: unknown;
  readonly holder: string;
  readonly lost: AbortSignal;
  readonly profiles: ProfilesFile;
  readonly options: StepOptions;
}

/**
 * Runs one step of a run from its input, recording each task's attempts as its events come and
 * passing what its performed rounds report to the step's observer, writes the record at its
 * revision, and answers where the run stands. A step that lost its lease writes nothing.
 */
export async function advanceStep(
  host: Pick<
    GraphEngineRequirements,
    'ambientEnvironment' | 'secretProviders' | 'agentAdapters'
  > & { readonly now: () => string },
  step: StepRun,
): Promise<{ readonly answer: WorkflowAnswer; readonly record: GraphRunRecord }> {
  const { graph, store, env, record, revision, input } = step;
  const lost =
    step.options.signal === undefined
      ? step.lost
      : AbortSignal.any([step.lost, step.options.signal]);
  const recorder = recordTaskEvents(record, env.actor, host.now);
  const rounds: RoundContext = {
    runId: record.runId,
    holder: step.holder,
    journal: store.journal,
    choice: record.profileChoice,
    profiles: step.profiles,
    adapters: host.agentAdapters,
    workspace: { directory: env.workspace.root, environment: {} },
    ambient: host.ambientEnvironment.variables(),
    host: env.host.id,
    actor: env.actor,
    now: host.now,
    observe: (progress) => step.options.observe?.(progress),
    async resolveSecret(ref) {
      const provider = host.secretProviders.find((candidate) => candidate.name === ref.provider);
      if (provider === undefined) {
        throw new Error(`the host installs no secret provider ${ref.provider}`);
      }
      const { value, lease } = await provider.resolve(ref);
      return {
        value,
        release: async () => {
          if (lease !== undefined) await provider.release?.(lease);
        },
      };
    },
  };
  const config = configOf(record.runId, env, rounds);
  try {
    const events = await graph.stream(input, {
      ...config,
      streamMode: ['tasks', 'custom'],
      signal: lost,
    });
    for await (const event of events) {
      const pair: readonly unknown[] | undefined = Array.isArray(event) ? event : undefined;
      const mode: unknown = pair === undefined ? 'tasks' : pair[0];
      const chunk: unknown = pair === undefined ? event : pair[1];
      if (mode === 'tasks') recorder.take(chunk);
      else if (isRecord(chunk) && chunk['kind'] === 'round' && typeof chunk['task'] === 'string') {
        const { executionKey, tryNumber } = chunk;
        if (typeof executionKey === 'string' && typeof tryNumber === 'number') {
          recorder.noteRound(chunk['task'], { executionKey, tryNumber });
        }
      }
    }
  } catch (cause) {
    if (lost.aborted || recorder.failure() === undefined) throw cause;
  }
  if (lost.aborted) throw lost.reason;
  const { attempts, paused } = recorder.standing();
  const failure = recorder.failure();
  const next: GraphRunRecord = { ...record, attempts, paused };
  await store.records.replace(record.runId, next, revision);
  if (failure !== undefined) {
    const { task, attempt, reason, blocked } = failure;
    return {
      record: next,
      answer: {
        runId: record.runId,
        status: blocked ? 'blocked' : 'failed',
        task,
        attempt,
        reason,
      },
    };
  }
  const state = await graph.getState(config);
  if (state.next.length === 0) {
    const values = isRecord(state.values) ? state.values : {};
    return {
      record: next,
      answer: {
        runId: record.runId,
        status: 'done',
        outputs: Object.fromEntries(
          Object.entries(values).filter(([key]) => !puniChannelNames.has(key)),
        ),
      },
    };
  }
  const tasks: AgentTicket[] = [];
  const blocked: BlockedTask[] = [];
  for (const task of state.tasks) {
    const attempt = attemptsAt(attempts, task.name).at(-1)?.number ?? 1;
    for (const pause of task.interrupts) {
      const { value } = pause;
      if (isBlockage(value)) {
        blocked.push({
          task: value.blocked,
          attempt,
          reason: impedimentReason(value.impediment),
          impediment: value.impediment,
        });
      } else if (isTicket(value)) {
        tasks.push({
          task: value.task,
          attempt,
          performer: value.performer,
          ...(value.step === undefined ? {} : { step: value.step }),
          instructions: value.instructions,
          input: value.input,
          replySchema: value.replySchema,
          ...(value.refusal === undefined ? {} : { refusal: value.refusal }),
          ...(value.workspace === undefined ? {} : { workspace: value.workspace }),
        });
      }
    }
  }
  const [first] = blocked;
  if (tasks.length === 0 && first !== undefined) {
    return {
      record: next,
      answer: {
        runId: record.runId,
        status: 'blocked',
        task: first.task,
        attempt: first.attempt,
        reason: first.reason,
        impediment: first.impediment,
        ...(blocked.length > 1 ? { blocked } : {}),
      },
    };
  }
  return {
    record: next,
    answer: {
      runId: record.runId,
      status: 'needs_agent',
      tasks,
      ...(blocked.length === 0 ? {} : { blocked }),
    },
  };
}
