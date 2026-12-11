import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import {
  formatRecordPoints,
  formatReviewBody,
  judgeReviewBody,
  parseReviewCandidate,
  parseReviewCriteria,
  parseReviewRecord,
  readFiledReview,
} from './index';

const finding = {
  id: 'f-1',
  title: 'The initial state is missing',
  criteria: ['reliability'],
  evidence: ['The first line\nThe second line'],
  improvement: 'Start with a named state.',
  impact: 80,
  rationale: 'The reader cannot reproduce the outcome.',
};

const review = {
  subject: 'Review the example',
  instruction: 'Use the supplied criteria.',
  criteria: [{ id: 'reliability', goal: 'Reproduce the outcome.' }],
  runs: [1, 0],
  maxRuns: 3,
  stop: 'no-new-findings',
  findings: [finding],
} as const;

describe('[p20] review record', () => {
  test('parses criteria and a candidate before it has a score', () => {
    const criteria = parseReviewCriteria(review.criteria);
    const candidate = {
      title: finding.title,
      criteria: finding.criteria,
      evidence: finding.evidence,
      improvement: finding.improvement,
    };
    expect(parseReviewCandidate(candidate, criteria)).toEqual(candidate);
    throws(
      () => parseReviewCandidate({ ...candidate, criteria: ['unknown'] }, criteria),
      /criteria/u,
    );
    throws(() => parseReviewCriteria([]), /criteria/u);
  });

  test('preserves the finding and the review inputs in Markdown', () => {
    const input = {
      ...review,
      model: 'reviewer',
      effort: 'high',
      snapshot: 'a'.repeat(64),
      template: { id: 'design-review', version: '1' },
      criteria: [
        { id: 'reliability', goal: 'Reproduce the outcome.', guidance: 'Check the input.' },
      ],
    };
    const body = formatReviewBody(parseReviewRecord(input));
    expect(body).toContain('## Criteria\n\n### reliability\n- Goal: Reproduce the outcome.');
    expect(body).toContain('- Guidance: Check the input.');
    expect(body).toContain('- Model: reviewer');
    expect(body).toContain('- Effort: high');
    expect(body).toContain(`- Snapshot: ${'a'.repeat(64)}`);
    expect(body).toContain('- Template: design-review\n- Template version: 1');
    expect(body).toContain('## Runs\n- New findings per run: 1, 0');
    expect(body).toContain('## Findings\n\n### f-1');
    expect(body).toContain('- Impact: 80%\n- Rationale: The reader cannot reproduce the outcome.');
    expect(body).toContain('- Evidence: The first line\\nThe second line');
    expect(judgeReviewBody('assessment-review', body)).toBeUndefined();
    expect(judgeReviewBody('finding', body)).toContain('template');
  });

  test('preserves the review when a valid shared points block follows its findings', () => {
    const markdown = formatReviewBody(review);
    const body = markdown + '\n\n' + formatRecordPoints([]);
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(readFiledReview('---\ncommit: abc\n---\n\n' + body).review).toEqual(
      parseReviewRecord(review),
    );
    expect(judgeReviewBody('finding', body.replace('"points": []', '"points": [1]'))).toContain(
      'puni-points',
    );
    expect(judgeReviewBody('finding', body + '\n\nExtra text.')).toBeDefined();
  });

  test('names the workflow run that filed it through its Markdown', () => {
    const run = {
      id: 'run-1',
      workflow: 'build',
      definitionDigest: 'd'.repeat(64),
      startCommit: 'c'.repeat(40),
      startedAt: '2031-01-01T00:00:00.000Z',
      subject: { projectId: 'p-1', projectRevision: 2, workPackageId: 'wp-1', workItemId: 'wi-1' },
    };
    const body = formatReviewBody({ ...review, run });
    expect(body).toContain(
      [
        '- Instruction: Use the supplied criteria.',
        '- Run: run-1',
        '- Workflow: build',
        `- Definition digest: ${'d'.repeat(64)}`,
        `- Start commit: ${'c'.repeat(40)}`,
        '- Started at: 2031-01-01T00:00:00.000Z',
        '- Project: p-1',
        '- Project revision: 2',
        '- Work package: wp-1',
        '- Work item: wi-1',
      ].join('\n'),
    );
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    const unscoped = formatReviewBody({ ...review, run: { ...run, subject: undefined } });
    expect(unscoped).not.toContain('- Project: ');
    expect(judgeReviewBody('finding', unscoped)).toBeUndefined();
    expect(judgeReviewBody('finding', body.replace('- Workflow: build\n', ''))).toContain(
      'Workflow',
    );
    expect(judgeReviewBody('finding', body.replace('d'.repeat(64), 'not-a-digest'))).toContain(
      'run',
    );
    throws(
      () => parseReviewRecord({ ...review, run: { id: 'run-1' } }),
      /run must name a workflow run/u,
    );
  });

  test('a Filing bullet renders in the review header and reads back', () => {
    const run = {
      id: 'run-1',
      workflow: 'review',
      definitionDigest: 'd'.repeat(64),
      startedAt: '2031-01-01T00:00:00.000Z',
    };
    const filed = { ...review, filing: 'filing-1', run };
    const body = formatReviewBody(filed);
    expect(body).toContain(
      '- Instruction: Use the supplied criteria.\n- Filing: filing-1\n- Run: run-1\n',
    );
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(readFiledReview(`---\ncommit: abc\n---\n\n${body}`).review).toEqual(
      parseReviewRecord(filed),
    );
    const unfiled = formatReviewBody(review);
    expect(unfiled).not.toContain('- Filing: ');
    expect(readFiledReview(`---\ncommit: abc\n---\n\n${unfiled}`).review).toEqual(
      parseReviewRecord(review),
    );
  });

  test('a Proof bullet renders from its fence point and reads back, and a hand-edited one fails to read', () => {
    const unrun = {
      name: 'libs/a/src/a.test.ts > a holds',
      files: [{ path: 'libs/a/src/a.test.ts', content: "test('a holds', () => {});" }],
      expect: 'Expected: 1',
    } as const;
    const unproved = {
      id: finding.id,
      kind: 'bug',
      title: finding.title,
      criteria: finding.criteria,
      evidence: finding.evidence,
      options: [
        { id: 'a', text: 'Fix it', consequences: 'It holds.', effect: 'change', reversible: true },
        { id: 'b', text: 'Leave it', consequences: 'It fails.', effect: 'none', reversible: true },
      ],
      status: 'open',
      impact: finding.impact,
      rationale: finding.rationale,
      forecast: [
        { option: 'a', chance: 90 },
        { option: 'b', chance: 10 },
      ],
      other: 0,
      recommended: 'a',
      confidence: 90,
    } as const;
    const bug = {
      ...unproved,
      proof: {
        tests: [
          {
            ...unrun,
            run: {
              commit: 'abc123',
              outcome: 'failed-as-claimed',
              why: 'Expected: 1, received: 2',
            },
          },
        ],
      },
    } as const;
    const filedWith = (points: readonly (typeof bug | typeof unproved)[]) =>
      `${formatReviewBody(review, { points })}\n\n${formatRecordPoints(points)}`;
    const body = filedWith([bug]);
    expect(body).toContain(
      '- Rationale: The reader cannot reproduce the outcome.\n' +
        '- Proof: proven: libs/a/src/a.test.ts > a holds failed as claimed at abc123\n',
    );
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(readFiledReview(`---\ncommit: abc\n---\n\n${body}`).review).toEqual(
      parseReviewRecord(review),
    );
    expect(formatReviewBody(review, { points: [{ ...bug, proof: { tests: [unrun] } }] })).toContain(
      '- Proof: unproven: libs/a/src/a.test.ts > a holds not yet run',
    );
    const unprovable = {
      unprovable: [{ reason: 'documentation', why: 'A page says it.' }],
    } as const;
    expect(formatReviewBody(review, { points: [{ ...bug, proof: unprovable }] })).toContain(
      '- Proof: unproven: no test, as it lies in documentation: A page says it.',
    );
    const [markdown = '', fence = ''] = body.split('\n\n```');
    const edited = `${markdown.replace('failed as claimed at', 'passed at')}\n\n\`\`\`${fence}`;
    expect(judgeReviewBody('finding', edited)).toContain('the Proof of f-1');
    const dropped = body.replace(/- Proof: .*\n/u, '');
    expect(judgeReviewBody('finding', dropped)).toContain('the Proof of f-1');
    const unprovedBody = filedWith([unproved]);
    expect(unprovedBody).not.toContain('- Proof: ');
    expect(judgeReviewBody('finding', unprovedBody)).toBeUndefined();
    const [unprovedMarkdown = '', unprovedFence = ''] = unprovedBody.split('\n\n```');
    expect(
      judgeReviewBody(
        'finding',
        `${unprovedMarkdown}\n- Proof: proven: by hand\n\n\`\`\`${unprovedFence}`,
      ),
    ).toContain('the Proof of f-1');
  });

  test('keeps the confidence of a finding through its Markdown', () => {
    const body = formatReviewBody({ ...review, findings: [{ ...finding, confidence: 83 }] });
    expect(body).toContain('- Impact: 80%\n- Confidence: 83%\n- Rationale: ');
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(judgeReviewBody('finding', body.replace('83%', '84%'))).toBeUndefined();
    expect(judgeReviewBody('finding', body.replace('83%', '150%'))).toContain('confidence');
    expect(judgeReviewBody('finding', body.replace('83%', '83.5%'))).toContain('confidence');
    expect(judgeReviewBody('finding', body.replace('83%', 'high'))).toContain('confidence');
  });

  test('reads a review filed before findings carried a confidence', () => {
    const old = [
      '# Review\n- Subject: Review the example\n- Instruction: Use the supplied criteria.',
      '## Criteria',
      '### reliability\n- Goal: Reproduce the outcome.',
      '## Runs\n- New findings per run: 1, 0\n- Run limit: 3\n- Stop: no-new-findings',
      '## Findings',
      [
        '### f-1',
        '- Title: The initial state is missing',
        '- Criteria: reliability',
        '- Evidence: The first line\\nThe second line',
        '- Improvement: Start with a named state.',
        '- Impact: 8',
        '- Rationale: The reader cannot reproduce the outcome.',
      ].join('\n'),
    ].join('\n\n');
    expect(judgeReviewBody('finding', `${old}\n`)).toBeUndefined();
    expect(parseReviewRecord(review).findings[0]).not.toHaveProperty('confidence');
  });

  test('reads a review filed with an impact from 1 to 10 and a confidence from 0 to 1 as percentages', () => {
    const old = formatReviewBody({ ...review, findings: [{ ...finding, confidence: 55 }] })
      .replace('- Impact: 80%', '- Impact: 8')
      .replace('- Confidence: 55%', '- Confidence: 0.55');
    expect(judgeReviewBody('finding', old)).toBeUndefined();
    expect(readFiledReview(`---\ncommit: abc\n---\n\n${old}`).review.findings[0]).toMatchObject({
      impact: 80,
      confidence: 55,
    });
    expect(judgeReviewBody('finding', old.replace('- Impact: 8', '- Impact: 17'))).toContain(
      'impact',
    );
    expect(judgeReviewBody('finding', old.replace('0.55', '55'))).toContain('confidence');
  });

  test('accepts an empty review only when a run produced zero new findings', () => {
    const empty = formatReviewBody({ ...review, runs: [0, 0], findings: [] });
    expect(empty).toContain('## Findings\n\nNo findings.');
    expect(judgeReviewBody('finding', empty)).toBeUndefined();
    expect(judgeReviewBody('assessment-review', empty)).toContain('template');
    expect(judgeReviewBody('finding', empty.replace('No findings.', ''))).toContain('Findings');
    throws(() => parseReviewRecord({ ...review, runs: [], findings: [] }), /runs/u);
    throws(() => parseReviewRecord({ ...review, runs: [1], findings: [] }), /runs/u);
  });

  test.each([
    [{ findings: [{ ...finding, impact: -1 }] }, /impact/u],
    [{ findings: [{ ...finding, impact: 101 }] }, /impact/u],
    [{ findings: [{ ...finding, impact: 80.5 }] }, /impact/u],
    [{ findings: [{ ...finding, rationale: '' }] }, /rationale/u],
    [{ findings: [{ ...finding, confidence: -1 }] }, /confidence/u],
    [{ findings: [{ ...finding, confidence: 0.5 }] }, /confidence/u],
    [{ findings: [{ ...finding, evidence: [] }] }, /evidence/u],
    [{ findings: [{ ...finding, improvement: '' }] }, /improvement/u],
    [{ findings: [{ ...finding, criteria: ['unknown'] }] }, /criteria/u],
    [{ criteria: [review.criteria[0], review.criteria[0]] }, /criteria/u],
    [{ findings: [finding, finding], runs: [2, 0] }, /id/u],
    [
      {
        findings: [
          { ...finding, impact: 70 },
          { ...finding, id: 'f-2' },
        ],
        runs: [2, 0],
      },
      /impact/u,
    ],
    [{ runs: [2, 0] }, /runs/u],
    [{ runs: [1, 0, 0] }, /runs/u],
    [{ runs: [1], stop: 'no-new-findings' }, /no-new-findings/u],
    [{ runs: [1], stop: 'run-limit' }, /run-limit/u],
    [{ runs: [1, 0], maxRuns: 2, stop: 'run-limit' }, /run-limit/u],
    [{ maxRuns: 1 }, /maxRuns/u],
    [{ template: { id: 'invalid id', version: '1' } }, /template.id/u],
    [{ template: { id: 'design-review', version: '0' } }, /template.version/u],
    [{ snapshot: 'some hash' }, /snapshot/u],
  ])('rejects an inconsistent review (%o)', (changes, problem) => {
    throws(() => parseReviewRecord({ ...review, ...changes }), problem);
  });

  test('run counts sum to findings plus refuted points in the fence', () => {
    const passed = { commit: 'abc123', outcome: 'passed', why: 'the named case passed' } as const;
    const refuted = {
      id: 'f-2',
      kind: 'bug',
      title: 'The state is lost',
      criteria: finding.criteria,
      evidence: finding.evidence,
      options: [
        { id: 'a', text: 'Fix it', consequences: 'It holds.', effect: 'change', reversible: true },
        { id: 'b', text: 'Leave it', consequences: 'It fails.', effect: 'none', reversible: true },
      ],
      proof: {
        tests: [
          {
            name: 'libs/a/src/a.test.ts > keeps the state',
            files: [
              { path: 'libs/a/src/a.test.ts', content: "test('keeps the state', () => {});" },
            ],
            expect: 'Expected: kept',
            run: passed,
          },
        ],
      },
      resolution: { outcome: 'noted', effect: 'none', reason: 'It is refuted.', by: 'rule' },
    } as const;
    const scored = {
      ...refuted,
      id: finding.id,
      kind: 'improvement',
      title: finding.title,
      proof: undefined,
      resolution: undefined,
      impact: finding.impact,
      rationale: finding.rationale,
      forecast: [
        { option: 'a', chance: 50 },
        { option: 'b', chance: 50 },
      ],
      other: 0,
    } as const;
    const counted = { ...review, runs: [2, 0] };
    const points = [scored, refuted];

    const read = { ...counted, findings: [finding] };
    expect(parseReviewRecord(counted, 'percent', { points })).toEqual(read);
    throws(() => parseReviewRecord(counted), /runs must sum to the number of findings$/u);
    throws(
      () => parseReviewRecord(review, 'percent', { points }),
      /runs must sum to the number of findings plus the refuted points in the puni-points block/u,
    );
    const body = `${formatReviewBody(counted, { points })}\n\n${formatRecordPoints(points)}`;
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(readFiledReview(`---\ncommit: abc\n---\n\n${body}`).review).toEqual(read);
    const onlyRefuted = { ...review, runs: [1], maxRuns: 1, stop: 'run-limit', findings: [] };
    expect(parseReviewRecord(onlyRefuted, 'percent', { points: [refuted] }).findings).toEqual([]);
  });

  test('accepts an empty first run followed by a finding at the run limit', () => {
    const body = formatReviewBody({ ...review, runs: [0, 1], maxRuns: 2, stop: 'run-limit' });
    expect(judgeReviewBody('finding', body)).toBeUndefined();
  });

  test('checks the Markdown structure independently of the review values', () => {
    const body = formatReviewBody(review);
    expect(judgeReviewBody('finding', body.replace('## Runs', '## Iterations'))).toContain('Runs');
    expect(judgeReviewBody('finding', body.replace('- Impact: 80%\n', ''))).toContain('Impact');
    expect(judgeReviewBody('finding', body.replace('- Impact: 80%', '- Impact: 170%'))).toContain(
      'impact',
    );
    expect(judgeReviewBody('assessment', 'Free-form run output.')).toBeUndefined();
  });
});
