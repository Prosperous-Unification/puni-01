import { type LeafJournal, type LeafOutcome, type LeafRunReport, runLeaves } from './leaf-runner';
import type { LeafLimits, PlannedLeaf, ScheduledPlan } from './leaf-schedule';
import {
  type LeafCandidate,
  type LeafChecks,
  type LeafVerdict,
  type TakenLeaf,
  takeCited,
  takeLeaf,
} from './leaf-take';

/** A failure of a leaf's work, which a fresh agent tries again. */
export type LeafFailure = { readonly failed: string };

/** Where the agents of a build do its leaves. */
export interface LeafWork {
  /**
   * Has a fresh agent do `attempt` at `leaf` in a worktree of its own, from the base as it is now,
   * with pushing and pull requests forbidden; answers what it left, or why it failed.
   */
  perform(leaf: PlannedLeaf, attempt: number): Promise<LeafCandidate | LeafFailure>;
  /** Hands a `record` or `operation` leaf out, and answers the result its doer cites. */
  handOut(leaf: PlannedLeaf): Promise<{ readonly cited: string } | LeafFailure>;
}

/** Where taken leaves are delivered: the base branch of the remote. */
export interface LeafDeliveries {
  /**
   * Merges `candidate` onto the base as it is now. When the base moved since the candidate was
   * made, the merged change is checked again by `recheck`, and a failure is not merged. Answers the
   * delivered commit, or why it was not delivered.
   */
  deliver(
    leaf: PlannedLeaf,
    candidate: LeafCandidate,
    recheck: (moved: LeafCandidate) => Promise<string | undefined>,
  ): Promise<{ readonly delivered: string } | LeafFailure>;
  /** The delivered commit of `leaf` the base already holds, as after a crash; none when it holds none. */
  find(leaf: PlannedLeaf): Promise<string | undefined>;
}

/** Where a build keeps what it took of each leaf, so its report has it after a crash. */
export interface TakenLeaves {
  read(): Promise<ReadonlyMap<string, TakenLeaf>>;
  write(leaf: TakenLeaf): Promise<void>;
}

/** What the leaves of a build run through. */
export interface BuildLeafPorts {
  readonly work: LeafWork;
  readonly checks: LeafChecks;
  readonly deliveries: LeafDeliveries;
  readonly journal: LeafJournal;
  readonly taken: TakenLeaves;
}

/** What became of the leaves of a build, and what was taken of each one delivered. */
export interface BuiltLeaves {
  readonly report: LeafRunReport;
  readonly taken: ReadonlyMap<string, TakenLeaf>;
}

/** Whether `leaf` changes the repository rather than leaving a record or an operation's result. */
const changesCode = (leaf: PlannedLeaf): boolean =>
  leaf.delivery !== 'record' && leaf.delivery !== 'operation';

/**
 * Runs the leaves of `plan` by {@link runLeaves}. A leaf that changes the repository is done by an
 * agent in its own worktree and judged by {@link takeLeaf}; a `record` or `operation` is handed
 * out and judged by the result it cites. Taken leaves are delivered one at a time, each on the
 * base as the one before left it.
 */
export async function buildLeaves(
  plan: ScheduledPlan,
  limits: LeafLimits,
  { work, checks, deliveries, journal, taken }: BuildLeafPorts,
): Promise<BuiltLeaves> {
  let turn: Promise<unknown> = Promise.resolve();
  const oneAtATime = <Value>(deliver: () => Promise<Value>): Promise<Value> => {
    const next = turn.then(deliver, deliver);
    turn = next;
    return next;
  };
  const outcomeOf = async (
    leaf: PlannedLeaf,
    verdict: LeafVerdict,
    candidate?: LeafCandidate,
  ): Promise<LeafOutcome> => {
    if ('refused' in verdict) return { failed: verdict.refused };
    if ('owner' in verdict) return verdict;
    if (candidate === undefined) {
      await taken.write(verdict.taken);
      return { delivered: verdict.taken.cited ?? '' };
    }
    const delivery = await oneAtATime(() =>
      deliveries.deliver(leaf, candidate, (moved) => checks.gate(moved)),
    );
    if ('failed' in delivery) return delivery;
    await taken.write({ ...verdict.taken, commits: [delivery.delivered] });
    return delivery;
  };
  const start = async (leaf: PlannedLeaf, attempt: number): Promise<LeafOutcome> => {
    if (!changesCode(leaf)) {
      const handed = await work.handOut(leaf);
      return 'failed' in handed ? handed : outcomeOf(leaf, takeCited(leaf, handed.cited));
    }
    const candidate = await work.perform(leaf, attempt);
    if ('failed' in candidate) return candidate;
    return outcomeOf(leaf, await takeLeaf(leaf, candidate, checks), candidate);
  };
  const findDelivery = async (leaf: PlannedLeaf) =>
    changesCode(leaf) ? deliveries.find(leaf) : (await taken.read()).get(leaf.number)?.cited;
  const report = await runLeaves(plan, limits, { start, findDelivery, journal });
  return { report, taken: await taken.read() };
}
