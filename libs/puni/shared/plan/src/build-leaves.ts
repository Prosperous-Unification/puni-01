import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { leavesOf } from '@puni-monorepo/shared-records';
import type { PuniFailure } from '@puni-monorepo/shared-failures';
import {
  type PuniLeafJournal,
  type PuniLeafRunPorts,
  type PuniLeafOutcome,
  type PuniLeafRunReport,
  runLeaves,
} from './leaf-runner';
import {
  type PuniLeafLimits,
  pathsOverlap,
  triesPerLeaf,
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

/** A resumed attempt reuses its worktree until the runner releases it after a known outcome. */
export interface PuniLeafWorkers {
  /** A fresh agent in its own worktree from the base as it is now; pushing and pull requests forbidden. */
  perform(
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ): Promise<PuniLeafCandidate | PuniFailure>;
  release?(leaf: PuniPlannedLeaf, attempt: number): Promise<void>;
  handOut(
    leaf: PuniPlannedLeaf,
  ): Promise<{ readonly cited: string } | { readonly pending: string } | PuniFailure>;
}

/** An exhausted PR needs its exact forge merge on the original target. A start without a recorded attempt number can leave its remote head pending reconciliation. */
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
  find(
    leaf: PuniPlannedLeaf,
    options?: { readonly legacyStart: boolean } | { readonly exhaustedReason: string },
  ): ReturnType<PuniLeafRunPorts['findDelivery']>;
}

interface PuniTakenLeaves {
  read(): Promise<ReadonlyMap<string, PuniTakenLeaf>>;
  write(leaf: PuniTakenLeaf): Promise<void>;
}

/** Candidate review and moved-base delivery share a gate. The moved-base recheck carries the original candidate pair alongside the fetched tip and merge commit. */
export interface PuniLeafBuildPorts {
  readonly work: PuniLeafWorkers;
  readonly checks: Omit<PuniLeafChecks, 'gate'> & {
    gate(
      candidate: PuniLeafCandidate,
      context?:
        | Parameters<PuniLeafChecks['gate']>[1]
        | {
            readonly stage: 'moved-base';
            readonly candidateBase: string;
            readonly candidateHead: string;
          },
    ): Promise<string | undefined>;
  };
  readonly deliveries: PuniLeafDeliveries;
  readonly journal: PuniLeafJournal;
  readonly taken: PuniTakenLeaves;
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
  { work, checks, deliveries, journal, taken }: PuniLeafBuildPorts,
): Promise<PuniBuiltLeaves> {
  let turn: Promise<unknown> = Promise.resolve();
  const stopped: string[] = [];
  const stoppedFor = (leaf: PuniPlannedLeaf): PuniLeafOutcome | undefined =>
    leaf.touches.some((path) => stopped.some((other) => pathsOverlap(path, other)))
      ? { owner: 'it touches what a decision against the design bears on: a new plan is needed' }
      : undefined;
  const oneAtATime = <Value>(deliver: () => Promise<Value>): Promise<Value> => {
    const next = turn.then(deliver, deliver);
    turn = next;
    return next;
  };
  const proofOf = (leaf: PuniPlannedLeaf, candidate: PuniLeafCandidate, accepted: PuniTakenLeaf) =>
    digestOfDraft(['pinned-nx-range/1', leaf, candidate, accepted]);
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
    const started = (await journal.read()).get(leaf.number);
    if (started?.state === 'started') {
      await journal.execution?.dispatch();
      await journal.write(leaf.number, {
        ...started,
        proof: proofOf(leaf, candidate, verdict.taken),
      });
    }
    const delivery = await oneAtATime(
      async () =>
        stoppedFor(leaf) ??
        deliveries.deliver(leaf, candidate, (moved) =>
          checks.gate(moved, {
            stage: 'moved-base',
            candidateBase: candidate.base,
            candidateHead: candidate.commit,
          }),
        ),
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
    await journal.execution?.dispatch();
    const started = (await journal.read()).get(leaf.number);
    const accepted = (await taken.read()).get(leaf.number);
    if (
      started?.state === 'started' &&
      accepted !== undefined &&
      started.proof === proofOf(leaf, candidate, accepted)
    )
      return outcomeOf(leaf, { taken: accepted }, candidate);
    return outcomeOf(leaf, await takeLeaf(leaf, candidate, checks), candidate);
  };
  const findDelivery: PuniLeafRunPorts['findDelivery'] = async (leaf, entry) => {
    if (entry.state === 'failed') return deliveries.find(leaf, { exhaustedReason: entry.reason });
    if (changesCode(leaf))
      return deliveries.find(leaf, {
        legacyStart: entry.state === 'started' && entry.attempt === undefined,
      });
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
    onReconciled(entries) {
      for (const entry of entries.values())
        if (entry.state === 'failed') stopped.push(...(entry.stops ?? []));
    },
  });
  const leaves = new Map(leavesOf(plan.workItems).map((leaf) => [leaf.number, leaf]));
  const kept = await taken.read();
  for (const [number, entry] of await journal.read()) {
    const planned = leaves.get(number);
    // Exhausted credit has no new worktree. Its failure count cannot identify a fourth attempt.
    if (
      entry.state === 'done' &&
      entry.failures < triesPerLeaf &&
      planned !== undefined &&
      changesCode(planned)
    ) {
      await work.release?.(planned, entry.failures + 1);
    }
    const leaf = kept.get(number);
    if (entry.state !== 'done' || leaf?.commits === undefined) continue;
    if (!leaf.commits.includes(entry.delivery)) {
      // For terminal recovery the earlier commits identify the candidate that earned the scores.
      const commits =
        // eslint-disable-next-line puni/scrubbed-writes -- a done leaf's delivery is its commit, and the build host scrubs what it writes
        entry.failures >= triesPerLeaf ? [...leaf.commits, entry.delivery] : [entry.delivery];
      await taken.write({ ...leaf, commits });
    }
  }
  return { report, taken: await taken.read() };
}
