import type { PuniLeafAttempt, PuniLeafExecution } from './contract';
import { describeCause, type PuniFailure } from '@puni-monorepo/shared-failures';
import { PuniLeafScheduleRefused } from './failures';
import { leavesOf } from '@puni-monorepo/shared-records';
import {
  type PuniBlockedLeaf,
  type PuniWaitingLeaf,
  type PuniLeafLimits,
  type PuniPlannedLeaf,
  type PuniSchedulablePlan,
  scheduleLeaves,
  triesPerLeaf,
} from './leaf-schedule';

export type PuniLeafOutcome =
  | { readonly delivered: string }
  | PuniFailure
  | { readonly owner: string; readonly stops?: readonly string[] }
  | { readonly pending: string };

interface PuniLeafInterruption {
  readonly runId: string;
  readonly holder: string;
  readonly checkpoint: string;
  readonly attempt: number;
  readonly reason: string;
  readonly proof?: string;
}

/** A started entry keeps the attempt's origin and worktree receipt across holder changes
 * so an interruption preserves both its evidence and its retry budget. */
export type PuniLeafJournalEntry = { readonly interruptions?: readonly PuniLeafInterruption[] } & (
  | (PuniLeafAttempt & {
      readonly state: 'started';
      readonly failures: number;
      readonly earlier?: string;
      readonly holder?: string;
      readonly runId?: string;
      readonly checkpoint?: string;
      readonly proof?: string;
    })
  | {
      readonly state: 'failed';
      readonly failures: number;
      readonly reason: string;
      readonly stops?: readonly string[];
    }
  | { readonly state: 'done'; readonly failures: number; readonly delivery: string }
  | { readonly state: 'pending'; readonly failures: number; readonly delivery: string }
);

/** The current execution fences journal writes and identifies the checkpoint a successor resumes. */
export interface PuniLeafJournal {
  readonly execution?: (PuniLeafExecution & { readonly checkpoint: string }) | undefined;
  readonly read: () => Promise<ReadonlyMap<string, PuniLeafJournalEntry>>;
  readonly write: (number: string, entry: PuniLeafJournalEntry) => Promise<void>;
}

/** For exhausted PRs only an exact verified merge may be returned as a delivery. Reconciliation finishes before the first start. */
export interface PuniLeafRunPorts {
  readonly start: (
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ) => Promise<PuniLeafOutcome>;
  readonly findDelivery: (
    leaf: PuniPlannedLeaf,
    entry: PuniLeafJournalEntry,
  ) => Promise<string | { readonly owner: string } | { readonly pending: string } | undefined>;
  readonly onReconciled?: (entries: ReadonlyMap<string, PuniLeafJournalEntry>) => void;
  readonly journal: PuniLeafJournal;
}

export interface PuniLeafRunReport {
  readonly done: readonly string[];
  readonly owner: readonly string[];
  readonly blocked: readonly PuniBlockedLeaf[];
  /** Each as `number: pull request`. */
  readonly pending: readonly string[];
  readonly waiting: readonly PuniWaitingLeaf[];
}

type Settled =
  | { readonly number: string; readonly outcome: PuniLeafOutcome }
  | { readonly number: string; readonly crash: unknown };

