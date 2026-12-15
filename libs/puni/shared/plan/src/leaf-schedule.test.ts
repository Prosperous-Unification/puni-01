import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import fc from 'fast-check';
import { parentOf } from '@puni-monorepo/shared-records';
import { PuniLeafScheduleRefused } from './failures';
import {
  isWithin,
  normalPath,
  pathsOverlap,
  scheduleLeaves,
  triesPerLeaf,
  type PuniLeafLimits,
  type PuniLeafProgress,
  type PuniLeafSchedule,
  type PuniPlannedLeaf,
  type PuniSchedulablePlan,
} from './leaf-schedule';

/** Runs per property: `PUNI_PROPERTY_RUNS`, or 100 in the gate. */
function propertyRuns(): number {
  const said = process.env['PUNI_PROPERTY_RUNS'];
  if (said === undefined) return 100;
  const runs = Number(said);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`PUNI_PROPERTY_RUNS is ${said}, not a whole number from 1`);
  }
  return runs;
}
const runs = { numRuns: propertyRuns() };

const pathAlphabet = [
  'libs/a',
  'libs/a/',
  'libs/a/x.ts',
  './libs/a/x.ts',
  'libs/ab.ts',
  'libs/b',
  'libs/b/y.ts',
  'apps/c',
] as const;
/** Mostly paths that nest, match or miss; now and then one around them all. */
const aPath = fc.oneof(
  { arbitrary: fc.constantFrom(...pathAlphabet), weight: 8 },
  { arbitrary: fc.constantFrom('.', 'libs'), weight: 1 },
);

const segmentsOf = (path: string): readonly string[] =>
  path.split('/').filter((segment) => segment !== '' && segment !== '.');

/** Two paths overlap when the segments of one begin the other's. */
function overlapOracle(left: string, right: string): boolean {
  const [one, other] = [segmentsOf(left), segmentsOf(right)];
  const shorter = one.length <= other.length ? one : other;
  const longer = shorter === one ? other : one;
  return shorter.every((segment, at) => longer[at] === segment);
}

/** Item numbers of a tree three deep, in the order a plan lists them. */
const aTree = fc
  .array(fc.array(fc.nat({ max: 2 }), { maxLength: 3 }), { minLength: 1, maxLength: 5 })
  .map((tops) =>
    tops.flatMap((children, top) => {
      const number = String((top + 1) * 10).padStart(3, '0');
      return [
        number,
        ...children.flatMap((grandchildren, child) => {
          const under = `${number}.${String(child + 1)}`;
          return [
            under,
            ...Array.from({ length: grandchildren }, (_, at) => `${under}.${String(at + 1)}`),
          ];
        }),
      ];
    }),
  );

const isUnder = (number: string, owning: string) =>
  number === owning || number.startsWith(`${owning}.`);

const aLeafBody = fc.record({
  days: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
  confidence: fc.option(fc.constantFrom(0.3, 0.6, 0.9), { nil: undefined }),
  touches: fc.uniqueArray(aPath, { minLength: 1, maxLength: 2 }),
  docs: fc.constantFrom('none', 'absent', 'touched', 'anchored'),
  operation: fc.boolean(),
});

/**
 * A plan of form 2: each leaf touches paths of the alphabet and names a documentation home within
 * them. With `cycles`, an item may depend on any item; without, only on one listed before it that
 * is no ancestor, so every dependency points back up the list.
 */
function aPlan(cycles: boolean): fc.Arbitrary<PuniSchedulablePlan> {
  return aTree.chain((numbers) =>
    fc
      .tuple(
        fc.tuple(
          ...numbers.map((number, at) => {
            const can = numbers.filter(
              (other, before) =>
                cycles || (before < at && !isUnder(number, other) && !isUnder(other, number)),
            );
            if (can.length === 0) return fc.constant([]);
            const some = fc.uniqueArray(fc.constantFrom(...can), { maxLength: 2 });
            return fc.oneof(
              { arbitrary: fc.constant([]), weight: cycles ? 4 : 2 },
              { arbitrary: some, weight: 1 },
            );
          }),
        ),
        fc.tuple(...numbers.map(() => aLeafBody)),
        fc.constantFrom('pert', 'realistic'),
      )
      .map(([dependsOn, bodies, method]) => {
        const parents = new Set(numbers.map(parentOf));
        return {
          workItems: numbers.map((number, at) =>
            itemOf(number, dependsOn[at] ?? [], parents.has(number) ? undefined : bodies[at]),
          ),
          estimating: {
            method,
            pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
            rounding: 'exact',
            depReach: 'whole-item',
          },
        } satisfies PuniSchedulablePlan;
      }),
  );
}

