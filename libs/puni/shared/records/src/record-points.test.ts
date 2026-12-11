import { describe, expect, test } from 'bun:test';
import { formatRecordPoints, readRecordPoints } from './index';

const point = {
  id: 'f-1',
  kind: 'question',
  title: 'Which answer holds?',
  criteria: ['scope'],
  evidence: [],
  options: [],
  status: 'open',
  impact: 75,
  rationale: 'The answer determines the next step.',
  forecast: [],
  other: 100,
} as const;

function block(points: readonly unknown[]): string {
  return `\`\`\`json puni-points\n${JSON.stringify({ schema: 'puni.points/1', points })}\n\`\`\`\n`;
}

describe('[p20] the shared points block', () => {
  test('a question without known options can give all the weight to other', () => {
    expect(readRecordPoints(formatRecordPoints([point]))).toEqual({
      kind: 'document',
      document: { schema: 'puni.points/1', points: [point] },
    });
  });

  test('distinguishes an explicit empty block from prose without a block', () => {
    expect(readRecordPoints('Body.')).toEqual({ kind: 'none' });
    expect(readRecordPoints(block([]))).toEqual({
      kind: 'document',
      document: { schema: 'puni.points/1', points: [] },
    });
  });

  test('leaves a kind-specific data block alone and ignores a points block inside an example', () => {
    const body = '```json puni-data\n{}\n```\n';
    expect(readRecordPoints(`${body}\`\`\`\`md\n${block([point])}\`\`\`\`\n`)).toEqual({
      kind: 'none',
    });
    expect(readRecordPoints(body + block([point])).kind).toBe('document');
  });

  test.each([
    [{ impact: undefined }, 'impact'],
    [{ rationale: undefined }, 'rationale'],
    [{ rationale: ' ' }, 'rationale'],
    [{ forecast: undefined }, 'forecast'],
    [{ other: undefined }, 'other'],
    [{ other: 99 }, 'weights of f-1 add to 99'],
    [{ forecast: [{ option: 'unknown', chance: 0 }] }, 'weights of f-1 names unknown'],
  ] as const)('names what prevents a point from being scored: %j', (change, problem) => {
    const held = readRecordPoints(block([{ ...point, ...change }]));
    expect(held.kind).toBe('invalid');
    if (held.kind === 'invalid') expect(held.problems.join('\n')).toContain(problem);
  });

  test('refuses a scored decision with one option and a question with repeated ids', () => {
    const option = {
      id: 'a',
      text: 'The first option',
      consequences: 'The result changes.',
      effect: 'change',
      reversible: true,
    };
    const answered = {
      ...point,
      forecast: [{ option: 'a', chance: 100 }],
      other: 0,
      recommended: 'a',
      confidence: 100,
    };
    const single = readRecordPoints(block([{ ...answered, kind: 'decision', options: [option] }]));
    const repeated = readRecordPoints(block([{ ...answered, options: [option, option] }]));
    expect(single).toMatchObject({ kind: 'invalid' });
    expect(repeated).toMatchObject({ kind: 'invalid' });
    if (single.kind === 'invalid')
      expect(single.problems.join('\n')).toContain('needs 2 to 5 options');
    if (repeated.kind === 'invalid')
      expect(repeated.problems.join('\n')).toContain('repeats an option id');
  });

  test('refuses a block that repeats a point id', () => {
    expect(readRecordPoints(block([point, point]))).toEqual({
      kind: 'invalid',
      problems: ['the puni-points block repeats point f-1'],
    });
  });

  test('a stored status cannot hide an unanswered scored point', () => {
    expect(readRecordPoints(block([{ ...point, status: 'decided' }]))).toEqual({
      kind: 'invalid',
      problems: ['the status of f-1 is decided, but the point is open'],
    });
  });

  test('a filed point keeps its proof through the fence', () => {
    const proof = {
      tests: [
        {
          name: 'libs/a/src/a.test.ts > a holds',
          files: [{ path: 'libs/a/src/a.test.ts', content: "test('a holds', () => {});" }],
          expect: 'Expected: 1',
          run: { commit: 'abc123', outcome: 'failed-as-claimed', why: 'Expected: 1, received: 2' },
        },
      ],
    } as const;
    const bug = {
      ...point,
      kind: 'bug',
      options: [
        { id: 'a', text: 'Fix it', consequences: 'It holds.', effect: 'change', reversible: true },
        { id: 'b', text: 'Leave it', consequences: 'It fails.', effect: 'none', reversible: true },
      ],
      forecast: [
        { option: 'a', chance: 90 },
        { option: 'b', chance: 10 },
      ],
      other: 0,
      recommended: 'a',
      confidence: 90,
      proof,
    } as const;
    expect(readRecordPoints(formatRecordPoints([bug]))).toEqual({
      kind: 'document',
      document: { schema: 'puni.points/1', points: [bug] },
    });
    const filed = readRecordPoints(block([{ ...bug, proof: { tests: [] } }]));
    expect(filed.kind).toBe('invalid');
    if (filed.kind === 'invalid') expect(filed.problems.join('\n')).toContain('proof');
  });

  test('an unscored refuted point without an other weight is accepted as its named case, and a refuted point with a partial score is refused', () => {
    const passed = { commit: 'abc123', outcome: 'passed', why: 'the named case passed' } as const;
    const refuted = {
      id: 'f-1',
      kind: 'bug',
      title: 'Adding is off by one',
      criteria: ['scope'],
      evidence: ['libs/a/src/a.ts:1'],
      options: [
        { id: 'a', text: 'Fix it', consequences: 'It holds.', effect: 'change', reversible: true },
        { id: 'b', text: 'Leave it', consequences: 'It fails.', effect: 'none', reversible: true },
      ],
      status: 'decided',
      proof: {
        tests: [
          {
            name: 'libs/a/src/a.test.ts > adds',
            files: [{ path: 'libs/a/src/a.test.ts', content: "test('adds', () => {});" }],
            expect: 'Expected: 3',
            run: passed,
          },
        ],
      },
      resolution: { outcome: 'noted', effect: 'none', reason: 'It is refuted.', by: 'rule' },
    } as const;
    const partly = {
      ...refuted,
      impact: 40,
      rationale: 'It adds wrong.',
      forecast: [
        { option: 'a', chance: 90 },
        { option: 'b', chance: 10 },
      ],
    };
    const unproven = {
      ...refuted,
      proof: { tests: [{ ...refuted.proof.tests[0], run: { ...passed, outcome: 'broken' } }] },
    };

    expect(readRecordPoints(formatRecordPoints([refuted]))).toEqual({
      kind: 'document',
      document: { schema: 'puni.points/1', points: [refuted] },
    });
    expect(readRecordPoints(block([partly]))).toEqual({
      kind: 'invalid',
      problems: ['the other weight of f-1 is missing'],
    });
    expect(readRecordPoints(block([unproven]))).toEqual({
      kind: 'invalid',
      problems: ['the impact of f-1 is missing'],
    });
  });

  test('refuses a second block or a marker that is not a JSON points fence', () => {
    expect(readRecordPoints(block([]) + block([])).kind).toBe('invalid');
    expect(readRecordPoints(block([]).replace('json puni-points', 'puni-points')).kind).toBe(
      'invalid',
    );
  });
});
