import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { join } from 'node:path';
import { RulesPinAhead } from '@puni-monorepo/shared-checkout';
import { recordDirectories } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach, runGit } from '@puni-monorepo/shared-testing';
import { type CheckHost, fixtureCheckRules, openCheckHost } from './check.test-host';
import type { LeveledRule } from './finding';
import {
  describeRecord,
  makeRepositoryPair,
  supersededRecord as first,
  supersedingRecord as second,
  writeEpochFiles,
  writeRecord,
} from './repository-pair.test-host';
import {
  judgePlanningLayout,
  judgeRecordData,
  judgeRecordsLayout,
  judgeSupersession,
  judgeSupersessionLists,
} from './rules/records.rule';

const base = fixtureCheckRules();
/** The records rules with those of epoch 6 listed, and the rules they replace ended. */
const listed: LeveledRule[] = [
  ...base.sets['system-records'].map((leveled) =>
    [judgeSupersession, judgeRecordsLayout].includes(leveled.rule)
      ? { ...leveled, rule: { ...leveled.rule, until: 6 } }
      : leveled,
  ),
  ...[judgeSupersessionLists, judgePlanningLayout, judgeRecordData].map((rule): LeveledRule => ({
    level: 'repository',
    rule,
  })),
];

const third = 'nav/plans/2031-04-07-third-plan.md';
const inspection = `${recordDirectories.inspection}/2031-04-05-look.md`;
const scratchDirectories = removeScratchDirectoriesAfterEach();
let state = '';
let worktree = '';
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

const supersession = 'records.supersession';

describe('the check of a records worktree', () => {
  test('passes a valid one, though it holds no puni.json', () => {
    expect(judge()).toEqual([]);
  });

  test('judges the worktree by the rules of the epoch the pair pins', () => {
    write(inspection, {});
    expect(judge()).toEqual([{ rule: 'records.data', path: inspection, about: undefined }]);
    writeEpochFiles(state, 5);
    expect(judge().map(({ rule }) => rule)).toEqual(['records.layout']);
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
    const research = `${recordDirectories.research}/2031-04-07-notes.md`;
    write(third, { supersedes: research });
    write(research, { 'superseded-by': third });
    expect(judge()).toEqual([{ rule: supersession, path: third, about: [third, research] }]);
  });

  test('a cycle is about every record in it', () => {
    write(first, { supersedes: second, 'superseded-by': second });
    write(second, { supersedes: first, 'superseded-by': first });
    expect(judge()).toEqual([{ rule: supersession, path: first, about: [first, second] }]);
  });

  test('a pin later than every rule is refused', () => {
    writeEpochFiles(state, 7);
    throws(judge, (caught) => caught instanceof RulesPinAhead);
  });
});
