import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import {
  type PuniLeafBuildPorts,
  buildLeaves,
  type PuniLeafCandidate,
  type PuniLeafChecks,
  type PuniLeafJournalEntry,
  type PuniPlannedLeaf,
  type PuniSchedulablePlan,
  type PuniTakenLeaf,
  takeLeaf,
  type PuniTestRun,
} from './index';

/** A leaf touching `libs/<number>`, naming the test `libs/<number>/a.test.ts` and the home `wiki/<number>.md`. */
function leaf(number: string, shape: Partial<PuniPlannedLeaf> = {}): PuniPlannedLeaf {
  return {
    number,
    name: `item ${number}`,
    type: null,
    notes: '',
    evidence: ['shown'],
    delivery: 'pr',
    dependsOn: [],
    priority: null,
    traces: [],
    estimates: [{ step: 'build', optimistic: 1, realistic: 1, pessimistic: 1 }],
    touches: [`libs/${number}`, `wiki/${number}.md`],
    tests: [{ name: `libs/${number}/a.test.ts`, proves: 'it works' }],
    docs: [`wiki/${number}.md#Building`],
    ...shape,
  };
}

const planOf = (...workItems: PuniPlannedLeaf[]): PuniSchedulablePlan => ({
  workItems,
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
});

/** A candidate of `leaf` that changes its test, its code and its page. */
function candidateOf(number: string, shape: Partial<PuniLeafCandidate> = {}): PuniLeafCandidate {
  return {
    base: 'b0',
    commit: `c${number}`,
    commits: [`c${number}`],
    paths: [`libs/${number}/a.test.ts`, `libs/${number}/a.ts`, `wiki/${number}.md`],
    pushes: [],
    docsNone: [],
    points: [],
    ...shape,
  };
}

/**
 * Checks under which a test fails on an assertion without the change and passes with it, the gate
 * passes, and each score is the next of `scores`, or 90 when none are given.
 */
function checksOf(
  shape: {
    without?: PuniTestRun;
    with?: PuniTestRun;
    gate?: string;
    scores?: number[];
  } = {},
): PuniLeafChecks & { readonly reviews: ('first' | 'fresh')[] } {
  const scores = [...(shape.scores ?? [90])];
  const reviews: ('first' | 'fresh')[] = [];
  return {
    reviews,
    runTest: (_, __, side) =>
      Promise.resolve(
        side === 'without'
          ? (shape.without ?? { kind: 'failed' })
          : (shape.with ?? { kind: 'passed' }),
      ),
    gate: () => Promise.resolve(shape.gate),
    score: (_, __, review) => {
      reviews.push(review);
      const confidence = scores.shift() ?? (shape.scores === undefined ? 90 : 0);
      return Promise.resolve({ confidence, reason: 'read it' });
    },
  };
}

describe('[p30] takeLeaf compares paths as the scheduler does', () => {
  test('a touch of the whole repository, or written oddly, holds the paths under it', async () => {
    const candidate = candidateOf('010', { paths: ['src/lib/a.ts', 'wiki/010.md'] });
    for (const touch of ['.', 'src//lib', 'src/x/../lib', './src/lib/']) {
      const verdict = await takeLeaf(
        leaf('010', { touches: [touch, 'wiki/010.md'], tests: { none: 'shown' } }),
        candidate,
        checksOf(),
      );
      expect([touch, 'taken' in verdict]).toEqual([touch, true]);
    }
  });
});

describe('[p20] takeLeaf refuses', () => {
  test('a round that pushed', async () => {
    const verdict = await takeLeaf(
      leaf('010'),
      candidateOf('010', { pushes: ['origin refs/heads/main'] }),
      checksOf(),
    );
    expect(verdict).toEqual({
      refused: 'the round pushed, which it may not: origin refs/heads/main',
    });
  });

  test('a change beyond its touches, either path of a rename', async () => {
    const renamed = candidateOf('010', {
      paths: ['libs/elsewhere/old.ts', 'libs/010/old.ts', 'wiki/010.md'],
    });
    expect(await takeLeaf(leaf('010'), renamed, checksOf())).toEqual({
      refused: "the change goes beyond the leaf's touches: libs/elsewhere/old.ts",
    });
  });

  test('a named test that passes without the change', async () => {
    expect(
      await takeLeaf(leaf('010'), candidateOf('010'), checksOf({ without: { kind: 'passed' } })),
    ).toEqual({ refused: 'the test libs/010/a.test.ts passes without the change' });
  });

  test('a named test that did not run without the change, though the run failed', async () => {
    const broken = { kind: 'broken', why: 'Cannot find module ./helper' } as const;
    expect(await takeLeaf(leaf('010'), candidateOf('010'), checksOf({ without: broken }))).toEqual({
      refused:
        'the test libs/010/a.test.ts did not run without the change, so it proves nothing: Cannot find module ./helper',
    });
  });

  test('a named test that fails with the change', async () => {
    expect(
      await takeLeaf(leaf('010'), candidateOf('010'), checksOf({ with: { kind: 'failed' } })),
    ).toEqual({ refused: 'the test libs/010/a.test.ts fails with the change' });
  });

  test('a named documentation home left as it was', async () => {
    const unchanged = candidateOf('010', { paths: ['libs/010/a.test.ts', 'libs/010/a.ts'] });
    expect(await takeLeaf(leaf('010'), unchanged, checksOf())).toEqual({
      refused: 'the change leaves its documentation as it was: wiki/010.md#Building',
    });
  });

  test('a change the affected gate fails', async () => {
    expect(
      await takeLeaf(leaf('010'), candidateOf('010'), checksOf({ gate: 'lint found 2' })),
    ).toEqual({ refused: 'the affected gate fails: lint found 2' });
  });
});

