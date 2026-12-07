import type { PuniFailure } from '@puni-monorepo/shared-failures';
import { leavesOf } from '@puni-monorepo/shared-records';
import {
  type PuniBlockedLeaf,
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

export type PuniLeafJournalEntry =
  | { readonly state: 'started'; readonly failures: number }
  | {
      readonly state: 'failed';
      readonly failures: number;
      readonly reason: string;
      readonly stops?: readonly string[];
    }
  | { readonly state: 'done'; readonly failures: number; readonly delivery: string }
  | { readonly state: 'pending'; readonly failures: number; readonly delivery: string };

export interface PuniLeafJournal {
  readonly read: () => Promise<ReadonlyMap<string, PuniLeafJournalEntry>>;
  readonly write: (number: string, entry: PuniLeafJournalEntry) => Promise<void>;
}

export interface PuniLeafRunPorts {
  readonly start: (
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ) => Promise<PuniLeafOutcome>;
  readonly findDelivery: (
    leaf: PuniPlannedLeaf,
  ) => Promise<string | { readonly owner: string } | undefined>;
  readonly journal: PuniLeafJournal;
}

export interface PuniLeafRunReport {
  readonly done: readonly string[];
  readonly owner: readonly string[];
  readonly blocked: readonly PuniBlockedLeaf[];
  /** Each as `number: pull request`. */
  readonly pending: readonly string[];
  readonly waiting: readonly string[];
}

type Settled =
  | { readonly number: string; readonly outcome: PuniLeafOutcome }
  | { readonly number: string; readonly crash: unknown };

/** A crash of `start` or of a journal write stops new starts; the rest are awaited, then it is thrown. */
export async function runLeaves(
  plan: PuniSchedulablePlan,
  limits: PuniLeafLimits,
  { start, findDelivery, journal }: PuniLeafRunPorts,
): Promise<PuniLeafRunReport> {
  const leaves = new Map(leavesOf(plan.workItems).map((leaf) => [leaf.number, leaf]));
  const entries = new Map(await journal.read());
  const record = async (number: string, entry: PuniLeafJournalEntry) => {
    await journal.write(number, entry);
    entries.set(number, entry);
  };
  const unknownEnds = new Set<string>();
  for (const [number, entry] of entries) {
    const leaf = leaves.get(number);
    if ((entry.state !== 'started' && entry.state !== 'pending') || leaf === undefined) continue;
    const delivery = await findDelivery(leaf);
    if (typeof delivery === 'string') await record(number, { ...entry, state: 'done', delivery });
    else if (delivery !== undefined) {
      await record(number, { state: 'failed', failures: triesPerLeaf, reason: delivery.owner });
    } else if (entry.state === 'started' && leaf.delivery === 'operation') unknownEnds.add(number);
  }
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
      const earlier = before?.state === 'failed' ? before.reason : undefined;
      if (!(await kept(number, { state: 'started', failures: failuresOf(number) }))) break;
      const attempt = start(leaf, failuresOf(number) + 1, earlier).then(
        (outcome) => ({ number, outcome }),
        (crash: unknown) => ({ number, crash }),
      );
      running.set(number, attempt);
    }
    if (running.size === 0) {
      if (crash !== undefined) throw crash.cause;
      const pending = pendingOf();
      const ended = new Set([...done, ...schedule.owner, ...unknownEnds, ...pending]);
      return {
        done,
        owner: schedule.owner,
        pending: pending.map((number) => {
          const entry = entries.get(number);
          return `${number}: ${entry?.state === 'pending' ? entry.delivery : ''}`;
        }),
        blocked: schedule.blocked,
        waiting: [...leaves.keys()].filter((number) => !ended.has(number)),
      };
    }
    const settled = await Promise.race(running.values());
    running.delete(settled.number);
    if ('crash' in settled) {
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
