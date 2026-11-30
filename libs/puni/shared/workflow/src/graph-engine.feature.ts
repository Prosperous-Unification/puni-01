import { isAbsolute, resolve } from 'node:path';
import { Command } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { Env } from '@puni-monorepo/shared-service';
import type {
  AgentTicket,
  GraphEngineRequirements,
  GraphRunRecord,
  GraphWorkflowEngine,
  TaskAttempt,
  TaskReading,
  TaskStep,
  WorkflowAnswer,
} from './contract';
import { judgeInputs } from './definition';
import {
  type CompiledWorkflowGraph,
  describeGraphWorkflow,
  type GraphWorkflow,
} from './graph-description';
import { envKey } from './graph-tasks';
import { refuseWorkflow, WorkflowStateFailed } from './failures';
import { judgeSubject } from './run-attempts';
import { recordTaskEvents } from './graph-attempts';
import { isTicket, malformed, readRecord } from './graph-run-record';
import { syncRun } from './wbs-sync';

/** How long one step holds its run's lease before another step may take it. */
const leaseMs = 15 * 60 * 1000;

/** The channels puni adds to every workflow's state, left out of a finished run's outputs. */
const puniChannelNames = new Set(['puniInputs', 'puniTurns']);

/** The workspace root of `env`, refused unless absolute. */
function workspaceOf(env: Env): string {
  if (!isAbsolute(env.workspace.root)) {
    refuseWorkflow(`the env's workspace root ${env.workspace.root} is not an absolute path`);
  }
  return env.workspace.root;
}

/** The attempts of `attempts` at `task`, oldest first. */
function attemptsAt(attempts: Readonly<Record<string, readonly TaskAttempt[]>>, task: string) {
  return Object.hasOwn(attempts, task) ? (attempts[task] ?? []) : [];
}

/**
 * The {@link GraphWorkflowEngine} over `runStores`, its instants from `clock`. A step holds its
 * run's lease, compiles the workflow's graph with the run's checkpointer, and streams LangGraph's
 * task events. An attempt is recorded when its task's run ends, started when its start event came
 * (a task paused at a hand-out keeps the attempt it has; a task LangGraph only replays from its
 * saved writes on resume starts and never ends, and records nothing), and its end closes it as
 * `succeeded`, `continued` or `failed` by the reply its `agentTask` took, `failed` or `blocked` by
 * the error it threw, or leaves it open at a hand-out. LangGraph runs independent tasks of a step
 * together. A run is pinned to its workflow's description digest: any change refuses it.
 */
