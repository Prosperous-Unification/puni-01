import { GraphRecursionError } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { Env } from '@puni-monorepo/shared-service';
import type { ProfilesFile } from './agent-profiles';
import { type RoundContext, roundsKey } from './agent-rounds';
import type {
  AgentTicket,
  BlockedTask,
  GraphEngineRequirements,
  GraphRunRecord,
  RunSandbox,
  RunStore,
  StepOptions,
  TaskAttempt,
  WorkflowAnswer,
} from './contract';
import type { CompiledWorkflowGraph } from './graph-description';
import { isBlockage, recordTaskEvents } from './graph-attempts';
import { isTicket } from './graph-run-record';
import { envKey } from './graph-tasks';
import { refuseWorkflow } from './failures';
import { impedimentReason } from './impediments';

/**
 * How many of LangGraph's steps one step of a run takes at most: a performed task's rounds run in
 * one step, so this bounds a judge and an agent that never settle, where LangGraph's own default of
 * 25 would stop an honest task with many rounds.
 */
const stepRoundLimit = 1000;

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

/**
 * `step`'s record with the sandbox its tasks work in, opened when the run is first given a
 * profile, in the kind the run named at its start, else the host's; once opened, every step works
 * in it, even after the run's profiles are dropped. A sandbox that cannot be opened refuses the
 * step naming why.
 */
async function sandboxed(
  sandboxes: GraphEngineRequirements['runSandboxes'],
  step: StepRun,
): Promise<{ readonly record: GraphRunRecord; readonly sandbox: RunSandbox | undefined }> {
  const { record } = step;
  if (record.sandbox === undefined && record.profileChoice === undefined) {
    return { record, sandbox: undefined };
  }
  const kind = record.sandbox?.kind ?? record.sandboxKind ?? step.profiles.sandbox;
  let sandbox: RunSandbox;
  try {
    sandbox = await sandboxes.open({ runId: record.runId, root: step.env.workspace.root, kind });
  } catch (cause) {
    return refuseWorkflow(`the run's ${kind} sandbox cannot be opened: ${describeCause(cause)}`);
  }
  const opened = {
    kind: sandbox.kind,
    directory: sandbox.directory,
    ...(sandbox.baseCommit === undefined ? {} : { baseCommit: sandbox.baseCommit }),
    ...(sandbox.branch === undefined ? {} : { branch: sandbox.branch }),
  };
  return { record: { ...record, sandbox: opened }, sandbox };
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
 * Runs one step of a run from its input, its env naming the run, recording each task's attempts as its events come and
 * passing what its performed rounds report to the step's observer, writes the record at its
 * revision, and answers where the run stands. A step that lost its lease writes nothing.
 */
export async function advanceStep(
  host: Pick<
    GraphEngineRequirements,
    | 'ambientEnvironment'
    | 'secretProviders'
    | 'agentAdapters'
    | 'runSandboxes'
    | 'roundSlots'
    | 'performanceLog'
    | 'processStopper'
  > & { readonly now: () => string },
  step: StepRun,
): Promise<{ readonly answer: WorkflowAnswer; readonly record: GraphRunRecord }> {
  const { graph, store, revision, input } = step;
  const { record, sandbox } = await sandboxed(host.runSandboxes, step);
  const { runId, workflow, startedAt } = record;
  const env: Env = {
    ...step.env,
    ...(sandbox === undefined ? {} : { workspace: { root: sandbox.directory } }),
    run: { runId, workflow, startedAt },
  };
  let turn: Promise<unknown> = Promise.resolve();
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
    workspace: {
      kind: sandbox?.kind ?? 'workspace',
      directory: env.workspace.root,
      environment: sandbox?.environment ?? {},
    },
    ambient: host.ambientEnvironment.variables(),
    host: env.host.id,
    actor: env.actor,
    sandboxes: host.runSandboxes,
    slots: host.roundSlots,
    log: host.performanceLog,
    stopper: host.processStopper,
    inSandbox<Value>(work: () => Promise<Value>): Promise<Value> {
      const next = turn.then(work, work);
      turn = next.catch(() => undefined);
      return next;
    },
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
  let unsettled = false;
  try {
    const events = await graph.stream(input, {
      ...config,
      streamMode: ['tasks', 'custom'],
      signal: lost,
      recursionLimit: stepRoundLimit,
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
    if (cause instanceof GraphRecursionError && !lost.aborted) unsettled = true;
    else if (lost.aborted || recorder.failure() === undefined) throw cause;
  }
  if (lost.aborted) throw lost.reason;
  const { attempts, paused } = recorder.standing();
  const failure = recorder.failure();
  const next: GraphRunRecord = { ...record, attempts, paused };
  await store.records.replace(record.runId, next, revision);
  if (unsettled) {
    return refuseWorkflow(
      `the step ran ${String(stepRoundLimit)} rounds without settling; its attempts are kept, and the next step goes on from its last checkpoint`,
    );
  }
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
