import { isAbsolute, resolve } from 'node:path';
import { Command } from '@langchain/langgraph';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { Env } from '@puni-monorepo/shared-service';
import type {
  GraphEngineRequirements,
  GraphRunRecord,
  GraphWorkflowEngine,
  RunStore,
  StepOptions,
  TaskReading,
  TaskStep,
  WorkflowDescription,
} from './contract';
import { judgeInputs } from './definition';
import {
  type CompiledWorkflowGraph,
  describeGraphWorkflow,
  type GraphWorkflow,
} from './graph-description';
import { runDigestOf } from './run-digest';
import { refuseWorkflow, WorkflowStateFailed } from './failures';
import { judgeSubject } from './run-attempts';
import { noProfiles, type ProfilesFile, readProfilesFile } from './agent-profiles';
import { advanceStep, attemptsAt, configOf } from './graph-step';
import { isTicket, malformed, readRecord } from './graph-run-record';
import { holdingLease, type StepLease } from './graph-lease';
import { syncRun } from './wbs-sync';
import { cancelledRecord, refuseEnded, stopRounds } from './run-cancel';

/** The workspace root of `env`, refused unless absolute. */
function workspaceOf(env: Env): string {
  if (!isAbsolute(env.workspace.root)) {
    refuseWorkflow(`the env's workspace root ${env.workspace.root} is not an absolute path`);
  }
  return env.workspace.root;
}

/**
 * The {@link GraphWorkflowEngine} over `runStores`, its instants from `clock`. A step holds its
 * run's lease, compiles the workflow's graph with the run's checkpointer, and streams LangGraph's
 * task events. An attempt is recorded when its task's run ends, started when its start event came
 * (a task paused at a hand-out keeps the attempt it has; a task LangGraph only replays from its
 * saved writes on resume starts and never ends, and records nothing), and its end closes it as
 * `succeeded`, `continued` or `failed` by the reply its `agentTask` took, `failed` or `blocked` by
 * the error it threw, or leaves it open at a hand-out. LangGraph runs independent tasks of a step
 * together. A run is pinned to its workflow's run digest: a change to what it runs refuses it,
 * and a change to the workflow's wording does not.
 */
