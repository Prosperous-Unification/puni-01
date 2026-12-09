import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { recordNameOf, statusDirectory } from '@puni-monorepo/shared-checkout';
import { judgeForm2, judgeForm2Acceptance } from '@puni-monorepo/shared-plan';
import {
  calibratePoints,
  planConfidence,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import type { PuniPlanForm2 } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach, runGit } from '@puni-monorepo/shared-testing';
import { acceptedPlan, completedPlanBody } from './build-reports.test-host';
import { type PuniTestCheckHost, openCheckHost } from './check.test-host';
import {
  describeRecord,
  makeRepositoryPair,
  writeRulesVersionFiles,
  writeRecord,
} from './repository-pair.test-host';
import {
  judgeFiledPlans,
  planChecksRulesVersion,
  scoredRecordPointsRulesVersion,
} from './rules/plans.rule';

const scratchDirectories = removeScratchDirectoriesAfterEach();
const draft = statusDirectory('plan', '010-draft');
const confirmed = statusDirectory('plan', '020-confirmed');
const inProgress = statusDirectory('plan', '030-in-progress');
let state = '';
let records = '';
let host: PuniTestCheckHost;
/** The plan records a case wrote, whose findings it judges; the fixture's older records are left out. */
let written: string[] = [];

beforeAll(() => {
  host = openCheckHost();
});
afterAll(async () => {
  await host.close();
});
beforeEach(() => {
  const pair = makeRepositoryPair(scratchDirectories, 5);
  state = pair.state;
  records = pair.records;
  writeRulesVersionFiles(state, planChecksRulesVersion);
  runGit(records, ['add', '-A']);
  runGit(records, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'records']);
  written = [];
});

function writeBody(path: string, body: string, extra: Readonly<Record<string, string>> = {}): void {
  const fields = { 'puni-doc-type': 'record', ...describeRecord(path, extra) };
  writeRecord(records, path, fields, body);
  if (!written.includes(path)) written.push(path);
}

function write(path: string, held: object, extra: Readonly<Record<string, string>> = {}): void {
  writeBody(path, completedPlanBody(held), extra);
}

/** Moves the plan record at `from` to `to`, as a status move does: its data unchanged. */
function move(from: string, to: string, held: object): void {
  rmSync(join(records, from));
  written = written.filter((path) => path !== from);
  write(to, held);
}

/** The findings of the records check about the plan records written, as rule, path and message. */
function judge() {
  return host.container
    .resolve('recordsCheck')
    .judge(state, records)
    .filter(({ path }) => written.includes(path))
    .map(({ rule, path, message }) => ({ rule, path, message }));
}

/** `value` without its field `key`. */
function without(value: object, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...value };
  Reflect.deleteProperty(copy, key);
  return copy;
}

const unaccepted = without(acceptedPlan, 'acceptance');
const [onlyLeaf] = acceptedPlan.plan.workItems;
if (onlyLeaf === undefined) throw new Error('the accepted plan fixture has no leaf');

/** {@link acceptedPlan} with its one leaf changed by `over`. */
const withLeaf = (over: object) => ({
  ...acceptedPlan,
  plan: { ...acceptedPlan.plan, workItems: [{ ...onlyLeaf, ...over }] },
});

/** A scored point its owner has not resolved. */
const open = {
  ...{ id: 'f-1', kind: 'decision', title: 'Tea?', criteria: [], evidence: [] },
  options: [
    { id: 'a', text: 'Yes', consequences: 'So.', effect: 'none', reversible: true },
    { id: 'b', text: 'No', consequences: 'So.', effect: 'none', reversible: true },
  ],
  impact: 50,
  forecast: [
    { option: 'a', chance: 70 },
    { option: 'b', chance: 20 },
  ],
  recommended: 'a',
  confidence: 70,
  status: 'open',
};
const points = [open as unknown as PuniWorkflowPoint];