export function createGraphWorkflowEngine({
  runStores,
  clock,
}: GraphEngineRequirements): GraphWorkflowEngine {
  const now = () => clock.now().toISOString();

  /** Opens the store at `state` for `work`, closed after it; a store that cannot open is a defect. */
  async function withStore<Value>(
    env: Env,
    state: string,
    work: (store: Awaited<ReturnType<typeof runStores.open>>, path: string) => Promise<Value>,
  ): Promise<Value> {
    const path = resolve(workspaceOf(env), state);
    let store;
    try {
      store = await runStores.open({ kind: 'sqlite', path });
    } catch (cause) {
      throw new WorkflowStateFailed({ details: { reason: describeCause(cause) }, cause });
    }
    try {
      return await work(store, path);
    } finally {
      await store.close();
    }
  }

  /** The one run the store at `path` keeps, refused when it keeps none. */
  async function runIdOf(
    store: Awaited<ReturnType<typeof runStores.open>>,
    path: string,
  ): Promise<string> {
    const [runId, ...more] = await store.records.list();
    if (runId === undefined)
      return refuseWorkflow(`${path} keeps no run; start one with workflow run`);
    if (more.length > 0) malformed(path, `keeps ${String(more.length + 1)} runs where one belongs`);
    return runId;
  }

  /** Runs `work` holding run `runId`'s lease; a lease another step holds is refused naming it. */
  async function leased<Value>(
    store: Awaited<ReturnType<typeof runStores.open>>,
    runId: string,
    work: () => Promise<Value>,
  ): Promise<Value> {
    const holder = crypto.randomUUID();
    const at = clock.now().getTime();
    const taken = await store.records.lease(runId, holder, at, at + leaseMs);
    if (taken !== undefined) {
      refuseWorkflow(
        `another step holds the run ${runId} until ${new Date(taken.until).toISOString()}; wait for it`,
      );
    }
    try {
      return await work();
    } finally {
      await store.records.release(runId, holder);
    }
  }

  /** The record of run `runId` at its revision, refused when it is another workflow's or definition's. */
  async function recordOf<Sdk>(
    store: Awaited<ReturnType<typeof runStores.open>>,
    path: string,
    runId: string,
    workflow: GraphWorkflow<Sdk>,
    digest: string,
  ) {
    const stored = await store.records.read(runId);
    if (stored === undefined)
      return malformed(path, `lists the run ${runId} but keeps no record of it`);
    const record = readRecord(stored.record, path);
    if (record.workflow !== workflow.name) {
      refuseWorkflow(
        `the run kept in ${path} is a run of ${record.workflow}, not ${workflow.name}`,
      );
    }
    if (record.definitionDigest !== digest) {
      refuseWorkflow(
        `the workflow ${workflow.name} changed since the run kept in ${path} started; finish it with the earlier definition or start a new run`,
      );
    }
    return { record, revision: stored.revision };
  }

  /** The digest and step tasks of `workflow` built over `sdk`, refused when puni cannot read it. */
  function describe<Sdk>(workflow: GraphWorkflow<Sdk>, sdk: Sdk) {
    const read = describeGraphWorkflow(workflow, sdk);
    if ('problem' in read) return refuseWorkflow(read.problem);
    const steps: Record<string, TaskStep> = {};
    for (const task of read.description.tasks)
      if (task.step !== undefined) steps[task.id] = task.step;
    return { description: read.description, steps };
  }

  /** The configuration of a step of run `runId` in `env`. */
  const configOf = (runId: string, env: Env) => ({
    configurable: { thread_id: runId, [envKey]: env },
  });

  /**
   * Runs one step of `graph` from `input`, recording each task's attempts in `record` as its events
   * come, writes the record at `revision`, and answers where the run stands.
   */
  async function advance(
    graph: CompiledWorkflowGraph,
    store: Awaited<ReturnType<typeof runStores.open>>,
    step: Env,
    record: GraphRunRecord,
    revision: number,
    input: unknown,
  ): Promise<{ readonly answer: WorkflowAnswer; readonly record: GraphRunRecord }> {
    const recorder = recordTaskEvents(record, step.actor, now);
    const config = configOf(record.runId, step);
    try {
      for await (const event of await graph.stream(input, { ...config, streamMode: 'tasks' })) {
        recorder.take(event);
      }
    } catch (cause) {
      if (recorder.failure() === undefined) throw cause;
    }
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
    const tasks = state.tasks.flatMap((task) =>
      task.interrupts.flatMap((pause): AgentTicket[] => {
        if (!isTicket(pause.value)) return [];
        const ticket = pause.value;
        return [
          {
            task: ticket.task,
            attempt: attemptsAt(attempts, task.name).at(-1)?.number ?? 1,
            performer: ticket.performer,
            ...(ticket.step === undefined ? {} : { step: ticket.step }),
            instructions: ticket.instructions,
            input: ticket.input,
            replySchema: ticket.replySchema,
          },
        ];
      }),
    );
    return { record: next, answer: { runId: record.runId, status: 'needs_agent', tasks } };
  }

  /** The graph of `workflow` over `sdk`, compiled with `store`'s checkpointer. */
  const compiled = <Sdk>(
    workflow: GraphWorkflow<Sdk>,
    sdk: Sdk,
    store: Awaited<ReturnType<typeof runStores.open>>,
  ) => workflow.build(sdk).compile({ checkpointer: store.checkpointer });

  return {
    async start(workflow, sdk, { inputs, env, state, subject }) {
      const { description } = describe(workflow, sdk);
      judgeInputs(workflow, inputs);
      judgeSubject(subject);
      return withStore(env, state, async (store, path) => {
        if ((await store.records.list()).length > 0) {
          refuseWorkflow(`${path} already keeps a run; give a new path to start a run`);
        }
        const record: GraphRunRecord = {
          version: 3,
          runId: crypto.randomUUID(),
          workflow: workflow.name,
          definitionDigest: description.digest,
          ...(subject === undefined ? {} : { subject }),
          startedAt: now(),
          startedBy: env.actor,
          inputs,
          env,
          attempts: {},
          paused: [],
        };
        await store.records.create(record.runId, record);
        return leased(store, record.runId, async () => {
          const graph = compiled(workflow, sdk, store);
          return (await advance(graph, store, env, record, 1, { puniInputs: inputs })).answer;
        });
      });
    },
    async next(workflow, sdk, env, state) {
      const { description } = describe(workflow, sdk);
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        return leased(store, runId, async () => {
          const { record, revision } = await recordOf(
            store,
            path,
            runId,
            workflow,
            description.digest,
          );
          const graph = compiled(workflow, sdk, store);
          return (await advance(graph, store, env, record, revision, null)).answer;
        });
      });
    },
    async submit(workflow, sdk, env, { state, task, attempt, reply }) {
      const { description } = describe(workflow, sdk);
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        return leased(store, runId, async () => {
          const { record, revision } = await recordOf(
            store,
            path,
            runId,
            workflow,
            description.digest,
          );
          const graph = compiled(workflow, sdk, store);
          const standing = await graph.getState(configOf(runId, env));
          const waiting = standing.tasks.flatMap((graphTask) =>
            graphTask.interrupts.flatMap((pause) =>
              isTicket(pause.value) && pause.value.task === task && pause.id !== undefined
                ? [{ graphTask: graphTask.name, pauseId: pause.id }]
                : [],
            ),
          );
          const [pending] = waiting;
          if (pending === undefined)
            refuseWorkflow(`the task ${task} of this run is not waiting for a reply`);
          const open = attemptsAt(record.attempts, pending.graphTask).at(-1);
          if (attempt !== undefined && open !== undefined && attempt !== open.number) {
            refuseWorkflow(
              `the reply is for attempt ${String(attempt)} of the task ${task}, but attempt ${String(open.number)} is open; it is stale`,
            );
          }
          const stepped = await advance(
            graph,
            store,
            env,
            record,
            revision,
            new Command({ resume: { [pending.pauseId]: reply } }),
          );
          const ended = attemptsAt(stepped.record.attempts, pending.graphTask).find(
            (candidate) => candidate.number === open?.number,
          );
          if (
            stepped.answer.status === 'needs_agent' &&
            ended?.outcome === 'failed' &&
            ended.reason !== undefined
          ) {
            return { ...stepped.answer, refused: { task, reason: ended.reason } };
          }
          return stepped.answer;
        });
      });
    },
    async report(workflow, sdk, env, state) {
      const { description } = describe(workflow, sdk);
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        const { record } = await recordOf(store, path, runId, workflow, description.digest);
        const standing = await compiled(workflow, sdk, store).getState(configOf(runId, env));
        const readingOf = (task: string): TaskReading => {
          const last = attemptsAt(record.attempts, task).at(-1);
          if (last !== undefined && last.outcome === undefined) return 'in_progress';
          if (standing.next.includes(task))
            return last?.outcome === 'blocked' || last?.outcome === 'failed'
              ? last.outcome
              : 'ready';
          if (last?.outcome === 'succeeded') return 'done';
          if (last?.outcome === 'blocked' || last?.outcome === 'failed') return last.outcome;
          return 'waiting';
        };
        return {
          runId,
          workflow: record.workflow,
          definitionDigest: record.definitionDigest,
          ...(record.subject === undefined ? {} : { subject: record.subject }),
          startedAt: record.startedAt,
          startedBy: record.startedBy,
          tasks: description.tasks.map(({ id, step }) => ({
            task: id,
            ...(step === undefined ? {} : { step }),
            reading: readingOf(id),
            attempts: attemptsAt(record.attempts, id),
          })),
        };
      });
    },
    async syncToWbs(workflow, sdk, env, state, target) {
      const { description, steps } = describe(workflow, sdk);
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        return leased(store, runId, async () => {
          const { record, revision } = await recordOf(
            store,
            path,
            runId,
            workflow,
            description.digest,
          );
          const finished = Object.fromEntries(
            Object.keys(steps).flatMap((task) =>
              attemptsAt(record.attempts, task).at(-1)?.outcome === 'succeeded'
                ? [[task, true]]
                : [],
            ),
          );
          const synced = await syncRun(steps, { ...record, outputs: finished }, path, target);
          if (synced.marks !== undefined) {
            await store.records.replace(runId, { ...record, wbsSync: synced.marks }, revision);
          }
          return synced.report;
        });
      });
    },
    async workflowOf(env, state) {
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        const stored = await store.records.read(runId);
        if (stored === undefined)
          return malformed(path, `lists the run ${runId} but keeps no record of it`);
        return readRecord(stored.record, path).workflow;
      });
    },
  };
}
