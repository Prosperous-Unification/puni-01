import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import {
  type PuniLeafJournalEntry,
  type PuniLeafJournal,
  type PuniLeafOutcome,
  type PuniLeafProgress,
  PuniLeafScheduleRefused,
  type PuniPlannedLeaf,
  runLeaves,
  scheduleLeaves,
  type PuniSchedulablePlan,
} from './index';

/** The joined port, named through runLeaves so the tests import no name the base lacks. */
type JoinedLeaves = NonNullable<Parameters<typeof runLeaves>[2]['joined']>;
type JoinedWork = Awaited<ReturnType<JoinedLeaves['read']>>;

interface Shape {
  readonly dependsOn?: readonly string[];
  readonly days?: number;
  readonly confidence?: number;
  readonly touches?: readonly string[];
  readonly delivery?: PuniPlannedLeaf['delivery'];
}

/** A work item: a leaf estimated at `days`, or a parent with no `days`. */
function workItem(number: string, shape: Shape = {}): PuniPlannedLeaf {
  const { dependsOn = [], days, confidence, touches = [`src/${number}`] } = shape;
  const estimate = { step: 'build', optimistic: days ?? 0, realistic: days ?? 0 };
  return {
    number,
    name: `item ${number}`,
    type: null,
    notes: '',
    evidence: ['shown'],
    delivery: shape.delivery ?? 'pr',
    dependsOn: [...dependsOn],
    priority: null,
    traces: [],
    estimates:
      days === undefined
        ? []
        : [{ ...estimate, pessimistic: days, ...(confidence === undefined ? {} : { confidence }) }],
    touches: [...touches],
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

const nothingYet: PuniLeafProgress = {
  done: new Set(),
  running: new Set(),
  failures: new Map(),
  unknownEnds: new Set(),
  pending: new Set(),
};
const roomy = { atOnce: 4, login: 4 };

describe('[p20] scheduleLeaves', () => {
  test('a leaf waits for what its parent depends on', () => {
    const plan = planOf(
      workItem('010', { days: 1 }),
      workItem('020', { dependsOn: ['010'] }),
      workItem('020.1', { days: 1 }),
    );
    expect(scheduleLeaves(plan, nothingYet, roomy).start).toEqual(['010']);
    const done = { ...nothingYet, done: new Set(['010']) };
    expect(scheduleLeaves(plan, done, roomy).start).toEqual(['020.1']);
  });

  test('a dependency on a parent waits for all its leaves', () => {
    const plan = planOf(
      workItem('010'),
      workItem('010.1', { days: 1 }),
      workItem('010.2', { days: 1 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
    );
    const one = { ...nothingYet, done: new Set(['010.1']) };
    expect(scheduleLeaves(plan, one, roomy).start).toEqual(['010.2']);
  });

  test('it starts first the leaf with the longest chain waiting for it', () => {
    const plan = planOf(
      workItem('010', { days: 3 }),
      workItem('020', { days: 1 }),
      workItem('030', { days: 5, dependsOn: ['020'] }),
    );
    expect(scheduleLeaves(plan, nothingYet, roomy).start).toEqual(['020', '010']);
    expect(scheduleLeaves(plan, nothingYet, { atOnce: 1, login: 4 }).start).toEqual(['020']);
  });

  test('of equal chains, the least sure first, then the lowest number', () => {
    const plan = planOf(
      workItem('010', { days: 2, confidence: 0.9 }),
      workItem('020', { days: 2, confidence: 0.5 }),
      workItem('030', { days: 2, confidence: 0.9 }),
    );
    expect(scheduleLeaves(plan, nothingYet, roomy).start).toEqual(['020', '010', '030']);
  });

  test('a leaf that fits starts past one whose touches overlap a running leaf', () => {
    const plan = planOf(
      workItem('010', { days: 1, touches: ['libs/a'] }),
      workItem('020', { days: 9, touches: ['libs/a/b.ts'] }),
      workItem('030', { days: 1, touches: ['libs/c.ts'] }),
    );
    const running = { ...nothingYet, running: new Set(['010']) };
    expect(scheduleLeaves(plan, running, roomy).start).toEqual(['030']);
  });

  test('two leaves whose touches overlap do not start together', () => {
    const plan = planOf(
      workItem('010', { days: 2, touches: ['libs/a/'] }),
      workItem('020', { days: 1, touches: ['./libs/a/b.ts'] }),
      workItem('030', { days: 1, touches: ['libs/ab.ts'] }),
    );
    expect(scheduleLeaves(plan, nothingYet, roomy).start).toEqual(['010', '030']);
  });

  test('no more run than the build or the login allows', () => {
    const plan = planOf(
      ...['010', '020', '030', '040', '050'].map((n) => workItem(n, { days: 1 })),
    );
    expect(scheduleLeaves(plan, nothingYet, { atOnce: 4, login: 9 }).start).toHaveLength(4);
    expect(scheduleLeaves(plan, nothingYet, { atOnce: 4, login: 2 }).start).toHaveLength(2);
    const running = { ...nothingYet, running: new Set(['010']) };
    expect(scheduleLeaves(plan, running, { atOnce: 2, login: 9 }).start).toEqual(['020']);
  });

  test('a leaf that failed every try waits for the owner; one with tries left starts', () => {
    const plan = planOf(workItem('010', { days: 1 }), workItem('020', { days: 1 }));
    const failed = {
      ...nothingYet,
      failures: new Map([
        ['010', 3],
        ['020', 2],
      ]),
    };
    const schedule = scheduleLeaves(plan, failed, roomy);
    expect(schedule.owner).toEqual(['010']);
    expect(schedule.start).toEqual(['020']);
  });

  test('an operation whose end is unknown is blocked', () => {
    const plan = planOf(workItem('010', { days: 1, delivery: 'operation' }));
    const unknown = { ...nothingYet, unknownEnds: new Set(['010']) };
    const schedule = scheduleLeaves(plan, unknown, roomy);
    expect(schedule.blocked).toEqual([{ number: '010', reason: 'operation-end-unknown' }]);
    expect(schedule.start).toEqual([]);
  });

  test('a leaf with no estimate counts as the least sure', () => {
    const plan = planOf(workItem('010', { days: 0, confidence: 0.5 }), workItem('020'));
    expect(scheduleLeaves(plan, nothingYet, roomy).start).toEqual(['020', '010']);
  });

  test('it refuses a glob as a path, and a documentation home the leaf does not touch', () => {
    throws(
      () =>
        scheduleLeaves(planOf(workItem('010', { days: 1, touches: ['src/*'] })), nothingYet, roomy),
      { message: /the path src\/\* is a glob, not a path/u },
    );
    const prose = { ...workItem('010', { days: 1 }), docs: ['the wiki page on leaves'] };
    throws(() => scheduleLeaves(planOf(prose), nothingYet, roomy), {
      message:
        /010 names the documentation home the wiki page on leaves, which is no path it touches/u,
    });
  });

  test('it refuses a dependency on no item, a cycle and a limit below one, naming them', () => {
    const refused = (plan: PuniSchedulablePlan, reason: RegExp, limits = roomy) => {
      throws(
        () => scheduleLeaves(plan, nothingYet, limits),
        (thrown: unknown) =>
          thrown instanceof PuniLeafScheduleRefused && reason.test(thrown.details.reason),
      );
    };
    refused(planOf(workItem('010', { days: 1, dependsOn: ['099'] })), /names 099, which no item/u);
    refused(
      planOf(
        workItem('010', { days: 1, dependsOn: ['020'] }),
        workItem('020', { days: 1, dependsOn: ['010'] }),
      ),
      /010, 020 wait for each other/u,
    );
    refused(
      planOf(workItem('010'), workItem('010.1', { days: 1, dependsOn: ['010'] })),
      /wait for each other/u,
    );
    refused(planOf(workItem('010.1', { days: 1 })), /010.1 is under 010, which no item has/u);
    refused(planOf(workItem('010', { days: 1 })), /not a whole number/u, { atOnce: 4, login: 0 });
  });

  test('each leaf it does not start says why: what it needs, whose paths, or no room', () => {
    const plan = planOf(
      workItem('010'),
      workItem('010.1', { days: 1, touches: ['libs/a'] }),
      workItem('010.2', { days: 1, touches: ['libs/a/b.ts'] }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
      workItem('030', { days: 1, dependsOn: ['020'] }),
      workItem('040', { days: 1 }),
      workItem('050', { days: 1 }),
    );
    const running = { ...nothingYet, running: new Set(['010.1']) };
    expect(scheduleLeaves(plan, running, { atOnce: 2, login: 2 })).toEqual({
      start: ['040'],
      owner: [],
      blocked: [],
      waiting: [
        { number: '010.2', reason: 'paths', leaves: ['010.1'] },
        { number: '020', reason: 'needs', leaves: ['010.1', '010.2'] },
        { number: '030', reason: 'needs', leaves: ['010.1', '010.2'] },
        { number: '050', reason: 'room' },
      ],
    });
  });

  test('a done leaf the plan no longer has is ignored', () => {
    const plan = planOf(workItem('010', { days: 1 }));
    const stale = { ...nothingYet, done: new Set(['099']) };
    expect(scheduleLeaves(plan, stale, roomy).start).toEqual(['010']);
  });
});

/** A journal in memory. */
function memoryJournal(entries = new Map<string, PuniLeafJournalEntry>()): PuniLeafJournal & {
  readonly entries: Map<string, PuniLeafJournalEntry>;
} {
  return {
    entries,
    read: () => Promise.resolve(new Map(entries)),
    write: (number, entry) => {
      entries.set(number, entry);
      return Promise.resolve();
    },
  };
}

const pause = (ms = 1) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A joined port: each `join` makes a new version, and `heard` settles once one is newer than it was given. */
function joinedLeaves(): {
  readonly port: JoinedLeaves;
  readonly join: (more: Partial<Omit<JoinedWork, 'version'>>) => void;
} {
  let work: JoinedWork = { items: [], alsoWaitsFor: new Map(), held: new Set(), version: 0 };
  let hear = () => {};
  let next = new Promise<void>((resolve) => {
    hear = resolve;
  });
  return {
    port: {
      read: () => Promise.resolve(work),
      heard: (version) => (work.version > version ? Promise.resolve() : next),
    },
    join: (more) => {
      work = { ...work, ...more, version: work.version + 1 };
      hear();
      next = new Promise<void>((resolve) => {
        hear = resolve;
      });
    },
  };
}

describe('[p10] [smoke] runLeaves', () => {
  test('fake agents deliver every leaf, in order, never two that overlap at once', async () => {
    const plan = planOf(
      workItem('010', { days: 1, touches: ['libs/a'] }),
      workItem('020', { days: 4, touches: ['libs/a/x.ts'] }),
      workItem('030', { days: 1, touches: ['libs/b'] }),
      workItem('040', { days: 1, dependsOn: ['030'], touches: ['libs/c'] }),
      workItem('050', { days: 1, touches: ['libs/d'] }),
    );
    const active = new Set<string>();
    const together: string[][] = [];
    const journal = memoryJournal();
    const start = async ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      active.add(number);
      together.push([...active]);
      await pause();
      active.delete(number);
      return { delivered: `pr of ${number}` };
    };
    const report = await runLeaves(
      plan,
      { atOnce: 2, login: 4 },
      { start, findDelivery: () => Promise.resolve(undefined), journal },
    );
    expect([...report.done].sort()).toEqual(['010', '020', '030', '040', '050']);
    expect(Math.max(...together.map((one) => one.length))).toBe(2);
    expect(together.some((one) => one.includes('010') && one.includes('020'))).toBe(false);
    expect(together.flat().indexOf('040')).toBeGreaterThan(together.flat().indexOf('030'));
    expect(journal.entries.get('040')).toEqual({
      state: 'done',
      failures: 0,
      delivery: 'pr of 040',
    });
  });

  /** A crash on the first run of 010, before or after its pull request exists, then a run again. */
  async function crashThenRun(deliverFirst: boolean) {
    const plan = planOf(workItem('010', { days: 1 }));
    const journal = memoryJournal();
    const pullRequests = new Map<string, string>();
    const starts: string[] = [];
    const findDelivery = ({ number }: PuniPlannedLeaf) => Promise.resolve(pullRequests.get(number));
    const crashing = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      starts.push(number);
      if (deliverFirst) pullRequests.set(number, `pr of ${number}`);
      return Promise.reject(new Error('the host went down'));
    };
    const limits = { atOnce: 4, login: 4 };
    const crash = await runLeaves(plan, limits, { start: crashing, findDelivery, journal }).catch(
      (cause: unknown) => cause,
    );
    expect(crash instanceof Error && crash.message).toBe('the host went down');
    expect(journal.entries.get('010')).toEqual({ state: 'started', failures: 0 });
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      starts.push(number);
      return Promise.resolve({ delivered: `pr again of ${number}` });
    };
    const report = await runLeaves(plan, limits, { start, findDelivery, journal });
    return { report, starts, entry: journal.entries.get('010') };
  }

  test('a leaf whose delivery was not made before a crash starts again', async () => {
    const { report, starts, entry } = await crashThenRun(false);
    expect(report.done).toEqual(['010']);
    expect(starts).toEqual(['010', '010']);
    expect(entry).toEqual({ state: 'done', failures: 0, delivery: 'pr again of 010' });
  });

  test('a delivery made before a crash is found again and not done again', async () => {
    const { report, starts, entry } = await crashThenRun(true);
    expect(report.done).toEqual(['010']);
    expect(starts).toEqual(['010']);
    expect(entry).toEqual({ state: 'done', failures: 0, delivery: 'pr of 010' });
  });

  test('a pending leaf whose pull request was closed unmerged waits for the owner, with why, and is not started again', async () => {
    const plan = planOf(
      workItem('010', { days: 1 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
    );
    const journal = memoryJournal(
      new Map([['010', { state: 'pending', failures: 0, delivery: 'pr of 010' } as const]]),
    );
    const starts: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      starts.push(number);
      return Promise.resolve({ delivered: number });
    };
    const findDelivery = () =>
      Promise.resolve({ owner: 'pr of 010 was closed without being merged' });
    const report = await runLeaves(plan, roomy, { start, findDelivery, journal });
    expect(report.owner).toEqual(['010']);
    expect(report.pending).toEqual([]);
    expect(starts).toEqual([]);
    expect(journal.entries.get('010')).toMatchObject({
      state: 'failed',
      reason: 'pr of 010 was closed without being merged',
    });
  });

  test('an operation started before a crash, with nothing to show it ended, blocks', async () => {
    const plan = planOf(
      workItem('010', { days: 1, delivery: 'operation' }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
      workItem('030', { days: 1 }),
    );
    const journal = memoryJournal(new Map([['010', { state: 'started', failures: 0 } as const]]));
    const starts: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      starts.push(number);
      return Promise.resolve({ delivered: number });
    };
    const findDelivery = () => Promise.resolve(undefined);
    const report = await runLeaves(plan, roomy, { start, findDelivery, journal });
    expect(report.blocked).toEqual([{ number: '010', reason: 'operation-end-unknown' }]);
    expect(report.waiting).toEqual([{ number: '020', reason: 'needs', leaves: ['010'] }]);
    expect(starts).toEqual(['030']);
  });

  test('a failing leaf is tried twice more by a fresh agent, then waits; others go on', async () => {
    const plan = planOf(
      workItem('010', { days: 5 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
      workItem('030', { days: 1 }),
    );
    const journal = memoryJournal();
    const attempts: string[] = [];
    const start = ({ number }: PuniPlannedLeaf, attempt: number): Promise<PuniLeafOutcome> => {
      attempts.push(`${number}#${String(attempt)}`);
      return Promise.resolve(number === '010' ? { failure: 'tests fail' } : { delivered: number });
    };
    const findDelivery = () => Promise.resolve(undefined);
    const report = await runLeaves(plan, roomy, { start, findDelivery, journal });
    expect(attempts.filter((one) => one.startsWith('010'))).toEqual(['010#1', '010#2', '010#3']);
    expect(report).toEqual({
      done: ['030'],
      owner: ['010'],
      pending: [],
      blocked: [],
      waiting: [{ number: '020', reason: 'needs', leaves: ['010'] }],
    });
    expect(journal.entries.get('010')).toEqual({
      state: 'failed',
      failures: 3,
      reason: 'tests fail',
    });
  });

  test('a leaf tried again is told why the attempt before it failed; a first attempt is told nothing', async () => {
    const plan = planOf(workItem('010', { days: 1 }));
    const journal = memoryJournal();
    const told: (string | undefined)[] = [];
    const start = (
      _: PuniPlannedLeaf,
      attempt: number,
      earlier?: string,
    ): Promise<PuniLeafOutcome> => {
      told.push(earlier);
      return Promise.resolve(
        attempt < 3 ? { failure: `scored low on try ${String(attempt)}` } : { delivered: '010' },
      );
    };
    const findDelivery = () => Promise.resolve(undefined);
    await runLeaves(plan, roomy, { start, findDelivery, journal });
    expect(told).toEqual([undefined, 'scored low on try 1', 'scored low on try 2']);
  });

  test('a pull request left pending holds what waits for it, until the owner merges it', async () => {
    const plan = planOf(
      workItem('010', { days: 1 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
    );
    const journal = memoryJournal();
    const started: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      return Promise.resolve(number === '010' ? { pending: 'pr/1' } : { delivered: number });
    };
    const first = await runLeaves(plan, roomy, {
      start,
      findDelivery: () => Promise.resolve(undefined),
      journal,
    });
    expect(first).toMatchObject({
      done: [],
      pending: ['010: pr/1'],
      waiting: [{ number: '020', reason: 'needs', leaves: ['010'] }],
    });
    const merged = await runLeaves(plan, roomy, {
      start,
      findDelivery: ({ number }) => Promise.resolve(number === '010' ? 'merge-1' : undefined),
      journal,
    });
    expect(started).toEqual(['010', '020']);
    expect(merged).toMatchObject({ done: ['010', '020'], pending: [] });
  });

  test('a journal write that fails starts nothing new, keeps what the leaves beside it did, and is thrown', async () => {
    const plan = planOf(
      workItem('010', { days: 2 }),
      workItem('020', { days: 1 }),
      workItem('030', { days: 1, dependsOn: ['010'] }),
    );
    const journal = memoryJournal();
    const failing: PuniLeafJournal = {
      read: journal.read,
      write: (number, entry) =>
        number === '010' && entry.state === 'done'
          ? Promise.reject(new Error('the disk is full'))
          : journal.write(number, entry),
    };
    const started: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      return new Promise((done) =>
        setTimeout(
          () => {
            done({ delivered: number });
          },
          number === '010' ? 1 : 30,
        ),
      );
    };
    await rejects(
      runLeaves(plan, roomy, {
        start,
        findDelivery: () => Promise.resolve(undefined),
        journal: failing,
      }),
      { message: 'the disk is full' },
    );
    expect(started).toEqual(['010', '020']);
    expect(journal.entries.get('020')).toEqual({ state: 'done', failures: 0, delivery: '020' });
  });

  test('a leaf the journal has done is not started again, and what waits for it starts', async () => {
    const plan = planOf(
      workItem('010', { days: 1 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
    );
    const journal = memoryJournal(
      new Map([['010', { state: 'done', failures: 0, delivery: 'merge-1' } as const]]),
    );
    const started: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      return Promise.resolve({ delivered: number });
    };
    const report = await runLeaves(plan, roomy, {
      start,
      findDelivery: () => Promise.reject(new Error('a done leaf is not looked for')),
      journal,
    });
    expect(started).toEqual(['020']);
    expect(report.done).toEqual(['010', '020']);
  });

  test('a piece that joins while others run is built before the pieces told to wait for it', async () => {
    const plan = planOf(
      workItem('010', { days: 1 }),
      workItem('020', { days: 1 }),
      workItem('030', { days: 1, dependsOn: ['020'] }),
    );
    const { port, join } = joinedLeaves();
    const fix = workItem('040', { days: 1, dependsOn: ['010'] });
    const log: string[] = [];
    let fixStarted = () => {};
    const fixStarts = new Promise<void>((resolve) => {
      fixStarted = resolve;
    });
    const start = async ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      log.push(`start ${number}`);
      if (number === '040') fixStarted();
      if (number === '020') await Promise.race([fixStarts, pause(300)]);
      else await pause(number === '040' ? 10 : 1);
      if (number === '010') {
        setTimeout(() => {
          join({ items: [fix], alsoWaitsFor: new Map([['030', ['040']]]) });
        }, 5);
      }
      log.push(`end ${number}`);
      return { delivered: number };
    };
    const report = await runLeaves(plan, roomy, {
      start,
      findDelivery: () => Promise.resolve(undefined),
      journal: memoryJournal(),
      joined: port,
    });
    expect(log).toEqual([
      'start 020',
      'start 010',
      'end 010',
      'start 040',
      'end 020',
      'end 040',
      'start 030',
      'end 030',
    ]);
    expect(report.done.toSorted()).toEqual(['010', '020', '030', '040']);
  });

  test('a piece held is not started, nor what rests on it, and the rest is built with one at a time', async () => {
    const plan = planOf(
      workItem('010', { days: 3 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
      workItem('030', { days: 1 }),
      workItem('040', { days: 1 }),
    );
    const restarted = memoryJournal(new Map([['010', { state: 'started', failures: 1 } as const]]));
    const { port, join } = joinedLeaves();
    join({ held: new Set(['010']) });
    const active = new Set<string>();
    let most = 0;
    const started: string[] = [];
    const start = async ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      active.add(number);
      most = Math.max(most, active.size);
      await pause();
      active.delete(number);
      return { delivered: number };
    };
    const report = await runLeaves(
      plan,
      { atOnce: 1, login: 4 },
      { start, findDelivery: () => Promise.resolve(undefined), journal: restarted, joined: port },
    );
    expect(started).toEqual(['030', '040']);
    expect(most).toBe(1);
    expect(report.done).toEqual(['030', '040']);
    expect(report.waiting).toEqual([
      { number: '010', reason: 'held' },
      { number: '020', reason: 'needs', leaves: ['010'] },
    ]);
    expect(restarted.entries.get('010')).toEqual({ state: 'started', failures: 1 });
  });

  test('a leaf held by the first worker as it starts is not started from the schedule of that turn', async () => {
    const plan = planOf(workItem('010', { days: 1 }), workItem('020', { days: 1 }));
    const { port, join } = joinedLeaves();
    const started: string[] = [];
    const start = async ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      if (number === '010') join({ held: new Set(['020']) });
      await pause();
      return { delivered: number };
    };
    const journal = memoryJournal();
    const report = await runLeaves(plan, roomy, {
      start,
      findDelivery: () => Promise.resolve(undefined),
      journal,
      joined: port,
    });
    expect(started).toEqual(['010']);
    expect(report.done).toEqual(['010']);
    expect(report.waiting).toEqual([{ number: '020', reason: 'held' }]);
    expect(journal.entries.has('020')).toBe(false);
  });

  test('a piece joined before heard is asked is started while its announcer waits for it', async () => {
    const { port, join } = joinedLeaves();
    const fix = workItem('020', { days: 1 });
    let fixStarted = () => {};
    const fixStarts = new Promise<'started'>((resolve) => {
      fixStarted = () => {
        resolve('started');
      };
    });
    const log: string[] = [];
    const start = async (
      { number }: PuniPlannedLeaf,
      attempt: number,
    ): Promise<PuniLeafOutcome> => {
      log.push(`start ${number} try ${String(attempt)}`);
      if (number === '020') {
        fixStarted();
        await pause();
        return { delivered: number };
      }
      join({ items: [fix] });
      const heard = await Promise.race([fixStarts, pause(200).then(() => 'stalled' as const)]);
      log.push(`${number} ${heard}`);
      return heard === 'started' ? { delivered: number } : { failure: 'the fix never started' };
    };
    const report = await runLeaves(planOf(workItem('010', { days: 1 })), roomy, {
      start,
      findDelivery: () => Promise.resolve(undefined),
      journal: memoryJournal(),
      joined: port,
    });
    expect(log).toEqual(['start 010 try 1', 'start 020 try 1', '010 started']);
    expect(report.done.toSorted()).toEqual(['010', '020']);
  });

  test('a joined port that cannot be read starts nothing new, lets what runs end, and is thrown', async () => {
    const plan = planOf(
      workItem('010', { days: 2 }),
      workItem('020', { days: 1, dependsOn: ['010'] }),
    );
    const journal = memoryJournal();
    let reads = 0;
    const joined: JoinedLeaves = {
      read: () =>
        (reads += 1) > 3
          ? Promise.reject(new Error('the words cannot be read'))
          : Promise.resolve({ items: [], alsoWaitsFor: new Map(), held: new Set(), version: 0 }),
      heard: () => new Promise(() => {}),
    };
    const started: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      return Promise.resolve({ delivered: number });
    };
    await rejects(
      runLeaves(plan, roomy, {
        start,
        findDelivery: () => Promise.resolve(undefined),
        journal,
        joined,
      }),
      { message: 'the words cannot be read' },
    );
    expect(started).toEqual(['010']);
    expect(journal.entries.get('010')).toEqual({ state: 'done', failures: 0, delivery: '010' });
  });

  test('a piece that joins under a number an item has is refused before anything starts', async () => {
    const { port, join } = joinedLeaves();
    join({ items: [workItem('010', { days: 1 })] });
    await rejects(
      runLeaves(planOf(workItem('010', { days: 1 })), roomy, {
        start: () => Promise.reject(new Error('nothing starts')),
        findDelivery: () => Promise.resolve(undefined),
        journal: memoryJournal(),
        joined: port,
      }),
      (thrown: unknown) =>
        thrown instanceof PuniLeafScheduleRefused &&
        /010 joins the build, and an item already has that number/u.test(thrown.details.reason),
    );
  });

  test('a crash starts nothing new, keeps what the leaves beside it did, and is thrown', async () => {
    const plan = planOf(
      workItem('010', { days: 2 }),
      workItem('020', { days: 1 }),
      workItem('030', { days: 1, dependsOn: ['010'] }),
    );
    const journal = memoryJournal();
    const started: string[] = [];
    const start = ({ number }: PuniPlannedLeaf): Promise<PuniLeafOutcome> => {
      started.push(number);
      if (number === '020') return Promise.reject(new Error('the host died'));
      return new Promise((done) =>
        setTimeout(() => {
          done({ delivered: number });
        }, 20),
      );
    };
    await rejects(
      runLeaves(plan, roomy, { start, findDelivery: () => Promise.resolve(undefined), journal }),
      {
        message: 'the host died',
      },
    );
    expect(started).toEqual(['010', '020']);
    expect(journal.entries.get('010')).toEqual({ state: 'done', failures: 0, delivery: '010' });
  });
});

describe('[p20] scheduleLeaves holds the paths of', () => {
  test('a leaf whose pull request is pending, and its dependents wait for the merge', () => {
    const plan = planOf(
      workItem('010', { days: 1, touches: ['libs/a'] }),
      workItem('020', { days: 1, touches: ['libs/a/b.ts'] }),
      workItem('030', { days: 1, touches: ['libs/c'], dependsOn: ['010'] }),
    );
    const pending = { ...nothingYet, pending: new Set(['010']) };
    expect(scheduleLeaves(plan, pending, roomy).start).toEqual([]);
  });

  test('an operation whose end is unknown', () => {
    const plan = planOf(
      workItem('010', { days: 1, touches: ['libs/a'], delivery: 'operation' }),
      workItem('020', { days: 1, touches: ['libs/a/b.ts'] }),
    );
    const unknown = { ...nothingYet, unknownEnds: new Set(['010']) };
    expect(scheduleLeaves(plan, unknown, roomy).start).toEqual([]);
  });

  test.each([
    ['./libs/a.ts', 'libs/a.ts'],
    ['libs//a.ts', 'libs/a.ts'],
    ['libs/x/../a.ts', 'libs/a.ts'],
    ['libs/', 'libs/a.ts'],
    ['.', 'libs/a.ts'],
  ])('%s as the same path as %s once normal', (one, other) => {
    const plan = planOf(
      workItem('010', { days: 2, touches: [one] }),
      workItem('020', { days: 1, touches: [other] }),
    );
    expect(scheduleLeaves(plan, nothingYet, roomy).start).toEqual(['010']);
  });

  test.each(['/etc/passwd', '../elsewhere', 'libs/../../x'])('and refuses %s', (path) => {
    const plan = planOf(workItem('010', { days: 1, touches: [path] }));
    throws(
      () => scheduleLeaves(plan, nothingYet, roomy),
      (caught) => caught instanceof PuniLeafScheduleRefused,
    );
  });
});
