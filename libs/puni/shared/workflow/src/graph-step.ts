import { GraphRecursionError } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniSessionAttributes } from './agent-port';
import { labelsOfAgent, type PuniProfilesFile } from './agent-profiles';
import { type PuniRoundContext, roundsKey } from './agent-rounds';
import type { PuniTelemetrySettings } from './round-telemetry';
import { attemptSpan, runSpan, sendSpans, stepSpan, stepSpanIds } from './run-spans';
import type {
  PuniAgentTicket,
  PuniBlockedTask,
  PuniGraphEngineRequirements,
  PuniGraphRunRecord,
  PuniRunSandbox,
  PuniRunStore,
  PuniRunStepOptions,
  PuniTaskAttempt,
  PuniWorkflowAnswer,
} from './contract';
import type { PuniCompiledWorkflowGraph } from './graph-description';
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
  attempts: Readonly<Record<string, readonly PuniTaskAttempt[]>>,
  task: string,
): readonly PuniTaskAttempt[] {
  return Object.hasOwn(attempts, task) ? (attempts[task] ?? []) : [];
}

/** The configuration of a step of run `runId` in `env`, and the rounds of its agent tasks. */
export function configOf(runId: string, env: PuniServiceCallEnv, rounds?: PuniRoundContext) {
  return {
    configurable: {
      thread_id: runId,
      [envKey]: env,
      ...(rounds === undefined ? {} : { [roundsKey]: rounds }),
    },
  };
}

/** The records repository of the checkout at `root`, or `undefined` where it cannot be told. */
function recordsOf(
  registry: PuniGraphEngineRequirements['checkoutRegistry'],
  root: string,
): string | undefined {
  try {
    return registry.resolve(registry.locate(root), 'system-records').root;
  } catch {
    return undefined;
  }
}

/**
 * Refuses a step asked for from another checkout than the run's, whose records repository is
 * another one, unless the run works in a records repository: its caller expects records where the
 * run files none.
 */
function judgeOrigin(
  registry: PuniGraphEngineRequirements['checkoutRegistry'],
  { directory, openedFrom = directory, askedFrom }: PuniRunSandbox,
): void {
  if (askedFrom === undefined) return;
  const own = recordsOf(registry, directory);
  const asked = recordsOf(registry, askedFrom);
  if (own === undefined || asked === undefined || own === asked || own === directory) return;
  refuseWorkflow(
    `the run was opened from ${openedFrom} and files its records in ${own}, but ${askedFrom} files its records in ${asked}; continue the run from ${openedFrom}`,
  );
}

/**
 * `step`'s record with the sandbox its tasks work in, opened when the run is first given a
 * profile, in the kind the run named at its start, else the host's; once opened, every step works
 * in it, even after the run's profiles are dropped. Its worktree starts at the commit the run started
 * at. A sandbox that cannot be opened refuses the
 * step naming why, and {@link judgeOrigin} judges where it was asked for from.
 */
async function sandboxed(
  {
    runSandboxes,
    checkoutRegistry,
  }: Pick<PuniGraphEngineRequirements, 'runSandboxes' | 'checkoutRegistry'>,
  step: PuniRunStepContext,
): Promise<{ readonly record: PuniGraphRunRecord; readonly sandbox: PuniRunSandbox | undefined }> {
  const { record } = step;
  if (record.sandbox === undefined && record.profileChoice === undefined) {
    return { record, sandbox: undefined };
  }
  const kind = record.sandbox?.kind ?? record.sandboxKind ?? step.profiles.sandbox;
  let sandbox: PuniRunSandbox;
  try {
    sandbox = await runSandboxes.open({
      runId: record.runId,
      root: step.env.workspace.root,
      kind,
      startCommit: record.startCommit,
      opened: record.sandbox,
    });
  } catch (cause) {
    return refuseWorkflow(`the run's ${kind} sandbox cannot be opened: ${describeCause(cause)}`);
  }
  judgeOrigin(checkoutRegistry, sandbox);
  const opened = {
    kind: sandbox.kind,
    directory: sandbox.directory,
    ...(sandbox.baseCommit === undefined ? {} : { baseCommit: sandbox.baseCommit }),
    ...(sandbox.branch === undefined ? {} : { branch: sandbox.branch }),
    ...(sandbox.openedFrom === undefined ? {} : { openedFrom: sandbox.openedFrom }),
  };
  return { record: { ...record, sandbox: opened }, sandbox };
}