function itemOf(
  number: string,
  dependsOn: readonly string[],
  leaf: typeof aLeafBody extends fc.Arbitrary<infer Body> ? Body | undefined : never,
): PuniPlannedLeaf {
  const touches = leaf?.touches ?? [];
  const home = touches[0] === undefined ? '.' : normalPath(touches[0]);
  const docs = {
    none: { docs: { none: 'no home' } },
    absent: {},
    touched: { docs: [home] },
    anchored: { docs: [`${home}#part`] },
  }[leaf?.docs ?? 'absent'];
  const days = leaf?.days;
  return {
    number,
    name: `item ${number}`,
    type: null,
    notes: '',
    evidence: ['shown'],
    delivery: leaf?.operation === true ? 'operation' : 'pr',
    dependsOn: [...dependsOn],
    priority: null,
    traces: [],
    estimates:
      days === undefined
        ? []
        : [
            {
              step: 'build',
              optimistic: days,
              realistic: days,
              pessimistic: days * 2,
              ...(leaf?.confidence === undefined ? {} : { confidence: leaf.confidence }),
            },
          ],
    touches: [...touches],
    ...docs,
  };
}

const leafNumbers = ({ workItems }: PuniSchedulablePlan) => {
  const parents = new Set(workItems.map(({ number }) => parentOf(number)));
  return workItems.map(({ number }) => number).filter((number) => !parents.has(number));
};

/** What each leaf waits for, found apart from the scheduler: what it or an ancestor depends on. */
function needsOracle(plan: PuniSchedulablePlan): ReadonlyMap<string, ReadonlySet<string>> {
  const leaves = leafNumbers(plan);
  const byNumber = new Map(plan.workItems.map((owning) => [owning.number, owning]));
  return new Map(
    leaves.map((leaf) => {
      const dependencies = [...byNumber.values()]
        .filter(({ number }) => isUnder(leaf, number))
        .flatMap(({ dependsOn }) => dependsOn);
      const needs = leaves.filter((other) => dependencies.some((owning) => isUnder(other, owning)));
      return [leaf, new Set(needs)] as const;
    }),
  );
}

function hasCycle(needs: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const state = new Map<string, 'visiting' | 'seen'>();
  const visit = (leaf: string): boolean => {
    if (state.get(leaf) === 'visiting') return true;
    if (state.get(leaf) === 'seen') return false;
    state.set(leaf, 'visiting');
    const found = [...(needs.get(leaf) ?? [])].some(visit);
    state.set(leaf, 'seen');
    return found;
  };
  return [...needs.keys()].some(visit);
}

const touchesOf = (plan: PuniSchedulablePlan, number: string): readonly string[] =>
  plan.workItems.find((owning) => owning.number === number)?.touches ?? [];

const overlapsAny = (plan: PuniSchedulablePlan, number: string, others: Iterable<string>) =>
  [...others].some((other) =>
    touchesOf(plan, number).some((path) =>
      touchesOf(plan, other).some((otherPath) => overlapOracle(path, otherPath)),
    ),
  );

