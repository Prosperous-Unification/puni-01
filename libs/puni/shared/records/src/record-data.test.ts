import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type } from 'arktype';
import { RecordFrontMatterUnreadable } from './failures';
import { readRecordData, type RecordDataSchemas, recordDataSchemas } from './record-data';
import { referToRecord } from './record-ref';
import { addSupersededBy } from './record-text';

const schemas: RecordDataSchemas = {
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
    expect(readRecordData('plan', 'Body.', recordDataSchemas)).toEqual({ kind: 'none' });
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
    throws(() => referToRecord(path, body), RecordFrontMatterUnreadable);
  });
});
