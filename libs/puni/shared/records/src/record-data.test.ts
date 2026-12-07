import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import { PuniRecordFrontMatterUnreadable } from './failures';
import { readRecordData, recordDataSchemas, type PuniRecordDataSchemas } from './record-data';
import { referToRecord } from './record-ref';
import { addSupersededBy } from './record-text';

const schemas: PuniRecordDataSchemas = {
  adr: {
    presence: 'required',
    versions: {
      1: type({ '+': 'reject', schema: "'puni.adr/1'", choice: 'string' }),
      2: type({ '+': 'reject', schema: "'puni.adr/2'", choices: 'string[]' }),
    },
  },
  plan: {
    presence: 'optional',
    versions: { 1: type({ '+': 'reject', schema: "'puni.plan/1'" }) },
  },
};

const fence = (text: string, mark = '```') => `${mark}json puni-data\n${text}\n${mark}\n`;
const first = { schema: 'puni.adr/1', choice: 'a' };
const valid = fence(JSON.stringify(first, undefined, 2));
const problemsOf = (body: string, kind: 'adr' | 'plan' = 'adr') => {
  const reading = readRecordData(kind, body, schemas);
  return reading.kind === 'invalid' ? reading.problems : reading;
};

describe('readRecordData', () => {
  test.each([
    ['alone', valid],
    ['after a generated body', `# Title\n\n\`\`\`json\n{}\n\`\`\`\n\n${valid}`],
    ['with CRLF line ends', valid.replaceAll('\n', '\r\n')],
    ['in tildes', fence(JSON.stringify(first), '~~~')],
    ['beside an example inside a longer fence', `\`\`\`\`md\n${valid}\`\`\`\`\n${valid}`],
    ['beside an inline code span of backticks', `\`\`\`json puni-data\`\`\`\n\n${valid}`],
  ])('reads a valid block %s', (_where, body) => {
    expect(readRecordData('adr', body, schemas)).toEqual({ kind: 'document', document: first });
  });

  test('reads each block by the version it names', () => {
    const second = { schema: 'puni.adr/2', choices: ['a'] };
    expect(readRecordData('adr', fence(JSON.stringify(second)), schemas)).toEqual({
      kind: 'document',
      document: second,
    });
    expect(problemsOf(fence('{"schema":"puni.adr/2","choices":"a"}'))).toEqual([
      expect.stringContaining('has an invalid puni-data block: choices must be'),
    ]);
  });

  test.each([
    ['not JSON', fence('{'), 'has a puni-data block that is not JSON: '],
    ['never closed', valid.slice(0, -4), 'has a puni-data block whose fence never closes'],
    [
      'of no known version',
      fence('{"schema":"puni.adr/3"}'),
      'has a puni-data block whose schema is not one of puni.adr/1, puni.adr/2',
    ],
    [
      'of another kind',
      fence('{"schema":"puni.plan/1"}'),
      'has a puni-data block whose schema is not one of puni.adr/1, puni.adr/2',
    ],
    ['not an object', fence('[]'), 'has a puni-data block whose schema is not one of '],
  ])('refuses a block %s', (_what, body, problem) => {
    expect(problemsOf(body)).toEqual([expect.stringContaining(problem)]);
  });

  test('refuses no block where one is required, and takes none where it is optional', () => {
    expect(problemsOf('Body.')).toEqual(['has 0 puni-data blocks; expected exactly one']);
    expect(readRecordData('plan', 'Body.', schemas)).toEqual({ kind: 'none' });
  });

  test.each([
    ['with more words', '```json puni-data v1'],
    ['with other words', '~~~puni-data'],
    ['in capitals', '```json PUNI-DATA'],
    ['indented by four spaces', '    ```json puni-data'],
    ['indented by a tab', '\t```json puni-data'],
  ])('refuses a fence opened %s, alone or beside a block', (_how, opener) => {
    const odd = `${opener}\n${JSON.stringify(first)}\n${opener.trim().slice(0, 3)}\n`;
    const problem = `has a puni-data block opened by ${JSON.stringify(opener.trim())}; expected a fence of \`json puni-data\` alone, indented at most three spaces`;
    expect(problemsOf(odd)).toEqual([problem]);
    expect(problemsOf(odd, 'plan')).toEqual([problem]);
    expect(problemsOf(`${valid}\n${odd}`)).toEqual([problem]);
    expect(readRecordData('adr', `\`\`\`\`md\n${odd}\`\`\`\`\n${valid}`, schemas).kind).toBe(
      'document',
    );
  });

  test('refuses two blocks, and says what is wrong with each', () => {
    expect(problemsOf(valid + valid)).toEqual(['has 2 puni-data blocks; expected exactly one']);
    const plan = fence('{"schema":"puni.plan/1"}');
    expect(problemsOf(plan + fence('{"schema":"puni.plan/1","x":1}'), 'plan')).toEqual([
      'has 2 puni-data blocks; expected exactly one',
      'has an invalid puni-data block: x must be removed',
    ]);
  });

  test('reads nothing of a kind without a schema', () => {
    expect(readRecordData('research', fence('{'), schemas)).toEqual({ kind: 'none' });
  });
});