export function createGraphWorkflowEngine({
  runStores,
  clock,
  timers,
  hostConfiguration,
  ambientEnvironment,
  secretProviders,
  agentAdapters,
  runSandboxes,
  checkoutRegistry,
  roundSlots,
  performanceLog,
  processStopper,
}: GraphEngineRequirements): GraphWorkflowEngine {
  const now = () => clock.now().toISOString();

  /** Opens the store at `state` for `work`, closed after it; a store that cannot open is a defect. */
  async function withStore<Value>(
    env: Env,
    state: string,
    work: (store: RunStore, path: string) => Promise<Value>,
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
  async function runIdOf(store: RunStore, path: string): Promise<string> {
    const [runId, ...more] = await store.records.list();
    if (runId === undefined)
      return refuseWorkflow(`${path} keeps no run; start one with workflow run`);
    if (more.length > 0) malformed(path, `keeps ${String(more.length + 1)} runs where one belongs`);
    return runId;
  }

  /** Runs `work` holding run `runId`'s lease in `store`, as {@link holdingLease} says. */
  const leased = <Value>(
    store: RunStore,
    runId: string,
    work: (lease: StepLease) => Promise<Value>,
  ): Promise<Value> => holdingLease({ records: store.records, clock, timers }, runId, work);

  /**
   * The record of run `runId` at its revision, refused when it is another workflow's, or when what
   * the run depends on changed: its run digest, or, for a record from before run digests, the
   * whole description digest.
   */
  async function recordOf<Sdk>(
    store: RunStore,
    path: string,
    runId: string,
    workflow: GraphWorkflow<Sdk>,
    description: WorkflowDescription,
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
    const changed =
      record.runDigest === undefined
        ? record.definitionDigest !== description.digest
        : record.runDigest !== runDigestOf(description);
    if (changed) {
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

  /**
   * The profiles file of this host, read once per step; a run that performs with profiles from a
   * file that cannot be read is refused naming why.
   */
  async function profilesFor(record: GraphRunRecord): Promise<ProfilesFile> {
    let raw: unknown;
    try {
      raw = await hostConfiguration.read('profiles');
    } catch (cause) {
      if (record.profileChoice === undefined) return noProfiles;
      return refuseWorkflow(`the host's profiles cannot be read: ${describeCause(cause)}`);
    }
    const read = readProfilesFile(raw);
    if ('value' in read) return read.value;
    if (record.profileChoice === undefined) return noProfiles;
    return refuseWorkflow(`the host's profiles file cannot be used: ${read.problem}`);
  }

  /** `record` with the profiles `options` choose from this step on, the change kept, by `env`'s actor. */
  function choosing(record: GraphRunRecord, env: Env, options: StepOptions): GraphRunRecord {
    if (options.profileChoice === undefined) return record;
    return {
      ...record,
      profileChoice: options.profileChoice ?? undefined,
      profileChanges: [
        ...(record.profileChanges ?? []),
        { at: now(), by: env.actor, choice: options.profileChoice },
      ],
    };
  }

  /**
   * Runs one step of `graph` from `input`, as {@link advanceStep} says. A step that ends the run
   * done closes its worktree, keeping its branch while it holds work no other ref holds.
   */
  async function advance(
    graph: CompiledWorkflowGraph,
    store: RunStore,
    state: string,
    env: Env,
    record: GraphRunRecord,
    revision: number,
    input: unknown,
    lease: StepLease,
    options: StepOptions,
  ) {
    const stepped = await advanceStep(
      {
        ambientEnvironment,
        secretProviders,
        agentAdapters,
        runSandboxes,
        checkoutRegistry,
        roundSlots,
        performanceLog,
        processStopper,
        now,
      },
      {
        graph,
        store,
        state,
        env,
        record,
        revision,
        input,
        holder: lease.holder,
        lost: lease.lost,
        profiles: await profilesFor(record),
        options,
      },
    );
    const { sandbox } = stepped.record;
    if (stepped.answer.status === 'done' && sandbox?.kind === 'worktree') {
      const root = sandbox.openedFrom ?? env.workspace.root;
      await runSandboxes.close({ runId: record.runId, root, keepWork: true });
    }
    return stepped;
  }

  /**
   * The graph of `workflow` over `sdk`, compiled with `store`'s checkpointer: fenced by the
   * lease `holder` holds when a step runs it, so nothing it writes is kept once the lease is lost.
   */
  const compiled = <Sdk>(
    workflow: GraphWorkflow<Sdk>,
    sdk: Sdk,
    store: RunStore,
    holder?: string,
  ) =>
    workflow.build(sdk).compile({
      checkpointer: holder === undefined ? store.checkpointer : store.checkpointerFor(holder),
    });

  return {
    async start(workflow, sdk, { inputs, env, state, subject, sandbox, ...options }) {
      const { description } = describe(workflow, sdk);
      judgeInputs(workflow, inputs);
      judgeSubject(subject);
      return withStore(env, state, async (store, path) => {
        if ((await store.records.list()).length > 0) {
          refuseWorkflow(`${path} already keeps a run; give a new path to start a run`);
        }
        const startCommit = await runSandboxes.headOf(workspaceOf(env));
        const record: GraphRunRecord = choosing(
          {
            version: 5,
            ...(sandbox === undefined ? {} : { sandboxKind: sandbox }),
            runId: crypto.randomUUID(),
            workflow: workflow.name,
            definitionDigest: description.digest,
            runDigest: runDigestOf(description),
            ...(subject === undefined ? {} : { subject }),
            startedAt: now(),
            startedBy: env.actor,
            inputs,
            env,
            attempts: {},
            paused: [],
            ...(startCommit === undefined ? {} : { startCommit }),
          },
          env,
          options,
        );
        await profilesFor(record);
        await store.records.create(record.runId, record);
        return leased(store, record.runId, async (lease) => {
          const graph = compiled(workflow, sdk, store, lease.holder);
          const input = { puniInputs: inputs };
          return (await advance(graph, store, path, env, record, 1, input, lease, options)).answer;
        });
      });
    },
    async next(workflow, sdk, env, state, options = {}) {
      const { description } = describe(workflow, sdk);
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        return leased(store, runId, async (lease) => {
          const read = await recordOf(store, path, runId, workflow, description);
          refuseEnded(read.record, path);
          const record = choosing(read.record, env, options);
          const graph = compiled(workflow, sdk, store, lease.holder);
          const standing = await graph.getState(configOf(runId, env));
          const input = standing.createdAt === undefined ? { puniInputs: record.inputs } : null;
          return (
            await advance(graph, store, path, env, record, read.revision, input, lease, options)
          ).answer;
        });
      });
    },
    async submit(workflow, sdk, env, { state, task, attempt, pause, reply }, options = {}) {
      const { description } = describe(workflow, sdk);
      return withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        return leased(store, runId, async (lease) => {
          const read = await recordOf(store, path, runId, workflow, description);
          refuseEnded(read.record, path);
          const { revision } = read;
          const record = choosing(read.record, env, options);
          const graph = compiled(workflow, sdk, store, lease.holder);
          const standing = await graph.getState(configOf(runId, env));
          const waiting = standing.tasks.flatMap((graphTask) =>
            graphTask.interrupts.flatMap((pause) =>
              isTicket(pause.value) && pause.value.task === task && pause.id !== undefined
                ? [
                    {
                      graphTask: graphTask.name,
                      pauseId: pause.id,
                      performer: pause.value.performer,
                    },
                  ]
                : [],
            ),
          );
          if (waiting.length === 0)
            refuseWorkflow(`the task ${task} of this run is not waiting for a reply`);
          const [pending] =
            pause === undefined ? waiting : waiting.filter(({ pauseId }) => pauseId === pause);
          if (pending === undefined) {
            return refuseWorkflow(
              `the reply is for a pause of the task ${task} that is no longer waiting; it is stale`,
            );
          }
          if (pending.performer === 'person' && env.actor.kind !== 'person') {
            const { kind, id } = env.actor;
            refuseWorkflow(`the task ${task} is a person's to answer, not the ${kind} ${id}'s`);
          }
          const open = attemptsAt(record.attempts, pending.graphTask).at(-1);
          if (
            pending.performer === 'person' &&
            open?.actor.kind === 'person' &&
            open.actor.id !== env.actor.id
          ) {
            refuseWorkflow(
              `the task ${task} was handed to the person ${open.actor.id}, not to ${env.actor.id}`,
            );
          }
          if (attempt !== undefined && open !== undefined && attempt !== open.number) {
            refuseWorkflow(
              `the reply is for attempt ${String(attempt)} of the task ${task}, but attempt ${String(open.number)} is open; it is stale`,
            );
          }
          const stepped = await advance(
            graph,
            store,
            path,
            env,
            record,
            revision,
            new Command({ resume: { [pending.pauseId]: reply } }),
            lease,
            options,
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
        const { record } = await recordOf(store, path, runId, workflow, description);
        const standing = await compiled(workflow, sdk, store).getState(configOf(runId, env));
        const readingOf = (task: string): TaskReading => {
          const last = attemptsAt(record.attempts, task).at(-1);
          const outcome = last?.outcome === 'timed_out' ? 'failed' : last?.outcome;
          if (record.ended !== undefined) return outcome === 'succeeded' ? 'done' : 'cancelled';
          if (last !== undefined && outcome === undefined) return 'in_progress';
          const stopped = outcome === 'blocked' || outcome === 'failed' ? outcome : undefined;
          if (standing.next.includes(task)) return stopped ?? 'ready';
          if (outcome === 'succeeded') return 'done';
          return stopped ?? 'waiting';
        };
        return {
          runId,
          workflow: record.workflow,
          definitionDigest: record.definitionDigest,
          ...(record.subject === undefined ? {} : { subject: record.subject }),
          startedAt: record.startedAt,
          startedBy: record.startedBy,
          ...(record.ended === undefined ? {} : { ended: record.ended }),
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
        return leased(store, runId, async ({ holder, lost }) => {
          const { record, revision } = await recordOf(store, path, runId, workflow, description);
          refuseEnded(record, path);
          const finishedTasks = Object.keys(steps).filter(
            (task) => attemptsAt(record.attempts, task).at(-1)?.outcome === 'succeeded',
          );
          const synced = await syncRun(steps, { ...record, finishedTasks }, path, target);
          if (lost.aborted) throw lost.reason;
          if (synced.marks !== undefined) {
            const marked = { ...record, wbsSync: synced.marks };
            await store.records.replace(runId, marked, revision, holder);
          }
          return synced.report;
        });
      });
    },
    async cancel(workflow, sdk, env, state, reason) {
      const { description } = describe(workflow, sdk);
      await withStore(env, state, async (store, path) => {
        const runId = await runIdOf(store, path);
        await leased(store, runId, async ({ holder }) => {
          const { record, revision } = await recordOf(store, path, runId, workflow, description);
          refuseEnded(record, path);
          await stopRounds(store.journal, processStopper, runId);
          const cancelled = cancelledRecord(record, env.actor, now(), reason);
          await store.records.replace(runId, cancelled, revision, holder);
          const { sandbox } = record;
          if (sandbox?.kind === 'worktree') {
            await runSandboxes.close({ runId, root: sandbox.openedFrom ?? env.workspace.root });
          }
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
