import type { PuniFailure } from '@puni-monorepo/shared-failures';
import { leavesOf } from '@puni-monorepo/shared-records';
import { PuniLeafScheduleRefused } from './failures';
import {
  type PuniBlockedLeaf,
  type PuniWaitingLeaf,
  type PuniLeafLimits,
  type PuniLeafSchedule,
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

/** `version` grows with each change. */
interface PuniJoinedWork {
  readonly items: readonly PuniPlannedLeaf[];
  readonly alsoWaitsFor: ReadonlyMap<string, readonly string[]>;
  readonly held: ReadonlySet<string>;
  readonly version: number;
}

/** `heard(version)` settles when `read` answers a newer version: at once if it already does. */
export interface PuniJoinedLeaves {
  readonly read: () => Promise<PuniJoinedWork>;
  readonly heard: (version: number) => Promise<void>;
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
  readonly joined?: PuniJoinedLeaves;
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

const nothingJoined: PuniJoinedWork = {
  items: [],
  alsoWaitsFor: new Map(),
  held: new Set(),
  version: 0,
};

function planWith(plan: PuniSchedulablePlan, joined: PuniJoinedWork): PuniSchedulablePlan {
  const numbers = new Set(plan.workItems.map(({ number }) => number));
  for (const { number } of joined.items) {
    if (numbers.has(number)) {
      throw new PuniLeafScheduleRefused({
        details: { reason: `${number} joins the build, and an item already has that number` },
      });
    }
    numbers.add(number);
  }
  for (const number of joined.alsoWaitsFor.keys()) {
    if (!numbers.has(number)) {
      throw new PuniLeafScheduleRefused({
        details: { reason: `${number} is told to wait for more, and no item has that number` },
      });
    }
  }
  return {
    ...plan,
    workItems: [...plan.workItems, ...joined.items].map((workItem) => {
      const more = joined.alsoWaitsFor.get(workItem.number) ?? [];
      return more.length === 0
        ? workItem
        : { ...workItem, dependsOn: [...workItem.dependsOn, ...more] };
    }),
  };
}

/**
 * A crash of `start`, a journal write or `joined` stops new starts; the rest are awaited, then it
 * is thrown. A leaf `joined` holds when read right before its start is not started.
 */
export async function runLeaves(
  plan: PuniSchedulablePlan,
  limits: PuniLeafLimits,
  { start, findDelivery, journal, joined }: PuniLeafRunPorts,
): Promise<PuniLeafRunReport> {
  let seen = nothingJoined.version;
  const readJoined = async () => {
    if (joined === undefined) return nothingJoined;
    const work = await joined.read();
    seen = work.version;
    return work;
  };
  const leavesIn = ({ workItems }: PuniSchedulablePlan) =>
    new Map(leavesOf(workItems).map((leaf) => [leaf.number, leaf]));
  let leaves = leavesIn(planWith(plan, await readJoined()));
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
  let hearing: Promise<undefined> | undefined;
  for (;;) {
    const done = [...entries].flatMap(([number, { state }]) => (state === 'done' ? [number] : []));
    let schedule: PuniLeafSchedule | undefined;
    let scheduledFrom = seen;
    if (crash === undefined) {
      try {
        const joinedWork = await readJoined();
        scheduledFrom = joinedWork.version;
        const joinedPlan = planWith(plan, joinedWork);
        leaves = leavesIn(joinedPlan);
        const progress = {
          done: new Set(done),
          running: new Set(running.keys()),
          failures: new Map([...entries].map(([number, { failures }]) => [number, failures])),
          unknownEnds,
          pending: new Set(pendingOf()),
          held: joinedWork.held,
        };
        schedule = scheduleLeaves(joinedPlan, progress, limits);
      } catch (cause) {
        crash = { cause };
      }
    }
    for (const number of schedule?.start ?? []) {
      const leaf = leaves.get(number);
      if (leaf === undefined) continue;
      if (joined !== undefined) {
        try {
          if ((await readJoined()).held.has(number)) continue;
        } catch (cause) {
          crash ??= { cause };
          break;
        }
      }
      const before = entries.get(number);
      const earlier = before?.state === 'failed' ? before.reason : undefined;
      if (!(await kept(number, { state: 'started', failures: failuresOf(number) }))) break;
      const attempt = start(leaf, failuresOf(number) + 1, earlier).then(
        (outcome) => ({ number, outcome }),
        (crash: unknown) => ({ number, crash }),
      );
      running.set(number, attempt);
    }
    if (crash === undefined && seen !== scheduledFrom) continue;
    if (running.size === 0) {
      if (crash !== undefined || schedule === undefined) throw crash?.cause;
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
    if (joined !== undefined && crash === undefined) {
      hearing ??= joined.heard(seen).then(
        () => undefined,
        (cause: unknown) => {
          crash ??= { cause };
          return undefined;
        },
      );
    }
    const settled = await Promise.race([
      ...running.values(),
      ...(hearing === undefined ? [] : [hearing]),
    ]);
    if (settled === undefined) {
      hearing = undefined;
      continue;
    }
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
