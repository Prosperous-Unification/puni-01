import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import { PuniRecordFrontMatterUnreadable } from './failures';
import {
  readDataSchemaNames,
  readRecordData,
  recordDataSchemas,
  type PuniRecordDataSchemas,
  unfiledVersionProblems,
} from './record-data';
import { referToRecord } from './record-ref';
import { withSupersededBy } from './record-text';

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
    versions: { 6: type({ '+': 'reject', schema: "'puni.plan/6'" }) },
  },
};

const fence = (text: string, mark = '```') => `${mark}json puni-data\n${text}\n${mark}\n`;
const first = { schema: 'puni.adr/1', choice: 'a' };
const valid = fence(JSON.stringify(first, undefined, 2));
const problemsOf = (body: string, kind: 'adr' | 'plan' = 'adr') => {
  const reading = readRecordData(kind, body, schemas);
  return reading.kind === 'invalid' ? reading.problems : reading;
};

describe('[p10] readRecordData', () => {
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
      fence('{"schema":"puni.plan/6"}'),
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
    const plan = fence('{"schema":"puni.plan/6"}');
    expect(problemsOf(plan + fence('{"schema":"puni.plan/6","x":1}'), 'plan')).toEqual([
      'has 2 puni-data blocks; expected exactly one',
      'has an invalid puni-data block: x must be removed',
    ]);
  });

  test('reads nothing of a kind without a schema', () => {
    expect(readRecordData('research', fence('{'), schemas)).toEqual({ kind: 'none' });
  });
});

describe('[p20] readDataSchemaNames', () => {
  test('names the schema of each block, whether or not a schema here reads it', () => {
    const old = fence('{"schema":"puni.adr/9","gone":true}');
    expect(readDataSchemaNames(`# Title\n\n${valid}${old}`)).toEqual({
      names: ['puni.adr/1', 'puni.adr/9'],
    });
    expect(readDataSchemaNames('Body.')).toEqual({ names: [] });
  });

  test.each([
    ['not JSON', fence('{'), 'has a puni-data block that is not JSON: '],
    ['never closed', valid.slice(0, -4), 'has a puni-data block whose fence never closes'],
    ['naming no schema', fence('{"choice":"a"}'), 'has a puni-data block that names no schema'],
    ['not an object', fence('[]'), 'has a puni-data block that names no schema'],
  ])('names what is wrong with a block %s', (_what, body, problem) => {
    expect(readDataSchemaNames(`${valid}${body}`)).toEqual({
      problems: [expect.stringContaining(problem) as string],
    });
  });
});

