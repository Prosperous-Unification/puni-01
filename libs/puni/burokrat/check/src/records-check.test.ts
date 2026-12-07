import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  PuniRulesPinAhead,
  statusDirectory,
  statusOfOutcome,
} from '@puni-monorepo/shared-checkout';
import { judgeForm2 } from '@puni-monorepo/shared-plan';
import { recordDirectories } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach, runGit } from '@puni-monorepo/shared-testing';
import { type PuniTestCheckHost, openCheckHost } from './check.test-host';
import {
  describeRecord,
  makeRepositoryPair,
  supersededRecord as first,
  supersedingRecord as second,
  writeEpochFiles,
  writeRecord,
} from './repository-pair.test-host';

const third = 'nav/research/2031-04-07-third-plan.md';
const plan = `${recordDirectories.plan}/2031-04-05-look.md`;
const scratchDirectories = removeScratchDirectoriesAfterEach();
let state = '';
let worktree = '';
let host: PuniTestCheckHost;

beforeAll(() => {
  host = openCheckHost();
});

afterAll(async () => {
  await host.close();
});

/** A pair pinned at epoch 6, and a worktree of its records repository elsewhere. */
beforeEach(() => {
  const pair = makeRepositoryPair(scratchDirectories, 5);
  state = pair.state;
  writeEpochFiles(state, 6);
  runGit(pair.records, ['add', '-A']);
  runGit(pair.records, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'records']);
  worktree = join(scratchDirectories.createDirectory('puni-worktree-'), 'records');
  runGit(pair.records, ['worktree', 'add', '-q', '--detach', worktree]);
});

/** Writes the record at `path` in the worktree, with `extra` front matter. */
function write(path: string, extra: Readonly<Record<string, string>>): void {
  writeRecord(worktree, path, { 'puni-doc-type': 'record', ...describeRecord(path, extra) });
}

function judge() {
  return host.container
    .resolve('recordsCheck')
    .judge(state, worktree)
    .map(({ path, about, rule }) => ({ rule, path, about }));
}

/** Each finding of the records check as its rule, path and message. */
function findings() {
  return host.container
    .resolve('recordsCheck')
    .judge(state, worktree)
    .map(({ rule, path, message }) => ({ rule, path, message }));
}

const supersession = 'records.supersession';

