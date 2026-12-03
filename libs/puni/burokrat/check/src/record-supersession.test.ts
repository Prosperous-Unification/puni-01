import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { recordDirectories } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { type CheckHost, dropRemedies, fixtureCheckRules, openCheckHost } from './check.test-host';
import type { LeveledRule } from './finding';
import {
  describeRecord,
  makeRepositoryPair,
  supersededRecord as first,
  supersedingRecord as merge,
  writeEpochFiles,
  writeRecord,
} from './repository-pair.test-host';
import { judgeSupersession, judgeSupersessionLists } from './rules/records.rule';

const base = fixtureCheckRules();
/** The records rules with epoch 6's supersession rule listed and the rule before it ended. */
const listed = base.sets['system-records'].flatMap((leveled): LeveledRule[] =>
  leveled.rule === judgeSupersession
    ? [
        { ...leveled, rule: { ...judgeSupersession, until: 6 } },
        { ...leveled, rule: judgeSupersessionLists },
      ]
    : [leveled],
);

const second = 'nav/plans/2031-04-05-other-plan.md';
const research = `${recordDirectories.research}/2031-04-05-notes.md`;
const rival = 'nav/plans/2031-04-07-rival-plan.md';

const scratchDirectories = removeScratchDirectoriesAfterEach();
let state = '';
let records = '';
let host: CheckHost;

beforeAll(() => {
  host = openCheckHost(undefined, undefined, {
    ...base,
    sets: { ...base.sets, 'system-records': listed },
  });
});

afterAll(async () => {
  await host.close();
});

beforeEach(() => {
  ({ state, records } = makeRepositoryPair(scratchDirectories, 5));
});

/** Writes the record at `path`, declaring its type, with `extra` front matter. */
function write(path: string, extra: Readonly<Record<string, string>>): void {
  writeRecord(records, path, { 'puni-doc-type': 'record', ...describeRecord(path, extra) });
}

/** Writes {@link merge} superseding {@link first} and `other`, and `other` answering it. */
function writeMerge(other: string): void {
  write(merge, { supersedes: `${first}, ${other}` });
  write(other, { 'superseded-by': merge });
}

/** What the check command of a repository pinned at `epoch` answers. */
function checkAt(epoch: number) {
  writeEpochFiles(state, epoch);
  return host.runCheck({ repo: 'system-records' }, state);
}

/** Expects exactly `breaches`, each a path and its message, of epoch 6's rule. */
function expectBreaches(...breaches: readonly (readonly [string, string])[]): void {
  expect(dropRemedies(host.judge(judgeSupersessionLists, records, state))).toEqual(
    breaches.map(([path, message]) => ({ rule: 'records.supersession', path, message })),
  );
}

describe('records.supersession at epoch 6', () => {
  test('a merge of two plans passes the check', async () => {
    writeMerge(second);
    expectBreaches();
    const { code, stdout } = await checkAt(6);
    expect(stdout).toContain('no findings');
    expect(code).toBe(0);
  });

  test('a record of another kind is a finding', () => {
    writeMerge(research);
    expectBreaches([merge, `supersedes ${research}, which is of kind research, not plan`]);
  });

  test('a second successor is a finding', () => {
    write(rival, { supersedes: first });
    expectBreaches(
      [rival, `supersedes ${first}, which does not say superseded-by: ${rival}`],
      [first, `is superseded by ${merge} and ${rival}; a record has one successor`],
    );
  });

  test('a path of the list that does not answer is a finding', () => {
    writeMerge(second);
    write(second, {});
    expectBreaches([merge, `supersedes ${second}, which does not say superseded-by: ${merge}`]);
  });

  test('a superseded-by that the list does not answer is a finding', () => {
    writeMerge(second);
    write(merge, { supersedes: first });
    expectBreaches([second, `superseded-by ${merge}, which does not say supersedes: ${second}`]);
  });

  test('a repeated path is a finding', () => {
    write(merge, { supersedes: `${first}, ${first}` });
    expectBreaches([merge, `supersedes repeats ${first}`]);
  });

  test('a path that is no record is a finding', () => {
    write(merge, { supersedes: `${first}, dash/x.md` });
    expectBreaches([merge, 'supersedes dash/x.md is not a record in a kind directory']);
  });
});

describe('records.supersession at epoch 5', () => {
  test('one record of another kind still passes', async () => {
    write(rival, { supersedes: research });
    write(research, { 'superseded-by': rival });
    const { code, stdout } = await checkAt(5);
    expect(stdout).toContain('no findings');
    expect(code).toBe(0);
    const later = await checkAt(6);
    expect(later.code).toBe(1);
    expect(later.stdout).toContain(`supersedes ${research}, which is of kind research, not plan`);
  });

  test('a list is still one path that is no record', async () => {
    writeMerge(second);
    const { code, stdout } = await checkAt(5);
    expect(code).toBe(1);
    expect(stdout).toContain(
      `${merge}: supersedes ${first}, ${second} is not a record in a kind directory`,
    );
  });
});
