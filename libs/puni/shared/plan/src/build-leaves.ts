import {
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

/** A failure of a leaf's work, which a fresh agent tries again. */
export type PuniLeafFailure = { readonly failure: string };

/** Where the agents of a build do its leaves. */
export interface PuniLeafWorkers {
  /**
   * Has a fresh agent do `attempt` at `leaf` in a worktree of its own, from the base as it is now,
   * with pushing and pull requests forbidden, told `earlier`, why the attempt before failed;
   * answers what it left, or why it failed.
   */
  perform(
    leaf: PuniPlannedLeaf,
    attempt: number,
    earlier?: string,
  ): Promise<PuniLeafCandidate | PuniLeafFailure>;
  /**
   * Hands a `record` or `operation` leaf out: answers the result its doer cites, or where the
   * result is still awaited, `pending`, which is asked for again on the next run.
   */
  handOut(
    leaf: PuniPlannedLeaf,
  ): Promise<{ readonly cited: string } | { readonly pending: string } | PuniLeafFailure>;
}

/** Where taken leaves are delivered: the base branch of the remote. */
export interface PuniLeafDeliveries {
  /**
   * Merges `candidate` onto the base as it is now. When the base moved since the candidate was
   * made, the merged change is checked again by `recheck`, and a failure is not merged. Answers the
   * delivered commit; or, where the plan may not merge, the pull request left `pending` for the
   * owner; or why it was not delivered: as a failure, which a fresh agent tries again, or as the
   * `owner`'s, such as a push the remote refuses whatever the change, which no try mends.
   */
  deliver(
    leaf: PuniPlannedLeaf,
    candidate: PuniLeafCandidate,
    recheck: (moved: PuniLeafCandidate) => Promise<string | undefined>,
  ): Promise<
    | { readonly delivered: string }
    | { readonly pending: string }
    | { readonly owner: string }
    | PuniLeafFailure
  >;
  /**
   * The commit on the base that delivered `leaf`, as after a crash or once the owner merged its
   * pull request; why it is the `owner`'s, as when its pull request was closed without being
   * merged; none when the base holds none.
   */
  find(leaf: PuniPlannedLeaf): Promise<string | { readonly owner: string } | undefined>;
}

/** Where a build keeps what it took of each leaf, so its report has it after a crash. */
export interface PuniTakenLeaves {
  read(): Promise<ReadonlyMap<string, PuniTakenLeaf>>;
  write(leaf: PuniTakenLeaf): Promise<void>;
}

/** What the leaves of a build run through. */
export interface PuniLeafBuildPorts {
  readonly work: PuniLeafWorkers;
  readonly checks: PuniLeafChecks;
  readonly deliveries: PuniLeafDeliveries;
  readonly journal: PuniLeafJournal;
  readonly taken: PuniTakenLeaves;
}

/** What became of the leaves of a build, and what was taken of each one delivered. */
export interface PuniBuiltLeaves {
  readonly report: PuniLeafRunReport;
  readonly taken: ReadonlyMap<string, PuniTakenLeaf>;
}

/** Whether `leaf` changes the repository rather than leaving a record or an operation's result. */
const changesCode = (leaf: PuniPlannedLeaf): boolean =>
  leaf.delivery !== 'record' && leaf.delivery !== 'operation';

/**
 * Runs the leaves of `plan` by {@link runLeaves}. A leaf that changes the repository is done by an
 * agent in its own worktree and judged by {@link takeLeaf}; a `record` or `operation` is handed
 * out and judged by the result it cites. Taken leaves are delivered one at a time, each on the
 * base as the one before left it; what was taken of a leaf is kept before it is merged, so a merge
 * found again after a crash still has it. A decision against the design stops the leaves that
 * touch what it bears on, which wait for the owner and a new plan: the paths it stops are kept in
 * the journal and read when the build starts again, and a leaf already running that touches them
 * is stopped before it is delivered.
 */
export async function buildLeaves(
  plan: PuniSchedulablePlan,
  limits: PuniLeafLimits,
  { work, checks, deliveries, journal, taken }: PuniLeafBuildPorts,
): Promise<PuniBuiltLeaves> {
  let turn: Promise<unknown> = Promise.resolve();
  /** Paths a decision against the design bears on: leaves that touch them wait for a new plan. */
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
  const report = await runLeaves(plan, limits, { start, findDelivery, journal });
  const kept = await taken.read();
  for (const [number, entry] of await journal.read()) {
    const leaf = kept.get(number);
    if (entry.state !== 'done' || leaf?.commits === undefined) continue;
    if (!leaf.commits.includes(entry.delivery)) {
      await taken.write({ ...leaf, commits: [entry.delivery] });
    }
  }
  return { report, taken: await taken.read() };
}