/** Every rule one schedule keeps, checked against the progress it was made from. */
function expectKept(
  plan: PuniSchedulablePlan,
  progress: PuniLeafProgress,
  limits: PuniLeafLimits,
  schedule: PuniLeafSchedule,
): void {
  const { done, running, failures, unknownEnds, pending, held = new Set<string>() } = progress;
  const needs = needsOracle(plan);
  const room = Math.min(limits.atOnce, limits.login);
  const settled = (leaf: string) => done.has(leaf) || running.has(leaf) || pending.has(leaf);
  const open = leafNumbers(plan).filter((leaf) => !settled(leaf));
  const toOwner = open.filter((leaf) => (failures.get(leaf) ?? 0) >= triesPerLeaf);
  const holdingPaths = [...running, ...pending, ...unknownEnds];
  expect(schedule.start.length).toBeLessThanOrEqual(Math.max(0, room - running.size));
  expect(schedule.owner).toEqual(toOwner);
  expect(schedule.blocked.map(({ number }) => number)).toEqual(
    open.filter((leaf) => unknownEnds.has(leaf)),
  );
  const onHold = open.filter(
    (leaf) => held.has(leaf) && !toOwner.includes(leaf) && !unknownEnds.has(leaf),
  );
  expect(
    schedule.waiting.flatMap(({ number, reason }) => (reason === 'held' ? [number] : [])),
  ).toEqual(onHold);
  schedule.start.forEach((leaf, at) => {
    expect(open).toContain(leaf);
    expect(toOwner).not.toContain(leaf);
    expect(unknownEnds.has(leaf)).toBe(false);
    expect(held.has(leaf)).toBe(false);
    expect([...(needs.get(leaf) ?? [])].filter((need) => !done.has(need))).toEqual([]);
    expect(overlapsAny(plan, leaf, [...holdingPaths, ...schedule.start.slice(0, at)])).toBe(false);
  });
  if (running.size + schedule.start.length < room) {
    const ready = open.filter(
      (leaf) =>
        !toOwner.includes(leaf) &&
        !unknownEnds.has(leaf) &&
        !held.has(leaf) &&
        !schedule.start.includes(leaf) &&
        [...(needs.get(leaf) ?? [])].every((need) => done.has(need)),
    );
    for (const leaf of ready)
      expect(overlapsAny(plan, leaf, [...holdingPaths, ...schedule.start])).toBe(true);
  }
}

const aLimits = fc.record({
  atOnce: fc.integer({ min: 1, max: 4 }),
  login: fc.integer({ min: 1, max: 4 }),
});

/** The progress of a run part way: each leaf in one state, with some failures behind it, and now and then held; with none held, `held` is as often absent. */
function aProgress(plan: PuniSchedulablePlan): fc.Arbitrary<PuniLeafProgress> {
  const leaves = leafNumbers(plan);
  return fc
    .tuple(
      fc.tuple(
        ...leaves.map(() =>
          fc.constantFrom('open', 'open', 'open', 'done', 'done', 'running', 'pending', 'unknown'),
        ),
      ),
      fc.tuple(...leaves.map(() => fc.constantFrom(0, 0, 0, 1, triesPerLeaf - 1, triesPerLeaf))),
      fc.tuple(...leaves.map(() => fc.constantFrom(false, false, false, true))),
      fc.boolean(),
    )
    .map(([states, failed, heldAt, heldBesideNone]) => {
      const inState = (state: string) => new Set(leaves.filter((_, at) => states[at] === state));
      return {
        done: inState('done'),
        running: inState('running'),
        pending: inState('pending'),
        unknownEnds: inState('unknown'),
        failures: new Map(leaves.map((leaf, at) => [leaf, failed[at] ?? 0])),
        ...(heldAt.includes(true) || heldBesideNone
          ? { held: new Set(leaves.filter((_, at) => heldAt[at] === true)) }
          : {}),
      };
    });
}

describe('[p10] the paths two leaves touch', () => {
  test('overlap is symmetric, reflexive, and the overlap of their segments', () => {
    fc.assert(
      fc.property(aPath, aPath, (left, right) => {
        expect(pathsOverlap(left, left)).toBe(true);
        expect(pathsOverlap(left, right)).toBe(pathsOverlap(right, left));
        expect(pathsOverlap(left, right)).toBe(overlapOracle(left, right));
        if (isWithin(left, right)) expect(pathsOverlap(left, right)).toBe(true);
      }),
      runs,
    );
  });
});

describe('[p10] one schedule of an acyclic plan', () => {
  test('starts no two leaves that overlap, nor more than there is room for, nor any not ready', () => {
    const aCase = aPlan(false).chain((plan) =>
      fc.tuple(fc.constant(plan), aProgress(plan), aLimits),
    );
    fc.assert(
      fc.property(aCase, ([plan, progress, limits]) => {
        expectKept(plan, progress, limits, scheduleLeaves(plan, progress, limits));
      }),
      runs,
    );
  });
});

