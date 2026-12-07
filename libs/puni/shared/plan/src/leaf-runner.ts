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

/**
 * How one attempt at a leaf ended: what it delivered, such as a merge; why it failed, so a fresh
 * agent tries again; why it waits for the owner, tried no more, with the paths that stops for
 * every other leaf, as a decision against the design does; or the pull request left `pending` for
 * the owner to merge, which is looked for again on the next run.
 */
export type PuniLeafOutcome =
  | { readonly delivered: string }
  | PuniFailure
  | { readonly owner: string; readonly stops?: readonly string[] }
  | { readonly pending: string };

/**
 * What the journal keeps of one leaf: started, failed (with the paths its outcome stops, when it
 * stops any), done with its delivery, or pending on its pull request.
 */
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

/** Where a build keeps what became of each leaf, so a build started again after a crash goes on. */
export interface PuniLeafJournal {
  readonly read: () => Promise<ReadonlyMap<string, PuniLeafJournalEntry>>;
  readonly write: (number: string, entry: PuniLeafJournalEntry) => Promise<void>;
}

/** What the leaves of a build are run through. */
export interface PuniLeafRunPorts {
  /**
   * Performs `attempt` at `leaf` with a fresh agent, in its own worktree, told `earlier`: why the
   * attempt before it failed, when one did, so the agent does not fail the same way again.
   */
  readonly start: (
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ) => Promise<PuniLeafOutcome>;
  /**
   * The delivery of `leaf` that already exists, such as its merged pull request; why it is the
   * `owner`'s, as when its pull request was closed without being merged; or none.
   */
  readonly findDelivery: (
    leaf: PuniPlannedLeaf,
  ) => Promise<string | { readonly owner: string } | undefined>;
  readonly journal: PuniLeafJournal;
}

/** What became of the leaves of a build once nothing more can start. */
export interface PuniLeafRunReport {
  readonly done: readonly string[];
  /** Leaves that failed every try. */
  readonly owner: readonly string[];
  readonly blocked: readonly PuniBlockedLeaf[];
  /** Leaves whose pull request waits for the owner, each as `number: pull request`. */
  readonly pending: readonly string[];
  /** Leaves that wait for one of the owner's, a blocked one or a pending one. */
  readonly waiting: readonly string[];
}

type Settled =
  | { readonly number: string; readonly outcome: PuniLeafOutcome }
  | { readonly number: string; readonly crash: unknown };

/**
 * Runs the leaves of `plan` by {@link scheduleLeaves} until nothing more can start. Each leaf's
 * delivery is written in the journal as the leaf is marked done. A leaf the journal says was
 * started, as before a crash, or left pending for the owner, is looked for first: a delivery found is recorded and not done
 * again, and one found to be the owner's, such as a pull request closed unmerged, waits for the owner; an operation with none blocks, since it may have ended; any other leaf starts again. A
 * failed leaf is tried again while others go on, and one whose outcome is the owner's is not tried
 * again. A crash of `start`, or a journal write that fails, stops the run: nothing more starts,
 * the leaves still running are awaited and their outcomes kept as far as the journal takes them, so
 * none is started twice when the build resumes, and then the first such error is thrown.
 */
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
  /** The first crash of a start or a journal write: nothing more starts, and it is thrown once the rest settle. */
  let crash: { readonly cause: unknown } | undefined;
  /** Records `entry`, answering whether it was; a failed write is kept as the run's crash. */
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
