import { findCycles } from '@puni-monorepo/shared-graph';
import type { PlanDraft } from '@puni-monorepo/shared-records';
import { type Problem, problemsOf, repeatedIn } from './draft-problem';

type StoredItem = PlanDraft['workItems'][number];

/** A work item of a draft, one with no type or priority saying nothing of it, as a reply gives it. */
export type WorkItem = Omit<StoredItem, 'type' | 'priority'> & {
  readonly type?: string;
  readonly priority?: number;
};

/** The steps and work items of a draft, and how they are estimated. */
export interface Work extends Pick<PlanDraft, 'steps' | 'estimating'> {
  readonly workItems: readonly WorkItem[];
}

/** The number of the parent of `number`, or none for one at the top. */
export function parentOf(number: string): string | undefined {
  const at = number.lastIndexOf('.');
  return at === -1 ? undefined : number.slice(0, at);
}

/** The items no other item is under. */
export function leavesOf(items: readonly WorkItem[]): readonly WorkItem[] {
  const parents = new Set(items.map(({ number }) => parentOf(number)));
  return items.filter(({ number }) => !parents.has(number));
}

/** The segments of `number` without leading zeros. */
const segmentsOf = (number: string): readonly string[] =>
  number.split('.').map((segment) => segment.replace(/^0+(?=.)/u, ''));

/** Which of two numbers comes first in the tree: by each segment as a whole number, a parent before its children. */
function compareNumbers(left: string, right: string): number {
  const [ours, theirs] = [segmentsOf(left), segmentsOf(right)];
  for (const [index, segment] of ours.entries()) {
    const other = theirs[index];
    if (other === undefined) return 1;
    if (segment !== other) {
      return segment.length - other.length || (segment < other ? -1 : 1);
    }
  }
  return ours.length - theirs.length;
}

/** What is wrong with the numbers of `items`. Two that differ in leading zeros alone are one number. */
export function judgeNumbers(items: readonly WorkItem[]): readonly Problem[] {
  const numbers = items.map(({ number }) => number);
  const malformed = numbers.filter((number) => !/^\d+(?:\.\d+)*$/u.test(number));
  const formed = numbers.filter((number) => !malformed.includes(number));
  const plain = formed.map((number) => segmentsOf(number).join('.'));
  const again = repeatedIn(plain);
  const repeated = again.map((one) => formed[plain.lastIndexOf(one)] ?? one);
  const orphans = formed.filter((number) => {
    const parent = parentOf(number);
    return parent !== undefined && !numbers.includes(parent);
  });
  const late = formed.filter((number, index) => {
    const before = formed[index - 1];
    return before !== undefined && compareNumbers(before, number) > 0;
  });
  return [
    ...problemsOf('malformed-number', malformed, (number) => `${number} is not a number`),
    ...problemsOf('repeated-number', repeated, (number) => `the number ${number} is repeated`),
    ...problemsOf('missing-parent', orphans, (number) => `${number} has no parent in the plan`),
    ...problemsOf('out-of-tree-order', late, (number) => `${number} comes after a later number`),
  ];
}

/** Whether `one` is `other` or above it. */
const isWithin = (one: string, other: string) => one === other || other.startsWith(`${one}.`);

/**
 * The leaves that wait for one another, as sets. An item waits for every leaf of what it depends on,
 * so a cycle may show only between leaves. Each number is two vertices, so the graph is as big as the
 * plan: its `start` waits for its parent's start and the end of what it depends on; the `end` of a leaf
 * waits for its own start, and that of a parent for the ends of its children.
 */
function leafCycles(
  items: readonly WorkItem[],
  dependenciesOf: (of: WorkItem) => readonly string[],
): readonly (readonly string[])[] {
  const numbers = new Set(items.map(({ number }) => number));
  const leaves = new Set(leavesOf(items).map(({ number }) => number));
  const edges = new Map<string, Set<string>>();
  for (const entry of items) {
    const { number } = entry;
    const starts = dependenciesOf(entry).map((other) => `end ${other}`);
    edges.set(`start ${number}`, new Set(starts));
    edges.set(`end ${number}`, new Set(leaves.has(number) ? [`start ${number}`] : []));
  }
  for (const number of numbers) {
    const parent = parentOf(number);
    if (parent === undefined || !numbers.has(parent)) continue;
    edges.get(`start ${number}`)?.add(`start ${parent}`);
    edges.get(`end ${parent}`)?.add(`end ${number}`);
  }
  return findCycles(edges).map((cycle) =>
    cycle.flatMap((vertex) => {
      const number = vertex.startsWith('end ') ? vertex.slice('end '.length) : '';
      return leaves.has(number) ? [number] : [];
    }),
  );
}

/** What is wrong with the dependencies of `items`. */
export function judgeDependencies(items: readonly WorkItem[]): readonly Problem[] {
  const numbers = new Set(items.map(({ number }) => number));
  const pairs = items.flatMap(({ number, dependsOn }) =>
    [...new Set(dependsOn)].map((other) => ({ number, other })),
  );
  const isRelated = (number: string, other: string) =>
    isWithin(number, other) || isWithin(other, number);
  const unknown = pairs.filter(({ other }) => !numbers.has(other));
  const related = pairs.filter(({ number, other }) => isRelated(number, other));
  const repeated = items.flatMap(({ number, dependsOn }) =>
    repeatedIn(dependsOn).map((other) => ({ number, other })),
  );
  const cycles = leafCycles(items, ({ number, dependsOn }) =>
    dependsOn.filter((other) => numbers.has(other) && !isRelated(number, other)),
  );
  return [
    ...problemsOf(
      'unknown-dependency',
      unknown,
      ({ number, other }) => `${number} depends on ${other}, which is not in the plan`,
    ),
    ...problemsOf(
      'related-dependency',
      related,
      ({ number, other }) => `${number} depends on ${other}, which is itself, above it or under it`,
    ),
    ...problemsOf(
      'repeated-dependency',
      repeated,
      ({ number, other }) => `${number} depends on ${other} more than once`,
    ),
    ...problemsOf(
      'dependency-cycle',
      cycles,
      (cycle) => `these leaves wait for one another: ${cycle.join(', ')}`,
    ),
  ];
}
