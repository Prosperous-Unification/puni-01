import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import * as sharedPoints from '@puni-monorepo/shared-points';
import type { PuniProofRun, PuniProofTest, PuniWorkflowPoint } from '@puni-monorepo/shared-points';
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

const reviewed = 'c'.repeat(40);

/** The one test of bug `id`, at `run`'s source where given, where it failed as claimed. */
function testOf(id: string, run?: Pick<PuniProofRun, 'commit' | 'snapshot'>): PuniProofTest {
  return {
    name: `libs/a/src/a.test.ts > ${id}`,
    files: [{ path: 'libs/a/src/a.test.ts', content: `test('${id}', () => {});` }],
    expect: 'Expected: 1',
    ...(run === undefined
      ? {}
      : { run: { ...run, outcome: 'failed-as-claimed', why: 'It failed.' } }),
  };
}

/** A bug of a commit review of `reviewed`, scored at `impact` unless refuted, whose one test ran with `outcome`. */
function bugOf(id: string, impact: number, outcome: PuniProofRun['outcome']): PuniWorkflowPoint {
  const run = { commit: reviewed, outcome, why: `It ${outcome}.` };
  const point: PuniWorkflowPoint = {
    ...{ id, kind: 'bug', title: `Bug ${id}`, criteria: finding.criteria },
    evidence: finding.evidence,
    options: [
      { id: 'a', text: 'Fix it', consequences: 'It holds.', effect: 'change', reversible: true },
      { id: 'b', text: 'Leave it', consequences: 'It fails.', effect: 'none', reversible: true },
    ],
    proof: { tests: [{ ...testOf(id), run }] },
  };
  if (outcome === 'passed') {
    const reason = 'It is refuted.';
    return { ...point, resolution: { outcome: 'noted', effect: 'none', reason, by: 'rule' } };
  }
  const forecast = [
    { option: 'a', chance: 90 },
    { option: 'b', chance: 10 },
  ];
  const score = { forecast, other: 0, recommended: 'a', confidence: 90 };
  return { ...point, impact, rationale: finding.rationale, ...score };
}

/**
 * The Findings a record with the bug-proofs line files for `points`, read from the namespace in a
 * test's body so that, on a base without reviewFindingsOf, the test fails rather than its file.
 */
function findingsFor(points: readonly PuniWorkflowPoint[]) {
  return sharedPoints.reviewFindingsOf(points, { proving: true });
}

/** A commit review of `reviewed` that files `points` with the bug-proofs line, as the review workflow does. */
function provingBody(
  points: readonly PuniWorkflowPoint[],
  changes: Partial<Parameters<typeof formatReviewBody>[0]> = {},
): string {
  const filed = { ...review, runs: [points.length, 0], findings: findingsFor(points), ...changes };
  const markdown = formatReviewBody(filed, { points, mark: 'bug-proofs', commit: reviewed });
  return `${markdown}\n\n${formatRecordPoints(points)}`;
}

const filedAt = (body: string, commit = reviewed) => `---\ncommit: ${commit}\n---\n\n${body}`;

/** `markdown`, a review without the line, given the bug-proofs line `counts`, then the block of `points`. */
function markedBy(markdown: string, counts: string, points: readonly PuniWorkflowPoint[]): string {
  const marked = markdown.replace(/(\n- Stop: [^\n]+)/u, `$1\n- Bug proofs: ${counts}`);
  return `${marked}\n\n${formatRecordPoints(points)}`;
}

