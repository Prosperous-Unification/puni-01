import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type {
  PuniGraphRunRecord,
  PuniProcessStopper,
  PuniRoundJournal,
  PuniTaskAttempt,
} from './contract';
import { refuseWorkflow } from './failures';

export function refuseEnded(record: PuniGraphRunRecord, path: string): void {
  if (record.ended === undefined) return;
  refuseWorkflow(
    `the run kept in ${path} was cancelled at ${record.ended.at}: ${record.ended.reason}`,
  );
}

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

/** Only when it is still the process the entry names (see {@link PuniProcessStopper.stop}). */
export async function stopKept(stopper: PuniProcessStopper, entry: unknown): Promise<void> {
  const { pid, pidIdentity } = isRecord(entry) ? entry : {};
  if (typeof pid === 'number' && typeof pidIdentity === 'string') {
    await stopper.stop(pid, pidIdentity);
  }
}

export async function stopRounds(
  journal: PuniRoundJournal,
  stopper: PuniProcessStopper,
  runId: string,
): Promise<void> {
  for (const round of await journal.list(runId)) {
    if (!round.finished) await stopKept(stopper, round.entry);
  }
}
