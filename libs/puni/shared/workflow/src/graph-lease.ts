import type { PuniClock, PuniRunRecords, PuniTimers } from './contract';
import { describeCause } from '@puni-monorepo/shared-failures';
import { refuseWorkflow } from './failures';

/**
 * How long one step's lease of its run lasts unless renewed. A running step renews it every
 * third of that, so a step runs as long as its work does while one whose process died frees its
 * run within two minutes, for the next step to go on from its last checkpoint.
 */
const leaseMs = 2 * 60 * 1000;

/**
 * How long before its lease ends a step that could not renew it stops: renewal that fails long
 * enough to come this close means another step may take the run.
 */
const leaseMarginMs = leaseMs / 6;

/** The lease a step holds while it runs: its holder, and a signal aborted when it is lost. */
export interface PuniRunStepLease {
  readonly holder: string;
  readonly lost: AbortSignal;
}

/**
 * Runs `work` holding run `runId`'s lease, renewed on every beat of a heartbeat a third of the
 * lease apart; a lease another step holds is refused naming it. `work` gets the holder and a
 * signal aborted when the lease is lost: a renewal answers that another step took it, fails, or
 * has not succeeded by the margin before it ends. A step that lost its lease keeps nothing and
 * gives nothing back: it is refused naming why.
 */
export async function holdingLease<Value>(
  {
    records,
    clock,
    timers,
  }: { readonly records: PuniRunRecords; readonly clock: PuniClock; readonly timers: PuniTimers },
  runId: string,
  work: (lease: PuniRunStepLease) => Promise<Value>,
): Promise<Value> {
  const holder = crypto.randomUUID();
  const at = clock.now().getTime();
  const taken = await records.lease(runId, holder, at, at + leaseMs);
  if (taken !== undefined) {
    refuseWorkflow(
      `another step holds the run ${runId} until ${new Date(taken.until).toISOString()}; wait for it`,
    );
  }
  const lost = new AbortController();
  const lose = (why: string) => {
    if (!lost.signal.aborted) lost.abort(new Error(why));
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
      .renew(runId, holder, now, now + leaseMs)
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
