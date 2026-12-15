import type { PuniFailure } from '@puni-monorepo/shared-failures';
import {
  type PuniJoinedLeaves,
  type PuniLeafJournal,
  type PuniLeafOutcome,
  type PuniLeafRunReport,
  runLeaves,
} from './leaf-runner';
import {
  type PuniLeafLimits,
  pathsOverlap,
  type PuniPlannedLeaf,
  type PuniSchedulablePlan,
} from './leaf-schedule';
import type { PuniLeafCandidate } from './contract';
import {
  type PuniLeafChecks,
  type PuniLeafVerdict,
  type PuniTakenLeaf,
  takeCited,
  takeLeaf,
} from './leaf-take';

export interface PuniLeafWorkers {
  /** A fresh agent in its own worktree from the base as it is now; pushing and pull requests forbidden. */
  perform(
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ): Promise<PuniLeafCandidate | PuniFailure>;
  handOut(
    leaf: PuniPlannedLeaf,
  ): Promise<{ readonly cited: string } | { readonly pending: string } | PuniFailure>;
}

export interface PuniLeafDeliveries {
  /** A merge on a base that moved is checked again by `recheck`; an `owner` failure no retry mends. */
  deliver(
    leaf: PuniPlannedLeaf,
    candidate: PuniLeafCandidate,
    recheck: (moved: PuniLeafCandidate) => Promise<string | undefined>,
  ): Promise<
    | { readonly delivered: string }
    | { readonly pending: string }
    | { readonly owner: string }
    | PuniFailure
  >;
  find(leaf: PuniPlannedLeaf): Promise<string | { readonly owner: string } | undefined>;
}

interface PuniTakenLeaves {
  read(): Promise<ReadonlyMap<string, PuniTakenLeaf>>;
  write(leaf: PuniTakenLeaf): Promise<void>;
}

/** `joined` goes on to runLeaves as it is. */
export interface PuniLeafBuildPorts {
  readonly work: PuniLeafWorkers;
  readonly checks: PuniLeafChecks;
  readonly deliveries: PuniLeafDeliveries;
  readonly journal: PuniLeafJournal;
  readonly taken: PuniTakenLeaves;
  readonly joined?: PuniJoinedLeaves;
}

export interface PuniBuiltLeaves {
  readonly report: PuniLeafRunReport;
  readonly taken: ReadonlyMap<string, PuniTakenLeaf>;
}

const changesCode = (leaf: PuniPlannedLeaf): boolean =>
  leaf.delivery !== 'record' && leaf.delivery !== 'operation';

/** What was taken of a leaf is kept before it is merged, so a merge found after a crash still has it. */
export async function buildLeaves(
  plan: PuniSchedulablePlan,
  limits: PuniLeafLimits,
  { work, checks, deliveries, journal, taken, joined }: PuniLeafBuildPorts,
): Promise<PuniBuiltLeaves> {
  let turn: Promise<unknown> = Promise.resolve();
  const stopped = [...(await journal.read()).values()].flatMap((entry) =>
    entry.state === 'failed' ? (entry.stops ?? []) : [],
  );
  const stoppedFor = (leaf: PuniPlannedLeaf): PuniLeafOutcome | undefined =>
    leaf.touches.some((path) => stopped.some((other) => pathsOverlap(path, other)))
      ? { owner: 'it touches what a decision against the design bears on: a new plan is needed' }
      : undefined;
  const oneAtATime = <Value>(deliver: () => Promise<Value>): Promise<Value> => {
    const next = turn.then(deliver, deliver);
    turn = next;
    return next;
  };
  const outcomeOf = async (
    leaf: PuniPlannedLeaf,
    verdict: PuniLeafVerdict,
    candidate?: PuniLeafCandidate,
  ): Promise<PuniLeafOutcome> => {
    if ('refused' in verdict) return { failure: verdict.refused };
    if ('owner' in verdict) {
      const stops = (candidate?.points ?? []).flatMap((point) =>
        point.againstDesign ? [...leaf.touches, ...point.touches] : [],
      );
      stopped.push(...stops);
      return stops.length === 0 ? verdict : { ...verdict, stops };
    }
    if (candidate === undefined) {
      await taken.write(verdict.taken);
      return { delivered: verdict.taken.cited ?? '' };
    }
    await taken.write(verdict.taken);
    const delivery = await oneAtATime(
      async () =>
        stoppedFor(leaf) ?? deliveries.deliver(leaf, candidate, (moved) => checks.gate(moved)),
    );
    if ('delivered' in delivery) {
      await taken.write({ ...verdict.taken, commits: [delivery.delivered] });
    }
    return delivery;
  };
  const start = async (
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ): Promise<PuniLeafOutcome> => {
    const stop = stoppedFor(leaf);
    if (stop !== undefined) return stop;
    if (!changesCode(leaf)) {
      const handed = await work.handOut(leaf);
      return 'cited' in handed ? outcomeOf(leaf, takeCited(leaf, handed.cited)) : handed;
    }
    const candidate = await work.perform(leaf, attempt, earlier);
    if ('failure' in candidate) return candidate;
    return outcomeOf(leaf, await takeLeaf(leaf, candidate, checks), candidate);
  };
  const findDelivery = async (
    leaf: PuniPlannedLeaf,
  ): Promise<string | { readonly owner: string } | undefined> => {
    if (changesCode(leaf)) return deliveries.find(leaf);
    const handed = await work.handOut(leaf);
    if (!('cited' in handed)) return undefined;
    const verdict = takeCited(leaf, handed.cited);
    if (!('taken' in verdict)) return undefined;
    await taken.write(verdict.taken);
    return handed.cited;
  };
  const report = await runLeaves(plan, limits, {
    start,
    findDelivery,
    journal,
    ...(joined === undefined ? {} : { joined }),
  });
  const kept = await taken.read();
  for (const [number, entry] of await journal.read()) {
    const leaf = kept.get(number);
    if (entry.state !== 'done' || leaf?.commits === undefined) continue;
    if (!leaf.commits.includes(entry.delivery)) {
      // eslint-disable-next-line puni/scrubbed-writes -- a done leaf's delivery is its commit, and the build host scrubs what it writes
      await taken.write({ ...leaf, commits: [entry.delivery] });
    }
  }
  return { report, taken: await taken.read() };
}
