import {
  itemDays,
  leavesOf,
  parentOf,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import {
  discoverValidateAndCaptureDag,
  materializeMultiEntryDagInputFromRecordCatalog,
} from 'configurable-tree-traversal';
import { repositoryPathOf } from './contract';
export { repositoryPathOf } from './contract';
import { PuniLeafScheduleRefused } from './failures';
import { legacyLeafTries } from './legacy-leaf-outcomes';

export type PuniSchedulablePlan = Pick<PuniPlanForm2Draft, 'workItems' | 'estimating'>;

export type PuniPlannedLeaf = PuniPlanForm2Draft['workItems'][number];

/**
 * The tries a leaf gets before it goes to the owner: the count the retained `leaves.json` journals
 * were written under, which reading them keeps whatever this becomes.
 */
export const triesPerLeaf = legacyLeafTries;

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

/** `needs` names the unfinished leaves at the root of what it waits for; `paths`, the held leaves overlapping it. */
export type PuniWaitingLeaf =
  | {
      readonly number: string;
      readonly reason: 'needs' | 'paths';
      readonly leaves: readonly string[];
    }
  | { readonly number: string; readonly reason: 'room' };

export interface PuniLeafSchedule {
  readonly start: readonly string[];
  readonly owner: readonly string[];
  readonly blocked: readonly PuniBlockedLeaf[];
  readonly waiting: readonly PuniWaitingLeaf[];
}

const refuse = (reason: string): never => {
  throw new PuniLeafScheduleRefused({ details: { reason } });
};

/** Normalizes a scheduled touch with the same path rules used to assess merge authority.
 * @throws PuniLeafScheduleRefused for an absolute path, one that leaves the repository, or a glob.
 */
export function normalPath(path: string): string {
  const normalized = repositoryPathOf(path);
  return 'problem' in normalized ? refuse(normalized.problem) : normalized.path;
}

export function isWithin(path: string, outer: string): boolean {
  const [inner, around] = [normalPath(path), normalPath(outer)];
  return around === '.' || inner === around || inner.startsWith(`${around}/`);
}

export const homePath = (home: string): string => home.split('#')[0] ?? home;

export function leafPathProblems(leaf: PuniPlannedLeaf): readonly string[] {
  const problems: string[] = [];
  const touches = leaf.touches.filter((path, index) => {
    const normalized = repositoryPathOf(path);
    if ('path' in normalized) return true;
    problems.push(
      `${leaf.number} touches[${String(index)}]: ${normalized.problem}. Give a repository-relative path`,
    );
    return false;
  });
  if (leaf.docs === undefined || 'none' in leaf.docs) return problems;
  leaf.docs.forEach((home, index) => {
    const path = homePath(home);
    const field = `${leaf.number} docs[${String(index)}]`;
    const normalized = repositoryPathOf(path);
    const symbol = home.slice(path.length + 1);
    if ('problem' in normalized || (home !== path && (!symbol.trim() || symbol.includes('#')))) {
      problems.push(
        `${field}: ${'problem' in normalized ? normalized.problem : 'give one nonblank symbol after #'}. Give path or path#symbol`,
      );
    } else if (!touches.some((touch) => isWithin(path, touch))) {
      problems.push(
        `${field}: ${leaf.number} names the documentation home ${home}, which is no path it touches. Include its path in touches`,
      );
    }
  });
  return problems;
}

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

function inheritedOf(
  byNumber: ReadonlyMap<string, PuniPlannedLeaf>,
  number: string,
): readonly string[] {
  const dependencies: string[] = [];
  for (let at: string | undefined = number; at !== undefined; at = parentOf(at)) {
    const above = byNumber.get(at) ?? refuse(`${number} is under ${at}, which no item has`);
    dependencies.push(...above.dependsOn);
  }
  return dependencies;
}

/** Each leaf waits for the subgraph completion of every item it or an ancestor depends on; composites are seeded done. */
function sessionOf(
  items: readonly PuniPlannedLeaf[],
  leaves: ReadonlySet<string>,
  done: ReadonlySet<string>,
) {
  const byNumber = new Map(items.map((one) => [one.number, one]));
  const children = new Map<string, string[]>();
  for (const { number } of items) {
    const parent = parentOf(number);
    if (parent !== undefined) children.set(parent, [...(children.get(parent) ?? []), number]);
  }
  const prepared = discoverValidateAndCaptureDag(
    materializeMultiEntryDagInputFromRecordCatalog(items, {
      selectVertexId: ({ number }) => number,
      selectStructuralChildVertexIds: ({ number }) => children.get(number) ?? [],
      selectSubgraphCompletionPrerequisiteVertexIds: ({ number }) =>
        leaves.has(number) ? inheritedOf(byNumber, number) : [],
    }),
  );
  if (prepared.kind === 'invalid') {
    for (const issue of prepared.issues) {
      if (issue.kind !== 'milestoneDependencyStall') continue;
      const [missing] = issue.diagnostics.unresolvedPrerequisiteVertexIds;
      if (missing !== undefined) refuse(`a dependency names ${missing}, which no item has`);
      const [cycle] = issue.diagnostics.milestoneCycleVertexIdComponents;
      if (cycle !== undefined) refuse(`the items ${cycle.join(', ')} wait for each other`);
    }
    return refuse(
      `the plan is no valid graph: ${prepared.issues.map(({ kind }) => kind).join(', ')}`,
    );
  }
  const seeds = items
    .map(({ number }) => number)
    .filter((number) => !leaves.has(number) || done.has(number));
  return prepared.validatedTopology.createExternalWorkSession({
    acceptedCompletedWorkVertexIds: new Set(seeds),
  });
}

type PuniLeafSession = ReturnType<typeof sessionOf>;

function chainsOf(
  { estimating }: PuniSchedulablePlan,
  leaves: readonly PuniPlannedLeaf[],
  snapshot: ReturnType<PuniLeafSession['captureMilestoneSnapshot']>,
): ReadonlyMap<string, number> {
  const numbers = new Set(leaves.map(({ number }) => number));
  const after = new Map(leaves.map(({ number }) => [number, [] as PuniPlannedLeaf[]]));
  for (const leaf of leaves) {
    const { reachedMilestones } = snapshot.queryOriginalPrerequisiteMilestonesOf(
      { vertexId: leaf.number, milestone: 'workCompletion' },
      { includeTransitiveMilestones: true },
    );
    for (const { vertexId, milestone } of reachedMilestones) {
      if (milestone === 'workCompletion' && numbers.has(vertexId)) after.get(vertexId)?.push(leaf);
    }
  }
  const chains = new Map<string, number>();
  const chainOf = (leaf: PuniPlannedLeaf): number => {
    const known = chains.get(leaf.number);
    if (known !== undefined) return known;
    const chain =
      itemDays(leaf.estimates, estimating) +
      Math.max(0, ...(after.get(leaf.number) ?? []).map(chainOf));
    chains.set(leaf.number, chain);
    return chain;
  };
  for (const leaf of leaves) chainOf(leaf);
  return chains;
}

function needsOf(
  snapshot: ReturnType<PuniLeafSession['captureMilestoneSnapshot']>,
  number: string,
): readonly string[] {
  const explained = snapshot.explainMilestone({ vertexId: number, milestone: 'workCompletion' });
  if (explained.kind !== 'live') return [];
  return explained.blockers.flatMap((blocker) =>
    blocker.kind === 'workCompletionUncommitted' && blocker.targetMilestone.vertexId !== number
      ? [blocker.targetMilestone.vertexId]
      : [],
  );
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
  const { done, running, failures, unknownEnds, pending } = progress;
  const session = sessionOf(plan.workItems, new Set(leaves.map(({ number }) => number)), done);
  const boundary = session.runUntilWorkBoundary();
  const frontier = new Set(
    boundary.kind === 'awaitingSettlement'
      ? boundary.workSettlementTickets.map(({ vertexId }) => vertexId)
      : [],
  );
  const snapshot = session.captureMilestoneSnapshot();
  const chains = chainsOf(plan, leaves, snapshot);
  const settled = leaves.filter(
    ({ number }) => done.has(number) || running.has(number) || pending.has(number),
  );
  const open = leaves.filter((leaf) => !settled.includes(leaf));
  const blocked = open.filter(({ number }) => unknownEnds.has(number));
  const owner = open.filter(({ number }) => (failures.get(number) ?? 0) >= triesPerLeaf);
  const free = open.filter((leaf) => !blocked.includes(leaf) && !owner.includes(leaf));
  const ready = free
    .filter(({ number }) => frontier.has(number))
    .sort(
      (one, other) =>
        (chains.get(other.number) ?? 0) - (chains.get(one.number) ?? 0) ||
        confidenceOf(one) - confidenceOf(other) ||
        one.number.localeCompare(other.number, 'en', { numeric: true }),
    );
  for (const leaf of leaves) {
    const [problem] = leafPathProblems(leaf);
    if (problem !== undefined) refuse(problem);
  }
  const holding = (number: string) =>
    running.has(number) || pending.has(number) || unknownEnds.has(number);
  const taken = leaves.filter(({ number }) => holding(number));
  const start: string[] = [];
  const waiting: PuniWaitingLeaf[] = free
    .filter(({ number }) => !frontier.has(number))
    .map(({ number }) => ({ number, reason: 'needs', leaves: needsOf(snapshot, number) }));
  for (const leaf of ready) {
    if (running.size + start.length >= room) {
      waiting.push({ number: leaf.number, reason: 'room' });
      continue;
    }
    const holders = taken.filter((other) =>
      leaf.touches.some((path) => other.touches.some((held) => pathsOverlap(path, held))),
    );
    if (holders.length > 0) {
      waiting.push({
        number: leaf.number,
        reason: 'paths',
        leaves: holders.map(({ number }) => number),
      });
      continue;
    }
    start.push(leaf.number);
    taken.push(leaf);
  }
  return {
    start,
    owner: owner.map(({ number }) => number),
    blocked: blocked.map(({ number }) => ({ number, reason: 'operation-end-unknown' })),
    waiting: waiting.sort((one, other) =>
      one.number.localeCompare(other.number, 'en', { numeric: true }),
    ),
  };
}

export function waitingText(wait: PuniWaitingLeaf): string {
  if (wait.reason === 'room') return `${wait.number} waits for room to run`;
  const leaves = wait.leaves.join(', ');
  return wait.reason === 'paths'
    ? `${wait.number} waits for ${leaves} to free the paths it touches`
    : `${wait.number} waits for ${leaves}`;
}