/** A crash of `start` or of a journal write stops new starts; the rest are awaited, then it is thrown. */
export async function runLeaves(
  plan: PuniSchedulablePlan,
  limits: PuniLeafLimits,
  { start, findDelivery, onReconciled, journal }: PuniLeafRunPorts,
): Promise<PuniLeafRunReport> {
  const leaves = new Map(leavesOf(plan.workItems).map((leaf) => [leaf.number, leaf]));
  const entries = new Map(await journal.read());
  for (const [number, entry] of entries) {
    if (
      entry.state === 'started' &&
      entry.runId !== undefined &&
      journal.execution !== undefined &&
      entry.runId !== journal.execution.runId
    )
      throw new PuniLeafScheduleRefused({
        details: { reason: `the unfinished attempt of ${number} belongs to run ${entry.runId}` },
      });
  }
  const record = async (number: string, entry: PuniLeafJournalEntry) => {
    await journal.execution?.dispatch();
    const interruptions = entry.interruptions ?? entries.get(number)?.interruptions;
    const updated = interruptions === undefined ? entry : { ...entry, interruptions };
    await journal.write(number, updated);
    entries.set(number, updated);
  };
  const unknownEnds = new Set<string>();
  for (const [number, entry] of entries) {
    const leaf = leaves.get(number);
    if (entry.state === 'failed' && entry.failures >= triesPerLeaf && leaf?.delivery === 'pr') {
      await journal.execution?.dispatch();
      const delivery = await findDelivery(leaf, entry);
      if (typeof delivery === 'string')
        await record(number, { state: 'done', failures: entry.failures, delivery });
      continue;
    }
    if ((entry.state !== 'started' && entry.state !== 'pending') || leaf === undefined) continue;
    await journal.execution?.dispatch();
    const delivery = await findDelivery(leaf, entry);
    if (typeof delivery === 'string')
      await record(number, { failures: entry.failures, state: 'done', delivery });
    else if (delivery !== undefined && 'pending' in delivery)
      await record(number, {
        state: 'pending',
        failures: entry.failures,
        delivery: delivery.pending,
      });
    else if (delivery !== undefined) {
      await record(number, { state: 'failed', failures: triesPerLeaf, reason: delivery.owner });
    } else if (entry.state === 'started' && leaf.delivery === 'operation') unknownEnds.add(number);
  }
  onReconciled?.(entries);
  const pendingOf = () =>
    [...entries].flatMap(([number, entry]) => (entry.state === 'pending' ? [number] : []));
  const running = new Map<string, Promise<Settled>>();
  let crash: { readonly cause: unknown } | undefined;
  const kept = async (number: string, entry: PuniLeafJournalEntry): Promise<boolean> => {
    try {
      await record(number, entry);
      return true;
    } catch (cause) {
      crash ??= { cause };
      return false;
    }
  };
  const failuresOf = (number: string) => entries.get(number)?.failures ?? 0;
  for (;;) {
    const signal = journal.execution?.signal;
    if (signal?.aborted) crash ??= { cause: signal.reason };
    const done = [...entries].flatMap(([number, { state }]) => (state === 'done' ? [number] : []));
    const progress = {
      done: new Set(done),
      running: new Set(running.keys()),
      failures: new Map([...entries].map(([number, { failures }]) => [number, failures])),
      unknownEnds,
      pending: new Set(pendingOf()),
    };
    const schedule = scheduleLeaves(plan, progress, limits);
    for (const number of crash === undefined ? schedule.start : []) {
      const leaf = leaves.get(number);
      if (leaf === undefined) continue;
      const before = entries.get(number);
      const previous = before?.state === 'started' ? before : undefined;
      const earlier = before?.state === 'failed' ? before.reason : previous?.earlier;
      const failures = failuresOf(number);
      const attemptNumber = previous?.attempt ?? failures + 1;
      const execution = journal.execution;
      const started = {
        ...previous,
        state: 'started' as const,
        failures,
        attempt: attemptNumber,
        ...(earlier === undefined ? {} : { earlier }),
        ...(execution === undefined
          ? {}
          : {
              holder: execution.holder,
              runId: execution.runId,
              checkpoint: execution.checkpoint,
              origin: previous?.origin ?? {
                runId: previous?.runId ?? execution.runId,
                leaf: number,
                attempt: attemptNumber,
              },
            }),
      };
      if (!(await kept(number, started))) break;
      const dispatch = async () => {
        execution?.signal?.throwIfAborted();
        await execution?.dispatch();
        return start(leaf, attemptNumber, earlier);
      };
      const attempt = dispatch().then(
        (outcome) => ({ number, outcome }),
        (crash: unknown) => ({ number, crash }),
      );
      running.set(number, attempt);
    }
    if (running.size === 0) {
      if (crash !== undefined) throw crash.cause;
      const pending = pendingOf();
      return {
        done,
        owner: schedule.owner,
        pending: pending.map((number) => {
          const entry = entries.get(number);
          return `${number}: ${entry?.state === 'pending' ? entry.delivery : ''}`;
        }),
        blocked: schedule.blocked,
        waiting: schedule.waiting,
      };
    }
    const settled = await Promise.race(running.values());
    running.delete(settled.number);
    if ('crash' in settled) {
      const execution = journal.execution;
      if (execution?.signal?.aborted && execution.signal.reason === settled.crash) {
        const current = (await journal.read()).get(settled.number);
        if (current?.state === 'started') {
          const interruption = {
            runId: execution.runId,
            holder: execution.holder,
            checkpoint: execution.checkpoint,
            attempt: current.attempt ?? current.failures + 1,
            reason: describeCause(settled.crash),
            ...(current.proof === undefined ? {} : { proof: current.proof }),
          };
          await kept(settled.number, {
            ...current,
            interruptions: [...(current.interruptions ?? []), interruption],
          });
        }
      }
      crash ??= { cause: settled.crash };
      continue;
    }
    const { number, outcome } = settled;
    await kept(
      number,
      'delivered' in outcome
        ? { state: 'done', failures: failuresOf(number), delivery: outcome.delivered }
        : 'owner' in outcome
          ? {
              state: 'failed',
              failures: triesPerLeaf,
              reason: outcome.owner,
              ...(outcome.stops === undefined ? {} : { stops: outcome.stops }),
            }
          : 'pending' in outcome
            ? { state: 'pending', failures: failuresOf(number), delivery: outcome.pending }
            : { state: 'failed', failures: failuresOf(number) + 1, reason: outcome.failure },
    );
  }
}