describe('[p20] takeLeaf scores', () => {
  test('takes a leaf scored 80% or more, citing its evidence', async () => {
    const checks = checksOf({ scores: [85] });
    expect(await takeLeaf(leaf('010'), candidateOf('010'), checks)).toEqual({
      taken: {
        number: '010',
        commits: ['c010'],
        tests: ['libs/010/a.test.ts'],
        docs: ['wiki/010.md#Building'],
        scores: [85],
        docsNone: [],
        points: [],
      },
    });
    expect(checks.reviews).toEqual(['first']);
  });

  test('one under 80% gets one fresh review, and under it again waits for the owner', async () => {
    const checks = checksOf({ scores: [60, 70] });
    expect(await takeLeaf(leaf('010'), candidateOf('010'), checks)).toEqual({
      owner: 'scored 70% after a fresh review, under 80%: read it',
    });
    expect(checks.reviews).toEqual(['first', 'fresh']);
  });

  test('a fresh review of 80% or more takes it', async () => {
    const verdict = await takeLeaf(leaf('010'), candidateOf('010'), checksOf({ scores: [60, 90] }));
    expect(verdict).toMatchObject({ taken: { scores: [60, 90] } });
  });
});

/** Ports over fakes: each leaf's agent leaves `candidates`' one, deliveries go onto a base list. */
function portsOf(
  shape: {
    candidates?: (
      leaf: PuniPlannedLeaf,
      attempt: number,
    ) => PuniLeafCandidate | Promise<PuniLeafCandidate>;
    cited?: string;
    checks?: PuniLeafChecks;
    moved?: boolean;
  } = {},
) {
  const entries = new Map<string, PuniLeafJournalEntry>();
  const kept = new Map<string, PuniTakenLeaf>();
  const base: string[] = [];
  const delivering: string[] = [];
  const rechecked: string[] = [];
  const ports: PuniLeafBuildPorts = {
    work: {
      perform: (one, attempt) =>
        Promise.resolve((shape.candidates ?? ((at) => candidateOf(at.number)))(one, attempt)),
      handOut: () => Promise.resolve({ cited: shape.cited ?? 'the record nav/x.md' }),
    },
    checks: shape.checks ?? checksOf(),
    deliveries: {
      deliver: async (one, candidate, recheck) => {
        delivering.push(one.number);
        if (delivering.length > 1) throw new Error('two deliveries at once');
        await new Promise((done) => setTimeout(done, 5));
        if (shape.moved === true) {
          rechecked.push(one.number);
          const failure = await recheck({ ...candidate, base: base.at(-1) ?? 'b0' });
          if (failure !== undefined) {
            delivering.pop();
            return { failure: failure };
          }
        }
        base.push(`m${one.number}`);
        delivering.pop();
        return { delivered: `m${one.number}` };
      },
      find: (one) => Promise.resolve(base.find((merge) => merge === `m${one.number}`)),
    },
    journal: {
      read: () => Promise.resolve(entries),
      write: (number, entry) => {
        entries.set(number, entry);
        return Promise.resolve();
      },
    },
    taken: {
      read: () => Promise.resolve(kept),
      write: (taken) => {
        kept.set(taken.number, taken);
        return Promise.resolve();
      },
    },
  };
  return { ports, base, entries, rechecked };
}