describe('[p20] referToRecord', () => {
  const path = 'nav/plans/2031-04-05-first-plan.md';
  const head = '---\nkind: plan\ntitle: A plan\n---\n';
  const body = `\n# A plan — é\n\n---\n\n${valid}`;

  test('digests everything after the front matter', () => {
    const digest = createHash('sha256').update(body, 'utf8').digest('hex');
    expect(referToRecord(path, head + body)).toEqual({ path, digest });
  });

  test.each(['\n', '\r\n'])('a superseded-by edit keeps the digest, line ends %j', (ending) => {
    const text = (head + body).replaceAll('\n', ending);
    const edited = withSupersededBy(text, 'nav/plans/2031-04-06-second-plan.md');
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
 * The digest of the schema of every data version. Records filed under a version must stay
 * readable, so the schema of a version a record holds never changes: a new shape takes a new
 * version number. A digest is pinned again only when the highest version, which no filed record
 * holds yet, changes in place, or when arktype itself changes how it writes a schema and filed
 * records still read.
 */
const frozenSchemas = {
  'assessment/3': '5568834f6e02037b64062194e7c46af4d19c9716186d9cfd2fb3890fc6f4120a',
  'assessment/4': 'a8c1873dd8e75471eb575d35f086ba14efdfe7888b0a3d824784349c32d9f6ac',
  'assessment/5': '9bcaf0ca870cb258310191fe8ab6a2659229235873f6ec2cd74c1110dc6acb3a',
  'assessment/6': 'b1594e83c2e912c233262aef29944c29ff21412109fc5e74d9f37e06ea318721',
  'idea/1': '57ef127520339d127a51185a40b0a6f5587596b32e96dab3cedd591980b53115',
  'idea/2': '27fe84e624914a3170e1f348271f1dfdd39ab3b94b37a91adb09cd06b05ed791',
  'plan/6': 'aede6e833b37ec5fc82fd3522d1bcbc235f3a00156cb5f8bec975573006cb88d',
  'plan/7': 'ac0375021163b0ee51bbb79d91584fa7c499021a91db42285e1932ab5a1e3a98',
  'plan/8': 'b65dc86c4269ea6135b9d8c162e67186eaace04e88d71979c5b6eb3f79cb77ce',
  'plan/9': 'f2efb23f20449489f0a5cebdbc924d65e0ac8147765f8eecd39274d0fc8b3b30',
};

test('[p10] the schema of a data version never changes under its number', () => {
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

test('[p10] a record filed under each data version still reads', () => {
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

describe('[p20] unfiledVersionProblems', () => {
  test('finds none in the schemas of this puni and the versions filed records hold', () => {
    const filed = JSON.parse(
      readFileSync(join(import.meta.dir, 'filed-versions.json'), 'utf8'),
    ) as Readonly<Record<string, readonly string[]>>;
    expect(unfiledVersionProblems(recordDataSchemas, filed)).toEqual([]);
  });

  test('names each version below the highest that no filed record holds', () => {
    const adr = type({ schema: 'string' });
    const versions = { 1: adr, 2: adr, 3: adr, 4: adr };
    const made: PuniRecordDataSchemas = { adr: { presence: 'required', versions } };
    expect(unfiledVersionProblems(made, { adr: ['puni.adr/2'] })).toEqual([
      expect.stringContaining(
        'puni.adr/1 is held by no filed record and is not the highest version of adr; fix: ',
      ) as string,
      expect.stringContaining(
        'puni.adr/3 is held by no filed record and is not the highest version of adr; fix: ',
      ) as string,
    ]);
    const all = ['puni.adr/1', 'puni.adr/2', 'puni.adr/3'];
    expect(unfiledVersionProblems(made, { adr: all })).toEqual([]);
  });
});

test('[p20] a conflicting version 8 filing preserves the draft and its decision evidence', () => {
  const accepted = JSON.parse(readFileSync(join(filedData, 'plan-8.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const { acceptance, ...evidence } = accepted;
  expect(acceptance).toBeDefined();
  const conflict = { ...evidence, outcome: 'conflict', reason: 'The predecessor changed.' };
  expect(readRecordData('plan', fence(JSON.stringify(conflict)), recordDataSchemas)).toEqual({
    kind: 'document',
    document: conflict,
  });
});

test('[p20] version 9 requires a delivery target only for accepted work', () => {
  const version8 = JSON.parse(readFileSync(join(filedData, 'plan-8.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const accepted = { ...version8, schema: 'puni.plan/9' };
  const readingOf = (document: object) =>
    readRecordData('plan', fence(JSON.stringify(document)), recordDataSchemas);
  expect(readingOf(accepted)).toMatchObject({
    kind: 'invalid',
    problems: [expect.stringContaining('deliveryTarget') as string],
  });
  expect(
    readingOf({ ...accepted, deliveryTarget: { repository: 'example/project', branch: 'main' } })
      .kind,
  ).toBe('document');
  const { acceptance, ...stopped } = version8;
  expect(acceptance).toBeDefined();
  for (const outcome of ['conflict', 'abandoned']) {
    expect(
      readingOf({ ...stopped, schema: 'puni.plan/9', outcome, reason: 'Work stopped.' }).kind,
    ).toBe('document');
  }
});