/**
 * The tickets of the tasks paused at a hand-out among `graphTasks`, and the tasks paused at an
 * impediment, each at its open attempt in `attempts`.
 */
function waitingIn(
  graphTasks: readonly {
    readonly name: string;
    readonly interrupts: readonly { readonly id?: string | undefined; value?: unknown }[];
  }[],
  attempts: Readonly<Record<string, readonly PuniTaskAttempt[]>>,
): { readonly tasks: readonly PuniAgentTicket[]; readonly blocked: readonly PuniBlockedTask[] } {
  const tasks: PuniAgentTicket[] = [];
  const blocked: PuniBlockedTask[] = [];
  for (const task of graphTasks) {
    const attempt = attemptsAt(attempts, task.name).at(-1)?.number ?? 1;
    for (const { id, value } of task.interrupts) {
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
          ...(id === undefined ? {} : { pause: id }),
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
  return { tasks, blocked };
}

/**
 * What one step runs with: the graph, the run's store and record, where the step stands, and the
 * host's telemetry settings, which decide whether its rounds send telemetry and where.
 */
export interface PuniRunStepContext {
  readonly graph: PuniCompiledWorkflowGraph;
  readonly store: PuniRunStore;
  /** The absolute path of the run's state file. */
  readonly state: string;
  readonly env: PuniServiceCallEnv;
  readonly record: PuniGraphRunRecord;
  readonly revision: number;
  readonly input: unknown;
  readonly holder: string;
  readonly lost: AbortSignal;
  readonly profiles: PuniProfilesFile;
  readonly telemetry: PuniTelemetrySettings;
  readonly options: PuniRunStepOptions;
}

/**
 * What every agent round of the run `record` belongs to, with `env` its step's: the run, its
 * workflow, the WBS project (the plan), package and item of its subject when it has one, the
 * person or agent who started it and who runs this step, and the host.
 */
export function runSession(
  record: Pick<PuniGraphRunRecord, 'runId' | 'workflow' | 'subject' | 'startedBy'>,
  env: Pick<PuniServiceCallEnv, 'actor' | 'host'>,
): PuniSessionAttributes {
  const { subject } = record;
  return {
    'puni.run.id': record.runId,
    'puni.workflow.name': record.workflow,
    ...(subject === undefined
      ? {}
      : {
          'puni.project.id': subject.projectId,
          'puni.project.revision': String(subject.projectRevision),
          'puni.work_package.id': subject.workPackageId,
          'puni.work_item.id': subject.workItemId,
        }),
    'enduser.id': record.startedBy.id,
    'puni.started_by.kind': record.startedBy.kind,
    'puni.actor.id': env.actor.id,
    'puni.actor.kind': env.actor.kind,
    'host.name': env.host.id,
  };
}

/**
 * Runs one step of a run from its input, its env naming the run, recording each task's attempts as its events come and
 * passing what its performed rounds report to the step's observer, writes the record at its
 * revision, and answers where the run stands. A step that lost its lease writes nothing. A step
 * its caller stopped, or that an error no task reported ended, still writes the record, with the
 * attempts its tasks ended, the profiles chosen and the sandbox opened, before it throws: its
 * checkpoints keep those tasks' work, so the record must keep their attempts.
 *
 * Once the record is written, where the host has telemetry, the step sends a span for each attempt
 * it ended, a child of the step's span; the step's own span, a child of the run's; and, when the
 * run is done, the run's span. A send that fails is reported to the step's observer and never
 * fails the step.
 */
export async function advanceStep(
  host: Pick<
    PuniGraphEngineRequirements,
    | 'ambientEnvironment'
    | 'secretProviders'
    | 'agentAdapters'
    | 'runSandboxes'
    | 'checkoutRegistry'
    | 'roundSlots'
    | 'performanceLog'
    | 'processStopper'
    | 'traceSender'
    | 'clock'
  >,
  step: PuniRunStepContext,
): Promise<{ readonly answer: PuniWorkflowAnswer; readonly record: PuniGraphRunRecord }> {
  const { graph, store, revision, input } = step;
  const now = () => host.clock.now().toISOString();
  const began = host.clock.now();
  const { record, sandbox } = await sandboxed(host, step);
  const { runId, workflow, startedAt, definitionDigest, startCommit, subject } = record;
  const env: PuniServiceCallEnv = {
    ...step.env,
    ...(sandbox === undefined ? {} : { workspace: { root: sandbox.directory } }),
    host: {
      ...step.env.host,
      labels: {
        ...step.env.host.labels,
        ...labelsOfAgent(record.profileChoice, step.profiles),
      },
    },
    run: {
      runId,
      workflow,
      startedAt,
      definitionDigest,
      ...(startCommit === undefined ? {} : { startCommit }),
      ...(subject === undefined ? {} : { subject }),
      state: step.state,
    },
  };
  let turn: Promise<unknown> = Promise.resolve();
  const lost =
    step.options.signal === undefined
      ? step.lost
      : AbortSignal.any([step.lost, step.options.signal]);
  const recorder = recordTaskEvents(record, env.actor, now);
  const rounds: PuniRoundContext = {
    runId: record.runId,
    session: runSession(record, env),
    telemetry: step.telemetry,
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
    now,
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
  let stopped: { readonly cause: unknown } | undefined;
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
    else if (lost.aborted || recorder.failure() === undefined) stopped = { cause };
  }
  if (step.lost.aborted) throw step.lost.reason;
  const { attempts, paused } = recorder.standing();
  const failure = recorder.failure();
  const next: PuniGraphRunRecord = { ...record, attempts, paused };
  await store.records.replace(record.runId, next, revision, step.holder);
  const session = runSession(next, env);
  const sendStepSpans = async (status: string): Promise<void> => {
    const end = host.clock.now();
    const parent = stepSpanIds(runId, revision).spanId;
    const spans = [
      ...recorder.ended().map((ended) => attemptSpan(runId, parent, session, ended, end)),
      stepSpan(record, revision, session, { start: began, end }, status),
      ...(status === 'done' ? [runSpan(record, session, end, 'done')] : []),
    ];
    await sendSpans(host.traceSender, step.telemetry, spans, step.options.observe);
  };
  let answer: PuniWorkflowAnswer;
  try {
    answer = await answerOf();
  } catch (cause) {
    await sendStepSpans('stopped');
    throw cause;
  }
  await sendStepSpans(answer.status);
  return { answer, record: next };

  /** Where the run stands once the step wrote its record; throws when the step ended in error. */
  async function answerOf(): Promise<PuniWorkflowAnswer> {
    if (stopped !== undefined) throw stopped.cause;
    if (lost.aborted) throw lost.reason;
    if (unsettled) {
      return refuseWorkflow(
        `the step ran ${String(stepRoundLimit)} rounds without settling; its attempts are kept, and the next step goes on from its last checkpoint`,
      );
    }
    const state = await graph.getState(config);
    const { tasks, blocked } = waitingIn(state.tasks, attempts);
    if (failure !== undefined) {
      const { task, attempt, reason } = failure;
      return {
        runId,
        status: failure.blocked ? 'blocked' : 'failed',
        task,
        attempt,
        reason,
        ...(tasks.length === 0 ? {} : { tasks }),
        ...(blocked.length === 0 ? {} : { blocked }),
      };
    }
    if (state.next.length === 0) {
      const values = isRecord(state.values) ? state.values : {};
      return {
        runId,
        status: 'done',
        outputs: Object.fromEntries(
          Object.entries(values).filter(([key]) => !puniChannelNames.has(key)),
        ),
      };
    }
    const [first] = blocked;
    if (tasks.length === 0 && first !== undefined) {
      return {
        runId,
        status: 'blocked',
        task: first.task,
        attempt: first.attempt,
        reason: first.reason,
        impediment: first.impediment,
        ...(blocked.length > 1 ? { blocked } : {}),
      };
    }
    return {
      runId,
      status: 'needs_agent',
      tasks,
      ...(blocked.length === 0 ? {} : { blocked }),
    };
  }
}