/** A rejected plan whose one point is unresolved; its confidence and calibration are what its points make. */
const rejected = {
  ...unaccepted,
  outcome: 'rejected',
  points: [open],
  confidence: planConfidence(points),
  calibration: calibratePoints(points),
};

/** An abandoned plan whose leaf names no documentation. */
const gapped = {
  ...unaccepted,
  outcome: 'abandoned',
  reason: 'So.',
  plan: { ...acceptedPlan.plan, workItems: [without(onlyLeaf, 'docs')] },
};

describe('[p20] records.plan', () => {
  test('its fixtures are what each case says of them', () => {
    const judged = (held: object) =>
      judgeForm2(held as unknown as Parameters<typeof judgeForm2>[0], Infinity).map(
        ({ reason }) => reason,
      );
    expect(judged(acceptedPlan)).toEqual([]);
    expect(judged(rejected)).toEqual(['the point f-1 has no resolution']);
    expect(judged(gapped)).toEqual(['010 names no documentation, and does not say why none']);
  });

  test('a rejected plan with an unresolved point is found, also after a move to another status', () => {
    const path = `${draft}/2031-04-07-rejected.md`;
    write(path, rejected);
    const finding = { rule: 'records.plan', message: 'the point f-1 has no resolution' };
    expect(judge()).toEqual([{ ...finding, path }]);
    const moved = `${inProgress}/2031-04-07-rejected.md`;
    move(path, moved, rejected);
    expect(judge()).toEqual([{ ...finding, path: moved }]);
  });

  test('an abandoned record holding a draft with a gap is found, also after a move to another status', () => {
    const path = `${draft}/2031-04-07-gapped.md`;
    write(path, gapped);
    const message = '010 names no documentation, and does not say why none';
    expect(judge()).toEqual([{ rule: 'records.plan', path, message }]);
    const moved = `${confirmed}/2031-04-07-gapped.md`;
    move(path, moved, gapped);
    expect(judge()).toEqual([{ rule: 'records.plan', path: moved, message }]);
  });

  test('a superseded plan is not judged, and its successor is', () => {
    const older = `${confirmed}/2031-04-06-older.md`;
    const newer = `${confirmed}/2031-04-07-newer.md`;
    write(older, withLeaf({ estimates: [] }), { 'superseded-by': recordNameOf(newer) });
    write(newer, acceptedPlan, { supersedes: recordNameOf(older) });
    expect(judge()).toEqual([]);
    write(newer, withLeaf({ estimates: [] }), { supersedes: recordNameOf(older) });
    expect(judge()).toEqual([
      { rule: 'records.plan', path: newer, message: '010 has no estimate of build' },
    ]);
  });

  test('an abandoned record holding only its reason is not found', () => {
    write(`${draft}/2031-04-07-bare.md`, without(gapped, 'plan'));
    expect(judge()).toEqual([]);
  });

  test('a valid plan is not found', () => {
    write(`${confirmed}/2031-04-07-valid.md`, acceptedPlan);
    expect(judge()).toEqual([]);
  });

  test("a plan with a leaf over any run's size is not found, for the size is the run's", () => {
    const estimates = [{ step: 'build', optimistic: 300, realistic: 400, pessimistic: 500 }];
    write(`${confirmed}/2031-04-07-large.md`, withLeaf({ estimates }));
    expect(judge()).toEqual([]);
  });

  test('a plan whose acceptance names another digest is not found, for acceptance is not judged', () => {
    const document = acceptedPlan as unknown as Extract<PuniPlanForm2, { outcome: 'accepted' }>;
    expect(judgeForm2Acceptance(document)).toStartWith(
      `its owner accepted ${'a'.repeat(64)}, and it holds `,
    );
    write(`${confirmed}/2031-04-07-mismatched.md`, acceptedPlan);
    expect(judge()).toEqual([]);
  });

  test('a block failing its schema is found by records.data alone', () => {
    write(`${confirmed}/2031-04-07-shapeless.md`, { ...unaccepted, outcome: 'accepted' });
    const rules = judge().map(({ rule }) => rule);
    expect(rules.length).toBeGreaterThan(0);
    expect(new Set(rules)).toEqual(new Set(['records.data']));
  });

  test('the remedy names supersession, and no status move', () => {
    expect(judgeFiledPlans.remedy).toContain('supersede it with a plan that passes, or remove it');
    expect(judgeFiledPlans.remedy).not.toMatch(/\bmove|status|\d{3}-/u);
  });
});

