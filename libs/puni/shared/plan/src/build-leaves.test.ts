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

test('[p20] inexpensive candidate refusals precede focused proof and the affected gate', async () => {
  const events: string[] = [];
  let baseOutcome: PuniTestRun = { kind: 'broken', why: 'wrong assertion' };
  const checks: PuniLeafChecks = {
    runTest: (_candidate, _test, side) => {
      events.push(side);
      return Promise.resolve(side === 'without' ? baseOutcome : { kind: 'passed' });
    },
    gate: () => {
      events.push('gate');
      return Promise.resolve(undefined);
    },
    score: () => {
      events.push('score');
      return Promise.resolve({ confidence: 90, reason: 'verified' });
    },
  };
  const planned = leaf('010', {
    tests: [
      { name: 'libs/010/a.test.ts > first', proves: 'first case' },
      { name: 'libs/010/a.test.ts > second', proves: 'second case' },
    ],
  });
  for (const paths of [['elsewhere'], ['libs/010/a.ts']]) {
    expect(await takeLeaf(planned, candidateOf('010', { paths }), checks)).toHaveProperty(
      'refused',
    );
    expect(events).toEqual([]);
  }
  expect(await takeLeaf(planned, candidateOf('010'), checks)).toHaveProperty('refused');
  expect(events.splice(0)).toEqual(['without']);
  baseOutcome = { kind: 'failed' };
  expect(await takeLeaf(planned, candidateOf('010'), checks)).toHaveProperty('taken');
  expect(events).toEqual(['without', 'without', 'with', 'with', 'gate', 'score']);
});

test('[p20] incomplete task evidence and unverified cache policies miss', async () => {
  const base = 'b'.repeat(40),
    head = 'c'.repeat(40);
  const candidate = candidateOf('010', { base, commit: head });
  await takeLeaf(leaf('010'), candidate, {
    ...checksOf(),
    gate: (_candidate, context) => {
      if (!context) throw new Error('missing candidate proof policy');
      const selection = 'nx affected -t lint';
      const observed = {
        kind: 'nx',
        code: 0,
        rangeMatches: true,
        selection,
        base,
        head,
        nxBase: base,
        nxHead: head,
        selectedHead: head,
        tree: 'e'.repeat(40),
        tasks: [{ task: 'lib:lint', status: 'success' }],
      };
      const task = {
        taskId: 'lib:lint',
        target: 'lint',
        projectName: 'lib',
        hash: '123',
        status: 0,
        cacheStatus: 'cache-miss',
      };
      const run = { run: { command: selection }, tasks: [task] };
      const graph = (policy: unknown) => ({
        nodes: { lib: { ['data']: { targets: { lint: policy } } } },
      });
      const policy = { cache: true, metadata: { deliveryProof: 'service-independent' } };
      const accepts = context.acceptsTaskProof;
      expect(accepts(observed, run, graph(policy))).toBe(true);
      for (const patch of [
        { tree: undefined },
        { code: 1 },
        { base: head },
        { nxHead: base },
        { rangeMatches: false },
        { tasks: [] },
      ]) {
        expect(accepts({ ...observed, ...patch }, run, graph(policy))).toBe(false);
      }
      for (const tasks of [
        [{ ...task, hash: '' }],
        [{ ...task, projectName: 'other' }],
        [{ ...task, status: 1 }],
        [task, { ...task, taskId: 'other:lint' }],
      ]) {
        expect(accepts(observed, { ...run, tasks }, graph(policy))).toBe(false);
      }
      for (const unknown of [{ cache: true }, { ...policy, cache: false }])
        expect(accepts(observed, run, graph(unknown))).toBe(false);
      return Promise.resolve(undefined);
    },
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

test.each(['accepted', 'shared stop', 'missing acceptance'])(
  '[p20] terminal recovery with %s repairs only recorded evidence',
  async (scenario) => {
    const { ports, entries } = portsOf();
    const merge = 'aa4591830ea5e0943e4aee0f8a17519f03655280';
    const accepted = {
      number: '020',
      commits: ['4f7f0175de52fa7a5b7bd3601647c51131bdd34b'],
      scores: [82],
      docs: ['guide'],
      docsNone: ['reason'],
      tests: ['case'],
      points: ['choice'],
    };
    const failed = {
      state: 'failed',
      failures: 3,
      reason: 'original failure',
      stops: ['libs/030'],
      interruptions: [
        { runId: 'run', holder: 'worker', checkpoint: 'validated', attempt: 3, reason: 'halted' },
      ],
    } as const;
    entries.set('020', failed);
    if (scenario === 'shared stop') entries.set('010', failed);
    if (scenario !== 'missing acceptance') await ports.taken.write(accepted);
    let interrupt = scenario === 'accepted';
    const lookups: string[] = [];
    const repaired: string[] = [];
    const planned = planOf(
      ...(scenario === 'shared stop' ? [leaf('010')] : []),
      leaf('020'),
      leaf('030', { dependsOn: ['020'] }),
    );
    const resume = () =>
      buildLeaves(
        planned,
        { atOnce: 1, login: 1 },
        {
          ...ports,
          work: {
            ...ports.work,
            release(one) {
              expect(one.number).toBe('030');
              return Promise.resolve();
            },
          },
          deliveries: {
            ...ports.deliveries,
            find(one, options) {
              expect(options).toEqual({ exhaustedReason: failed.reason });
              lookups.push(one.number);
              return Promise.resolve(one.number === '020' ? merge : undefined);
            },
          },
          taken: {
            ...ports.taken,
            write(one) {
              if (one.number === '020') {
                if (interrupt) {
                  interrupt = false;
                  return Promise.reject(new Error('interrupted repair'));
                }
                repaired.push(one.number);
              }
              return ports.taken.write(one);
            },
          },
        },
      );
    if (interrupt) await rejects(resume(), /interrupted repair/u);
    const built = await resume();
    expect(entries.get('020')).toEqual({
      state: 'done',
      failures: 3,
      delivery: merge,
      interruptions: failed.interruptions,
    });
    expect(built.report.done.includes('030')).toBe(scenario !== 'shared stop');
    if (scenario === 'shared stop') {
      expect(entries.get('010')).toEqual(failed);
      expect(built.report.owner).toContain('030');
    }
    expect(built.taken.get('020')).toEqual(
      scenario === 'missing acceptance'
        ? undefined
        : { ...accepted, commits: [...accepted.commits, merge] },
    );
    if (scenario !== 'shared stop') expect((await resume()).taken).toEqual(built.taken);
    expect(lookups.filter((number) => number === '020')).toEqual(['020']);
    expect(repaired).toEqual(scenario === 'missing acceptance' ? [] : ['020']);
  },
);
