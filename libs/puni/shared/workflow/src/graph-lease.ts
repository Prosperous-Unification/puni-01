import type { PuniClock, PuniIds, PuniRunRecords, PuniRunStore, PuniTimers } from './contract';
import type { PuniGraphWorkflow } from './graph-description';
import { describeCause } from '@puni-monorepo/shared-failures';
import { refuseWorkflow, PuniStepLeaseLost } from './failures';

/** Renewed every third of this, so a step runs as long as its work while a dead process frees its run soon. */
const leaseMs = 2 * 60 * 1000;

/** Renewal failing this close to the lease's end means another step may take the run, so the step stops. */
const leaseMarginMs = leaseMs / 6;

export interface PuniRunStepLease {
  readonly holder: string;
  readonly lost: AbortSignal;
}

/** A lease another step holds is refused naming it; a step that lost its lease keeps nothing. */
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
): Promise<Value> {
  const holder = ids.unique();
  const at = clock.now().getTime();
  const taken = await records.lease(runId, { holder, now: at, until: at + leaseMs });
  if (taken !== undefined) {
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
  try {
    const value = await work({ holder, lost: lost.signal });
    if (lost.signal.aborted) throw lost.signal.reason;
    return value;
  } catch (cause) {
    if (!lost.signal.aborted) throw cause;
    return refuseWorkflow(
      `the step lost the run ${runId}: ${describeCause(lost.signal.reason)}; nothing it did after is kept, and the next step goes on from the run's last checkpoint`,
    );
  } finally {
    heartbeat.stop();
    if (!lost.signal.aborted) await records.release(runId, holder);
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
