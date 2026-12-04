import { isRecord } from '@puni-monorepo/shared-checkout';
import type { Actor } from '@puni-monorepo/shared-service';
import type { GraphRunRecord, ProcessStopper, RoundJournal, TaskAttempt } from './contract';
import { refuseWorkflow } from './failures';

/** Refuses a step, reply, sync or cancel of `record`'s run, kept at `path`, once it was cancelled. */
export function refuseEnded(record: GraphRunRecord, path: string): void {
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
  record: GraphRunRecord,
  by: Actor,
  at: string,
  reason: string,
): GraphRunRecord {
  const end = (attempt: TaskAttempt): TaskAttempt =>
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
 * (see {@link ProcessStopper.stop}); an entry that kept no process, or none it can name, stops none.
 */
export async function stopKept(stopper: ProcessStopper, entry: unknown): Promise<void> {
  const { pid, pidIdentity } = isRecord(entry) ? entry : {};
  if (typeof pid === 'number' && typeof pidIdentity === 'string') {
    await stopper.stop(pid, pidIdentity);
  }
}

/**
 * Stops the process of every round of run `runId` the journal holds as unfinished, when it is
 * still the process the round kept (see {@link ProcessStopper.stop}).
 */
export async function stopRounds(
  journal: RoundJournal,
  stopper: ProcessStopper,
  runId: string,
): Promise<void> {
  for (const round of await journal.list(runId)) {
    if (!round.finished) await stopKept(stopper, round.entry);
  }
}
