import { cancelledRecord, stopRounds } from './run-cancel';
import { hostTelemetry } from './round-telemetry';
import { cancelSpans, sendSpans } from './run-spans';
import { sessionAttributesOf } from './graph-step';
import { buildRecordAt, readRecord, throwMalformedRunRecord } from './graph-run-record';
import type {
  PuniGraphEngineRequirements,
  PuniRunStepOptions,
  PuniClock,
  PuniIds,
  PuniRunRecords,
  PuniRunStore,
  PuniTimers,
} from './contract';
import type { PuniCompiledWorkflowGraph, PuniGraphWorkflow } from './graph-description';
import { describeCause } from '@puni-monorepo/shared-failures';
import { refuseWorkflow, PuniWorkflowRefused, PuniStepLeaseLost } from './failures';

/** Renewed every third of this, so a step runs as long as its work while a dead process frees its run soon. */
const leaseMs = 2 * 60 * 1000;

/** Renewal failing this close to the lease's end means another step may take the run, so the step stops. */
const leaseMarginMs = leaseMs / 6;

/** Dispatch checks the holder and pending stop before admitting work. A waiting step observes cancellation through its stop signal. */
export interface PuniRunStepLease {
  readonly holder: string;
  readonly lost: AbortSignal;
  readonly stop: AbortSignal;
  readonly dispatch: (apply?: () => void) => Promise<void>;
}

/** A busy caller may defer to the current holder. The holder finalizes a pending stop before work or at handoff, and loses write authority on replacement. */
export async function holdingLease<Value>(
  {
    records,
    clock,
    timers,
    ids,
  }: {
    readonly records: PuniRunRecords;
    readonly clock: PuniClock;
    readonly timers: PuniTimers;
    readonly ids: PuniIds;
  },
  runId: string,
  work: (lease: PuniRunStepLease) => Promise<Value>,
  options: {
    readonly finalize: (
      holder: string,
      request: NonNullable<Awaited<ReturnType<PuniRunRecords['stopRequest']>>>,
    ) => Promise<Value>;
    readonly busy?: () => Value;
  },
): Promise<Value> {
  const holder = ids.unique();
  const at = clock.now().getTime();
  const taken = await records.lease(runId, { holder, now: at, until: at + leaseMs });
  if (taken !== undefined) {
    if (options.busy !== undefined) return options.busy();
    refuseWorkflow(
      `another step holds the run ${runId} until ${new Date(taken.until).toISOString()}; wait for it`,
    );
  }
  const lost = new AbortController();
  const lose = (why: string) => {
    if (!lost.signal.aborted) lost.abort(new PuniStepLeaseLost({ details: { reason: why } }));
  };
  let until = at + leaseMs;
  let renewing = false;
  const heartbeat = timers.every(leaseMs / 3, () => {
    const now = clock.now().getTime();
    if (now >= until - leaseMarginMs) {
      lose(`its lease could not be renewed before ${new Date(until).toISOString()}`);
    }
    if (renewing || lost.signal.aborted) return;
    renewing = true;
    records
      .renew(runId, { holder, now, until: now + leaseMs })
      .then(
        (held) => {
          if (held) until = now + leaseMs;
          else lose('another step took its lease');
        },
        (cause: unknown) => {
          lose(`renewing its lease failed: ${describeCause(cause)}`);
        },
      )
      .finally(() => {
        renewing = false;
      });
  });
  const stop = new AbortController();
  const requestOf = async (apply?: () => void) => {
    const request =
      apply === undefined
        ? await records.stopRequest(runId, holder)
        : await records.dispatch(runId, holder, apply);
    if (request !== undefined && !stop.signal.aborted)
      stop.abort(new PuniWorkflowRefused({ details: { reason: request.reason } }));
    return request;
  };
  const dispatch = async (apply?: () => void) => {
    lost.signal.throwIfAborted();
    await requestOf(() => {
      if (clock.now().getTime() > until) lose('its lease expired before dispatch');
      lost.signal.throwIfAborted();
      apply?.();
    });
    stop.signal.throwIfAborted();
  };
  let polling: Promise<void> | undefined;
  const watcher = timers.every(1000, () => {
    if (polling !== undefined || stop.signal.aborted || lost.signal.aborted) return;
    polling = requestOf()
      .then(
        () => undefined,
        (cause: unknown) => {
          lose(describeCause(cause));
        },
      )
      .finally(() => {
        polling = undefined;
      });
  });
  let released = false;
  try {
    const pending = await requestOf();
    if (pending !== undefined) return await options.finalize(holder, pending);
    const answer = await work({
      holder,
      lost: lost.signal,
      stop: stop.signal,
      dispatch,
    }).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    lost.signal.throwIfAborted();
    released = await records.releaseIfRunning(runId, holder);
    if (!released) {
      const request = await requestOf();
      if (request !== undefined) return await options.finalize(holder, request);
    }
    if ('error' in answer) throw answer.error;
    return answer.value;
  } catch (cause) {
    if (!lost.signal.aborted) throw cause;
    return refuseWorkflow(
      `the step lost the run ${runId}: ${describeCause(lost.signal.reason)}; nothing it did after is kept, and the next step goes on from the run's last checkpoint`,
    );
  } finally {
    watcher.stop();
    heartbeat.stop();
    await polling;
    if (!released && !lost.signal.aborted) await records.release(runId, holder);
  }
}