describe('the check of a records worktree', () => {
  test('passes a valid one, though it holds no puni.json', () => {
    expect(judge()).toEqual([]);
  });

  test('judges the worktree by the rules of the epoch the pair pins', () => {
    const fields = { 'puni-doc-type': 'record', ...describeRecord(plan, {}) };
    writeRecord(worktree, plan, fields, '# A\n\n```json puni-data\n{}\n```');
    expect(judge()).toEqual([{ rule: 'records.data', path: plan, about: undefined }]);
    writeEpochFiles(state, 5);
    expect(judge()).toEqual([]);
  });

  test('a link only one of two records names is about both', () => {
    write(second, {});
    expect(judge()).toEqual([{ rule: supersession, path: first, about: [first, second] }]);
  });

  test('a second successor is about every one of them, and another kind about both', () => {
    write(third, { supersedes: first });
    expect(judge()).toEqual([
      { rule: supersession, path: first, about: [first, second, third] },
      { rule: supersession, path: third, about: [third, first] },
    ]);
    const decision = `${recordDirectories.adr}/2031-04-07-notes.md`;
    write(third, { supersedes: decision });
    write(decision, { 'superseded-by': third });
    expect(judge()).toEqual([{ rule: supersession, path: third, about: [third, decision] }]);
  });

  describe('of a plan whose numbers look like addresses', () => {
    const number = ['010', '1', '1', '1'].join('.');
    const address = ['10', '1', '2', '3'].join('.');
    const work = (of: string, over: object = {}) => ({
      ...{ number: of, name: 'It is', type: null, notes: '', traces: [], evidence: [] },
      ...{ delivery: 'pr', estimates: [], dependsOn: [], priority: null, ...over },
    });
    const above = [work('010'), work('010.1'), work('010.1.1')];
    const planOf = (workItems: readonly object[]) => ({
      ...{ schema: 'puni.plan/1', revision: 1, replaces: [], unchecked: [], settings: {} },
      run: { id: 'r', startedAt: '2031-04-07T00:00:00Z', endedAt: '2031-04-07T00:00:00Z' },
      derivedFrom: { path: 'nav/intents/2031-04-07-a.md', digest: 'a'.repeat(64) },
      ...{ rounds: [], reviews: [], stress: 'off', outcome: 'abandoned', reason: 'So.' },
      plan: {
        record: { title: 'A', topics: 'a', summary: 'A.' },
        ...{ goal: 'Do it.', steps: [], workItems, dispositions: [], openQuestions: [] },
        estimating: {
          ...{ method: 'pert', rounding: 'exact', depReach: 'whole-item' },
          pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
        },
      },
    });
    const rules = (text: string, workItems: readonly object[]) => {
      const json = JSON.stringify(planOf(workItems), null, 2);
      const body = `${text}\n\n\`\`\`json puni-data\n${json}\n\`\`\``;
      const plan = `${recordDirectories.plan}/2031-04-07-third-plan.md`;
      const fields = { 'puni-doc-type': 'record', ...describeRecord(plan, {}) };
      writeRecord(worktree, plan, fields, body);
      return judge().map(({ rule }) => rule);
    };

    test('passes them in its data and its text', () => {
      const whole = [...above, work(number), work('020', { dependsOn: [number] })];
      const listed = `- ${number} (pr): It is\n- 020 (pr): It is Needs: ${number}.`;
      expect(rules(listed, whole)).toEqual([]);
    });

    /** Where a plan of form 2 is filed, and the outcome it is filed with. */
    interface Filed {
      readonly path: string;
      readonly outcome: object;
    }
    /** An abandoned plan, filed directly in the plans' kind directory. */
    const abandoned: Filed = {
      path: `${recordDirectories.plan}/2031-04-07-third-plan.md`,
      outcome: { outcome: 'abandoned', reason: 'So.' },
    };
    /** A plan of form 2 with `workItems` and `outcome`, as JSON holds it; with {@link work2}'s leaves, a valid one. */
    const form2Of = (workItems: readonly object[], outcome: object = abandoned.outcome) => {
      const { plan, run } = planOf(workItems);
      return {
        ...{ schema: 'puni.plan/2', revision: 1, run, replaces: [], reshaped: false },
        ...{ size: 'normal', settings: {}, rounds: [], reviews: [], points: [], confidence: 1 },
        calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
        ...outcome,
        plan: {
          ...{ record: plan.record, goal: plan.goal, steps: [{ code: 'build', title: 'Build' }] },
          ...{ workItems, dispositions: [], estimating: plan.estimating },
          scope: { includes: [], leavesOut: [] },
          design: {
            ...{ overview: 'A.', requirements: [], components: [] },
            ...{ interfaces: [], risks: [], leftOut: [] },
          },
          finalReview: { id: 'code-quality', version: '1' },
          mayMerge: false,
        },
      };
    };
    /** The rules a plan of form 2 with `workItems` and the text `text`, filed as `filed` says, breaks. */
    const rulesOfForm2 = (
      text: string,
      workItems: readonly object[],
      { path, outcome }: Filed = abandoned,
    ) => {
      const json = JSON.stringify(form2Of(workItems, outcome));
      const fields = { 'puni-doc-type': 'record', ...describeRecord(path, {}) };
      writeRecord(worktree, path, fields, `${text}\n\n\`\`\`json puni-data\n${json}\n\`\`\``);
      return judge().map(({ rule }) => rule);
    };
    const work2 = (of: string) => work(of, { touches: [] });
    /** A leaf of form 2 that is estimated, and says what it rests on, touches, proves and documents. */
    const leaf2 = (of: string) =>
      work(of, {
        ...{ evidence: ['shown'], touches: ['libs/a'], docs: ['wiki/a.md'] },
        estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 2 }],
        tests: [{ name: 'libs/a/a.test.ts', proves: 'it is' }],
      });
    const whole2 = [work2('010'), work2('010.1'), work2('010.1.1'), leaf2(number)];

    test('the plan of form 2 it judges them in is a valid one', () => {
      const judged = JSON.parse(JSON.stringify(form2Of(whole2))) as Parameters<
        typeof judgeForm2
      >[0];
      expect(judgeForm2(judged, Infinity)).toEqual([]);
    });

    test('passes them in form 2, and finds an address there', () => {
      const listed = `- ${number} (pr): It is Days: build 0.5/1/2. Evidence: shown. Touches: libs/a. Tests: libs/a/a.test.ts proves it is. Docs: wiki/a.md.`;
      expect(rulesOfForm2(listed, whole2)).toEqual([]);
      expect(rulesOfForm2(`At ${address}.`, whole2)).toEqual(['secrets.addresses']);
    });

    test('from rules epoch 10 the check reports each problem of a form-2 plan, and at epoch 9 none', () => {
      const confirmed = statusDirectory('research', '020-confirmed');
      for (const [from, links] of [
        [first, { 'superseded-by': second }],
        [second, { supersedes: first }],
      ] as const) {
        const to = `${confirmed}/${from.slice(from.lastIndexOf('/') + 1)}`;
        writeRecord(worktree, to, { 'puni-doc-type': 'record', ...describeRecord(to, links) });
        rmSync(join(worktree, from));
      }
      const accepted: Filed = {
        path: `${statusDirectory('plan', statusOfOutcome('accepted'))}/2031-04-07-third-plan.md`,
        outcome: {
          outcome: 'accepted',
          acceptance: { kind: 'owner', digest: 'a'.repeat(64), by: { kind: 'person', id: 'o' } },
        },
      };
      const unestimated = (of: string) => ({ ...leaf2(of), estimates: [] });
      writeEpochFiles(state, 9);
      expect(rulesOfForm2('A.', [unestimated('010'), unestimated('020')], accepted)).toEqual([]);
      writeEpochFiles(state, 10);
      expect(findings()).toEqual([
        { rule: 'records.plan', path: accepted.path, message: '010 has no estimate of build' },
        { rule: 'records.plan', path: accepted.path, message: '020 has no estimate of build' },
      ]);
    });

    test.each<[string, string, readonly object[]]>([
      ['an address in its text', `At ${address}.`, [...above, work(number)]],
      ['its own number in a sentence', `At ${number}.`, [...above, work(number)]],
      ['its own number after a line', `- ${number} (pr): Was`, [...above, work(number)]],
      ['an address in its data', 'A.', [...above, work(number, { notes: address })]],
      ['its own number in a text of its data', 'A.', [...above, work(number, { notes: number })]],
      ['a number without its parents', 'A.', [work(address)]],
      ['a dependency on no item', 'A.', [...above, work(number, { dependsOn: [address] })]],
    ])('finds %s', (_name, text, workItems) => {
      expect(new Set(rules(text, workItems))).toEqual(new Set(['secrets.addresses']));
    });
  });

  test('a cycle is about every record in it', () => {
    write(first, { supersedes: second, 'superseded-by': second });
    write(second, { supersedes: first, 'superseded-by': first });
    expect(judge()).toEqual([{ rule: supersession, path: first, about: [first, second] }]);
  });

  test('a pin later than every rule is refused, naming epoch 11 as the latest', () => {
    writeEpochFiles(state, 12);
    throws(
      judge,
      (caught) =>
        caught instanceof PuniRulesPinAhead &&
        caught.message.includes('rules only up to epoch 11;'),
    );
  });
});
