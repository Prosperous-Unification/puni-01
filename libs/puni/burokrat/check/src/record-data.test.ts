import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { PuniRecordDataSchemas } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { type } from 'arktype';
import {
  type PuniTestCheckHost,
  dropRemedies,
  fixtureCheckRules,
  openCheckHost,
} from './check.test-host';
import {
  describeRecord,
  makeRepositoryPair,
  writeEpochFiles,
  writeRecord,
} from './repository-pair.test-host';
import { judgeRecordData, requireRecordData } from './rules/records.rule';

const schemas: PuniRecordDataSchemas = {
  adr: {
    presence: 'required',
    versions: { 1: type({ '+': 'reject', schema: "'puni.adr/1'", choice: 'string' }) },
  },
};
const rule = requireRecordData(schemas);
const base = fixtureCheckRules();
/** The rules with the data of decisions judged in place of the kinds `puni` knows. */
const rules = {
  ...base,
  sets: {
    ...base.sets,
    'system-records': base.sets['system-records'].map((leveled) =>
      leveled.rule === judgeRecordData ? { ...leveled, rule } : leveled,
    ),
  },
};

const path = 'bur/adr/2031-04-07-a-decision.md';
const block = (text: string) => `\`\`\`json puni-data\n${text}\n\`\`\``;
const valid = block('{"schema":"puni.adr/1","choice":"a"}');
const bodies: readonly (readonly [string, string, readonly string[]])[] = [
  ['missing', 'Body.', ['has 0 puni-data blocks; expected exactly one']],
  ['doubled', `${valid}\n\n${valid}`, ['has 2 puni-data blocks; expected exactly one']],
  [
    'invalid',
    block('{"schema":"puni.adr/1","choice":1}'),
    ['has an invalid puni-data block: choice must be a string'],
  ],
  ['valid', valid, []],
];

const scratchDirectories = removeScratchDirectoriesAfterEach();
let state = '';
let records = '';
let host: PuniTestCheckHost;

beforeAll(() => {
  host = openCheckHost(undefined, undefined, rules);
});

afterAll(async () => {
  await host.close();
});

beforeEach(() => {
  ({ state, records } = makeRepositoryPair(scratchDirectories, 5));
});

/** Files the fixture decision with `body`. */
function file(body: string): void {
  writeRecord(records, path, { 'puni-doc-type': 'record', ...describeRecord(path) }, body);
}

describe('records.data', () => {
  test.each(bodies)('at pin 6, a %s block', async (_what, body, messages) => {
    writeEpochFiles(state, 6);
    file(body);
    expect(dropRemedies(host.judge(rule, records, state))).toEqual(
      messages.map((message) => ({ rule: 'records.data', path, message })),
    );
    const { code, stdout } = await host.runCheck({ repo: 'system-records' }, state);
    expect(code).toBe(messages.length === 0 ? 0 : 1);
    for (const message of messages) expect(stdout).toContain(`records.data ${path}: ${message}`);
  });

  test.each(bodies)('at pin 5, a %s block is not judged', async (_what, body) => {
    file(body);
    const { code, stdout } = await host.runCheck({ repo: 'system-records' }, state);
    expect(stdout).not.toContain(path);
    expect(stdout).toContain(
      'later epochs add or change: records.build-report, records.data, records.front-matter, records.layout, records.plan, records.supersession; ',
    );
    expect(code).toBe(0);
  });

  test("front matter that does not parse is another rule's finding", () => {
    writeRecord(records, path, { 'not a key': 'x' });
    expect(host.judge(rule, records, state)).toEqual([]);
  });

  test('over the schemas puni knows, an intent needs a block and older plans do not', () => {
    file('Body.');
    expect(host.judge(judgeRecordData, records, state)).toEqual([]);
    const intent = 'nav/intents/2031-04-07-an-intent.md';
    writeRecord(records, intent, describeRecord(intent));
    expect(dropRemedies(host.judge(judgeRecordData, records, state))).toEqual([
      {
        rule: 'records.data',
        path: intent,
        message: 'has 0 puni-data blocks; expected exactly one',
      },
    ]);
  });
});