const researchDraft = statusDirectory('research', '010-draft');
const researchConfirmed = statusDirectory('research', '020-confirmed');
const plainPlan = draft + '/2031-04-07-plain.md';
const plainResearch = researchDraft + '/2031-04-07-research.md';

function pointsBody(points: readonly object[]): string {
  return [
    '# A',
    '',
    '```json puni-points',
    JSON.stringify({ schema: 'puni.points/1', points }),
    '```',
  ].join('\n');
}

const question = {
  id: 'f-1',
  kind: 'question' as const,
  title: 'What should this do?',
  criteria: [],
  evidence: [],
  options: [],
  impact: 50,
  rationale: 'The choice changes the outcome.',
  forecast: [],
  other: 100,
  status: 'open',
};

describe('[p20] scored points in records', () => {
  test('a plain active plan and an undeclared research draft pass before the pin rises', () => {
    writeBody(plainPlan, '# A');
    writeBody(plainResearch, '# B');
    writeRulesVersionFiles(state, 14);
    expect(judge()).toEqual([]);
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    expect(judge()).toEqual([
      {
        rule: 'records.plan',
        path: plainPlan,
        message: 'has no form-2 plan data',
      },
      {
        rule: 'records.points',
        path: plainResearch,
        message: 'has no scored points block (json puni-points)',
      },
    ]);
  });

  test('completed plain plans and superseded plain plans or research drafts may lack their blocks', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    const completed = statusDirectory('plan', '040-completed') + '/2031-04-07-completed.md';
    const planSuccessor = confirmed + '/2031-04-08-replacement.md';
    const researchSuccessor = researchConfirmed + '/2031-04-08-successor.md';
    writeBody(completed, '# A');
    writeBody(plainPlan, '# B', { 'superseded-by': recordNameOf(planSuccessor) });
    write(planSuccessor, acceptedPlan, { supersedes: recordNameOf(plainPlan) });
    writeBody(plainResearch, '# C', { 'superseded-by': recordNameOf(researchSuccessor) });
    writeBody(researchSuccessor, '# D', { supersedes: recordNameOf(plainResearch) });
    expect(judge()).toEqual([]);
  });

  test('a plan run that was abandoned before drafting still has valid form-2 data', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    write(plainPlan, { ...without(gapped, 'plan'), points: [] });
    expect(judge()).toEqual([]);
  });

  test('a form-2 record with a point needs its rationale even without a draft', () => {
    const bare = without(gapped, 'plan');
    write(plainPlan, { ...bare, points: [without(question, 'rationale')] });
    expect(judge()).toEqual([]);
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    expect(judge()).toEqual([
      { rule: 'records.plan', path: plainPlan, message: 'the rationale of f-1 is missing' },
    ]);
    write(plainPlan, { ...bare, points: [without(question, 'other')] });
    expect(judge()).toEqual([]);
  });

  test('marking a new plan reshaped does not excuse an unscored point', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    const resolved = {
      ...without(question, 'rationale'),
      status: 'decided',
      resolution: { outcome: 'deferred', effect: 'none', reason: 'Later.', by: 'owner' },
    };
    write(plainPlan, { ...without(gapped, 'plan'), reshaped: true, points: [resolved] });
    expect(judge()).toEqual([
      { rule: 'records.plan', path: plainPlan, message: 'the rationale of f-1 is missing' },
    ]);
  });

  test('an open point in an older plan needs a score, with the precision of its original shares', () => {
    const older = { ...without(gapped, 'plan'), schema: 'puni.plan/6', confidence: 1 };
    const fractional = {
      ...without(question, 'other'),
      impact: 5,
      options: open.options,
      forecast: [
        { option: 'a', chance: 0.617 },
        { option: 'b', chance: 0.212 },
      ],
      recommended: 'a',
      confidence: 0.617,
    };
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    write(plainPlan, { ...older, points: [fractional] });
    expect(judge()).toEqual([]);
    write(plainPlan, { ...older, points: [without(fractional, 'rationale')] });
    expect(judge()).toEqual([
      { rule: 'records.plan', path: plainPlan, message: 'the rationale of f-1 is missing' },
    ]);
  });

  test('a filed draft retains both open and resolved points without an ended run', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    const work = without(without(acceptedPlan, 'run'), 'acceptance');
    const closed = {
      ...question,
      id: 'f-2',
      status: 'decided',
      resolution: {
        outcome: 'other',
        text: 'An answer.',
        effect: 'none',
        reason: 'Recorded in the draft.',
        by: 'owner',
      },
    } as const;
    const openQuestion = { ...question, status: 'open' } as const;
    const kept = [openQuestion, closed];
    const held = {
      ...work,
      outcome: 'draft',
      points: kept,
      confidence: planConfidence(kept),
      calibration: calibratePoints(kept),
    };
    write(plainPlan, held);
    expect(judge()).toEqual([]);
    const promoted = confirmed + '/2031-04-07-plain.md';
    move(plainPlan, promoted, held);
    expect(judge()).toEqual([
      {
        rule: 'records.plan',
        path: promoted,
        message:
          'holds a draft plan, which must stay in 010-draft until accepted or be dropped to 040-completed',
      },
    ]);
    rmSync(join(records, promoted));
    written = written.filter((path) => path !== promoted);
    const dropped = statusDirectory('plan', '040-completed') + '/2031-04-07-plain.md';
    write(dropped, held, { 'prev-status': '010-draft' });
    expect(judge()).toEqual([]);
  });

  test('a filed draft still needs valid work and may not claim an ended run', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    const work = without(without(withLeaf({ estimates: [] }), 'run'), 'acceptance');
    const held = { ...work, outcome: 'draft' };
    write(plainPlan, held);
    expect(judge()).toEqual([
      { rule: 'records.plan', path: plainPlan, message: '010 has no estimate of build' },
    ]);
    write(plainPlan, { ...held, run: acceptedPlan.run });
    const [finding] = judge();
    expect(finding).toMatchObject({ rule: 'records.data', path: plainPlan });
    expect(finding?.message).toContain('run');
  });

  test('a malformed form-2 block is diagnosed by records.data', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    write(plainPlan, {});
    const [finding, ...rest] = judge();
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ rule: 'records.data', path: plainPlan });
    expect(finding?.message).toContain('schema is not one of');
  });

  test('a research draft can explicitly declare no questions or file a scored question with no options', () => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    writeBody(plainResearch, pointsBody([]));
    expect(judge()).toEqual([]);
    writeBody(plainResearch, pointsBody([question]));
    expect(judge()).toEqual([]);
  });

  test.each([
    ['impact', without(question, 'impact'), /impact/u],
    ['rationale', { ...question, rationale: ' ' }, /rationale/u],
    ['weights', { ...question, other: 99 }, /99.*100/u],
  ] as const)('any record with a points block must supply valid %s', (_what, point, message) => {
    writeRulesVersionFiles(state, scoredRecordPointsRulesVersion);
    const decision = statusDirectory('adr', '020-confirmed') + '/2031-04-07-adr.md';
    writeBody(decision, pointsBody([point]));
    const [finding, ...rest] = judge();
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ rule: 'records.points', path: decision });
    expect(finding?.message).toMatch(message);
  });
});