describe('[p20] buildLeaves', () => {
  test('passes on what joins: a piece that joins is built, and a piece held is not', async () => {
    const performed: string[] = [];
    const { ports, base } = portsOf({
      candidates: (one) => {
        performed.push(one.number);
        return candidateOf(one.number);
      },
    });
    const joined = {
      read: () =>
        Promise.resolve({
          items: [leaf('030')],
          alsoWaitsFor: new Map<string, readonly string[]>(),
          held: new Set(['020']),
          version: 1,
        }),
      heard: () => new Promise<void>(() => {}),
    };
    const built = await buildLeaves(
      planOf(leaf('010'), leaf('020')),
      { atOnce: 1, login: 1 },
      { ...ports, joined },
    );
    expect(performed.toSorted()).toEqual(['010', '030']);
    expect(base.toSorted()).toEqual(['m010', 'm030']);
    expect(built.report.waiting).toEqual([{ number: '020', reason: 'held' }]);
  });

  test('delivers taken leaves one at a time and keeps what it took of each', async () => {
    const { ports, base } = portsOf();
    const built = await buildLeaves(
      planOf(leaf('010'), leaf('020'), leaf('030')),
      {
        atOnce: 3,
        login: 3,
      },
      ports,
    );
    expect(built.report.done.toSorted()).toEqual(['010', '020', '030']);
    expect(base.toSorted()).toEqual(['m010', 'm020', 'm030']);
    expect(built.taken.get('020')).toMatchObject({ commits: ['m020'], scores: [90] });
  });

  test('a refused leaf is tried by a fresh agent twice more, then waits for the owner', async () => {
    const attempts: number[] = [];
    const { ports, entries } = portsOf({
      candidates: (one, attempt) => {
        attempts.push(attempt);
        return candidateOf(one.number, { pushes: ['origin refs/heads/x'] });
      },
    });
    const built = await buildLeaves(planOf(leaf('010')), { atOnce: 4, login: 4 }, ports);
    expect(attempts).toEqual([1, 2, 3]);
    expect(built.report.owner).toEqual(['010']);
    expect(entries.get('010')).toMatchObject({ state: 'failed', failures: 3 });
  });

  test('a leaf scored low after its fresh review waits for the owner, tried once', async () => {
    const attempts: number[] = [];
    const { ports } = portsOf({
      candidates: (one, attempt) => {
        attempts.push(attempt);
        return candidateOf(one.number);
      },
      checks: checksOf({ scores: [50, 50] }),
    });
    const built = await buildLeaves(planOf(leaf('010')), { atOnce: 4, login: 4 }, ports);
    expect(attempts).toEqual([1]);
    expect(built.report.owner).toEqual(['010']);
  });

  test('a moved base is checked again, and a failed check is not delivered', async () => {
    const { ports, base, rechecked } = portsOf({
      moved: true,
    });
    let gates = 0;
    const checks: PuniLeafChecks = {
      ...ports.checks,
      gate: () => Promise.resolve((gates += 1) === 2 ? 'the merged change fails' : undefined),
    };
    const built = await buildLeaves(
      planOf(leaf('010'), leaf('020', { dependsOn: ['010'] })),
      { atOnce: 4, login: 4 },
      { ...ports, checks },
    );
    expect(rechecked).toEqual(['010', '010', '020']);
    expect(base).toEqual(['m010', 'm020']);
    expect(built.report.done).toEqual(['010', '020']);
  });

  test('a record is handed out and needs its result cited', async () => {
    const record = leaf('010', { delivery: 'record', tests: { none: 'a record' } });
    const cited = await buildLeaves(planOf(record), { atOnce: 4, login: 4 }, portsOf().ports);
    expect(cited.taken.get('010')).toMatchObject({ cited: 'the record nav/x.md' });
    const empty = await buildLeaves(
      planOf(record),
      { atOnce: 4, login: 4 },
      portsOf({ cited: ' ' }).ports,
    );
    expect(empty.report.owner).toEqual(['010']);
  });

  test('a decision against the design waits for a new plan, and stops the leaves it bears on', async () => {
    const started: string[] = [];
    const against = {
      question: 'Which store?',
      decision: 'A new one',
      againstDesign: true,
      touches: ['libs/030'],
    };
    const { ports } = portsOf({
      candidates: (one) => {
        started.push(one.number);
        return candidateOf(one.number, one.number === '010' ? { points: [against] } : {});
      },
    });
    const built = await buildLeaves(
      planOf(leaf('010'), leaf('030', { dependsOn: ['020'] }), leaf('020')),
      { atOnce: 1, login: 1 },
      ports,
    );
    expect(built.report.owner.toSorted()).toEqual(['010', '030']);
    expect(started.toSorted()).toEqual(['010', '020']);
    expect((await ports.journal.read()).get('010')).toMatchObject({
      reason: 'a decision goes against the design, so a new plan is needed: Which store?',
    });
  });

  test('the paths a decision against the design stops stay stopped when the build starts again', async () => {
    const against = {
      question: 'Which store?',
      decision: 'A new one',
      againstDesign: true,
      touches: ['libs/020'],
    };
    const started: string[] = [];
    const merged = new Set<string>();
    const { ports } = portsOf({
      candidates: (one) => {
        started.push(one.number);
        return candidateOf(one.number, one.number === '010' ? { points: [against] } : {});
      },
    });
    const pendingFirst: PuniLeafBuildPorts = {
      ...ports,
      deliveries: {
        deliver: (one) =>
          Promise.resolve(
            one.number === '030' ? { pending: 'pr of 030' } : { delivered: `m${one.number}` },
          ),
        find: (one) => Promise.resolve(merged.has(one.number) ? `m${one.number}` : undefined),
      },
    };
    const plan = planOf(leaf('010'), leaf('020', { dependsOn: ['030'] }), leaf('030'));
    await buildLeaves(plan, { atOnce: 1, login: 1 }, pendingFirst);
    merged.add('030');
    const again = await buildLeaves(plan, { atOnce: 1, login: 1 }, pendingFirst);
    expect(started).not.toContain('020');
    expect(again.report.owner.toSorted()).toEqual(['010', '020']);
  });

  test('a leaf already running when a decision stops its paths is not delivered', async () => {
    const against = {
      question: 'Which store?',
      decision: 'A new one',
      againstDesign: true,
      touches: ['libs/020'],
    };
    const { ports } = portsOf({
      candidates: (one) =>
        new Promise<PuniLeafCandidate>((done) =>
          setTimeout(
            () => {
              done(candidateOf(one.number, one.number === '010' ? { points: [against] } : {}));
            },
            one.number === '010' ? 10 : 40,
          ),
        ),
    });
    const delivered: string[] = [];
    const built = await buildLeaves(
      planOf(leaf('010'), leaf('020')),
      { atOnce: 2, login: 2 },
      {
        ...ports,
        deliveries: {
          ...ports.deliveries,
          deliver: (one, candidate, recheck) => {
            delivered.push(one.number);
            return ports.deliveries.deliver(one, candidate, recheck);
          },
        },
      },
    );
    expect(delivered).toEqual([]);
    expect(built.report.owner.toSorted()).toEqual(['010', '020']);
  });

  test('a decision within the design is kept as a point of the leaf', async () => {
    const within = { question: 'Which name?', decision: 'a.ts', againstDesign: false, touches: [] };
    const { ports } = portsOf({
      candidates: (one) => candidateOf(one.number, { points: [within] }),
    });
    const built = await buildLeaves(planOf(leaf('010')), { atOnce: 1, login: 1 }, ports);
    expect(built.taken.get('010')?.points).toEqual(['Which name?: a.ts']);
  });

  test('a pull request a plan may not merge is left pending for the owner', async () => {
    const { ports } = portsOf();
    const pending = {
      ...ports,
      deliveries: { ...ports.deliveries, deliver: () => Promise.resolve({ pending: 'pr/7' }) },
    };
    const built = await buildLeaves(
      planOf(leaf('010'), leaf('020', { dependsOn: ['010'] })),
      { atOnce: 1, login: 1 },
      pending,
    );
    expect(built.report).toMatchObject({
      done: [],
      pending: ['010: pr/7'],
      waiting: [{ number: '020', reason: 'needs', leaves: ['010'] }],
    });
  });

  test('a merge whose record a crash lost is found again, with what was taken of it', async () => {
    const { ports } = portsOf();
    let crashes = 1;
    const crashing = {
      ...ports,
      taken: {
        ...ports.taken,
        write: (one: PuniTakenLeaf) => {
          if (one.commits?.includes('m010') === true && crashes > 0) {
            crashes -= 1;
            return Promise.reject(new Error('crashed'));
          }
          return ports.taken.write(one);
        },
      },
    };
    await rejects(buildLeaves(planOf(leaf('010')), { atOnce: 1, login: 1 }, crashing), {
      message: 'crashed',
    });
    const built = await buildLeaves(planOf(leaf('010')), { atOnce: 1, login: 1 }, crashing);
    expect(built.report.done).toEqual(['010']);
    expect(built.taken.get('010')).toMatchObject({ commits: ['m010'], scores: [90] });
  });

  test('a record whose result is still awaited is pending, and taken once it is cited', async () => {
    const awaited: { cited?: string } = {};
    const { ports } = portsOf();
    const awaiting = {
      ...ports,
      work: {
        ...ports.work,
        handOut: () =>
          Promise.resolve(
            awaited.cited === undefined
              ? { pending: 'write it in r.txt' }
              : { cited: awaited.cited },
          ),
      },
    };
    const record = leaf('010', { delivery: 'record', tests: { none: 'a record' } });
    const first = await buildLeaves(planOf(record), { atOnce: 1, login: 1 }, awaiting);
    expect(first.report.pending).toEqual(['010: write it in r.txt']);
    awaited.cited = 'the record nav/y.md';
    const second = await buildLeaves(planOf(record), { atOnce: 1, login: 1 }, awaiting);
    expect(second.report.done).toEqual(['010']);
    expect(second.taken.get('010')).toMatchObject({ cited: 'the record nav/y.md' });
  });
});