describe('[p20] one schedule', () => {
  test('is the same for the same plan in any order', () => {
    const aCase = aPlan(false).chain((plan) =>
      fc.tuple(
        fc.constant(plan),
        aProgress(plan),
        aLimits,
        fc.shuffledSubarray([...plan.workItems], { minLength: plan.workItems.length }),
      ),
    );
    fc.assert(
      fc.property(aCase, ([plan, progress, limits, reordered]) => {
        const schedule = scheduleLeaves(plan, progress, limits);
        expect(scheduleLeaves(plan, progress, limits)).toEqual(schedule);
        const again = scheduleLeaves({ ...plan, workItems: reordered }, progress, limits);
        expect(again.start).toEqual(schedule.start);
      }),
      runs,
    );
  });

  test('of a plan whose leaves wait on each other in a circle is refused', () => {
    fc.assert(
      fc.property(aPlan(true), aLimits, (plan, limits) => {
        const progress = {
          done: new Set<string>(),
          running: new Set<string>(),
          pending: new Set<string>(),
          unknownEnds: new Set<string>(),
          failures: new Map<string, number>(),
        };
        if (hasCycle(needsOracle(plan))) {
          throws(() => scheduleLeaves(plan, progress, limits), PuniLeafScheduleRefused);
        } else expectKept(plan, progress, limits, scheduleLeaves(plan, progress, limits));
      }),
      runs,
    );
  });
});

type Ending = 'done' | 'failed' | 'pending' | 'unknown';

describe('[p10] held', () => {
  test('a progress without held schedules as before', () => {
    const body = { days: 1, confidence: undefined, docs: 'absent', operation: false } as const;
    const plan: PuniSchedulablePlan = {
      workItems: [
        itemOf('010', [], { ...body, touches: ['libs/a'] }),
        itemOf('020', [], { ...body, touches: ['libs/b'] }),
      ],
      estimating: {
        method: 'pert',
        pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
        rounding: 'exact',
        depReach: 'whole-item',
      },
    };
    const progress: PuniLeafProgress = {
      done: new Set(),
      running: new Set(),
      failures: new Map(),
      unknownEnds: new Set(),
      pending: new Set(),
    };
    const limits = { atOnce: 2, login: 2 };
    const asBefore = { start: ['010', '020'], owner: [], blocked: [], waiting: [] };
    expect(scheduleLeaves(plan, progress, limits)).toEqual(asBefore);
    expect(scheduleLeaves(plan, { ...progress, held: new Set() }, limits)).toEqual(asBefore);
    expect(scheduleLeaves(plan, { ...progress, held: new Set(['020']) }, limits)).toEqual({
      ...asBefore,
      start: ['010'],
      waiting: [{ number: '020', reason: 'held' }],
    });
  });
});

describe('[p10] a run driven to its end', () => {
  test('keeps every rule at each step and stops only with nothing left it may start', () => {
    const aCase = fc.tuple(
      aPlan(false),
      aLimits,
      fc.infiniteStream(
        fc.record({
          ends: fc.boolean(),
          ending: fc.constantFrom<Ending>('done', 'done', 'failed', 'pending', 'unknown'),
        }),
      ),
    );
    fc.assert(
      fc.property(aCase, ([plan, limits, choices]) => {
        const leaves = leafNumbers(plan);
        const done = new Set<string>();
        const running = new Set<string>();
        const pending = new Set<string>();
        const unknownEnds = new Set<string>();
        const failures = new Map<string, number>();
        const choice = choices[Symbol.iterator]();
        const next = () => choice.next().value as { ends: boolean; ending: Ending };
        let last: PuniLeafSchedule | undefined;
        for (let step = 0; step < leaves.length * (triesPerLeaf + 2) * 2 + 2; step += 1) {
          const progress = {
            done,
            running: new Set(running),
            pending: new Set(pending),
            unknownEnds,
            failures,
          };
          last = scheduleLeaves(plan, progress, limits);
          expectKept(plan, progress, limits, last);
          for (const leaf of last.start) running.add(leaf);
          if (running.size === 0 && pending.size === 0) break;
          const busy = [...pending, ...running];
          const ending = busy.filter((_, at) => at === 0 || next().ends);
          for (const leaf of ending) {
            if (pending.delete(leaf)) {
              done.add(leaf);
              continue;
            }
            running.delete(leaf);
            const how = next().ending;
            if (how === 'done') done.add(leaf);
            else if (how === 'pending') pending.add(leaf);
            else if (how === 'unknown') unknownEnds.add(leaf);
            else failures.set(leaf, (failures.get(leaf) ?? 0) + 1);
          }
        }
        expect(running.size + pending.size).toBe(0);
        const needs = needsOracle(plan);
        const stopped = new Set([...(last?.owner ?? []), ...unknownEnds]);
        for (const leaf of leaves.filter((one) => !done.has(one) && !stopped.has(one))) {
          const waits = [...(needs.get(leaf) ?? [])].some((need) => !done.has(need));
          expect(waits || overlapsAny(plan, leaf, unknownEnds)).toBe(true);
        }
      }),
      runs,
    );
  });
});