describe('[p20] the bug-proofs line of a proving code review', () => {
  test('the bug-proofs line is regenerated from the fence', () => {
    const points = [
      bugOf('f-1', 60, 'failed-as-claimed'),
      bugOf('f-2', 50, 'failed-as-claimed'),
      bugOf('f-3', 0, 'passed'),
      bugOf('f-4', 90, 'failed-otherwise'),
    ];
    const body = provingBody(points);

    expect(body).toContain(
      '- Stop: no-new-findings\n- Bug proofs: 2 proven, 1 refuted, 1 unproven (25%)\n',
    );
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(readFiledReview(filedAt(body)).review.bugProofs).toEqual({
      proven: 2,
      refuted: 1,
      unproven: 1,
    });
    const typed = body.replace(
      '2 proven, 1 refuted, 1 unproven (25%)',
      '3 proven, 1 refuted, 0 unproven (0%)',
    );
    expect(judgeReviewBody('finding', typed)).toBe(
      'the Bug proofs line must be generated from the puni-points block, which gives 2 proven, 1 refuted, 1 unproven (25%)',
    );
    throws(
      () => parseReviewRecord({ ...review, bugProofs: { proven: 1, refuted: 0, unproven: 0 } }),
      /bugProofs must be counted from the points of a review marked bug-proofs/u,
    );
  });

  test('a code review with no bugs files 0 of 0 with an empty fence and reads', () => {
    const body = provingBody([], { runs: [0], maxRuns: 1, stop: 'run-limit' });

    expect(body).toContain(
      '- Stop: run-limit\n- Bug proofs: 0 proven, 0 refuted, 0 unproven (0%)\n\n## Findings\n\nNo findings.\n\n```json puni-points\n',
    );
    expect(body).toContain('"points": []');
    expect(judgeReviewBody('finding', body)).toBeUndefined();
    expect(readFiledReview(filedAt(body)).review).toMatchObject({
      findings: [],
      bugProofs: { proven: 0, refuted: 0, unproven: 0 },
    });
  });

  test('a record with the bug-proofs line reads in standing-then-impact order', () => {
    const proven = bugOf('f-1', 60, 'failed-as-claimed');
    const unproven = bugOf('f-2', 90, 'failed-otherwise');
    const points = [proven, unproven];
    const body = provingBody(points);

    expect(body.indexOf('### f-1')).toBeLessThan(body.indexOf('### f-2'));
    expect(readFiledReview(filedAt(body)).review.findings.map(({ id }) => id)).toEqual([
      'f-1',
      'f-2',
    ]);
    const byImpact = {
      ...review,
      runs: [2, 0],
      findings: findingsFor(points).toReversed(),
    };
    throws(
      () => formatReviewBody(byImpact, { points, mark: 'bug-proofs', commit: reviewed }),
      /findings must be ordered by proof standing, then descending impact, as a record with the Bug proofs line is, which f-1 after f-2 breaks/u,
    );
    const unmarked = `${formatReviewBody(byImpact, { points })}\n\n${formatRecordPoints(points)}`;
    expect(readFiledReview(filedAt(unmarked)).review).not.toHaveProperty('bugProofs');
  });

  test('a record with the bug-proofs line and no fence fails to read naming the missing fence', () => {
    const proving = provingBody([bugOf('f-1', 80, 'failed-as-claimed')]);
    const [markdown = ''] = proving.split('\n\n```');

    expect(judgeReviewBody('finding', markdown)).toBe(
      'a record with the Bug proofs line must carry its puni-points block, which is missing',
    );
  });

  test('a marked record whose fence holds a test with no run fails to read naming it', () => {
    const pending: PuniWorkflowPoint = {
      ...bugOf('f-1', 80, 'failed-as-claimed'),
      proof: { tests: [testOf('f-1')] },
    };
    const markdown = formatReviewBody(review, { points: [pending] });

    expect(
      judgeReviewBody(
        'finding',
        markedBy(markdown, '0 proven, 0 refuted, 1 unproven (100%)', [pending]),
      ),
    ).toBe(
      'the test libs/a/src/a.test.ts > f-1 of f-1 has no run, which every test of a record with the Bug proofs line needs',
    );
    const unprovable = {
      unprovable: [{ reason: 'documentation', why: 'A page says it.' }],
    } as const;
    const reasoned: PuniWorkflowPoint = { ...pending, proof: unprovable };
    const unproven = markedBy(
      formatReviewBody({ ...review, findings: findingsFor([reasoned]) }, { points: [reasoned] }),
      '0 proven, 0 refuted, 1 unproven (100%)',
      [reasoned],
    );
    expect(judgeReviewBody('finding', unproven)).toBeUndefined();
  });

  test('a marked record whose test ran at another commit or snapshot fails to read naming it', () => {
    const body = provingBody([bugOf('f-1', 80, 'failed-as-claimed')]);

    throws(
      () => readFiledReview(filedAt(body, 'd'.repeat(40))),
      new RegExp(
        `the test libs/a/src/a.test.ts > f-1 of f-1 ran at ${reviewed} with no snapshot, not at the reviewed source ${'d'.repeat(40)} with no snapshot`,
        'u',
      ),
    );
    const snapshot = 'a'.repeat(64);
    const unsnapped = bugOf('f-1', 80, 'failed-as-claimed');
    const markdown = formatReviewBody({ ...review, snapshot }, { points: [unsnapped] });
    expect(
      judgeReviewBody(
        'finding',
        markedBy(markdown, '1 proven, 0 refuted, 0 unproven (0%)', [unsnapped]),
      ),
    ).toBe(
      `the test libs/a/src/a.test.ts > f-1 of f-1 ran at ${reviewed} with no snapshot, not at the reviewed source the reviewed commit with snapshot ${snapshot}`,
    );
    const snapped = testOf('f-1', { commit: reviewed, snapshot });
    const atSnapshot: PuniWorkflowPoint = { ...unsnapped, proof: { tests: [snapped] } };
    const filed = provingBody([atSnapshot], { snapshot });
    expect(readFiledReview(filedAt(filed)).review.bugProofs).toEqual({
      proven: 1,
      refuted: 0,
      unproven: 0,
    });
    throws(
      () => readFiledReview(`---\ntitle: t\n---\n\n${filed}`),
      /must name its reviewed commit in its front matter/u,
    );
  });

  test("a marked improvement-only review whose fence lacks the improvement's point fails to read naming the finding", () => {
    const improvement: PuniWorkflowPoint = {
      ...bugOf('f-1', 80, 'failed-as-claimed'),
      kind: 'improvement',
      title: 'Improvement f-1',
      proof: undefined,
    };
    const findings = findingsFor([improvement]);
    const markdown = formatReviewBody({ ...review, findings }, { points: [] });

    expect(
      judgeReviewBody('finding', markedBy(markdown, '0 proven, 0 refuted, 0 unproven (0%)', [])),
    ).toBe(
      'findings must be generated from the puni-points block of a record with the Bug proofs line, which gives no finding f-1, which the Findings hold',
    );
    const fenced = markedBy(markdown, '0 proven, 0 refuted, 0 unproven (0%)', [improvement]);
    expect(judgeReviewBody('finding', fenced)).toBeUndefined();
  });

  test('a marked record whose fenced bug carries no proof, or whose improvement carries one, fails to read naming the point', () => {
    const bare: PuniWorkflowPoint = { ...bugOf('f-1', 80, 'failed-as-claimed'), proof: undefined };
    const bareFindings = findingsFor([bare]);
    const bareMarkdown = formatReviewBody(
      { ...review, findings: bareFindings },
      { points: [bare] },
    );

    expect(
      judgeReviewBody(
        'finding',
        markedBy(bareMarkdown, '0 proven, 0 refuted, 0 unproven (0%)', [bare]),
      ),
    ).toBe(
      'the point f-1 of a record with the Bug proofs line breaks proof eligibility: "Bug f-1" is a bug and carries no proof; give the tests that fail while it is there, or why no test can',
    );
    const proved: PuniWorkflowPoint = {
      ...bugOf('f-1', 80, 'failed-as-claimed'),
      kind: 'improvement',
      title: 'Improvement f-1',
    };
    const provedFindings = findingsFor([proved]);
    const provedMarkdown = formatReviewBody(
      { ...review, findings: provedFindings },
      { points: [proved] },
    );
    expect(
      judgeReviewBody(
        'finding',
        markedBy(provedMarkdown, '1 proven, 0 refuted, 0 unproven (0%)', [proved]),
      ),
    ).toBe(
      'the point f-1 of a record with the Bug proofs line breaks proof eligibility: "Improvement f-1" is of the kind improvement and carries a proof, which only a bug carries',
    );
  });

  test("a marked record whose finding's impact differs from its fence point fails to read naming the finding", () => {
    const points = [bugOf('f-1', 80, 'failed-as-claimed')];
    const findings = findingsFor(points).map((each) => ({ ...each, impact: 70 }));
    const filed = { ...review, findings };
    const markdown = formatReviewBody(filed, { points });
    const reason =
      'findings must be generated from the puni-points block of a record with the Bug proofs line, which gives f-1 the impact 80%, not 70%';

    expect(
      judgeReviewBody(
        'finding',
        markedBy(markdown, '1 proven, 0 refuted, 0 unproven (0%)', points),
      ),
    ).toBe(reason);
    throws(() => formatReviewBody(filed, { points, mark: 'bug-proofs', commit: reviewed }), {
      message: new RegExp(`${reason}$`, 'u'),
    });
  });

  test('a finding whose score is bare in a percentage record fails to read naming the form the template writes', () => {
    // An even forecast leads with no option, so the impact is the finding's one score.
    const { recommended, confidence, ...scored } = bugOf('f-1', 8, 'failed-as-claimed');
    const even = {
      ...scored,
      forecast: [
        { option: 'a', chance: 50 },
        { option: 'b', chance: 50 },
      ],
    };
    const body = provingBody([even]);
    const bare = body.replace('- Impact: 8%', '- Impact: 8');

    expect({ recommended, confidence }).toEqual({ recommended: 'a', confidence: 90 });
    expect(bare).not.toBe(body);
    expect(judgeReviewBody('finding', bare)).toBe(
      'the impact of f-1, `8`, must be written as the review template writes it: 8%',
    );
    const unmarked = formatReviewBody({ ...review, findings: [{ ...finding, confidence: 55 }] });
    expect(judgeReviewBody('finding', unmarked.replace('- Impact: 80%', '- Impact: 80'))).toBe(
      'the impact of f-1, `80`, must be written as the review template writes it: 80%',
    );
    expect(
      judgeReviewBody(
        'finding',
        unmarked
          .replace('- Impact: 80%', '- Impact: 80')
          .replace('- Confidence: 55%', '- Confidence: 0.55'),
      ),
    ).toBe(
      'the impact of f-1, `80`, reads as tenths, at most 10, since no score of the record has %; a percentage is written `80%`',
    );
    expect(judgeReviewBody('finding', body)).toBeUndefined();
  });

  test('a tenths record reads back a score its formatter wrote in exponent form', () => {
    const unmarked = formatReviewBody({ ...review, findings: [{ ...finding, confidence: 55 }] });
    const legacy = unmarked
      .replace('- Impact: 80%', '- Impact: 8')
      .replace('- Confidence: 55%', `- Confidence: ${String(1e-7)}`);
    expect(legacy).toContain('- Confidence: 1e-7');
    expect(judgeReviewBody('finding', legacy)).toBeUndefined();
  });
});
