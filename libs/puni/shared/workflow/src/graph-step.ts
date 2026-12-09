import { GraphRecursionError } from '@langchain/langgraph';
import { isRecord, PuniCheckoutMissing, PuniRegistryMissing } from '@puni-monorepo/shared-checkout';
import {
  describeCause,
  type PuniSpanException,
  settled,
  spanExceptionOf,
  spanExceptionOfReport,
} from '@puni-monorepo/shared-failures';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniSessionAttributes } from './agent-port';
import { labelsOfAgent, type PuniProfilesFile } from './agent-profiles';
import { type PuniRoundContext, roundsKey } from './agent-rounds';
import type { PuniTelemetrySettings } from './round-telemetry';
import { attemptSpan, runSpanOf, sendSpans, stepSpan, stepSpanIds } from './run-spans';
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
import { failuresKey, type PuniTaskFailureSink } from './task-failure';
import { isTicket } from './graph-run-record';
import { envKey, puniChannels } from './graph-tasks';
import { refuseWorkflow, PuniSecretProviderMissing } from './failures';
import { impedimentReason } from './impediments';
import { visitGrantsKey, visitGrantsOf } from './task-visits';

/** A performed task's rounds run in one LangGraph step, whose default limit of 25 would stop an honest task with many rounds. */
const stepRoundLimit = 1000;

const puniChannelNames = new Set(Object.keys(puniChannels));

export function attemptsAt(
  attempts: Readonly<Record<string, readonly PuniTaskAttempt[]>>,
  task: string,
): readonly PuniTaskAttempt[] {
  return Object.hasOwn(attempts, task) ? (attempts[task] ?? []) : [];
}

export function configOf(runId: string, env: PuniServiceCallEnv, rounds?: PuniRoundContext) {
  return {
    configurable: {
      thread_id: runId,
      [envKey]: env,
      ...(rounds === undefined ? {} : { [roundsKey]: rounds }),
    },
  };
}

function recordsOf(
  registry: PuniGraphEngineRequirements['checkoutRegistry'],
  root: string,
): string | undefined {
  try {
    return registry.resolve(registry.locate(root), 'system-records').root;
  } catch (cause) {
    // A directory outside any system, or one whose records are not checked out, files none here.
    if (cause instanceof PuniRegistryMissing || cause instanceof PuniCheckoutMissing) {
      return undefined;
    }
    throw cause;
  }
}

/** Its caller expects records where the run files none. */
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

/** Once opened, every step works in the sandbox, even after the run's profiles are dropped. */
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

export interface PuniRunStepContext {
  readonly graph: PuniCompiledWorkflowGraph;
  readonly store: PuniRunStore;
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

export function sessionAttributesOf(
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

/** A step stopped or ended by an error still writes the record before it throws: its checkpoints keep its tasks' work. A step that lost its lease writes nothing. */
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
    | 'timers'
    | 'ids'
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
    session: sessionAttributesOf(record, env),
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
    timers: host.timers,
    ids: host.ids,
    inSandbox<Value>(work: () => Promise<Value>): Promise<Value> {
      const next = turn.then(work, work);
      turn = settled(next);
      return next;
    },
    now,
    observe: (progress) => step.options.observe?.(progress),
    async resolveSecret(ref) {
      const provider = host.secretProviders.find((candidate) => candidate.name === ref.provider);
      if (provider === undefined) {
        throw new PuniSecretProviderMissing({ details: { provider: ref.provider } });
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
      configurable: {
        ...config.configurable,
        [visitGrantsKey]: visitGrantsOf(record.attempts),
        [failuresKey]: {
          note: (note) => {
            recorder.noteFailure(note);
          },
        } satisfies PuniTaskFailureSink,
      },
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
  const session = sessionAttributesOf(next, env);
  const sendStepSpans = async (status: string, exception?: PuniSpanException): Promise<void> => {
    const end = host.clock.now();
    const parent = stepSpanIds(runId, revision).spanId;
    const spans = [
      ...recorder.ended().map((ended) => attemptSpan(runId, parent, session, ended, end)),
      stepSpan(record, revision, session, { start: began, end }, status, exception),
      ...(status === 'done' ? [runSpanOf(record, session, end, 'done')] : []),
    ];
    await sendSpans(host.traceSender, step.telemetry, spans, step.options.observe);
  };
  let answer: PuniWorkflowAnswer;
  try {
    answer = await answerOf();
  } catch (cause) {
    await sendStepSpans('stopped', spanExceptionOf(cause));
    throw cause;
  }
  const failed =
    answer.status === 'failed' && failure?.report !== undefined
      ? spanExceptionOfReport(failure.report, failure.reason)
      : undefined;
  await sendStepSpans(answer.status, failed);
  return { answer, record: next };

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
