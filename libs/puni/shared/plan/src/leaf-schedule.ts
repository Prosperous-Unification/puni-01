import {
  itemDays,
  leavesOf,
  parentOf,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { posix } from 'node:path';
import { PuniLeafScheduleRefused } from './failures';

export type PuniSchedulablePlan = Pick<PuniPlanForm2Draft, 'workItems' | 'estimating'>;

export type PuniPlannedLeaf = PuniPlanForm2Draft['workItems'][number];

export const triesPerLeaf = 3;

export interface PuniLeafLimits {
  readonly atOnce: number;
  readonly login: number;
}

export interface PuniLeafProgress {
  readonly done: ReadonlySet<string>;
  readonly running: ReadonlySet<string>;
  readonly failures: ReadonlyMap<string, number>;
  readonly unknownEnds: ReadonlySet<string>;
  readonly pending: ReadonlySet<string>;
}

export interface PuniBlockedLeaf {
  readonly number: string;
  readonly reason: 'operation-end-unknown';
}

export interface PuniLeafSchedule {
  readonly start: readonly string[];
  readonly owner: readonly string[];
  readonly blocked: readonly PuniBlockedLeaf[];
}

const refuse = (reason: string): never => {
  throw new PuniLeafScheduleRefused({ details: { reason } });
};

/** @throws PuniLeafScheduleRefused for an absolute path, one that leaves the repository, or a glob. */
export function normalPath(path: string): string {
  if (posix.isAbsolute(path)) return refuse(`the path ${path} is absolute, not in the repository`);
  if (/[*?[\]]/u.test(path)) return refuse(`the path ${path} is a glob, not a path`);
  const normal = posix.normalize(path).replace(/\/+$/u, '');
  if (normal === '..' || normal.startsWith('../')) {
    return refuse(`the path ${path} leaves the repository`);
  }
  return normal === '' ? '.' : normal;
}

export function isWithin(path: string, outer: string): boolean {
  const [inner, around] = [normalPath(path), normalPath(outer)];
  return around === '.' || inner === around || inner.startsWith(`${around}/`);
}

export const homePath = (home: string): string => home.split('#')[0] ?? home;

export function pathsOverlap(left: string, right: string): boolean {
  const [one, other] = [normalPath(left), normalPath(right)];
  if (one === '.' || other === '.') return true;
  return one === other || one.startsWith(`${other}/`) || other.startsWith(`${one}/`);
}

const confidenceOf = ({ estimates }: PuniPlannedLeaf): number =>
  Math.min(
    ...estimates.map(({ confidence = 0 }) => confidence),
    ...(estimates.length === 0 ? [0] : []),
  );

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

/** A leaf whose documentation home is no path it touches is refused: no change of it could change that home. */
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