/** Fenced by the step's lease when given its `holder`, so nothing it writes is kept once the lease is lost. */
export const compiledGraphOf = <Sdk>(
  workflow: PuniGraphWorkflow<Sdk>,
  sdk: Sdk,
  store: PuniRunStore,
  holder?: string,
) =>
  workflow.build(sdk).compile({
    checkpointer: holder === undefined ? store.checkpointer : store.checkpointerFor(holder),
  });

/** Passes the engine's run identity and lease to each invocation so a build can claim its journal. */
export function dispatchingGraph(
  graph: PuniCompiledWorkflowGraph,
  lease: PuniRunStepLease,
  owner: { readonly runId: string; readonly store: string; readonly startedAt: string },
  journals: PuniGraphEngineRequirements['runStores']['buildJournals'],
): PuniCompiledWorkflowGraph {
  return {
    getState: (config) => graph.getState(config),
    stream: async (input, options) => {
      await lease.dispatch();
      return graph.stream(input, {
        ...options,
        configurable: {
          ...options.configurable,
          puniExecution: {
            ...owner,
            ...(journals && {
              withJournalClaim: <Value>(directory: string, apply: (journal: string) => Value) =>
                journals.withJournalClaim(directory, apply),
              legacyBuildStores: (records: string) => journals.legacyBuildStores(records),
              storeFile: (path: string) => journals.storeFile(path),
              canonicalPath: (path: string) => journals.canonicalPath(path),
              buildRecordAt: (path: string) => buildRecordAt(path, journals.snapshotAt(path)),
            }),
            holder: lease.holder,
            dispatch: lease.dispatch,
          },
        },
      });
    },
  };
}

export async function finalizeStop(
  {
    clock,
    runSandboxes,
    processStopper,
    traceSender,
    hostConfiguration,
  }: Pick<
    PuniGraphEngineRequirements,
    'clock' | 'runSandboxes' | 'processStopper' | 'traceSender' | 'hostConfiguration'
  >,
  store: PuniRunStore,
  path: string,
  runId: string,
  holder: string,
  request: { readonly at: string; readonly reason: string },
  options: PuniRunStepOptions,
): Promise<void> {
  const stored = await store.records.read(runId);
  if (stored === undefined) return throwMalformedRunRecord(path, `has no record of ${runId}`);
  const record = readRecord(stored.record, path);
  if (record.ended !== undefined) return;
  const at = clock.now().getTime();
  if (!(await store.records.renew(runId, { holder, now: at, until: at + leaseMs })))
    return refuseWorkflow('the step lost the run before it could finalize cancellation');
  const cancelled = cancelledRecord(record, record.startedBy, request.at, request.reason);
  await stopRounds(store.journal, processStopper, runId);
  const { sandbox, env } = record;
  if (sandbox?.kind === 'worktree')
    await runSandboxes.close({ runId, root: sandbox.openedFrom ?? env.workspace.root });
  await store.records.replace(runId, cancelled, stored.revision, holder);
  const spans = cancelSpans(record, cancelled, sessionAttributesOf(cancelled, env), clock.now());
  await sendSpans(traceSender, await hostTelemetry(hostConfiguration), spans, options.observe);
}

export async function finalizeAvailableStop(
  host: PuniGraphEngineRequirements,
  store: PuniRunStore,
  path: string,
  runId: string,
  options: PuniRunStepOptions,
) {
  await holdingLease(
    { clock: host.clock, timers: host.timers, ids: host.ids, records: store.records },
    runId,
    () => refuseWorkflow('the stored cancellation request is missing'),
    {
      busy: () => undefined,
      finalize: async (holder, request) => {
        await finalizeStop(host, store, path, runId, holder, request, options);
      },
    },
  );
}
