import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type {
  PuniGraphRunRecord,
  PuniProcessStopper,
  PuniRoundJournal,
  PuniTaskAttempt,
} from './contract';
import { refuseWorkflow } from './failures';

/** Refuses a step, reply, sync or cancel of `record`'s run, kept at `path`, once it was cancelled. */
export function refuseEnded(record: PuniGraphRunRecord, path: string): void {
  if (record.ended === undefined) return;
  refuseWorkflow(
    `the run kept in ${path} was cancelled at ${record.ended.at}: ${record.ended.reason}`,
  );
}

/**
 * `record` cancelled by `by` at `at` for `reason`: every open attempt ends `cancelled` with that
 * reason, no task stays paused, and the record keeps how the run ended.
 */
export function cancelledRecord(
  record: PuniGraphRunRecord,
  by: PuniServiceCallActor,
  at: string,
  reason: string,
): PuniGraphRunRecord {
  const end = (attempt: PuniTaskAttempt): PuniTaskAttempt =>
    attempt.outcome === undefined
      ? { ...attempt, endedAt: at, endedBy: by, outcome: 'cancelled', reason }
      : attempt;
  return {
    ...record,
    attempts: Object.fromEntries(
      Object.entries(record.attempts).map(([task, list]) => [task, list.map(end)]),
    ),
    paused: [],
    ended: { at, by, reason },
  };
}

/**
 * Stops the process a round's journal `entry` kept, when it is still the process the entry names
 * (see {@link PuniProcessStopper.stop}); an entry that kept no process, or none it can name, stops none.
 */
export async function stopKept(stopper: PuniProcessStopper, entry: unknown): Promise<void> {
  const { pid, pidIdentity } = isRecord(entry) ? entry : {};
  if (typeof pid === 'number' && typeof pidIdentity === 'string') {
    await stopper.stop(pid, pidIdentity);
  }
}

/**
 * Stops the process of every round of run `runId` the journal holds as unfinished, when it is
 * still the process the round kept (see {@link PuniProcessStopper.stop}).
 */
export async function stopRounds(
  journal: PuniRoundJournal,
  stopper: PuniProcessStopper,
  runId: string,
): Promise<void> {
  for (const round of await journal.list(runId)) {
    if (!round.finished) await stopKept(stopper, round.entry);
  }
}
