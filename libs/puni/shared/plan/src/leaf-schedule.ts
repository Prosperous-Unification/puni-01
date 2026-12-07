import {
  itemDays,
  leavesOf,
  parentOf,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { posix } from 'node:path';
import { PuniLeafScheduleRefused } from './failures';

/** The part of a plan of form 2 its leaves are scheduled by. */
export type PuniSchedulablePlan = Pick<PuniPlanForm2Draft, 'workItems' | 'estimating'>;

/** A work item of a plan of form 2. */
export type PuniPlannedLeaf = PuniPlanForm2Draft['workItems'][number];

/** How many times a leaf is tried, each by a fresh agent, before it waits for the owner: once, then twice more. */
export const triesPerLeaf = 3;

/** How many leaves may run at once. */
export interface PuniLeafLimits {
  /** The most the build runs at once. */
  readonly atOnce: number;
  /** The most the login the agents use allows at once. */
  readonly login: number;
}

/** What has become of a plan's leaves so far, by number. */
export interface PuniLeafProgress {
  /** Leaves whose delivery is recorded. */
  readonly done: ReadonlySet<string>;
  readonly running: ReadonlySet<string>;
  /** How many times each leaf that failed has failed. */
  readonly failures: ReadonlyMap<string, number>;
  /** Operations that were started and whose end is not known, as after a crash. */
  readonly unknownEnds: ReadonlySet<string>;
  /** Leaves whose pull request waits for the owner to merge it. */
  readonly pending: ReadonlySet<string>;
}

/** A leaf that cannot go on until someone looks at it. */
export interface PuniBlockedLeaf {
  readonly number: string;
  /** `operation-end-unknown`: an operation was started and nothing shows whether it ended. */
  readonly reason: 'operation-end-unknown';
}

/** What to do with a plan's leaves now. */
export interface PuniLeafSchedule {
  /** The leaves to start now, the first first. */
  readonly start: readonly string[];
  /** Leaves that failed {@link triesPerLeaf} times. */
  readonly owner: readonly string[];
  readonly blocked: readonly PuniBlockedLeaf[];
}

const refuse = (reason: string): never => {
  throw new PuniLeafScheduleRefused({ details: { reason } });
};

/**
 * `path` as a normal path in the repository: no `./`, no `//`, no `a/../`, no trailing `/`; `.`
 * for the whole repository.
 *
 * @throws PuniLeafScheduleRefused for an absolute path, one that leaves the repository, or a glob,
 * which names no one path.
 */
export function normalPath(path: string): string {
  if (posix.isAbsolute(path)) return refuse(`the path ${path} is absolute, not in the repository`);
  if (/[*?[\]]/u.test(path)) return refuse(`the path ${path} is a glob, not a path`);
  const normal = posix.normalize(path).replace(/\/+$/u, '');
  if (normal === '..' || normal.startsWith('../')) {
    return refuse(`the path ${path} leaves the repository`);
  }
  return normal === '' ? '.' : normal;
}

/** Whether `path` is `outer` or lies under it, compared as {@link normalPath} makes them; all lies under `.`. */
export function isWithin(path: string, outer: string): boolean {
  const [inner, around] = [normalPath(path), normalPath(outer)];
  return around === '.' || inner === around || inner.startsWith(`${around}/`);
}

/** The path of a documentation home given as `path` or `path#symbol`. */
export const homePath = (home: string): string => home.split('#')[0] ?? home;

/** Whether two paths overlap: the same, one a directory the other is under, or either the whole repository. */
export function pathsOverlap(left: string, right: string): boolean {
  const [one, other] = [normalPath(left), normalPath(right)];
  if (one === '.' || other === '.') return true;
  return one === other || one.startsWith(`${other}/`) || other.startsWith(`${one}/`);
}

/** The lowest confidence of a leaf's estimates; an estimate without one, or a leaf that gives none, counts as the least sure. */
const confidenceOf = ({ estimates }: PuniPlannedLeaf): number =>
  Math.min(
    ...estimates.map(({ confidence = 0 }) => confidence),
    ...(estimates.length === 0 ? [0] : []),
  );

/** For each leaf, the leaves it waits for: those at or under what it or any item above it depends on. */
function needsOf(items: readonly PuniPlannedLeaf[], leaves: readonly PuniPlannedLeaf[]) {
  const byNumber = new Map(items.map((one) => [one.number, one]));
  const under = (number: string): readonly string[] => {
    if (!byNumber.has(number)) return refuse(`a dependency names ${number}, which no item has`);
    return leaves
      .map((leaf) => leaf.number)
      .filter((leaf) => leaf === number || leaf.startsWith(`${number}.`));
  };
  return new Map(
    leaves.map((leaf) => {
      const needs = new Set<string>();
      for (let at: string | undefined = leaf.number; at !== undefined; at = parentOf(at)) {
        const above =
          byNumber.get(at) ?? refuse(`${leaf.number} is under ${at}, which no item has`);
        for (const dependency of above.dependsOn)
          for (const one of under(dependency)) needs.add(one);
      }
      return [leaf.number, needs] as const;
    }),
  );
}

/** For each leaf, the days of the longest chain of leaves that waits for it, its own included. */
function chainsOf(
  { estimating }: PuniSchedulablePlan,
  leaves: readonly PuniPlannedLeaf[],
  needs: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlyMap<string, number> {
  const chains = new Map<string, number>();
  const visiting = new Set<string>();
  const chainOf = (leaf: PuniPlannedLeaf): number => {
    const known = chains.get(leaf.number);
    if (known !== undefined) return known;
    if (visiting.has(leaf.number)) return refuse(`${leaf.number} waits for itself`);
    visiting.add(leaf.number);
    const after = leaves.filter(({ number }) => needs.get(number)?.has(leaf.number) === true);
    const chain = itemDays(leaf.estimates, estimating) + Math.max(0, ...after.map(chainOf));
    visiting.delete(leaf.number);
    chains.set(leaf.number, chain);
    return chain;
  };
  for (const leaf of leaves) chainOf(leaf);
  return chains;
}

/**
 * What to do with the leaves of `plan` now. A leaf waits for every leaf its own dependencies and
 * those of each item above it reach. Of those that wait for nothing, it starts first the one with
 * the longest chain of days waiting for it, then the least sure, then the lowest number, while
 * fewer than `limits` run. A leaf whose `touches` overlap one running or starting, one whose pull
 * request is pending, or an operation whose end is unknown, is passed over for the next that fits.
 * Paths are compared as {@link normalPath} makes them, and a leaf whose documentation home is no path
 * it touches is refused, since no change it may make could ever change that home.
 */
export function scheduleLeaves(
  plan: PuniSchedulablePlan,
  progress: PuniLeafProgress,
  limits: PuniLeafLimits,
): PuniLeafSchedule {
  const room = Math.min(limits.atOnce, limits.login);
  if (!Number.isInteger(room) || room < 1)
    refuse(`at most ${String(room)} may run at once, not a whole number from 1`);
  const leaves = leavesOf(plan.workItems);
  const needs = needsOf(plan.workItems, leaves);
  const chains = chainsOf(plan, leaves, needs);
  const { done, running, failures, unknownEnds, pending } = progress;
  const settled = leaves.filter(
    ({ number }) => done.has(number) || running.has(number) || pending.has(number),
  );
  const open = leaves.filter((leaf) => !settled.includes(leaf));
  const blocked = open.filter(({ number }) => unknownEnds.has(number));
  const owner = open.filter(({ number }) => (failures.get(number) ?? 0) >= triesPerLeaf);
  const ready = open
    .filter((leaf) => !blocked.includes(leaf) && !owner.includes(leaf))
    .filter(({ number }) => [...(needs.get(number) ?? [])].every((need) => done.has(need)))
    .sort(
      (one, other) =>
        (chains.get(other.number) ?? 0) - (chains.get(one.number) ?? 0) ||
        confidenceOf(one) - confidenceOf(other) ||
        one.number.localeCompare(other.number, 'en', { numeric: true }),
    );
  for (const leaf of leaves) {
    leaf.touches.forEach(normalPath);
    const docs = leaf.docs === undefined || 'none' in leaf.docs ? [] : leaf.docs;
    const outside = docs.find(
      (home) => !leaf.touches.some((touch) => isWithin(homePath(home), touch)),
    );
    if (outside !== undefined) {
      refuse(`${leaf.number} names the documentation home ${outside}, which is no path it touches`);
    }
  }
  const holding = (number: string) =>
    running.has(number) || pending.has(number) || unknownEnds.has(number);
  const taken = leaves.filter(({ number }) => holding(number)).flatMap((leaf) => leaf.touches);
  const start: string[] = [];
  for (const leaf of ready) {
    if (running.size + start.length >= room) break;
    if (leaf.touches.some((path) => taken.some((other) => pathsOverlap(path, other)))) continue;
    start.push(leaf.number);
    taken.push(...leaf.touches);
  }
  return {
    start,
    owner: owner.map(({ number }) => number),
    blocked: blocked.map(({ number }) => ({ number, reason: 'operation-end-unknown' })),
  };
}