describe('referToRecord', () => {
  const path = 'nav/plans/2031-04-05-first-plan.md';
  const head = '---\nkind: plan\ntitle: A plan\n---\n';
  const body = `\n# A plan — é\n\n---\n\n${valid}`;

  test('digests everything after the front matter', () => {
    const digest = createHash('sha256').update(body, 'utf8').digest('hex');
    expect(referToRecord(path, head + body)).toEqual({ path, digest });
  });

  test.each(['\n', '\r\n'])('a superseded-by edit keeps the digest, line ends %j', (ending) => {
    const text = (head + body).replaceAll('\n', ending);
    const edited = addSupersededBy(text, 'nav/plans/2031-04-06-second-plan.md');
    expect(edited).not.toBe(text);
    expect(referToRecord(path, edited)).toEqual(referToRecord(path, text));
  });

  test('an edit of the body changes the digest', () => {
    expect(referToRecord(path, `${head}${body} `).digest).not.toBe(
      referToRecord(path, head + body).digest,
    );
  });

  test('a record whose front matter does not parse is refused', () => {
    throws(() => referToRecord(path, body), PuniRecordFrontMatterUnreadable);
  });
});

/**
 * The digest of the schema of every data version ever filed. Records filed under a version must
 * stay readable, so a version's schema never changes: a new shape takes a new version number. Only
 * when arktype itself changes how it writes a schema, and filed records still read, is a digest
 * pinned again.
 */
const frozenSchemas = {
  'assessment/1': '3ae438aad741520fb2cff02bf72b9ab468160f7663cf0a5ce3f2c0d9eee848aa',
  'assessment/2': '08997f3e8b9115fa986629f4b0be9657486aaefa858ea249d727bb3ce1d80667',
  'assessment/3': 'c87c8ddbd452010a90587459716f859fe667c08735e4447d1e4d21eee6dd88ad',
  'inspection/1': '80e62d1b5ee9868cb7afd3d5a8b96d258e12dfc3d9b0f46bf945cc3784534d0e',
  'intent/1': '59deb6d0847e2602ab11bdb402a50a85f6d44fda03c122071bd24a2177ca67e4',
  'plan/1': '390e67f57d1e83016bf6f27a8c3df0635254c2ab6e60f731e9044ef701fe1625',
  'plan/2': '41392dc0239c2242e431e5afb9dc93f74a50868c2c56a32969bb07bae92d1883',
  'plan/3': 'b5c6dfd9bd2429daa8ccc29403fea6783b9293d01d9d63ae06bd286979bf8d23',
  'plan/4': 'cdacb014e93bb99fdc4cff856be7377ff9a42082685c500556b4a3eacbb29ae6',
  'plan/5': '8212cd477d4a8bca1be20182c41f83f7d8cb4a139dddbc252028d8ce4548b7f4',
  'plan/6': 'aede6e833b37ec5fc82fd3522d1bcbc235f3a00156cb5f8bec975573006cb88d',
};

test('the schema of a data version never changes under its number', () => {
  const digests = Object.entries(recordDataSchemas).flatMap(([kind, { versions }]) =>
    Object.entries(versions).map(([version, schema]) => [
      `${kind}/${version}`,
      createHash('sha256').update(JSON.stringify(schema.json)).digest('hex'),
    ]),
  );
  expect(Object.fromEntries(digests)).toEqual(frozenSchemas);
});

/** Where one filed record of each data version keeps its data block, as `<kind>-<version>.json`. */
const filedData = join(import.meta.dir, 'filed-data');

test('a record filed under each data version still reads', () => {
  const versions = Object.entries(recordDataSchemas).flatMap(([kind, { versions: byNumber }]) =>
    Object.keys(byNumber).map((version) => `${kind}-${version}`),
  );
  const kept = readdirSync(filedData).map((name) => name.replace(/\.json$/u, ''));
  expect(kept.toSorted()).toEqual(versions.toSorted());
  for (const version of versions) {
    const kind = version.replace(/-\d+$/u, '') as PuniRecordKind;
    const text = readFileSync(join(filedData, `${version}.json`), 'utf8');
    expect([version, readRecordData(kind, fence(text), recordDataSchemas).kind]).toEqual([
      version,
      'document',
    ]);
  }
});
